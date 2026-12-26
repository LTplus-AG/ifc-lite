/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchored builder for IfcOpeningElement + IfcRelVoidsElement — a rectangular
 * void cut into an existing wall or slab (the in-store counterpart of
 * `IfcCreator`'s private `addWallOpening` / `addSlabOpening`).
 *
 * The opening is placed relative to the HOST's IfcLocalPlacement, so it moves
 * with the host, and it is NOT contained in the storey: IFC places an opening
 * in the spatial structure only through the element it voids.
 *
 *   - wall host: the profile sits in the wall's XZ plane (X along the axis,
 *     Z up) and is extruded across the wall's local Y, centred on the wall's
 *     body at the opening, by `CutDepth` (default: the thickness there plus
 *     50 mm per side); refused on a corner, leg or step of the wall (#15251)
 *   - slab host: the profile sits in the slab's XY plane and is extruded along
 *     +Z from 50 mm below the body to 50 mm above it
 *
 * All params are metres, converted to the file's native unit on emit.
 */

import { generateIfcGuid } from '@ifc-lite/encoding';
import type { StoreEditor } from '@ifc-lite/mutations';
import { toNativeLength, type HostAnchor } from './anchor.js';
import { across, along, wallFaceFrame, outsideWall } from './wall-face-frame.js';
import { hostSection, NOISE, SECTION_REFUSAL } from './wall-section.js';
import {
  assertPositiveFinite,
  emitBodyRepresentation,
  emitExtrudedSolid,
  emitLocalPlacement,
  emitRectangleProfile,
  ifcElementHeader,
  ownerHistoryRef,
} from './_emit-helpers.js';

/** Metres the default cut overshoots each face of the host, so no skin survives. */
const CUT_CLEARANCE_M = 0.05;

interface OpeningCommonParams {
  /** Length of the cut through the host (metres). Defaults to the host's body thickness + 2 × 50 mm. */
  CutDepth?: number;
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

/** Opening in a wall, in the wall's own placement frame. */
export interface WallOpeningInStoreParams extends OpeningCommonParams {
  /** Distance along the wall's local X axis from its placement origin to the opening centre (metres). */
  Offset: number;
  /** Host-local pick in metres, to distinguish returns and the sides of curved walls. */
  WallFace?: import('./wall-face-frame.js').WallFace;
  /** Height of the opening's bottom edge above the wall's placement origin (metres). Defaults to 0. */
  Sill?: number;
  Width: number;
  Height: number;
}

/** Opening in a slab, in the slab's own placement frame. */
export interface SlabOpeningInStoreParams extends OpeningCommonParams {
  /** Centre of the opening in the slab's local XY (metres). */
  Position: [number, number];
  /** Size along the slab's local X (metres). */
  Width: number;
  /** Size along the slab's local Y (metres). */
  Depth: number;
}

export type OpeningInStoreParams = WallOpeningInStoreParams | SlabOpeningInStoreParams;

export interface OpeningBuildResult {
  openingId: number;
  placementId: number;
  profileId: number;
  solidId: number;
  shapeRepId: number;
  productShapeId: number;
  relVoidsId: number;
  /** Native-unit cut length actually emitted. */
  cutDepth: number;
}

export function addOpeningToStore(
  editor: StoreEditor,
  host: HostAnchor,
  params: OpeningInStoreParams,
): OpeningBuildResult {
  const geometry = host.hostKind === 'wall'
    ? wallOpeningGeometry(editor, host, params)
    : slabOpeningGeometry(editor, host, params);
  const { shapeRepId, productShapeId } = emitBodyRepresentation(editor, host.bodyContextId, geometry.solidId);

  const attrs = ifcElementHeader(host.ownerHistoryId, geometry.placementId, productShapeId, params, 'Opening', host.guidRandom);
  // IfcOpeningElement.PredefinedType exists from IFC4 on (IFC4X3 keeps it).
  if ((host.schema ?? 'IFC4') !== 'IFC2X3') attrs.push('.OPENING.');
  const openingId = editor.addEntity('IfcOpeningElement', attrs as Parameters<StoreEditor['addEntity']>[1]).expressId;

  const relVoidsId = editor.addEntity('IfcRelVoidsElement', [
    generateIfcGuid(host.guidRandom),
    ownerHistoryRef(host.ownerHistoryId),
    null,
    null,
    `#${host.hostId}`,
    `#${openingId}`,
  ]).expressId;

  if (host.roofId !== undefined) {
    // The cut is geometrically authoritative. Until measured, do not retain
    // the explicit uncut plane or whole-roof net values (#9357 review).
    const view = editor.getMutationView();
    view.deleteQuantity(host.hostId, 'Qto_SlabBaseQuantities', 'NetArea');
    view.deleteQuantity(host.hostId, 'Qto_SlabBaseQuantities', 'NetVolume');
    view.deleteQuantity(host.roofId, 'Qto_RoofBaseQuantities', 'NetArea');
  }
  return { openingId, shapeRepId, productShapeId, relVoidsId, ...geometry };
}

interface OpeningGeometry {
  placementId: number;
  profileId: number;
  solidId: number;
  cutDepth: number;
}

/** Native-unit cut depth: the caller's, or the host thickness plus clearance. Never shallower than the host. */
function resolveCutDepth(host: HostAnchor, thickness: number | null, requested: number | undefined, op: string): number {
  if (requested !== undefined) {
    assertPositiveFinite([requested], `${op}: CutDepth must be positive`);
    // Both in metres: the caller's depth is rounded to the file's unit, the thickness is not. One that is meant to be the thickness is.
    const scale = host.lengthUnitScale || 1, rounding = 1e-9 * Math.max(1, scale);
    if (thickness !== null && requested < thickness * scale - NOISE - rounding) {
      throw new Error(`${op}: CutDepth ${requested} is shallower than the host #${host.hostId} body; the opening would not cut through`);
    }
    return Math.max(toNativeLength(host, requested), thickness ?? 0);
  }
  if (thickness === null) {
    throw new Error(`${op}: cannot read the thickness of host #${host.hostId} from its Body geometry; pass CutDepth`);
  }
  return thickness + 2 * toNativeLength(host, CUT_CLEARANCE_M);
}

function wallOpeningGeometry(editor: StoreEditor, host: HostAnchor, params: OpeningInStoreParams): OpeningGeometry {
  const op = 'addOpeningToStore';
  if (!('Offset' in params)) throw new Error(`${op}: host #${host.hostId} is a wall; pass Offset/Width/Height (wall opening params)`);
  assertPositiveFinite([params.Width, params.Height], `${op}: Width and Height must be positive`);
  const sill = params.Sill ?? 0;
  if (!Number.isFinite(params.Offset) || !Number.isFinite(sill)) throw new Error(`${op}: Offset and Sill must be finite`);

  const width = toNativeLength(host, params.Width);
  const offset = toNativeLength(host, params.Offset);
  const frame = wallFaceFrame(host, params);
  if (frame === 'outside') throw new Error(outsideWall);
  const section = frame ? null : hostSection(host, offset - width / 2, offset + width / 2);
  if (typeof section === 'string') throw new Error(SECTION_REFUSAL[section]);
  const thickness = frame?.thickness ?? (section ? section[1] - section[0] : null);
  const cutDepth = resolveCutDepth(host, thickness, params.CutDepth, op);
  const centreY = section ? (section[0] + section[1]) / 2 : 0;
  const height = toNativeLength(host, params.Height);

  const axis = frame?.axis ?? [1, 0], normal = across(axis);
  const origin = along(frame?.centre ?? [offset, centreY], normal, cutDepth / 2);
  // Local Z points through the wall, X along its face and Y up
  // and the profile is drawn as Width × Height in the wall's elevation. The
  // origin sits on the +Y side so the extrusion runs through the body.
  const placementId = emitLocalPlacement(
    editor,
    host.hostPlacementId,
    [origin[0], origin[1], toNativeLength(host, sill)],
    [-normal[0], -normal[1], 0],
    [axis[0], axis[1], 0],
  );
  const profileId = emitRectangleProfile(editor, width, height, 0, height / 2);
  const solidId = emitExtrudedSolid(editor, profileId, cutDepth);
  return { placementId, profileId, solidId, cutDepth };
}

function slabOpeningGeometry(editor: StoreEditor, host: HostAnchor, params: OpeningInStoreParams): OpeningGeometry {
  const op = 'addOpeningToStore';
  if (!('Position' in params)) throw new Error(`${op}: host #${host.hostId} is a slab; pass Position/Width/Depth (slab opening params)`);
  assertPositiveFinite([params.Width, params.Depth], `${op}: Width and Depth must be positive`);
  if (!params.Position.every(Number.isFinite)) throw new Error(`${op}: Position must be finite`);

  const bounds = host.hostBounds;
  const thickness = bounds ? bounds.max[2] - bounds.min[2] : null;
  const cutDepth = resolveCutDepth(host, thickness, params.CutDepth, op);
  // Centre the cut on the body so the clearance is split between both faces.
  const centreZ = bounds ? (bounds.min[2] + bounds.max[2]) / 2 : cutDepth / 2 - toNativeLength(host, CUT_CLEARANCE_M);
  const placementId = emitLocalPlacement(editor, host.hostPlacementId, [
    toNativeLength(host, params.Position[0]),
    toNativeLength(host, params.Position[1]),
    centreZ - cutDepth / 2,
  ]);
  const profileId = emitRectangleProfile(editor, toNativeLength(host, params.Width), toNativeLength(host, params.Depth));
  const solidId = emitExtrudedSolid(editor, profileId, cutDepth);
  return { placementId, profileId, solidId, cutDepth };
}
