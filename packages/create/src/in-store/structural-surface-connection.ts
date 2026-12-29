/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreEditor } from '@ifc-lite/mutations';
import type { Point3D } from '../types.js';
import type { SpatialAnchor } from './anchor.js';
import { ownerHistoryRef, productGuid, stepText } from './_emit-helpers.js';
import { prepareStructuralFace, emitStructuralFace, type StructuralFaceIds } from './_structural-face.js';
import { assertStructuralBuilderSchema, structuralStiffness } from './_structural-stiffness.js';

export interface StructuralBoundaryFaceConditionParams {
  Name?: string;
  TranslationalStiffnessByAreaX?: boolean | number;
  TranslationalStiffnessByAreaY?: boolean | number;
  TranslationalStiffnessByAreaZ?: boolean | number;
}
export interface StructuralSurfaceConnectionInStoreParams {
  Boundary: Point3D[];
  Name?: string;
  Description?: string;
  ObjectType?: string;
  GlobalId?: string;
  BoundaryCondition?: StructuralBoundaryFaceConditionParams;
}
export interface StructuralSurfaceConnectionBuildResult extends StructuralFaceIds {
  connectionId: number;
  boundaryConditionId?: number;
}

export function addStructuralSurfaceConnectionToStore(editor: StoreEditor, anchor: SpatialAnchor, params: StructuralSurfaceConnectionInStoreParams): StructuralSurfaceConnectionBuildResult {
  assertStructuralBuilderSchema(anchor);
  const face = prepareStructuralFace(params.Boundary);
  const bc = params.BoundaryCondition;
  const stiffness = (['TranslationalStiffnessByAreaX', 'TranslationalStiffnessByAreaY', 'TranslationalStiffnessByAreaZ'] as const)
    .map(key => structuralStiffness(anchor, bc?.[key], 'IfcModulusOfSubgradeReactionMeasure', `addStructuralSurfaceConnectionToStore: ${key}`));
  const globalId = productGuid(params, anchor.guidRandom); // validated before anything is written
  const result = emitStructuralFace(editor, anchor, face);
  const boundaryConditionId = bc ? editor.addEntity('IfcBoundaryFaceCondition', [stepText(bc.Name), ...stiffness]).expressId : undefined;
  const connectionId = editor.addEntity('IfcStructuralSurfaceConnection', [
    globalId, ownerHistoryRef(anchor.ownerHistoryId), stepText(params.Name ?? 'Structural Surface Connection'),
    stepText(params.Description), stepText(params.ObjectType), `#${result.placementId}`, `#${result.productShapeId}`, boundaryConditionId === undefined ? null : `#${boundaryConditionId}`,
  ]).expressId;
  return { connectionId, boundaryConditionId, ...result };
}
