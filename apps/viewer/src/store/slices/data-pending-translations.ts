/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DataSlice } from './dataSlice.js';

type Queues = Pick<DataSlice, 'pendingMeshTranslations' | 'pendingElementMoves'>;
/** With nothing left to draw, the scene holds the lifts that are recorded. */
type Dropped = Queues & Partial<Pick<DataSlice, 'levelOffsetsBeforePending'>>;
type Delta = [number, number, number];
/**
 * The edit a queued translation shows: which model it is in, and the move in that model's own axes. `wait` keeps the
 * mark of a queued move that is only queued along other axes.
 */
export interface ElementEdit { modelId: string; move: readonly [number, number, number]; wait?: object }

/**
 * Accumulate deltas across calls: a single drag frame may bump translateEntity
 * many times before the streaming hook drains, and the renderer sees one
 * combined translation per entity. With `edit` they also count as moves of
 * that model's elements.
 */
export function queueTranslationsPatch(state: Queues, updates: ReadonlyMap<number, Delta>, edit?: ElementEdit): Partial<Queues> {
  const merged = new Map(state.pendingMeshTranslations ?? []);
  for (const [id, delta] of updates) merged.set(id, sum(merged.get(id), delta));
  if (!edit) return { pendingMeshTranslations: merged };
  const moves = new Map(state.pendingElementMoves ?? []);
  for (const [id, delta] of updates) {
    const queued = moves.get(id);
    moves.set(id, { modelId: edit.modelId, delta: sum(queued?.delta, delta), inModel: sum(queued?.inModel, edit.move), wait: queued?.wait ?? edit.wait ?? {} });
  }
  return { pendingMeshTranslations: merged, pendingElementMoves: moves };
}

/** Take the moves of these elements out of both queues; an Exploded lift of the same element stays. */
export function dropElementMovesPatch(state: Queues, ids: Iterable<number>): Dropped {
  const queue = new Map(state.pendingMeshTranslations ?? []), moves = new Map(state.pendingElementMoves ?? []);
  for (const id of ids) {
    const queued = queue.get(id), move = moves.get(id)?.delta;
    moves.delete(id);
    if (!queued || !move) continue;
    const rest = sum(queued, [-move[0], -move[1], -move[2]]);
    // Below a nanometre it is the rounding of the sum, not a lift.
    if (Math.hypot(...rest) < 1e-9) queue.delete(id); else queue.set(id, rest);
  }
  return { pendingMeshTranslations: queue.size > 0 ? queue : null, pendingElementMoves: moves.size > 0 ? moves : null,
    ...(queue.size > 0 ? {} : { levelOffsetsBeforePending: null }) };
}

const sum = (a: Delta | undefined, b: ElementEdit['move']): Delta => a ? [a[0] + b[0], a[1] + b[1], a[2] + b[2]] : [...b];
