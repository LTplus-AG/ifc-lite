/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';

export const LOCAL_ENGINEERING_FRAME_KEY = 'local-engineering:m:z-up';

type FrameKeyResolver = (state: ViewerState) => string;

let registeredResolver: FrameKeyResolver | null = null;

/** Registered by `lib/model-placement/persistence.ts` when loaded. */
export function registerPlacementFrameKeyResolver(resolver: FrameKeyResolver): void {
  registeredResolver = resolver;
}

/**
 * Resolve the active coordinate-frame key without pulling `persistence.ts`
 * (and its georef/parser/geo dependency tree) into cold empty boot. When no
 * models are loaded, the frame key is always the local engineering frame
 * (unless an explicit realignment pin exists).
 */
export function resolvePlacementFrameKey(state: ViewerState): string {
  if (registeredResolver) return registeredResolver(state);
  if (state.modelPlacement.realignedFrameKey) return state.modelPlacement.realignedFrameKey;
  if (state.models.size === 0) return LOCAL_ENGINEERING_FRAME_KEY;
  throw new Error('Placement frame-key resolver is not loaded yet.');
}
