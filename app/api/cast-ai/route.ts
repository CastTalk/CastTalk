import { NextResponse } from 'next/server';
import { fetchOpenRouterCompletion, OpenRouterMessage } from '@/lib/openrouter';
import { getCaller } from '@/lib/caller';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

// Never prerender at build time: every request needs the live session/DB.
export const dynamic = 'force-dynamic';

const MAX_TRANSCRIPT_CHARS = 12_000;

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
    const transcripts = Array.isArray(body?.transcripts) ? body.transcripts.slice(-300) : [];
    const userName = typeof body?.userName === 'string' ? body.userName.slice(0, 60) : undefined;

    // Windowed transcript formatting: keep the most recent lines within character budget
    const lines: string[] = [];
    let charCount = 0;
    for (let i = transcripts.length - 1; i >= 0; i--) {
      const t = transcripts[i];
      const time = new Date(t.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const line = `[${time}] ${t.speaker}: ${t.text}`;
      if (charCount + line.length + 1 > MAX_TRANSCRIPT_CHARS) break;
      lines.push(line);
      charCount += line.length + 1;
    }
    const formattedTranscripts = lines.reverse().join('\n');

    const systemPrompt = `You are CastAI, an intelligent, concise, and helpful in-call AI assistant for Bloom.io video meetings.
You have real-time memory and context awareness of everything spoken in this meeting.
The participant you are assisting is ${userName || 'the user'}.

CURRENT MEETING TRANSCRIPTS IN MEMORY:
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
    return NextResponse.json({ reply });
  } catch (error: any) {
    console.error('[CastAI API Error]:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to generate CastAI response' },
      { status: 500 }
    );
  }
}
