/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * In-store element creation parameter types for `StoreBackendMethods`.
 */

import type { TopConstraintParams } from './store-top-types.js';
import type {
  BeamInStoreParams,
  ColumnInStoreParams,
  MemberInStoreParams,
  RoofFootprintFields,
} from '@ifc-lite/create';

/**
 * The `IfcRoot` + `IfcElement` header every in-store element builder takes:
 * naming, and the optional explicit `GlobalId` a re-runnable author (a flow
 * graph) derives from a stable key so a re-run updates the element instead
 * of duplicating it. A malformed GlobalId is refused by the builder.
 */
interface AddElementCommonParams {
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
  GlobalId?: string;
}

/** Rectangular column parameters retain their public interface and inherit
 * the canonical geometry fields, including storey-local RefDirection. */
export interface AddColumnInStoreParams extends AddElementCommonParams, TopConstraintParams,
  Pick<ColumnInStoreParams, 'Position' | 'Width' | 'Depth' | 'Height' | 'RefDirection'> {}

export interface AddWallInStoreParams extends AddElementCommonParams, TopConstraintParams {
  Start: [number, number, number];
  End: [number, number, number];
  Thickness: number;
  Height: number;
}

export type AddSlabInStoreParams = AddSlabRectangleParams | AddSlabPolygonParams;

export interface AddSlabRectangleParams extends AddElementCommonParams {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Thickness: number;
  /** `'rectangle'` (or omit) selects the IfcRectangleProfileDef path. */
  Profile?: 'rectangle';
}

export interface AddSlabPolygonParams extends AddElementCommonParams {
  /** `'polygon'` selects the IfcArbitraryClosedProfileDef path. */
  Profile: 'polygon';
  /** Closed outline as 2D storey-local points (≥3). Auto-closed at emit time. */
  OuterCurve: Array<[number, number]>;
  /** Local placement origin (metres). Defaults to `[0, 0, 0]`. */
  Position?: [number, number, number];
  Thickness: number;
}

export interface AddBeamInStoreParams extends AddElementCommonParams, TopConstraintParams,
  Pick<BeamInStoreParams, 'Start' | 'End' | 'Width' | 'Height'> {}

export interface AddDoorInStoreParams extends AddElementCommonParams {
  Position: [number, number, number];
  Width: number;
  Height: number;
  FrameThickness?: number;
  PredefinedType?: 'DOOR' | 'GATE' | 'TRAPDOOR' | 'USERDEFINED' | 'NOTDEFINED';
  OperationType?: string;
}

export interface AddWindowInStoreParams extends AddElementCommonParams {
  Position: [number, number, number];
  Width: number;
  Height: number;
  FrameThickness?: number;
  PredefinedType?: 'WINDOW' | 'SKYLIGHT' | 'LIGHTDOME' | 'USERDEFINED' | 'NOTDEFINED';
  PartitioningType?: string;
}

export type AddSpaceInStoreParams = AddSpaceRectangleParams | AddSpacePolygonParams;

export interface AddSpaceRectangleParams extends Omit<AddElementCommonParams, 'Tag'> {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Height: number;
  Profile?: 'rectangle';
  LongName?: string;
}

export interface AddSpacePolygonParams extends Omit<AddElementCommonParams, 'Tag'> {
  Profile: 'polygon';
  OuterCurve: Array<[number, number]>;
  Position?: [number, number, number];
  Height: number;
  LongName?: string;
}

export type AddRoofInStoreParams = AddRoofRectangleParams | AddRoofPolygonParams;

export interface AddRoofRectangleParams extends AddElementCommonParams, RoofFootprintFields {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Thickness: number;
  Profile?: 'rectangle';
}

export interface AddRoofPolygonParams extends AddElementCommonParams, RoofFootprintFields {
  Profile: 'polygon';
  OuterCurve: Array<[number, number]>;
  Position?: [number, number, number];
  Thickness: number;
}

export type AddPlateInStoreParams = AddPlateRectangleParams | AddPlatePolygonParams;

export interface AddPlateRectangleParams extends AddElementCommonParams {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Thickness: number;
  Profile?: 'rectangle';
  PredefinedType?: 'CURTAIN_PANEL' | 'SHEET' | 'USERDEFINED' | 'NOTDEFINED';
}

export interface AddPlatePolygonParams extends AddElementCommonParams {
  Profile: 'polygon';
  OuterCurve: Array<[number, number]>;
  Position?: [number, number, number];
  Thickness: number;
  PredefinedType?: 'CURTAIN_PANEL' | 'SHEET' | 'USERDEFINED' | 'NOTDEFINED';
}

export interface AddMemberInStoreParams extends AddElementCommonParams, TopConstraintParams,
  Pick<MemberInStoreParams, 'Start' | 'End' | 'Width' | 'Height' | 'PredefinedType'> {}
