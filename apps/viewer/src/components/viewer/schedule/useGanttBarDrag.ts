/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * useGanttBarDrag — direct-manipulation for task bars.
 *
 * Three drag modes:
 *   • `shift` (body) — moves start+finish together, duration unchanged.
 *   • `resize-start` (left edge) — anchors finish, updates start (and
 *     therefore duration).
 *   • `resize-finish` (right edge) — anchors start, updates finish
 *     (and therefore duration).
 *
 * Snaps the live-dragged delta to a scale-appropriate unit (hour /
 * day / week) unless the user holds Shift. Pointer capture keeps the
 * drag alive outside the SVG. Esc aborts and restores the task to
 * pre-drag state via `abortScheduleTransaction`.
 *
 * Transaction semantics: one `beginScheduleTransaction` at pointerdown
 * means a 60-frame drag lands in the undo stack as ONE entry. End /
 * abort close the window so the next edit opens a new entry.
 *
 * Playback: if the user was animating, we pause at drag start so the
 * animator's hidden-id recompute doesn't fight the live `updateTaskTime`
 * calls, then resume on successful release. Aborts don't resume (Esc
 * is a rollback of everything the user did, including any implicit
 * state changes).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useViewerStore } from '@/store';
import { taskStartEpoch, taskFinishEpoch } from '@/store/slices/schedule-task-dates';
import { msToIsoDuration, toIsoUtc } from '@/store/slices/schedule-edit-helpers';
import type { GanttTimeScale, ScheduleTimeRange } from '@/store';
import { KEYBOARD_PRIORITY, registerKeyboardCommand } from '@/lib/commands/dispatcher';

export type BarDragMode = 'shift' | 'resize-start' | 'resize-finish';

/** Snap granularity per timeline scale, in milliseconds. */
const SNAP_MS_BY_SCALE: Record<GanttTimeScale, number> = {
  hour: 15 * 60 * 1000,              // 15 minutes
  day: 60 * 60 * 1000,               //  1 hour
  week: 24 * 60 * 60 * 1000,         //  1 day
  month: 24 * 60 * 60 * 1000,        //  1 day
  year: 7 * 24 * 60 * 60 * 1000,     //  1 week
};

/** Snap `ms` to the nearest multiple of `unit`. `ms` is a delta, not an epoch.
 *
 *  Normalises negative zero to +0 — `Math.round(-0.4) === -0`, and -0 * X
 *  stays -0 in JS, which then surfaces as a weird `-PT0S` duration in
 *  downstream serialisers. The `|| 0` falls through for exact zero and
 *  is a no-op for any finite non-zero result. */
export function snapDeltaMs(deltaMs: number, unit: number): number {
  if (unit <= 0) return deltaMs;
  return (Math.round(deltaMs / unit) * unit) || 0;
}

/** Pixels per millisecond from the timeline's width and time span. */
export function pxPerMs(pixelWidth: number, range: ScheduleTimeRange): number {
  const span = range.end - range.start;
  if (span <= 0 || pixelWidth <= 0) return 0;
  return pixelWidth / span;
}

interface DragSession {
  taskGlobalId: string;
  mode: BarDragMode;
  /** Pointer screen-X where the drag started. */
  startClientX: number;
  /** Pixel-to-ms conversion captured at pointerdown — stays stable for the
   *  whole drag even if the viewport resizes mid-drag (user would expect
   *  the dragged bar to track the cursor, not re-scale). */
  pxPerMs: number;
  /** Original times so abort / resize anchors are authoritative. */
  originalStartMs: number;
  originalFinishMs: number;
  /** Resume playback on release if it was on at begin. */
  resumePlayback: boolean;
  /** Live preview values so the floating tooltip can render without a
   *  store round-trip on every mousemove frame. */
  liveStartMs: number;
  liveFinishMs: number;
}

export interface BarDragLive {
  /** globalId of the task currently being dragged, or null if none. */
  taskGlobalId: string | null;
  mode: BarDragMode | null;
  liveStartMs: number;
  liveFinishMs: number;
}

export interface UseGanttBarDragOptions {
  range: ScheduleTimeRange | null;
  pixelWidth: number;
  scale: GanttTimeScale;
}

export interface UseGanttBarDragResult {
  /** Call on pointerdown on a bar or its edge hit-zone. */
  onPointerDown: (
    e: React.PointerEvent<SVGElement>,
    taskGlobalId: string,
    mode: BarDragMode,
  ) => void;
  /** Live drag state — render the floating tooltip from this. */
  live: BarDragLive;
}

export function useGanttBarDrag(opts: UseGanttBarDragOptions): UseGanttBarDragResult {
  const { range, pixelWidth, scale } = opts;
  const sessionRef = useRef<DragSession | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    detachListenersRef.current?.();
    detachListenersRef.current = null;
    if (sessionRef.current) {
      useViewerStore.getState().abortScheduleTransaction();
      sessionRef.current = null;
    }
  }, []);
  const [live, setLive] = useState<BarDragLive>({
    taskGlobalId: null, mode: null, liveStartMs: 0, liveFinishMs: 0,
  });

  const endDrag = useCallback((commit: boolean) => {
    const sess = sessionRef.current;
    if (!sess) return;
    const store = useViewerStore.getState();
    if (commit) {
      const unchanged = sess.liveStartMs === sess.originalStartMs
        && sess.liveFinishMs === sess.originalFinishMs;
      if (unchanged) {
        store.abortScheduleTransaction();
      } else {
        store.endScheduleTransaction();
      }
      if (sess.resumePlayback) store.playSchedule();
    } else {
      store.abortScheduleTransaction();
      // Abort is a full rollback; don't resume playback even if it was
      // on at begin — user may have hit Esc specifically because the
      // animation was running and they wanted to stop editing.
    }
    sessionRef.current = null;
    setLive({ taskGlobalId: null, mode: null, liveStartMs: 0, liveFinishMs: 0 });
  }, []);

  // Global handlers — attached once per session on pointerdown,
  // detached on up / cancel / esc. Using window-level handlers (not
  // React's pointermove on the svg) means a drag that exits the
  // timeline bounds still tracks the cursor.
  const onPointerMove = useCallback((e: PointerEvent) => {
    const sess = sessionRef.current;
    if (!sess) return;
    const rawDelta = (e.clientX - sess.startClientX) / (sess.pxPerMs || 1);
    // Shift disables snap for precise placement.
    const unit = e.shiftKey ? 1 : (SNAP_MS_BY_SCALE[scale] ?? 60_000);
    const snapped = snapDeltaMs(rawDelta, unit);

    let liveStart = sess.originalStartMs;
    let liveFinish = sess.originalFinishMs;
    switch (sess.mode) {
      case 'shift':
        liveStart = sess.originalStartMs + snapped;
        liveFinish = sess.originalFinishMs + snapped;
        break;
      case 'resize-start':
        liveStart = sess.originalStartMs + snapped;
        // Guard: start can't cross finish. Clamp to finish - 1 snap unit.
        if (liveStart >= sess.originalFinishMs) {
          liveStart = sess.originalFinishMs - unit;
        }
        break;
      case 'resize-finish':
        liveFinish = sess.originalFinishMs + snapped;
        if (liveFinish <= sess.originalStartMs) {
          liveFinish = sess.originalStartMs + unit;
        }
        break;
    }

    if (liveStart === sess.liveStartMs && liveFinish === sess.liveFinishMs) return;

    // A bar dragged outside years 0000-9999 stays where it last fit (#13128).
    const startIso = toIsoUtc(liveStart);
    const finishIso = toIsoUtc(liveFinish);
    if (startIso === undefined || finishIso === undefined) return;

    sess.liveStartMs = liveStart;
    sess.liveFinishMs = liveFinish;

    // Commit to the store — the transaction open at begin means this
    // fires 60 times a second but lands as ONE undo entry.
    const store = useViewerStore.getState();
    store.updateTaskTime(sess.taskGlobalId, {
      scheduleStart: startIso,
      scheduleFinish: finishIso,
      scheduleDuration: msToIsoDuration(liveFinish - liveStart),
    });

    setLive({
      taskGlobalId: sess.taskGlobalId,
      mode: sess.mode,
      liveStartMs: liveStart,
      liveFinishMs: liveFinish,
    });
  }, [scale]);

  const onPointerDown = useCallback((
    e: React.PointerEvent<SVGElement>,
    taskGlobalId: string,
    mode: BarDragMode,
  ) => {
    if (!range || pixelWidth <= 0) return;
    // Only primary button — avoid right-click hijack.
    if (e.button !== 0) return;
    const store = useViewerStore.getState();
    const task = store.scheduleData?.tasks.find(t => t.globalId === taskGlobalId);
    if (!task) return;
    // The bar's drawn window (#6803), so early-only or actual-only tasks drag too;
    // the drop writes ScheduleStart/ScheduleFinish, making the window planned.
    const origStart = taskStartEpoch(task);
    const origFinish = taskFinishEpoch(task);
    if (origStart === undefined || origFinish === undefined) return;
    // Don't try to resize a zero-width bar: shift-only instead. Also
    // milestones should never hit this path (caller gates them out) but
    // we defend anyway.
    if (origFinish <= origStart && mode !== 'shift') return;

    e.stopPropagation();
    e.preventDefault();

    const ratio = pxPerMs(pixelWidth, range);
    const resumePlayback = store.playbackIsPlaying;
    if (resumePlayback) store.pauseSchedule();

    // Open a single undo transaction for the whole gesture.
    const label =
      mode === 'shift' ? 'Drag task'
      : mode === 'resize-start' ? 'Resize task start'
      : 'Resize task finish';
    store.beginScheduleTransaction(label);

    sessionRef.current = {
      taskGlobalId,
      mode,
      startClientX: e.clientX,
      pxPerMs: ratio,
      originalStartMs: origStart,
      originalFinishMs: origFinish,
      resumePlayback,
      liveStartMs: origStart,
      liveFinishMs: origFinish,
    };

    detachListenersRef.current?.();
    let removeCancel: (() => void) | null = null;
    const detach = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      removeCancel?.();
      removeCancel = null;
      if (detachListenersRef.current === detach) {
        detachListenersRef.current = null;
      }
    };
    const handlePointerUp = () => {
      detach();
      endDrag(true);
    };
    const handlePointerCancel = () => {
      detach();
      endDrag(false);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    removeCancel = registerKeyboardCommand('schedule.cancelDrag', () => {
      detach();
      endDrag(false);
    }, { allowInTextEntry: true, ignoreModifiers: true, priority: KEYBOARD_PRIORITY.pointerDrag });
    detachListenersRef.current = detach;

    setLive({
      taskGlobalId, mode,
      liveStartMs: origStart, liveFinishMs: origFinish,
    });
  }, [range, pixelWidth, onPointerMove, endDrag]);

  return { onPointerDown, live };
}
