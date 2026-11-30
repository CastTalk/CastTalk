'use client';

import { useState } from 'react';
import CastAIMascot from '@/components/CastAIMascot';
import { cn } from '@/lib/utils';

/**
 * CastTalk wordmark in the signature pixel font.
 * The clay blob mascot sits as the mark — static in idle by default,
 * waking up smoothly only while hovered.
 */
const Logo = ({ className, tone = 'ink' }: { className?: string; tone?: 'ink' | 'light' }) => {
  const [hovered, setHovered] = useState(false);

  return (
    <span
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        'group inline-flex select-none items-center gap-2 font-pixel text-[18px] leading-none tracking-[-0.01em]',
        tone === 'ink' ? 'text-ink' : 'text-white',
        className
      )}
    >
      <CastAIMascot
        mood="idle"
        size={32}
        animate={hovered}
        className="-my-1.5 -ml-0.5 transition-transform duration-300 ease-out group-hover:scale-110"
      />
      CastTalk
    </span>
  );
};

export default Logo;
