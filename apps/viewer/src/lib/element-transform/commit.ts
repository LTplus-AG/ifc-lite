/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Write a move or a turn of a selection inside ONE authoring transaction
 * (charter #6232, C2): the params → commit core both `element.move` and
 * `element.rotate` call, gesture-free, so a headless caller (SDK / MCP, D8)
 * can drive the same write.
 *
 * The op is given in RENDER space (what the user picked); each root is
 * written in its own storey's frame through that storey's workplane, then in
 * its parent placement's frame (`plan.ts`), through the core draft editor.
 * Placement writes and join changes publish together before viewer history,
 * mirroring and remeshing are recorded. A
 * turn about a pivot is the two together: the placement turns about its own
 * origin, and the origin swings about the pivot.
 *
 * Wall joins (B2): walls joined to a moved wall follow it. The join carrier
 * (`wall-join-carrier.ts`) runs in the same transaction after the roots are
 * written and returns the extra elements it reshaped, which are re-meshed with
 * the rest. `setTransformJoinCarrier` replaces it (tests, other join models).
 */

import type { ViewerState } from '@/store';
import { RefusalError } from '@/lib/refusal';
import type { AuthoringTransaction, CommitResult, Vec3 } from '@/lib/commands/modeling/types';
import { buildStoreyWorkplane, elementStoreyId, isWorkplane } from '@/lib/commands/modeling/workplane';
import { planElementTransform, type TransformPlan } from './plan.js';
import { transformElementsInStore, describeTransformRefusal } from '../../../../../packages/create/src/in-store/element-transform-edit.js';
import type { StoreEditor } from '@ifc-lite/mutations';
import { modelEditTarget, readModelEditTarget, recordModellingCommit } from '@/store/slices/mutation-modelling-records';
import { mirrorElementsInStore, alignElementsInStore, type ElementAlignParams, type PlanBox } from '@ifc-lite/create';
import type { Workplane } from '@/lib/commands/modeling/types';
import { carryWallJoins } from './wall-join-carrier.js';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import type { IfcDataStore } from '@ifc-lite/parser';

type Vec2 = [number, number];

export type ElementTransformOp =
  | { readonly kind: 'move'; readonly from: Vec3; readonly to: Vec3 }
  /** `angle` in radians, counter-clockwise seen from above. */
  | { readonly kind: 'rotate'; readonly pivot: Vec3; readonly angle: number };

export interface JoinCarryContext {
  readonly tx: AuthoringTransaction;
  readonly modelId: string;
  readonly plan: TransformPlan;
  readonly op: ElementTransformOp;
  readonly editor: StoreEditor;
}

/** Makes joined elements follow a move or turn; returns the ids it reshaped (to re-mesh). */
export type TransformJoinCarrier = (ctx: JoinCarryContext) => readonly number[];

let joinCarrier: TransformJoinCarrier | null = carryWallJoins;

/** Replace the wall-join follower (B2); `null` turns it off. Returns the function that restores the previous one. */
export function setTransformJoinCarrier(carrier: TransformJoinCarrier | null): () => void {
  const previous = joinCarrier;
  joinCarrier = carrier;
  return () => { joinCarrier = previous; };
}

/** Plan a transform of `selected` (model-local ids) as the store sees it now. */
export function planSelectionTransform(s: ViewerState, modelId: string, selected: readonly number[]): TransformPlan | null {
  const target = readModelEditTarget(s, modelId);
  if (!target) return null;
  return planElementTransform({ dataStore: target.dataStore, view: target.view, selected, storeyOf: (id) => elementStoreyId(s, modelId, id) });
}

export const describeRefusal = describeTransformRefusal;

const sub2 = (a: readonly number[], b: readonly number[]): Vec2 => [a[0] - b[0], a[1] - b[1]];

function storeyLocal(s: ViewerState, modelId: string, storeyId: number, cache: Map<number, (p: Vec3) => Vec2>): (p: Vec3) => Vec2 {
  let toLocal = cache.get(storeyId);
  if (!toLocal) {
    const plane = buildStoreyWorkplane(s, modelId, storeyId, 0);
    if (!isWorkplane(plane)) throw new RefusalError(plane.refused);
    toLocal = (p) => { const l = plane.renderToLocal(p); return [l[0], l[1]]; };
    cache.set(storeyId, toLocal);
  }
  return toLocal;
}

/** Collect the placement-only targets of the roots the writer actually moved. */
function placementFollow(tx: AuthoringTransaction, modelId: string, op: ElementTransformOp, store: IfcDataStore, reference?: number) {
  const ids = new Set<number>();
  return { ids, carryJoins: (plan: TransformPlan, editor: StoreEditor) => {
    const joined = joinCarrier?.({ tx, modelId, plan, op, editor }) ?? [];
    const graph = placementGraph(store, editor.getMutationView());
    for (const id of graph.dependents(plan.roots.map((root) => root.expressId))) ids.add(id);
    if (reference !== undefined && ids.has(reference)) throw new Error('The Align reference would move with a target');
    return joined;
  } };
}

/**
 * Write `op` for `selected` of `modelId` in `tx`. Throws (so the transaction
 * reverts everything) when any element cannot be moved or turned.
 */
export function commitElementTransform(
  tx: AuthoringTransaction,
  modelId: string,
  selected: readonly number[],
  op: ElementTransformOp,
): CommitResult {
  const target = modelEditTarget(tx.store, modelId);
  if (!target) throw new Error('The model has no editable IFC data.');
  const planes = new Map<number, (p: Vec3) => Vec2>();
  const follow = placementFollow(tx, modelId, op, target.dataStore);
  const result = recordModellingCommit(tx.api, modelId, editor => transformElementsInStore({
    ...target, editor, view: editor.getMutationView(), selected,
    op: op.kind === 'move' ? { kind: 'move', delta: [0, 0] } : { kind: 'rotate', pivot: [0, 0], angle: op.angle },
    storeyOf: id => elementStoreyId(tx.store, modelId, id),
    operationForStorey: storeyId => {
      const toLocal = storeyLocal(tx.store, modelId, storeyId, planes);
      return op.kind === 'move' ? { kind: 'move', delta: sub2(toLocal(op.to), toLocal(op.from)) }
        : { kind: 'rotate', pivot: toLocal(op.pivot), angle: op.angle };
    },
    carryJoins: follow.carryJoins,
  }), tx.batchId);
  return { modelId, created: [], deleted: [], remesh: [...new Set([...result.remesh, ...follow.ids])],
    ...(result.hostsChanged ? { remeshCause: 'hostsChanged' as const } : {}), select: [...selected] };
}

/** One planned batch: hosted roots travel once even when several targets are picked. */
export function commitElementAlignment(tx: AuthoringTransaction, modelId: string, params: ElementAlignParams, boxes: ReadonlyMap<number, PlanBox>, plane: Workplane): CommitResult {
  const target = modelEditTarget(tx.store, modelId);
  if (!target) throw new Error('The model has no editable IFC data.');
  const planes = new Map<number, (p: Vec3) => Vec2>();
  const origin = plane.localToRender([0, 0, 0]);
  const op: ElementTransformOp = { kind: 'move', from: origin, to: origin };
  const follow = placementFollow(tx, modelId, op, target.dataStore, params.reference);
  const result = recordModellingCommit(tx.api, modelId, editor => alignElementsInStore({ ...target, editor, view: editor.getMutationView(),
    storeyOf: id => elementStoreyId(tx.store, modelId, id),
    carryJoins: follow.carryJoins,
  }, params, boxes, (_id, storey, shift) => {
    const local = storeyLocal(tx.store, modelId, storey, planes);
    return sub2(local(plane.localToRender([shift[0], shift[1], 0])), local(origin));
  }), tx.batchId);
  return { modelId, created: [], deleted: [], remesh: [...new Set([...result.remesh, ...follow.ids])],
    ...(result.hostsChanged ? { remeshCause: 'hostsChanged' as const } : {}), select: [params.reference, ...params.targets] };
}

/** Reflect through picked render-space points in each selected storey's frame. */
export function commitElementMirror(tx: AuthoringTransaction, modelId: string, selected: readonly number[], axis: readonly [Vec3, Vec3], copy: boolean): CommitResult {
  const target = modelEditTarget(tx.store, modelId);
  if (!target) throw new Error('The model has no editable IFC data.');
  const groups = new Map<number, number[]>();
  for (const id of selected) {
    const storey = elementStoreyId(tx.store, modelId, id);
    if (storey === null) throw new Error('Mirror requires elements under a storey');
    const ids = groups.get(storey) ?? [];
    ids.push(id); groups.set(storey, ids);
  }
  const planes = new Map<number, (p: Vec3) => Vec2>();
  const mirrored = recordModellingCommit(tx.api, modelId, editor => [...groups].flatMap(([storey, ids]) => {
    const local = storeyLocal(tx.store, modelId, storey, planes);
    return mirrorElementsInStore(target.dataStore, editor, ids, { axis: [local(axis[0]), local(axis[1])], copy });
  }), tx.batchId);
  return { modelId, created: copy ? mirrored : [], deleted: [], remesh: mirrored, remeshCause: 'hostsChanged', select: mirrored };
}
