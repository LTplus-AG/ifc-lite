/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ALIGN_MODES, alignMoves, alignShift, type AlignMode, type PlanBox } from './align-boxes.js';
import { expandAffectedSet } from '@ifc-lite/export';
import { readWallJoinRels } from './wall-join-read.js';
import { effectiveStoreyId } from './edit/effective-storey.js';
import { planPlacementTransform } from './element-transform-plan.js';
import { placementGraph } from './edit/placement-graph.js';
import { transformElementsInStore, type ElementTransformInput, type ElementTransformResult } from './element-transform-edit.js';

export interface ElementAlignParams {
  readonly reference: number;
  readonly targets: readonly number[];
  readonly mode: AlignMode;
}

/** Bounds come from actual native/displayed meshes in one storey workplane.
 * The host owns the atomic transaction, renderer hooks and history record. */
export function alignElementsInStore(
  input: Omit<ElementTransformInput, 'selected' | 'op' | 'translationForElement'>,
  params: ElementAlignParams,
  boxes: ReadonlyMap<number, PlanBox>,
  toStoreyDelta?: (expressId: number, storeyId: number, shift: [number, number]) => [number, number],
): ElementTransformResult {
  alignmentStoreyInStore(input, params);
  for (const id of [params.reference, ...params.targets]) {
    const box = boxes.get(id);
    if (!box || ![...box.min, ...box.max, box.z0, box.z1].every(Number.isFinite)
      || box.min[0] > box.max[0] || box.min[1] > box.max[1] || box.z0 > box.z1) throw new Error(`Align requires current native geometry for #${id}`);
  }
  const plan = planPlacementTransform({ ...input, selected: params.targets, storeyOf: input.storeyOf ?? (id => effectiveStoreyId(input.dataStore, input.view, id) ?? null) }, () => 'move');
  // A selected host governs dependants below its placement: aligning the
  // child independently would move its cut twice or detach it from the host.
  const moves = alignMoves({ ...params, carried: plan.carried, boxes });
  if (moves.length === 0) throw new Error('The targets are already aligned');
  const selected = moves.map(move => move.id);
  const moving = new Set(selected);
  const shifts = new Map<number, [number, number]>();
  const movingAffected = new Set<number>();
  const carried = new Set(plan.carried);
  // Stationary selected roots still constrain joined endpoints; only actual
  // movers can carry the reference away. Keep those two policies distinct.
  const requested = params.targets.filter(id => !carried.has(id)).map<{ id: number; shift: [number, number] }>(id => {
    const [u, v] = alignShift(params.mode, boxes.get(params.reference)!, boxes.get(id)!);
    return { id, shift: [u, v] };
  });
  const graph = placementGraph(input.dataStore, input.view);
  for (const move of requested) {
    // A wall below an assembly carries its opening even when a separately
    // targeted door also brings that opening into the plan (#14992).
    const below = graph.dependents([move.id], { includeSharedPlacement: false });
    for (const id of expandAffectedSet(input.dataStore, input.view, [move.id, ...below], 'hostsChanged')) {
      if (moving.has(move.id)) movingAffected.add(id);
      if (id === params.reference && movingAffected.has(id)) throw new Error('The Align reference would move with a target');
      const prior = shifts.get(id);
      if (prior && Math.hypot(prior[0] - move.shift[0], prior[1] - move.shift[1]) > 1e-4) throw new Error('Hosted Align targets require incompatible translations');
      shifts.set(id, move.shift);
    }
    shifts.set(move.id, move.shift);
  }
  if (graph.dependents(movingAffected).has(params.reference)) {
    throw new Error('The Align reference would move with a target');
  }
  const joinedEnds = new Map<string, [number, number]>();
  for (const rel of readWallJoinRels(input.dataStore, input.view)) {
    const a = shifts.get(rel.relatingId), b = shifts.get(rel.relatedId);
    if ((a && movingAffected.has(rel.relatingId) && rel.relatedId === params.reference)
      || (b && movingAffected.has(rel.relatedId) && rel.relatingId === params.reference)) throw new Error('The Align reference is joined to a target');
    if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-4) throw new Error('Joined Align targets require incompatible translations');
    const delta = a ?? b;
    const connection = a ? rel.relatedConnection : rel.relatingConnection;
    if (delta && !(a && b) && connection !== 'ATPATH') {
      const key = `${a ? rel.relatedId : rel.relatingId}:${connection}`, prior = joinedEnds.get(key);
      if (prior && Math.hypot(prior[0] - delta[0], prior[1] - delta[1]) > 1e-4) throw new Error('Align targets require incompatible translations at a shared joined endpoint');
      joinedEnds.set(key, delta);
    }
  }
  return transformElementsInStore({ ...input, selected, op: { kind: 'move', delta: [0, 0] },
    translationForElement: (id, storeyId) => {
      const shift = shifts.get(id);
      if (!shift) throw new Error(`Align has no planned translation for #${id}`);
      return toStoreyDelta?.(id, storeyId, shift) ?? shift;
    },
  });
}

/** Shared preflight before expensive native geometry preparation. */
export function alignmentStoreyInStore(input: Pick<ElementTransformInput, 'dataStore' | 'view'>, params: ElementAlignParams): number {
  if (!ALIGN_MODES.includes(params.mode)) throw new Error('Unsupported Align mode');
  if (!Number.isSafeInteger(params.reference) || params.reference <= 0 || params.targets.length === 0 || params.targets.length > 10000
    || params.targets.some(id => !Number.isSafeInteger(id) || id <= 0 || id === params.reference)
    || new Set(params.targets).size !== params.targets.length) throw new Error('Align requires a reference and 1..10000 distinct targets');
  const storey = effectiveStoreyId(input.dataStore, input.view, params.reference);
  if (storey === undefined || params.targets.some(id => effectiveStoreyId(input.dataStore, input.view, id) !== storey)) {
    throw new Error('Align reference and targets must belong to one live storey');
  }
  return storey;
}
