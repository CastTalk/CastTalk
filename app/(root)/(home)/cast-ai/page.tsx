'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useIdentity, useUser } from '@/providers/IdentityProvider';
import { PromptInputBox } from '@/components/ui/ai-prompt-box';
import { Brain, Sparkles, User, Calendar, FileText, CheckSquare, Plus, ArrowLeft, ChevronDown, Pin, Trash2, Search, MessageSquare, Loader2 } from '@/components/icons';
import { motion, AnimatePresence } from 'framer-motion';
import { useRouter } from 'next/navigation';
import CastAIMascot, { type MascotMood } from '@/components/CastAIMascot';
import { TextAnimate } from '@/components/ui/text-animate';
import { useStreamVideoClient } from '@stream-io/video-react-sdk';
import Plan, { Task } from '@/components/ui/agent-plan';
import CastTalkModal from '@/components/CastTalkModal';
import FormattedAIText from '@/components/FormattedAIText';

interface Message {
  id: string;
  sender: 'user' | 'ai';
  text: string;
  timestamp: string;
  mode?: 'search' | 'think';
  tasks?: Task[];
  durationMs?: number;
}

const generateSchedulingTasks = (title: string, duration: number, startsAt: string): Task[] => [
  {
    id: "gov-1",
    title: "Governed AI Security Audit",
    description: "Subjecting planned action to Next.js server-side policy and logical checks",
    status: "completed",
    priority: "high",
    level: 0,
    dependencies: [],
    subtasks: [
      {
        id: "gov-1.1",
        title: "Layer 1: Role Policy Check",
        description: `Verifying user permissions and scope guidelines for "${title}"`,
        status: "completed",
        priority: "high",
        tools: ["clerk-auth", "role-policy"]
      },
      {
        id: "gov-1.2",
        title: "Layer 4: Logical Constraints Validation",
        description: `Verifying date boundaries and duration (${duration} mins) validity`,
        status: "completed",
        priority: "high",
        tools: ["date-validator", "logical-constraint"]
      },
      {
        id: "gov-1.3",
        title: "Layer 5: Privacy & Security Risk Checks",
        description: "Auditing data exposure limits and destructive operation blocks",
        status: "completed",
        priority: "medium",
        tools: ["privacy-risk-analyzer", "security-risk-analyzer"]
      }
    ]
  },
  {
    id: "gov-2",
    title: "Execution Gateway Delivery",
    description: `Provisioning call room and syncing with upcoming feeds`,
    status: "completed",
    priority: "high",
    level: 0,
    dependencies: ["gov-1"],
    subtasks: [
      {
        id: "gov-2.1",
        title: "Provision Stream call room instance",
        description: `Allocating unique meeting UUID and setting custom metadata`,
        status: "completed",
        priority: "high",
        tools: ["stream-video-client"]
      },
      {
        id: "gov-2.2",
        title: "Inject event into Upcoming feeds",
        description: `Propagating meeting startsAt (${startsAt}) to calendar feeds`,
        status: "completed",
        priority: "medium",
        tools: ["calendar-context-writer"]
      }
    ]
  }
];

const generateTaskCreationTasks = (taskTitle: string): Task[] => [
  {
    id: "task-gov-1",
    title: "Verify Task Parameters",
    description: "Checking logical consistency of the requested task",
    status: "completed",
    priority: "high",
    level: 0,
    dependencies: [],
    subtasks: [
      {
        id: "task-gov-1.1",
        title: "Extract task entities",
        description: `Parsing title: "${taskTitle}" and setting dependencies`,
        status: "completed",
        priority: "high",
        tools: ["nlp-parser"]
      },
      {
        id: "task-gov-1.2",
        title: "Check duplicate tasks",
        description: "Auditing current task registers to avoid duplicates",
        status: "completed",
        priority: "medium",
        tools: ["deduplication-checker"]
      }
    ]
  },
  {
    id: "task-gov-2",
    title: "Task Persistence Registry",
    description: "Saving the task and syncing with team team updates",
    status: "completed",
    priority: "medium",
    level: 0,
    dependencies: ["task-gov-1"],
    subtasks: [
      {
        id: "task-gov-2.1",
        title: "Commit to cache database",
        description: "Writing task state safely to application storage",
        status: "completed",
        priority: "high",
        tools: ["cache-database-writer"]
      },
      {
        id: "task-gov-2.2",
        title: "Broadcast to collaborators",
        description: "Pushing updates to live activity streams",
        status: "completed",
        priority: "low",
        tools: ["notification-publisher"]
      }
    ]
  }
];

const getClientCustomTasks = (prompt: string): Task[] => {
  const lower = prompt.toLowerCase();
  const isMeeting = lower.includes('meeting') || lower.includes('schedule') || lower.includes('sync') || lower.includes('call') || lower.includes('book');
  const isTask = lower.includes('task') || lower.includes('todo') || lower.includes('to-do') || lower.includes('remind') || lower.includes('reminder');

  if (isMeeting) {
    return [
      {
        id: 'step-1',
        title: 'Meeting Intent Parsing',
        description: 'Extracting calendar slots, duration, and title context',
        status: 'in-progress',
        priority: 'high',
        level: 0,
        dependencies: [],
        subtasks: [
          {
            id: 'step-1.1',
            title: 'Parse time anchors',
            description: 'Resolving relative temporal parameters to strict dates',
            status: 'in-progress',
            priority: 'high',
            tools: ['llm-engine', 'temporal-parser'],
          },
          {
            id: 'step-1.2',
            title: 'Resolve participant list',
            description: 'Verifying availability and mapping names to roles',
            status: 'pending',
            priority: 'medium',
            tools: ['workspace-directories'],
          },
        ],
      },
      {
        id: 'step-2',
        title: 'Meeting Governance Audit',
        description: 'Subjecting calendar request to policy and security validations',
        status: 'pending',
        priority: 'high',
        level: 0,
        dependencies: ['step-1'],
        subtasks: [
          {
            id: 'step-2.1',
            title: 'Verify host scheduling scope',
            description: 'Auditing host permissions and meeting tier limits',
            status: 'pending',
            priority: 'high',
            tools: ['clerk-auth', 'tier-validator'],
          },
          {
            id: 'step-2.2',
            title: 'Validate time boundaries',
            description: 'Ensuring slot falls within user scheduling guidelines',
            status: 'pending',
            priority: 'high',
            tools: ['date-validator', 'boundary-checker'],
          },
          {
            id: 'step-2.3',
            title: 'Check conflicting events',
            description: 'Scanning calendar register for double bookings',
            status: 'pending',
            priority: 'medium',
            tools: ['conflict-scanner'],
          },
        ],
      },
      {
        id: 'step-3',
        title: 'Call Room Provisioning',
        description: 'Allocating resources on Stream and notifying participants',
        status: 'pending',
        priority: 'high',
        level: 0,
        dependencies: ['step-2'],
        subtasks: [
          {
            id: 'step-3.1',
            title: 'Provision video call token',
            description: 'Creating Stream room instance and custom credentials',
            status: 'pending',
            priority: 'high',
            tools: ['stream-video-client'],
          },
          {
            id: 'step-3.2',
            title: 'Broadcast calendar sync',
            description: 'Injecting call metadata into feeds and agendas',
            status: 'pending',
            priority: 'medium',
            tools: ['calendar-context-writer'],
          },
        ],
      },
    ];
  }

  if (isTask) {
    return [
      {
        id: 'step-1',
        title: 'Task Intent Processing',
        description: 'Analyzing description, priority levels, and checklist items',
        status: 'in-progress',
        priority: 'high',
        level: 0,
        dependencies: [],
        subtasks: [
          {
            id: 'step-1.1',
            title: 'Extract task metadata',
            description: 'Parsing description, tags, and dependencies from prompt',
            status: 'in-progress',
            priority: 'high',
            tools: ['llm-engine', 'intent-parser'],
          },
          {
            id: 'step-1.2',
            title: 'Deduplicate tasks',
            description: 'Auditing existing databases to avoid duplicate action items',
            status: 'pending',
            priority: 'medium',
            tools: ['deduplication-checker'],
          },
        ],
      },
      {
        id: 'step-2',
        title: 'Task Validation Audit',
        description: 'Subjecting task to policy, limits, and ownership verification',
        status: 'pending',
        priority: 'high',
        level: 0,
        dependencies: ['step-1'],
        subtasks: [
          {
            id: 'step-2.1',
            title: 'Verify collaborator access',
            description: 'Auditing clerk permissions for assigned tasks',
            status: 'pending',
            priority: 'high',
            tools: ['clerk-auth', 'collab-policy'],
          },
          {
            id: 'step-2.2',
            title: 'Validate list boundaries',
            description: 'Ensuring task conforms to standard board guidelines',
            status: 'pending',
            priority: 'medium',
            tools: ['logical-constraint'],
          },
        ],
      },
      {
        id: 'step-3',
        title: 'Registry Sync Gateway',
        description: 'Saving task state to cache and broadcasting live updates',
        status: 'pending',
        priority: 'high',
        level: 0,
        dependencies: ['step-2'],
        subtasks: [
          {
            id: 'step-3.1',
            title: 'Commit to application database',
            description: 'Writing persistent record to DB cache layer',
            status: 'pending',
            priority: 'high',
            tools: ['cache-database-writer'],
          },
          {
            id: 'step-3.2',
            title: 'Publish team notifications',
            description: 'Pushing update to active activity registers',
            status: 'pending',
            priority: 'low',
            tools: ['notification-publisher'],
          },
        ],
      },
    ];
  }

  // Fallback / General custom workflow
  return [
    {
      id: 'step-1',
      title: 'AI Request Processing',
      description: 'Interpreting your request and generating an action plan',
      status: 'in-progress',
      priority: 'high',
      level: 0,
      dependencies: [],
      subtasks: [
        {
          id: 'step-1.1',
          title: 'Parse user intent',
          description: 'Extracting entities and understanding the request context',
          status: 'in-progress',
          priority: 'high',
          tools: ['llm-engine', 'intent-parser'],
        },
        {
          id: 'step-1.2',
          title: 'Generate structured plan',
          description: 'Building execution plan from parsed intent',
          status: 'pending',
          priority: 'high',
          tools: ['action-planner'],
        },
      ],
    },
    {
      id: 'step-2',
      title: 'Governance Security Audit',
      description: 'Subjecting planned action to server-side policy and logical checks',
      status: 'pending',
      priority: 'high',
      level: 0,
      dependencies: ['step-1'],
      subtasks: [
        {
          id: 'step-2.1',
          title: 'Role Policy Check',
          description: 'Verifying user permissions and scope guidelines',
          status: 'pending',
          priority: 'high',
          tools: ['clerk-auth', 'role-policy'],
        },
        {
          id: 'step-2.2',
          title: 'Logical Constraints Validation',
          description: 'Verifying date boundaries and duration validity',
          status: 'pending',
          priority: 'high',
          tools: ['date-validator', 'logical-constraint'],
        },
        {
          id: 'step-2.3',
          title: 'Privacy & Security Risk Checks',
          description: 'Auditing data exposure limits and destructive operation blocks',
          status: 'pending',
          priority: 'medium',
          tools: ['privacy-risk-analyzer', 'security-risk-analyzer'],
        },
      ],
    },
    {
      id: 'step-3',
      title: 'Execution Gateway Delivery',
      description: 'Provisioning resources and completing the request',
      status: 'pending',
      priority: 'high',
      level: 0,
      dependencies: ['step-2'],
      subtasks: [
        {
          id: 'step-3.1',
          title: 'Provision resources',
          description: 'Allocating and configuring required services',
          status: 'pending',
          priority: 'high',
          tools: ['stream-video-client'],
        },
        {
          id: 'step-3.2',
          title: 'Sync with feeds',
          description: 'Propagating to calendar and activity feeds',
          status: 'pending',
          priority: 'medium',
          tools: ['calendar-context-writer'],
        },
      ],
    },
  ];
};

const groupThreads = (threads: any[]) => {
  const pinned = threads.filter(t => t.pinned);
  const unpinned = threads.filter(t => !t.pinned);

  const groups: { [key: string]: any[] } = {
    Today: [],
    Yesterday: [],
    'Last Week': [],
    Older: []
  };

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const lastWeekStart = todayStart - 7 * 24 * 60 * 60 * 1000;

  unpinned.forEach(thread => {
    const updatedTime = new Date(thread.updatedAt).getTime();
    if (updatedTime >= todayStart) {
      groups.Today.push(thread);
    } else if (updatedTime >= yesterdayStart) {
      groups.Yesterday.push(thread);
    } else if (updatedTime >= lastWeekStart) {
      groups['Last Week'].push(thread);
    } else {
      groups.Older.push(thread);
    }
  });

  return { pinned, groups };
};

export default function CastAIPage() {
  const { user } = useUser();
  const { isMember, isGuest, requireAccount } = useIdentity();
  const CASTAI_NEEDS_ACCOUNT = 'Saved chat history lives in your account. As a guest your chat stays on this device until you close the browser.';
  const AUTOMATION_NEEDS_ACCOUNT = 'Scheduling and other automations need a CastTalk account. Sign in to let CastAI do that for you.';
  const openHistory = () => (isMember ? setShowHistoryModal((prev) => !prev) : requireAccount(CASTAI_NEEDS_ACCOUNT));
  const router = useRouter();
  const client = useStreamVideoClient();
  const [messages, setMessages] = useState<Message[]>([]);
  const [isTyping, setIsTyping] = useState(false);

  // ── Mascot mood ──────────────────────────────────────────────────────────
  // circle = easy chat, triangle = thinking (deep search), cloud = hard (automation /
  // multi-step). Moods only escalate while working, and a long wait escalates on its
  // own, so the body morphs circle -> triangle -> cloud mid-thought.
  const [mascotMood, setMascotMood] = useState<MascotMood>('idle');
  const moodTimerRef = useRef<number | null>(null);
  const MOOD_RANK: Partial<Record<MascotMood, number>> = { easy: 1, thinking: 2, hard: 3 };
  const escalateMood = (next: MascotMood) =>
    setMascotMood((cur) => ((MOOD_RANK[cur] ?? 0) >= (MOOD_RANK[next] ?? 0) && MOOD_RANK[cur] ? cur : next));
  const flashMood = (mood: MascotMood, ms: number) => {
    if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    setMascotMood(mood);
    moodTimerRef.current = window.setTimeout(() => setMascotMood('idle'), ms);
  };
  useEffect(() => () => { if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current); }, []);

  // Taking a while? The task is harder than it looked.
  useEffect(() => {
    if (!isTyping) return;
    const toThinking = window.setTimeout(() => escalateMood('thinking'), 6000);
    const toHard = window.setTimeout(() => escalateMood('hard'), 16000);
    return () => { window.clearTimeout(toThinking); window.clearTimeout(toHard); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTyping]);

  // Dozes off after a minute of nothing; any key or tap wakes it.
  useEffect(() => {
    if (isTyping) return;
    if (mascotMood === 'idle') {
      const t = window.setTimeout(() => setMascotMood('sleep'), 60000);
      return () => window.clearTimeout(t);
    }
    if (mascotMood === 'sleep') {
      const wake = () => setMascotMood('idle');
      window.addEventListener('keydown', wake, { once: true });
      window.addEventListener('pointerdown', wake, { once: true });
      return () => { window.removeEventListener('keydown', wake); window.removeEventListener('pointerdown', wake); };
    }
  }, [mascotMood, isTyping]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const streamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const [showInterruptModal, setShowInterruptModal] = useState<{ targetUrl: string } | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as any).isAIAutomating = isTyping;
    }
  }, [isTyping]);

  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      if (isTyping) {
        window.history.pushState(null, '', window.location.href);
        setShowInterruptModal({ targetUrl: 'back' });
      }
    };

    if (isTyping) {
      window.history.pushState(null, '', window.location.href);
      window.addEventListener('popstate', handlePopState);
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [isTyping]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isTyping) {
        e.preventDefault();
        e.returnValue = "Switching page will interrupt the AI model's automation process.";
        return e.returnValue;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isTyping]);

  useEffect(() => {
    const handleInterruptRequest = (e: Event) => {
      const customEvent = e as CustomEvent;
      setShowInterruptModal({ targetUrl: customEvent.detail.targetUrl });
    };
    window.addEventListener('show-ai-interrupt-modal', handleInterruptRequest);
    return () => window.removeEventListener('show-ai-interrupt-modal', handleInterruptRequest);
  }, []);

  const exitAutomation = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    if (streamReaderRef.current) {
      streamReaderRef.current.cancel().catch(() => {});
    }
    setIsTyping(false);
    setMascotMood('idle');

    const target = showInterruptModal?.targetUrl;
    setShowInterruptModal(null);

    if (target) {
      if (target === 'back') {
        router.back();
      } else {
        router.push(target);
      }
    }
  };

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const [expandedPlans, setExpandedPlans] = useState<Record<string, boolean>>({});
  const startTimeRef = useRef<number | null>(null);

  const postAINotification = async (text: string) => {
    try {
      await fetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, type: 'ai' })
      });
    } catch (err) {
      console.error('Failed to post AI notification:', err);
    }
  };

  // Scoped AI Chat History & Floating Modal States
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [chatThreads, setChatThreads] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  const fetchChatThreads = async () => {
    setIsLoadingHistory(true);
    try {
      const res = await fetch('/api/chat/history');
      if (res.ok) {
        const data = await res.json();
        setChatThreads(data.threads || []);
      }
    } catch (err) {
      console.error('[Fetch Chat Threads Error]:', err);
    } finally {
      setIsLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (showHistoryModal) {
      fetchChatThreads();
    }
  }, [showHistoryModal]);



  const loadChatThread = async (chatId: string) => {
    try {
      const res = await fetch(`/api/chat/history?chatId=${chatId}`);
      if (res.ok) {
        const data = await res.json();
        const loadedMessages = (data.messages || []).map((m: any) => ({
          id: m.id,
          sender: m.role === 'user' ? 'user' : 'ai',
          text: m.content,
          timestamp: new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
          mode: m.content.startsWith('[Deep Search: ') ? 'search' : (m.content.startsWith('[Automate: ') ? 'think' : undefined)
        }));
        setMessages(loadedMessages);
        setActiveChatId(chatId);
        setShowHistoryModal(false);
      }
    } catch (err) {
      console.error('[Load Chat Thread Error]:', err);
    }
  };

  const togglePinChat = async (chatId: string, currentPinned: boolean) => {
    try {
      const res = await fetch('/api/chat/history', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId, pinned: !currentPinned })
      });
      if (res.ok) {
        fetchChatThreads();
      }
    } catch (err) {
      console.error('[Toggle Pin Chat Error]:', err);
    }
  };

  const deleteChatThread = async (chatId: string) => {
    try {
      const res = await fetch(`/api/chat/history?chatId=${chatId}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        if (activeChatId === chatId) {
          setActiveChatId(null);
          setMessages([]);
        }
        fetchChatThreads();
      }
    } catch (err) {
      console.error('[Delete Chat Thread Error]:', err);
    }
  };

  const startNewChat = () => {
    setActiveChatId(null);
    setMessages([]);
    setShowHistoryModal(false);
  };

  const togglePlanExpanded = (msgId: string) => {
    setExpandedPlans((prev) => ({
      ...prev,
      [msgId]: !prev[msgId],
    }));
  };

  const formatDuration = (ms?: number) => {
    if (!ms) return 'a few seconds';
    return `${(ms / 1000).toFixed(1)}s`;
  };

  const firstName = user?.firstName || 'there';

  const suggestionChips = [
    { label: "Summarize my last meeting", icon: FileText },
    { label: "Draft a weekly agenda", icon: Calendar },
    { label: "Check my action items", icon: CheckSquare },
    { label: "How to invite members?", icon: Sparkles }
  ];

  const handleSend = async (text: string) => {
    if (!text.trim()) return;
    // Guests can chat; automations (Automate mode / scheduling) need an account
    if (isGuest && /^\[Automate:/i.test(text.trim())) {
      requireAccount(AUTOMATION_NEEDS_ACCOUNT);
      return;
    }

    startTimeRef.current = Date.now();

    let cleanText = text;
    let mode: 'search' | 'think' | undefined = undefined;

    if (text.startsWith('[Deep Search: ') && text.endsWith(']')) {
      cleanText = text.substring('[Deep Search: '.length, text.length - 1);
      mode = 'search';
    } else if (text.startsWith('[Automate: ') && text.endsWith(']')) {
      cleanText = text.substring('[Automate: '.length, text.length - 1);
      mode = 'think';
    } else {
      // Fallback auto-detection for raw text triggers (e.g. suggestions, direct speech, API calls)
      const lower = text.toLowerCase();
      const automateKeywords = [
        'schedule', 'create', 'book', 'setup', 'set up', 'event', 'meeting', 
        'appointment', 'calendar', 'remind', 'reminder', 'todo', 'to-do', 
        'task', 'invite', 'call room', 'sync'
      ];
      const searchKeywords = [
        'analyze', 'analysis', 'deep search', 'research', 'audit', 'investigate', 
        'investigation', 'explain', 'why', 'insights', 'compare', 'comparison', 
        'report', 'overview', 'details about'
      ];

      if (automateKeywords.some(keyword => lower.includes(keyword))) {
        mode = 'think';
      } else if (searchKeywords.some(keyword => lower.includes(keyword))) {
        mode = 'search';
      }
    }

    // Casual greetings / small talk shouldn't launch the multi-step governance plan
    // or "working hard" cloud mascot even if Automate mode is toggled on.
    const cleanedLower = cleanText
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const isCasualGreeting =
      cleanedLower.length > 0 &&
      !/\b(schedule|create|book|setup|set up|event|meeting|appointment|calendar|remind|reminder|todo|task|invite|call|sync|cancel|delete|reschedule|update|modify|change|slot|week|summarize|summary|agenda|upcoming)\b/.test(
        cleanedLower
      ) &&
      (
        /^(hi|hii+|hello|helo|hey|heyy+|yo|sup|what'?s up|whats up|hiya|howdy)(\s+(there|thre|castai|ai|bot|mate|bro|buddy|friend))?$/.test(cleanedLower) ||
        /^good\s+(morning|afternoon|evening|night|day)(\s+\w+)?$/.test(cleanedLower) ||
        /^(how\s+are\s+you|how'?s\s+it\s+going|kamusta|kumusta|musta)(\s+\w+)*$/.test(cleanedLower) ||
        /^(thanks|thank\s+you|thx|ty|ok|okay|k|cool|nice|great|awesome|got\s+it|alright|sure|yes|no|yep|nope|bye|goodbye|test|testing)$/.test(cleanedLower) ||
        /^(who\s+are\s+you|what\s+can\s+you\s+do|what\s+are\s+you)$/.test(cleanedLower)
      );
    const effectiveClientMode = isCasualGreeting ? undefined : mode;

    const userMsg: Message = {
      id: `msg-user-${Date.now()}`,
      sender: 'user',
      text: cleanText,
      timestamp: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      mode: effectiveClientMode
    };

    setMessages((prev) => [...prev, userMsg]);
    setIsTyping(true);
    if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    setMascotMood(effectiveClientMode === 'think' ? 'hard' : effectiveClientMode === 'search' ? 'thinking' : 'easy');

    const aiMessageId = `msg-ai-${Date.now()}`;
    const initialAiMsg: Message = {
      id: aiMessageId,
      sender: 'ai',
      text: '',
      timestamp: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      mode: effectiveClientMode,
      tasks: effectiveClientMode === 'think' ? getClientCustomTasks(cleanText) : undefined
    };

    setMessages((prev) => [...prev, initialAiMsg]);

    let currentChatId = activeChatId;

    // Save user message to database history (members only: guest chats stay on the device)
    if (isMember) try {
      const saveRes = await fetch('/api/chat/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId: currentChatId || 'new',
          role: 'user',
          content: cleanText
        })
      });
      if (saveRes.ok) {
        const saveData = await saveRes.json();
        if (saveData.success) {
          currentChatId = saveData.chatId;
          setActiveChatId(currentChatId);
        }
      }
    } catch (saveErr) {
      console.error('[Error saving user message to history]:', saveErr);
    }

    try {
      const formattedHistory = messages.map((msg) => ({
        role: msg.sender === 'user' ? 'user' : 'assistant',
        content: msg.text,
      }));
      formattedHistory.push({ role: 'user', content: text });

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          messages: formattedHistory,
          isThinking: mode === 'search' || mode === 'think',
          mode: mode,
          userId: user?.id,
          currentDateTime: new Date().toString(),
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP Error ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('Response body has no reader');
      streamReaderRef.current = reader;

      const decoder = new TextDecoder();
      let streamBuffer = '';

      const mapStatus = (status: string) => {
        if (status === 'queued') return 'pending';
        if (status === 'running') return 'in-progress';
        if (status === 'succeeded') return 'completed';
        if (status === 'failed') return 'failed';
        if (status === 'blocked') return 'failed';
        return 'pending';
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        streamBuffer += decoder.decode(value, { stream: true });

        const parts = streamBuffer.split('\n\n');
        streamBuffer = parts.pop() || '';

        for (const part of parts) {
          const trimmed = part.trim();
          if (!trimmed) continue;

          const eventLines = trimmed.split('\n');
          let eventType = '';
          let eventDataRaw = '';

          for (const line of eventLines) {
            if (line.startsWith('event:')) {
              eventType = line.substring(6).trim();
            } else if (line.startsWith('data:')) {
              eventDataRaw = line.substring(5).trim();
            }
          }

          if (!eventType || !eventDataRaw) continue;

          try {
            const eventData = JSON.parse(eventDataRaw);

            if (eventType === 'mode_selected') {
              const detectedMode = eventData.mode; // 'chat' | 'deep_search' | 'automate'
              const clientMode = detectedMode === 'automate' ? 'think' : (detectedMode === 'deep_search' ? 'search' : undefined);
              escalateMood(clientMode === 'think' ? 'hard' : clientMode === 'search' ? 'thinking' : 'easy');

              setMessages((prev) =>
                prev.map((msg) => {
                  if (msg.id !== aiMessageId) return msg;
                  
                  let updatedTasks = msg.tasks;
                  if (clientMode === 'think' && !updatedTasks) {
                    updatedTasks = getClientCustomTasks(cleanText);
                  }
                  
                  return { ...msg, mode: clientMode, tasks: updatedTasks };
                })
              );
            } else if (eventType === 'plan_generated') {
              escalateMood((eventData.tasks?.length ?? 0) >= 3 ? 'hard' : 'thinking');
              const uiTasks = eventData.tasks.map((t: any) => ({
                id: t.id,
                title: t.title,
                description: t.description || '',
                status: mapStatus(t.status),
                priority: t.priority || 'medium',
                level: 0,
                dependencies: t.dependencies || [],
                subtasks: (t.subtasks || []).map((st: any) => ({
                  id: st.id,
                  title: st.title,
                  description: st.description || '',
                  status: mapStatus(st.status),
                  priority: st.priority || 'medium',
                  tools: st.tools || []
                }))
              }));

              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === aiMessageId ? { ...msg, tasks: uiTasks, mode: 'think' } : msg
                )
              );
            } else if (eventType === 'task_update') {
              const updatedStatus = mapStatus(eventData.status);
              if (updatedStatus === 'failed') escalateMood('hard');

              setMessages((prev) =>
                prev.map((msg) => {
                  if (msg.id !== aiMessageId || !msg.tasks) return msg;

                  const updatedTasks = msg.tasks.map((task) => {
                    if (task.id === eventData.id) {
                      let updatedSubtasks = task.subtasks;
                      if (updatedStatus === 'failed') {
                        updatedSubtasks = task.subtasks.map((st) => 
                          st.status === 'pending' || st.status === 'in-progress'
                            ? { ...st, status: 'failed' }
                            : st
                        );
                      }
                      return {
                        ...task,
                        status: updatedStatus,
                        subtasks: updatedSubtasks
                      };
                    }

                    const subtaskIndex = task.subtasks.findIndex((st) => st.id === eventData.id);
                    if (subtaskIndex !== -1) {
                      const updatedSubtasks = task.subtasks.map((st) =>
                        st.id === eventData.id ? { ...st, status: updatedStatus } : st
                      );

                      const allSubtasksCompleted = updatedSubtasks.every((s) => s.status === 'completed');
                      const anySubtaskFailed = updatedSubtasks.some((s) => s.status === 'failed');

                      let parentStatus = task.status;
                      if (allSubtasksCompleted) {
                        parentStatus = 'completed';
                      } else if (anySubtaskFailed) {
                        parentStatus = 'failed';
                      } else if (updatedStatus === 'in-progress') {
                        parentStatus = 'in-progress';
                      }

                      return {
                        ...task,
                        subtasks: updatedSubtasks,
                        status: parentStatus
                      };
                    }

                    return task;
                  });

                  return { ...msg, tasks: updatedTasks };
                })
              );
            } else if (eventType === 'final_message') {
              let aiText = eventData.text || 'I could not process that request.';
              flashMood(eventData.text ? 'burst' : 'alert', eventData.text ? 1100 : 2600);

              if (eventData.actionPlans && Array.isArray(eventData.actionPlans) && eventData.actionPlans.length > 0) {
                const results: string[] = [];
                let hasErrors = false;

                for (let i = 0; i < eventData.actionPlans.length; i++) {
                  const plan = eventData.actionPlans[i];
                  const { action, arguments: args } = plan;

                  if (action === 'createMeeting' && client) {
                    try {
                      const meetingId = crypto.randomUUID();
                      const call = client.call('default', meetingId);
                      
                      let startsAt = new Date().toISOString();
                      if (args.startsAt) {
                        try {
                          startsAt = new Date(args.startsAt).toISOString();
                        } catch (e) {
                          console.error("Invalid startsAt format:", args.startsAt);
                        }
                      }
                      const title = args.title || 'AI Scheduled Meeting';
                      const duration = Number(args.duration || 60);

                      await call.getOrCreate({
                        data: {
                          starts_at: startsAt,
                          custom: {
                            title: title,
                            description: title,
                            duration: duration,
                          },
                        },
                      });

                      // Sync scheduled meeting into Appwrite schedules database collection
                      await fetch('/api/schedules', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          meetingId,
                          title,
                          description: title,
                          startsAt,
                          duration,
                          meetingType: 'ai'
                        })
                      }).catch(err => console.error('[Error syncing schedule to DB]:', err));

                      const formattedDate = new Date(startsAt).toLocaleString('en-US', {
                        weekday: 'long',
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      });

                      results.push(`Meeting ${i + 1}: ${title}\n- Starts At: ${formattedDate}\n- Duration: ${duration} minutes\n- Meeting ID: \`${meetingId}\``);
                    } catch (err: any) {
                      console.error(`Failed to create meeting ${i + 1} in Stream:`, err);
                      hasErrors = true;
                      results.push(`Meeting ${i + 1} Failed\nError: ${err.message || err}`);
                    }
                  } else if (action === 'updateMeeting' && client) {
                    try {
                      const { meetingId, updates } = args;
                      if (!meetingId) {
                        throw new Error('Meeting ID is required to update a meeting.');
                      }
                      const call = client.call('default', meetingId);
                      
                      const updateData: any = {};
                      if (updates?.startsAt) {
                        updateData.starts_at = updates.startsAt;
                      }
                      
                      if (updates?.title || updates?.duration !== undefined) {
                        updateData.custom = {};
                        if (updates.title) {
                          updateData.custom.title = updates.title;
                          updateData.custom.description = updates.title;
                        }
                        if (updates.duration !== undefined) {
                          updateData.custom.duration = Number(updates.duration);
                        }
                      }

                      await call.update(updateData);

                      // Sync updated meeting details into Appwrite schedules database collection
                      const syncTitle = updates?.title || call.state?.custom?.title || 'Meeting';
                      const syncStartsAt = updates?.startsAt || call.state?.startedAt?.toISOString() || new Date().toISOString();
                      const syncDuration = updates?.duration !== undefined ? Number(updates.duration) : (call.state?.custom?.duration || 60);

                      await fetch('/api/schedules', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          meetingId,
                          title: syncTitle,
                          description: syncTitle,
                          startsAt: syncStartsAt,
                          duration: syncDuration,
                          meetingType: 'ai'
                        })
                      }).catch(err => console.error('[Error syncing updated schedule to DB]:', err));

                      const formattedDate = updates?.startsAt
                        ? new Date(updates.startsAt).toLocaleString('en-US', {
                            weekday: 'long',
                            year: 'numeric',
                            month: 'long',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })
                        : undefined;

                      let details = '';
                      if (updates?.title) details += `\n- New Title: ${updates.title}`;
                      if (formattedDate) details += `\n- New Starts At: ${formattedDate}`;
                      if (updates?.duration !== undefined) details += `\n- New Duration: ${updates.duration} minutes`;

                      results.push(`Meeting Updated Successfully!\n- Meeting ID: \`${meetingId}\`${details}`);
                    } catch (err: any) {
                      console.error('Failed to update meeting in Stream:', err);
                      hasErrors = true;
                      results.push(`Meeting Update Failed\nError: ${err.message || err}`);
                    }
                  } else if (action === 'deleteMeeting' && client) {
                    try {
                      const { meetingId } = args;
                      if (!meetingId) {
                        throw new Error('Meeting ID is required to delete a meeting.');
                      }
                      const call = client.call('default', meetingId);
                      await call.endCall();

                      const response = await fetch(`/api/schedules?meetingId=${meetingId}`, {
                        method: 'DELETE'
                      });
                      if (!response.ok) {
                        throw new Error('Failed to delete schedule from database');
                      }

                      results.push(`Meeting Cancelled Successfully!\n- Meeting ID: \`${meetingId}\``);
                    } catch (err: any) {
                      console.error('Failed to delete meeting in Stream:', err);
                      hasErrors = true;
                      results.push(`Meeting Cancellation Failed\nError: ${err.message || err}`);
                    }
                  }
                }

                if (!hasErrors) {
                  aiText = `CastAI scheduled the meetings successfully!\n\n` + results.join('\n\n') + `\n\nThe events have been successfully scheduled and are now visible on your upcoming calendar dashboard.`;
                  postAINotification('CastAI completed scheduled actions successfully.');
                } else {
                  aiText = `CastAI finished executing the scheduled actions with some errors:\n\n` + results.join('\n\n');
                  postAINotification('CastAI finished automation with some errors.');
                }
              } else if (eventData.actionPlan) {
                const { action, arguments: args } = eventData.actionPlan;
                
                if (action === 'createMeeting' && client) {
                  try {
                    const meetingId = crypto.randomUUID();
                    const call = client.call('default', meetingId);
                    
                    let startsAt = new Date().toISOString();
                    if (args.startsAt) {
                      try {
                        startsAt = new Date(args.startsAt).toISOString();
                      } catch (e) {
                        console.error("Invalid startsAt format:", args.startsAt);
                      }
                    }
                    const title = args.title || 'AI Scheduled Meeting';
                    const duration = Number(args.duration || 60);

                    await call.getOrCreate({
                      data: {
                        starts_at: startsAt,
                        custom: {
                          title: title,
                          description: title,
                          duration: duration,
                        },
                      },
                    });

                    // Sync scheduled meeting into Appwrite schedules database collection
                    await fetch('/api/schedules', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        meetingId,
                        title,
                        description: title,
                        startsAt,
                        duration,
                        meetingType: 'ai'
                      })
                    }).catch(err => console.error('[Error syncing schedule to DB]:', err));

                    const formattedDate = new Date(startsAt).toLocaleString('en-US', {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    });

                    aiText = `CastAI scheduled the meeting successfully!

**Title**: ${title}
**Starts At**: ${formattedDate}
**Duration**: ${duration} minutes
**Meeting ID**: \`${meetingId}\`

The event has been successfully scheduled and is now visible on your upcoming calendar dashboard.`;
                    postAINotification(`${title} scheduled successfully by CastAI.`);
                  } catch (err: any) {
                    console.error('Failed to create meeting in Stream:', err);
                    aiText = `Error: Action plan approved by Governance, but execution in Stream Client failed: ${err.message || err}`;
                    postAINotification(`CastAI automation failed: Stream error.`);
                  }
                } else if (action === 'updateMeeting' && client) {
                  try {
                    const { meetingId, updates } = args;
                    if (!meetingId) {
                      throw new Error('Meeting ID is required to update a meeting.');
                    }
                    const call = client.call('default', meetingId);
                    
                    const updateData: any = {};
                    if (updates?.startsAt) {
                      updateData.starts_at = updates.startsAt;
                    }
                    
                    if (updates?.title || updates?.duration !== undefined) {
                      updateData.custom = {};
                      if (updates.title) {
                        updateData.custom.title = updates.title;
                        updateData.custom.description = updates.title;
                      }
                      if (updates.duration !== undefined) {
                        updateData.custom.duration = Number(updates.duration);
                      }
                    }

                    await call.update(updateData);

                    // Sync updated meeting details into Appwrite schedules database collection
                    const syncTitle = updates?.title || call.state?.custom?.title || 'Meeting';
                    const syncStartsAt = updates?.startsAt || call.state?.startedAt?.toISOString() || new Date().toISOString();
                    const syncDuration = updates?.duration !== undefined ? Number(updates.duration) : (call.state?.custom?.duration || 60);

                    await fetch('/api/schedules', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        meetingId,
                        title: syncTitle,
                        description: syncTitle,
                        startsAt: syncStartsAt,
                        duration: syncDuration,
                        meetingType: 'ai'
                      })
                    }).catch(err => console.error('[Error syncing updated schedule to DB]:', err));

                    const formattedDate = updates?.startsAt
                      ? new Date(updates.startsAt).toLocaleString('en-US', {
                          weekday: 'long',
                          year: 'numeric',
                          month: 'long',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : undefined;

                    let details = '';
                    if (updates?.title) details += `\n**New Title**: ${updates.title}`;
                    if (formattedDate) details += `\n**New Starts At**: ${formattedDate}`;
                    if (updates?.duration !== undefined) details += `\n**New Duration**: ${updates.duration} minutes`;

                    aiText = `CastAI updated the meeting successfully!

**Meeting ID**: \`${meetingId}\`${details}

The event modifications have been successfully saved.`;
                    postAINotification(`${syncTitle} updated successfully by CastAI.`);
                  } catch (err: any) {
                    console.error('Failed to update meeting in Stream:', err);
                    aiText = `Error: Action plan approved by Governance, but execution in Stream Client failed: ${err.message || err}`;
                    postAINotification(`CastAI automation failed: Stream error.`);
                  }
                } else if (action === 'deleteMeeting' && client) {
                  try {
                    const { meetingId } = args;
                    if (!meetingId) {
                      throw new Error('Meeting ID is required to delete a meeting.');
                    }
                    const call = client.call('default', meetingId);
                    await call.endCall();

                    const response = await fetch(`/api/schedules?meetingId=${meetingId}`, {
                      method: 'DELETE'
                    });
                    if (!response.ok) {
                      throw new Error('Failed to delete schedule from database');
                    }

                    aiText = `CastAI cancelled the meeting successfully!

**Meeting ID**: \`${meetingId}\`

The event has been successfully deleted/cancelled and removed from your dashboard.`;
                    postAINotification(`Meeting cancelled successfully by CastAI.`);
                  } catch (err: any) {
                    console.error('Failed to delete meeting in Stream:', err);
                    aiText = `Error: Action plan approved by Governance, but execution in Stream Client failed: ${err.message || err}`;
                    postAINotification(`CastAI automation failed: Stream error.`);
                  }
                }
              }

              const durationMs = startTimeRef.current ? Date.now() - startTimeRef.current : 0;
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === aiMessageId ? { ...msg, text: aiText, durationMs } : msg
                )
              );

              // Save assistant message to database history
              if (currentChatId) {
                fetch('/api/chat/history', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    chatId: currentChatId,
                    role: 'assistant',
                    content: aiText
                  })
                }).catch(err => console.error('[Error saving assistant response to history]:', err));
              }
            } else if (eventType === 'error_message') {
              const durationMs = startTimeRef.current ? Date.now() - startTimeRef.current : 0;
              flashMood('alert', 2600);
              if (eventData.error?.code === 'ACCOUNT_REQUIRED') {
                requireAccount(eventData.error.message || AUTOMATION_NEEDS_ACCOUNT);
                setMessages((prev) =>
                  prev.map((msg) =>
                    msg.id === aiMessageId
                      ? { ...msg, text: 'That one needs an account — sign in and I can schedule it for you. Anything else I can help with?', tasks: undefined, durationMs }
                      : msg
                  )
                );
                continue;
              }
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === aiMessageId 
                    ? { ...msg, text: `Error: ${eventData.error?.message || 'A streaming error occurred.'}`, durationMs } 
                    : msg
                )
              );
            }
          } catch (jsonErr) {
            console.error('Error parsing SSE data JSON:', jsonErr, eventDataRaw);
          }
        }
      }
    } catch (error: any) {
      console.error('Error fetching chat completion stream:', error);
      if (error?.name !== 'AbortError') flashMood('alert', 2600);
      const durationMs = startTimeRef.current ? Date.now() - startTimeRef.current : 0;
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === aiMessageId 
            ? { ...msg, text: `Sorry, I encountered an issue connecting to the chat completion service: ${error.message || error}`, durationMs } 
            : msg
        )
      );
    } finally {
      setIsTyping(false);
      abortControllerRef.current = null;
      streamReaderRef.current = null;
    }
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  // Exactly one live mascot: on the "thinking" row while it shows, otherwise on the
  // newest rendered AI reply (so a plan in progress, or a fresh answer, has it).
  const showTypingRow = isTyping && !messages.some((m) => m.sender === 'ai' && !m.text && m.mode === 'think');
  const lastAi = [...messages].reverse().find((m) => m.sender === 'ai' && (m.text || m.tasks));
  const liveAiId = showTypingRow ? null : lastAi?.id ?? null;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden font-geist">

      {messages.length === 0 ? (
        // Empty Welcome Screen & Input fitted cleanly within a single viewport
        <div className="flex-1 flex flex-col items-center relative z-10 px-4 md:px-6 lg:px-8 pt-[calc(54px+0.75rem)] pb-3 sm:pt-[calc(54px+1.25rem)] sm:pb-5 max-h-full overflow-y-auto select-none">
          {/* Clean Central Container */}
          <div className="my-auto w-full max-w-[840px] flex flex-col items-center gap-[clamp(2rem,7.5vh,4.25rem)]">
            <motion.div 
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              className="text-center flex flex-col items-center font-geist"
            >
              <CastAIMascot mood={mascotMood === 'sleep' ? 'sleep' : 'easy'} size={96} className="mb-2" />
              <h1 className="max-w-[780px] font-pixel text-[clamp(2.5rem,7vh,4.5rem)] font-normal text-ink tracking-[-0.02em] leading-[1.04]">
                How can I assist with your meetings?
              </h1>
              <TextAnimate
                as="h2"
                animation="fadeIn"
                by="word"
                className="mt-3 text-center font-serif text-[16px] font-normal leading-relaxed text-ink-muted md:text-[18px]"
              >
                Schedule meetings, manage events, and coordinate collaboration from one place.
              </TextAnimate>
            </motion.div>

            {/* Prompt Box - Keep the box constrained to a readable reading width */}
            <div className="w-full max-w-[720px] relative">
              <PromptInputBox 
                onSend={handleSend}
                isLoading={isTyping}
                placeholder="Ask CastAI anything about meetings, notes, or tasks..."
                className="max-w-full"
                onHistoryClick={openHistory}
                contextLabel={isGuest ? 'Guest chat · stays on this device until you close the browser' : undefined}
              />
            </div>
          </div>
        </div>
      ) : (
        // Chat Mode - Scrollable conversation list and fixed bottom input bar
        <div className="flex-1 overflow-y-auto no-scrollbar relative z-10 min-h-0 flex flex-col">
          <div className="flex-1 flex justify-center px-4 md:px-6 lg:px-8 pt-[calc(54px+1.5rem)] pb-6">
            <div className="w-full max-w-[720px] flex flex-col gap-6 py-6 pb-36">
              {messages.map((msg) => {
                // Don't render empty AI placeholder messages — the typing indicator handles the loading state
                if (msg.sender === 'ai' && !msg.text && !msg.tasks) return null;

                return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex gap-4 ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {msg.sender === 'ai' && (
                    <div className="flex size-12 shrink-0 items-center justify-center">
                      {/* The newest reply carries the live mascot; older ones a still one */}
                      {msg.id === liveAiId ? (
                        <CastAIMascot mood={mascotMood} size={58} />
                      ) : (
                        <CastAIMascot mood="idle" size={58} animate={false} />
                      )}
                    </div>
                  )}
                  <div className="flex flex-col max-w-[80%] gap-1">
                    {msg.sender === 'user' ? (
                      <div className="relative rounded-2xl rounded-tr-[6px] border border-[#f97316]/20 bg-gradient-to-br from-[#fff4ea] via-[#ffe8d4] to-[#ffdbb8] px-4 py-2.5 font-pixel text-[15px] leading-relaxed tracking-[0.01em] text-[#7c2d12] shadow-[0_8px_22px_-14px_rgba(234,88,12,0.35)]">
                        {/* Curved speech-bubble tail pointing toward the sender */}
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 11 14"
                          className="pointer-events-none absolute -right-[8px] top-[7px] h-[14px] w-[11px]"
                        >
                          <path
                            d="M0 0 L1.5 0 C4.5 1.6 7.6 2.8 10.5 3.6 C7.4 6.2 4.2 9.4 1.5 13 L0 13 Z"
                            fill="#ffe4cc"
                          />
                          <path
                            d="M1.2 0.4 C4.4 1.9 7.5 2.9 10.4 3.6 C7.4 6.2 4.3 9.3 1.2 12.6"
                            fill="none"
                            stroke="rgba(249, 115, 22, 0.22)"
                            strokeWidth="1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <p className="whitespace-pre-line">{msg.text}</p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3 py-2 font-serif text-[16px] leading-relaxed text-ink">
                        {msg.text && <FormattedAIText text={msg.text} tone="light" />}
                        
                        {/* If text is empty (processing in progress), render the plan directly */}
                        {!msg.text && msg.tasks && (
                          <div className="mt-2 w-full max-w-[650px]">
                            <Plan tasks={msg.tasks} />
                          </div>
                        )}

                        {/* If text is present (completed), render collapsible worked for dropdown */}
                        {msg.text && msg.tasks && (
                          <div className="mt-2 flex flex-col gap-2">
                            <button
                              onClick={() => togglePlanExpanded(msg.id)}
                              className="flex w-fit items-center gap-1.5 font-mono text-[11px] text-ink-muted transition-colors hover:text-ember-deep"
                            >
                              <ChevronDown className={`size-3.5 transition-transform duration-200 ${expandedPlans[msg.id] ? 'rotate-180' : ''}`} />
                              <span>worked for {formatDuration(msg.durationMs)}</span>
                            </button>
                            <AnimatePresence initial={false}>
                              {expandedPlans[msg.id] && (
                                <motion.div
                                  key={`expanded-plan-${msg.id}`}
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: 'auto', opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  className="overflow-hidden"
                                >
                                  <div className="mt-1 w-full max-w-[650px]">
                                    <Plan tasks={msg.tasks} />
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        )}
                      </div>
                    )}
                    <div className={`mt-0.5 flex items-center gap-1.5 px-1 font-mono text-[10px] text-ink-muted ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                      {msg.mode === 'search' && (
                        <span className="font-normal text-[#c2410c]">Deep Search</span>
                      )}
                      {msg.mode === 'think' && (
                        <span className="font-normal text-[#9a3412]">Automate</span>
                      )}
                      {msg.mode && <span className="text-black/20">•</span>}
                      <span>{msg.timestamp}</span>
                      {msg.sender === 'ai' && (
                        <>
                          <span className="text-black/20">•</span>
                          <span className="font-normal text-orange-700">worked for {formatDuration(msg.durationMs)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  {msg.sender === 'user' && (
                    <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-black/5 bg-white shadow-sm">
                      {user?.imageUrl ? (
                        <img src={user.imageUrl} alt={user.fullName || 'User'} className="size-full object-cover" />
                      ) : (
                        <User className="size-4 text-slate-600" />
                      )}
                    </div>
                  )}
                </motion.div>
                );
              })}

              {showTypingRow && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex gap-4 justify-start items-center"
                >
                  <div className="flex size-12 shrink-0 items-center justify-center">
                    <CastAIMascot mood={mascotMood} size={58} />
                  </div>
                  <span className="text-shimmer-ember font-mono text-[12px] tracking-wide">
                    {mascotMood === 'hard' ? 'Working through it' : mascotMood === 'thinking' ? 'Pondering' : 'Thinking'}
                  </span>
                </motion.div>
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Input area at the bottom - sticky floating container in the same scrollable div */}
          <div className="sticky bottom-0 z-20 w-full flex justify-center pb-6 pt-10 px-4 md:px-6 lg:px-8 bg-gradient-to-t from-background via-background/95 to-transparent pointer-events-none">
            <div className="w-full max-w-[720px] flex flex-col gap-4 pointer-events-auto">
              <div className="relative">
                <PromptInputBox 
                  onSend={handleSend}
                  isLoading={isTyping}
                  placeholder="Ask CastAI anything about meetings, notes, or tasks..."
                  className="max-w-full"
                  onHistoryClick={openHistory}
                contextLabel={isGuest ? 'Guest chat · stays on this device until you close the browser' : undefined}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating Convo History Modal (Gemini IDE style) */}
      <AnimatePresence>
        {showHistoryModal && (
          <motion.div
            key="history-modal-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
          >
            {/* Light frosted backdrop matching CastTalkModal */}
            <motion.div
              key="history-modal-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setShowHistoryModal(false)}
              className="absolute inset-0 bg-[#f4f4f5]/55 backdrop-blur-[6px]"
            />

            {/* Modal Bezel Shell matching CastTalk theme */}
            <motion.div
              key="history-modal-content"
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.35, ease: [0.075, 0.82, 0.165, 1] }}
              className="relative z-10 w-full max-w-[560px] rounded-[20px] bg-[#fafafa]/90 p-1 font-geist text-ink shadow-[0_40px_100px_-30px_rgba(154,52,18,0.36),0_0_0_1px_rgba(0,0,0,0.04)] backdrop-blur-xl"
            >
              <div className="relative flex max-h-[80vh] flex-col overflow-hidden rounded-2xl border-[0.8px] border-[#e0e0e0] bg-white">
                {/* Soft warm ember glow */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute -bottom-28 -left-20 size-72 rounded-full bg-[radial-gradient(closest-side,rgba(249,115,22,0.14),rgba(253,230,138,0.12)_60%,transparent)] blur-2xl"
                />

                {/* Header Search Area */}
                <div className="relative z-10 flex items-center gap-3 border-b border-black/[0.06] px-4 py-3.5">
                  <Search className="size-4 shrink-0 text-ember/80" />
                  <input
                    type="text"
                    placeholder="Search all conversations..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-transparent text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:outline-none"
                    autoFocus
                  />
                  <button
                    onClick={startNewChat}
                    className="flex shrink-0 items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-all hover:bg-ink-soft active:scale-[0.98]"
                  >
                    <Plus className="size-3.5" />
                    <span>New chat</span>
                  </button>
                </div>

                {/* Body List Area */}
                <div className="relative z-10 flex-1 overflow-y-auto p-3.5 space-y-5 no-scrollbar min-h-0">
                  {isLoadingHistory ? (
                    <div className="flex flex-col items-center justify-center py-20 text-ink-muted gap-2">
                      <Loader2 className="size-7 animate-spin text-ember" />
                      <span className="font-mono text-xs uppercase tracking-wider">Loading history...</span>
                    </div>
                  ) : (() => {
                    const filteredThreads = chatThreads.filter(thread => 
                      thread.title.toLowerCase().includes(searchQuery.toLowerCase())
                    );

                    if (filteredThreads.length === 0) {
                      return (
                        <div className="flex flex-col items-center justify-center py-20 text-ink-muted text-center">
                          <div className="mb-3 flex size-12 items-center justify-center rounded-2xl border border-[#f97316]/20 bg-[#fff4eb] text-ember">
                            <MessageSquare className="size-5" />
                          </div>
                          <span className="font-pixel text-base text-ink">No conversations found</span>
                          <span className="mt-1 font-serif text-sm text-ink-muted">Start a fresh chat with CastAI above.</span>
                        </div>
                      );
                    }

                    const { pinned, groups } = groupThreads(filteredThreads);

                    return (
                      <>
                        {/* Pinned Section */}
                        {pinned.length > 0 && (
                          <div className="space-y-1.5">
                            <h3 className="m-0 px-2.5 font-mono text-[10.5px] font-medium uppercase tracking-wider text-ember-deep/75">
                              Pinned
                            </h3>
                            <div className="space-y-1">
                              {pinned.map((thread) => {
                                const isActive = activeChatId === thread.id;
                                return (
                                  <div
                                    key={thread.id}
                                    className={`group flex items-center justify-between rounded-xl border px-3 py-2.5 transition-all duration-150 cursor-pointer ${
                                      isActive
                                        ? 'border-[#f97316]/30 bg-[#fff4eb] shadow-[0_2px_10px_-6px_rgba(249,115,22,0.35)]'
                                        : 'border-transparent hover:border-[#f97316]/25 hover:bg-[#fff6ee]'
                                    }`}
                                    onClick={() => loadChatThread(thread.id)}
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <MessageSquare
                                        className={`size-4 shrink-0 transition-colors ${
                                          isActive ? 'text-ember' : 'text-ink-muted/70 group-hover:text-ember'
                                        }`}
                                      />
                                      <span
                                        className={`truncate text-[14px] font-medium transition-colors ${
                                          isActive ? 'text-ember-deep' : 'text-ink-soft group-hover:text-ink'
                                        }`}
                                      >
                                        {thread.title}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          togglePinChat(thread.id, thread.pinned);
                                        }}
                                        className="rounded-lg p-1.5 text-ember transition-colors hover:bg-[#f97316]/15 hover:text-ember-deep"
                                        title="Unpin conversation"
                                      >
                                        <Pin className="size-3.5 fill-current" />
                                      </button>
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          deleteChatThread(thread.id);
                                        }}
                                        className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-red-50 hover:text-red-600"
                                        title="Delete conversation"
                                      >
                                        <Trash2 className="size-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Date Groups */}
                        {Object.entries(groups).map(([groupName, threads]) => {
                          if (threads.length === 0) return null;
                          return (
                            <div key={groupName} className="space-y-1.5">
                              <h3 className="m-0 px-2.5 font-mono text-[10.5px] font-medium uppercase tracking-wider text-ink-muted">
                                {groupName}
                              </h3>
                              <div className="space-y-1">
                                {threads.map((thread) => {
                                  const isActive = activeChatId === thread.id;
                                  return (
                                    <div
                                      key={thread.id}
                                      className={`group flex items-center justify-between rounded-xl border px-3 py-2.5 transition-all duration-150 cursor-pointer ${
                                        isActive
                                          ? 'border-[#f97316]/30 bg-[#fff4eb] shadow-[0_2px_10px_-6px_rgba(249,115,22,0.35)]'
                                          : 'border-transparent hover:border-[#f97316]/25 hover:bg-[#fff6ee]'
                                      }`}
                                      onClick={() => loadChatThread(thread.id)}
                                    >
                                      <div className="flex items-center gap-2.5 min-w-0">
                                        <MessageSquare
                                          className={`size-4 shrink-0 transition-colors ${
                                            isActive ? 'text-ember' : 'text-ink-muted/70 group-hover:text-ember'
                                          }`}
                                        />
                                        <span
                                          className={`truncate text-[14px] font-medium transition-colors ${
                                            isActive ? 'text-ember-deep' : 'text-ink-soft group-hover:text-ink'
                                          }`}
                                        >
                                          {thread.title}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            togglePinChat(thread.id, thread.pinned);
                                          }}
                                          className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-[#f97316]/15 hover:text-ember-deep"
                                          title="Pin conversation"
                                        >
                                          <Pin className="size-3.5" />
                                        </button>
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            deleteChatThread(thread.id);
                                          }}
                                          className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-red-50 hover:text-red-600"
                                          title="Delete conversation"
                                        >
                                          <Trash2 className="size-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </>
                    );
                  })()}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* AI Interrupt Modal */}
      <CastTalkModal
        isOpen={!!showInterruptModal}
        onClose={() => setShowInterruptModal(null)}
        maxWidth="max-w-[420px]"
      >
        <div className="flex flex-col font-geist">
          <h2 className="font-pixel text-[20px] font-normal text-ink leading-none mb-2.5">
            Automation in Progress
          </h2>
          <p className="text-[14px] text-slate-500 leading-relaxed mb-6">
            Switching page will interrupt the AI model&apos;s automation process. Exiting now will terminate the active task.
          </p>
          <div className="flex justify-end gap-3 pt-4 border-t border-[#E5E7EB]">
            <button
              type="button"
              onClick={() => setShowInterruptModal(null)}
              className="px-5 py-2.5 rounded-full text-[14px] font-semibold hover:bg-[#F9FAFB] transition-colors text-[#374151] border border-[#E5E7EB] hover:border-[#D1D5DB] shadow-sm bg-white"
            >
              Back
            </button>
            <button
              type="button"
              onClick={exitAutomation}
              className="px-5 py-2.5 rounded-full text-[14px] font-semibold text-white bg-red-600 hover:bg-red-700 shadow-sm transition-colors"
            >
              Exit
            </button>
          </div>
        </div>
      </CastTalkModal>
    </div>
  );
}
