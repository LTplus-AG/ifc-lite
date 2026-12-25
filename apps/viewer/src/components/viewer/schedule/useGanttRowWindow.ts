/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared row-windowing hook for GanttTaskTree and GanttTimeline, built on
 * `@tanstack/react-virtual` (the virtualizer already used across the viewer).
 *
 * Keeps both panes locked to the real DOM `scrollTop`, pins focus/drag/edge
 * rows so keyboard navigation and drags never lose their DOM nodes when
 * scrolled out of view, and synchronously expands to all rows for browser
 * printing (`beforeprint` and `matchMedia('print')`).
 */

import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type RefObject, type UIEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  observeElementOffset,
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer,
} from '@tanstack/react-virtual';
import type { ScheduleSequenceInfo } from '@ifc-lite/parser';

/**
 * Up to this many rows every row is mounted. The browser's own search finds only
 * mounted rows, so this is a product decision, not a speed limit (#15259).
 */
export const GANTT_VIRTUALIZE_THRESHOLD = 500;
export const GANTT_ROW_OVERSCAN = 8;
const FALLBACK_VIEWPORT_HEIGHT = 400;

export interface UseGanttRowWindowOptions {
  count: number;
  rowHeight: number;
  scrollElementRef: RefObject<HTMLDivElement | null>;
  scrollTop: number;
  onScroll?: (scrollTop: number) => void;
  /** Row indices that must stay mounted even when scrolled out of view. */
  pinnedIndices?: readonly number[];
  overscan?: number;
}

export interface GanttRowWindow {
  /** Sorted, deduplicated row indices to mount. */
  indices: readonly number[];
  /** Inclusive visible + overscan row range for culling spanning overlays (arrows). */
  bandStart: number;
  bandEnd: number;
  /** True when every row is mounted (small schedule or active print). */
  allMounted: boolean;
  /** Scroll handler for the pane container that avoids sync echo loops. */
  handleScroll: (e: UIEvent<HTMLDivElement>) => void;
}

// External print-mode store driven by `beforeprint`/`afterprint` and
// `matchMedia('print')` so `useSyncExternalStore` subscribes without `useEffect`
// and `flushSync` commits every row before the browser snapshots for print.
let printingFromEvent = false;
let printingFromMedia = false;
const printListeners = new Set<() => void>();
let detachPrintSources: (() => void) | null = null;

function queryPrintMedia(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia('print');
}

function getIsPrintingSnapshot(): boolean {
  if (printListeners.size === 0) {
    return Boolean(queryPrintMedia()?.matches);
  }
  return printingFromEvent || printingFromMedia;
}

function getServerPrintingSnapshot(): boolean {
  return false;
}

function notifyPrintListenersSync(): void {
  flushSync(() => {
    for (const listener of printListeners) listener();
  });
}

function subscribePrint(listener: () => void): () => void {
  if (printListeners.size === 0 && typeof window !== 'undefined') {
    const mql = queryPrintMedia();
    printingFromMedia = Boolean(mql?.matches);

    const onBeforePrint = () => {
      printingFromEvent = true;
      notifyPrintListenersSync();
    };
    const onAfterPrint = () => {
      printingFromEvent = false;
      notifyPrintListenersSync();
    };
    const onMediaChange = (event: MediaQueryListEvent) => {
      printingFromMedia = event.matches;
      if (!event.matches) printingFromEvent = false;
      notifyPrintListenersSync();
    };

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onMediaChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onMediaChange);
      }
    }

    detachPrintSources = () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMediaChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(onMediaChange);
        }
      }
      printingFromEvent = false;
      printingFromMedia = false;
    };
  }

  printListeners.add(listener);
  return () => {
    printListeners.delete(listener);
    if (printListeners.size === 0) {
      detachPrintSources?.();
      detachPrintSources = null;
    }
  };
}

/** Merge sorted contiguous range indices with arbitrary pinned row indices. */
export function mergeWindowIndices(
  baseIndices: readonly number[],
  pinnedIndices: readonly number[],
  count: number,
): number[] {
  if (count <= 0) return [];
  if (pinnedIndices.length === 0) return baseIndices as number[];
  const merged = new Set<number>(baseIndices);
  for (const idx of pinnedIndices) {
    if (idx >= 0 && idx < count) merged.add(idx);
  }
  return Array.from(merged).sort((a, b) => a - b);
}

/** Return only sequences whose vertical span intersects `[bandStart, bandEnd]`. */
export function filterVisibleSequences(
  sequences: ScheduleSequenceInfo[],
  taskRowIndex: ReadonlyMap<string, number>,
  bandStart: number,
  bandEnd: number,
  includeAll: boolean,
): ScheduleSequenceInfo[] {
  if (includeAll || sequences.length === 0) return sequences;
  const visible: ScheduleSequenceInfo[] = [];
  for (let i = 0; i < sequences.length; i++) {
    const seq = sequences[i];
    const r1 = taskRowIndex.get(seq.relatingTaskGlobalId);
    const r2 = taskRowIndex.get(seq.relatedTaskGlobalId);
    if (r1 === undefined || r2 === undefined) continue;
    const lo = r1 < r2 ? r1 : r2;
    const hi = r1 > r2 ? r1 : r2;
    if (hi >= bandStart && lo <= bandEnd) visible.push(seq);
  }
  return visible;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function useGanttRowWindow({
  count,
  rowHeight,
  scrollElementRef,
  scrollTop,
  onScroll,
  pinnedIndices = [],
  overscan = GANTT_ROW_OVERSCAN,
}: UseGanttRowWindowOptions): GanttRowWindow {
  const isPrinting = useSyncExternalStore(
    subscribePrint,
    getIsPrintingSnapshot,
    getServerPrintingSnapshot,
  );

  const allMounted = isPrinting || count <= GANTT_VIRTUALIZE_THRESHOLD;
  const notifyOffsetRef = useRef<((offset: number, isScrolling: boolean) => void) | null>(null);
  const lastLocalScrollTopRef = useRef<number | null>(null);
  const programmaticScrollTopRef = useRef<number | null>(null);
  const prevElRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(count);
  const prevAllMountedRef = useRef(allMounted);
  const prevScrollTopPropRef = useRef(scrollTop);
  const prevNotifiedOffsetRef = useRef(-1);

  const getScrollElement = useCallback(() => scrollElementRef.current, [scrollElementRef]);
  const estimateSize = useCallback(() => rowHeight, [rowHeight]);

  const observeRect = useCallback(
    (
      instance: Virtualizer<HTMLDivElement, Element>,
      cb: (rect: Rect) => void,
    ) => observeElementRect(instance, (rect) => {
      cb({
        width: rect.width > 0 ? rect.width : 1000,
        height: rect.height > 0 ? rect.height : FALLBACK_VIEWPORT_HEIGHT,
      });
    }),
    [],
  );

  // Wrap `@tanstack/react-virtual`'s scroll observer so programmatic
  // `scrollTop` sync from the sibling pane updates the window synchronously
  // (no 1-frame lag in browsers and works in DOM test environments where
  // assigning `el.scrollTop` does not emit a native `scroll` event).
  const observeOffset = useCallback(
    (
      instance: Virtualizer<HTMLDivElement, Element>,
      cb: (offset: number, isScrolling: boolean) => void,
    ) => {
      notifyOffsetRef.current = cb;
      const cleanup = observeElementOffset(instance, cb);
      return () => {
        if (notifyOffsetRef.current === cb) notifyOffsetRef.current = null;
        cleanup?.();
      };
    },
    [],
  );

  const handleScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (programmaticScrollTopRef.current !== null && top === programmaticScrollTopRef.current) {
      programmaticScrollTopRef.current = null;
      return;
    }
    programmaticScrollTopRef.current = null;
    if (top === prevNotifiedOffsetRef.current && top === prevScrollTopPropRef.current) {
      return;
    }
    lastLocalScrollTopRef.current = top;
    prevNotifiedOffsetRef.current = top;
    notifyOffsetRef.current?.(top, true);
    onScroll?.(top);
  }, [onScroll]);

  const maxScrollTop = Math.max(0, count * rowHeight - rowHeight);
  const clampedScrollTop = Math.min(Math.max(0, scrollTop), maxScrollTop);

  const virtualizer = useVirtualizer({
    count: allMounted ? 0 : count,
    getScrollElement,
    estimateSize,
    overscan,
    initialRect: { width: 1000, height: FALLBACK_VIEWPORT_HEIGHT },
    initialOffset: clampedScrollTop,
    observeElementRect: observeRect,
    observeElementOffset: observeOffset,
  });

  // Keep the DOM element and virtualizer aligned with the real clamped scroll
  // offset whenever `scrollTop`, row count, or the mounted pane changes.
  useLayoutEffect(() => {
    const el = scrollElementRef.current;
    if (!el) return;

    const elChanged = prevElRef.current !== el;
    const countChanged = prevCountRef.current !== count;
    const modeChanged = prevAllMountedRef.current !== allMounted;
    const scrollPropChanged = prevScrollTopPropRef.current !== scrollTop;
    prevElRef.current = el;
    prevCountRef.current = count;
    prevAllMountedRef.current = allMounted;
    prevScrollTopPropRef.current = scrollTop;

    const echoedOwnScroll = !elChanged && lastLocalScrollTopRef.current === scrollTop;
    if (echoedOwnScroll) {
      lastLocalScrollTopRef.current = null;
    }

    if ((elChanged || (scrollPropChanged && !echoedOwnScroll)) && el.scrollTop !== scrollTop) {
      const beforeWrite = el.scrollTop;
      el.scrollTop = scrollTop;
      if (el.scrollTop !== beforeWrite) {
        programmaticScrollTopRef.current = el.scrollTop;
      }
    }

    const actualOffset = el.scrollTop;
    if (actualOffset !== prevNotifiedOffsetRef.current || elChanged || countChanged || modeChanged) {
      prevNotifiedOffsetRef.current = actualOffset;
      notifyOffsetRef.current?.(actualOffset, false);
    }

    if ((elChanged || countChanged) && actualOffset !== scrollTop) {
      onScroll?.(actualOffset);
    }
  }, [allMounted, count, scrollTop, scrollElementRef, onScroll]);

  let nextIndices: number[];
  let bandStart = 0;
  let bandEnd = Math.max(0, count - 1);

  if (count <= 0) {
    nextIndices = [];
    bandEnd = -1;
  } else if (allMounted) {
    nextIndices = Array.from({ length: count }, (_, i) => i);
  } else {
    const items = virtualizer.getVirtualItems();
    let base: number[];
    if (items.length > 0) {
      base = items.map(item => item.index);
    } else {
      const startRow = Math.max(0, Math.floor(clampedScrollTop / rowHeight) - overscan);
      const visibleCount = Math.ceil(FALLBACK_VIEWPORT_HEIGHT / rowHeight) + overscan * 2;
      const endRow = Math.min(count - 1, startRow + visibleCount - 1);
      base = Array.from({ length: Math.max(0, endRow - startRow + 1) }, (_, i) => startRow + i);
    }
    bandStart = base[0] ?? 0;
    bandEnd = base[base.length - 1] ?? Math.max(0, count - 1);
    nextIndices = mergeWindowIndices(base, pinnedIndices, count);
  }

  // Preserve array reference identity across renders (especially 60 Hz ticks)
  // when the set of mounted indices did not change.
  const stableIndicesRef = useRef<readonly number[]>(nextIndices);
  if (!sameNumbers(stableIndicesRef.current, nextIndices)) {
    stableIndicesRef.current = nextIndices;
  }

  return {
    indices: stableIndicesRef.current,
    bandStart,
    bandEnd,
    allMounted,
    handleScroll,
  };
}
