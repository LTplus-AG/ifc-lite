/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One slim row of section toggles above the clash results. Each toggle opens
 * its section below the row (one at a time, none by default), so setup,
 * quality gates, filters and exclusions are one click away but do not keep
 * their height once a run has produced results. Closed sections stay mounted
 * and hidden, so a draft in one survives opening another.
 */

import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { cn } from '@/lib/utils';

export interface ClashStripSection {
  id: string;
  label: string;
  /** Short value shown after the label (a count, a mode, a percentage). */
  summary?: ReactNode;
  content: ReactNode;
  /** Sections with nothing to show are skipped. */
  hidden?: boolean;
}

interface ClashSectionStripProps {
  sections: readonly ClashStripSection[];
  openId: string | null;
  onOpenChange: (id: string | null) => void;
}

export function ClashSectionStrip({ sections, openId, onOpenChange }: ClashSectionStripProps) {
  const visible = sections.filter((s) => !s.hidden);
  const open = visible.find((s) => s.id === openId);
  return (
    <div data-clash-section-strip>
      <div className="flex flex-wrap items-center gap-x-1.5 border-b border-border px-2 py-0.5">
        {visible.map((s) => {
          const on = s.id === openId;
          return (
            <PlainButton
              key={s.id}
              aria-expanded={on}
              aria-controls={`clash-section-${s.id}`}
              onClick={() => onOpenChange(on ? null : s.id)}
              className={cn('flex items-center gap-0.5 text-2xs hover:text-foreground', on ? 'text-foreground' : 'text-muted-foreground')}
            >
              {on ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span>{s.label}</span>
              {s.summary != null && <span className="tabular-nums">{s.summary}</span>}
            </PlainButton>
          );
        })}
      </div>
      {/* Every section stays mounted and only the open one shows, so switching
          sections keeps what was typed in another (an unsaved quality gate edit). */}
      {visible.map((s) => (
        <div key={s.id} id={`clash-section-${s.id}`} hidden={s.id !== open?.id}>{s.content}</div>
      ))}
    </div>
  );
}
