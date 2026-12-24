/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DataSlice } from './dataSlice.js';

type Queues = Pick<DataSlice, 'pendingMeshTranslations' | 'pendingElementMoves'>;
type Delta = [number, number, number];

/**
 * Accumulate deltas across calls: a single drag frame may bump translateEntity
 * many times before the streaming hook drains, and the renderer sees one
 * combined translation per entity. With `editedIn` they also count as moves of
 * that model's elements.
 */
export function queueTranslationsPatch(state: Queues, updates: ReadonlyMap<number, Delta>, editedIn?: string): Partial<Queues> {
  const merged = new Map(state.pendingMeshTranslations ?? []);
  for (const [id, delta] of updates) merged.set(id, sum(merged.get(id), delta));
  if (editedIn === undefined) return { pendingMeshTranslations: merged };
  const moves = new Map(state.pendingElementMoves ?? []);
  for (const [id, delta] of updates) moves.set(id, { modelId: editedIn, delta: sum(moves.get(id)?.delta, delta) });
  return { pendingMeshTranslations: merged, pendingElementMoves: moves };
}

/** Take the moves of these elements out of both queues; an Exploded lift of the same element stays. */
export function dropElementMovesPatch(state: Queues, ids: Iterable<number>): Queues {
  const queue = new Map(state.pendingMeshTranslations ?? []), moves = new Map(state.pendingElementMoves ?? []);
  for (const id of ids) {
    const queued = queue.get(id), move = moves.get(id)?.delta;
    moves.delete(id);
    if (!queued || !move) continue;
    const rest = sum(queued, [-move[0], -move[1], -move[2]]);
    // Below a nanometre it is the rounding of the sum, not a lift.
    if (Math.hypot(...rest) < 1e-9) queue.delete(id); else queue.set(id, rest);
  }
  return { pendingMeshTranslations: queue.size > 0 ? queue : null, pendingElementMoves: moves.size > 0 ? moves : null };
}

const sum = (a: Delta | undefined, b: Delta): Delta => a ? [a[0] + b[0], a[1] + b[1], a[2] + b[2]] : [...b];
