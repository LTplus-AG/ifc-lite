/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ClashElement, ClashResult } from '@ifc-lite/clash';

/**
 * Per-occurrence geometry of the last clash run's pairs, keyed by `[model, key]`.
 * Shared like the global clash result rather than per `useClash` instance, so
 * a run started from the Assistant leaves the Clash panel's focus able to
 * compute the real contact interface.
 */
export const clashElementCache: { current: Map<string, ClashElement> } = { current: new Map() };

export const clashElementIdentity = (e: Pick<ClashElement, 'model' | 'key'>): string => JSON.stringify([e.model, e.key]);

/**
 * Keep the elements that clash, in memory of their own: a gathered element can
 * share its arrays with the shown mesh, which Exploded moves in place (#14575).
 * The rest of the run is let go rather than copied.
 */
export function keepClashElements(result: ClashResult, elements: readonly ClashElement[]): void {
  const clashing = new Set<string>();
  for (const { a, b } of result.clashes) clashing.add(clashElementIdentity(a)).add(clashElementIdentity(b));
  const kept = new Map<string, ClashElement>();
  for (const element of elements) {
    const id = clashElementIdentity(element);
    if (clashing.has(id)) kept.set(id, { ...element, positions: element.positions.slice(), indices: element.indices.slice() });
  }
  clashElementCache.current = kept;
}
