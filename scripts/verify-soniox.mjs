/**
 * Live smoke-test for Soniox temporary API key minting + real-time WebSocket handshake
 * with the exact browser subprotocol auth (`['soniox-api-key', tempKey]`) and Taglish config.
 */
import fs from 'fs';
import path from 'path';

const envPath = path.join(process.cwd(), '.env.local');
const env = Object.fromEntries(
  fs
    .readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Za-z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
    })
);

async function main() {
  const apiKey = env.SONIOX_API_KEY;
  if (!apiKey) throw new Error('Missing SONIOX_API_KEY');

  // 1. Test temporary API key minting
  const t0 = Date.now();
  const res = await fetch('https://api.soniox.com/v1/auth/temporary-api-key', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      usage_type: 'transcribe_websocket',
      expires_in_seconds: 300,
    }),
  });
  const bodyText = await res.text();
  if (!res.ok) throw new Error(`Temp key HTTP ${res.status}: ${bodyText}`);
  const temp = JSON.parse(bodyText);
  console.log(`[SONIOX TEMP KEY OK] minted in ${Date.now() - t0}ms (expires_at=${temp.expires_at})`);

  // 2. Test WebSocket handshake using exact browser Sec-WebSocket-Protocol + start config
  await new Promise((resolve, reject) => {
    const ws = new WebSocket('wss://stt-rt.soniox.com/transcribe-websocket', [
      'soniox-api-key',
      temp.api_key,
    ]);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error('WebSocket handshake timed out'));
    }, 8000);

    ws.onopen = () => {
      console.log('[SONIOX WS OPEN] Sending Taglish start config...');
      ws.send(
        JSON.stringify({
          model: 'stt-rt-v6',
          audio_format: 'pcm_s16le',
          sample_rate: 16000,
          num_channels: 1,
          language_hints: ['en', 'tl'],
          enable_endpoint_detection: true,
          endpoint_latency_adjustment_level: 1,
          max_endpoint_delay_ms: 1500,
          idle_timeout_ms: 10000,
        })
      );
      // Send 100ms of silence PCM16 then end-of-audio immediately so we verify config acceptance & clean finish
      ws.send(new ArrayBuffer(3200));
      ws.send('');
    };

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.error_code) {
        clearTimeout(timeout);
        ws.close();
        reject(new Error(`Soniox WS error ${msg.error_code}: ${msg.error_message}`));
        return;
      }
      if (msg.finished) {
        clearTimeout(timeout);
        console.log('[SONIOX WS OK] Config accepted & clean finish received!');
        ws.close();
        resolve();
      }
    };

    ws.onerror = (e) => {
      clearTimeout(timeout);
      reject(new Error(`WS error: ${e?.message || 'connection failed'}`));
    };
  });
}

main().catch((err) => {
  console.error('[SONIOX VERIFY FAIL]', err);
  process.exit(1);
});
