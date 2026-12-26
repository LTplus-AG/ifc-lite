/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchored builder for IfcBeam — emits a beam between two points
 * (Start → End) into a `StoreEditor` overlay. Mirrors
 * `IfcCreator.addIfcBeam` semantics:
 *
 *   - placement origin at `Start`, local Z = beam axis (so the
 *     extrusion runs along the beam)
 *   - local X = a stable perpendicular to the beam axis (chosen via
 *     cross product against world up, falling back to world X for
 *     near-vertical beams to avoid degenerate placements)
 *   - cross-section = rectangle(Width × Height) centred on the axis, or a
 *     parameterised `Profile` (I, L, T, U, C, circle, hollow; see profile.ts)
 *   - extruded along local Z by the beam length
 *
 * Pure: no I/O, no parser access — operates entirely through the editor.
 */

import { generateIfcGuid } from '@ifc-lite/encoding';
import type { StoreEditor } from '@ifc-lite/mutations';
import { assertFinitePoint3 } from '../ifc-creator-math.js';
import { linearProfileFrame } from './linear-profile-frame.js';
import { toNativeLength, toNativePoint3, type SpatialAnchor } from './anchor.js';
import { emitRectangleProfile, ownerHistoryRef, productGuid, stepText } from './_emit-helpers.js';
import { emitProfileSection, linearSection, type ProfileSection } from './profile.js';

export interface BeamInStoreParams {
  Start: [number, number, number];
  End: [number, number, number];
  /** Cross-section width along local X (metres). */
  Width: number;
  /** Cross-section height along local Y (metres). */
  Height: number;
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

/**
 * A beam with a parameterised cross-section (I, L, T, U, C, circle, hollow;
 * see `ProfileSection`) in place of the `Width` x `Height` rectangle. The
 * profile is centred on the axis; its Y is the beam's local Y.
 */
export interface ProfiledBeamInStoreParams extends Omit<BeamInStoreParams, 'Width' | 'Height'> {
  Profile: ProfileSection;
}

export interface BeamBuildResult {
  beamId: number;
  placementId: number;
  profileId: number;
  solidId: number;
  shapeRepId: number;
  productShapeId: number;
  relContainedId: number;
}


export function addBeamToStore(
  editor: StoreEditor,
  anchor: SpatialAnchor,
  params: BeamInStoreParams | ProfiledBeamInStoreParams,
): BeamBuildResult {
  const { ownerHistoryId, bodyContextId, storeyId, storeyPlacementId } = anchor;

  // A non-finite Start/End coordinate makes the derived beamLen NaN, and
  // `NaN <= 0` is false, so the distinct-points check below never fires.
  // Validate the source coordinates instead of trusting the derived value.
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addBeamToStore');

  const start = toNativePoint3(anchor, params.Start);
  const end = toNativePoint3(anchor, params.End);
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const beamLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (beamLen <= 0) {
    throw new Error('addBeamToStore: Start and End must be distinct points');
  }
  const section = linearSection(anchor, params, 'addBeamToStore');
  const { along: dir, u: refDir } = linearProfileFrame(start, end);

  // Placement at Start with local Z along the beam axis.
  const beamOriginPt = editor.addEntity('IfcCartesianPoint', [start]).expressId;
  const axisVec = editor.addEntity('IfcDirection', [dir]).expressId;
  const refDirVec = editor.addEntity('IfcDirection', [refDir]).expressId;
  const beamAxis = editor.addEntity('IfcAxis2Placement3D', [
    `#${beamOriginPt}`,
    `#${axisVec}`,
    `#${refDirVec}`,
  ]).expressId;
  const placementId = editor.addEntity('IfcLocalPlacement', [
    `#${storeyPlacementId}`,
    `#${beamAxis}`,
  ]).expressId;

  // Cross-section centred on the axis.
  const profileId = section.Profile
    ? emitProfileSection(editor, anchor, section.Profile, 'addBeamToStore')
    : emitRectangleProfile(editor, toNativeLength(anchor, section.Width), toNativeLength(anchor, section.Height));

  // Extrude along local Z (= beam direction) for the beam length.
  const solidOriginPt = editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  const solidAxis = editor.addEntity('IfcAxis2Placement3D', [`#${solidOriginPt}`, null, null]).expressId;
  const extrudeDirection = editor.addEntity('IfcDirection', [[0, 0, 1]]).expressId;
  const solidId = editor.addEntity('IfcExtrudedAreaSolid', [
    `#${profileId}`,
    `#${solidAxis}`,
    `#${extrudeDirection}`,
    beamLen,
  ]).expressId;

  const shapeRepId = editor.addEntity('IfcShapeRepresentation', [
    `#${bodyContextId}`,
    'Body',
    'SweptSolid',
    [`#${solidId}`],
  ]).expressId;
  const productShapeId = editor.addEntity('IfcProductDefinitionShape', [
    null,
    null,
    [`#${shapeRepId}`],
  ]).expressId;

  // `IfcBeam.PredefinedType` only exists from IFC4 onward.
  const beamAttrs: Array<unknown> = [
    productGuid(params, anchor.guidRandom),
    ownerHistoryRef(ownerHistoryId),
    stepText(params.Name ?? 'Beam'),
    stepText(params.Description),
    stepText(params.ObjectType),
    `#${placementId}`,
    `#${productShapeId}`,
    stepText(params.Tag),
  ];
  if ((anchor.schema ?? 'IFC4') !== 'IFC2X3') {
    beamAttrs.push('.BEAM.');
  }
  const beamId = editor.addEntity('IfcBeam', beamAttrs as Parameters<StoreEditor['addEntity']>[1]).expressId;

  const relContainedId = editor.addEntity('IfcRelContainedInSpatialStructure', [
    generateIfcGuid(anchor.guidRandom),
    ownerHistoryRef(ownerHistoryId),
    null,
    null,
    [`#${beamId}`],
    `#${storeyId}`,
  ]).expressId;

  return {
    beamId,
    placementId,
    profileId,
    solidId,
    shapeRepId,
    productShapeId,
    relContainedId,
  };
}
