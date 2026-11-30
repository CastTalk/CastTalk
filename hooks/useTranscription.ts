'use client';

import { useState, useRef, useCallback, useEffect } from 'react';

/**
 * Speechmatics real-time transcription hook for Taglish (Tagalog + English).
 *
 * Uses the raw WebSocket protocol (no SDK dependency).
 *
 * Sessions are opened on demand. The Speechmatics account allows only a few
 * concurrent real-time sessions across ALL meetings, so holding one open for
 * every unmuted participant breaks as soon as a third person joins. Instead:
 *   - start() only "arms" the hook: it taps the mic stream and runs a local voice
 *     detector. No Speechmatics session is open yet.
 *   - When the user starts talking, a session is opened. Audio captured while it
 *     connects (plus ~0.5s of pre-roll before speech was detected) is buffered and
 *     sent once recognition starts, so the first words are not lost.
 *   - After IDLE_CLOSE_MS of silence the session is closed gracefully, freeing the
 *     slot for whoever speaks next.
 *   - If the account limit is hit (4005), the hook waits quietly and retries on the
 *     next speech instead of looping reconnects and error toasts.
 *
 * Audio path:
 *   - Uses the call's own microphone MediaStream when passed to start(), so we never
 *     open a second capture (that can silence the published mic on phones).
 *   - The worklet batches ~2048 samples per message; audio is resampled to 16kHz with
 *     a stateful box-filter resampler (exact rate, basic anti-aliasing) and sent to
 *     Speechmatics in 100ms frames instead of one message per 128-sample block.
 */

export interface TranscriptLine {
  speaker: string;
  text: string;
  timestamp: number;
}

export type SttSlotState = 'idle' | 'queued' | 'active';

export interface UseTranscriptionOptions {
  /** Optional callback fired whenever a transcript segment arrives */
  onTranscript?: (segment: { text: string; speaker: string; isPartial?: boolean }) => void;
  /** Room-wide slot check: returns true if a concurrent STT slot is free for this user */
  canOpenSlot?: () => boolean;
  /** True when another speaker in the room is waiting in the queue -> fast standby release */
  hasQueuedPeers?: () => boolean;
  /** Notifies the room whenever this client transitions between idle / queued / active */
  onSlotStateChange?: (state: SttSlotState) => void;
}

type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'failed';

interface UseTranscriptionReturn {
  /** The final, committed transcript text */
  transcript: TranscriptLine[];
  /** In-progress interim text */
  interimText: string;
  /** Whether the hook is armed and listening for speech */
  isListening: boolean;
  /** Whether audio sending is paused */
  isPaused: boolean;
  /** Connection status for UI feedback ('connected' = armed and ready) */
  connectionStatus: ConnectionStatus;
  /** Current room-wide STT slot state ('idle' | 'queued' | 'active') */
  slotState: SttSlotState;
  /** Any error that occurred */
  error: string | null;
  /**
   * Arm transcription. Safe to call repeatedly: if already armed on the same stream it
   * only updates the speaker name. A different stream restarts it.
   */
  start: (speakerName?: string, mediaStream?: MediaStream) => Promise<void>;
  /** Pause audio sending */
  pause: () => void;
  /** Resume audio sending */
  resume: () => void;
  /** Stop transcription — closes any session, the audio graph and owned mic capture */
  stop: () => void;
  /** Wake a queued speaker immediately when a peer releases a slot */
  notifySlotAvailable: () => void;
}

// AudioWorklet processor: batches render quanta (128 samples) into larger chunks so
// the main thread gets ~20 messages/s instead of ~375.
const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.length = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length > 0) {
      if (this.length + channel.length > this.buffer.length) {
        this.port.postMessage(this.buffer.slice(0, this.length));
        this.length = 0;
      }
      this.buffer.set(channel, this.length);
      this.length += channel.length;
      if (this.length >= this.buffer.length) {
        this.port.postMessage(this.buffer.slice(0, this.length));
        this.length = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
`;

/**
 * Convert Float32 samples to Int16 PCM little-endian with optional gentle gain boost
 * and soft saturation (`tanh`) so quiet/distant voices remain crisp without clipping.
 */
function float32ToPcm16(float32: Float32Array, gain = 1): ArrayBuffer {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    let s = float32[i] * gain;
    if (gain > 1.05 && Math.abs(s) > 0.75) {
      // Soft knee limiter prevents harsh digital clipping on sudden loud peaks
      s = Math.tanh(s);
    }
    s = Math.max(-1, Math.min(1, s));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

/**
 * Stateful downsampler. Keeps the fractional read position and leftover samples
 * between chunks so the output rate is exact, and averages the input samples that
 * fall into each output sample (a box filter) to reduce aliasing.
 */
class Downsampler {
  private carry = new Float32Array(0);
  private pos = 0;

  constructor(private readonly ratio: number) {}

  process(input: Float32Array): Float32Array {
    if (this.ratio === 1) return input;

    const buf = new Float32Array(this.carry.length + input.length);
    buf.set(this.carry);
    buf.set(input, this.carry.length);

    const out = new Float32Array(Math.floor((buf.length - this.pos) / this.ratio) + 1);
    let n = 0;
    while (this.pos + this.ratio <= buf.length) {
      const startIdx = Math.floor(this.pos);
      const endIdx = Math.max(startIdx + 1, Math.floor(this.pos + this.ratio));
      let sum = 0;
      for (let i = startIdx; i < endIdx; i++) sum += buf[i];
      out[n++] = sum / (endIdx - startIdx);
      this.pos += this.ratio;
    }

    const consumed = Math.floor(this.pos);
    this.carry = buf.slice(consumed);
    this.pos -= consumed;
    return out.subarray(0, n);
  }
}

const hasLiveAudio = (stream: MediaStream | null | undefined) =>
  !!stream && stream.getAudioTracks().some((t) => t.readyState === 'live');

export type SttProvider = 'deepgram' | 'soniox' | 'speechmatics';

/** Active STT provider & its max concurrent live streams per account. */
export const ACTIVE_STT_PROVIDER: SttProvider = (() => {
  const configured = process.env.NEXT_PUBLIC_STT_PROVIDER?.toLowerCase();
  if (configured === 'deepgram') return 'deepgram';
  if (configured === 'soniox') return 'soniox';
  return 'speechmatics';
})();

// Preserve full native 48kHz HD audio for Deepgram (zero downsampling distortion on
// soft Filipino/English consonants like s/t/k/p/ng); keep 16kHz for Speechmatics/Soniox.
const TARGET_SAMPLE_RATE = ACTIVE_STT_PROVIDER === 'deepgram' ? 48000 : 16000;
const FRAME_MS = 100;

export const STT_MAX_CONCURRENT_SLOTS =
  ACTIVE_STT_PROVIDER === 'deepgram'
    ? 50
    : ACTIVE_STT_PROVIDER === 'soniox'
      ? 10
      : 2;

// WebSocket endpoints
const DEEPGRAM_WS_BASE = 'wss://api.deepgram.com/v1/listen';
const SONIOX_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
const SM_WS_BASE = 'wss://eu2.rt.speechmatics.com/v2';

// High-sensitivity voice detection & audio clarity
const VAD_THRESHOLD = 0.0022; // ~2.7x more sensitive for quiet/soft speech & distant mics
const SPEECH_CHUNKS_TO_OPEN = 1; // Wake immediately on first speech chunk (~42ms)
const PRE_ROLL_MS = 900; // Keep 900ms of audio before VAD triggers so first syllables are never clipped
const MAX_BACKLOG_MS = 10_000; // Audio buffered while queued or connecting (prevents lost words)
// Deepgram has 50 slots — hold 12s across natural pauses so conversation context stays warm
const IDLE_CLOSE_MS = ACTIVE_STT_PROVIDER === 'deepgram' ? 12_000 : 5_000;
const IDLE_CLOSE_CONTENDED_MS = 2_200; // 2.2s silence → fast-release slot when a peer is queued!
// Smooth adaptive mic boost for quiet speech (targets ~0.09 RMS, max 3.2x boost, never boosts dead silence)
const AGC_TARGET_RMS = 0.09;
const AGC_MIN_SPEECH_RMS = 0.0018;
const AGC_MAX_GAIN = 3.2;

// Failure handling
const QUOTA_COOLDOWN_MS = 2_000; // Short jittered retry if two peers race on the last slot
const MAX_CONSECUTIVE_FAILURES = 5;
const ACK_TIMEOUT_MS = 15_000; // audio sent but not acknowledged → socket is dead
const HEALTH_CHECK_INTERVAL_MS = 2_000;

type Phase = 'idle' | 'queued' | 'connecting' | 'open' | 'closing';

export function useTranscription(options?: UseTranscriptionOptions): UseTranscriptionReturn {
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [interimText, setInterimText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [slotState, setSlotState] = useState<SttSlotState>('idle');
  const [error, setError] = useState<string | null>(null);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  // Audio graph (lives while armed)
  const streamRef = useRef<MediaStream | null>(null);
  const ownsStreamRef = useRef(false); // true when we opened the capture ourselves
  const externalStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const removeGestureListenersRef = useRef<(() => void) | null>(null);

  const speakerNameRef = useRef('You');
  const isPausedRef = useRef(false);
  const isArmedRef = useRef(false);
  const generationRef = useRef(0); // bumped on every stop; stale async work checks it

  // Session state
  const activeProviderRef = useRef<SttProvider>(ACTIVE_STT_PROVIDER);
  const wsRef = useRef<WebSocket | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const seqNoRef = useRef(0);
  const awaitingAckSinceRef = useRef(0);
  const backlogRef = useRef<Float32Array[]>([]);
  const preRollRef = useRef<Float32Array[]>([]);
  const lastSpeechAtRef = useRef(0);
  const speechChunksRef = useRef(0);
  const cooldownUntilRef = useRef(0);
  const failuresRef = useRef(0);
  const reopenAfterCloseRef = useRef(false);
  const healthTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sonioxFinalBufRef = useRef('');

  // Frame assembly
  const outputRateRef = useRef(TARGET_SAMPLE_RATE);
  const frameSamplesRef = useRef(TARGET_SAMPLE_RATE / 10);
  const frameBufRef = useRef<Float32Array>(new Float32Array(TARGET_SAMPLE_RATE / 10));
  const frameLenRef = useRef(0);
  const downsamplerRef = useRef<Downsampler | null>(null);

  const openSessionRef = useRef<() => void>(() => {});
  const slotStateRef = useRef<SttSlotState>('idle');

  const updateSlotState = useCallback((next: SttSlotState) => {
    if (slotStateRef.current === next) return;
    slotStateRef.current = next;
    setSlotState(next);
    optionsRef.current?.onSlotStateChange?.(next);
  }, []);

  const clearHealthTimer = () => {
    if (healthTimerRef.current) {
      clearInterval(healthTimerRef.current);
      healthTimerRef.current = null;
    }
  };

  /** Send provider-specific graceful end-of-audio frame. */
  const sendEndOfAudio = (ws: WebSocket) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      if (activeProviderRef.current === 'deepgram') {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      } else if (activeProviderRef.current === 'soniox') {
        // Empty text frame signals end-of-audio in Soniox WebSocket API
        ws.send('');
      } else {
        ws.send(JSON.stringify({ message: 'EndOfStream', last_seq_no: seqNoRef.current }));
      }
    } catch { /* ignore */ }
  };

  /** Drop the socket without any graceful handshake (handlers detached first). */
  const dropSocket = useCallback(() => {
    clearHealthTimer();
    sonioxFinalBufRef.current = '';
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        sendEndOfAudio(ws);
        ws.close(1000);
      } catch { /* ignore */ }
    }
    phaseRef.current = 'idle';
    updateSlotState('idle');
  }, [updateSlotState]);

  /** Tear down the audio graph and any capture we own. */
  const teardownAudio = useCallback(() => {
    removeGestureListenersRef.current?.();
    removeGestureListenersRef.current = null;

    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch { /* ignore */ }
      workletNodeRef.current = null;
    }
    if (sourceNodeRef.current) {
      try { sourceNodeRef.current.disconnect(); } catch { /* ignore */ }
      sourceNodeRef.current = null;
    }
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch { /* ignore */ }
      audioCtxRef.current = null;
    }
    if (streamRef.current && ownsStreamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
    }
    streamRef.current = null;
    ownsStreamRef.current = false;
  }, []);

  const resetBuffers = () => {
    backlogRef.current = [];
    preRollRef.current = [];
    frameLenRef.current = 0;
    speechChunksRef.current = 0;
    reopenAfterCloseRef.current = false;
  };

  // Adaptive mic gain tracker (smoothly lifts quiet voices without pumping background noise)
  const agcGainRef = useRef(1);

  const sendFrame = (ws: WebSocket, frame: Float32Array) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      // Compute frame RMS and smoothly adjust gain for quiet speech
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / Math.max(1, frame.length));
      if (rms >= AGC_MIN_SPEECH_RMS) {
        const desiredGain = Math.min(AGC_MAX_GAIN, Math.max(1, AGC_TARGET_RMS / rms));
        // Fast attack if voice gets loud, gentle release when lifting soft speech
        const alpha = desiredGain < agcGainRef.current ? 0.5 : 0.25;
        agcGainRef.current = agcGainRef.current + (desiredGain - agcGainRef.current) * alpha;
      } else {
        // Slowly return to 1x during silence so background hiss isn't amplified
        agcGainRef.current = agcGainRef.current + (1 - agcGainRef.current) * 0.1;
      }
      ws.send(float32ToPcm16(frame, agcGainRef.current));
      seqNoRef.current += 1;
      if (!awaitingAckSinceRef.current) awaitingAckSinceRef.current = Date.now();
    } catch { /* socket closing */ }
  };

  const pushBounded = (list: Float32Array[], frame: Float32Array, maxFrames: number) => {
    list.push(frame);
    if (list.length > maxFrames) list.splice(0, list.length - maxFrames);
  };

  /** Route one 100ms frame according to the session phase. */
  const handleFrame = useCallback((frame: Float32Array) => {
    const now = Date.now();
    const speechRecently = now - lastSpeechAtRef.current < 1_000;
    const preRollFrames = Math.ceil(PRE_ROLL_MS / FRAME_MS);
    const maxBacklogFrames = Math.ceil(MAX_BACKLOG_MS / FRAME_MS);

    switch (phaseRef.current) {
      case 'open': {
        const ws = wsRef.current;
        if (ws) sendFrame(ws, frame);
        // Dynamic fast-release: drop into standby after 2.2s of silence when another
        // speaker is waiting in the room queue (vs 5s when nobody else is waiting).
        const idleLimitMs = optionsRef.current?.hasQueuedPeers?.()
          ? IDLE_CLOSE_CONTENDED_MS
          : IDLE_CLOSE_MS;
        if (now - lastSpeechAtRef.current > idleLimitMs && ws && ws.readyState === WebSocket.OPEN) {
          // Release the session slot; remaining finals still arrive before close
          phaseRef.current = 'closing';
          sendEndOfAudio(ws);
        }
        return;
      }
      case 'connecting':
        pushBounded(backlogRef.current, frame, maxBacklogFrames);
        return;
      case 'queued': {
        // Keep buffering spoken audio in RAM while waiting for a slot so zero words are lost
        pushBounded(backlogRef.current, frame, maxBacklogFrames);
        const canClaim = optionsRef.current?.canOpenSlot ? optionsRef.current.canOpenSlot() : true;
        if (canClaim && now >= cooldownUntilRef.current) {
          openSessionRef.current();
          return;
        }
        // If speaker stopped talking for IDLE_CLOSE_MS while queued, leave the queue cleanly
        if (now - lastSpeechAtRef.current > IDLE_CLOSE_MS) {
          backlogRef.current = [];
          phaseRef.current = 'idle';
          updateSlotState('idle');
        }
        return;
      }
      case 'closing':
        if (reopenAfterCloseRef.current || speechRecently) {
          if (!reopenAfterCloseRef.current) {
            reopenAfterCloseRef.current = true;
            backlogRef.current = [...preRollRef.current];
          }
          pushBounded(backlogRef.current, frame, maxBacklogFrames);
        } else {
          pushBounded(preRollRef.current, frame, preRollFrames);
        }
        return;
      case 'idle':
      default:
        // lastSpeechAt is only set after SPEECH_CHUNKS_TO_OPEN consecutive speech
        // chunks, so a single click or bump does not open a session.
        if (speechRecently && now >= cooldownUntilRef.current) {
          backlogRef.current = [...preRollRef.current, frame];
          preRollRef.current = [];
          const canClaim = optionsRef.current?.canOpenSlot ? optionsRef.current.canOpenSlot() : true;
          if (canClaim) {
            openSessionRef.current();
          } else {
            // All slots busy: enter room FIFO queue and buffer speech without firing 4005!
            phaseRef.current = 'queued';
            updateSlotState('queued');
          }
        } else {
          pushBounded(preRollRef.current, frame, preRollFrames);
        }
    }
  }, [updateSlotState]);

  /** Worklet audio → VAD → resample → 100ms frames. */
  const handleAudioChunk = useCallback((samples: Float32Array) => {
    if (!isArmedRef.current || !samples?.length) return;

    // While paused, feed silence: nothing is transcribed, and the idle timer still
    // releases the session.
    if (isPausedRef.current) samples = new Float32Array(samples.length);

    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    if (rms >= VAD_THRESHOLD) {
      speechChunksRef.current += 1;
      if (speechChunksRef.current >= SPEECH_CHUNKS_TO_OPEN) lastSpeechAtRef.current = Date.now();
    } else {
      speechChunksRef.current = 0;
    }

    const resampled = downsamplerRef.current ? downsamplerRef.current.process(samples) : samples;
    const frameSize = frameSamplesRef.current;
    let offset = 0;
    while (offset < resampled.length) {
      const take = Math.min(frameSize - frameLenRef.current, resampled.length - offset);
      frameBufRef.current.set(resampled.subarray(offset, offset + take), frameLenRef.current);
      frameLenRef.current += take;
      offset += take;
      if (frameLenRef.current === frameSize) {
        handleFrame(frameBufRef.current.slice());
        frameLenRef.current = 0;
      }
    }
  }, [handleFrame]);

  /** Called when a socket ends for any reason. Decides whether to reopen or queue. */
  const onSessionEnded = useCallback((opts: { quota?: boolean; failed?: boolean }) => {
    const preservedBacklog = opts.quota ? backlogRef.current : [];
    dropSocket();
    setInterimText('');
    if (!isArmedRef.current) return;

    if (opts.quota) {
      // Two peers raced on the last slot: stay queued with preserved audio and a short jittered
      // cooldown — notifySlotAvailable() wakes us immediately (<100ms) when a peer releases!
      const jitter = Math.floor(Math.random() * 600);
      cooldownUntilRef.current = Date.now() + QUOTA_COOLDOWN_MS + jitter;
      backlogRef.current = preservedBacklog;
      reopenAfterCloseRef.current = false;
      phaseRef.current = 'queued';
      updateSlotState('queued');
      setConnectionStatus('connected');
      return;
    }

    if (opts.failed) {
      failuresRef.current += 1;
      const backoff = Math.min(30_000, 1_000 * 2 ** (failuresRef.current - 1));
      cooldownUntilRef.current = Date.now() + backoff;
      backlogRef.current = [];
      reopenAfterCloseRef.current = false;
      if (failuresRef.current >= MAX_CONSECUTIVE_FAILURES) {
        setConnectionStatus('failed');
        setError('Captions could not connect. They will retry the next time you speak.');
      } else {
        setConnectionStatus('reconnecting');
      }
      return;
    }

    // Graceful close (idle). Reopen right away if speech started while closing.
    if (reopenAfterCloseRef.current) {
      reopenAfterCloseRef.current = false;
      const canClaim = optionsRef.current?.canOpenSlot ? optionsRef.current.canOpenSlot() : true;
      if (canClaim) {
        openSessionRef.current();
      } else {
        phaseRef.current = 'queued';
        updateSlotState('queued');
      }
    }
  }, [dropSocket, updateSlotState]);

  const emitPartial = useCallback((rawText: string) => {
    const partialText = rawText.trim();
    if (partialText && /[a-zA-Z0-9À-ɏḀ-ỿ]/.test(partialText)) {
      setInterimText(partialText);
      optionsRef.current?.onTranscript?.({
        text: partialText,
        speaker: speakerNameRef.current,
        isPartial: true,
      });
    }
  }, []);

  const emitFinal = useCallback((rawText: string) => {
    const finalText = rawText.trim();
    if (!finalText || !/[a-zA-Z0-9À-ɏḀ-ỿ]/.test(finalText)) return;
    setInterimText('');
    optionsRef.current?.onTranscript?.({
      text: finalText,
      speaker: speakerNameRef.current,
      isPartial: false,
    });
    setTranscript((prev) => {
      const lastLine = prev[prev.length - 1];
      const now = Date.now();
      if (lastLine && lastLine.speaker === speakerNameRef.current && now - lastLine.timestamp < 8000) {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...lastLine,
          text: `${lastLine.text} ${finalText}`,
          timestamp: now,
        };
        return updated;
      }
      return [...prev, { speaker: speakerNameRef.current, text: finalText, timestamp: now }];
    });
  }, []);

  const startHealthMonitor = useCallback(
    (ws: WebSocket, label: string) => {
      clearHealthTimer();
      healthTimerRef.current = setInterval(() => {
        if (wsRef.current !== ws) return;
        const pendingSince = awaitingAckSinceRef.current;
        if (
          ws.readyState !== WebSocket.OPEN ||
          (pendingSince > 0 && Date.now() - pendingSince > ACK_TIMEOUT_MS)
        ) {
          console.warn(`[${label}] Session unresponsive — dropping it`);
          onSessionEnded({ failed: true });
        }
      }, HEALTH_CHECK_INTERVAL_MS);
    },
    [onSessionEnded]
  );

  /** Open a Deepgram Nova-3 real-time WebSocket session (Taglish multilingual codeswitching). */
  const openDeepgramSession = useCallback(
    async (isStale: () => boolean) => {
      const tokenRes = await fetch('/api/deepgram/token', { method: 'POST' });
      const body = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        // If DEEPGRAM_API_KEY is missing or balance is exhausted, fall back seamlessly to Speechmatics
        if (body?.fallbackRecommended || tokenRes.status === 402 || tokenRes.status === 503) {
          console.warn(
            `[Deepgram] ${body?.error || `HTTP ${tokenRes.status}`} — falling back to Speechmatics`
          );
          activeProviderRef.current = 'speechmatics';
          phaseRef.current = 'idle';
          if (!isStale()) openSessionRef.current();
          return;
        }
        throw new Error(body?.error || `Deepgram token request failed (${tokenRes.status})`);
      }
      const token = body?.token;
      const scheme = body?.scheme === 'token' ? 'token' : 'bearer';
      if (!token) throw new Error('No temporary token returned from Deepgram token endpoint');
      if (isStale()) return;

      const dgLanguage = process.env.NEXT_PUBLIC_DEEPGRAM_LANGUAGE?.trim() || 'multi';
      const params = new URLSearchParams({
        model: 'nova-3',
        language: dgLanguage, // 'multi' (Taglish code-switching) or 'tl' (strict Tagalog)
        encoding: 'linear16',
        sample_rate: String(outputRateRef.current),
        channels: '1',
        interim_results: 'true',
        punctuate: 'true',
        smart_format: 'true',
        // 350ms endpointing + 1000ms utterance_end gives Nova-3 full Taglish clause context
        // instead of chopping glottal stops & multi-syllable Filipino words mid-phrase!
        endpointing: '350',
        utterance_end_ms: '1000',
        vad_events: 'true',
      });
      // Bias multilingual detection strongly toward English & Tagalog/Filipino
      if (dgLanguage === 'multi') {
        params.append('language_hint', 'en');
        params.append('language_hint', 'tl');
      }

      const ws = new WebSocket(`${DEEPGRAM_WS_BASE}?${params.toString()}`, [scheme, token]);
      wsRef.current = ws;
      
      seqNoRef.current = 0;
      awaitingAckSinceRef.current = 0;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        phaseRef.current = 'open';
        failuresRef.current = 0;
        cooldownUntilRef.current = 0;
        setConnectionStatus('connected');
        setError(null);

        const backlog = backlogRef.current;
        backlogRef.current = [];
        backlog.forEach((frame) => sendFrame(ws, frame));

        startHealthMonitor(ws, 'Deepgram');
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        awaitingAckSinceRef.current = 0;

        let msg: any;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        if (msg.type === 'Error' || msg.err_code) {
          console.error('[Deepgram] Error message:', msg);
          const isQuota =
            msg.status === 429 ||
            /quota|limit|rate|concurrent/i.test(String(msg.err_msg || msg.description || ''));
          onSessionEnded(isQuota ? { quota: true } : { failed: true });
          return;
        }

        if (msg.type === 'Results') {
          const text = String(msg.channel?.alternatives?.[0]?.transcript || '');
          if (text.trim()) {
            if (msg.is_final) {
              emitFinal(text);
            } else {
              emitPartial(text);
            }
          }
        }
      };

      ws.onerror = (e) => {
        console.warn('[Deepgram] WebSocket error:', e);
      };

      ws.onclose = (e) => {
        if (wsRef.current !== ws) return;
        const reasonLower = (e.reason || '').toLowerCase();
        if (e.code === 1008 || reasonLower.includes('balance') || reasonLower.includes('payment')) {
          console.warn('[Deepgram] Auth/balance close — falling back to Speechmatics');
          activeProviderRef.current = 'speechmatics';
          dropSocket();
          if (isArmedRef.current) openSessionRef.current();
          return;
        }
        const isQuota =
          e.code === 4029 ||
          reasonLower.includes('quota') ||
          reasonLower.includes('limit') ||
          reasonLower.includes('concurrent');
        if (isQuota) {
          onSessionEnded({ quota: true });
        } else if (phaseRef.current === 'closing' || e.code === 1000) {
          onSessionEnded({});
        } else {
          console.warn('[Deepgram] WebSocket closed unexpectedly:', e.code, e.reason);
          onSessionEnded({ failed: true });
        }
      };
    },
    [dropSocket, emitFinal, emitPartial, onSessionEnded, startHealthMonitor]
  );

  /** Open a Soniox real-time WebSocket session (Taglish: English + Filipino/Tagalog). */
  const openSonioxSession = useCallback(
    async (isStale: () => boolean) => {
      const tokenRes = await fetch('/api/soniox/token', { method: 'POST' });
      if (!tokenRes.ok) {
        const body = await tokenRes.json().catch(() => ({}));
        throw new Error(body.error || `Soniox token request failed (${tokenRes.status})`);
      }
      const { apiKey } = await tokenRes.json();
      if (!apiKey) throw new Error('No temporary API key returned from Soniox token endpoint');
      if (isStale()) return;

      // Browser WebSocket auth uses Sec-WebSocket-Protocol subprotocol (never exposes master key)
      const ws = new WebSocket(SONIOX_WS_URL, ['soniox-api-key', apiKey]);
      wsRef.current = ws;
      seqNoRef.current = 0;
      awaitingAckSinceRef.current = 0;
      sonioxFinalBufRef.current = '';

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(
          JSON.stringify({
            model: 'stt-rt-v6',
            audio_format: 'pcm_s16le',
            sample_rate: outputRateRef.current,
            num_channels: 1,
            language_hints: ['en', 'tl'], // English + Tagalog/Filipino (Taglish)
            enable_endpoint_detection: true,
            endpoint_latency_adjustment_level: 1,
            max_endpoint_delay_ms: 1500,
            idle_timeout_ms: 10000,
          })
        );

        // Soniox begins accepting PCM16 audio frames immediately after the start config
        phaseRef.current = 'open';
        failuresRef.current = 0;
        cooldownUntilRef.current = 0;
        setConnectionStatus('connected');
        setError(null);

        const backlog = backlogRef.current;
        backlogRef.current = [];
        backlog.forEach((frame) => sendFrame(ws, frame));

        startHealthMonitor(ws, 'Soniox');
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        awaitingAckSinceRef.current = 0;

        let msg: any;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        if (msg.error_code) {
          console.error('[Soniox] Error response:', msg.error_code, msg.error_message);
          // If Soniox organization balance is exhausted (402), seamlessly fall back to
          // Speechmatics for this meeting session so live captions never break.
          if (msg.error_code === 402) {
            console.warn('[Soniox] 402 balance exhausted — falling back to Speechmatics');
            activeProviderRef.current = 'speechmatics';
            dropSocket();
            if (isArmedRef.current) {
              openSessionRef.current();
            }
            return;
          }
          const isQuota =
            msg.error_code === 429 ||
            /concurrent|quota|limit|rate/i.test(String(msg.error_message || ''));
          onSessionEnded(isQuota ? { quota: true } : { failed: true });
          return;
        }

        let endpointReached = false;
        let nonFinalParts = '';

        if (Array.isArray(msg.tokens)) {
          for (const token of msg.tokens) {
            const text = typeof token?.text === 'string' ? token.text : '';
            if (!text) continue;
            if (text === '<end>' || text === '<fin>') {
              endpointReached = true;
              continue;
            }
            if (token.is_final) {
              sonioxFinalBufRef.current += text;
            } else {
              nonFinalParts += text;
            }
          }
        }

        const committed = sonioxFinalBufRef.current;
        const hitsSentenceBreak = committed.trim().length >= 30 && /[.?!]\s*$/.test(committed);

        if ((endpointReached || hitsSentenceBreak) && committed.trim()) {
          emitFinal(committed);
          sonioxFinalBufRef.current = '';
          if (nonFinalParts.trim()) emitPartial(nonFinalParts);
        } else {
          const liveDisplay = `${committed}${nonFinalParts}`.trim();
          if (liveDisplay) emitPartial(liveDisplay);
        }

        if (msg.finished) {
          if (sonioxFinalBufRef.current.trim()) {
            emitFinal(sonioxFinalBufRef.current);
            sonioxFinalBufRef.current = '';
          }
          onSessionEnded({});
        }
      };

      ws.onerror = (e) => {
        console.warn('[Soniox] WebSocket error:', e);
      };

      ws.onclose = (e) => {
        if (wsRef.current !== ws) return;
        if (sonioxFinalBufRef.current.trim()) {
          emitFinal(sonioxFinalBufRef.current);
          sonioxFinalBufRef.current = '';
        }
        const reasonLower = (e.reason || '').toLowerCase();
        const isQuota =
          e.code === 4005 ||
          e.code === 4029 ||
          reasonLower.includes('concurrent') ||
          reasonLower.includes('quota') ||
          reasonLower.includes('limit');
        if (isQuota) {
          console.warn('[Soniox] Concurrent/quota limit reached — waiting before retry');
          onSessionEnded({ quota: true });
        } else if (phaseRef.current === 'closing' || e.code === 1000) {
          onSessionEnded({});
        } else {
          console.warn('[Soniox] WebSocket closed unexpectedly:', e.code, e.reason);
          onSessionEnded({ failed: true });
        }
      };
    },
    [dropSocket, emitFinal, emitPartial, onSessionEnded, startHealthMonitor]
  );

  /** Open a Speechmatics real-time session (kept intact for instant switching). */
  const openSpeechmaticsSession = useCallback(
    async (isStale: () => boolean) => {
      const tokenRes = await fetch('/api/speechmatics/token', { method: 'POST' });
      if (!tokenRes.ok) {
        const body = await tokenRes.json().catch(() => ({}));
        throw new Error(body.error || `Token request failed (${tokenRes.status})`);
      }
      const { jwt } = await tokenRes.json();
      if (!jwt) throw new Error('No JWT returned from token endpoint');
      if (isStale()) return;

      const ws = new WebSocket(`${SM_WS_BASE}?jwt=${encodeURIComponent(jwt)}`);
      wsRef.current = ws;
      seqNoRef.current = 0;
      awaitingAckSinceRef.current = 0;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            message: 'StartRecognition',
            audio_format: {
              type: 'raw',
              encoding: 'pcm_s16le',
              sample_rate: outputRateRef.current,
            },
            transcription_config: {
              language: 'tl', // Tagalog & English bilingual pack
              operating_point: 'standard',
              max_delay: 0.7,
              max_delay_mode: 'flexible',
              enable_partials: true,
            },
          })
        );
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        awaitingAckSinceRef.current = 0; // any message proves the socket is alive

        let msg: any;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        switch (msg.message) {
          case 'RecognitionStarted': {
            phaseRef.current = 'open';
            failuresRef.current = 0;
            cooldownUntilRef.current = 0;
            setConnectionStatus('connected');
            setError(null);

            const backlog = backlogRef.current;
            backlogRef.current = [];
            backlog.forEach((frame) => sendFrame(ws, frame));

            startHealthMonitor(ws, 'Speechmatics');
            break;
          }

          case 'AddPartialTranscript': {
            const partialText = (msg.results || [])
              .map((r: any) => r.alternatives?.[0]?.content || '')
              .join(' ');
            emitPartial(partialText);
            break;
          }

          case 'AddTranscript': {
            const finalText = (msg.results || [])
              .map((r: any) => r.alternatives?.[0]?.content || '')
              .join(' ');
            emitFinal(finalText);
            break;
          }

          case 'EndOfTranscript':
            // Graceful end after our EndOfStream (idle release)
            onSessionEnded({});
            break;

          case 'Error': {
            console.error('[Speechmatics] Error message:', msg);
            const isQuota = msg.type === 'quota_exceeded';
            onSessionEnded(isQuota ? { quota: true } : { failed: true });
            break;
          }
        }
      };

      ws.onerror = (e) => {
        console.warn('[Speechmatics] WebSocket error:', e);
        // onclose follows and decides what to do
      };

      ws.onclose = (e) => {
        if (wsRef.current !== ws) return;
        const isQuota = e.code === 4005 || Boolean(e.reason && e.reason.toLowerCase().includes('quota'));
        if (isQuota) {
          console.warn('[Speechmatics] 4005: concurrent session limit reached — waiting before retry');
          onSessionEnded({ quota: true });
        } else if (phaseRef.current === 'closing' || e.code === 1000) {
          onSessionEnded({});
        } else {
          console.warn('[Speechmatics] WebSocket closed unexpectedly:', e.code, e.reason);
          onSessionEnded({ failed: true });
        }
      };
    },
    [dropSocket, emitFinal, emitPartial, onSessionEnded, startHealthMonitor]
  );

  /** Open a live STT session using whichever provider is active in NEXT_PUBLIC_STT_PROVIDER. */
  const openSession = useCallback(async () => {
    if (phaseRef.current === 'connecting' || phaseRef.current === 'open') return;
    phaseRef.current = 'connecting';
    updateSlotState('active');
    const generation = generationRef.current;
    const isStale = () => generation !== generationRef.current || !isArmedRef.current;

    try {
      if (activeProviderRef.current === 'deepgram') {
        await openDeepgramSession(isStale);
      } else if (activeProviderRef.current === 'soniox') {
        await openSonioxSession(isStale);
      } else {
        await openSpeechmaticsSession(isStale);
      }
    } catch (err: any) {
      if (isStale()) return;
      console.error(`[useTranscription:${activeProviderRef.current}] session open failed:`, err);
      onSessionEnded({ failed: true });
    }
  }, [onSessionEnded, openDeepgramSession, openSonioxSession, openSpeechmaticsSession, updateSlotState]);

  /** Called immediately by the room queue when a peer releases an STT slot. */
  const notifySlotAvailable = useCallback(() => {
    if (!isArmedRef.current || phaseRef.current !== 'queued') return;
    const canClaim = optionsRef.current?.canOpenSlot ? optionsRef.current.canOpenSlot() : true;
    if (!canClaim) return;
    // Clear any short 4005 jitter cooldown since we just received an authoritative peer release
    cooldownUntilRef.current = 0;
    openSessionRef.current();
  }, []);

  useEffect(() => {
    openSessionRef.current = () => { void openSession(); };
  }, [openSession]);

  const stop = useCallback(() => {
    generationRef.current += 1;
    isArmedRef.current = false;
    dropSocket();
    teardownAudio();
    resetBuffers();
    failuresRef.current = 0;
    cooldownUntilRef.current = 0;
    isPausedRef.current = false;
    setIsPaused(false);
    setIsListening(false);
    setInterimText('');
    setConnectionStatus('disconnected');
  }, [dropSocket, teardownAudio]);

  const start = useCallback(async (speakerName?: string, mediaStream?: MediaStream) => {
    speakerNameRef.current = speakerName || 'You';
    const nextStream = mediaStream ?? null;

    // Already armed on the same audio source — just keep the new speaker name
    if (isArmedRef.current && externalStreamRef.current === nextStream) return;

    // Audio source changed (e.g. mic device switched) — restart cleanly
    if (isArmedRef.current) stop();

    externalStreamRef.current = nextStream;
    isArmedRef.current = true;
    const generation = generationRef.current;
    const isStale = () => generation !== generationRef.current || !isArmedRef.current;

    setError(null);
    setInterimText('');
    setConnectionStatus('connecting');

    try {
      let stream: MediaStream;
      if (hasLiveAudio(nextStream)) {
        stream = nextStream!;
        ownsStreamRef.current = false;
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        });
        if (isStale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        ownsStreamRef.current = true;
      }
      streamRef.current = stream;

      // Native sample rate (forcing one breaks on some phones/Firefox); we downsample.
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;

      // Contexts created outside a user gesture start "suspended" on mobile. Retry on
      // the next tap/key press if resume() is refused.
      if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
      if (audioCtx.state === 'suspended') {
        const resumeOnGesture = () => {
          if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        };
        const types = ['pointerdown', 'touchend', 'keydown'];
        types.forEach((type) => document.addEventListener(type, resumeOnGesture, { capture: true }));
        removeGestureListenersRef.current = () =>
          types.forEach((type) => document.removeEventListener(type, resumeOnGesture, { capture: true }));
      }

      const workletBlobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
      try {
        await audioCtx.audioWorklet.addModule(workletBlobUrl);
      } finally {
        URL.revokeObjectURL(workletBlobUrl);
      }
      if (isStale()) return;

      const nativeRate = audioCtx.sampleRate;
      const outputRate = nativeRate > TARGET_SAMPLE_RATE ? TARGET_SAMPLE_RATE : nativeRate;
      outputRateRef.current = outputRate;
      downsamplerRef.current = outputRate === nativeRate ? null : new Downsampler(nativeRate / outputRate);
      frameSamplesRef.current = Math.round((outputRate * FRAME_MS) / 1000);
      frameBufRef.current = new Float32Array(frameSamplesRef.current);
      resetBuffers();

      const source = audioCtx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
      sourceNodeRef.current = source;
      workletNodeRef.current = workletNode;
      workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => handleAudioChunk(e.data);
      source.connect(workletNode); // capture only — not connected to the destination

      setIsListening(true);
      setConnectionStatus('connected');
    } catch (err: any) {
      if (isStale()) return;
      console.error('[useTranscription] start failed:', err);
      stop();
      setError(err?.message || 'Failed to start transcription');
      setConnectionStatus('failed');
    }
  }, [stop, handleAudioChunk]);

  // Cleanup on unmount & page unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      isArmedRef.current = false;
      dropSocket();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      stop();
    };
  }, [stop, dropSocket]);

  /** Pause audio sending (session is released by the idle timer). */
  const pause = useCallback(() => {
    isPausedRef.current = true;
    setIsPaused(true);
    setInterimText('');
  }, []);

  /** Resume audio sending after a pause. */
  const resume = useCallback(() => {
    isPausedRef.current = false;
    setIsPaused(false);
  }, []);

  return {
    transcript,
    interimText,
    isListening,
    isPaused,
    connectionStatus,
    slotState,
    error,
    start,
    pause,
    resume,
    stop,
    notifySlotAvailable,
  };
}
