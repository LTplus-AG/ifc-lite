/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure copy-clipboard state and selection reader, free of `@ifc-lite/create`
 * and authoring write imports so boot-time keyboard wiring stays lightweight.
 */

import type { Refused } from '@/lib/refusal';
import type { ViewerState } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import type { Vec3 } from './types.js';

export interface CopyClipboard {
  readonly modelId: string;
  /** Model-local ids; the openings, doors and windows of a copied host ride with it. */
  readonly ids: readonly number[];
  /** The first element's placement origin on its storey, metres: the paste's grip. */
  readonly base: Vec3;
}

export type CopyVerdict = { ok: true; count: number } | Refused | { ok: false; reason: null };
export type CopySelectionRunner = (s: ViewerState, modelId: string, selectedIds?: readonly number[]) => CopyVerdict;

let clipboard: CopyClipboard | null = null;
let copyRunner: CopySelectionRunner | null = null;
const listeners = new Set<() => void>();

export function subscribeCopyClipboard(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notifyClipboard(): void { for (const listener of listeners) listener(); }

export function readCopyClipboard(): CopyClipboard | null { return clipboard; }

export function writeCopyClipboard(next: CopyClipboard): void {
  clipboard = next;
  notifyClipboard();
}

/** Forget the copy buffer (a model unload, tests). */
export function clearCopyClipboard(): void {
  clipboard = null;
  notifyClipboard();
}

export function registerCopySelectionRunner(runner: CopySelectionRunner): void { copyRunner = runner; }
export function getCopySelectionRunner(): CopySelectionRunner | null { return copyRunner; }

/**
 * The selected elements, as the viewer's other selection readers take them
 * (`hideSelection`): the multi-selection when there is one, else the plain
 * click's element. Model-local ids of the first one's model, that one first.
 */
export function selectedElements(s: ViewerState): { modelId: string; ids: number[] } | null {
  const globalIds = s.selectedEntityIds.size > 0 ? [...s.selectedEntityIds] : s.selectedEntityId === null ? [] : [s.selectedEntityId];
  if (s.selectedEntityId !== null && globalIds.includes(s.selectedEntityId)) {
    globalIds.splice(globalIds.indexOf(s.selectedEntityId), 1);
    globalIds.unshift(s.selectedEntityId);
  }
  if (globalIds.length === 0) return null;
  const refs = globalIds.map(resolveEntityRef);
  const modelId = refs[0].modelId;
  if (!s.models.has(modelId)) return null;
  return { modelId, ids: [...new Set(refs.filter((r) => r.modelId === modelId).map((r) => r.expressId))] };
}
