import { NextResponse } from 'next/server';
import { getCaller } from '@/lib/caller';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

// Never prerender at build time: every request needs a live caller session.
export const dynamic = 'force-dynamic';

/**
 * POST /api/soniox/token
 *
 * Exchanges the server-side SONIOX_API_KEY for a short-lived temporary API key
 * scoped strictly to real-time WebSocket transcription (`transcribe_websocket`),
 * so the permanent project API key is never exposed to the browser.
 */
export async function POST() {
  const caller = getCaller();
  if (!caller) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = checkRateLimit({
    namespace: 'api:soniox-token',
    identifier: caller.id,
    limit: 20,
    windowMs: 5 * 60_000,
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

  const apiKey = process.env.SONIOX_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'SONIOX_API_KEY is not configured' },
      { status: 500 }
    );
  }

  try {
    const res = await fetch('https://api.soniox.com/v1/auth/temporary-api-key', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        usage_type: 'transcribe_websocket',
        expires_in_seconds: 3600,
      }),
      cache: 'no-store',
    });

    if (!res.ok) {
      const detail = await res.text();
      console.error('[Soniox token] API error:', res.status, detail);
      return NextResponse.json(
        { error: 'Failed to generate Soniox temporary key', detail },
        { status: res.status }
      );
    }

    const data = await res.json();
    return NextResponse.json(
      { apiKey: data.api_key, expiresAt: data.expires_at },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    console.error('[Soniox token] Network error:', err);
    return NextResponse.json(
      { error: 'Failed to reach Soniox API' },
      { status: 502 }
    );
  }
}
