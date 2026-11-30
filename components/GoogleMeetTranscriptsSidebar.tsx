'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Sparkle,
  ClosedCaptioning,
  MicrophoneSlash,
  Copy,
  Check,
} from '@/components/icons';
import { cn } from '@/lib/utils';

export interface TranscriptItem {
  id: string;
  userId: string;
  speaker: string;
  text: string;
  timestamp: number;
  avatar?: string;
  isLocal?: boolean;
}

interface GoogleMeetTranscriptsSidebarProps {
  onClose: () => void;
  isListening: boolean;
  isMicMuted: boolean;
  onStart: () => void;
  onStop: () => void;
  transcripts: TranscriptItem[];
  interimText?: string;
  activeSpeakerName?: string;
  localSpeakerName?: string;
  onOpenCastAI?: () => void;
  slotState?: 'idle' | 'queued' | 'active';
  inDrawer?: boolean;
}

interface GroupedEntry {
  id: string;
  speaker: string;
  avatar?: string;
  timestamp: number;
  text: string;
  isLocal?: boolean;
}

export const GoogleMeetTranscriptsSidebar: React.FC<GoogleMeetTranscriptsSidebarProps> = ({
  onClose,
  isListening,
  isMicMuted,
  onStart,
  onStop,
  transcripts,
  interimText,
  activeSpeakerName,
  localSpeakerName = 'You',
  onOpenCastAI,
  slotState = 'idle',
  inDrawer = false,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [copiedAll, setCopiedAll] = useState(false);

  // Merge consecutive short fragments from the same speaker within 45s into
  // cohesive editorial paragraphs instead of choppy 1-word rows.
  const grouped = useMemo<GroupedEntry[]>(() => {
    const out: GroupedEntry[] = [];
    for (const item of transcripts) {
      const cleaned = (item.text || '').trim();
      if (!cleaned) continue;
      const last = out[out.length - 1];
      if (
        last &&
        last.speaker === item.speaker &&
        item.timestamp - last.timestamp < 45_000
      ) {
        last.text = `${last.text} ${cleaned}`;
        last.timestamp = item.timestamp;
        if (!last.avatar && item.avatar) last.avatar = item.avatar;
      } else {
        out.push({
          id: item.id,
          speaker: item.speaker,
          avatar: item.avatar,
          timestamp: item.timestamp,
          text: cleaned,
          isLocal: item.isLocal,
        });
      }
    }
    return out;
  }, [transcripts]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [grouped, interimText]);

  const formatTime = (timestamp: number) =>
    new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  const handleCopyTranscript = async () => {
    if (grouped.length === 0) return;
    const text = grouped
      .map((g) => `[${formatTime(g.timestamp)}] ${g.speaker}: ${g.text}`)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const hasTranscripts = grouped.length > 0 || Boolean(interimText?.trim());
  const currentSpeaker = activeSpeakerName || localSpeakerName;

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col overflow-hidden text-white select-none',
        inDrawer
          ? 'bg-transparent'
          : 'rounded-2xl border border-white/[0.08] bg-[#161618] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.75)]'
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              'size-2 shrink-0 rounded-full transition-colors duration-300',
              isListening
                ? isMicMuted
                  ? 'bg-amber-400'
                  : 'bg-[#f97316] shadow-[0_0_10px_rgba(249,115,22,0.8)]'
                : 'bg-white/25'
            )}
          />
          <h2 className="m-0 font-pixel text-[17px] font-normal leading-none tracking-tight text-white">
            Transcripts
          </h2>
        </div>

        <div className="flex items-center gap-1">
          {grouped.length > 0 && (
            <button
              type="button"
              onClick={handleCopyTranscript}
              className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 font-mono text-[11px] text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white cursor-pointer"
              title="Copy full transcript"
            >
              {copiedAll ? (
                <>
                  <Check size={13} className="text-emerald-400" />
                  <span className="text-emerald-400">Copied</span>
                </>
              ) : (
                <>
                  <Copy size={13} />
                  <span>Copy</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex size-8 items-center justify-center rounded-lg text-white/55 transition-colors hover:bg-white/[0.07] hover:text-white cursor-pointer"
            title="Close transcripts"
          >
            <X size={16} weight="bold" />
          </button>
        </div>
      </div>

      {/* Layered Status Strip (Kole Jain style) — standby/listening managed automatically */}
      <div className="flex shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#1c1b1e] px-4 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] tracking-wide text-white/60 truncate">
            {isListening
              ? isMicMuted
                ? 'STANDBY · MIC MUTED'
                : slotState === 'queued'
                  ? 'QUEUED · WAITING FOR SLOT'
                  : interimText
                    ? 'LIVE · LISTENING'
                    : 'LIVE · STANDBY'
              : 'OFF'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenCastAI && (
            <button
              type="button"
              onClick={onOpenCastAI}
              className="flex items-center gap-1.5 rounded-lg border border-[#f97316]/25 bg-[#f97316]/10 px-2.5 py-1 font-mono text-[11px] text-[#fdba74] transition-colors hover:border-[#f97316]/45 hover:bg-[#f97316]/20 cursor-pointer"
              title="Ask CastAI about this transcript"
            >
              <Sparkle size={12} weight="fill" />
              <span>Ask CastAI</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content */}
      {!isListening && !hasTranscripts ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
          <div className="mb-4 flex size-12 items-center justify-center rounded-2xl border border-[#f97316]/25 bg-[#f97316]/10 text-[#fdba74]">
            <ClosedCaptioning size={24} weight="bold" />
          </div>
          <h3 className="font-pixel text-[17px] font-normal text-white">
            Live meeting record
          </h3>
          <p className="mt-2 max-w-[260px] font-serif text-[14px] leading-relaxed text-white/55">
            Capture spoken dialogue in real time. Supports English and Taglish automatically, with instant CastAI memory.
          </p>
          <button
            type="button"
            onClick={onStart}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#f97316] px-5 py-2.5 text-[13px] font-medium text-white shadow-[0_10px_28px_-12px_rgba(249,115,22,0.85)] transition-all duration-200 hover:bg-[#ea580c] active:scale-[0.98] cursor-pointer"
          >
            <ClosedCaptioning size={16} weight="bold" />
            <span>Start transcription</span>
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {isListening && isMicMuted && (
            <div className="flex shrink-0 items-center gap-2 border-b border-amber-400/15 bg-amber-500/[0.08] px-4 py-2 text-[12px] text-amber-200/90">
              <MicrophoneSlash size={14} weight="bold" className="shrink-0 text-amber-300" />
              <span className="truncate">Your mic is muted — listening to others only.</span>
            </div>
          )}

          <div
            ref={scrollRef}
            className="no-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4"
          >
            {grouped.length === 0 && !interimText && (
              <div className="flex h-full flex-col items-center justify-center text-center py-10">
                <span className="font-mono text-[11px] uppercase tracking-widest text-white/35">
                  Waiting for speech...
                </span>
              </div>
            )}

            {grouped.map((item, index) => {
              const isLast = index === grouped.length - 1;
              const showTrailer = isLast && item.speaker === currentSpeaker && isListening && Boolean(interimText);

              return (
                <div key={item.id} className="group flex items-start gap-3 text-left">
                  {item.avatar ? (
                    <img
                      src={item.avatar}
                      alt={item.speaker}
                      className="mt-0.5 size-7 shrink-0 rounded-full object-cover ring-1 ring-white/10"
                    />
                  ) : (
                    <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] font-pixel text-[11px] uppercase text-[#fdba74]">
                      {item.speaker[0] || 'U'}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-baseline justify-between gap-2">
                      <span className="truncate text-[12px] font-medium text-white/90">
                        {item.speaker}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-white/35">
                        {formatTime(item.timestamp)}
                      </span>
                    </div>
                    <p className="font-serif text-[14.5px] leading-[1.6] text-white/80 break-words select-text">
                      {item.text}
                      {showTrailer && (
                        <span className="text-white/55">
                          {' '}{interimText}
                          <span className="ml-1 inline-block h-3.5 w-1 animate-pulse rounded-full bg-[#f97316] align-middle" />
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              );
            })}

            {isListening &&
              interimText &&
              (grouped.length === 0 || grouped[grouped.length - 1]?.speaker !== currentSpeaker) && (
                <div className="flex items-start gap-3 text-left">
                  <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-[#f97316]/30 bg-[#f97316]/15 font-pixel text-[11px] uppercase text-[#fdba74]">
                    {currentSpeaker[0] || 'U'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-baseline justify-between gap-2">
                      <span className="truncate text-[12px] font-medium text-white/90">
                        {currentSpeaker}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[#fdba74]/80">
                        Speaking
                      </span>
                    </div>
                    <p className="font-serif text-[14.5px] leading-[1.6] text-white/65 break-words">
                      {interimText}
                      <span className="ml-1 inline-block h-3.5 w-1 animate-pulse rounded-full bg-[#f97316] align-middle" />
                    </p>
                  </div>
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
};

export default GoogleMeetTranscriptsSidebar;
