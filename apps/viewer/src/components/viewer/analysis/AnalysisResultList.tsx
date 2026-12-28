/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The virtualised analysis result list (#5834), extracted from the IDS entity
 * list (#5830) and the Clash result list (#1277), which each carried their own
 * copy of the same `useVirtualizer` wiring. Every row is measured after it
 * renders, so rows that expand (an IDS entity's details, a Clash detail row)
 * keep the rows below them in place.
 *
 * While the keyboard focus is in the list, its row and the two next to it stay
 * mounted wherever the list is scrolled, so focus is not dropped and Tab and
 * Shift+Tab go on from there. The row is found by key: filtering moves its index.
 *
 * No cap: a result of any size is listed in full, only the visible window is
 * mounted. `children` render inside the scroll container above the rows,
 * where a panel puts its "nothing matches" states.
 *
 * Row activation is the panel's: what a row selects, how it frames and which
 * focus mode it applies live in the panel's hook (`focusEntity`, `focusClash`,
 * `focusRefs`), so the one row-click rule is enforced there and tested per
 * panel, not re-implemented here.
 */

import { useCallback, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { cn } from '@/lib/utils';

interface AnalysisResultListProps<T> extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  items: readonly T[];
  getKey: (item: T, index: number) => string;
  /** First-paint height guess; the measured height wins once a row renders. */
  estimateSize: (item: T, index: number) => number;
  renderRow: (item: T, index: number) => ReactNode;
  overscan?: number;
  rowClassName?: string;
  /** Tell assistive tech each row's position in the whole list, mounted or not. */
  announcePosition?: boolean;
  children?: ReactNode;
}

export function AnalysisResultList<T>({
  items, getKey, estimateSize, renderRow, overscan = 8, rowClassName, className, children,
  announcePosition = false, ...rest
}: AnalysisResultListProps<T>) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Stable callbacks prevent `@tanstack/react-virtual` from invalidating its
  // measurement cache across every scroll render (critical at 10k-50k+ rows).
  const getScrollElement = useCallback(() => scrollRef.current, []);
  const estimateRowSize = useCallback(
    (index: number) => estimateSize(items[index], index),
    [items, estimateSize],
  );
  const getItemKey = useCallback(
    (index: number) => getKey(items[index], index),
    [items, getKey],
  );
  // `index` is where the row was when it got the focus, looked at first.
  const [focused, setFocused] = useState<{ key: string; index: number } | null>(null);
  const isFocusNoted = useRef(false);
  const letFocusGo = useCallback(() => {
    if (!isFocusNoted.current) return;
    isFocusNoted.current = false;
    setFocused(null);
  }, []);
  // A focused row or control that is removed takes the focus with it without a
  // blur event. A row can do that on its own, without a render of this list.
  const attachList = useCallback((list: HTMLDivElement | null) => {
    scrollRef.current = list;
    if (!list) return;
    const removals = new MutationObserver(() => {
      const active = document.activeElement;
      if (active === list || !list.contains(active)) letFocusGo();
    });
    removals.observe(list, { childList: true, subtree: true });
    return () => {
      removals.disconnect();
      scrollRef.current = null;
    };
  }, [letFocusGo]);
  const focusedIndex = useMemo(() => {
    if (!focused) return -1;
    const isFocused = (item: T | undefined, index: number) => item !== undefined && getKey(item, index) === focused.key;
    return isFocused(items[focused.index], focused.index) ? focused.index : items.findIndex(isFocused);
  }, [items, getKey, focused]);
  const rangeExtractor = useCallback((range: Range) => {
    const indexes = defaultRangeExtractor(range);
    if (focusedIndex < 0) return indexes;
    const kept = [focusedIndex - 1, focusedIndex, focusedIndex + 1].filter((index) => index >= 0 && index < range.count);
    return [...new Set([...indexes, ...kept])].sort((a, b) => a - b);
  }, [focusedIndex]);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    overscan,
    rangeExtractor,
  });

  return (
    <div ref={attachList} className={cn('overflow-auto', className)} {...rest}>
      {children}
      {items.length > 0 && (
        <div
          role={announcePosition ? 'list' : undefined}
          style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}
          onBlur={(event) => {
            // The element stays the active one when the whole window loses the focus, and gets it back.
            if (event.target === document.activeElement || event.currentTarget.contains(event.relatedTarget)) return;
            letFocusGo();
          }}
        >
          {virtualizer.getVirtualItems().map((row) => (
            <div
              key={row.key}
              data-index={row.index}
              ref={virtualizer.measureElement}
              onFocus={() => {
                isFocusNoted.current = true;
                setFocused((current) => (current?.key === row.key ? current : { key: String(row.key), index: row.index }));
              }}
              {...(announcePosition ? { role: 'listitem', 'aria-setsize': items.length, 'aria-posinset': row.index + 1 } : {})}
              className={cn('absolute left-0 top-0 w-full', rowClassName)}
              style={{ transform: `translateY(${row.start}px)` }}
            >
              {renderRow(items[row.index], row.index)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
