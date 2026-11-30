/**
 * Live smoke-test for Deepgram temporary JWT grant + Nova-3 Taglish WebSocket handshake.
 * Usage: node scripts/verify-deepgram.mjs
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
  const apiKey = (env.DEEPGRAM_API_KEY || '').trim();
  if (!apiKey) throw new Error('Missing DEEPGRAM_API_KEY in .env.local');

  const t0 = Date.now();
  let wsScheme = 'bearer';
  let wsToken = '';

  const grantRes = await fetch('https://api.deepgram.com/v1/auth/grant', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Token ${apiKey}`,
    },
    body: JSON.stringify({ ttl_seconds: 60 }),
  });
  const text = await grantRes.text();
  if (grantRes.ok) {
    const { access_token } = JSON.parse(text);
    wsToken = access_token;
    console.log(`[DEEPGRAM GRANT OK] minted temp JWT in ${Date.now() - t0}ms`);
  } else {
    console.warn(`[DEEPGRAM GRANT ${grantRes.status}] ${text} -> testing direct WS handshake to verify Nova-3 Taglish params...`);
    wsScheme = 'token';
    wsToken = apiKey;
  }

  const params = new URLSearchParams({
    model: 'nova-3',
    language: 'multi',
    encoding: 'linear16',
    sample_rate: '48000',
    channels: '1',
    interim_results: 'true',
    punctuate: 'true',
    smart_format: 'true',
    endpointing: '350',
    utterance_end_ms: '1000',
    vad_events: 'true',
  });
  params.append('language_hint', 'en');
  params.append('language_hint', 'tl');

  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params.toString()}`, [
      wsScheme,
      wsToken,
    ]);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error('Deepgram WS handshake timed out'));
    }, 8000);

    ws.onopen = () => {
      console.log('[DEEPGRAM WS OPEN] Connected to Nova-3 (language=multi)!');
      ws.send(new ArrayBuffer(3200));
      ws.send(JSON.stringify({ type: 'CloseStream' }));
    };

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'Metadata') {
        clearTimeout(timeout);
        console.log('[DEEPGRAM WS OK] Clean metadata received:', {
          request_id: msg.request_id,
          duration: msg.duration,
          model: msg.model_info,
        });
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
  console.error('[DEEPGRAM VERIFY FAIL]', err);
  process.exit(1);
});
