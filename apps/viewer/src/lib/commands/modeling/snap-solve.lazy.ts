/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot facade for `snap-solve.ts`: keeps wall-axis/grid snap extractors
 * (`@ifc-lite/create`, `schema-tables`, `parser-lazy`) out of `Viewport.tsx`
 * until a modeling command needs snapping.
 */

import type { SnapResult, SnapSource } from '@/lib/snap/types';
import type { CommandRuntimeState } from './runtime.js';
import type { CommandSnapInput, PointerAim, PointerModifiers } from './snap-solve.js';
import type { ModelingCommand, Workplane } from './types.js';

export type { CommandSnapInput, PointerAim, PointerModifiers };

export const NO_MODIFIERS: PointerModifiers = { shiftKey: false, altKey: false };

type SnapSolveMod = typeof import('./snap-solve.js');

let loaded: SnapSolveMod | null = null;
let pending: Promise<void> | null = null;

export function isSnapSolveLoaded(): boolean { return loaded !== null; }

export function hydrateSnapSolve(): Promise<void> {
  if (loaded) return Promise.resolve();
  pending ??= import('./snap-solve.js').then(
    (mod) => { loaded = mod; },
    (error: unknown) => { pending = null; throw error; },
  );
  return pending;
}

export function pointerAim<G>(
  command: ModelingCommand<G>,
  gesture: G,
  plane: Workplane,
  snapEnabled: boolean,
  altKey: boolean,
): PointerAim {
  if (loaded) return loaded.pointerAim(command, gesture, plane, snapEnabled, altKey);
  if (command.aimsAtRegion?.(gesture) === true) return 'region';
  if (snapEnabled && !altKey) return 'snap';
  return plane.spec.kind === 'section' || command.aimsAtElement?.(gesture) === true ? 'surface' : 'through';
}

export function modelSnapSources(modelId: string): SnapSource[] {
  if (loaded) return loaded.modelSnapSources(modelId);
  void hydrateSnapSolve().catch((error: unknown) => console.warn('[snap-solve] hydrate failed:', error));
  return [];
}

export function solveCommandSnap(
  runtime: CommandRuntimeState,
  plane: Workplane,
  input: CommandSnapInput,
): SnapResult | null {
  if (loaded) return loaded.solveCommandSnap(runtime, plane, input);
  void hydrateSnapSolve().catch((error: unknown) => console.warn('[snap-solve] hydrate failed:', error));
  const { command } = runtime;
  if (!command) return null;
  return {
    local: input.cursor,
    render: plane.localToRender([input.cursor[0], input.cursor[1], 0]),
    winner: null,
    guides: [],
    locked: false,
    modifiers: { shift: input.mods.shiftKey, alt: input.mods.altKey },
    metresPerPixel: input.metresPerPixel,
  };
}
