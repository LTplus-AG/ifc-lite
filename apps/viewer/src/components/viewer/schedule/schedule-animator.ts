/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schedule animator — compute per-product RGBA overrides for the current
 * playback time.
 *
 * Professional 4D tools (Synchro / Navisworks Timeliner / Fuzor) classify
 * each product into a *lifecycle phase* relative to its controlling task and
 * paint it according to (a) the task's PredefinedType and (b) the phase:
 *
 *     upcoming      — task hasn't started yet (optionally outside a
 *                     "look-ahead" window: hidden. Inside the window: ghost)
 *     preparation   — within `preparationDays` before start: ghost-blue
 *                     @ ~25 % opacity; signals imminent work
 *     ramp-in       — first `rampInFraction` of the task window: opacity
 *                     animates 0 → 1 (ease-out), painted in type-colour
 *     active        — middle of the task: solid task-type colour
 *     settling      — last `fadeOutFraction` of the window: type-colour
 *                     fades toward full transparency of *the override* (so
 *                     the real material shows through), not the product
 *     complete      — task finished: no override (material default)
 *
 * Demolition-like tasks (DEMOLITION / DISMANTLE / REMOVAL / DISPOSAL) invert
 * the lifecycle — the product exists normally before the task, fades out
 * with a red tint during the window, and is hidden afterwards.
 *
 * This module is pure. It reads a `ScheduleExtraction` + a time + settings
 * and returns a Map<expressId, RGBA> plus a hidden set. The caller wires the
 * Map into `pendingColorUpdates` and the hidden set into the visibility
 * layer.
 */

import { taskProductExpressIds, type ScheduleExtraction } from '@ifc-lite/parser';
import { computeTaskPhase, type PhaseResult } from './schedule-animator-phase';
import {
  DEFAULT_ANIMATION_SETTINGS,
  DEFAULT_PALETTE,
  type AnimationSettings,
  type LifecyclePhase,
  type RGBA,
  type TaskPalette,
  type TaskPaletteKey,
} from './animation-settings';

export {
  DEFAULT_ANIMATION_SETTINGS,
  DEFAULT_PALETTE,
  type AnimationSettings,
  type LifecyclePhase,
  type RGBA,
  type TaskPalette,
  type TaskPaletteKey,
};

export interface AnimationFrame {
  /** Per-expressId RGBA overrides for `scene.setColorOverrides`. */
  colorOverrides: Map<number, RGBA>;
  /** Products that should be *fully hidden* for this frame (upcoming-far). */
  hiddenIds: Set<number>;
  /** Human-readable per-phase counts for a debug / UI readout. */
  stats: Record<LifecyclePhase, number>;
}

// ─────────────────────────────────────────────────────────────────────────
// Public — computeAnimationFrame
// ─────────────────────────────────────────────────────────────────────────

/**
 * Compute a frame of animation for the given playback time.
 *
 * Products with multiple controlling tasks take the *most-relevant* one:
 * an active/ramp/settling task wins over preparation, which wins over
 * upcoming-far, which wins over complete. Removal tasks are always
 * preferred over construction tasks (their span dominates the product's
 * visual state).
 */
export function computeAnimationFrame(
  data: ScheduleExtraction | null,
  playbackTime: number,
  settings: AnimationSettings,
  scheduleGlobalId?: string | null,
  /**
   * Universe of product expressIds in the model(s). When
   * `settings.hideUntaskedProducts` is true, every id in this iterable that
   * isn't covered by any in-scope task is added to `hiddenIds` so the caller
   * doesn't render material-default for coverage gaps. Leave undefined when
   * the caller already handles untasked products separately — the animator
   * falls back to task-only hiding.
   */
  allProductIds?: Iterable<number>,
): AnimationFrame {
  const colorOverrides = new Map<number, RGBA>();
  const hiddenIds = new Set<number>();
  const stats: Record<LifecyclePhase, number> = {
    'upcoming-far': 0,
    'upcoming-preparation': 0,
    'active-ramp-in': 0,
    'active': 0,
    'active-settling': 0,
    'complete': 0,
    'removal-active': 0,
    'removal-complete': 0,
  };

  if (!data || data.tasks.length === 0) {
    return { colorOverrides, hiddenIds, stats };
  }

  /** Phase priority used to pick the "winning" task for a product. */
  const phasePriority: Record<LifecyclePhase, number> = {
    'removal-active': 90,
    'removal-complete': 80,
    'active-ramp-in': 70,
    'active-settling': 65,
    'active': 60,
    'upcoming-preparation': 40,
    'upcoming-far': 20,
    'complete': 10,
  };

  // Two-layer separation: *timing* (hiddenIds) is always emitted so
  // minimal-mode still removes demolished products and hides upcoming
  // ones. *Colour overlays* only emit when at least one colour-overlay
  // feature is enabled — the "minimal" preset in the popover simply
  // leaves all three flags off.
  const emitColours =
    settings.colorizeByTaskType
    || settings.showPreparationGhost
    || settings.showCompletedTint;

  /** Per-product chosen phase so we resolve multi-task conflicts. */
  const chosenByProduct = new Map<number, PhaseResult>();

  for (const task of data.tasks) {
    if (scheduleGlobalId
        && task.controllingScheduleGlobalIds.length > 0
        && !task.controllingScheduleGlobalIds.includes(scheduleGlobalId)) {
      continue;
    }
    const productIds = taskProductExpressIds(task);
    const phase = productIds.length > 0 ? computeTaskPhase(task, playbackTime, settings) : null;
    if (!phase) continue;

    for (const id of productIds) {
      const existing = chosenByProduct.get(id);
      if (!existing || phasePriority[phase.phase] > phasePriority[existing.phase]) {
        chosenByProduct.set(id, phase);
      }
    }
  }

  for (const [id, result] of chosenByProduct) {
    stats[result.phase] += 1;
    if (result.hide) {
      hiddenIds.add(id);
      continue;
    }
    if (emitColours && result.color) {
      colorOverrides.set(id, result.color);
    }
  }

  // Untasked-product hide: anything in the model universe that no in-scope
  // task touched is treated as "not yet built" during animation. Without
  // this, partial schedule coverage leaves the unscheduled portion of the
  // model rendering as material default — which for bare concrete IFC reads
  // as pure white and dominates the viewport. `chosenByProduct` is our
  // tasked-set for the current filter; everything else gets hidden.
  if (settings.hideUntaskedProducts && allProductIds) {
    for (const id of allProductIds) {
      if (!chosenByProduct.has(id)) hiddenIds.add(id);
    }
  }

  return { colorOverrides, hiddenIds, stats };
}
