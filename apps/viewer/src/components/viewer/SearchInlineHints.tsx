/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight inline-search hints (`VimCycleHint`, `RecentsPopoverBody`) that
 * need no selector parser (`@ifc-lite/query` / `@ifc-lite/rules`), so the
 * toolbar's cold boot does not pull in `selector-to-rules.ts`.
 */

import { Suspense } from 'react';
import { Search, Clock, X } from 'lucide-react';
import { CommandPaletteIcon } from '@/icons';
import { cn } from '@/lib/utils';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { useTranslation } from '@/i18n';
import { PlainButton } from '@/components/ui/plain-button';
import { lazyChunk } from '@/lib/lazy-chunk';

const FunctionMatches = lazyChunk(() => import('./FunctionMatches').then((m) => ({ default: m.FunctionMatches })));

interface VimCycleHintProps {
  query: string;
  index: number;
  total: number;
  onExit: () => void;
}

export function VimCycleHint({ query, index, total, onExit }: VimCycleHintProps) {
  const { t } = useTranslation();
  return (
    <output
      className="absolute left-0 right-0 top-full mt-1 flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-1.5 text-2xs text-muted-foreground shadow-sm z-40"
      aria-live="polite"
    >
      <span className="font-mono font-semibold text-muted-foreground">
        {index + 1} / {total}
      </span>
      <span className="truncate">
        <span className="opacity-70">{t('searchModal.inline.cyclingPrefix')}</span>
        <span className="font-mono">&quot;{query}&quot;</span>
        <span className="opacity-70">{t('searchModal.inline.cyclingPressHint')}</span>
        <kbd className="rounded border border-border bg-muted px-1 font-mono text-2xs">{t('searchModal.inline.cycleNextKey')}</kbd>
        <span className="opacity-70"> / </span>
        <kbd className="rounded border border-border bg-muted px-1 font-mono text-2xs">{t('searchModal.inline.cyclePrevKey')}</kbd>
      </span>
      <PlainButton
        className="ml-auto rounded p-0.5 hover:bg-muted"
        aria-label={t('searchModal.inline.exitCycleAriaLabel')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onExit}
      >
        <X className="h-3 w-3" />
      </PlainButton>
    </output>
  );
}

interface RecentsPopoverProps {
  recents: string[];
  onPick: (query: string) => void;
  onClear: () => void;
}

export function RecentsPopoverBody({ recents, onPick, onClear }: RecentsPopoverProps) {
  const { t } = useTranslation();
  return (
    <div className="py-1">
      <div className="flex items-center justify-between px-3 py-1 text-2xs uppercase tracking-wider text-muted-foreground">
        <span className="flex items-center gap-1">
          <Clock className="h-3 w-3" />
          {t('searchModal.inline.recentSearches')}
        </span>
        <PlainButton
          className="text-2xs normal-case hover:underline"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClear}
        >
          {t('common.clear')}
        </PlainButton>
      </div>
      {recents.map((q) => (
        <PlainButton row
          key={q}
          // WAI-ARIA listbox option inside Radix PopoverContent[role="listbox"].
          // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
          role="option"
          aria-selected={false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(q)}
          className="flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-muted"
        >
          <Search className="h-3 w-3 text-muted-foreground" />
          <span className="truncate font-mono">{q}</span>
        </PlainButton>
      ))}
    </div>
  );
}

interface FunctionSearchRowProps {
  query: string;
  /** Enter picks this row: no part matches what was typed. */
  highlighted: boolean;
  onOpen: () => void;
}

/** The last row of the search box's list: the same words, looked up among the functions. */
export function FunctionSearchRow({ query, highlighted, onOpen }: FunctionSearchRowProps) {
  const { t } = useTranslation();
  const text = query.trim();
  const row = (summary: string) => (
    <PlainButton row
      // WAI-ARIA listbox option inside Radix PopoverContent[role="listbox"].
      // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="option"
      aria-selected={highlighted}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onOpen}
      className={cn(
        'flex items-center gap-2 border-t border-border px-3 py-2 text-xs first:border-t-0',
        highlighted ? 'bg-active-surface' : 'hover:bg-muted',
      )}
    >
      <CommandPaletteIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{summary}</span>
      <kbd className="shrink-0 rounded border border-border bg-muted px-1 font-mono text-2xs text-muted-foreground">{shortcutLabel('ui.commandPalette')}</kbd>
    </PlainButton>
  );
  if (!text) return row(t('searchModal.inline.functions'));
  return (
    <Suspense fallback={row(t('searchModal.inline.functionsFor', { query: text }))}>
      <FunctionMatches query={text} loose={highlighted}>{row}</FunctionMatches>
    </Suspense>
  );
}
