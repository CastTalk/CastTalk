'use client';

import Link from 'next/link';
import { Calendar, Clock, Info } from '@/components/icons';
import EmberAurora from '@/components/home/EmberAurora';
import Logo from '@/components/Logo';

interface PermissionCardProps {
  title: string;
  heading?: string;
  scheduledTime?: string;
  showScheduleLink?: boolean;
  iconUrl?: string;
}

const Alert = ({
  title,
  heading,
  scheduledTime,
  showScheduleLink = false,
  iconUrl,
}: PermissionCardProps) => {
  const displayHeading = heading || (scheduledTime ? 'Meeting not started' : 'Notice');

  return (
    <section className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-white px-4 py-12 font-geist text-ink select-none">
      <EmberAurora />

      {/* Top-left brand mark matching MeetingSetup */}
      <Link
        href="/"
        className="absolute left-6 top-6 z-20 transition-opacity hover:opacity-80 sm:left-8 sm:top-8"
      >
        <Logo />
      </Link>

      {/* Kole-style frosted bezel card matching CastTalkModal */}
      <div className="relative z-10 w-full max-w-[460px] rounded-[20px] bg-[#fafafa]/90 p-1 shadow-[0_40px_100px_-30px_rgba(154,52,18,0.34),0_0_0_1px_rgba(0,0,0,0.04)] backdrop-blur-xl">
        <div className="relative overflow-hidden rounded-2xl border-[0.8px] border-[#e0e0e0] bg-white px-7 py-8 sm:px-8">
          {/* Soft warm ember glow */}
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-28 -left-20 size-72 rounded-full bg-[radial-gradient(closest-side,rgba(249,115,22,0.16),rgba(253,230,138,0.14)_60%,transparent)] blur-2xl"
          />

          <div className="relative z-10 flex flex-col items-center text-center">
            <div className="mb-5 flex size-14 items-center justify-center rounded-2xl border border-[#f97316]/20 bg-[#fff4eb] text-ember shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]">
              {iconUrl ? (
                <img src={iconUrl} className="size-7 object-contain" alt="" />
              ) : scheduledTime ? (
                <Clock size={26} weight="duotone" className="text-ember" />
              ) : (
                <Info size={26} weight="duotone" className="text-ember" />
              )}
            </div>

            <h1 className="m-0 font-pixel text-[24px] font-normal leading-tight tracking-[-0.015em] text-ink">
              {displayHeading}
            </h1>

            <p className="mt-2.5 max-w-sm font-serif text-[15.5px] leading-relaxed text-ink-muted">
              {title}
            </p>

            {scheduledTime && (
              <div className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[#f97316]/20 bg-[#fff7f0] px-3.5 py-2 font-mono text-[12px] text-ember-deep">
                <Calendar size={14} weight="bold" className="shrink-0 text-ember" />
                <span>{scheduledTime}</span>
              </div>
            )}

            <div className="mt-7 flex w-full flex-col gap-2.5 sm:flex-row">
              {showScheduleLink && (
                <Link
                  href="/upcoming"
                  className="flex h-11 flex-1 items-center justify-center rounded-full border border-black/10 bg-white px-5 text-[14px] font-medium text-ink transition-colors hover:border-[#f97316]/35 hover:bg-[#fff7f0] hover:text-ember-deep"
                >
                  View Schedule
                </Link>
              )}
              <Link
                href="/"
                className="flex h-11 flex-1 items-center justify-center rounded-full bg-ink px-5 text-[14px] font-semibold text-white shadow-sm transition-all hover:bg-ink-soft active:scale-[0.98]"
              >
                Back to Home
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Alert;
