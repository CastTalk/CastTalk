import { NextResponse } from 'next/server';
import { fetchOpenRouterCompletion, OpenRouterMessage } from '@/lib/openrouter';
import { getCaller } from '@/lib/caller';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import {
  ConsolidatedMeetingMemory,
  getLiveMeetingRecovery,
  TranscriptUtterance,
} from '@/lib/meeting-memory';

// Never prerender at build time: every request needs the live session/DB.
export const dynamic = 'force-dynamic';

const MAX_TRANSCRIPT_CHARS = 12_000;

function formatConsolidatedLiveMemory(memory: ConsolidatedMeetingMemory | null): string {
  if (!memory) return '';
  const parts: string[] = [];
  if (memory.summary) {
    parts.push(`Summary so far: ${memory.summary}`);
  }
  if (memory.topics?.length) {
    const topicLines = memory.topics
      .slice(-8)
      .map((t) => `- ${t.title}: ${t.summary}${t.speakers?.length ? ` (${t.speakers.join(', ')})` : ''}`);
    parts.push(`Key topics:\n${topicLines.join('\n')}`);
  }
  if (memory.decisions?.length) {
    const decLines = memory.decisions
      .slice(-10)
      .map((d) => `- ${d.decision} [Owner: ${d.owner || 'Team'}]`);
    parts.push(`Decisions made:\n${decLines.join('\n')}`);
  }
  if (memory.actionItems?.length) {
    const actLines = memory.actionItems
      .slice(-10)
      .map(
        (a) =>
          `- ${a.task} [Assignee: ${a.assignee || 'Unassigned'}${a.dueHint && a.dueHint !== 'none' ? `, Due: ${a.dueHint}` : ''}]`
      );
    parts.push(`Action items:\n${actLines.join('\n')}`);
  }
  return parts.join('\n\n').slice(0, 4500);
}

function mergeUtterances(
  redisUtterances: TranscriptUtterance[],
  clientTranscripts: any[]
): TranscriptUtterance[] {
  const combined: TranscriptUtterance[] = [];
  const seenIds = new Set<string>();
  const seenFingerprints = new Set<string>();

  const pushUnique = (u: any) => {
    const text = typeof u?.text === 'string' ? u.text.trim() : '';
    if (!text) return;
    const speaker = typeof u?.speaker === 'string' && u.speaker.trim() ? u.speaker.trim().slice(0, 60) : 'Participant';
    const timestamp = Number(u?.timestamp) || Date.now();
    const id = typeof u?.id === 'string' && u.id.trim() ? u.id.trim() : '';
    const fp = `${speaker.toLowerCase()}|${text.toLowerCase().slice(0, 160)}`;

    if (id && seenIds.has(id)) return;
    if (seenFingerprints.has(fp)) return;

    if (id) seenIds.add(id);
    seenFingerprints.add(fp);
    combined.push({ id: id || undefined, speaker, text: text.slice(0, 600), timestamp });
  };

  for (const u of redisUtterances) pushUnique(u);
  for (const u of clientTranscripts) pushUnique(u);

  return combined.sort((a, b) => a.timestamp - b.timestamp);
}

export async function POST(req: Request) {
  // In-call assistant: members, or guests with a valid signed session (it's a
  // public route so guests in a call can use it — never anonymous callers).
  const caller = getCaller();
  if (!caller) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const rl = checkRateLimit({
    namespace: 'api:cast-ai',
    identifier: caller.id,
    limit: 15,
    windowMs: 60_000,
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

  try {
    const body = await req.json();
    // Keep requests bounded (prompt size drives model cost & latency)
    const messages = Array.isArray(body?.messages) ? body.messages.slice(-20) : [];
    const clientTranscripts = Array.isArray(body?.transcripts) ? body.transcripts.slice(-300) : [];
    const userName = typeof body?.userName === 'string' ? body.userName.slice(0, 60) : undefined;
    const meetingId = typeof body?.meetingId === 'string' ? body.meetingId.trim().slice(0, 64) : '';

    // 1 single Redis GET on the active live key (0 DB queries, never reads stale past meetings).
    // Ensures reconnected / late-joining participants still have full meeting memory + earlier utterances.
    const liveRecovery = meetingId ? await getLiveMeetingRecovery(meetingId) : null;
    const mergedTranscripts = mergeUtterances(liveRecovery?.utterances || [], clientTranscripts);
    const consolidatedSection = formatConsolidatedLiveMemory(liveRecovery?.memory || null);

    // Windowed transcript formatting: keep the most recent lines within character budget
    const lines: string[] = [];
    let charCount = 0;
    for (let i = mergedTranscripts.length - 1; i >= 0; i--) {
      const t = mergedTranscripts[i];
      const time = new Date(t.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const line = `[${time}] ${t.speaker}: ${t.text}`;
      if (charCount + line.length + 1 > MAX_TRANSCRIPT_CHARS) break;
      lines.push(line);
      charCount += line.length + 1;
    }
    const formattedTranscripts = lines.reverse().join('\n');

    const memoryBlock = consolidatedSection
      ? `\nCONSOLIDATED MEETING MEMORY SO FAR (covers earlier discussion too):\n${consolidatedSection}\n`
      : '';

    const systemPrompt = `You are CastAI, an intelligent, concise, and helpful in-call AI assistant for CastTalk video meetings.
You have real-time memory and context awareness of everything spoken in this meeting.
The participant you are assisting is ${userName || 'the user'}.
${memoryBlock}
RECENT MEETING TRANSCRIPTS IN MEMORY:
${formattedTranscripts && formattedTranscripts.trim().length > 0 ? formattedTranscripts : '(No transcripts recorded yet in this meeting)'}

STRICT GUARDRAILS & POLICIES (MANDATORY):
1. ZERO TOLERANCE for cursing, profanity, bad words, vulgarity, offensive, unethical, or harmful content. Never generate inappropriate, toxic, or unethical statements under any circumstances.
2. Maintain a polite, professional, and respectful tone at all times.
3. NO CORPORATE BUZZWORDS OR JARGON: Do NOT use pretentious buzzwords, marketing hype, or superficial filler words. Speak simply, clearly, and naturally.
4. BE CONCISE AND DIRECT: Do NOT be overly talkative, verbose, or flowery. Get straight to the point with high-value answers.
5. Use **bold** sparingly for key labels or headings when helpful, and format lists using clean dashes (-) or numbers (1., 2.).
6. NO INTERNAL THINKING OUTPUT: Never output internal thoughts, chain-of-thought, or headers like "Here's a thinking process:". Respond ONLY with the final user-facing response.`;

    const fullMessages: OpenRouterMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(messages || []).map((m: any) => ({
        role: m.role as 'user' | 'assistant' | 'system',
        content: m.content,
      })),
    ];

    let reply = await fetchOpenRouterCompletion(fullMessages);
    if (reply) {
      // 1. Strip internal reasoning/thinking dumps if emitted by reasoning models
      reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, '');
      reply = reply.replace(/Here'?s a thinking process:[\s\S]*?(?=\n\n|\n[0-9]+\.|\n[A-Z]|$)/gi, '');
      if (reply.includes("Here's a thinking process:")) {
        const parts = reply.split(/(?:Here'?s a thinking process:|1\.\s+Analyze User Input:)/i);
        reply = parts[parts.length - 1];
      }

      reply = reply.trim();
    }
    return NextResponse.json(
      { reply },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error: any) {
    console.error('[CastAI API Error]:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to generate CastAI response' },
      { status: 500 }
    );
  }
}
