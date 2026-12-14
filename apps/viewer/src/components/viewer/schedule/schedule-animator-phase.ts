/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-task lifecycle phase and override colour computation for `schedule-animator`.
 */

import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { taskFinishEpoch, taskStartEpoch } from '@/store/slices/schedule-task-dates';
import type { AnimationSettings, LifecyclePhase, RGBA, TaskPaletteKey } from './schedule-animator';

/**
 * Enum values that represent "removing" work — products should be visible
 * before the task and faded/hidden after. IFC4's IfcTaskTypeEnum identifies
 * these explicitly; MOVE/RENOVATION are *not* removal by themselves.
 */
const REMOVAL_TASK_TYPES: ReadonlySet<string> = new Set([
  'DEMOLITION', 'DISMANTLE', 'REMOVAL', 'DISPOSAL',
]);

const TASK_PALETTE_KEY_LIST = [
  'ATTENDANCE', 'CONSTRUCTION', 'DEMOLITION', 'DISMANTLE',
  'DISPOSAL', 'INSTALLATION', 'LOGISTIC', 'MAINTENANCE',
  'MOVE', 'OPERATION', 'REMOVAL', 'RENOVATION',
  'USERDEFINED', 'NOTDEFINED', 'PREPARATION', 'COMPLETED',
] as const satisfies readonly TaskPaletteKey[];

/** Compile-time guard: fails if a `TaskPaletteKey` is missing from the list above. */
const TASK_PALETTE_KEYS_COMPLETE: Exclude<TaskPaletteKey, (typeof TASK_PALETTE_KEY_LIST)[number]> extends never
  ? true
  : never = true;
void TASK_PALETTE_KEYS_COMPLETE;

const TASK_PALETTE_KEYS: ReadonlySet<string> = new Set<string>(TASK_PALETTE_KEY_LIST);

/** Classic cubic ease-out, same shape used by the camera animator. */
function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/** Mirror — used by the settling-phase fade so the override dissolves. */
function easeInCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped * clamped * clamped;
}

/** The task's window from the canonical resolver (`schedule-task-dates.ts`, #6803). */
function taskWindow(task: ScheduleTaskInfo): { start: number; finish: number } | null {
  const start = taskStartEpoch(task);
  const finish = taskFinishEpoch(task);
  if (start === undefined || finish === undefined || finish < start) return null;
  return { start, finish };
}

function resolvePaletteKey(predefinedType: string | undefined): TaskPaletteKey {
  if (!predefinedType) return 'NOTDEFINED';
  const upper = predefinedType.toUpperCase();
  if (TASK_PALETTE_KEYS.has(upper)) return upper as TaskPaletteKey;
  return 'USERDEFINED';
}

function isRemovalTask(task: ScheduleTaskInfo): boolean {
  return REMOVAL_TASK_TYPES.has((task.predefinedType ?? '').toUpperCase());
}

const MS_PER_DAY = 86_400_000;

export interface PhaseResult {
  phase: LifecyclePhase;
  /** RGBA to apply (undefined = no override = render material default). */
  color?: RGBA;
  /** True if the product should be hidden instead of coloured. */
  hide: boolean;
}

export function computeTaskPhase(
  task: ScheduleTaskInfo,
  playbackTime: number,
  settings: AnimationSettings,
): PhaseResult | null {
  const win = taskWindow(task);
  if (!win) return null;
  const { start, finish } = win;
  const duration = Math.max(1, finish - start);
  const prepStart = start - settings.preparationDays * MS_PER_DAY;
  const typeKey = resolvePaletteKey(task.predefinedType);
  const typeColor = settings.palette[typeKey] ?? settings.palette.NOTDEFINED;
  const prepColor = settings.palette.PREPARATION;
  // Clamp once; 0 disables task-type painting entirely even in 'phased'.
  const intensity = Math.min(1, Math.max(0, settings.paletteIntensity));
  // Helper: palette alpha × user intensity. Kept inline rather than lifted
  // to the module scope because it closes over `typeColor[3]`.
  const paint = (alpha: number): RGBA => [
    typeColor[0], typeColor[1], typeColor[2],
    Math.min(1, Math.max(0, alpha * typeColor[3] * intensity)),
  ];

  // ── Removal-like tasks invert the lifecycle ──────────────────────────
  if (settings.animateDemolition && isRemovalTask(task)) {
    if (playbackTime < start) {
      // Before demolition starts — product exists normally.
      return { phase: 'upcoming-far', hide: false };
    }
    if (playbackTime > finish) {
      return { phase: 'removal-complete', hide: true };
    }
    const p = (playbackTime - start) / duration;
    // Fade red tint in and overall override alpha out. Intensity modulates
    // the peak — `intensity=0` means the tint is never visible (the product
    // simply disappears at `finish`).
    return { phase: 'removal-active', hide: false, color: paint(1 - easeInCubic(p)) };
  }

  // ── Standard construction lifecycle ──────────────────────────────────
  if (playbackTime < prepStart) {
    return {
      phase: 'upcoming-far',
      hide: settings.hideBeforePreparation,
    };
  }

  if (playbackTime < start) {
    if (!settings.showPreparationGhost) {
      return { phase: 'upcoming-preparation', hide: settings.hideBeforePreparation };
    }
    return { phase: 'upcoming-preparation', hide: false, color: prepColor };
  }

  if (playbackTime <= finish) {
    // colorizeByTaskType=false → phase is tracked for stats but no override;
    // paletteIntensity=0 is the same effect without changing the toggle.
    if (!settings.colorizeByTaskType || intensity === 0) {
      return { phase: 'active', hide: false };
    }
    const p = (playbackTime - start) / duration;
    if (p < settings.rampInFraction) {
      const t = p / Math.max(0.001, settings.rampInFraction);
      return {
        phase: 'active-ramp-in',
        hide: false,
        color: paint(easeOutCubic(t)),
      };
    }
    if (p > 1 - settings.fadeOutFraction) {
      const t = (p - (1 - settings.fadeOutFraction)) / Math.max(0.001, settings.fadeOutFraction);
      return {
        phase: 'active-settling',
        hide: false,
        color: paint(1 - easeInCubic(t)),
      };
    }
    return { phase: 'active', hide: false, color: paint(1) };
  }

  // After finish — material default, or an explicit "completed" tint when
  // the user wants built products visually distinguished from untaskd ones.
  if (settings.showCompletedTint) {
    const completedColor = settings.palette.COMPLETED;
    return { phase: 'complete', hide: false, color: completedColor };
  }
  return { phase: 'complete', hide: false };
}
