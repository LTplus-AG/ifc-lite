/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scroll position and the rows to draw of one Gantt pane (#15259). The task
 * tree and the timeline share one `scrollTop`, kept by the panel. In a large
 * schedule each pane draws only the rows that can be in view. All rows have the
 * same height, so the position alone says which ones.
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject, type UIEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ScheduleSequenceInfo } from '@ifc-lite/parser';

/**
 * Up to this many rows every row is drawn. The browser's own search finds only
 * drawn rows, so this is a product decision, not the point where the gain starts.
 */
export const GANTT_DRAW_ALL_ROWS = 500;
/** Rows drawn above and below, for a scroll that is painted before the page can react. */
const OVERSCAN = 8;

interface GanttRowWindowOptions {
  count: number;
  rowHeight: number;
  paneRef: RefObject<HTMLDivElement | null>;
  scrollTop: number;
  onScroll: (scrollTop: number) => void;
  /** Rows of a large schedule that stay drawn outside the view. */
  pinned: readonly number[];
}

export interface GanttRowWindow {
  /** The rows to draw, in order. */
  indices: readonly number[];
  /** First and last row of the drawn part, without the pinned rows. */
  first: number;
  last: number;
  handleScroll: (event: UIEvent<HTMLDivElement>) => void;
}

export function useGanttRowWindow({ count, rowHeight, paneRef, scrollTop, onScroll, pinned }: GanttRowWindowOptions): GanttRowWindow {
  const large = count > GANTT_DRAW_ALL_ROWS;
  const printing = useRef(false);

  // The pane can be in a window of its own, with its own size and its own print.
  const viewOf = useCallback(() => paneRef.current?.ownerDocument.defaultView ?? window, [paneRef]);
  const subscribe = useCallback((notify: () => void) => {
    if (!large) return () => {};
    const view = viewOf();
    const media = view.matchMedia('print');
    // Every row has to be drawn before the handler returns: then the browser takes its picture.
    const print = (on: boolean) => { printing.current = on; flushSync(notify); };
    const onBefore = () => print(true), onAfter = () => print(false);
    const onMedia = (event: MediaQueryListEvent) => print(event.matches);
    view.addEventListener('beforeprint', onBefore);
    view.addEventListener('afterprint', onAfter);
    media.addEventListener('change', onMedia);
    view.addEventListener('resize', notify);
    return () => {
      printing.current = false;
      view.removeEventListener('beforeprint', onBefore);
      view.removeEventListener('afterprint', onAfter);
      media.removeEventListener('change', onMedia);
      view.removeEventListener('resize', notify);
    };
  }, [large, viewOf]);
  // No pane is higher than its window, so the window's height is enough and never too late.
  const height = useSyncExternalStore(subscribe, () => {
    if (!large || printing.current) return Infinity;
    const view = viewOf();
    return Math.max(view.innerHeight, view.document.documentElement.clientHeight);
  });

  const first = height === Infinity ? 0 : Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(count - 1, first + Math.ceil(height / rowHeight) + 2 * OVERSCAN);
  const indices = useMemo(() => {
    const drawn = new Set<number>();
    for (let i = first; i <= last; i++) drawn.add(i);
    if (last - first + 1 >= count) return [...drawn];
    for (const i of pinned) if (i >= 0 && i < count) drawn.add(i);
    return [...drawn].sort((a, b) => a - b);
  }, [first, last, count, pinned]);

  // Where this pane was put to follow the other one. Its scroll event for that is no
  // input: at the end it would pull the longer pane back to the shorter one's end.
  const followed = useRef<number | null>(null);
  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop;
    if (large && top === followed.current) return;
    followed.current = null;
    // Draw the new rows in this frame, not in the next one.
    if (large) flushSync(() => onScroll(top));
    else onScroll(top);
  }, [large, onScroll]);

  // The other pane was scrolled: follow it.
  useLayoutEffect(() => {
    const el = paneRef.current;
    if (!el || el.scrollTop === scrollTop) return;
    el.scrollTop = scrollTop;
    followed.current = el.scrollTop;
  }, [paneRef, scrollTop]);

  // A pane that is too short for `scrollTop` stays where it can, for example after its
  // tasks were collapsed. The rows are drawn for `scrollTop`, so it has to become the
  // real position, or the view is empty. A few pixels are covered by the overscan: the
  // panes differ by a scrollbar at the end, and that is as it should be.
  useLayoutEffect(() => {
    const el = paneRef.current;
    if (large && el && Math.abs(el.scrollTop - scrollTop) > (OVERSCAN / 2) * rowHeight) onScroll(el.scrollTop);
  }, [paneRef, large, count, rowHeight, scrollTop, onScroll]);

  return { indices, first, last, handleScroll };
}

/** The dependency arrows that touch or cross the rows from `first` to `last`. */
export function sequencesInView(
  sequences: ScheduleSequenceInfo[], rowOf: ReadonlyMap<string, number>, first: number, last: number,
): ScheduleSequenceInfo[] {
  if (last - first + 1 >= rowOf.size) return sequences;
  return sequences.filter(({ relatingTaskGlobalId, relatedTaskGlobalId }) => {
    const from = rowOf.get(relatingTaskGlobalId), to = rowOf.get(relatedTaskGlobalId);
    return from !== undefined && to !== undefined && Math.max(from, to) >= first && Math.min(from, to) <= last;
  });
}
