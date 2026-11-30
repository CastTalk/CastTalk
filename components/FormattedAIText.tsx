'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface FormattedAITextProps {
  text: string;
  tone?: 'light' | 'dark';
  className?: string;
}

/**
 * Renders inline markdown tokens (`**bold**`, `__bold__`, `*italic*`, `` `code` ``)
 * as real semantic React elements (XSS-safe, zero external dependencies), and strips
 * any stray unmatched `**` so raw asterisks never appear in AI answers.
 */
function renderInline(line: string, tone: 'light' | 'dark'): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match **bold**, __bold__, `code`, or *italic* (non-greedy, single-line)
  const tokenRegex = /(\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|`([^`\n]+?)`|\*([^*\n]+?)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      const plain = line.slice(lastIndex, match.index).replace(/\*\*/g, '');
      if (plain) nodes.push(<React.Fragment key={key++}>{plain}</React.Fragment>);
    }

    const boldText = match[2] ?? match[3];
    const codeText = match[4];
    const italicText = match[5];

    if (boldText !== undefined) {
      nodes.push(
        <strong
          key={key++}
          className={cn(
            'font-bold tracking-[-0.005em]',
            tone === 'dark' ? 'text-white' : 'text-ink'
          )}
        >
          {boldText}
        </strong>
      );
    } else if (codeText !== undefined) {
      nodes.push(
        <code
          key={key++}
          className={cn(
            'rounded px-1.5 py-0.5 font-mono text-[0.86em]',
            tone === 'dark'
              ? 'bg-white/10 text-[#fdba74]'
              : 'bg-black/[0.05] text-ember-deep'
          )}
        >
          {codeText}
        </code>
      );
    } else if (italicText !== undefined) {
      nodes.push(
        <em key={key++} className="italic">
          {italicText}
        </em>
      );
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < line.length) {
    const tail = line.slice(lastIndex).replace(/\*\*/g, '');
    if (tail) nodes.push(<React.Fragment key={key++}>{tail}</React.Fragment>);
  }

  return nodes;
}

const FormattedAIText: React.FC<FormattedAITextProps> = ({
  text,
  tone = 'light',
  className,
}) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');

  return (
    <div className={cn('space-y-1.5', className)}>
      {lines.map((rawLine, idx) => {
        const trimmed = rawLine.trim();

        // Preserve intentional paragraph spacing on blank lines
        if (!trimmed) {
          return <div key={idx} className="h-1.5" aria-hidden />;
        }

        // Markdown headings (#, ##, ###) -> clean bold line without raw # markers
        const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
        if (headingMatch) {
          return (
            <div
              key={idx}
              className={cn(
                'pt-1 font-bold tracking-[-0.01em]',
                tone === 'dark' ? 'text-white' : 'text-ink'
              )}
            >
              {renderInline(headingMatch[1], tone)}
            </div>
          );
        }

        // Bullet items (- item or * item)
        const bulletMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
        if (bulletMatch) {
          const isNested = bulletMatch[1].length >= 2;
          return (
            <div
              key={idx}
              className={cn('flex items-start gap-2', isNested ? 'pl-4' : 'pl-0.5')}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-[0.58em] size-1.5 shrink-0 rounded-full',
                  tone === 'dark' ? 'bg-[#fdba74]/75' : 'bg-ember/70'
                )}
              />
              <span className="min-w-0 flex-1">{renderInline(bulletMatch[2], tone)}</span>
            </div>
          );
        }

        return (
          <p key={idx} className="m-0">
            {renderInline(rawLine, tone)}
          </p>
        );
      })}
    </div>
  );
};

export default FormattedAIText;
