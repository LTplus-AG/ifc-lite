/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchored builders for `IfcStructuralPointAction` and
 * `IfcStructuralLinearAction` — the two `IfcStructuralActivity` subtypes
 * task S.1 asks for (#5167).
 *
 * Schema targeted: IFC4 (IFC4_ADD2_TC1.exp), verified against the generated
 * IFC4 registry's `allAttributes`:
 *   `IfcStructuralPointAction`: `GlobalId, OwnerHistory?, Name?,
 *    Description?, ObjectType?, ObjectPlacement?, Representation?,
 *    AppliedLoad, GlobalOrLocal, DestabilizingLoad?`
 *   `IfcStructuralLinearAction`: the same seven inherited attributes plus
 *    `ProjectedOrTrue?, PredefinedType` (from `IfcStructuralCurveAction`).
 *   `AppliedLoad`/`GlobalOrLocal` are MANDATORY on `IfcStructuralActivity`
 *   (no `?` in the registry) — both always written below, `GlobalOrLocal`
 *   defaulting to `GLOBAL_COORDS`.
 *   `IfcStructuralLinearAction`'s `ConstPredefinedType` WHERE rule forces
 *   `PredefinedType = CONST` — this builder hardcodes it; there is no
 *   parameter for it, because any other value is an EXPRESS violation.
 *   IFC2X3 layout: the point action adds `CausedBy?` after
 *   `DestabilizingLoad`; the linear action is `..., DestabilizingLoad,
 *   CausedBy?, ProjectedOrTrue` with no `PredefinedType`. `DestabilizingLoad`
 *   and `ProjectedOrTrue` are mandatory there, so they default to `.F.` and
 *   `.TRUE_LENGTH.`.
 *   Each action's `AppliedLoad` is narrowed to the load types the
 *   `SuitableLoadType` WHERE rule accepts for that subtype:
 *   `IfcStructuralLoadSingleForce` for the point action,
 *   `IfcStructuralLoadLinearForce` for the linear action (both are also
 *   `IfcStructuralLoadStatic` → `IfcStructuralLoadOrResult` → `IfcStructuralLoad`).
 *
 * REPRESENTATION OWNERSHIP: neither action gets an `ObjectPlacement` or
 * `Representation` (both left `$`) — an action's location is implied by the
 * structural item it is connected to via `IfcRelConnectsStructuralActivity`
 * (`connectStructuralActivityToItemInStore` in `structural-relationships.ts`).
 * The schema makes both optional specifically to allow this; giving an
 * action independent geometry would create a second, easily-diverging
 * source of location truth for no read-side benefit
 * (`StructuralActivityInfo` carries no geometry field). The `AppliedLoad`
 * entity (`IfcStructuralLoadSingleForce`/`IfcStructuralLoadLinearForce`) IS
 * owned exclusively by its action — freshly created per call, never shared.
 *
 * Pure: no I/O, no parser access — operates entirely through the editor.
 */

import { assertActivitySchema, assertBoolean, assertEnum } from './_structural-activity.js';
import { varyingActionTail, type StructuralVaryingActionParams } from './_structural-varying.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { SpatialAnchor } from './anchor.js';
import { ownerHistoryRef, productGuid, stepText } from './_emit-helpers.js';

export type StructuralGlobalOrLocal = 'GLOBAL_COORDS' | 'LOCAL_COORDS';

function boolAttr(v: boolean | undefined): '.T.' | '.F.' | null {
  return v === undefined ? null : v ? '.T.' : '.F.';
}

// ── IfcStructuralPointAction ────────────────────────────────────────────

export interface StructuralPointActionInStoreParams {
  Name?: string;
  Description?: string;
  ObjectType?: string;
  GlobalOrLocal?: StructuralGlobalOrLocal;
  DestabilizingLoad?: boolean;
  /** `IfcStructuralLoadSingleForce` components (all optional, at least one should be given). */
  LoadName?: string;
  ForceX?: number;
  ForceY?: number;
  ForceZ?: number;
  MomentX?: number;
  MomentY?: number;
  MomentZ?: number;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

export interface StructuralPointActionBuildResult {
  activityId: number;
  loadId: number;
}

/**
 * An action whose load carries no component at all is not a load: it
 * serializes an `IfcStructuralLoad*` with every value `$` and reports success,
 * so a caller that forgot to supply one gets a silently weightless model
 * (#5167 review). Refusing here keeps the absence from reading as success.
 */
function assertLoadHasComponent(builder: string, components: ReadonlyArray<number | undefined>): void {
  if (components.some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))) throw new Error(`${builder}: load components must be finite numbers`);
  if (components.some((value) => value !== undefined)) return;
  throw new Error(`${builder}: supply at least one force or moment component; an action with no load component is not a load`);
}

export function addStructuralPointActionToStore(
  editor: StoreEditor,
  anchor: Pick<SpatialAnchor, 'ownerHistoryId' | 'guidRandom' | 'schema'>,
  params: StructuralPointActionInStoreParams,
): StructuralPointActionBuildResult {
  assertActivitySchema(anchor, 'addStructuralPointActionToStore');
  assertEnum('addStructuralPointActionToStore', 'GlobalOrLocal', params.GlobalOrLocal, ['GLOBAL_COORDS', 'LOCAL_COORDS']);
  assertBoolean('addStructuralPointActionToStore', 'DestabilizingLoad', params.DestabilizingLoad);
  assertLoadHasComponent('addStructuralPointActionToStore', [
    params.ForceX, params.ForceY, params.ForceZ,
    params.MomentX, params.MomentY, params.MomentZ,
  ]);
  const loadId = editor.addEntity('IfcStructuralLoadSingleForce', [
    stepText(params.LoadName),
    params.ForceX ?? null,
    params.ForceY ?? null,
    params.ForceZ ?? null,
    params.MomentX ?? null,
    params.MomentY ?? null,
    params.MomentZ ?? null,
  ]).expressId;

  const activityId = editor.addEntity('IfcStructuralPointAction', [
    productGuid(params, anchor.guidRandom),
    ownerHistoryRef(anchor.ownerHistoryId),
    stepText(params.Name ?? 'Point Action'),
    stepText(params.Description),
    stepText(params.ObjectType),
    null, // ObjectPlacement — see module doc
    null, // Representation
    `#${loadId}`,
    `.${params.GlobalOrLocal ?? 'GLOBAL_COORDS'}.`,
    ...(anchor.schema === 'IFC2X3'
      ? [boolAttr(params.DestabilizingLoad ?? false), null] // DestabilizingLoad (mandatory), CausedBy?
      : [boolAttr(params.DestabilizingLoad)]),
  ]).expressId;

  return { activityId, loadId };
}

// ── IfcStructuralLinearAction ───────────────────────────────────────────

export interface StructuralLinearActionInStoreParams extends StructuralVaryingActionParams {
  Name?: string;
  Description?: string;
  ObjectType?: string;
  GlobalOrLocal?: StructuralGlobalOrLocal;
  DestabilizingLoad?: boolean;
  /** `IfcStructuralLoadLinearForce` components (all optional, at least one should be given). */
  LoadName?: string;
  LinearForceX?: number;
  LinearForceY?: number;
  LinearForceZ?: number;
  LinearMomentX?: number;
  LinearMomentY?: number;
  LinearMomentZ?: number;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

export interface StructuralLinearActionBuildResult {
  activityId: number;
  loadId: number;
}

export function addStructuralLinearActionToStore(
  editor: StoreEditor,
  anchor: Pick<SpatialAnchor, 'ownerHistoryId' | 'guidRandom' | 'schema'>,
  params: StructuralLinearActionInStoreParams,
  store?: IfcDataStore,
): StructuralLinearActionBuildResult {
  const varyingTail = varyingActionTail(editor, anchor, params, 'IfcStructuralLoadLinearForce', 1, store);
  assertActivitySchema(anchor, 'addStructuralLinearActionToStore');
  assertEnum('addStructuralLinearActionToStore', 'GlobalOrLocal', params.GlobalOrLocal, ['GLOBAL_COORDS', 'LOCAL_COORDS']);
  assertBoolean('addStructuralLinearActionToStore', 'DestabilizingLoad', params.DestabilizingLoad);
  assertLoadHasComponent('addStructuralLinearActionToStore', [
    params.LinearForceX, params.LinearForceY, params.LinearForceZ,
    params.LinearMomentX, params.LinearMomentY, params.LinearMomentZ,
  ]);
  const loadId = editor.addEntity('IfcStructuralLoadLinearForce', [
    stepText(params.LoadName),
    params.LinearForceX ?? null,
    params.LinearForceY ?? null,
    params.LinearForceZ ?? null,
    params.LinearMomentX ?? null,
    params.LinearMomentY ?? null,
    params.LinearMomentZ ?? null,
  ]).expressId;

  const attrs: Parameters<StoreEditor['addEntity']>[1] = [
    productGuid(params, anchor.guidRandom),
    ownerHistoryRef(anchor.ownerHistoryId),
    stepText(params.Name ?? 'Linear Action'),
    stepText(params.Description),
    stepText(params.ObjectType),
    null, // ObjectPlacement — see module doc
    null, // Representation
    `#${loadId}`,
    `.${params.GlobalOrLocal ?? 'GLOBAL_COORDS'}.`,
    ...(anchor.schema === 'IFC2X3'
      ? [boolAttr(params.DestabilizingLoad ?? false), null, '.TRUE_LENGTH.'] // DestabilizingLoad, CausedBy?, ProjectedOrTrue
      : [boolAttr(params.DestabilizingLoad), null, '.CONST.']), // DestabilizingLoad?, ProjectedOrTrue?, PredefinedType = CONST
    ...varyingTail,
  ];
  const activityId = varyingTail.length
    ? editor.addEntity('IfcStructuralLinearActionVarying', attrs).expressId
    : editor.addEntity('IfcStructuralLinearAction', attrs).expressId;

  return { activityId, loadId };
}
