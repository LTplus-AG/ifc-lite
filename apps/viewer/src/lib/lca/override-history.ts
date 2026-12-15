/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo for the panel's what-if overrides: whole-list snapshots, a
 * capped past, and a new edit clears the redo stack. An edit that leaves the
 * list as it was is not an undo step.
 */

import type { Override } from '@ifc-lite/lca';

// The store holds this history, so it must not pull @ifc-lite/lca's runtime
// into the boot chunk: the same key as its `materialKey`, a trimmed name.
const materialKey = (name: string) => name.trim();

export interface OverrideHistory {
  readonly past: readonly (readonly Override[])[];
  readonly present: readonly Override[];
  readonly future: readonly (readonly Override[])[];
}

export const EMPTY_HISTORY: OverrideHistory = { past: [], present: [], future: [] };
const LIMIT = 100;

const sameMaterial = (a: string, b: string) => materialKey(a) === materialKey(b);
const identity = (o: Override) => `${materialKey(o.materialName)}\0${o.code}\0${o.quantityFactor ?? ''}`;

/** The same overrides, in any order: `withOverride` moves a re-applied one to the end. */
function sameList(a: readonly Override[], b: readonly Override[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a.map(identity));
  return b.every((o) => ids.has(identity(o)));
}

export function commit(history: OverrideHistory, next: readonly Override[]): OverrideHistory {
  if (sameList(history.present, next)) return history;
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

export function findOverride(list: readonly Override[], materialName: string): Override | undefined {
  return list.find((o) => sameMaterial(o.materialName, materialName));
}

/** The list with `override` replacing any earlier one on the same material. */
export function withOverride(list: readonly Override[], override: Override): Override[] {
  return [...withoutOverride(list, override.materialName), override];
}

export function withoutOverride(list: readonly Override[], materialName: string): Override[] {
  return list.filter((o) => !sameMaterial(o.materialName, materialName));
}
