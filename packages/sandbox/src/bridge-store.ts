/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — bim.store namespace methods.
 *
 * Exposes document-level edits (`addEntity`, `removeEntity`, `removeWithParts`,
 * `setPositionalAttribute`) into the QuickJS sandbox.
 */

import type { NamespaceSchema } from './bridge-schema.js';
import { toRef } from './bridge-helpers.js';
import { buildStoreCostMethods } from './bridge-store-cost.js';
import { buildStoreModellingMethods } from './bridge-store-modelling.js';
import { buildStoreStoreyMethods } from './bridge-store-storey.js';
import { buildStoreGroupMethods } from './bridge-store-group.js';

export function buildStoreNamespace(): NamespaceSchema {
  return {
    name: 'store',
    doc: 'Document-level edits — add, remove, and edit positional STEP arguments on entities of a parsed model',
    permission: 'store',
    methods: [
      {
        name: 'addEntity',
        doc: 'Inject a new entity into the active model. Returns an EntityRef for the freshly-allocated expressId.',
        args: ['string', 'dump'],
        paramNames: ['modelId', 'def'],
        tsParamTypes: [
          'string',
          '{ type: string; attributes: unknown[] }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const def = args[1] as { type: string; attributes: unknown[] };
          if (!def || typeof def.type !== 'string' || !Array.isArray(def.attributes)) {
            throw new Error('bim.store.addEntity: def must be { type: string, attributes: unknown[] }');
          }
          return sdk.store.addEntity(args[0] as string, def);
        },
        returns: 'value',
      },
      {
        name: 'removeEntity',
        doc: 'Remove an entity. Tombstones existing entities; forgets overlay-only ones. Returns false if the id is unknown.',
        args: ['dump'],
        paramNames: ['entity'],
        tsParamTypes: ['{ modelId: string; expressId: number }'],
        tsReturn: 'boolean',
        call: (sdk, args) => {
          const ref = toRef(args[0]);
          if (!ref) throw new Error('bim.store.removeEntity: invalid entity reference');
          return sdk.store.removeEntity(ref);
        },
        returns: 'value',
      },
      {
        name: 'removeWithParts',
        doc: 'Remove an entity together with its decomposed parts (IfcRelAggregates/IfcRelNests) as one atomic step (single undo/redo in the viewer). Shared parts stay in `kept`. Refuses spatial elements, cycles, hostless kept features, and IFCX/tabular models. Pass `{ preview: true }` to inspect without changing the model.',
        args: ['dump', 'dump'],
        paramNames: ['entity', 'options'],
        tsParamTypes: ['{ modelId: string; expressId: number }', '{ preview?: boolean } | undefined'],
        tsReturn: '{ removed: { modelId: string; expressId: number }[]; kept: { ref: { modelId: string; expressId: number }; reason: string }[]; preview: boolean }',
        call: (sdk, args) => {
          const ref = toRef(args[0]);
          if (!ref) throw new Error('bim.store.removeWithParts: invalid entity reference');
          const raw = args[1];
          const options = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
            ? { preview: (raw as { preview?: unknown }).preview === true }
            : undefined;
          return sdk.store.removeWithParts(ref, options);
        },
        returns: 'value',
      },
      {
        name: 'setPositionalAttribute',
        doc: 'Edit a non-IfcRoot attribute by zero-based STEP argument index (e.g. IfcRectangleProfileDef.XDim is index 3).',
        args: ['dump', 'number', 'dump'],
        paramNames: ['entity', 'index', 'value'],
        tsParamTypes: [
          '{ modelId: string; expressId: number }',
          'number',
          'unknown',
        ],
        call: (sdk, args) => {
          const ref = toRef(args[0]);
          if (!ref) {
            throw new Error('bim.store.setPositionalAttribute: invalid entity reference');
          }
          const index = args[1] as number;
          if (!Number.isInteger(index) || index < 0) {
            throw new Error(`bim.store.setPositionalAttribute: index must be a non-negative integer, got ${index}`);
          }
          sdk.store.setPositionalAttribute(ref, index, args[2]);
        },
        returns: 'void',
      },
      {
        name: 'addColumn',
        doc: 'Add an IfcColumn to a parsed model anchored to an existing IfcBuildingStorey. Returns the new column entity ref.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          'BimCreate.ColumnInStoreParams | BimCreate.ProfiledColumnInStoreParams',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = args[1] as number;
          requireStoreyId(storeyExpressId, 'addColumn');
          const params = args[2] as Parameters<typeof sdk.store.addColumn>[2];
          if (!params) throw new Error('bim.store.addColumn: params is required');
          requirePositionVec3(params.Position, 'addColumn');
          requirePositiveDims(params, ['Height'], 'addColumn');
          if (!('Profile' in params) || params.Profile === undefined) requirePositiveDims(params, ['Width', 'Depth'], 'addColumn');
          return sdk.store.addColumn(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addWall',
        doc: 'Add an IfcWall from Start to End anchored to an IfcBuildingStorey. Returns the new wall entity ref, with notices for skipped implicit joins.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Start: [number, number, number]; End: [number, number, number]; Thickness: number; Height: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number; notices?: string[] }',
        call: (sdk, args) => {
          const storeyExpressId = args[1] as number;
          requireStoreyId(storeyExpressId, 'addWall');
          const params = args[2] as Parameters<typeof sdk.store.addWall>[2];
          if (!params) throw new Error('bim.store.addWall: params is required');
          requireAxisVec3(params.Start, 'addWall', 'Start');
          requireAxisVec3(params.End, 'addWall', 'End');
          requirePositiveDims(params, ['Thickness', 'Height'], 'addWall');
          return sdk.store.addWall(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addSlab',
        doc: 'Add an IfcSlab anchored to an IfcBuildingStorey. Two modes: rectangle (Position + Width + Depth) or polygon (OuterCurve = Array<[x, y]> with ≥3 points).',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = args[1] as number;
          requireStoreyId(storeyExpressId, 'addSlab');
          const params = args[2] as Parameters<typeof sdk.store.addSlab>[2];
          if (!params) {
            throw new Error('bim.store.addSlab: params is required');
          }
          requirePositiveDims(params, ['Thickness'], 'addSlab');
          validateProfileParams(params, 'addSlab', ['Width', 'Depth']);
          return sdk.store.addSlab(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addBeam',
        doc: 'Add an IfcBeam from Start to End with a centred rectangular or canonical parameterised cross-section.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          'BimCreate.BeamInStoreParams | BimCreate.ProfiledBeamInStoreParams',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addBeam');
          const params = args[2] as Parameters<typeof sdk.store.addBeam>[2];
          if (
            !params
            || !Array.isArray(params.Start) || params.Start.length !== 3
            || !Array.isArray(params.End) || params.End.length !== 3
          ) {
            throw new Error('bim.store.addBeam: params.Start and params.End must be [x, y, z]');
          }
          if (!params.Start.every((n) => typeof n === 'number' && Number.isFinite(n))
              || !params.End.every((n) => typeof n === 'number' && Number.isFinite(n))) {
            throw new Error('bim.store.addBeam: Start/End values must be finite numbers');
          }
          if (!('Profile' in params) || params.Profile === undefined) requirePositiveDims(params, ['Width', 'Height'], 'addBeam');
          return sdk.store.addBeam(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addDoor',
        doc: 'Add a free-standing IfcDoor anchored to an IfcBuildingStorey.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Height: number; FrameThickness?: number; PredefinedType?: string; OperationType?: string; UserDefinedOperationType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addDoor');
          const params = args[2] as Parameters<typeof sdk.store.addDoor>[2];
          requirePositionVec3(params?.Position, 'addDoor');
          requirePositiveDims(params, ['Width', 'Height'], 'addDoor');
          if (params.FrameThickness !== undefined) requirePositiveDims(params, ['FrameThickness'], 'addDoor');
          return sdk.store.addDoor(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addWindow',
        doc: 'Add a free-standing IfcWindow anchored to an IfcBuildingStorey.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Height: number; FrameThickness?: number; PredefinedType?: string; PartitioningType?: string; UserDefinedPartitioningType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addWindow');
          const params = args[2] as Parameters<typeof sdk.store.addWindow>[2];
          requirePositionVec3(params?.Position, 'addWindow');
          requirePositiveDims(params, ['Width', 'Height'], 'addWindow');
          if (params.FrameThickness !== undefined) requirePositiveDims(params, ['FrameThickness'], 'addWindow');
          return sdk.store.addWindow(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addSpace',
        doc: 'Add an IfcSpace (room) — rectangle or polygon footprint extruded by Height. Aggregated under the storey via IfcRelAggregates.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Depth: number; Height: number; Profile?: "rectangle"; Name?: string; LongName?: string; Description?: string; ObjectType?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Height: number; Name?: string; LongName?: string; Description?: string; ObjectType?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addSpace');
          const params = args[2] as Parameters<typeof sdk.store.addSpace>[2];
          if (!params) throw new Error('bim.store.addSpace: params is required');
          requirePositiveDims(params, ['Height'], 'addSpace');
          validateProfileParams(params, 'addSpace', ['Width', 'Depth']);
          return sdk.store.addSpace(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addRoof',
        doc: 'Add an IfcRoof. Rectangle or polygon; flat unless EdgeSlopes/Overhang are given, then a roof by footprint: EdgeSlopes[i] (radians, 0 = gable end) slopes the edge from point i to point i+1, Overhang (metres) carries every edge out. Hip, gable, mono-pitch and L-shaped roofs.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; EdgeSlopes?: number[]; Overhang?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; EdgeSlopes?: number[]; Overhang?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addRoof');
          const params = args[2] as Parameters<typeof sdk.store.addRoof>[2];
          if (!params) throw new Error('bim.store.addRoof: params is required');
          requirePositiveDims(params, ['Thickness'], 'addRoof');
          validateProfileParams(params, 'addRoof', ['Width', 'Depth']);
          return sdk.store.addRoof(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addPlate',
        doc: 'Add an IfcPlate (thin flat element). Two modes: rectangle or polygon.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          '{ Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addPlate');
          const params = args[2] as Parameters<typeof sdk.store.addPlate>[2];
          if (!params) throw new Error('bim.store.addPlate: params is required');
          requirePositiveDims(params, ['Thickness'], 'addPlate');
          validateProfileParams(params, 'addPlate', ['Width', 'Depth']);
          return sdk.store.addPlate(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      {
        name: 'addMember',
        doc: 'Add an IfcMember (generic structural — brace, post, strut) from Start to End with a rectangular or canonical parameterised cross-section.',
        args: ['string', 'number', 'dump'],
        paramNames: ['modelId', 'storeyExpressId', 'params'],
        tsParamTypes: [
          'string',
          'number',
          'BimCreate.MemberInStoreParams | BimCreate.ProfiledMemberInStoreParams',
        ],
        tsReturn: '{ modelId: string; expressId: number }',
        call: (sdk, args) => {
          const storeyExpressId = requireStoreyId(args[1] as number, 'addMember');
          const params = args[2] as Parameters<typeof sdk.store.addMember>[2];
          requireAxisVec3(params?.Start, 'addMember', 'Start');
          requireAxisVec3(params?.End, 'addMember', 'End');
          if (!('Profile' in params) || params.Profile === undefined) requirePositiveDims(params, ['Width', 'Height'], 'addMember');
          return sdk.store.addMember(args[0] as string, storeyExpressId, params);
        },
        returns: 'value',
      },
      ...buildStoreModellingMethods(),
      ...buildStoreStoreyMethods(),
      ...buildStoreCostMethods(),
      ...buildStoreGroupMethods(),
    ],
  };
}

// ---------------------------------------------------------------------
// Local validation helpers — keeps the addX call-handlers terse while
// still throwing precise errors at the bridge boundary. Mirrors the
// ad-hoc checks the earlier addColumn/addWall paths use.
// ---------------------------------------------------------------------

function requireStoreyId(id: number, op: string): number {
  // EXPRESS ids are 1-based — `#0` is never a valid reference, so
  // reject zero alongside negatives / non-integers.
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`bim.store.${op}: storeyExpressId must be a positive integer, got ${id}`);
  }
  return id;
}

function requirePositionVec3(pos: unknown, op: string): asserts pos is [number, number, number] {
  if (!Array.isArray(pos) || pos.length !== 3 || !pos.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`bim.store.${op}: params.Position must be [x, y, z] of finite numbers`);
  }
}

function requireAxisVec3(pos: unknown, op: string, fieldName: string): asserts pos is [number, number, number] {
  if (!Array.isArray(pos) || pos.length !== 3 || !pos.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`bim.store.${op}: params.${fieldName} must be [x, y, z] of finite numbers`);
  }
}

function requirePositiveDims(params: unknown, keys: ReadonlyArray<string>, op: string): void {
  const obj = params as Record<string, unknown>;
  for (const key of keys) {
    const v = obj?.[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`bim.store.${op}: params.${key} must be a finite number > 0, got ${v}`);
    }
  }
}

/**
 * Validate a discriminated rectangle/polygon profile params object —
 * shared between addSlab / addSpace / addRoof / addPlate. Skips
 * Position when the polygon path omits it (defaults to [0,0,0]).
 */
function validateProfileParams(
  params: { Profile?: unknown; Position?: unknown; OuterCurve?: unknown },
  op: string,
  rectDims: ReadonlyArray<string>,
): void {
  if (params.Profile === 'polygon') {
    if (!Array.isArray(params.OuterCurve) || params.OuterCurve.length < 3) {
      throw new Error(`bim.store.${op}: polygon OuterCurve needs at least 3 points`);
    }
    for (const pt of params.OuterCurve) {
      if (!Array.isArray(pt) || pt.length !== 2
          || typeof pt[0] !== 'number' || !Number.isFinite(pt[0])
          || typeof pt[1] !== 'number' || !Number.isFinite(pt[1])) {
        throw new Error(`bim.store.${op}: each OuterCurve point must be [number, number] of finite values`);
      }
    }
    if (params.Position !== undefined) {
      requirePositionVec3(params.Position, op);
    }
  } else {
    requirePositionVec3((params as { Position: unknown }).Position, op);
    requirePositiveDims(params, rectDims, op);
  }
}
