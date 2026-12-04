'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  ArrowUp,
  Copy,
  Check,
  ClosedCaptioning,
  Plus,
  History,
  Trash,
  ChatCircle,
} from '@/components/icons';
import { cn } from '@/lib/utils';
import CastAIMascot from '@/components/CastAIMascot';
import FormattedAIText from '@/components/FormattedAIText';
import type { TranscriptItem } from './GoogleMeetTranscriptsSidebar';

export interface MeetingAIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface MeetingAIChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: MeetingAIChatMessage[];
}

interface GoogleMeetCastAISidebarProps {
  onClose: () => void;
  meetingId?: string;
  transcripts: TranscriptItem[];
  userName?: string;
  onOpenTranscripts?: () => void;
  /** Controlled per-meeting chat threads (scoped strictly to this call.id in MeetingRoom) */
  threads: MeetingAIChatThread[];
  activeThreadId: string | null;
  onThreadsChange: React.Dispatch<React.SetStateAction<MeetingAIChatThread[]>>;
  onSelectThread: (threadId: string | null) => void;
  /** Removes redundant outer card frame when rendered inside the mobile Vaul Drawer */
  inDrawer?: boolean;
}

function makeThreadTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (clean.length <= 44) return clean || 'New chat';
  return `${clean.slice(0, 44).trimEnd()}...`;
}

export const GoogleMeetCastAISidebar: React.FC<GoogleMeetCastAISidebarProps> = ({
  onClose,
  meetingId,
  transcripts,
  userName = 'You',
  onOpenTranscripts,
  threads,
  activeThreadId,
  onThreadsChange,
  onSelectThread,
  inDrawer = false,
}) => {
  const [input, setInput] = useState('');
  const [loadingThreadId, setLoadingThreadId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) || null
    : null;
  const messages = activeThread?.messages ?? [];
  const loading = Boolean(loadingThreadId && loadingThreadId === activeThread?.id);

  useEffect(() => {
    if (!showHistory && scrollRef.current) {
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [messages.length, loading, showHistory, activeThreadId]);

  const handleStartNewChat = () => {
    onSelectThread(null);
    setShowHistory(false);
    setInput('');
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const handleDeleteThread = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    onThreadsChange((prev) => prev.filter((t) => t.id !== id));
    if (activeThreadId === id) {
      onSelectThread(null);
    }
  };

  const handleSend = async (textToSend?: string) => {
    const query = (textToSend || input).trim();
    if (!query || loadingThreadId) return;

    const now = Date.now();
    const userMessage: MeetingAIChatMessage = {
      id: `msg-user-${now}`,
      role: 'user',
      content: query,
      timestamp: now,
    };

    let targetThreadId = activeThread?.id ?? null;
    const priorMessages = activeThread?.messages ?? [];
    const nextMessages = [...priorMessages, userMessage];

    if (!targetThreadId) {
      targetThreadId = `mchat-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const created: MeetingAIChatThread = {
        id: targetThreadId,
        title: makeThreadTitle(query),
        createdAt: now,
        updatedAt: now,
        messages: nextMessages,
      };
      onThreadsChange((prev) => [created, ...prev]);
      onSelectThread(targetThreadId);
    } else {
      const tid = targetThreadId;
      onThreadsChange((prev) =>
        prev.map((t) =>
          t.id === tid ? { ...t, updatedAt: now, messages: nextMessages } : t
        )
      );
    }

    setShowHistory(false);
    setInput('');
    setLoadingThreadId(targetThreadId);

    try {
      const res = await fetch('/api/cast-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          meetingId,
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
          transcripts,
          userName,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to get answer from CastAI');
      }

      const cleanedReply = (data.reply || 'No response received.').trim();
      const replyTime = Date.now();
      const aiMsg: MeetingAIChatMessage = {
        id: `msg-ai-${replyTime}`,
        role: 'assistant',
        content: cleanedReply,
        timestamp: replyTime,
      };

      const tid = targetThreadId;
      onThreadsChange((prev) =>
        prev.map((t) =>
          t.id === tid
            ? { ...t, updatedAt: replyTime, messages: [...t.messages, aiMsg] }
            : t
        )
      );
    } catch (err: any) {
      const errTime = Date.now();
      const errMsg: MeetingAIChatMessage = {
        id: `msg-err-${errTime}`,
        role: 'assistant',
        content: `Unable to reach CastAI right now: ${err.message || 'Please try again.'}`,
        timestamp: errTime,
      };
      const tid = targetThreadId;
      onThreadsChange((prev) =>
        prev.map((t) =>
          t.id === tid
            ? { ...t, updatedAt: errTime, messages: [...t.messages, errMsg] }
            : t
        )
      );
    } finally {
      setLoadingThreadId(null);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  const quickPrompts = [
    'Summarize the meeting so far',
    'List the key action items and owners',
    'Who spoke and what was decided?',
  ];

  return (
    <div
      className={cn(
        'relative flex h-full w-full flex-col overflow-hidden text-white select-none',
        inDrawer
          ? 'bg-transparent'
          : 'rounded-2xl border border-white/[0.08] bg-[#161618] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.75)]'
      )}
    >
      {/* Subtle warm ember ambience in top-right corner */}
      <div
        aria-hidden
        className="pointer-events-none absolute -right-16 -top-16 size-48 rounded-full bg-[radial-gradient(closest-side,rgba(249,115,22,0.16),transparent)] blur-2xl"
      />

      {/* Header */}
      <div className="relative z-10 flex shrink-0 items-center justify-between border-b border-white/[0.07] px-5 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <CastAIMascot mood={loading ? 'thinking' : 'idle'} size={24} animate={loading} />
          <h2 className="m-0 font-pixel text-[17px] font-normal leading-none tracking-tight text-white">
            CastAI
          </h2>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className={cn(
              'relative flex h-8 items-center gap-1.5 rounded-lg px-2 font-mono text-[11px] transition-colors cursor-pointer',
              showHistory
                ? 'bg-[#f97316]/20 text-[#fdba74]'
                : 'text-white/55 hover:bg-white/[0.07] hover:text-white'
            )}
            title="This meeting's chat history"
          >
            <History size={15} weight="bold" />
            {threads.length > 0 && (
              <span className="rounded bg-white/10 px-1 py-0.5 text-[9.5px] leading-none text-white/80">
                {threads.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleStartNewChat}
            className="flex size-8 items-center justify-center rounded-lg text-white/55 transition-colors hover:bg-white/[0.07] hover:text-[#fdba74] cursor-pointer"
            title="New chat in this meeting"
          >
            <Plus size={15} weight="bold" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="flex size-8 items-center justify-center rounded-lg text-white/55 transition-colors hover:bg-white/[0.07] hover:text-white cursor-pointer"
            title="Close CastAI"
          >
            <X size={16} weight="bold" />
          </button>
        </div>
      </div>

      {/* Layered Context Bar (Kole Jain style) */}
      <div className="relative z-10 flex shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#1c1b1e] px-4 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={cn(
              'size-1.5 shrink-0',
              transcripts.length > 0 ? 'bg-[#f97316]' : 'bg-white/30'
            )}
          />
          <span className="truncate font-mono text-[11px] text-white/60">
            {showHistory
              ? `Meeting history · ${threads.length} ${threads.length === 1 ? 'chat' : 'chats'}`
              : transcripts.length > 0
                ? `${transcripts.length} transcript lines in memory`
                : 'No transcripts captured yet'}
          </span>
        </div>
        {onOpenTranscripts && (
          <button
            type="button"
            onClick={onOpenTranscripts}
            className="ml-2 flex shrink-0 items-center gap-1 font-mono text-[11px] text-[#fdba74] transition-colors hover:text-[#fed7aa] cursor-pointer"
          >
            <ClosedCaptioning size={13} weight="bold" />
            <span>Transcripts</span>
          </button>
        )}
      </div>

      {/* Body: Meeting-Scoped History View OR Active Chat Stream */}
      {showHistory ? (
        <div className="relative z-10 flex-1 overflow-y-auto px-4 py-4 space-y-2 min-h-0">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="font-mono text-[10px] uppercase tracking-wider text-white/40">
              Current meeting only
            </span>
            <button
              type="button"
              onClick={handleStartNewChat}
              className="flex items-center gap-1 rounded-full border border-[#f97316]/30 bg-[#f97316]/15 px-2.5 py-1 font-mono text-[10.5px] text-[#fdba74] transition-colors hover:bg-[#f97316]/25 cursor-pointer"
            >
              <Plus size={11} weight="bold" />
              <span>New chat</span>
            </button>
          </div>

          {threads.length === 0 ? (
            <div className="flex h-[240px] flex-col items-center justify-center px-4 text-center">
              <div className="mb-3 flex size-11 items-center justify-center rounded-2xl border border-white/[0.08] bg-white/[0.04] text-[#fdba74]">
                <ChatCircle size={20} weight="bold" />
              </div>
              <p className="font-pixel text-[15px] text-white/90">No chats yet</p>
              <p className="mt-1 max-w-[230px] font-serif text-[13px] leading-relaxed text-white/50">
                Chats created during this meeting stay here until you leave the room.
              </p>
            </div>
          ) : (
            threads.map((thread) => {
              const isCurrent = thread.id === activeThreadId;
              return (
                <div
                  key={thread.id}
                  onClick={() => {
                    onSelectThread(thread.id);
                    setShowHistory(false);
                  }}
                  className={cn(
                    'group flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 transition-all cursor-pointer',
                    isCurrent
                      ? 'border-[#f97316]/40 bg-[#f97316]/15 text-white'
                      : 'border-white/[0.06] bg-white/[0.03] text-white/80 hover:border-[#f97316]/30 hover:bg-[#f97316]/[0.09] hover:text-white'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[13px] font-medium leading-snug">
                      {thread.title}
                    </p>
                    <p className="m-0 mt-0.5 font-mono text-[10px] text-white/45">
                      {thread.messages.length} {thread.messages.length === 1 ? 'msg' : 'msgs'} ·{' '}
                      {new Date(thread.updatedAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteThread(thread.id, e)}
                    className="flex size-7 shrink-0 items-center justify-center rounded-lg text-white/35 opacity-70 transition-colors hover:bg-red-500/20 hover:text-red-300 group-hover:opacity-100 cursor-pointer"
                    title="Delete chat"
                  >
                    <Trash size={13} weight="bold" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="relative z-10 flex-1 overflow-y-auto px-4 py-4 space-y-4 min-h-0"
        >
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-2 text-center">
              <CastAIMascot mood="easy" size={58} className="mb-3" />
              <h3 className="font-pixel text-[18px] font-normal text-white">
                Ask about this call
              </h3>
              <p className="mt-1.5 max-w-[260px] font-serif text-[13.5px] leading-relaxed text-white/55">
                Live memory of everything spoken and transcribed in this room.
              </p>

              <div className="mt-6 w-full space-y-2">
                <div className="px-1 text-left font-mono text-[10px] uppercase tracking-wider text-white/35">
                  Quick prompts
                </div>
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => handleSend(prompt)}
                    className="group flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5 text-left font-serif text-[13.5px] text-white/80 transition-all duration-200 hover:border-[#f97316]/35 hover:bg-[#f97316]/[0.08] hover:text-white cursor-pointer"
                  >
                    <span className="truncate">{prompt}</span>
                    <ArrowUp
                      size={13}
                      className="shrink-0 rotate-45 text-white/30 transition-all duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#fdba74]"
                    />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  'flex flex-col max-w-[90%] min-w-0',
                  m.role === 'user' ? 'ml-auto items-end' : 'mr-auto items-start'
                )}
              >
                <div
                  className={cn(
                    'rounded-2xl px-3.5 py-2.5 leading-relaxed break-words select-text',
                    m.role === 'user'
                      ? 'rounded-tr-[6px] border border-[#f97316]/25 bg-gradient-to-br from-[#f97316]/25 to-[#ea580c]/15 font-pixel text-[13px] text-[#ffedd5]'
                      : 'rounded-tl-[6px] border border-white/[0.07] bg-white/[0.04] font-serif text-[14px] text-white/88'
                  )}
                  style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}
                >
                  {m.role === 'assistant' ? (
                    <FormattedAIText text={m.content} tone="dark" />
                  ) : (
                    m.content
                  )}
                </div>

                <div className="mt-1 flex items-center gap-1.5 px-1 font-mono text-[10px] text-white/35">
                  <span>
                    {new Date(m.timestamp).toLocaleTimeString([], {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                  {m.role === 'assistant' && (
                    <button
                      type="button"
                      onClick={() => handleCopy(m.id, m.content)}
                      className="ml-1 text-white/45 transition-colors hover:text-white cursor-pointer"
                      title="Copy answer"
                    >
                      {copiedId === m.id ? (
                        <Check size={11} className="text-emerald-400" />
                      ) : (
                        <Copy size={11} />
                      )}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}

          {loading && (
            <div className="mr-auto flex items-center gap-2.5 py-1">
              <CastAIMascot mood="thinking" size={32} />
              <span className="font-mono text-[11px] tracking-wide text-[#fdba74]/85 animate-pulse">
                Thinking...
              </span>
            </div>
          )}
        </div>
      )}

      {/* Input Footer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="relative z-10 shrink-0 border-t border-white/[0.07] bg-[#1a1a1d] px-3.5 py-3"
      >
        <div className="flex items-center gap-2 rounded-full border border-white/[0.09] bg-[#121214] pl-4 pr-1.5 py-1.5 transition-colors focus-within:border-[#f97316]/50">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask CastAI about the call..."
            className="min-w-0 flex-1 bg-transparent font-serif text-[13.5px] text-white placeholder:text-white/35 focus:outline-none"
            disabled={Boolean(loadingThreadId)}
          />
          <button
            type="submit"
            disabled={!input.trim() || Boolean(loadingThreadId)}
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-full transition-all cursor-pointer',
              input.trim() && !loadingThreadId
                ? 'bg-[#f97316] text-white shadow-[0_6px_16px_-4px_rgba(249,115,22,0.7)] hover:bg-[#ea580c] active:scale-95'
                : 'bg-white/[0.06] text-white/25 cursor-not-allowed'
            )}
            aria-label="Send message"
          >
            <ArrowUp size={15} weight="bold" />
          </button>
        </div>
      </form>
    </div>
  );
};

export default GoogleMeetCastAISidebar;
