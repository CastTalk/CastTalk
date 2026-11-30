import { NextResponse } from 'next/server';
import { getCaller } from '@/lib/caller';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

// Never prerender at build time: every request needs a live caller session.
export const dynamic = 'force-dynamic';

/**
 * POST /api/deepgram/token
 *
 * Exchanges the server-side DEEPGRAM_API_KEY for a short-lived temporary JWT
 * (`POST https://api.deepgram.com/v1/auth/grant`, 60s handshake TTL) so the
 * browser can open a real-time WebSocket via `Sec-WebSocket-Protocol: ['bearer', jwt]`
 * without ever exposing the master API key.
 */
export async function POST() {
  const caller = getCaller();
  if (!caller) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = checkRateLimit({
    namespace: 'api:deepgram-token',
    identifier: caller.id,
    limit: 20,
    windowMs: 5 * 60_000,
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: 'DEEPGRAM_API_KEY is not configured', fallbackRecommended: true },
      { status: 503 }
    );
  }

  try {
    const res = await fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Token ${apiKey}`,
      },
      body: JSON.stringify({ ttl_seconds: 60 }),
      cache: 'no-store',
    });

    if (!res.ok) {
      const detail = await res.text();
      console.error('[Deepgram token] Grant API error:', res.status, detail);
      return NextResponse.json(
        {
          error: 'Failed to generate Deepgram temporary token',
          detail,
          fallbackRecommended: res.status === 401 || res.status === 402 || res.status === 403,
        },
        { status: res.status }
      );
    }

    const data = await res.json();
    return NextResponse.json(
      {
        token: data.access_token,
        expiresIn: data.expires_in,
        scheme: 'bearer',
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    console.error('[Deepgram token] Network error:', err);
    return NextResponse.json(
      { error: 'Failed to reach Deepgram API' },
      { status: 502 }
    );
  }
}
