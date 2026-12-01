/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A placed walk start (#12224): "Walk from a point" arms a pick on the Select
 * tool, the next click on the model records where it landed, and the Walk
 * tool starts there instead of from the current view.
 *
 * A module store like `walkStatusStore`: the click handler writes it, the
 * walk controller takes the start once, the HUD reads `armed`.
 */

import { useViewerStore } from '@/store';
import type { Vec3 } from './walkSession.js';

export interface WalkStart {
  /** The picked surface point. */
  point: Vec3;
  /** The picked surface's normal, turned to face the viewer. */
  normal: Vec3;
  /** Camera to point at pick time: the walker faces along it. */
  look: Vec3;
}

let armed = false;
let pending: WalkStart | null = null;
let stopWatchingTool: (() => void) | null = null;
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((l) => l());

function setArmed(next: boolean): void {
  if (next === armed) return;
  armed = next;
  stopWatchingTool?.();
  stopWatchingTool = null;
  // The pick lives on the Select tool: leaving it disarms.
  if (armed) {
    stopWatchingTool = useViewerStore.subscribe((state) => {
      if (state.activeTool !== 'select') setArmed(false);
    });
  }
  notify();
}

export const walkStartStore = {
  isArmed: (): boolean => armed,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * Arm the pick. Picking needs orbit and pan to find the spot, so this leaves
 * the Walk tool for Select; switching to any other tool disarms it.
 */
export function armWalkStartPick(): void {
  pending = null;
  useViewerStore.getState().setActiveTool('select');
  setArmed(true);
}

/** The ribbon button and palette row: a second press cancels the pick. */
export function toggleWalkStartPick(): void {
  if (armed) setArmed(false);
  else armWalkStartPick();
}

export function disarmWalkStartPick(): void {
  setArmed(false);
}

/** The picked spot: remember it and start walking there. */
export function startWalkAt(start: WalkStart): void {
  setArmed(false);
  pending = start;
  useViewerStore.getState().setActiveTool('walk');
  // A refused switch (the host turned Walk off) must not leave the spot for a later entry.
  if (useViewerStore.getState().activeTool !== 'walk') pending = null;
}

/** The pending placed start, once: the walk controller's first spawn takes it. */
export function takeWalkStart(): WalkStart | null {
  const start = pending;
  pending = null;
  return start;
}
