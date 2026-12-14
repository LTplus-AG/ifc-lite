/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo for the panel's what-if overrides: whole-list snapshots, a
 * capped past, and a new edit clears the redo stack.
 */

import { materialKey, type Override } from '@ifc-lite/lca';

export interface OverrideHistory {
  readonly past: readonly (readonly Override[])[];
  readonly present: readonly Override[];
  readonly future: readonly (readonly Override[])[];
}

export const EMPTY_HISTORY: OverrideHistory = { past: [], present: [], future: [] };
const LIMIT = 100;

const sameMaterial = (a: string, b: string) => materialKey(a) === materialKey(b);

export function commit(history: OverrideHistory, next: readonly Override[]): OverrideHistory {
  return { past: [...history.past, history.present].slice(-LIMIT), present: next, future: [] };
}

export function undo(history: OverrideHistory): OverrideHistory {
  const previous = history.past.at(-1);
  if (!previous) return history;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redo(history: OverrideHistory): OverrideHistory {
  const [next, ...rest] = history.future;
  if (!next) return history;
  return { past: [...history.past, history.present], present: next, future: rest };
}

/** The list with `override` replacing any earlier one on the same material. */
export function withOverride(list: readonly Override[], override: Override): Override[] {
  return [...list.filter((o) => !sameMaterial(o.materialName, override.materialName)), override];
}

export function withoutOverride(list: readonly Override[], materialName: string): Override[] {
  return list.filter((o) => !sameMaterial(o.materialName, materialName));
}
