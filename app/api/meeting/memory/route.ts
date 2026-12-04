import { NextResponse } from 'next/server';
import { getCaller } from '@/lib/caller';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import {
  finalizeMeetingMemory,
  getLiveMeetingRecovery,
  getMeetingMemory,
  ingestLiveMeetingChunk,
  TranscriptUtterance,
} from '@/lib/meeting-memory';

export const dynamic = 'force-dynamic';

/**
 * POST /api/meeting/memory
 *
 * - action === 'chunk': Buffers & incrementally consolidates live meeting transcripts
 *   strictly in Upstash Redis (ZERO Appwrite DB writes during an active meeting).
 * - action === 'finalize': Performs final consolidation and persists ONE compact
 *   MeetingMemory document to Appwrite `meeting_memories`, warming Redis read-through
 *   caches & Tier-1 user indices so CastAI recalls the meeting immediately with zero staleness.
 */
export async function POST(req: Request) {
  const caller = getCaller();
  if (!caller) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Support both standard fetch JSON and navigator.sendBeacon (text/plain or application/json)
    const rawText = await req.text();
    const body = rawText ? JSON.parse(rawText) : {};

    const action: 'chunk' | 'finalize' = body?.action === 'finalize' ? 'finalize' : 'chunk';
    const meetingId = typeof body?.meetingId === 'string' ? body.meetingId.trim().slice(0, 64) : '';
    if (!meetingId) {
      return NextResponse.json({ error: 'meetingId is required' }, { status: 400 });
    }

    const rl = checkRateLimit({
      namespace: `meeting:memory:${action}`,
      identifier: `${caller.id}:${meetingId}`,
      limit: action === 'finalize' ? 6 : 12,
      windowMs: 60_000,
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

    const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '';
    const startedAt = typeof body?.startedAt === 'string' ? body.startedAt : undefined;
    const participants: string[] = Array.isArray(body?.participants)
      ? body.participants
          .map((p: unknown) => (typeof p === 'string' ? p.trim().slice(0, 60) : ''))
          .filter(Boolean)
          .slice(0, 50)
      : [];

    // Only associate real authenticated Clerk userIds (never ephemeral guest IDs) with persistent user indices
    const rawUserIds: string[] = Array.isArray(body?.participantIds)
      ? body.participantIds
          .map((id: unknown) => (typeof id === 'string' ? id.trim() : ''))
          .filter((id: string) => Boolean(id) && !id.startsWith('guest_'))
      : [];
    const participantIds = Array.from(
      new Set([...rawUserIds, ...(caller.kind === 'member' ? [caller.id] : [])])
    ).slice(0, 50);

    const utterances: TranscriptUtterance[] = Array.isArray(body?.utterances)
      ? body.utterances
          .slice(-80)
          .map((u: any) => ({
            id: typeof u?.id === 'string' ? u.id.slice(0, 80) : undefined,
            userId: typeof u?.userId === 'string' ? u.userId.slice(0, 80) : undefined,
            speaker: typeof u?.speaker === 'string' ? u.speaker.trim().slice(0, 60) : 'Participant',
            text: typeof u?.text === 'string' ? u.text.trim().slice(0, 600) : '',
            timestamp: Number(u?.timestamp) || Date.now(),
          }))
          .filter((u: TranscriptUtterance) => u.text.length > 0)
      : [];

    if (action === 'finalize') {
      const memory = await finalizeMeetingMemory({
        meetingId,
        title,
        startedAt,
        participants,
        participantIds,
        utterances,
        callEnded: Boolean(body?.callEnded),
      });
      return NextResponse.json(
        { success: true, finalized: Boolean(memory), memory },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    const result = await ingestLiveMeetingChunk({
      meetingId,
      title,
      startedAt,
      participants,
      participantIds,
      utterances,
    });

    return NextResponse.json(
      { success: true, ...result },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error: any) {
    console.error('[Meeting Memory API Error]:', error);
    return NextResponse.json({ error: error?.message || 'Internal Server Error' }, { status: 500 });
  }
}

/**
 * GET /api/meeting/memory?meetingId=xxx[&mode=live]
 * - mode=live: Reads ONLY the active Redis live session buffer (`ct:v1:mm:live:{meetingId}`)
 *   for instant reconnect / late-join hydration (1 Redis GET, 0 Appwrite DB queries, never
 *   returns old ended meetings). Accessible to signed-in members AND signed call guests.
 * - default: Redis-first read-through lookup of a meeting's consolidated memory (members only).
 */
export async function GET(req: Request) {
  const caller = getCaller();
  if (!caller) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = checkRateLimit({
    namespace: 'meeting:memory:get',
    identifier: caller.id,
    limit: 30,
    windowMs: 60_000,
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

  const { searchParams } = new URL(req.url);
  const meetingId = searchParams.get('meetingId')?.trim().slice(0, 64);
  const mode = searchParams.get('mode');
  if (!meetingId) {
    return NextResponse.json({ error: 'meetingId is required' }, { status: 400 });
  }

  // Live session recovery (rejoin after disconnect / refresh / late join):
  // Reads ONLY active Redis live key -> zero DB queries, zero stale historical bleed.
  if (mode === 'live') {
    const recovery = await getLiveMeetingRecovery(meetingId);
    return NextResponse.json(
      {
        memory: recovery?.memory ?? null,
        utterances: recovery?.utterances ?? [],
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }

  // Historical / finalized memory lookup requires a signed-in member with ownership
  if (caller.kind !== 'member') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const memory = await getMeetingMemory(meetingId);
  if (!memory) {
    return NextResponse.json(
      { memory: null },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }

  // Enforce ownership: only participants of the meeting may read its memory
  if (memory.participantIds.length > 0 && !memory.participantIds.includes(caller.id)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return NextResponse.json(
    { memory },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
