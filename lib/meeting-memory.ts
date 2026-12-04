import crypto from 'crypto';
import { Query } from 'node-appwrite';
import { appwrite } from '@/lib/appwrite';
import { fetchOpenRouterCompletion } from '@/lib/openrouter';
import {
  isRedisConfigured,
  redisDel,
  redisGetJson,
  redisHGetAllJson,
  redisMGetJson,
  redisPipeline,
  redisSetJson,
} from '@/lib/redis';
import { getCached, invalidateCache, setCached } from '@/lib/server-cache';

/**
 * Meeting Memory Engine (Redis-First, Appwrite Permanent Cold Store)
 *
 * Right-sized architecture (zero unnecessary infrastructure):
 * 1. Partitioning / Sharding:
 *    - Live meeting buffer:     ct:v1:mm:live:{meetingId}   (Upstash Redis, TTL 12h, ZERO DB writes while live)
 *    - Finalized memory cache:  ct:v1:mm:mem:{meetingId}    (Upstash Redis, TTL 24h read-through)
 *    - User Tier-1 index hash:  ct:v1:mm:u:{userId}:idx     (Upstash Redis Hash: meetingId -> compact overview)
 * 2. Chunking:
 *    - Utterances are grouped into bounded semantic chunks (never stored word-by-word in DB).
 * 3. Memory Consolidation:
 *    - Incrementally folds new transcript chunks into one structured MeetingMemory object,
 *      deduplicating repeated points and updating superseded decisions.
 * 4. Lightweight Relationship Mapping:
 *    - Links participants <-> topics <-> decisions <-> actionItems <-> meetingId.
 * 5. Semantic / Keyword Indexing + Hierarchical Retrieval:
 *    - Tier 1 (Broad): All recent meetings' compact overviews from 1 Redis HGETALL (~40ms).
 *    - Tier 2 (Deep): Full consolidated memory (topics, decisions, action items, relationships)
 *      retrieved for the top matched meeting(s) from Redis first, Appwrite DB only on cache miss.
 */

const DATABASE_ID = 'castdb';
const COLLECTION_ID = 'meeting_memories';

// Tight Free-Tier TTLs & caps so Redis storage stays tiny and never leaks orphaned keys
const LIVE_TTL_SEC = 4 * 60 * 60; // 4h max while meeting is actively live
const LIVE_RECONNECT_TTL_SEC = 15 * 60; // 15m grace window after leave/drop so disconnected users recover cleanly, then auto-evicts
const MAX_LIVE_UTTERANCES = 180; // Bounded raw transcript ring buffer inside ct:v1:mm:live:{id} (~35KB max, 0 extra keys)
const MEM_CACHE_TTL_SEC = 6 * 60 * 60; // 6h hot read-through cache (re-warms from Appwrite on miss)
const USER_INDEX_TTL_SEC = 6 * 60 * 60; // 6h Tier-1 user index
const MAX_USER_INDEX_ENTRIES = 15; // Prune older meetings from Redis Hash so it never grows unbounded
const OVERVIEW_L1_TTL_MS = 30_000; // 30s L1 burst cache -> 0 Redis commands on back-to-back AI turns

const liveKey = (meetingId: string) => `ct:v1:mm:live:${meetingId}`;
const memCacheKey = (meetingId: string) => `ct:v1:mm:mem:${meetingId}`;
const userIndexKey = (userId: string) => `ct:v1:mm:u:${userId}:idx`;

export interface TranscriptUtterance {
  id?: string;
  userId?: string;
  speaker: string;
  text: string;
  timestamp: number;
}

export interface MemoryTopic {
  title: string;
  summary: string;
  speakers: string[];
}

export interface MemoryDecision {
  decision: string;
  owner: string;
  topic: string;
}

export interface MemoryActionItem {
  task: string;
  assignee: string;
  dueHint: string;
  topic: string;
}

export interface ConsolidatedMeetingMemory {
  meetingId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  participantIds: string[];
  participants: string[];
  summary: string;
  topics: MemoryTopic[];
  decisions: MemoryDecision[];
  actionItems: MemoryActionItem[];
  keywords: string[];
  chunkCount: number;
  status: 'live' | 'finalized';
  updatedAt: string;
}

export interface MeetingOverviewIndexEntry {
  meetingId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  participants: string[];
  summary: string;
  keywords: string[];
  status: 'live' | 'finalized';
  updatedAt: string;
}

interface LiveMeetingRedisState {
  memory: ConsolidatedMeetingMemory;
  /** Dedup set of utterance fingerprints already processed (capped at 200) */
  seenHashes: string[];
  /** Buffered utterances waiting for the next consolidation pass */
  pendingUtterances: TranscriptUtterance[];
  /** Bounded ring buffer of recent raw utterances (max 180) for instant rejoin / late-join hydration */
  utterances?: TranscriptUtterance[];
  /** Recent chunk digests kept in Redis for live context even before LLM consolidation */
  recentChunks: Array<{ at: string; text: string }>;
}

export interface LiveMeetingRecovery {
  memory: ConsolidatedMeetingMemory;
  utterances: TranscriptUtterance[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'were', 'been',
  'what', 'when', 'where', 'which', 'who', 'whom', 'about', 'into', 'your',
  'their', 'there', 'here', 'will', 'would', 'could', 'should', 'can', 'did',
  'does', 'done', 'just', 'like', 'also', 'some', 'more', 'very', 'then',
  'than', 'they', 'them', 'you', 'our', 'are', 'was', 'has', 'had', 'not',
  'but', 'out', 'all', 'any', 'how', 'why', 'meeting', 'happend', 'happened',
  'tell', 'give', 'show', 'summary', 'summarize', 'recap', 'details', 'ang',
  'mga', 'naman', 'lang', 'yung', 'yun', 'kasi', 'para', 'pero', 'dito',
]);

function normalizeTokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(cleaned));
}

function utteranceHash(u: TranscriptUtterance): string {
  const norm = `${u.speaker.trim().toLowerCase()}|${u.text.trim().toLowerCase().slice(0, 180)}`;
  return crypto.createHash('md5').update(norm).digest('hex').slice(0, 12);
}

function getMemoryDocId(meetingId: string): string {
  return crypto.createHash('md5').update(`mm_${meetingId}`).digest('hex');
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildOverview(m: ConsolidatedMeetingMemory): MeetingOverviewIndexEntry {
  return {
    meetingId: m.meetingId,
    title: m.title,
    startedAt: m.startedAt,
    endedAt: m.endedAt,
    participants: m.participants.slice(0, 20),
    summary: m.summary.slice(0, 320),
    keywords: m.keywords.slice(0, 25),
    status: m.status,
    updatedAt: m.updatedAt,
  };
}

/**
 * Deterministic fallback consolidation (used when utterances are small or LLM times out).
 * Ensures meeting context is NEVER lost even if OpenRouter is slow or rate-limited.
 */
function heuristicConsolidate(
  existing: ConsolidatedMeetingMemory,
  utterances: TranscriptUtterance[]
): ConsolidatedMeetingMemory {
  const newLines = utterances.map((u) => `${u.speaker}: ${u.text.trim()}`).filter(Boolean);
  const combinedSnippet = newLines.join(' ').slice(0, 900);
  const speakersInChunk = Array.from(new Set(utterances.map((u) => u.speaker).filter(Boolean)));

  const nextTopics = [...existing.topics];
  if (combinedSnippet) {
    nextTopics.push({
      title: `Discussion Segment ${existing.chunkCount + 1}`,
      summary: combinedSnippet.slice(0, 360),
      speakers: speakersInChunk,
    });
  }
  const trimmedTopics = nextTopics.slice(-12);

  const summaryParts = trimmedTopics.map((t) => `${t.title}: ${t.summary}`);
  const summary = summaryParts.join(' | ').slice(0, 1800) || existing.summary;

  const keywords = Array.from(
    new Set([
      ...existing.keywords,
      ...normalizeTokens(existing.title),
      ...normalizeTokens(combinedSnippet),
      ...speakersInChunk.flatMap(normalizeTokens),
    ])
  ).slice(0, 40);

  return {
    ...existing,
    summary,
    topics: trimmedTopics,
    keywords,
    chunkCount: existing.chunkCount + 1,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * LLM Memory Consolidation:
 * Merges newly buffered transcript chunks into the existing consolidated memory,
 * deduplicating repeated statements, updating superseded decisions, and extracting
 * structured relationships (speaker <-> topic <-> decision <-> action item).
 */
async function consolidateWithLLM(
  existing: ConsolidatedMeetingMemory,
  utterances: TranscriptUtterance[]
): Promise<ConsolidatedMeetingMemory> {
  if (utterances.length === 0) return existing;

  const formattedChunk = utterances
    .map((u) => {
      const time = u.timestamp
        ? new Date(u.timestamp).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
        : '';
      return `[${time}] ${u.speaker}: ${u.text.trim()}`;
    })
    .join('\n')
    .slice(0, 4500);

  // If the new chunk is tiny (< 40 chars total), skip an LLM round-trip and use fast heuristic
  if (formattedChunk.length < 40 && existing.chunkCount === 0) {
    return heuristicConsolidate(existing, utterances);
  }

  const priorJson = JSON.stringify({
    summary: existing.summary,
    topics: existing.topics.slice(-8),
    decisions: existing.decisions.slice(-12),
    actionItems: existing.actionItems.slice(-12),
  });

  const prompt = `You are a meeting memory consolidation engine. Merge NEW TRANSCRIPT CHUNK into EXISTING MEMORY.
Rules:
- Consolidate & deduplicate repeated points; if a later statement changes or supersedes an earlier decision/plan, update it cleanly.
- Preserve speaker relationships (who raised what topic, who owns each decision/action item).
- Keep everything concise and factual. Never invent facts not in the transcript.
- Support English and Taglish transcripts naturally; output clean English summaries.
- Return STRICT JSON ONLY (no markdown fences, no commentary) matching this exact schema:
{
  "summary": "2-4 sentence executive overview of the entire meeting so far",
  "topics": [{ "title": "short topic name", "summary": "1-2 sentence consolidated point", "speakers": ["Name"] }],
  "decisions": [{ "decision": "what was agreed", "owner": "speaker or Team", "topic": "related topic title" }],
  "actionItems": [{ "task": "concrete next step", "assignee": "speaker or Unassigned", "dueHint": "deadline if mentioned else none", "topic": "related topic title" }],
  "keywords": ["8 to 20 lowercase key terms, names, features, projects"]
}

MEETING TITLE: ${existing.title}
EXISTING MEMORY:
${priorJson}

NEW TRANSCRIPT CHUNK:
${formattedChunk}`;

  try {
    const raw = await Promise.race([
      fetchOpenRouterCompletion([
        { role: 'system', content: 'Return strictly valid JSON only. No markdown, no explanations.' },
        { role: 'user', content: prompt },
      ]),
      new Promise<string>((_, reject) =>
        setTimeout(() => reject(new Error('Consolidation LLM timeout')), 9000)
      ),
    ]);

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON object in consolidation response');
    const parsed = JSON.parse(jsonMatch[0]);

    const topics: MemoryTopic[] = Array.isArray(parsed.topics)
      ? parsed.topics.slice(0, 12).map((t: any) => ({
          title: String(t?.title || 'Topic').slice(0, 120),
          summary: String(t?.summary || '').slice(0, 400),
          speakers: Array.isArray(t?.speakers)
            ? t.speakers.map((s: any) => String(s).slice(0, 60)).slice(0, 10)
            : [],
        }))
      : existing.topics;

    const decisions: MemoryDecision[] = Array.isArray(parsed.decisions)
      ? parsed.decisions.slice(0, 15).map((d: any) => ({
          decision: String(d?.decision || '').slice(0, 260),
          owner: String(d?.owner || 'Team').slice(0, 60),
          topic: String(d?.topic || '').slice(0, 100),
        }))
      : existing.decisions;

    const actionItems: MemoryActionItem[] = Array.isArray(parsed.actionItems)
      ? parsed.actionItems.slice(0, 15).map((a: any) => ({
          task: String(a?.task || '').slice(0, 260),
          assignee: String(a?.assignee || 'Unassigned').slice(0, 60),
          dueHint: String(a?.dueHint || '').slice(0, 60),
          topic: String(a?.topic || '').slice(0, 100),
        }))
      : existing.actionItems;

    const llmKeywords: string[] = Array.isArray(parsed.keywords)
      ? parsed.keywords.map((k: any) => String(k).toLowerCase().trim()).filter(Boolean)
      : [];

    const keywords = Array.from(
      new Set([
        ...normalizeTokens(existing.title),
        ...existing.participants.flatMap(normalizeTokens),
        ...llmKeywords,
      ])
    ).slice(0, 40);

    return {
      ...existing,
      summary: String(parsed.summary || existing.summary || '').slice(0, 2500),
      topics,
      decisions,
      actionItems,
      keywords,
      chunkCount: existing.chunkCount + 1,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    console.warn('[Meeting Memory] LLM consolidation fallback:', (err as Error)?.message);
    return heuristicConsolidate(existing, utterances);
  }
}

/** Update every signed-in participant's Tier-1 Redis meeting index and invalidate their AI context. */
async function syncUserIndices(memory: ConsolidatedMeetingMemory): Promise<void> {
  const overview = buildOverview(memory);
  const userIds = Array.from(new Set(memory.participantIds.filter(Boolean)));
  if (userIds.length === 0) return;

  if (isRedisConfigured()) {
    const cmds: Array<Array<string | number>> = [];
    const serialized = JSON.stringify(overview);
    for (const uid of userIds) {
      cmds.push(['HSET', userIndexKey(uid), memory.meetingId, serialized]);
      cmds.push(['EXPIRE', userIndexKey(uid), USER_INDEX_TTL_SEC]);
    }
    await redisPipeline(cmds);
  }

  // Batch invalidate L1 overviews + AI context keys in ONE single variadic Redis DEL
  const keysToInvalidate: string[] = [];
  for (const uid of userIds) {
    keysToInvalidate.push(`mm-overviews:${uid}`, `ai-context:${uid}`);
  }
  invalidateCache(...keysToInvalidate);
}

function createEmptyMemory(params: {
  meetingId: string;
  title?: string;
  startedAt?: string;
  participants?: string[];
  participantIds?: string[];
}): ConsolidatedMeetingMemory {
  const nowIso = new Date().toISOString();
  const title = (params.title || '').trim() || params.meetingId;
  return {
    meetingId: params.meetingId,
    title,
    startedAt: params.startedAt || nowIso,
    endedAt: nowIso,
    participantIds: Array.from(new Set((params.participantIds || []).filter(Boolean))).slice(0, 50),
    participants: Array.from(new Set((params.participants || []).filter(Boolean))).slice(0, 50),
    summary: '',
    topics: [],
    decisions: [],
    actionItems: [],
    keywords: normalizeTokens(title),
    chunkCount: 0,
    status: 'live',
    updatedAt: nowIso,
  };
}

/**
 * Resolve the friendly meeting title from the `schedules` collection if the client only had an ID.
 * Called ONLY once when finalizing (never during live chunks!).
 */
async function resolveScheduleTitle(meetingId: string, fallbackTitle: string): Promise<string> {
  if (fallbackTitle && fallbackTitle !== meetingId && fallbackTitle !== 'Instant Meeting') {
    return fallbackTitle;
  }
  try {
    const res = await appwrite.databases.listDocuments(DATABASE_ID, 'schedules', [
      Query.equal('meetingId', meetingId),
      Query.select(['title']),
      Query.limit(1),
    ]);
    const found = res.documents[0]?.title;
    if (typeof found === 'string' && found.trim()) return found.trim();
  } catch {
    // Non-fatal
  }
  return fallbackTitle || meetingId;
}

/**
 * LIVE MEETING INGESTION (Redis-ONLY, ZERO Appwrite DB writes!).
 * Deduplicates utterances across participants, buffers chunks, and consolidates
 * incrementally so CastAI even knows what's happening in an ongoing call.
 */
export async function ingestLiveMeetingChunk(params: {
  meetingId: string;
  title?: string;
  startedAt?: string;
  participants?: string[];
  participantIds?: string[];
  utterances: TranscriptUtterance[];
}): Promise<{ buffered: number; consolidated: boolean; chunkCount: number }> {
  const nowIso = new Date().toISOString();
  const cachedLive = await redisGetJson<LiveMeetingRedisState>(liveKey(params.meetingId));
  const existingState: LiveMeetingRedisState = cachedLive || {
    memory: createEmptyMemory(params),
    seenHashes: [],
    pendingUtterances: [],
    utterances: [],
    recentChunks: [],
  };

  // Merge title & participants cleanly (never downgrade a real title back to raw meetingId)
  const mem = existingState.memory;
  if (
    params.title &&
    params.title.trim() &&
    params.title !== params.meetingId &&
    (mem.title === mem.meetingId || mem.title === 'Instant Meeting' || !mem.title)
  ) {
    mem.title = params.title.trim();
  }
  if (params.participants?.length) {
    mem.participants = Array.from(new Set([...mem.participants, ...params.participants])).slice(0, 50);
  }
  if (params.participantIds?.length) {
    mem.participantIds = Array.from(
      new Set([...mem.participantIds, ...params.participantIds.filter(Boolean)])
    ).slice(0, 50);
  }
  mem.status = 'live';
  mem.endedAt = nowIso;
  mem.updatedAt = nowIso;

  // Deduplicate utterances across multiple connected clients in the same call
  const seenSet = new Set(existingState.seenHashes);
  const freshUtterances: TranscriptUtterance[] = [];
  for (const u of params.utterances) {
    if (!u?.text || !u.text.trim()) continue;
    const h = utteranceHash(u);
    if (seenSet.has(h)) continue;
    seenSet.add(h);
    const ts = Number(u.timestamp) || Date.now();
    freshUtterances.push({
      id: typeof u.id === 'string' && u.id.trim() ? u.id.slice(0, 80) : `rec-${h}-${ts}`,
      userId: typeof u.userId === 'string' && u.userId.trim() ? u.userId.slice(0, 80) : undefined,
      speaker: (u.speaker || 'Participant').slice(0, 60),
      text: u.text.trim().slice(0, 500),
      timestamp: ts,
    });
  }

  // Skip unnecessary Redis writes when a duplicate/empty chunk carries nothing new
  if (freshUtterances.length === 0 && cachedLive) {
    return {
      buffered: 0,
      consolidated: false,
      chunkCount: existingState.memory.chunkCount,
    };
  }
  if (freshUtterances.length === 0 && !cachedLive) {
    return {
      buffered: 0,
      consolidated: false,
      chunkCount: 0,
    };
  }

  existingState.seenHashes = Array.from(seenSet).slice(-200);
  existingState.pendingUtterances = [...existingState.pendingUtterances, ...freshUtterances].slice(-45);
  existingState.utterances = [...(existingState.utterances || []), ...freshUtterances].slice(
    -MAX_LIVE_UTTERANCES
  );

  if (freshUtterances.length > 0) {
    const chunkText = freshUtterances.map((u) => `${u.speaker}: ${u.text}`).join(' | ').slice(0, 600);
    existingState.recentChunks = [
      ...existingState.recentChunks,
      { at: nowIso, text: chunkText },
    ].slice(-6);
  }

  // Trigger consolidation when enough new content has accumulated (~10 utterances or ~700 chars)
  const hadSummaryBefore = Boolean(existingState.memory.summary);
  const pendingChars = existingState.pendingUtterances.reduce((sum, u) => sum + u.text.length, 0);
  let consolidated = false;
  if (existingState.pendingUtterances.length >= 10 || pendingChars >= 700) {
    existingState.memory = await consolidateWithLLM(existingState.memory, existingState.pendingUtterances);
    existingState.pendingUtterances = [];
    consolidated = true;
  } else if (!hadSummaryBefore && existingState.pendingUtterances.length > 0) {
    // Keep a lightweight live summary immediately visible even after the first few sentences
    const preview = existingState.pendingUtterances
      .map((u) => `${u.speaker}: ${u.text}`)
      .join(' ')
      .slice(0, 500);
    existingState.memory.summary = preview;
    existingState.memory.keywords = Array.from(
      new Set([...existingState.memory.keywords, ...normalizeTokens(preview)])
    ).slice(0, 30);
  }

  // Persist ONLY to Upstash Redis (zero Appwrite DB calls!)
  await redisSetJson(liveKey(params.meetingId), existingState, LIVE_TTL_SEC);

  // Only push Tier-1 user index updates when newly consolidated or on first live summary
  // (avoids burning HSET/EXPIRE/DEL commands on every minor interim chunk!)
  if (consolidated || (!hadSummaryBefore && Boolean(existingState.memory.summary))) {
    await syncUserIndices(existingState.memory);
  }

  return {
    buffered: freshUtterances.length,
    consolidated,
    chunkCount: existingState.memory.chunkCount,
  };
}

/**
 * FINALIZE MEETING MEMORY (Called once on hangup / call end):
 * 1. Folds any remaining buffered utterances in Redis into the consolidated memory.
 * 2. Performs ONE single upsert to Appwrite `meeting_memories` (permanent cold storage).
 * 3. Warms the Redis read-through cache + Tier-1 user index hashes (zero stale data!).
 */
export async function finalizeMeetingMemory(params: {
  meetingId: string;
  title?: string;
  startedAt?: string;
  participants?: string[];
  participantIds?: string[];
  utterances?: TranscriptUtterance[];
  /** True only when the entire call has permanently ended (e.g. End Call for Everyone). */
  callEnded?: boolean;
}): Promise<ConsolidatedMeetingMemory | null> {
  const nowIso = new Date().toISOString();
  const liveState = await redisGetJson<LiveMeetingRedisState>(liveKey(params.meetingId));

  const seenSet = new Set(liveState?.seenHashes || []);
  const pending: TranscriptUtterance[] = [...(liveState?.pendingUtterances || [])];
  const freshUtterances: TranscriptUtterance[] = [];

  for (const u of params.utterances || []) {
    if (!u?.text || !u.text.trim()) continue;
    const h = utteranceHash(u);
    if (seenSet.has(h)) continue;
    seenSet.add(h);
    const ts = Number(u.timestamp) || Date.now();
    const cleaned: TranscriptUtterance = {
      id: typeof u.id === 'string' && u.id.trim() ? u.id.slice(0, 80) : `rec-${h}-${ts}`,
      userId: typeof u.userId === 'string' && u.userId.trim() ? u.userId.slice(0, 80) : undefined,
      speaker: (u.speaker || 'Participant').slice(0, 60),
      text: u.text.trim().slice(0, 500),
      timestamp: ts,
    };
    pending.push(cleaned);
    freshUtterances.push(cleaned);
  }

  const preservedUtterances = [...(liveState?.utterances || []), ...freshUtterances].slice(
    -MAX_LIVE_UTTERANCES
  );

  let memory: ConsolidatedMeetingMemory = liveState?.memory || createEmptyMemory(params);

  // Merge any additional metadata passed at finalize time
  if (params.participants?.length) {
    memory.participants = Array.from(new Set([...memory.participants, ...params.participants])).slice(0, 50);
  }
  if (params.participantIds?.length) {
    memory.participantIds = Array.from(
      new Set([...memory.participantIds, ...params.participantIds.filter(Boolean)])
    ).slice(0, 50);
  }
  memory.title = await resolveScheduleTitle(params.meetingId, params.title || memory.title);

  // Nothing was ever spoken/transcribed in this meeting -> skip persisting empty shell
  if (pending.length === 0 && !memory.summary && memory.topics.length === 0) {
    return null;
  }

  if (pending.length > 0) {
    memory = await consolidateWithLLM(memory, pending);
  }

  memory.status = 'finalized';
  memory.endedAt = nowIso;
  memory.updatedAt = nowIso;
  memory.keywords = Array.from(
    new Set([...memory.keywords, ...normalizeTokens(memory.title)])
  ).slice(0, 40);

  // 1. Single upsert to Appwrite `meeting_memories`
  const docId = getMemoryDocId(params.meetingId);
  const packedMemoryJson = JSON.stringify({
    topics: memory.topics,
    decisions: memory.decisions,
    actionItems: memory.actionItems,
  }).slice(0, 31_500);

  const dbPayload = {
    meetingId: memory.meetingId,
    title: memory.title.slice(0, 255),
    startedAt: memory.startedAt,
    endedAt: memory.endedAt,
    participantIds: memory.participantIds.slice(0, 50),
    participants: JSON.stringify(memory.participants).slice(0, 2000),
    summary: memory.summary.slice(0, 4000),
    memoryJson: packedMemoryJson,
    keywords: memory.keywords.join(',').slice(0, 2000),
    chunkCount: memory.chunkCount,
    status: 'finalized',
    updatedAt: memory.updatedAt,
  };

  try {
    await appwrite.databases.updateDocument(DATABASE_ID, COLLECTION_ID, docId, dbPayload);
  } catch (err: any) {
    if (err?.code === 404) {
      await appwrite.databases.createDocument(DATABASE_ID, COLLECTION_ID, docId, dbPayload);
    } else {
      console.error('[Meeting Memory] Appwrite persist failed (still preserved in Redis):', err);
    }
  }

  // 2. Warm Redis read-through cache.
  //    - If the meeting explicitly ended (`callEnded: true`), delete the live buffer immediately.
  //    - Otherwise (single participant disconnected/refreshed/left mid-call), shrink the live
  //      buffer's TTL to a tight 15m reconnect window so they recover transcripts & CastAI context
  //      if they rejoin, while auto-evicting cleanly if the call truly finished.
  await redisSetJson(memCacheKey(params.meetingId), memory, MEM_CACHE_TTL_SEC);
  if (params.callEnded) {
    void redisDel(liveKey(params.meetingId));
  } else if (preservedUtterances.length > 0) {
    const reconnectState: LiveMeetingRedisState = {
      memory,
      seenHashes: Array.from(seenSet).slice(-200),
      pendingUtterances: [],
      utterances: preservedUtterances,
      recentChunks: liveState?.recentChunks || [],
    };
    void redisSetJson(liveKey(params.meetingId), reconnectState, LIVE_RECONNECT_TTL_SEC);
  } else {
    void redisDel(liveKey(params.meetingId));
  }
  await syncUserIndices(memory);

  return memory;
}

/**
 * Live-ONLY Recovery Read (1 single Redis GET, 0 Appwrite DB queries):
 * Used when a participant reconnects after bad internet / page refresh / late join,
 * and by in-meeting CastAI (`/api/cast-ai`).
 * Strictly reads `ct:v1:mm:live:{meetingId}` ONLY — never pulls old ended meetings from DB,
 * guaranteeing zero stale cross-session transcript leaks if a room link is reused later.
 */
export async function getLiveMeetingRecovery(
  meetingId: string
): Promise<LiveMeetingRecovery | null> {
  if (!meetingId || !isRedisConfigured()) return null;
  const live = await redisGetJson<LiveMeetingRedisState>(liveKey(meetingId));
  if (!live) return null;

  const utterances = Array.isArray(live.utterances) ? live.utterances : [];
  const hasMemory = Boolean(
    live.memory &&
      (live.memory.summary ||
        live.memory.topics?.length > 0 ||
        live.memory.decisions?.length > 0 ||
        live.memory.actionItems?.length > 0)
  );

  if (utterances.length === 0 && !hasMemory) return null;

  return {
    memory: live.memory,
    utterances,
  };
}

function docToMemory(doc: any): ConsolidatedMeetingMemory {
  const packed = safeJsonParse<{
    topics?: MemoryTopic[];
    decisions?: MemoryDecision[];
    actionItems?: MemoryActionItem[];
  }>(doc.memoryJson, {});

  return {
    meetingId: doc.meetingId,
    title: doc.title,
    startedAt: doc.startedAt,
    endedAt: doc.endedAt,
    participantIds: Array.isArray(doc.participantIds) ? doc.participantIds : [],
    participants: safeJsonParse<string[]>(doc.participants, []),
    summary: doc.summary || '',
    topics: Array.isArray(packed.topics) ? packed.topics : safeJsonParse<MemoryTopic[]>(doc.topics, []),
    decisions: Array.isArray(packed.decisions) ? packed.decisions : [],
    actionItems: Array.isArray(packed.actionItems) ? packed.actionItems : [],
    keywords:
      typeof doc.keywords === 'string'
        ? doc.keywords
            .split(',')
            .map((k: string) => k.trim())
            .filter(Boolean)
        : [],
    chunkCount: Number(doc.chunkCount || 0),
    status: doc.status === 'live' ? 'live' : 'finalized',
    updatedAt: doc.updatedAt || doc.endedAt || '',
  };
}

/**
 * Tier-2 Direct Memory Read:
 * Uses ONE single Redis `MGET` for `[liveKey, memCacheKey]` (1 command total!),
 * falling back to Appwrite DB only on a miss and warming Redis cleanly.
 */
export async function getMeetingMemory(meetingId: string): Promise<ConsolidatedMeetingMemory | null> {
  if (isRedisConfigured()) {
    const [live, cached] = await redisMGetJson<any>(liveKey(meetingId), memCacheKey(meetingId));
    if (live?.memory && (live.memory.summary || live.memory.topics?.length > 0)) {
      return live.memory as ConsolidatedMeetingMemory;
    }
    if (cached) {
      return cached as ConsolidatedMeetingMemory;
    }
  }

  // Cache miss -> single indexed Appwrite lookup & warm Redis
  try {
    const doc = await appwrite.databases.getDocument(
      DATABASE_ID,
      COLLECTION_ID,
      getMemoryDocId(meetingId)
    );
    const mem = docToMemory(doc);
    void redisSetJson(memCacheKey(meetingId), mem, MEM_CACHE_TTL_SEC);
    return mem;
  } catch (err: any) {
    if (err?.code === 404) return null;
    console.warn('[Meeting Memory] DB read failed:', err?.message);
    return null;
  }
}

/**
 * Tier-1 Broad Overview Retrieval for a User:
 * 1. Checks 30s L1 memory cache (0 Redis commands on back-to-back AI messages).
 * 2. On L1 miss, reads Redis Hash `ct:v1:mm:u:{userId}:idx` (1 Redis command, 0 DB calls)
 *    and prunes any excess entries beyond MAX_USER_INDEX_ENTRIES so the hash stays bounded.
 * 3. Only on a Redis miss queries Appwrite `meeting_memories` (projected columns) & warms Redis.
 */
export async function getUserMeetingOverviews(
  userId: string
): Promise<MeetingOverviewIndexEntry[]> {
  if (!userId) return [];

  const l1Key = `mm-overviews:${userId}`;
  const l1Hit = getCached<MeetingOverviewIndexEntry[]>(l1Key);
  if (l1Hit !== undefined) return l1Hit;

  if (isRedisConfigured()) {
    const hash = await redisHGetAllJson<MeetingOverviewIndexEntry>(userIndexKey(userId));
    if (hash && Object.keys(hash).length > 0) {
      const sorted = Object.values(hash).sort(
        (a, b) => new Date(b.endedAt || b.updatedAt).getTime() - new Date(a.endedAt || a.updatedAt).getTime()
      );
      // Self-pruning leak guard: keep at most MAX_USER_INDEX_ENTRIES per user in Redis
      if (sorted.length > MAX_USER_INDEX_ENTRIES) {
        const excessIds = sorted.slice(MAX_USER_INDEX_ENTRIES).map((e) => e.meetingId);
        void redisPipeline([['HDEL', userIndexKey(userId), ...excessIds]]);
      }
      const bounded = sorted.slice(0, MAX_USER_INDEX_ENTRIES);
      setCached(l1Key, bounded, OVERVIEW_L1_TTL_MS);
      return bounded;
    }
  }

  // Redis miss -> query Appwrite once with explicit projection (no SELECT *)
  try {
    const res = await appwrite.databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
      Query.contains('participantIds', userId),
      Query.orderDesc('endedAt'),
      Query.select([
        'meetingId',
        'title',
        'startedAt',
        'endedAt',
        'participants',
        'summary',
        'keywords',
        'status',
        'updatedAt',
      ]),
      Query.limit(MAX_USER_INDEX_ENTRIES),
    ]);

    const entries: MeetingOverviewIndexEntry[] = res.documents.map((doc: any) => ({
      meetingId: doc.meetingId,
      title: doc.title,
      startedAt: doc.startedAt,
      endedAt: doc.endedAt,
      participants: safeJsonParse<string[]>(doc.participants, []),
      summary: (doc.summary || '').slice(0, 320),
      keywords:
        typeof doc.keywords === 'string'
          ? doc.keywords
              .split(',')
              .map((k: string) => k.trim())
              .filter(Boolean)
          : [],
      status: doc.status === 'live' ? 'live' : 'finalized',
      updatedAt: doc.updatedAt || doc.endedAt || '',
    }));

    // Warm Redis Hash in 1 single pipeline (only if entries exist; empty users cost 0 writes!)
    if (isRedisConfigured() && entries.length > 0) {
      const cmds: Array<Array<string | number>> = [];
      for (const e of entries) {
        cmds.push(['HSET', userIndexKey(userId), e.meetingId, JSON.stringify(e)]);
      }
      cmds.push(['EXPIRE', userIndexKey(userId), USER_INDEX_TTL_SEC]);
      void redisPipeline(cmds);
    }

    setCached(l1Key, entries, OVERVIEW_L1_TTL_MS);
    return entries;
  } catch (err: any) {
    console.warn('[Meeting Memory] Tier-1 overview DB lookup failed:', err?.message);
    return [];
  }
}

/**
 * Lightweight Semantic / Keyword Scorer for Hierarchical Retrieval:
 * Scores each meeting in Tier-1 against the user's question (title match + keyword overlap +
 * participant match + summary token overlap + recency bias).
 */
function scoreMeetingRelevance(entry: MeetingOverviewIndexEntry, query: string): number {
  const qLower = query.toLowerCase();
  const qTokens = normalizeTokens(query);
  let score = 0;

  // Direct title phrase match (e.g. "Hola Meeting" -> "hola")
  const titleLower = entry.title.toLowerCase().trim();
  if (titleLower && titleLower.length >= 2 && qLower.includes(titleLower)) {
    score += 12;
  }

  const titleTokens = normalizeTokens(entry.title);
  const keywordSet = new Set(entry.keywords.map((k) => k.toLowerCase()));
  const participantTokens = new Set(entry.participants.flatMap(normalizeTokens));
  const summaryTokens = new Set(normalizeTokens(entry.summary));

  for (const tok of qTokens) {
    if (titleTokens.some((t) => t === tok || t.includes(tok) || tok.includes(t))) score += 5;
    if (keywordSet.has(tok)) score += 3;
    if (participantTokens.has(tok)) score += 3;
    if (summaryTokens.has(tok)) score += 1.5;
  }

  // If user asks generically about "today's meeting" / "last meeting" / "latest meeting"
  const genericMeetingAsk =
    /\b(last|latest|recent|today'?s?|previous|our|the)\s+(meeting|call|sync|discussion)\b/i.test(query) ||
    /\bwhat\s+happen(ed|d)?\b/i.test(query);
  if (genericMeetingAsk) {
    score += 1;
  }

  // Small recency boost for live or very recent meetings
  if (entry.status === 'live') score += 0.8;
  const ageHours = (Date.now() - new Date(entry.endedAt || entry.updatedAt).getTime()) / 3_600_000;
  if (ageHours >= 0 && ageHours <= 24) score += 0.5;

  return score;
}

/**
 * Hierarchical Retrieval for CastAI Prompt Injection:
 * - Always injects Tier-1 broad overviews of the user's recent meetings (fast, compact).
 * - Automatically expands Tier-2 full consolidated memory (topics, decisions, action items,
 *   speaker relationships) for the top 1-2 meetings relevant to the user's question!
 */
export async function buildMeetingMemoryPromptSection(
  userId: string,
  userQuery: string
): Promise<string> {
  if (!userId) return '';

  const overviews = await getUserMeetingOverviews(userId);
  if (overviews.length === 0) {
    return 'Meeting Memories (Live & Past):\nNone recorded yet.';
  }

  const tier1Lines = overviews
    .slice(0, 10)
    .map(
      (m) =>
        `- [${m.status === 'live' ? 'LIVE NOW' : 'PAST'}] "${m.title}" (ID: ${m.meetingId}, Date: ${m.startedAt}, Participants: ${m.participants.join(', ') || 'Unknown'}): ${m.summary || 'In progress'}`
    )
    .join('\n');

  // Rank meetings against the current user question to decide which deserve Tier-2 deep detail
  const ranked = overviews
    .map((entry) => ({ entry, score: scoreMeetingRelevance(entry, userQuery) }))
    .filter((r) => r.score >= 1.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  if (ranked.length === 0) {
    return `Meeting Memories Overview (Tier 1 - Live & Past):\n${tier1Lines}`;
  }

  const detailedMemories = (
    await Promise.all(ranked.map((r) => getMeetingMemory(r.entry.meetingId)))
  ).filter((m): m is ConsolidatedMeetingMemory => Boolean(m));

  if (detailedMemories.length === 0) {
    return `Meeting Memories Overview (Tier 1 - Live & Past):\n${tier1Lines}`;
  }

  const tier2Blocks = detailedMemories
    .map((m) => {
      const topicsStr =
        m.topics.length > 0
          ? m.topics
              .map(
                (t) =>
                  `  * ${t.title} (${t.speakers.join(', ') || 'Participants'}): ${t.summary}`
              )
              .join('\n')
          : '  * None';

      const decisionsStr =
        m.decisions.length > 0
          ? m.decisions
              .map(
                (d) =>
                  `  * ${d.decision} [Owner: ${d.owner}${d.topic ? `, Topic: ${d.topic}` : ''}]`
              )
              .join('\n')
          : '  * None';

      const actionsStr =
        m.actionItems.length > 0
          ? m.actionItems
              .map(
                (a) =>
                  `  * ${a.task} [Assignee: ${a.assignee}${a.dueHint && a.dueHint !== 'none' ? `, Due: ${a.dueHint}` : ''}${a.topic ? `, Topic: ${a.topic}` : ''}]`
              )
              .join('\n')
          : '  * None';

      return `Detailed Memory for "${m.title}" (${m.status === 'live' ? 'LIVE IN PROGRESS' : 'FINALIZED'}, ID: ${m.meetingId}):
  Participants: ${m.participants.join(', ') || 'Unknown'}
  Summary: ${m.summary}
  Key Topics:
${topicsStr}
  Decisions (Relationships):
${decisionsStr}
  Action Items (Relationships):
${actionsStr}`;
    })
    .join('\n\n');

  return `Meeting Memories Overview (Tier 1 - Live & Past):
${tier1Lines}

Matched Meeting Detailed Context (Tier 2 - Consolidated Memory):
${tier2Blocks}`;
}
