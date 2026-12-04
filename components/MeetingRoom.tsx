'use client';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  CallParticipantsList,
  CallStatsButton,
  CallingState,
  PaginatedGridLayout,
  SpeakerLayout,
  useCallStateHooks,
  ToggleAudioPublishingButton,
  ToggleVideoPublishingButton,
  ScreenShareButton,
  useCall,
  ParticipantView,
  ParticipantsAudio,
} from '@stream-io/video-react-sdk';
import { useRouter } from 'next/navigation';
import { useUser } from '@/providers/IdentityProvider';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Users, SquaresFour, GridFour, Monitor,
  CaretUp, CaretDown, Microphone, MicrophoneSlash, VideoCamera, VideoCameraSlash,
  ClosedCaptioning, ArrowSquareUp, HandPalm, DotsThreeVertical,
  Info, Copy, ChatCircle, Sparkle, ShieldWarning, DotsThree,
  MagnifyingGlass, UserPlus, Crown, ShieldCheck, PushPin, X, UserCircle, Check
} from '@/components/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { useToast } from '@/components/ui/use-toast';
import AcceptCall from '@/components/AcceptCall';

import Loader from './Loader';
import CastAIMascot from './CastAIMascot';
import { cn } from '@/lib/utils';
import { Ripple } from './ui/ripple';
import dynamic from 'next/dynamic';
import { useTranscription, STT_MAX_CONCURRENT_SLOTS, type SttSlotState } from '@/hooks/useTranscription';
import type { TranscriptItem } from './GoogleMeetTranscriptsSidebar';
import type { MeetingAIChatThread } from './GoogleMeetCastAISidebar';

const GoogleMeetTranscriptsSidebar = dynamic(
  () => import('./GoogleMeetTranscriptsSidebar'),
  { ssr: false }
);
const GoogleMeetCastAISidebar = dynamic(
  () => import('./GoogleMeetCastAISidebar'),
  { ssr: false }
);
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
} from '@/components/ui/drawer';

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return [h, s, l];
}

// HSL to hex conversion
function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1/6) return p + (q - p) * 6 * t;
    if (t < 1/2) return q;
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
    return p;
  };
  let r: number, g: number, b: number;
  if (s === 0) { r = g = b = l; } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  const toHex = (c: number) => Math.round(c * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Build a full palette from a single accent hex
function buildPalette(accent: string) {
  const r = parseInt(accent.slice(1, 3), 16);
  const g = parseInt(accent.slice(3, 5), 16);
  const b = parseInt(accent.slice(5, 7), 16);
  const [h, s, l] = rgbToHsl(r, g, b);

  const dark = hslToHex(h, s * 0.85, l * 0.75);
  const gR = Math.round(r * 0.7);
  const gG = Math.round(g * 0.7);
  const gB = Math.round(b * 0.7);

  return {
    accent,
    dark,
    glow: `rgba(${gR},${gG},${gB},.08)`,
  };
}

// Default fallback palette (dusty purple)
const DEFAULT_PALETTE = buildPalette('#6C4660');

// Custom video fallback mimicking Google Meet off-camera screen
const CustomVideoFallback = React.forwardRef<HTMLDivElement, { participant?: any }>((props, ref) => {
  const { participant } = props;
  const [palette, setPalette] = useState(DEFAULT_PALETTE);
  
  const initials = participant?.name?.[0] || 'U';

  // Extract dominant colorful accent from profile image
  useEffect(() => {
    if (!participant?.image) return;

    let isMounted = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = participant.image;

    img.onload = () => {
      try {
        const size = 20;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        // Only average COLORFUL pixels — skip greys, blacks, whites
        let hSum = 0, sSum = 0, lSum = 0, count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);

          // Skip: low saturation (grey/black clothing), too dark, too bright
          if (s < 0.15) continue;
          if (l < 0.15) continue;
          if (l > 0.92) continue;

          hSum += h;
          sSum += s;
          lSum += l;
          count++;
        }

        if (count < 5) return; // not enough colorful pixels, keep default

        if (!isMounted) return;
        const avgH = hSum / count;
        const avgS = sSum / count;
        const avgL = lSum / count;

        // Darken ~20%, desaturate ~15% → muted Meet-style tone
        const finalS = avgS * 0.85;
        const finalL = Math.min(avgL * 0.55, 0.38); // keep it dark like Meet

        const accent = hslToHex(avgH, finalS, finalL);
        setPalette(buildPalette(accent));
      } catch {
        // CORS error — keep default palette
      }
    };

    return () => {
      isMounted = false;
    };
  }, [participant?.image]);

  return (
    <div 
      ref={ref} 
      className="w-full h-full flex items-center justify-center relative overflow-hidden select-none"
      style={{ backgroundColor: palette.dark }}
    >
      {/* Layer 1: Flat gradient — same hue, subtle contrast */}
      <div 
        className="absolute inset-0 z-[1]"
        style={{
          background: `linear-gradient(90deg, ${palette.dark} 0%, ${palette.accent} 100%)`,
        }}
      />

      {/* Layer 2: Radial center glow — tinted */}
      <div 
        className="absolute inset-0 z-[2]"
        style={{
          background: `radial-gradient(circle at center, ${palette.glow} 0%, transparent 55%)`,
        }}
      />

      {/* Layer 3: Vignette — darker corners */}
      <div 
        className="absolute inset-0 z-[3]"
        style={{
          background: `radial-gradient(circle at center, transparent 40%, rgba(0,0,0,0.15) 100%)`,
        }}
      />

      {/* (Film-grain SVG noise removed: at 2% opacity it was invisible, but every
          camera-off tile repainted a 6-octave feTurbulence filter — expensive on phones,
          especially during layout animations when people join/leave.) */}

      {/* Layer 5: Avatar (no shadow or back glow) */}
      {participant?.image ? (
        <div className="relative z-10">
          <img 
            src={participant.image} 
            alt={participant?.name || 'User'}
            className="w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 rounded-full object-cover relative z-10"
          />
        </div>
      ) : (
        <div className="w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 rounded-full bg-white/10 text-white flex items-center justify-center text-2xl md:text-3xl font-semibold relative z-10 uppercase">
          {initials}
        </div>
      )}
    </div>
  );
});
CustomVideoFallback.displayName = 'CustomVideoFallback';

// Global map to track pending call leave timeouts to prevent React StrictMode double-mount issues
// Animated Hand Raise Badge on Participant Tiles (Google Meet style)
const RaisedHandTileBadge = ({ name }: { name: string }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsExpanded(true);
    }, 700); // 700ms initial pop-up delay before expanding name
    return () => clearTimeout(timer);
  }, []);

  return (
    <motion.div
      initial={{ y: 24, opacity: 0, scale: 0.8 }}
      animate={{ y: 0, opacity: 1, scale: 1 }}
      exit={{ y: 24, opacity: 0, scale: 0.8 }}
      transition={{ type: 'spring', stiffness: 350, damping: 26 }}
      className="absolute bottom-3 left-3 z-30 flex items-center bg-[#f97316] text-white rounded-full shadow-lg overflow-hidden h-8 px-2.5 select-none pointer-events-none"
    >
      <div className="flex items-center justify-center shrink-0">
        <HandPalm size={18} weight="fill" className="text-white" />
      </div>
      <AnimatePresence>
        {isExpanded && (
          <motion.span
            initial={{ width: 0, opacity: 0, marginLeft: 0 }}
            animate={{ width: 'auto', opacity: 1, marginLeft: 6 }}
            exit={{ width: 0, opacity: 0, marginLeft: 0 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className="text-xs font-semibold whitespace-nowrap overflow-hidden pr-1 text-white"
          >
            {name}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

const TILE_TRANSITION = { duration: 0.32, ease: [0.16, 1, 0.3, 1] as const };

type CallTileProps = {
  participant: any;
  showVideo: boolean;
  isSpotlight: boolean;
  isHandUp: boolean;
  name: string;
  className: string;
  compact?: boolean;
};

/**
 * One participant tile, memoized.
 *
 * Stream patches every participant's audioLevel / isSpeaking many times a second
 * while anyone talks (SFU audioLevelChanged events), and each patch gives every
 * participant object a new identity. Without memo, all tiles — video elements,
 * framer-motion wrappers, avatar fallbacks — re-rendered on every one of those
 * patches. The comparator only looks at what the tile actually draws.
 */
const CallTile = React.memo(
  React.forwardRef<HTMLDivElement, CallTileProps>(
    ({ participant: p, showVideo, isSpotlight, isHandUp, name, className, compact }, ref) => (
      <motion.div
        ref={ref}
        layout="position"
        initial={{ scale: 0.96, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.96, opacity: 0 }}
        transition={TILE_TRANSITION}
        className={cn(className, isHandUp && 'hand-raised-active')}
      >
        {showVideo ? (
          <ParticipantView
            participant={p}
            VideoPlaceholder={CustomVideoFallback as any}
            ParticipantViewUI={null}
            muteAudio
            className="w-full h-full"
          />
        ) : (
          <CustomVideoFallback participant={p} />
        )}
        {isSpotlight && (
          <div
            className={cn(
              'absolute z-30 flex items-center bg-[#f97316]/90 text-white rounded-full font-mono shadow-md backdrop-blur-sm border border-[#fdba74]/40 select-none pointer-events-none',
              compact ? 'top-2 left-2 gap-1 px-2 py-0.5 text-[10px]' : 'top-3 left-3 gap-1.5 px-2.5 py-1 text-[11px]'
            )}
          >
            <Sparkle size={compact ? 11 : 12} weight="fill" className="text-[#fde68a]" />
            <span>Spotlight</span>
          </div>
        )}
        {!isHandUp && (
          <div className="absolute bottom-2.5 left-2.5 z-20 max-w-[82%] truncate rounded-lg bg-black/50 px-2.5 py-1 text-[11px] sm:text-xs font-medium text-white backdrop-blur-sm pointer-events-none select-none">
            {name}
          </div>
        )}
        <AnimatePresence>{isHandUp && <RaisedHandTileBadge name={name} />}</AnimatePresence>
      </motion.div>
    )
  ),
  (prev, next) =>
    prev.showVideo === next.showVideo &&
    prev.isSpotlight === next.isSpotlight &&
    prev.isHandUp === next.isHandUp &&
    prev.name === next.name &&
    prev.className === next.className &&
    prev.compact === next.compact &&
    prev.participant.sessionId === next.participant.sessionId &&
    prev.participant.videoStream === next.participant.videoStream &&
    prev.participant.screenShareStream === next.participant.screenShareStream &&
    prev.participant.image === next.participant.image &&
    prev.participant.name === next.participant.name &&
    prev.participant.publishedTracks.join(',') === next.participant.publishedTracks.join(',')
);
CallTile.displayName = 'CallTile';

// Custom 1:1 Google Meet Replica People Sidebar Panel
const GoogleMeetPeopleSidebar = ({ 
  onClose, 
  participants, 
  userRoles, 
  setUserRoles, 
  call,
  toast,
  isAllMuted,
  setIsAllMuted,
  pinnedSessionId,
  setPinnedSessionId,
  isHost,
  onRemoveParticipant,
  inDrawer = false,
}: { 
  onClose: () => void; 
  participants: any[]; 
  userRoles: Record<string, string>; 
  setUserRoles: React.Dispatch<React.SetStateAction<Record<string, string>>>; 
  call: any;
  toast: any;
  isAllMuted: boolean;
  setIsAllMuted: React.Dispatch<React.SetStateAction<boolean>>;
  pinnedSessionId: string | null;
  setPinnedSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  isHost?: boolean;
  onRemoveParticipant: (participant: any, displayName: string) => Promise<void>;
  inDrawer?: boolean;
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [isContributorsOpen, setIsContributorsOpen] = useState(true);

  const filteredParticipants = participants.filter((p) => {
    const name = p.name || 'Participant';
    return name.toLowerCase().includes(searchQuery.toLowerCase());
  });

  const localUser = participants.find((p) => p.isLocalParticipant);
  const hostUserId = call?.state?.createdBy?.id || (call?.state?.custom as any)?.createdBy;
  const isLocalHost = Boolean(
    isHost ||
    (localUser?.userId && hostUserId === localUser.userId) ||
    (call?.state?.createdBy?.id && localUser?.userId === call.state.createdBy.id)
  );

  const effectiveLocalRole = localUser?.userId ? userRoles[localUser.userId] : undefined;
  const currentUserRole = effectiveLocalRole || (isLocalHost ? 'Meeting host' : 'Participant');

  // Role permissions hierarchy:
  // 1. Host: Highest access, can assign roles, Mute All, and remove participants
  const canAssignRoles = isLocalHost || currentUserRole === 'Meeting host';
  // 2. Moderator & Host: Can remove participants from meeting
  const canRemoveParticipants = isLocalHost || currentUserRole === 'Meeting host' || currentUserRole === 'Moderator';
  // 3. Host only: Can Mute All
  const canMuteAll = isLocalHost || currentUserRole === 'Meeting host';

  const handleMuteAll = async () => {
    const nextState = !isAllMuted;
    setIsAllMuted(nextState);

    if (call) {
      try {
        if (nextState) {
          await call.sendCustomEvent({ type: 'mute-all-users' });
        } else {
          await call.sendCustomEvent({ type: 'unmute-all-users' });
        }
      } catch (e) {
        console.error(e);
        toast({ title: "Action failed" });
      }
    }
  };

  const setRole = (userId: string, role: string) => {
    setUserRoles((prev) => {
      const updated = { ...prev, [userId]: role };
      if (call) {
        // 1. Sync directly to Stream call server state (persists & syncs automatically)
        call.update({ custom: { ...(call.state?.custom || {}), userRoles: updated } }).catch(() => {});
        // 2. Broadcast custom event for immediate instant delivery
        call.sendCustomEvent({
          type: 'set-user-role',
          targetUserId: userId,
          role: role,
          roles: updated,
        }).catch(console.error);
      }
      return updated;
    });
    toast({ title: `Role updated to ${role}` });
  };

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col overflow-hidden text-white select-none',
        inDrawer
          ? 'bg-transparent'
          : 'rounded-2xl border border-white/[0.08] bg-[#161618] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.75)]'
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <h2 className="m-0 font-pixel text-[17px] font-normal leading-none tracking-tight text-white">Participants</h2>
          <span className="inline-flex items-center justify-center rounded-md bg-white/[0.07] px-2 py-1 font-mono text-[11px] leading-none text-white/70">
            {participants.length}
          </span>
        </div>
        <button
          onClick={onClose}
          className="flex size-8 items-center justify-center rounded-lg text-white/55 transition-colors hover:bg-white/[0.07] hover:text-white cursor-pointer"
          title="Close participants"
        >
          <X size={16} weight="bold" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-4">
        {/* Action Button: Mute All (Visible exclusively to Host) */}
        {canMuteAll && (
          <div className="mb-3.5">
            <button
              onClick={handleMuteAll}
              className={cn(
                'flex w-full items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium transition-all duration-200 cursor-pointer',
                isAllMuted
                  ? 'border-red-500/40 bg-[#ea4335] text-white hover:bg-[#d93025]'
                  : 'border-[#f97316]/30 bg-[#f97316]/15 text-[#fdba74] hover:bg-[#f97316]/25'
              )}
            >
              <MicrophoneSlash size={16} weight="bold" />
              <span>{isAllMuted ? 'Unmute all' : 'Mute all (Except Spotlight)'}</span>
            </button>
          </div>
        )}

        {/* Search Input */}
        <div className="relative mb-4 flex items-center rounded-xl border border-white/10 bg-[#1c1b1e] px-3 py-2 transition-colors focus-within:border-[#f97316]/50">
          <MagnifyingGlass size={15} className="mr-2 shrink-0 text-white/40" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search people..."
            className="w-full bg-transparent text-[13px] text-white placeholder:text-white/35 outline-none"
          />
        </div>

        {/* Section Sub-header */}
        <div className="mb-2 px-1 font-mono text-[10px] uppercase tracking-wider text-white/40">
          In the meeting
        </div>

        {/* Contributors Accordion Card */}
        <div className="no-scrollbar flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.02]">
            {/* Card Title Header */}
            <div
              onClick={() => setIsContributorsOpen(!isContributorsOpen)}
              className="flex cursor-pointer items-center justify-between border-b border-white/[0.06] px-4 py-2.5 transition-colors hover:bg-white/[0.04]"
            >
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-white/90">Contributors</span>
                <span className="font-mono text-[11px] text-white/45">{filteredParticipants.length}</span>
              </div>
              {isContributorsOpen ? (
                <CaretUp size={15} className="text-white/45" />
              ) : (
                <CaretDown size={15} className="text-white/45" />
              )}
            </div>

          {/* Participant List */}
          {isContributorsOpen && (
            <div className="flex flex-col divide-y divide-[#3c4043]/30">
              {filteredParticipants.map((p) => {
                const displayName = p.name || 'Participant';
                const role = userRoles[p.userId] || (p.userId === hostUserId ? 'Meeting host' : 'Participant');
                const isSpotlight = role === 'Spotlight';

                return (
                  <div key={p.sessionId || p.userId} className="flex items-center justify-between px-4 py-3 hover:bg-white/5 transition-colors">
                    {/* User info */}
                    <div className="flex items-center gap-3 min-w-0">
                      {p.image ? (
                        <img src={p.image} alt={displayName} className="size-9 rounded-full object-cover shrink-0" />
                      ) : (
                        <div className="size-9 rounded-full bg-[#155724] text-white flex items-center justify-center text-xs font-bold shrink-0 uppercase">
                          {displayName[0]}
                        </div>
                      )}
                      <div className="flex flex-col min-w-0">
                        <span className="text-sm font-medium text-white truncate">
                          {displayName} {p.isLocalParticipant ? '(You)' : ''}
                        </span>
                        <div className="text-xs truncate font-normal mt-0.5">
                          {role === 'Meeting host' ? (
                            <span className="text-amber-400 flex items-center gap-1 font-medium">
                              <Crown size={12} weight="fill" /> Meeting host
                            </span>
                          ) : role === 'Moderator' ? (
                            <span className="text-orange-300 flex items-center gap-1 font-medium">
                              <ShieldCheck size={12} weight="fill" /> Moderator
                            </span>
                          ) : isSpotlight ? (
                            <span className="text-purple-400 flex items-center gap-1 font-medium">
                              <Sparkle size={12} weight="fill" /> Spotlight Presenter
                            </span>
                          ) : (
                            <span className="text-[#9aa0a6]">Participant</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right actions: Dropdown menu */}
                    <div className="flex items-center gap-2 shrink-0">
                      <DropdownMenu>
                        <DropdownMenuTrigger className="p-1.5 rounded-full hover:bg-white/10 text-slate-300 hover:text-white transition-colors outline-none cursor-pointer">
                          <DotsThreeVertical size={18} weight="bold" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="bg-[#202124] border border-[#3c4043] text-white rounded-xl shadow-2xl min-w-[200px] p-1.5 z-[120]">
                          {/* Pin Option for all attendees */}
                          <DropdownMenuItem 
                            onClick={() => setPinnedSessionId(pinnedSessionId === p.sessionId ? null : p.sessionId)}
                            className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/10 text-slate-200"
                          >
                            <PushPin size={15} className={pinnedSessionId === p.sessionId ? "text-orange-300" : ""} />
                            <span>{pinnedSessionId === p.sessionId ? 'Unpin from screen' : 'Pin to screen'}</span>
                          </DropdownMenuItem>

                          {/* Role Management (HOST ONLY) */}
                          {canAssignRoles && !p.isLocalParticipant && (
                            <>
                              <DropdownMenuSeparator className="bg-[#3c4043]/50 my-1" />
                              <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest px-3 py-1.5">
                                Assign Role
                              </div>
                              
                              <DropdownMenuItem 
                                onClick={() => setRole(p.userId, 'Meeting host')}
                                className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/10 text-slate-200"
                              >
                                <Crown size={15} className="text-amber-400" />
                                <span>Set as Host</span>
                              </DropdownMenuItem>
                              
                              <DropdownMenuItem 
                                onClick={() => setRole(p.userId, 'Moderator')}
                                className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/10 text-slate-200"
                              >
                                <ShieldCheck size={15} className="text-orange-300" />
                                <span>Set as Moderator</span>
                              </DropdownMenuItem>

                              {/* Spotlight toggle */}
                              <DropdownMenuItem 
                                onClick={() => setRole(p.userId, isSpotlight ? 'Participant' : 'Spotlight')}
                                className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-purple-500/15 text-purple-300"
                              >
                                <Sparkle size={15} className="text-purple-400" weight={isSpotlight ? "fill" : "bold"} />
                                <span>{isSpotlight ? 'Remove Spotlight' : 'Give Spotlight'}</span>
                              </DropdownMenuItem>
                              
                              <DropdownMenuItem 
                                onClick={() => setRole(p.userId, 'Participant')}
                                className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/10 text-slate-200"
                              >
                                <UserCircle size={15} className="text-slate-400" />
                                <span>Set as Participant</span>
                              </DropdownMenuItem>
                            </>
                          )}

                          {/* Moderator & Host Kick Option */}
                          {canRemoveParticipants && !p.isLocalParticipant && (
                            <>
                              <DropdownMenuSeparator className="bg-white/10 my-1" />
                              <DropdownMenuItem
                                onClick={() => void onRemoveParticipant(p, displayName)}
                                className="flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-red-500/10 text-red-400"
                              >
                                <span className="font-semibold">Remove from meeting</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  );
};

const pendingLeaves = new Map<string, NodeJS.Timeout>();

type CallLayoutType = 'grid' | 'fullscreen';

const MeetingRoom = ({ lobbyMicOn = true, lobbyCameraOn = true }: { lobbyMicOn?: boolean; lobbyCameraOn?: boolean }) => {
  const router = useRouter();
  const { user } = useUser();
  const [layout, setLayout] = useState<CallLayoutType>('grid');
  const [activeSidebar, setActiveSidebar] = useState<'people' | 'transcripts' | 'ai' | null>(null);
  const showParticipants = activeSidebar === 'people';
  const isTranscriptsOpen = activeSidebar === 'transcripts';
  const isCastAIOpen = activeSidebar === 'ai';
  const [meetingTranscripts, setMeetingTranscripts] = useState<TranscriptItem[]>([]);
  // Meeting-scoped CastAI chat threads: persists across closing/reopening CastAI in THIS call,
  // and resets automatically if call.id changes (never leaks between meetings).
  const [aiChatThreads, setAiChatThreads] = useState<MeetingAIChatThread[]>([]);
  const [activeAIChatId, setActiveAIChatId] = useState<string | null>(null);
  const [remoteInterimText, setRemoteInterimText] = useState('');
  const [remoteInterimSpeaker, setRemoteInterimSpeaker] = useState('');
  const [userRoles, setUserRoles] = useState<Record<string, string>>({});
  const userRolesRef = useRef<Record<string, string>>(userRoles);
  useEffect(() => {
    userRolesRef.current = userRoles;
  }, [userRoles]);
  const [pinnedSessionId, setPinnedSessionId] = useState<string | null>(null);
  // Ghost-session pruning: tracks sessionIds that explicitly left, were kicked, or
  // disappeared from Stream's authoritative REST state while stuck in local WS state.
  const [dismissedSessions, setDismissedSessions] = useState<Set<string>>(() => new Set());
  const missingPollsRef = useRef<Map<string, number>>(new Map());
  const [isPollingSync, setIsPollingSync] = useState(false);

  const dismissSession = useCallback((sessionId?: string) => {
    if (!sessionId) return;
    setDismissedSessions((prev) => {
      if (prev.has(sessionId)) return prev;
      const next = new Set(prev);
      next.add(sessionId);
      return next;
    });
  }, []);
  const [isAllMuted, setIsAllMuted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  // Blur any focused dropdown trigger/item before opening the mobile Vaul Drawer so
  // aria-hidden="true" on <main> never conflicts with a still-focused descendant.
  const openingDrawerFromMenuRef = useRef(false);
  const toggleSidebarSafely = useCallback(
    (target: 'people' | 'transcripts' | 'ai') => {
      if (isMobile) {
        openingDrawerFromMenuRef.current = true;
      }
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (isMobile) {
        window.setTimeout(() => {
          setActiveSidebar((prev) => (prev === target ? null : target));
        }, 0);
      } else {
        setActiveSidebar((prev) => (prev === target ? null : target));
      }
    },
    [isMobile]
  );

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  const { useCallCallingState, useCameraState, useMicrophoneState, useScreenShareState, useHasOngoingScreenShare, useLocalParticipant, useParticipants } = useCallStateHooks();
  const participants = useParticipants();
  const cameraState = useCameraState();
  const micState = useMicrophoneState();
  const screenShareState = useScreenShareState();
  const hasOngoingScreenShare = useHasOngoingScreenShare();
  const localParticipant = useLocalParticipant();
  const isMicMuted = micState.isMute;
  const isCameraMuted = cameraState.isMute;
  const isScreenSharing = !screenShareState.isMute;
  const call = useCall();
  const hostUserId = call?.state?.createdBy?.id || (call?.state?.custom as any)?.createdBy;
  const isHost = Boolean(user?.id && hostUserId === user.id);
  const [waitingQueue, setWaitingQueue] = useState<Array<{ userId: string; userName: string; userImage: string }>>([]);

  const [timeStr, setTimeStr] = useState('');
  const [isCcActive, setIsCcActive] = useState(false);
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [raisedHandsMap, setRaisedHandsMap] = useState<Record<string, { name: string; timestamp: number }>>({});
  const { toast } = useToast();
  const hasLeftRef = useRef(false);

  const handleRemoveParticipant = useCallback(
    async (p: any, displayName: string) => {
      if (!call || !p) return;
      const targetUserId = p.userId;
      const targetSessionId = p.sessionId;

      // 1. Tell the live participant to leave immediately (works for guests too,
      //    who are not call members so removeMembers() fails for them).
      call
        .sendCustomEvent({
          type: 'force-remove',
          targetUserId,
          targetSessionId,
        })
        .catch(() => {});

      // 2. Ask Stream's backend to kick/block if possible (ignore 404/non-member errors
      //    for already-departed ghost guests).
      try {
        if (typeof (call as any).blockUser === 'function' && targetUserId) {
          await (call as any).blockUser(targetUserId);
        } else if (typeof (call as any).removeMembers === 'function' && targetUserId) {
          await (call as any).removeMembers([targetUserId]);
        }
      } catch {
        // Guest may already have disconnected or isn't a permanent call member —
        // fall through to prune their ghost tile cleanly.
      }

      // 3. Broadcast ghost prune so every participant clears the tile right away
      call
        .sendCustomEvent({
          type: 'prune-ghost',
          sessionId: targetSessionId,
          userId: targetUserId,
        })
        .catch(() => {});

      dismissSession(targetSessionId);
      if (pinnedSessionId === targetSessionId) setPinnedSessionId(null);
      toast({ title: `${displayName} was removed from the meeting` });
    },
    [call, dismissSession, pinnedSessionId, toast]
  );

  // Latest participant list for the long-lived custom event listener
  const participantsRef = useRef(participants);
  useEffect(() => {
    participantsRef.current = participants;
  }, [participants]);

  const customName = typeof window !== 'undefined' ? localStorage.getItem('streamDisplayName') : null;
  const currentUserId = localParticipant?.userId || user?.id || 'local-user';
  const displayName = localParticipant?.name || customName || user?.fullName || user?.firstName || 'Participant';

  const lastBroadcastRef = useRef(0);
  const lastPartialTextRef = useRef('');

  // Broadcast and locally display speech segment
  const handleTranscriptSegment = useCallback(
    (segment: { text: string; speaker: string; isPartial?: boolean }) => {
      // Ignore punctuation-only tokens like lone '.' or '...'
      if (!segment.text || !/[a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]/.test(segment.text)) {
        return;
      }
      const now = Date.now();

      // 1. Add committed final segments to the meetingTranscripts list
      if (!segment.isPartial) {
        setMeetingTranscripts((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.userId === currentUserId && now - last.timestamp < 8000) {
            if (last.text.trim().toLowerCase().endsWith(segment.text.trim().toLowerCase())) {
              return prev;
            }
            const next = [...prev];
            next[next.length - 1] = {
              ...last,
              text: `${last.text} ${segment.text}`,
              timestamp: now,
            };
            return next;
          }
          return [
            ...prev,
            {
              id: `t-${currentUserId}-${now}-${Math.random().toString(36).substring(2, 7)}`,
              userId: currentUserId,
              speaker: segment.speaker || displayName,
              text: segment.text,
              timestamp: now,
              avatar: user?.imageUrl || localParticipant?.image,
              isLocal: true,
            },
          ];
        });
      }

      // 2. Broadcast to all call participants via Stream custom event.
      // Each event is an HTTP request to Stream and a re-render on every other device,
      // and every speaker broadcasts their own captions, so the rate multiplies by the
      // number of people talking. Partials: at most 1 per second and only when the
      // text changed. Finals: sent immediately.
      if (call) {
        const isNewPartial = segment.isPartial && segment.text !== lastPartialTextRef.current;
        if (!segment.isPartial || (isNewPartial && now - lastBroadcastRef.current > 1000)) {
          lastBroadcastRef.current = now;
          lastPartialTextRef.current = segment.isPartial ? segment.text : '';
          call
            .sendCustomEvent({
              type: 'live-caption',
              userId: currentUserId,
              speaker: segment.speaker || displayName,
              text: segment.text,
              timestamp: now,
              isPartial: !!segment.isPartial,
            })
            .catch(() => {});
        }
      }
    },
    [call, currentUserId, displayName, user?.imageUrl, localParticipant?.image]
  );

  // ── Room-Wide FIFO Speaker Slot Queue (maximizes Speechmatics 2-slot free tier for 6-10+ users) ──
  // Tracks which peers hold an active STT slot or are waiting in queue over Stream custom events.
  // Zero DB/Redis calls; stale leases expire after 11s; active speakers fast-release after 2.2s
  // of silence whenever another participant is queued, handing off in <100ms with buffered audio.
  const STT_SLOT_LEASE_MS = 11_000;
  const sttRemoteActiveRef = useRef<Map<string, number>>(new Map());
  const sttRemoteQueueRef = useRef<Map<string, { queuedAt: number; lastSeen: number }>>(new Map());
  const mySttSlotStateRef = useRef<SttSlotState>('idle');
  const mySttQueuedAtRef = useRef<number>(0);
  const notifySttSlotAvailableRef = useRef<() => void>(() => {});

  const pruneStaleSttPeers = useCallback(() => {
    const now = Date.now();
    let freed = false;
    sttRemoteActiveRef.current.forEach((lastSeen, uid) => {
      if (now - lastSeen > STT_SLOT_LEASE_MS) {
        sttRemoteActiveRef.current.delete(uid);
        freed = true;
      }
    });
    sttRemoteQueueRef.current.forEach((entry, uid) => {
      if (now - entry.lastSeen > STT_SLOT_LEASE_MS) {
        sttRemoteQueueRef.current.delete(uid);
        freed = true;
      }
    });
    return freed;
  }, []);

  const canOpenSttSlot = useCallback(() => {
    pruneStaleSttPeers();
    const activeCount = sttRemoteActiveRef.current.size;
    if (activeCount >= STT_MAX_CONCURRENT_SLOTS) return false;
    const myTs = mySttQueuedAtRef.current || Date.now();
    let ahead = 0;
    sttRemoteQueueRef.current.forEach((info, uid) => {
      if (info.queuedAt < myTs || (info.queuedAt === myTs && uid < currentUserId)) {
        ahead += 1;
      }
    });
    return activeCount + ahead < STT_MAX_CONCURRENT_SLOTS;
  }, [currentUserId, pruneStaleSttPeers]);

  const hasQueuedSttPeers = useCallback(() => {
    pruneStaleSttPeers();
    return sttRemoteQueueRef.current.size > 0;
  }, [pruneStaleSttPeers]);

  const broadcastSttSlotState = useCallback(
    (nextState: SttSlotState) => {
      mySttSlotStateRef.current = nextState;
      if (nextState === 'queued') {
        if (!mySttQueuedAtRef.current) mySttQueuedAtRef.current = Date.now();
      } else {
        mySttQueuedAtRef.current = 0;
      }
      call
        ?.sendCustomEvent({
          type: 'stt-slot-state',
          userId: currentUserId,
          state: nextState,
          queuedAt: mySttQueuedAtRef.current,
        })
        .catch(() => {});
    },
    [call, currentUserId]
  );

  // — Real-time transcription (Taglish: Speechmatics / Soniox switchable + FIFO slot queue) —
  const {
    interimText,
    connectionStatus: transcriptionStatus,
    slotState: sttSlotState,
    error: transcriptionError,
    start: startTranscription,
    stop: stopTranscription,
    notifySlotAvailable,
  } = useTranscription({
    onTranscript: handleTranscriptSegment,
    canOpenSlot: canOpenSttSlot,
    hasQueuedPeers: hasQueuedSttPeers,
    onSlotStateChange: broadcastSttSlotState,
  });

  useEffect(() => {
    notifySttSlotAvailableRef.current = notifySlotAvailable;
  }, [notifySlotAvailable]);

  // Keep active/queued leases fresh every 4s & expire stale remote leases cleanly
  useEffect(() => {
    if (!call) return;
    const timer = window.setInterval(() => {
      if (mySttSlotStateRef.current !== 'idle') {
        call
          .sendCustomEvent({
            type: 'stt-slot-state',
            userId: currentUserId,
            state: mySttSlotStateRef.current,
            queuedAt: mySttQueuedAtRef.current,
          })
          .catch(() => {});
      }
      if (pruneStaleSttPeers()) {
        notifySttSlotAvailableRef.current();
      }
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [call, currentUserId, pruneStaleSttPeers]);

  const toggleTranscriptsSidebar = useCallback(() => {
    setActiveSidebar((prev) => {
      if (prev === 'transcripts') {
        return null;
      } else {
        if (!isCcActive) {
          setIsCcActive(true);
        }
        return 'transcripts';
      }
    });
  }, [isCcActive]);

  const handleStartTranscriptionFromSidebar = useCallback(() => {
    setIsCcActive(true);
  }, []);

  const handleStopTranscriptionFromSidebar = useCallback(() => {
    setIsCcActive(false);
  }, []);

  // Auto-clear remote interim speech after inactivity
  useEffect(() => {
    if (remoteInterimText) {
      const timer = setTimeout(() => {
        setRemoteInterimText('');
        setRemoteInterimSpeaker('');
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [remoteInterimText]);

  // Captions are a meeting-wide request, like Google Meet. Each device can only
  // transcribe its own mic, so when anyone turns CC on, that request is announced
  // to the call ('captions-demand') and every participant with an unmuted mic
  // transcribes themselves and broadcasts the text. Requests are re-announced
  // every 10s (late joiners pick them up) and expire after 25s without a heartbeat.
  const [remoteCaptionDemand, setRemoteCaptionDemand] = useState<Record<string, { name: string; lastSeen: number }>>({});
  // Refs let the long-lived custom event listener read current values
  const isCcActiveRef = useRef(isCcActive);
  const remoteCaptionDemandRef = useRef(remoteCaptionDemand);
  useEffect(() => {
    isCcActiveRef.current = isCcActive;
    remoteCaptionDemandRef.current = remoteCaptionDemand;
  }, [isCcActive, remoteCaptionDemand]);

  const sendCaptionDemand = useCallback(
    (on: boolean) => {
      call?.sendCustomEvent({ type: 'captions-demand', userId: currentUserId, name: displayName, on }).catch(() => {});
    },
    [call, currentUserId, displayName]
  );
  const sendCaptionDemandRef = useRef(sendCaptionDemand);
  useEffect(() => {
    sendCaptionDemandRef.current = sendCaptionDemand;
  }, [sendCaptionDemand]);

  const wasCcActiveRef = useRef(false);
  useEffect(() => {
    if (!call) return;
    if (!isCcActive) {
      // Only announce "off" if we had announced "on" before
      if (wasCcActiveRef.current) sendCaptionDemand(false);
      wasCcActiveRef.current = false;
      return;
    }
    wasCcActiveRef.current = true;
    sendCaptionDemand(true);
    const heartbeat = setInterval(() => sendCaptionDemand(true), 10_000);
    return () => clearInterval(heartbeat);
  }, [call, isCcActive, sendCaptionDemand]);

  // Once joined, ask whether anyone already has captions on
  const localSessionId = localParticipant?.sessionId;
  useEffect(() => {
    if (!localSessionId) return;
    call?.sendCustomEvent({ type: 'captions-demand-query' }).catch(() => {});
  }, [call, localSessionId]);

  // Expire requests from people who left or stopped sending heartbeats
  useEffect(() => {
    const timer = setInterval(() => {
      setRemoteCaptionDemand((prev) => {
        const now = Date.now();
        const next = Object.fromEntries(
          Object.entries(prev).filter(([, d]) => now - d.lastSeen < 25_000)
        );
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 5_000);
    return () => clearInterval(timer);
  }, []);

  const captionsOnInMeeting = isCcActive || Object.keys(remoteCaptionDemand).length > 0;

  // Manage our own transcription:
  // - It is armed only while captions are on in the meeting AND our mic is on.
  // - Armed does not mean connected: useTranscription opens a Speechmatics session
  //   only while we are actually talking and releases it after 15s of silence, so
  //   the account's few concurrent real-time sessions rotate between active speakers.
  // - Other participants' captions arrive over Stream custom events regardless.
  // - Transcription reads the call's own mic stream instead of opening a second
  //   capture, which on phones can silence the mic published to the call.
  const micStream = micState.mediaStream;
  const shouldTranscribeSelf = captionsOnInMeeting && !isMicMuted && !!micStream;
  useEffect(() => {
    if (shouldTranscribeSelf) {
      // No-op if a session on this stream is already running (only updates the name)
      startTranscription(displayName, micStream);
    } else {
      stopTranscription();
    }
  }, [shouldTranscribeSelf, micStream, displayName, startTranscription, stopTranscription]);

  // Show reconnection status to user
  useEffect(() => {
    if (transcriptionStatus === 'reconnecting' && shouldTranscribeSelf) {
      toast({ title: 'Captions reconnecting...', description: 'Attempting to restore transcription connection' });
    }
  }, [transcriptionStatus, shouldTranscribeSelf, toast]);

  // Alert on transcription errors
  useEffect(() => {
    if (transcriptionError && captionsOnInMeeting) {
      toast({ title: 'Captions error', description: transcriptionError, variant: 'destructive' });
    }
  }, [transcriptionError, captionsOnInMeeting, toast]);

  const toggleCc = () => {
    setIsCcActive((prev) => !prev);
  };

  // Sync userRoles from call state once available
  useEffect(() => {
    const roles = (call?.state?.custom as any)?.userRoles;
    if (roles && Object.keys(roles).length > 0) {
      setUserRoles(roles);
    }
  }, [call?.state?.custom]);

  const handleAdmitUser = (targetUserId: string) => {
    if (!call) return;
    call.sendCustomEvent({ type: 'admit-user', targetUserId }).catch(console.error);
    setWaitingQueue((prev) => prev.filter((u) => u.userId !== targetUserId));
  };

  const handleDenyUser = (targetUserId: string) => {
    if (!call) return;
    call.sendCustomEvent({ type: 'deny-user', targetUserId }).catch(console.error);
    setWaitingQueue((prev) => prev.filter((u) => u.userId !== targetUserId));
  };

  const handleAdmitAll = () => {
    if (!call) return;
    waitingQueue.forEach((u) => {
      call.sendCustomEvent({ type: 'admit-user', targetUserId: u.userId }).catch(console.error);
    });
    setWaitingQueue([]);
  };

  const playHandRaiseSound = () => {
    try {
      const audio = new Audio('/sounds/Hand-raise.mp3');
      audio.volume = 0.6;
      audio.play().catch(() => {});
    } catch {
      // Audio autoplay policy fallback
    }
  };

  // Sync hand raise changes locally and over Stream custom events
  const toggleHandRaise = async () => {
    const nextState = !isHandRaised;
    setIsHandRaised(nextState);

    const customName = typeof window !== 'undefined' ? localStorage.getItem('streamDisplayName') : null;
    const displayName = localParticipant?.name || customName || user?.fullName || 'Participant';
    const userId = localParticipant?.userId || user?.id || 'local-user';

    if (nextState) {
      playHandRaiseSound();
    }

    setRaisedHandsMap((prev) => {
      const copy = { ...prev };
      if (nextState) {
        copy[userId] = { name: displayName, timestamp: Date.now() };
      } else {
        delete copy[userId];
      }
      return copy;
    });

    if (call) {
      try {
        await call.sendCustomEvent({
          type: 'hand-raise',
          isRaised: nextState,
          userId,
          name: displayName,
        });
      } catch (e) {
        console.error(e);
      }
    }
  };

  // Listen to remote hand raise, mute-all, role updates, and admission request custom events
  useEffect(() => {
    if (!call) return;
    const currentUserId = localParticipant?.userId || user?.id || 'local-user';

    // 1. Initial check of call.state.custom roles
    if ((call.state.custom as any)?.userRoles) {
      setUserRoles((prev) => ({ ...prev, ...(call.state.custom as any).userRoles }));
    }

    // 2. Request current roles from host on mount as fallback
    call.sendCustomEvent({ type: 'request-roles' }).catch(() => {});

    // 3. Listen to persistent metadata updates from Stream server
    const unsubscribeCallUpdated = call.on('call.updated', (event: any) => {
      const serverRoles = (call.state.custom as any)?.userRoles || event?.call?.custom?.userRoles;
      if (serverRoles) {
        setUserRoles((prev) => ({ ...prev, ...serverRoles }));
      }
    });

    const unsubscribeCustom = call.on('custom', (event: any) => {
      if (event?.custom?.type === 'request-admission' && isHost) {
        const { userId, userName, userImage } = event.custom || {};
        const effectiveId = userId || (userName ? `user_${userName}` : '');
        if (effectiveId && effectiveId !== user?.id) {
          setWaitingQueue((prev) => {
            const existingIndex = prev.findIndex(
              (u) => u.userId === effectiveId || (userName && u.userName === userName)
            );
            if (existingIndex !== -1) {
              const updated = [...prev];
              updated[existingIndex] = {
                userId: effectiveId,
                userName: userName || prev[existingIndex].userName || 'Guest',
                userImage: userImage || prev[existingIndex].userImage || '',
              };
              return updated;
            }
            return [
              ...prev,
              { userId: effectiveId, userName: userName || 'Guest', userImage: userImage || '' },
            ];
          });
        }
      } else if (event?.custom?.type === 'set-user-role') {
        const { targetUserId, role, roles } = event.custom || {};
        if (roles) {
          setUserRoles((prev) => ({ ...prev, ...roles }));
        } else if (targetUserId && role) {
          setUserRoles((prev) => ({ ...prev, [targetUserId]: role }));
        }
        if (targetUserId === currentUserId) {
          if (role === 'Spotlight') {
            toast({ 
              title: "🌟 Spotlight Presenter Active", 
              description: "You have been given Spotlight privilege! Your mic is immune to Mute All."
            });
          } else {
            toast({ title: `Your role is now: ${role}` });
          }
        }
      } else if (event?.custom?.type === 'request-roles' && isHost) {
        call.sendCustomEvent({
          type: 'sync-roles',
          roles: userRolesRef.current,
        }).catch(console.error);
      } else if (event?.custom?.type === 'sync-roles') {
        if (event.custom?.roles) {
          setUserRoles((prev) => ({ ...prev, ...event.custom.roles }));
        }
      } else if (event?.custom?.type === 'mute-all-users') {
        const myEffectiveRole = userRolesRef.current[currentUserId] || (isHost ? 'Meeting host' : 'Participant');
        const isImmune = isHost || myEffectiveRole === 'Meeting host' || myEffectiveRole === 'Spotlight';

        if (!isImmune) {
          call.microphone.disable().catch(() => {});
          setIsAllMuted(true);
        }
      } else if (event?.custom?.type === 'unmute-all-users') {
        setIsAllMuted(false);
      } else if (event?.custom?.type === 'hand-raise') {
        const { isRaised, userId, name } = event.custom;
        if (!userId) return;
        const currentLocalId = localParticipant?.userId || user?.id || 'local-user';
        if (isRaised && userId !== currentLocalId) {
          playHandRaiseSound();
        }
        setRaisedHandsMap((prev) => {
          const copy = { ...prev };
          if (isRaised) {
            copy[userId] = { name: name || 'Participant', timestamp: Date.now() };
          } else {
            delete copy[userId];
          }
          return copy;
        });
      } else if (event?.custom?.type === 'captions-demand') {
        const { userId, name, on } = event.custom || {};
        if (!userId || userId === currentUserId) return;
        setRemoteCaptionDemand((prev) => {
          if (!on) {
            if (!prev[userId]) return prev;
            const next = { ...prev };
            delete next[userId];
            return next;
          }
          return { ...prev, [userId]: { name: name || 'Participant', lastSeen: Date.now() } };
        });
      } else if (event?.custom?.type === 'stt-slot-state') {
        const { userId: peerId, state, queuedAt } = event.custom || {};
        if (!peerId || peerId === currentUserId) return;
        const now = Date.now();
        if (state === 'active') {
          sttRemoteActiveRef.current.set(peerId, now);
          sttRemoteQueueRef.current.delete(peerId);
        } else if (state === 'queued') {
          sttRemoteActiveRef.current.delete(peerId);
          const existing = sttRemoteQueueRef.current.get(peerId);
          sttRemoteQueueRef.current.set(peerId, {
            queuedAt: Number(queuedAt) || existing?.queuedAt || now,
            lastSeen: now,
          });
        } else {
          // Peer released its slot or left queue -> wake next queued speaker immediately!
          sttRemoteActiveRef.current.delete(peerId);
          sttRemoteQueueRef.current.delete(peerId);
          notifySttSlotAvailableRef.current();
        }
      } else if (event?.custom?.type === 'captions-demand-query') {
        if (isCcActiveRef.current) {
          sendCaptionDemandRef.current(true);
        }
        // Also share our active/queued slot state with newly joined peers
        if (mySttSlotStateRef.current !== 'idle') {
          call
            .sendCustomEvent({
              type: 'stt-slot-state',
              userId: currentUserId,
              state: mySttSlotStateRef.current,
              queuedAt: mySttQueuedAtRef.current,
            })
            .catch(() => {});
        }
      } else if (event?.custom?.type === 'participant-leaving') {
        const { sessionId, userId: leavingUserId } = event.custom || {};
        if (sessionId) dismissSession(sessionId);
        if (leavingUserId) {
          sttRemoteActiveRef.current.delete(leavingUserId);
          sttRemoteQueueRef.current.delete(leavingUserId);
          notifySttSlotAvailableRef.current();
        }
      } else if (event?.custom?.type === 'prune-ghost') {
        const { sessionId } = event.custom || {};
        if (sessionId) dismissSession(sessionId);
      } else if (event?.custom?.type === 'force-remove') {
        const { targetUserId, targetSessionId } = event.custom || {};
        const currentLocalId = localParticipant?.userId || user?.id;
        if (
          (targetUserId && targetUserId === currentLocalId) ||
          (targetSessionId && targetSessionId === localParticipant?.sessionId)
        ) {
          hasLeftRef.current = true;
          call.leave().catch(() => {});
          toast({ title: 'You were removed from the meeting by the host' });
          router.push('/');
        } else {
          if (targetSessionId) dismissSession(targetSessionId);
          if (targetUserId) {
            sttRemoteActiveRef.current.delete(targetUserId);
            sttRemoteQueueRef.current.delete(targetUserId);
            notifySttSlotAvailableRef.current();
          }
        }
      } else if (event?.custom?.type === 'live-caption') {
        const { userId, speaker, text, timestamp, isPartial } = event.custom || {};
        const currentLocalId = localParticipant?.userId || user?.id || 'local-user';
        
        // Skip processing own broadcasted captions (already processed locally with 0ms latency)
        if (userId === currentLocalId) return;

        if (userId && text && /[a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]/.test(text)) {
          if (isPartial) {
            setRemoteInterimText(text);
            setRemoteInterimSpeaker(speaker || 'Participant');
          } else {
            setRemoteInterimText('');
            setRemoteInterimSpeaker('');
            const remoteP = participantsRef.current.find((p) => p.userId === userId);
            const eventTime = timestamp || Date.now();
            setMeetingTranscripts((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.userId === userId && eventTime - last.timestamp < 8000) {
                if (last.text.trim().toLowerCase().endsWith(text.trim().toLowerCase())) {
                  return prev;
                }
                const next = [...prev];
                next[next.length - 1] = {
                  ...last,
                  text: `${last.text} ${text}`,
                  timestamp: eventTime,
                };
                return next;
              }
              return [
                ...prev,
                {
                  id: `t-${userId}-${eventTime}-${Math.random().toString(36).substring(2, 7)}`,
                  userId,
                  speaker: speaker || remoteP?.name || 'Participant',
                  text,
                  timestamp: eventTime,
                  avatar: remoteP?.image,
                  isLocal: false,
                },
              ];
            });
          }
        }
      }
    });

    return () => {
      unsubscribeCallUpdated();
      unsubscribeCustom();
    };
  }, [call, localParticipant?.userId, user?.id, isHost]);

  // Auto-prune already joined participants or host from waiting queue
  useEffect(() => {
    setWaitingQueue((prev) =>
      prev.filter(
        (u) =>
          u.userId !== user?.id &&
          !participants.some(
            (p) => p.userId === u.userId || (p.name && p.name === u.userName)
          )
      )
    );
  }, [participants, user?.id]);


  const raisedHandList = Object.entries(raisedHandsMap).map(([id, data]) => ({ userId: id, ...data }));
  const raisedHandCount = raisedHandList.length;

  const getParticipantHandName = (p: any) => {
    if (raisedHandsMap[p.userId]?.name) return raisedHandsMap[p.userId].name;
    if (p.isLocalParticipant) {
      const customName = typeof window !== 'undefined' ? localStorage.getItem('streamDisplayName') : null;
      return p.name || customName || user?.fullName || 'Participant';
    }
    return p.name || 'Participant';
  };

  const isHandUpForParticipant = (p: any) => {
    if (raisedHandsMap[p.userId]) return true;
    const localUserId = localParticipant?.userId || user?.id || 'local-user';
    if (p.isLocalParticipant && (raisedHandsMap[localUserId] || isHandRaised)) return true;
    return false;
  };

  useEffect(() => {
    const update = () => {
      const n = new Date();
      let h = n.getHours();
      const m = n.getMinutes().toString().padStart(2, '0');
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      setTimeStr(`${h}:${m} ${ampm}`);
    };
    // Minutes only — tick on minute boundaries, not every second
    update();
    let t: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => {
      update();
      t = setInterval(update, 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => {
      clearTimeout(timeout);
      if (t) clearInterval(t);
    };
  }, []);

  // Reset meeting-scoped CastAI chat threads whenever entering a different call room
  const prevCallIdRef = useRef<string | undefined>(call?.id);
  useEffect(() => {
    if (call?.id && prevCallIdRef.current && prevCallIdRef.current !== call.id) {
      setAiChatThreads([]);
      setActiveAIChatId(null);
    }
    prevCallIdRef.current = call?.id;
  }, [call?.id]);

  // Cancel any pending leaves when this call is actively rendered
  useEffect(() => {
    if (call?.id && pendingLeaves.has(call.id)) {
      clearTimeout(pendingLeaves.get(call.id)!);
      pendingLeaves.delete(call.id);
    }
  }, [call?.id]);

  // Automatically leave the call when the component unmounts (e.g. user navigates away)
  useEffect(() => {
    return () => {
      if (call && !hasLeftRef.current) {
        const timeoutId = setTimeout(() => {
          call.leave().catch(() => {});
          pendingLeaves.delete(call.id);
        }, 1500); // 1.5s buffer to allow StrictMode mount to cancel it
        pendingLeaves.set(call.id, timeoutId);
      }
    };
  }, [call]);

  // Leave immediately when the tab is closed, refreshed or navigated away from.
  // Without this the SFU only notices after its timeout, so everyone else keeps a
  // frozen tile — and a refresh shows the same person twice. call.leave() closes the
  // SFU socket synchronously, so it completes even while the page is unloading.
  // (pagehide, not visibilitychange: switching apps on a phone must not end the call.)
  const meetingStartedAtRef = useRef<string>(new Date().toISOString());
  const meetingTranscriptsRef = useRef<TranscriptItem[]>([]);
  const displayNameRef = useRef<string>(displayName);
  const syncedUtteranceKeysRef = useRef<Set<string>>(new Set());
  const memoryFinalizedRef = useRef(false);
  const memorySyncInFlightRef = useRef(false);

  useEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);

  const getUtteranceSyncKey = useCallback(
    (u: { speaker: string; text: string }) =>
      `${u.speaker.trim().toLowerCase()}|${u.text.trim().toLowerCase().slice(0, 160)}`,
    []
  );

  useEffect(() => {
    meetingTranscriptsRef.current = meetingTranscripts;
  }, [meetingTranscripts]);

  // Instant reconnect / late-join hydration from active Redis live buffer (1 GET, 0 DB calls, no browser cache).
  // Reads ONLY `ct:v1:mm:live:{meetingId}` so old ended sessions never bleed into a fresh meeting.
  useEffect(() => {
    const meetingId = call?.id;
    if (!meetingId) return;

    let cancelled = false;
    syncedUtteranceKeysRef.current = new Set();
    memoryFinalizedRef.current = false;

    const hydrateLiveTranscripts = async () => {
      try {
        const res = await fetch(
          `/api/meeting/memory?meetingId=${encodeURIComponent(meetingId)}&mode=live`,
          { cache: 'no-store' }
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const recoveredRaw: Array<{
          id?: string;
          userId?: string;
          speaker?: string;
          text?: string;
          timestamp?: number;
        }> = Array.isArray(data?.utterances) ? data.utterances : [];
        if (recoveredRaw.length === 0 || cancelled) return;

        const recoveredItems: TranscriptItem[] = [];
        for (let i = 0; i < recoveredRaw.length; i++) {
          const u = recoveredRaw[i];
          const text = typeof u?.text === 'string' ? u.text.trim() : '';
          if (!text) continue;
          const speaker = (typeof u?.speaker === 'string' && u.speaker.trim()) || 'Participant';
          const timestamp = Number(u?.timestamp) || Date.now();
          const key = getUtteranceSyncKey({ speaker, text });
          const isLocal = Boolean(
            (u?.userId && user?.id && u.userId === user.id) ||
              (displayNameRef.current && speaker.toLowerCase() === displayNameRef.current.toLowerCase())
          );
          // Mark recovered lines as already stored in Redis so we never redundantly re-upload them
          syncedUtteranceKeysRef.current.add(key);
          recoveredItems.push({
            id: typeof u?.id === 'string' && u.id.trim() ? u.id : `rec-${timestamp}-${i}`,
            userId:
              typeof u?.userId === 'string' && u.userId.trim()
                ? u.userId
                : isLocal && user?.id
                  ? user.id
                  : `recovered-${speaker.toLowerCase().replace(/\s+/g, '-')}`,
            speaker,
            text,
            timestamp,
            isLocal,
          });
        }

        if (recoveredItems.length === 0 || cancelled) return;

        setMeetingTranscripts((prev) => {
          const seenIds = new Set<string>();
          const seenKeys = new Set<string>();
          const merged: TranscriptItem[] = [];
          for (const item of [...recoveredItems, ...prev]) {
            const k = getUtteranceSyncKey(item);
            if (seenIds.has(item.id) || seenKeys.has(k)) continue;
            seenIds.add(item.id);
            seenKeys.add(k);
            merged.push(item);
          }
          return merged.sort((a, b) => a.timestamp - b.timestamp).slice(-250);
        });
      } catch {
        // Non-fatal: meeting continues normally even if Redis hydration fails
      }
    };

    void hydrateLiveTranscripts();
    return () => {
      cancelled = true;
    };
  }, [call?.id, getUtteranceSyncKey]);

  const buildMemoryPayload = useCallback(
    (action: 'chunk' | 'finalize', callEnded = false) => {
      if (!call?.id) return null;
      const all = meetingTranscriptsRef.current;
      const unsent: Array<{ id: string; userId: string; speaker: string; text: string; timestamp: number }> = [];
      const unsentKeys: string[] = [];

      for (const t of all) {
        const key = getUtteranceSyncKey(t);
        if (syncedUtteranceKeysRef.current.has(key)) continue;
        unsentKeys.push(key);
        unsent.push({
          id: t.id,
          userId: t.userId,
          speaker: t.speaker,
          text: t.text,
          timestamp: t.timestamp,
        });
      }

      const customMeta = (call.state?.custom || {}) as Record<string, any>;
      const title =
        (typeof customMeta.title === 'string' && customMeta.title.trim()) ||
        (typeof customMeta.description === 'string' && customMeta.description.trim()) ||
        call.id;
      const participantNames = Array.from(
        new Set([
          displayName,
          ...participantsRef.current.map((p) => p.name || '').filter(Boolean),
          ...all.map((t) => t.speaker).filter(Boolean),
        ])
      ).slice(0, 50);
      const participantIds = Array.from(
        new Set([
          user?.id || '',
          ...participantsRef.current.map((p) => p.userId || '').filter(Boolean),
        ])
      ).filter((id) => Boolean(id) && !id.startsWith('guest_'));

      return {
        payload: {
          action,
          callEnded,
          meetingId: call.id,
          title,
          startedAt: meetingStartedAtRef.current,
          participants: participantNames,
          participantIds,
          utterances: unsent,
        },
        unsentKeys,
        hasTranscripts: all.length > 0,
      };
    },
    [call, displayName, getUtteranceSyncKey, user?.id]
  );

  // Periodic live chunk sync strictly to Upstash Redis (ZERO Appwrite DB writes while live):
  // Fires when >= 10 new final utterances accumulate or every 30s if unsent utterances exist (0 calls when silent).
  const syncLiveChunkToRedis = useCallback(async () => {
    if (memorySyncInFlightRef.current || memoryFinalizedRef.current) return;
    const built = buildMemoryPayload('chunk');
    if (!built || built.payload.utterances.length === 0) return;

    memorySyncInFlightRef.current = true;
    try {
      const res = await fetch('/api/meeting/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
      });
      if (res.ok) {
        for (const k of built.unsentKeys) {
          syncedUtteranceKeysRef.current.add(k);
        }
      }
    } catch {
      // Non-fatal: unsent utterances stay buffered for the next chunk or finalize
    } finally {
      memorySyncInFlightRef.current = false;
    }
  }, [buildMemoryPayload]);

  // Trigger chunk flush when 10+ new final utterances have accumulated
  useEffect(() => {
    let unsentCount = 0;
    for (const t of meetingTranscripts) {
      if (!syncedUtteranceKeysRef.current.has(getUtteranceSyncKey(t))) {
        unsentCount++;
      }
    }
    if (unsentCount >= 10) {
      void syncLiveChunkToRedis();
    }
  }, [meetingTranscripts, getUtteranceSyncKey, syncLiveChunkToRedis]);

  // Steady 30s heartbeat flush for active discussions (strictly 0 Redis calls when silent)
  // Minimizes loss window on sudden network drops while conserving Upstash Free Tier quota.
  useEffect(() => {
    if (!call?.id) return;
    const timer = window.setInterval(() => {
      void syncLiveChunkToRedis();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [call?.id, syncLiveChunkToRedis]);

  const flushFinalizeMemory = useCallback(
    (useBeacon = false, callEnded = false) => {
      if (memoryFinalizedRef.current) return;
      const built = buildMemoryPayload('finalize', callEnded);
      if (!built || !built.hasTranscripts) return;
      memoryFinalizedRef.current = true;
      for (const k of built.unsentKeys) {
        syncedUtteranceKeysRef.current.add(k);
      }

      const body = JSON.stringify(built.payload);
      if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          navigator.sendBeacon('/api/meeting/memory', blob);
          return;
        } catch {
          // Fall through to keepalive fetch
        }
      }
      void fetch('/api/meeting/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    },
    [buildMemoryPayload]
  );

  useEffect(() => {
    if (!call) return;
    const handlePageHide = () => {
      flushFinalizeMemory(true);
      if (hasLeftRef.current) return;
      const state = call.state.callingState;
      if (state === CallingState.LEFT || state === CallingState.IDLE) return;
      hasLeftRef.current = true;
      // Notify peers immediately so our tile disappears without waiting for SFU timeout
      call
        .sendCustomEvent({
          type: 'participant-leaving',
          userId: localParticipant?.userId || user?.id,
          sessionId: localParticipant?.sessionId,
        })
        .catch(() => {});
      call.leave().catch(() => {});
    };
    // If the browser restores this page from its back/forward cache, the call was
    // already left above — reload to go through the lobby and join fresh.
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && hasLeftRef.current) window.location.reload();
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [call, flushFinalizeMemory, localParticipant?.sessionId, localParticipant?.userId, user?.id]);

  // for more detail about types of CallingState see: https://getstream.io/video/docs/react/ui-cookbook/ringing-call/#incoming-call-panel
  const callingState = useCallCallingState();
  const hasJoinedOnceRef = useRef(false);
  const [isRejoining, setIsRejoining] = useState(false);
  // Session IDs currently shown with live video (kept sticky to avoid flapping)
  const videoSessionsRef = useRef<Set<string>>(new Set());

  // Safety net for the lobby choice: a slow enable() that was still in flight from the
  // lobby can finish after join and switch a device back on. Once joined, wait for any
  // pending device operation and switch off whatever the user turned off in the lobby.
  const hasEnforcedLobbyRef = useRef(false);
  useEffect(() => {
    if (callingState !== CallingState.JOINED || hasEnforcedLobbyRef.current || !call) return;
    hasEnforcedLobbyRef.current = true;
    if (lobbyMicOn && lobbyCameraOn) return;

    const timer = setTimeout(async () => {
      try {
        if (!lobbyMicOn && call.microphone.state.status !== 'disabled') {
          await call.microphone.disable();
        }
        if (!lobbyCameraOn && call.camera.state.status !== 'disabled') {
          await call.camera.disable();
        }
      } catch (e) {
        console.warn('[MeetingRoom] Failed to enforce lobby device state:', e);
      }
    }, 1000);

    return () => clearTimeout(timer);
  }, [callingState, call, lobbyMicOn, lobbyCameraOn]);

  // Hybrid WS + REST Polling Sync:
  // Stream delivers real-time participant updates over WebSocket, but if a mobile guest
  // drops off without closing cleanly or a WS event is missed, their tile can linger
  // as a ghost. Polling call.get() over HTTP REST (every 15s normally, every 5s when
  // WS is reconnecting/offline) keeps the participant list & call state authoritative.
  useEffect(() => {
    if (!call || callingState === CallingState.LEFT || callingState === CallingState.IDLE) return;
    const wsDegraded =
      callingState === CallingState.RECONNECTING ||
      callingState === CallingState.MIGRATING ||
      callingState === CallingState.OFFLINE;
    setIsPollingSync(wsDegraded);
    const intervalMs = wsDegraded ? 5000 : 15000;

    let cancelled = false;
    const pollCallState = async () => {
      if (cancelled || document.hidden) return;
      try {
        const res: any = await call.get();
        if (cancelled) return;
        const serverParticipants: any[] = res?.call?.session?.participants || [];
        if (serverParticipants.length > 0) {
          const activeServerUserIds = new Set(
            serverParticipants.map((sp: any) => sp?.user?.id || sp?.user_id).filter(Boolean)
          );
          const localList = participantsRef.current;
          for (const p of localList) {
            if (p.isLocalParticipant) continue;
            const key = p.sessionId;
            if (!key) continue;
            // If server says this user is no longer in the live session, count misses
            if (p.userId && !activeServerUserIds.has(p.userId)) {
              const misses = (missingPollsRef.current.get(key) || 0) + 1;
              missingPollsRef.current.set(key, misses);
              if (misses >= 2) {
                dismissSession(key);
              }
            } else {
              missingPollsRef.current.delete(key);
            }
          }
        }
      } catch {
        // Network unreachable during poll — will retry on next tick
      }
    };

    const id = window.setInterval(pollCallState, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [call, callingState, dismissSession]);

  // Once joined, a network blip puts the call into reconnecting/migrating/offline while
  // Stream recovers on its own. Keep the call on screen with a banner instead of
  // replacing it with a spinner. Stream gives up after 10 attempts
  // (reconnecting-failed); then offer a manual rejoin instead of an endless spinner.
  const hasJoinedOnce = hasJoinedOnceRef.current || callingState === CallingState.JOINED;
  if (callingState === CallingState.JOINED) hasJoinedOnceRef.current = true;
  const isReconnecting =
    callingState === CallingState.RECONNECTING ||
    callingState === CallingState.MIGRATING ||
    callingState === CallingState.OFFLINE;
  const reconnectFailed = callingState === CallingState.RECONNECTING_FAILED;

  if (!hasJoinedOnce || !(callingState === CallingState.JOINED || isReconnecting || reconnectFailed)) {
    return <Loader />;
  }

  const rejoin = async () => {
    if (!call || isRejoining) return;
    setIsRejoining(true);
    try {
      await call.join();
    } catch (e) {
      console.error('[MeetingRoom] Rejoin failed:', e);
      toast({ title: 'Could not rejoin', description: 'Check your connection and try again.', variant: 'destructive' });
    } finally {
      setIsRejoining(false);
    }
  };

  const toggleMic = async () => {
    if (!call) return;
    try {
      if (isMicMuted) {
        await call.microphone.enable();
      } else {
        await call.microphone.disable();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const toggleCamera = async () => {
    if (!call) return;
    try {
      // Camera and microphone are independent; never touch the mic here.
      if (isCameraMuted) {
        await call.camera.enable();
      } else {
        await call.camera.disable();
      }
    } catch (e: any) {
      if (e?.name === 'NotReadableError') return;
      console.error(e);
    }
  };

  const toggleScreenShare = async () => {
    if (!call) return;
    try {
      await call.screenShare.toggle();
    } catch (e) {
      console.error(e);
    }
  };

  const hangup = async () => {
    if (!call) return;
    hasLeftRef.current = true;
    // Flush final consolidated meeting memory from Redis -> Appwrite DB once on call exit
    flushFinalizeMemory(false);
    try {
      // Broadcast immediate departure so guests/members vanish cleanly on peers' screens
      await call
        .sendCustomEvent({
          type: 'participant-leaving',
          userId: localParticipant?.userId || user?.id,
          sessionId: localParticipant?.sessionId,
        })
        .catch(() => {});
      await call.leave();
      router.push('/');
      toast({ title: 'Left meeting room' });
    } catch (e) {
      console.error(e);
      router.push('/');
    }
  };

  const smoothTransition = {
    duration: 0.32,
    ease: [0.16, 1, 0.3, 1] as const,
  };

  // One tile per person, filtering out departed/pruned ghost sessions.
  const joinedAtMs = (p: (typeof participants)[number]) => {
    const t: any = p.joinedAt;
    return t ? Number(t.seconds ?? 0) * 1000 + Math.floor(Number(t.nanos ?? 0) / 1e6) : 0;
  };
  const tileParticipants = (() => {
    const newestByUser = new Map<string, (typeof participants)[number]>();
    for (const p of participants) {
      if (!p.isLocalParticipant && dismissedSessions.has(p.sessionId)) continue;
      const key = p.userId || p.sessionId;
      const existing = newestByUser.get(key);
      if (
        !existing ||
        (!existing.isLocalParticipant && (p.isLocalParticipant || joinedAtMs(p) >= joinedAtMs(existing)))
      ) {
        newestByUser.set(key, p);
      }
    }
    return participants.filter(
      (p) =>
        (p.isLocalParticipant || !dismissedSessions.has(p.sessionId)) &&
        newestByUser.get(p.userId || p.sessionId) === p
    );
  })();

  // Cap how many tiles play live video. Every rendered video is a separate stream
  // the device downloads and decodes; at 10 people that overheats phones and starts
  // to choke audio. Stream only subscribes to a video while a ParticipantView shows
  // it, so the rest (avatar tiles) cost nothing. Priority: pinned, dominant speaker,
  // speaking, us; already-shown tiles get a small bonus so tiles don't flap.
  const isPublishingVideo = (p: (typeof participants)[number]) =>
    p.publishedTracks.includes(2) || p.publishedTracks.includes('VIDEO' as any);
  const maxVideoTiles = isMobile ? 4 : 9;
  const videoAllowed = (() => {
    const previous = videoSessionsRef.current;
    const ranked = tileParticipants
      .filter(isPublishingVideo)
      .map((p, index) => ({
        p,
        index,
        score:
          (p.sessionId === pinnedSessionId ? 8 : 0) +
          (p.isDominantSpeaker ? 4 : 0) +
          (p.isSpeaking ? 2 : 0) +
          (p.isLocalParticipant ? 1 : 0) +
          (previous.has(p.sessionId) ? 0.5 : 0),
      }))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    const allowed = new Set(ranked.slice(0, maxVideoTiles).map(({ p }) => p.sessionId));
    videoSessionsRef.current = allowed;
    return allowed;
  })();
  const showsVideo = (p: (typeof participants)[number]) => isPublishingVideo(p) && videoAllowed.has(p.sessionId);

  const CallLayout = () => {
    const screenShareParticipant = participants.find(
      (p) => p.screenShareStream || (p as any).isScreenSharing || p.publishedTracks?.includes(3) || p.publishedTracks?.includes('SCREEN_SHARE' as any)
    ) || (isScreenSharing ? localParticipant : undefined);

    const pinnedParticipant = participants.find((p) => p.sessionId === pinnedSessionId);
    const activeMainParticipant = screenShareParticipant || pinnedParticipant;
    const isPinView = !!pinnedParticipant && !screenShareParticipant;

    if ((hasOngoingScreenShare || isScreenSharing || pinnedParticipant) && activeMainParticipant) {
      const presenterName = getParticipantHandName(activeMainParticipant);
      const others = tileParticipants.filter(
        (p) => p.sessionId !== activeMainParticipant.sessionId && p.userId !== activeMainParticipant.userId
      );

      return (
        <div className="relative z-10 flex h-full w-full min-h-0 flex-col lg:flex-row items-stretch gap-2.5 sm:gap-3 bg-transparent">
          {/* Main widescreen presentation / pinned stage */}
          <motion.div
            layout="position"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={smoothTransition}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.08] bg-[#161618]"
          >
            <ParticipantView
              participant={activeMainParticipant}
              trackType={screenShareParticipant ? 'screenShareTrack' : 'videoTrack'}
              VideoPlaceholder={CustomVideoFallback as any}
              ParticipantViewUI={null}
              muteAudio
              className="h-full w-full str-video__video-fit-contain"
            />

            {/* Presenting / Pinned Badge */}
            <motion.div
              initial={{ y: 12, opacity: 0, scale: 0.94 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              transition={smoothTransition}
              className="absolute bottom-3 left-3 z-30 flex items-center gap-2 rounded-full border border-white/10 bg-[#161618]/90 px-3 py-1.5 text-xs font-medium text-white shadow-xl backdrop-blur-md select-none"
            >
              <div className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#f97316]/20 text-[#fdba74]">
                {screenShareParticipant ? (
                  <Monitor size={13} weight="bold" />
                ) : (
                  <PushPin size={13} weight="bold" />
                )}
              </div>
              <span className="text-xs tracking-tight text-white/95">
                {screenShareParticipant ? `${presenterName} is presenting` : `${presenterName} is pinned`}
              </span>
            </motion.div>
          </motion.div>

          {/* Participant filmstrip: horizontal row on mobile/tablet, vertical column on desktop */}
          {others.length > 0 && (
            <div className="no-scrollbar flex shrink-0 flex-row lg:flex-col gap-2 overflow-x-auto lg:overflow-x-hidden lg:overflow-y-auto h-[108px] sm:h-[124px] lg:h-full lg:w-[220px] xl:w-[248px]">
              <AnimatePresence mode="popLayout">
                {others.map((p) => (
                  <CallTile
                    key={p.sessionId}
                    participant={p}
                    showVideo={showsVideo(p)}
                    isSpotlight={userRoles[p.userId] === 'Spotlight'}
                    isHandUp={isHandUpForParticipant(p)}
                    name={getParticipantHandName(p)}
                    className="relative h-full lg:h-auto lg:w-full aspect-video shrink-0 overflow-hidden rounded-xl border border-white/[0.08] bg-[#1a1a1d] shadow-lg"
                    compact
                  />
                ))}
              </AnimatePresence>
            </div>
          )}
        </div>
      );
    }

    // 1:1 Google Meet viewport-fitted responsive grid — zero scrolling on phones & desktops.
    const count = tileParticipants.length;
    const sidebarOpenDesktop = Boolean(activeSidebar) && !isMobile;

    const gridLayoutClass = (() => {
      if (count <= 1) return 'grid-cols-1 grid-rows-1 max-w-[1040px]';
      if (count === 2) {
        return sidebarOpenDesktop
          ? 'grid-cols-1 grid-rows-2 xl:grid-cols-2 xl:grid-rows-1'
          : 'grid-cols-1 grid-rows-2 md:grid-cols-2 md:grid-rows-1';
      }
      if (count === 3) {
        // Mobile: 2x2 with 3rd tile spanning bottom row — all 3 visible with zero scroll!
        return sidebarOpenDesktop
          ? 'grid-cols-2 grid-rows-2'
          : 'grid-cols-2 grid-rows-2 md:grid-cols-3 md:grid-rows-1';
      }
      if (count === 4) return 'grid-cols-2 grid-rows-2';
      if (count <= 6) {
        return sidebarOpenDesktop
          ? 'grid-cols-2 grid-rows-3'
          : 'grid-cols-2 grid-rows-3 md:grid-cols-3 md:grid-rows-2';
      }
      return 'grid-cols-2 sm:grid-cols-3 auto-rows-fr';
    })();

    const tileStyle =
      'relative overflow-hidden rounded-2xl border border-white/[0.07] bg-[#1a1a1d] shadow-[0_12px_36px_-18px_rgba(0,0,0,0.8)] transition-[border-color,box-shadow] duration-300';

    // Single participant: keep a balanced centered frame instead of stretching
    // across the full vertical height of a phone screen.
    if (count <= 1) {
      const solo = tileParticipants[0];
      return (
        <div className="relative z-10 flex h-full w-full min-h-0 items-center justify-center bg-transparent">
          {solo && (
            <CallTile
              key={solo.sessionId}
              participant={solo}
              showVideo={showsVideo(solo)}
              isSpotlight={userRoles[solo.userId] === 'Spotlight'}
              isHandUp={isHandUpForParticipant(solo)}
              name={getParticipantHandName(solo)}
              className={cn(
                tileStyle,
                'w-full max-w-[1000px] aspect-[4/3] sm:aspect-video max-h-full'
              )}
            />
          )}
        </div>
      );
    }

    return (
      <div className="relative z-10 flex h-full w-full min-h-0 items-center justify-center bg-transparent">
        <div className={cn('grid h-full w-full min-h-0 gap-2 sm:gap-3 mx-auto', gridLayoutClass)}>
          <AnimatePresence mode="popLayout">
            {tileParticipants.map((p, index) => {
              // When 3 people are in a 2x2 grid (mobile or sidebar-open desktop),
              // center the 3rd tile across the bottom row just like Google Meet mobile.
              const spanBottomForThree =
                count === 3 && index === 2
                  ? sidebarOpenDesktop
                    ? 'col-span-2'
                    : 'col-span-2 md:col-span-1'
                  : '';

              return (
                <CallTile
                  key={p.sessionId}
                  participant={p}
                  showVideo={showsVideo(p)}
                  isSpotlight={userRoles[p.userId] === 'Spotlight'}
                  isHandUp={isHandUpForParticipant(p)}
                  name={getParticipantHandName(p)}
                  className={cn(tileStyle, 'h-full w-full min-h-0', spanBottomForThree)}
                  compact={count >= 5}
                />
              );
            })}
          </AnimatePresence>
        </div>
      </div>
    );
  };

  return (
    <section className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#121212] text-white flex flex-col font-geist select-none touch-none">
      {/* Remote audio for EVERY participant, independent of their video tile.
          ParticipantView only plays audio for tiles it renders, and camera-off
          participants are drawn with CustomVideoFallback instead — so anyone with
          their camera off used to be silent to everyone else even with the mic on.
          All tiles pass muteAudio so nobody is played twice (e.g. pinned + side tile). */}
      <ParticipantsAudio participants={participants} />

      {/* Connection banner: the call stays on screen while Stream reconnects */}
      {(isReconnecting || reconnectFailed) && (
        <div
          role="status"
          className="absolute left-1/2 top-3 z-[90] flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-3 rounded-full border border-white/10 bg-[#202124]/95 px-4 py-2 text-xs font-medium text-white shadow-xl backdrop-blur-md sm:top-6"
        >
          {reconnectFailed ? (
            <>
              <span className="size-2 shrink-0 rounded-full bg-[#ea4335]" />
              <span>Connection lost</span>
              <button
                onClick={rejoin}
                disabled={isRejoining}
                className="rounded-full bg-[#fdba74] px-3 py-1 font-semibold text-[#202124] transition-colors hover:bg-[#fed7aa] disabled:opacity-60"
              >
                {isRejoining ? 'Rejoining…' : 'Rejoin'}
              </button>
            </>
          ) : (
            <>
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-[#f97316]" />
              <span>
                {callingState === CallingState.OFFLINE
                  ? "You're offline — waiting for network…"
                  : isPollingSync
                    ? 'Reconnecting · Syncing call via polling…'
                    : 'Reconnecting…'}
              </span>
            </>
          )}
        </div>
      )}
      <style>{`
        /* Stream grid overrides to match Google Meet Dark Theme */
        .str-video__paginated-grid-layout {
          background-color: transparent !important;
          padding: 8px 16px !important;
          gap: 16px !important;
        }
        /* Hide floating details and menu buttons on screen share presentation track */
        .str-video__video-fit-contain .str-video__participant-details,
        .str-video__video-fit-contain .str-video__participant-menu-button,
        .str-video__video-fit-contain [class*="participant-details"],
        .str-video__video-fit-contain [class*="menu-button"] {
          display: none !important;
        }
        .str-video__speaker-layout {
          background-color: transparent !important;
        }
        .str-video__video-fit-contain {
          background-color: transparent !important;
          width: 100% !important;
          height: 100% !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
        }
        .str-video__video-fit-contain video {
          object-fit: contain !important;
          max-width: 100% !important;
          max-height: 100% !important;
          width: auto !important;
          height: auto !important;
          background-color: transparent !important;
          border-radius: 16px !important;
          box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4) !important;
          border: 1px solid rgba(255, 255, 255, 0.08) !important;
        }
        .str-video__participant-view {
          border-radius: 16px !important;
          overflow: hidden !important;
          background-color: transparent !important;
          border: none !important;
        }
        .str-video__participant-view > div {
          border-radius: 16px !important;
          overflow: hidden !important;
          border: 1px solid rgba(255, 255, 255, 0.04) !important;
          box-shadow: 0 4px 24px rgba(0,0,0,0.15) !important;
        }
        /* Specific rules for single user layout to widen it without breaking multi-user grid */
        .str-video__paginated-grid-layout--one .str-video__participant-view {
          max-width: 1140px !important;
          max-height: calc(100vh - 200px) !important;
          width: 95% !important;
          height: 80% !important;
          margin: auto !important;
        }
        .str-video__paginated-grid-layout__group {
          background-color: transparent !important;
          border: none !important;
        }
        .str-video__paginated-grid-layout--one {
          overflow: visible !important;
        }
        .str-video__speaker-layout .str-video__participant-view:not(.str-video__speaker-layout__participants-bar *) {
          max-width: 880px !important;
          max-height: calc(100vh - 200px) !important;
          width: 85% !important;
          height: 80% !important;
          margin: auto !important;
        }
        .str-video__participant-details,
        [class*="participant-details"],
        .str-video__participant-view__menu-button,
        .str-video__participant-menu-button,
        [class*="menu-button"] {
          display: none !important;
          opacity: 0 !important;
          visibility: hidden !important;
        }
        .str-video__participant-details__connection-status,
        .str-video__connection-quality-indicator,
        .str-video__participant-audio-state,
        .str-video__participant-video-state,
        .str-video__participant-view__menu-button,
        .str-video__participant-menu-button,
        .str-video__participant-details__mic-status,
        .str-video__participant-details__camera-status,
        .str-video__participant-details__connection-status-indicator,
        .str-video__connection-indicator,
        [class*="mic-status"],
        [class*="camera-status"],
        [class*="audio-state"],
        [class*="video-state"],
        [class*="connection-quality"],
        [class*="connection-status"],
        [class*="connection-indicator"],
        [class*="menu-button"],
        [class*="participant-details__mic"],
        [class*="participant-details__menu"],
        [class*="participant-details__pin"] {
          display: none !important;
        }
        
        /* Aggressively hide any menu toggle buttons or dropdowns */
        .str-video__participant-view *[aria-haspopup="menu"],
        .str-video__participant-view button[title="More options"],
        .str-video__menu-toggle-button,
        .str-video__participant-context-menu {
          display: none !important;
          opacity: 0 !important;
          visibility: hidden !important;
          pointer-events: none !important;
        }
        /* Sidebar styling */
        .str-video__participant-list-container {
          background-color: #202124 !important;
          border-color: #3c4043 !important;
          color: #ffffff !important;
        }
        .str-video__participant-list {
          background-color: #202124 !important;
          color: #ffffff !important;
        }
        .str-video__participant-list__title,
        .str-video__participant-list__close-button {
          color: #ffffff !important;
        }
        .str-video__participant-list__participant {
          border-bottom-color: #3c4043 !important;
          color: #ffffff !important;
        }
      `}</style>


      {/* 1. Dedicated Top Header Bar — never overlaps video tiles or sidebars */}
      <header className="relative z-20 flex h-14 shrink-0 items-center justify-between px-3 sm:px-5 select-none">
        {/* Top Left: Clean minimal header — meeting code on mobile, wordmark + clock + code on desktop */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <span className="hidden sm:inline font-pixel text-[16px] leading-none pt-[2px] tracking-[-0.01em] text-white select-none">
            CastTalk
          </span>
          <span className="hidden sm:inline-block h-3.5 w-px bg-white/15" />
          <span className="hidden sm:inline font-mono text-xs text-white/65">{timeStr}</span>
          <button
            type="button"
            onClick={async () => {
              const url = typeof window !== 'undefined' ? `${window.location.origin}/meeting/${call?.id}` : '';
              await navigator.clipboard.writeText(url);
              toast({ title: 'Joining info copied!' });
            }}
            className="flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-white/[0.04] px-2.5 py-1 font-mono text-xs text-white/80 transition-colors hover:border-[#f97316]/35 hover:bg-white/[0.08] hover:text-white cursor-pointer"
            title="Copy meeting link"
          >
            <span className="max-w-[130px] sm:max-w-none truncate lowercase">{call?.id}</span>
            <Copy size={13} className="shrink-0 text-white/50" />
          </button>
        </div>

        {/* Top Right: Admission queue + CastAI quick toggle */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          {/* Admission Queue — single inline dark-ember pill, or compact popover queue when 2+ waiting */}
          {(() => {
            if (!isHost) return null;
            const pendingWaiting = waitingQueue
              .filter((u) => u.userId !== user?.id)
              .filter(
                (u) => !tileParticipants.some((p) => p.userId === u.userId || (p.name && p.name === u.userName))
              )
              .filter(
                (u, index, self) =>
                  self.findIndex(
                    (item) => item.userId === u.userId || (item.userName && item.userName === u.userName)
                  ) === index
              );

            if (pendingWaiting.length === 0) return null;

            return (
              <AnimatePresence mode="wait">
                {pendingWaiting.length === 1 ? (
                  (() => {
                    const waitingUser = pendingWaiting[0];
                    return (
                      <motion.div
                        key={waitingUser.userId || waitingUser.userName}
                        initial={{ scale: 0.94, opacity: 0, y: -4 }}
                        animate={{ scale: 1, opacity: 1, y: 0 }}
                        exit={{ scale: 0.94, opacity: 0, y: -4 }}
                        transition={smoothTransition}
                        className="flex h-9 shrink-0 items-center gap-2 rounded-xl border border-white/[0.08] bg-[#1c1b1e]/95 pl-2 pr-1.5 text-white shadow-[0_12px_32px_-12px_rgba(0,0,0,0.85)] backdrop-blur-md select-none"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="relative shrink-0">
                            {waitingUser.userImage ? (
                              <img
                                src={waitingUser.userImage}
                                alt={waitingUser.userName}
                                className="size-6 rounded-[7px] object-cover ring-1 ring-white/10"
                              />
                            ) : (
                              <div className="flex size-6 items-center justify-center rounded-[7px] border border-[#f97316]/30 bg-[#f97316]/12 font-pixel text-[11px] leading-none text-[#fdba74]">
                                {waitingUser.userName[0]?.toUpperCase() || 'U'}
                              </div>
                            )}
                            <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-[#f97316] ring-2 ring-[#1c1b1e]" />
                          </div>
                          <div className="flex max-w-[84px] sm:max-w-[132px] flex-col leading-tight">
                            <span className="truncate text-[12px] font-medium text-white/95">
                              {waitingUser.userName}
                            </span>
                            <span className="hidden sm:block truncate font-mono text-[9.5px] text-white/45">
                              wants to join
                            </span>
                          </div>
                        </div>

                        <span className="h-4 w-px shrink-0 bg-white/[0.08]" />

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDenyUser(waitingUser.userId)}
                            title="Deny entry"
                            className="flex h-[26px] items-center justify-center gap-1 rounded-[7px] px-1.5 sm:px-2 font-mono text-[11px] text-white/55 transition-colors hover:bg-white/[0.07] hover:text-red-300 cursor-pointer"
                          >
                            <X size={12} className="sm:hidden" />
                            <span className="hidden sm:inline">Deny</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAdmitUser(waitingUser.userId)}
                            title={`Admit ${waitingUser.userName}`}
                            className="flex h-[26px] items-center justify-center gap-1 rounded-[7px] border border-[#f97316]/45 bg-[#f97316]/15 px-2 sm:px-2.5 font-pixel text-[11px] leading-none text-[#fdba74] transition-all hover:border-[#f97316]/75 hover:bg-[#f97316]/25 hover:text-white active:scale-[0.97] cursor-pointer"
                          >
                            <Check size={12} />
                            <span className="pt-[1px]">Admit</span>
                          </button>
                        </div>
                      </motion.div>
                    );
                  })()
                ) : (
                  <motion.div
                    key="waiting-queue-multi"
                    initial={{ scale: 0.94, opacity: 0, y: -4 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.94, opacity: 0, y: -4 }}
                    transition={smoothTransition}
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-[#f97316]/30 bg-[#1c1b1e]/95 pl-2.5 pr-1.5 text-white shadow-[0_12px_32px_-12px_rgba(0,0,0,0.85)] backdrop-blur-md select-none"
                  >
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="flex h-7 items-center gap-2 rounded-[7px] pr-1 text-left transition-colors hover:text-white cursor-pointer"
                          title="Review waiting room requests"
                        >
                          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-[#f97316] shadow-[0_0_8px_rgba(249,115,22,0.9)]" />
                          <span className="font-pixel text-[12px] leading-none pt-[1px] text-white/95">
                            {pendingWaiting.length} waiting
                          </span>
                          <CaretDown size={12} className="text-white/50" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        sideOffset={8}
                        className="z-50 w-[300px] sm:w-[324px] rounded-2xl border border-white/[0.08] bg-[#161618]/98 p-2 text-white shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)] backdrop-blur-xl"
                      >
                        <div className="flex items-center justify-between border-b border-white/[0.07] px-2.5 pb-2 pt-1">
                          <div className="flex items-center gap-2">
                            <span className="size-1.5 rounded-full bg-[#f97316] shadow-[0_0_8px_rgba(249,115,22,0.85)]" />
                            <span className="font-pixel text-[13px] text-white">Waiting Room</span>
                            <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-white/60">
                              {pendingWaiting.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={handleAdmitAll}
                            className="flex h-6 items-center gap-1 rounded-[7px] border border-[#f97316]/40 bg-[#f97316]/15 px-2 font-pixel text-[10px] leading-none text-[#fdba74] transition-all hover:border-[#f97316]/75 hover:bg-[#f97316]/25 hover:text-white cursor-pointer"
                          >
                            <Check size={11} />
                            <span className="pt-[1px]">Admit all</span>
                          </button>
                        </div>

                        <div className="mt-1.5 flex max-h-[240px] flex-col gap-1 overflow-y-auto pr-0.5">
                          {pendingWaiting.map((waitingUser) => (
                            <div
                              key={waitingUser.userId || waitingUser.userName}
                              className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 transition-colors hover:bg-white/[0.04]"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                {waitingUser.userImage ? (
                                  <img
                                    src={waitingUser.userImage}
                                    alt={waitingUser.userName}
                                    className="size-7 shrink-0 rounded-[7px] object-cover ring-1 ring-white/10"
                                  />
                                ) : (
                                  <div className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-[#f97316]/30 bg-[#f97316]/12 font-pixel text-[11px] leading-none text-[#fdba74]">
                                    {waitingUser.userName[0]?.toUpperCase() || 'U'}
                                  </div>
                                )}
                                <div className="flex min-w-0 flex-col leading-tight">
                                  <span className="truncate text-[12px] font-medium text-white/95">
                                    {waitingUser.userName}
                                  </span>
                                  <span className="font-mono text-[10px] text-white/40">wants to join</span>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDenyUser(waitingUser.userId)}
                                  title={`Deny ${waitingUser.userName}`}
                                  className="flex size-7 items-center justify-center rounded-[7px] text-white/50 transition-colors hover:bg-white/[0.07] hover:text-red-300 cursor-pointer"
                                >
                                  <X size={13} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleAdmitUser(waitingUser.userId)}
                                  title={`Admit ${waitingUser.userName}`}
                                  className="flex h-7 items-center gap-1 rounded-[7px] border border-[#f97316]/45 bg-[#f97316]/15 px-2.5 font-pixel text-[11px] leading-none text-[#fdba74] transition-all hover:border-[#f97316]/75 hover:bg-[#f97316]/25 hover:text-white cursor-pointer"
                                >
                                  <Check size={12} />
                                  <span className="pt-[1px]">Admit</span>
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>

                    <span className="hidden sm:inline-block h-4 w-px shrink-0 bg-white/[0.08]" />

                    <button
                      type="button"
                      onClick={handleAdmitAll}
                      title="Admit all waiting participants"
                      className="hidden sm:flex h-[26px] items-center justify-center gap-1 rounded-[7px] border border-[#f97316]/45 bg-[#f97316]/15 px-2.5 font-pixel text-[11px] leading-none text-[#fdba74] transition-all hover:border-[#f97316]/75 hover:bg-[#f97316]/25 hover:text-white active:scale-[0.97] cursor-pointer"
                    >
                      <Check size={12} />
                      <span className="pt-[1px]">Admit all</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            );
          })()}

          {/* CastAI Quick Toggle */}
          <button
            onClick={() => setActiveSidebar((prev) => (prev === 'ai' ? null : 'ai'))}
            className={cn(
              'flex h-9 items-center gap-1.5 rounded-xl border px-3 transition-all duration-200 cursor-pointer',
              isCastAIOpen
                ? 'border-[#f97316]/50 bg-[#f97316]/20 text-[#fdba74]'
                : 'border-white/[0.08] bg-[#1c1b1e] text-white/85 hover:border-[#f97316]/35 hover:bg-[#242327] hover:text-white'
            )}
            title={isCastAIOpen ? 'Close CastAI' : 'Open CastAI'}
          >
            <CastAIMascot mood={isCastAIOpen ? 'easy' : 'idle'} size={18} animate={isCastAIOpen} />
            <span className="hidden sm:inline font-pixel text-[12px] leading-none pt-[1px]">CastAI</span>
          </button>
        </div>
      </header>

      {/* 2. Dedicated Main Stage + Non-Overlapping Side Panel Row */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-row gap-3 overflow-hidden px-3 sm:px-5 pb-1">
        {/* Main Call Video Stage — smoothly resizes beside the side panel */}
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col transition-all duration-300 ease-out">
          <div className="min-h-0 flex-1">{CallLayout()}</div>
        </div>

        {/* Dedicated Desktop Side Panel — sits beside the call, never overlapping it */}
        <AnimatePresence initial={false}>
          {!isMobile && activeSidebar === 'transcripts' && (
            <motion.aside
              key="sidebar-transcripts"
              initial={{ width: 0, opacity: 0, x: 16 }}
              animate={{ width: 372, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: 16 }}
              transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
              className="hidden md:flex h-full shrink-0 flex-col overflow-hidden"
            >
              <div className="h-full w-[372px]">
                <GoogleMeetTranscriptsSidebar
                  onClose={() => setActiveSidebar(null)}
                  isListening={captionsOnInMeeting}
                  isMicMuted={isMicMuted}
                  onStart={handleStartTranscriptionFromSidebar}
                  onStop={handleStopTranscriptionFromSidebar}
                  transcripts={meetingTranscripts}
                  interimText={interimText || remoteInterimText}
                  activeSpeakerName={interimText ? displayName : remoteInterimSpeaker}
                  localSpeakerName={displayName}
                  onOpenCastAI={() => setActiveSidebar('ai')}
                  slotState={sttSlotState}
                />
              </div>
            </motion.aside>
          )}

          {!isMobile && activeSidebar === 'ai' && (
            <motion.aside
              key="sidebar-castai"
              initial={{ width: 0, opacity: 0, x: 16 }}
              animate={{ width: 372, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: 16 }}
              transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
              className="hidden md:flex h-full shrink-0 flex-col overflow-hidden"
            >
              <div className="h-full w-[372px]">
                <GoogleMeetCastAISidebar
                  onClose={() => setActiveSidebar(null)}
                  meetingId={call?.id}
                  transcripts={meetingTranscripts}
                  userName={displayName}
                  onOpenTranscripts={() => setActiveSidebar('transcripts')}
                  threads={aiChatThreads}
                  activeThreadId={activeAIChatId}
                  onThreadsChange={setAiChatThreads}
                  onSelectThread={setActiveAIChatId}
                />
              </div>
            </motion.aside>
          )}

          {!isMobile && activeSidebar === 'people' && (
            <motion.aside
              key="sidebar-people"
              initial={{ width: 0, opacity: 0, x: 16 }}
              animate={{ width: 360, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: 16 }}
              transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
              className="hidden md:flex h-full shrink-0 flex-col overflow-hidden"
            >
              <div className="h-full w-[360px]">
                <GoogleMeetPeopleSidebar
                  onClose={() => setActiveSidebar(null)}
                  participants={tileParticipants}
                  userRoles={userRoles}
                  setUserRoles={setUserRoles}
                  call={call}
                  toast={toast}
                  isAllMuted={isAllMuted}
                  setIsAllMuted={setIsAllMuted}
                  pinnedSessionId={pinnedSessionId}
                  setPinnedSessionId={setPinnedSessionId}
                  isHost={isHost}
                  onRemoveParticipant={handleRemoveParticipant}
                />
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile Drawer for Transcripts, CastAI, and People */}
      <Drawer
        open={isMobile && Boolean(activeSidebar)}
        onOpenChange={(open) => {
          if (!open) setActiveSidebar(null);
        }}
      >
        <DrawerContent className="md:hidden bg-[#161618] border-t border-white/10 text-white p-0 max-h-[85vh] rounded-t-2xl overflow-hidden focus:outline-none">
          <DrawerHeader className="sr-only">
            <DrawerTitle>
              {activeSidebar === 'transcripts' ? 'Transcripts' : activeSidebar === 'ai' ? 'CastAI Assistant' : 'People'}
            </DrawerTitle>
            <DrawerDescription>Meeting Panel</DrawerDescription>
          </DrawerHeader>

          <div className="h-[75vh] w-full overflow-hidden flex flex-col">
            {activeSidebar === 'transcripts' && (
              <GoogleMeetTranscriptsSidebar
                inDrawer
                onClose={() => setActiveSidebar(null)}
                isListening={captionsOnInMeeting}
                isMicMuted={isMicMuted}
                onStart={handleStartTranscriptionFromSidebar}
                onStop={handleStopTranscriptionFromSidebar}
                transcripts={meetingTranscripts}
                interimText={interimText || remoteInterimText}
                activeSpeakerName={interimText ? displayName : remoteInterimSpeaker}
                localSpeakerName={displayName}
                onOpenCastAI={() => setActiveSidebar('ai')}
                slotState={sttSlotState}
              />
            )}
            {activeSidebar === 'ai' && (
              <GoogleMeetCastAISidebar
                inDrawer
                onClose={() => setActiveSidebar(null)}
                meetingId={call?.id}
                transcripts={meetingTranscripts}
                userName={displayName}
                onOpenTranscripts={() => setActiveSidebar('transcripts')}
                threads={aiChatThreads}
                activeThreadId={activeAIChatId}
                onThreadsChange={setAiChatThreads}
                onSelectThread={setActiveAIChatId}
              />
            )}
            {activeSidebar === 'people' && (
              <GoogleMeetPeopleSidebar
                inDrawer
                onClose={() => setActiveSidebar(null)}
                participants={tileParticipants}
                userRoles={userRoles}
                setUserRoles={setUserRoles}
                call={call}
                toast={toast}
                isAllMuted={isAllMuted}
                setIsAllMuted={setIsAllMuted}
                pinnedSessionId={pinnedSessionId}
                setPinnedSessionId={setPinnedSessionId}
                isHost={isHost}
                onRemoveParticipant={handleRemoveParticipant}
              />
            )}
          </div>
        </DrawerContent>
      </Drawer>

      {/* 3. Dedicated Bottom Control Bar — 1:1 Google Meet ergonomics, CastTalk Ember-Dark palette */}
      <footer className="relative z-30 flex h-[70px] sm:h-[76px] shrink-0 w-full items-center justify-between px-3 sm:px-6 select-none pb-[env(safe-area-inset-bottom,0px)]">
        {/* Bottom Left: Meeting Title */}
        <div className="hidden md:flex w-[220px] items-center min-w-0">
          <span className="truncate text-[13px] font-medium text-white/85" title={(call?.state?.custom as any)?.title || 'CastTalk Meeting'}>
            {(call?.state?.custom as any)?.title || 'CastTalk Meeting'}
          </span>
        </div>

        {/* Bottom Center: Controls Dock */}
        <div className="relative mx-auto flex items-center gap-2 sm:gap-2.5 md:mx-0">

          {/* DESKTOP Microphone Combined Pill */}
          <div className="hidden md:flex items-center bg-[#3c4043] rounded-xl p-0.5 shadow-md border border-[#3c4043]/10">
            <DropdownMenu>
              <DropdownMenuTrigger className={cn(
                "p-2 text-white rounded-l-xl outline-none focus:outline-none transition-colors border-r border-[#202124]/30 h-[42px] flex items-center justify-center",
                isMicMuted ? "bg-[#5f2120] hover:bg-[#722726] rounded-l-xl" : "hover:bg-white/10"
              )}>
                <DotsThree size={16} weight="bold" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="bg-[#202124] border border-[#3c4043] text-white rounded-xl shadow-2xl mb-4 min-w-[220px] p-1.5 z-50">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest px-3 py-1.5 border-b border-[#3c4043]/50 mb-1">Microphone</div>
                {micState.devices?.map((device) => {
                  const isSelected = micState.selectedDevice === device.deviceId;
                  return (
                    <DropdownMenuItem
                      key={device.deviceId}
                      className={cn(
                        "flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs transition-colors",
                        isSelected ? "bg-white/10 text-white font-bold" : "hover:bg-white/5 text-slate-355"
                      )}
                      onClick={() => call?.microphone.select(device.deviceId)}
                    >
                      <Microphone size={14} />
                      <span className="truncate">{device.label || 'Default Mic'}</span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              onClick={toggleMic}
              className={cn(
                "p-2 rounded-r-xl transition-colors flex items-center justify-center min-w-[42px] h-[42px]",
                isMicMuted ? "bg-[#ea4335] text-white hover:bg-[#f28b82] rounded-r-xl" : "text-white hover:bg-white/10"
              )}
            >
              {isMicMuted ? <MicrophoneSlash size={18} weight="bold" /> : <Microphone size={18} weight="bold" />}
            </button>
          </div>

          {/* MOBILE Microphone Single Button */}
          <button
            onClick={toggleMic}
            className={cn(
              "md:hidden size-11 rounded-2xl transition-colors flex items-center justify-center border shadow-md",
              isMicMuted ? "bg-[#ea4335] text-white border-transparent" : "bg-[#3c4043] text-white border-transparent"
            )}
            title={isMicMuted ? "Unmute Mic" : "Mute Mic"}
          >
            {isMicMuted ? <MicrophoneSlash size={18} weight="bold" /> : <Microphone size={18} weight="bold" />}
          </button>

          {/* DESKTOP Camera Combined Pill */}
          <div className="hidden md:flex items-center bg-[#3c4043] rounded-xl p-0.5 shadow-md border border-[#3c4043]/10">
            <DropdownMenu>
              <DropdownMenuTrigger className={cn(
                "p-2 text-white rounded-l-xl outline-none focus:outline-none transition-colors border-r border-[#202124]/30 h-[42px] flex items-center justify-center",
                isCameraMuted ? "bg-[#5f2120] hover:bg-[#722726] rounded-l-xl" : "hover:bg-white/10"
              )}>
                <CaretUp size={13} weight="bold" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="bg-[#202124] border border-[#3c4043] text-white rounded-xl shadow-2xl mb-4 min-w-[220px] p-1.5 z-50">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest px-3 py-1.5 border-b border-[#3c4043]/50 mb-1">Camera</div>
                {cameraState.devices?.map((device) => {
                  const isSelected = cameraState.selectedDevice === device.deviceId;
                  return (
                    <DropdownMenuItem
                      key={device.deviceId}
                      className={cn(
                        "flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-xs transition-colors",
                        isSelected ? "bg-white/10 text-white font-bold" : "hover:bg-white/5 text-slate-355"
                      )}
                      onClick={() => call?.camera.select(device.deviceId)}
                    >
                      <VideoCamera size={14} />
                      <span className="truncate">{device.label || 'Default Camera'}</span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              onClick={toggleCamera}
              className={cn(
                "p-2 rounded-r-xl transition-colors flex items-center justify-center min-w-[42px] h-[42px]",
                isCameraMuted ? "bg-[#ea4335] text-white hover:bg-[#f28b82] rounded-r-xl" : "text-white hover:bg-white/10"
              )}
            >
              {isCameraMuted ? <VideoCameraSlash size={18} weight="bold" /> : <VideoCamera size={18} weight="bold" />}
            </button>
          </div>

          {/* MOBILE Camera Single Button */}
          <button
            onClick={toggleCamera}
            className={cn(
              "md:hidden size-11 rounded-2xl transition-colors flex items-center justify-center border shadow-md",
              isCameraMuted ? "bg-[#ea4335] text-white border-transparent" : "bg-[#3c4043] text-white border-transparent"
            )}
            title={isCameraMuted ? "Turn On Camera" : "Turn Off Camera"}
          >
            {isCameraMuted ? <VideoCameraSlash size={18} weight="bold" /> : <VideoCamera size={18} weight="bold" />}
          </button>

          {/* MOBILE Captions Button — on/off state visible without opening a menu.
              The dot means someone else has captions on (you're being transcribed). */}
          <button
            onClick={toggleCc}
            aria-pressed={isCcActive}
            className={cn(
              "md:hidden relative size-11 rounded-2xl transition-colors flex items-center justify-center border shadow-md",
              isCcActive ? "bg-[#f97316] text-white border-transparent" : "bg-[#222226] text-white border-white/[0.08]"
            )}
            title={isCcActive ? "Turn Off Captions" : "Turn On Captions"}
          >
            <ClosedCaptioning size={18} weight={isCcActive ? "fill" : "bold"} />
            {!isCcActive && captionsOnInMeeting && (
              <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-[#fdba74]" />
            )}
          </button>

          {/* DESKTOP Transcribe / CC Combined Dual Pill */}
          <div className="hidden md:flex items-center bg-[#3c4043] rounded-xl p-0.5 shadow-md border border-[#3c4043]/10">
            {/* Left: Dynamic Arrow / Caret button to toggle the panel without starting transcription */}
            <button
              onClick={() => setActiveSidebar((prev) => prev === 'transcripts' ? null : 'transcripts')}
              className={cn(
                "p-2 text-white rounded-l-xl outline-none focus:outline-none transition-colors border-r border-[#202124]/30 h-[42px] min-w-[36px] flex items-center justify-center cursor-pointer",
                isTranscriptsOpen ? "bg-white/15 text-[#fdba74] rounded-l-xl" : "hover:bg-white/10 text-white"
              )}
              title={isTranscriptsOpen ? "Hide Transcripts Panel" : "Show Transcripts Panel"}
            >
              {isTranscriptsOpen ? (
                <CaretDown size={14} weight="bold" />
              ) : (
                <CaretUp size={14} weight="bold" />
              )}
            </button>

            {/* Right: CC Button to toggle voice recording */}
            <button
              onClick={toggleCc}
              className={cn(
                "p-2 rounded-r-xl transition-colors flex items-center justify-center min-w-[42px] h-[42px] cursor-pointer",
                isCcActive 
                  ? "bg-[#f97316] text-white hover:bg-[#ea580c] rounded-r-xl font-bold" 
                  : "text-white hover:bg-white/10"
              )}
              title={isCcActive ? "Turn Off Captions & Transcription" : "Turn On Captions & Transcription"}
            >
              <ClosedCaptioning size={18} weight="bold" />
            </button>
          </div>

          {/* Present Now (Screen Share) — in the More menu on mobile to make room for Captions */}
          <button
            onClick={toggleScreenShare}
            className={cn(
              "hidden md:flex size-11 sm:size-12 rounded-2xl transition-colors items-center justify-center border shadow-md cursor-pointer",
              isScreenSharing ? "bg-[#f97316] text-white border-transparent hover:bg-[#ea580c]" : "bg-[#222226] text-white border-white/[0.08] hover:bg-[#2c2c32]"
            )}
            title="Present Now"
          >
            <ArrowSquareUp size={18} weight="bold" />
          </button>

          {/* Raise Hand */}
          <button
            onClick={toggleHandRaise}
            className={cn(
              "size-11 sm:size-12 rounded-2xl transition-all flex items-center justify-center border shadow-md",
              isHandRaised 
                ? "bg-[#f97316] text-white hover:bg-[#ea580c] border-transparent font-bold" 
                : "bg-[#222226] text-white border-white/[0.08] hover:bg-[#2c2c32]"
            )}
            title={isHandRaised ? "Lower Hand" : "Raise Hand"}
          >
            <HandPalm size={18} weight={isHandRaised ? "fill" : "bold"} />
          </button>

          {/* More Options Menu (Mobile Only - Hidden on Desktop) */}
          <div className="md:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger className="size-11 rounded-2xl bg-[#3c4043] text-white hover:bg-[#4a4f54] transition-colors border border-transparent outline-none focus:outline-none shadow-md flex items-center justify-center">
                <DotsThreeVertical size={18} weight="bold" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                onCloseAutoFocus={(e) => {
                  if (openingDrawerFromMenuRef.current) {
                    e.preventDefault();
                    openingDrawerFromMenuRef.current = false;
                  }
                }}
                className="bg-[#202124] border border-[#3c4043] text-white rounded-xl shadow-2xl mb-4 min-w-[210px] p-1.5 z-50 font-sans"
              >
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest px-3 py-1.5 border-b border-[#3c4043]/50 mb-1">Meeting Options</div>
                
                {/* Mobile-only options: Participants, CastAI, Transcripts, Present */}
                <DropdownMenuItem
                  onSelect={() => toggleSidebarSafely('people')}
                  className="flex items-center justify-between gap-3 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/5 text-slate-200"
                >
                  <span className="flex items-center gap-3">
                    <Users size={16} weight="bold" />
                    <span>{showParticipants ? 'Close Participants' : 'Participants'}</span>
                  </span>
                  <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/80">
                    {tileParticipants.length || 1}
                  </span>
                </DropdownMenuItem>

                <DropdownMenuItem 
                  onSelect={() => toggleSidebarSafely('ai')}
                  className="flex items-center gap-3 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/5 text-slate-200"
                >
                  <Sparkle size={16} weight="bold" className="text-[#fdba74]" />
                  <span>{isCastAIOpen ? 'Close CastAI' : 'Open CastAI'}</span>
                </DropdownMenuItem>

                <DropdownMenuItem 
                  onSelect={() => toggleSidebarSafely('transcripts')}
                  className="flex items-center gap-3 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/5 text-slate-200"
                >
                  <ClosedCaptioning size={16} weight="bold" />
                  <span>{isTranscriptsOpen ? 'Close Transcripts' : 'Open Transcripts'}</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={toggleScreenShare}
                  className="flex items-center gap-3 cursor-pointer rounded-lg px-3 py-2 text-xs hover:bg-white/5 text-slate-200"
                >
                  <ArrowSquareUp size={16} weight="bold" />
                  <span>{isScreenSharing ? 'Stop Presenting' : 'Present Now'}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Hangup button */}
          <button
            onClick={hangup}
            className="size-11 sm:h-12 sm:px-6 bg-[#ea4335] hover:bg-[#d93025] text-white rounded-2xl transition-colors flex items-center justify-center shadow-lg active:scale-95 shrink-0"
            title="Leave Call"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="w-5 h-5 sm:w-6 sm:h-6 text-white shrink-0 pointer-events-none"
              aria-hidden="true"
            >
              <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.67-1.85-.33-.16-.56-.5-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
            </svg>
          </button>
        </div>

        {/* Bottom Right: Participants & Transcripts shortcuts (CastAI lives in top-right) */}
        <div className="hidden md:flex w-[220px] items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setActiveSidebar((prev) => (prev === 'people' ? null : 'people'))}
            className={cn(
              'relative flex size-10 items-center justify-center rounded-xl border transition-all duration-200 cursor-pointer',
              showParticipants
                ? 'border-[#f97316]/45 bg-[#f97316]/15 text-[#fdba74]'
                : 'border-transparent bg-transparent text-white/70 hover:bg-white/[0.07] hover:text-white'
            )}
            title="Participants"
          >
            <Users size={18} weight={showParticipants ? 'fill' : 'bold'} />
            <span className="absolute -right-0.5 -top-0.5 flex min-w-4 h-4 items-center justify-center rounded-full bg-white/15 px-1 font-mono text-[9px] text-white">
              {tileParticipants.length || 1}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSidebar((prev) => (prev === 'transcripts' ? null : 'transcripts'))}
            className={cn(
              'flex size-10 items-center justify-center rounded-xl border transition-all duration-200 cursor-pointer',
              isTranscriptsOpen
                ? 'border-[#f97316]/45 bg-[#f97316]/15 text-[#fdba74]'
                : 'border-transparent bg-transparent text-white/70 hover:bg-white/[0.07] hover:text-white'
            )}
            title="Transcripts"
          >
            <ChatCircle size={18} weight={isTranscriptsOpen ? 'fill' : 'bold'} />
          </button>
        </div>
      </footer>
    </section>
  );
};

export default MeetingRoom;
