/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SearchInline — always-visible search field in the ribbon toolbar.
 *
 * P0: Tier-0 linear scan over cached EntityTable columns.
 * P1: Tier-1 per-model inverted token index, built post-load.
 * P2: Vim-style n/N cycle after Enter-commit, plus recent-search MRU
 *     surfaced in the popover when the field is focused with empty query.
 *
 * Keyboard:
 *   • `/` → focus the field outside another editor; ⌘F / Ctrl+F focuses it anywhere
 *   • ↑ / ↓               → navigate result rows in the popover
 *   • Enter               → select + frame the highlighted result,
 *                           enter vim cycle mode, record recent
 *   • ⇧Enter              → add to multi-selection (no frame, no cycle)
 *   • Esc                 → close popover; second Esc blurs the field;
 *                           while cycling, Esc exits the cycle
 *   • n / N               → step forward / backward through the cycle,
 *                           framing each match (fires anywhere except
 *                           inside other editable surfaces)
 */

import { Suspense, useRef, type KeyboardEvent } from 'react';
import { Search, X, SlidersHorizontal } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { lazyChunk } from '@/lib/lazy-chunk';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { useTranslation } from '@/i18n';
import { VimCycleHint, RecentsPopoverBody, FunctionSearchRow } from './SearchInlineHints';
import { useInlineSearchController } from './useInlineSearchController';

const SearchPopoverBody = lazyChunk(() =>
  import('./SearchInlinePopoverBody').then((m) => ({ default: m.SearchPopoverBody })),
);

/** `compact`: the 28px field the ribbon's 32px tab strip hosts (#8802 R1). */
export function SearchInline({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    searchQuery,
    searchOpen,
    searchHighlightIndex,
    searchVimCycle,
    activeRuleCount,
    hasFilters,
    modelsCount,
    indexingCount,
    results,
    recents,
    showPopover,
    showResults,
    showRecents,
    setSearchQuery,
    setSearchOpen,
    setSearchHighlightIndex,
    exitVimCycle,
    clearAllFilterGroups,
    commitResult,
    handleInputKeyDown,
    openAdvancedFilter,
    openAdvancedSearch,
    openFunctionSearch,
    handleClearRecents,
    handlePickRecent,
  } = useInlineSearchController(inputRef);

  // Arrow past the parts to reach a specific function. Plain Enter in the
  // field keeps its existing meaning, including while the results debounce.
  function navigatePicks(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const down = event.key === 'ArrowDown';
    const picks = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-inline-command]') ?? []);
    if (!picks.length) return;
    if (event.target === inputRef.current) {
      if (results.length && searchHighlightIndex !== (down ? results.length - 1 : 0)) return;
      event.preventDefault();
      picks[down ? 0 : picks.length - 1].focus();
    } else {
      const index = picks.findIndex(pick => pick === event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = picks[index + (down ? 1 : -1)];
      if (next) next.focus();
      else {
        setSearchHighlightIndex(down ? 0 : Math.max(0, results.length - 1));
        inputRef.current?.focus();
      }
    }
  }

  return (
    <Popover
      open={showPopover}
      onOpenChange={(next) => {
        // Radix's own Esc/outside-click dismissal lands here; opening is
        // still driven by the input's own `onFocus`/`onChange` above (via
        // `showPopover`'s derived conditions), not by this callback.
        if (!next) setSearchOpen(false);
      }}
    >
      <PopoverAnchor asChild>
        <div ref={containerRef} className="relative w-64 xl:w-72 max-w-full">
          <Input
            ref={inputRef}
            type="text"
            placeholder={t('searchModal.inline.searchPlaceholder')}
            value={searchQuery}
            leftIcon={<Search className="h-4 w-4" />}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (!searchOpen) setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={event => {
              navigatePicks(event);
              if (!event.defaultPrevented) handleInputKeyDown(event);
            }}
            className={cn(hasFilters ? 'pr-18' : 'pr-9', compact && 'h-7 bg-raised text-xs shadow-none')}
            // Input renders a native input; the combobox role permits its expanded state.
            // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
            role="combobox"
            aria-label={t('searchModal.inline.searchAriaLabel')}
            aria-autocomplete="list"
            aria-expanded={showPopover}
            aria-controls="search-inline-popover"
          />
          {/* Always-visible filter entry shows the rule count and a quick-clear. */}
          <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
            {hasFilters && (
              <PlainButton
                aria-label={t('searchModal.inline.clearFiltersAriaLabel')}
                title={t('searchModal.inline.clearFiltersAriaLabel')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearAllFilterGroups}
                className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </PlainButton>
            )}
            <PlainButton
              aria-label={hasFilters ? t('searchModal.inline.advancedFilterActiveAriaLabel', { count: activeRuleCount }) : t('searchModal.inline.advancedFilter')}
              aria-pressed={hasFilters}
              title={t('searchModal.inline.advancedFilterTitle', { keys: shortcutLabel('search.openAdvanced') })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={openAdvancedFilter}
              className={cn(
                // Height-only hit-slop to 24px (#5826); `inset-x-0` avoids the 2px neighbour gap.
                'relative flex items-center gap-1 rounded px-1.5 py-1 text-xs transition-colors after:absolute after:inset-x-0 after:-top-px after:-bottom-px after:content-[""]',
                hasFilters
                  ? 'bg-primary/10 text-primary hover:bg-primary/15'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {hasFilters && (
                <span className="font-mono text-2xs font-semibold leading-none">{activeRuleCount}</span>
              )}
            </PlainButton>
          </div>
          {/* Vim cycle hint — shows below the input whenever a cycle is active
              and the popover is closed. Clicking it exits the cycle. */}
          {searchVimCycle && !showPopover && (
            <VimCycleHint query={searchVimCycle.query} index={searchVimCycle.index} total={searchVimCycle.results.length} onExit={exitVimCycle} />
          )}
        </div>
      </PopoverAnchor>
      {/* Focus stays in the field while browsing parts. Only explicit arrow
          navigation to a command moves it, so autofocus into — and back out
          of — the content is suppressed on both ends. Radix still owns
          Esc and outside-click dismissal (`onOpenChange` above) and the
          `PointerEvent`s a pointer row pick needs pass through
          unchanged, since neither listener intercepts them.
          `onFocusOutside` is suppressed for the Anchor: the input is a
          SIBLING of Content, not a descendant of it, so — without this —
          Radix's `DismissableLayer` reads input focus as OUTSIDE and closes it
          on the very next render; a combobox needs focus to stay on its
          input while the list is open, so that "outside" reading is wrong
          here specifically. `onPointerDownOutside` needs the SAME
          exemption for the same reason: a `mousedown` in the input (moving
          the caret) or on the clear-filters/advanced-filter buttons (both
          siblings of Content inside the Anchor) is, by the same
          sibling-not-descendant logic, read as "outside" and would close
          the popover. Real outside clicks still close it via `onOpenChange`. */}
      <PopoverContent
        id="search-inline-popover"
        ref={listRef}
        onKeyDown={navigatePicks}
        onClickCapture={event => {
          // Keyboard activation removes the focused option. Preserve the field
          // as launcher before a command opens its own dialog or panel.
          if (event.target instanceof HTMLElement && event.target.closest('[data-inline-command]')) {
            inputRef.current?.focus();
          }
        }}
        // Search results contain actions and rich previews that a native select cannot render.
        // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
        role="listbox"
        align="end"
        sideOffset={4}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
          else if (listRef.current?.contains(document.activeElement)) inputRef.current?.focus();
        }}
        onFocusOutside={(e) => {
          const target = e.detail.originalEvent.target as Node | null;
          if (target && containerRef.current?.contains(target)) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          const target = e.detail.originalEvent.target as Node | null;
          if (target && containerRef.current?.contains(target)) e.preventDefault();
        }}
        // Wider than the field: the part's name has room beside its class and id.
        style={{ width: 'max(var(--radix-popper-anchor-width), 26rem)' }}
        className="max-h-(--radix-popper-available-height) max-w-(--radix-popper-available-width) overflow-y-auto rounded-md border border-border bg-popover p-0 shadow-lg"
      >
        {showRecents && (
          <RecentsPopoverBody
            recents={recents}
            onPick={handlePickRecent}
            onClear={handleClearRecents}
          />
        )}
        {showResults && (
          <Suspense fallback={null}>
            <SearchPopoverBody
              results={results}
              query={searchQuery}
              highlightIndex={searchHighlightIndex}
              modelsCount={modelsCount}
              indexingCount={indexingCount}
              onSelect={(r, i, additive) => commitResult(r, i, additive)}
              onHover={(i) => setSearchHighlightIndex(i)}
              onOpenAdvanced={openAdvancedSearch}
            />
          </Suspense>
        )}
        <FunctionSearchRow
          query={searchQuery}
          highlighted={showResults && results.length === 0}
          onOpen={openFunctionSearch}
        />
      </PopoverContent>
    </Popover>
  );
}
