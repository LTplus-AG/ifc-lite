/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchored builder for IfcSpace — a 3D room volume defined by an
 * outer polyline and a height. The user-facing flow is the slab
 * polygon flow plus a Height for the vertical extrusion.
 *
 * IfcSpace is an IfcSpatialStructureElement (not an IfcElement), so:
 *   - it doesn't slot into IfcRelContainedInSpatialStructure (which
 *     contains products); instead use IfcRelAggregates with the
 *     parent storey
 *   - the attribute tail differs: LongName at index 7, then
 *     CompositionType (.ELEMENT.), InteriorOrExteriorSpace
 *     (.INTERNAL.), ElevationWithFlooring
 */

import { generateIfcGuid } from '@ifc-lite/encoding';
import { getSchemaRegistryForVersion } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { assertFinitePoint3 } from '../ifc-creator-math.js';
import { toNativeLength, type SpatialAnchor } from './anchor.js';
import { polygonArea } from './polygon-2d.js';
import { assertPositiveFinite, emitBodyRepresentation, emitExtrudedSolid, emitLocalPlacement, emitPolygonProfile, emitRectangleProfile, ownerHistoryRef, productGuid, stepText } from './_emit-helpers.js';

export type SpaceInStoreParams = SpaceRectangleParams | SpacePolygonParams;

/** A bounding element for a space → one IfcRelSpaceBoundary. */
export interface SpaceBoundaryInput {
  /** Express id of the bounding building element (e.g. a wall). */
  elementId: number;
  /** INTERNAL (other side is another space) / EXTERNAL (building exterior) /
   *  NOTDEFINED. Defaults to NOTDEFINED. */
  internalOrExternal?: 'INTERNAL' | 'EXTERNAL' | 'NOTDEFINED';
  /** PHYSICAL (a real element) / VIRTUAL. Defaults to PHYSICAL. */
  physicalOrVirtual?: 'PHYSICAL' | 'VIRTUAL';
}

export interface SpaceRectangleParams {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Height: number;
  Profile?: 'rectangle';
  Name?: string;
  LongName?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
  Description?: string;
  ObjectType?: string;
  /**
   * Slot 9 enum (without dots). IFC4 IfcSpaceTypeEnum
   * (e.g. INTERNAL/EXTERNAL/USERDEFINED/NOTDEFINED), or the IFC2X3
   * IfcInternalOrExternalEnum. Defaults to INTERNAL.
   */
  PredefinedType?: string;
  /** Bounding elements → one IfcRelSpaceBoundary each. */
  boundaries?: SpaceBoundaryInput[];
  /** Net (inner-face) floor area in m²; defaults to the OuterCurve area. */
  netFloorArea?: number;
  /** Gross (centreline) floor area in m² for the GrossFloorArea quantity +
   *  GrossVolume; defaults to the OuterCurve area when omitted. */
  grossFloorArea?: number;
  /** Perimeters of the gross and net footprints in metres, when different from OuterCurve. */
  grossPerimeter?: number;
  netPerimeter?: number;
}

export interface SpacePolygonParams {
  Profile: 'polygon';
  OuterCurve: Array<[number, number]>;
  Position?: [number, number, number];
  Height: number;
  Name?: string;
  LongName?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
  Description?: string;
  ObjectType?: string;
  /** See SpaceRectangleParams.PredefinedType. */
  PredefinedType?: string;
  /** Bounding elements → one IfcRelSpaceBoundary each. */
  boundaries?: SpaceBoundaryInput[];
  /** Net (inner-face) floor area in m² for Qto_SpaceBaseQuantities; defaults
   *  to the OuterCurve polygon's own area when omitted — pass this explicitly
   *  whenever OuterCurve is not itself the inner (room-side) face, e.g. a
   *  centreline or outer-face boundary, otherwise NetFloorArea can come out
   *  larger than GrossFloorArea. */
  netFloorArea?: number;
  /** Gross (centreline) floor area in m² for GrossFloorArea + GrossVolume;
   *  defaults to the OuterCurve area when omitted. */
  grossFloorArea?: number;
  /** Perimeters of the gross and net footprints in metres, when different from OuterCurve. */
  grossPerimeter?: number;
  netPerimeter?: number;
}

export interface SpaceBuildResult {
  spaceId: number;
  placementId: number;
  profileId: number;
  solidId: number;
  shapeRepId: number;
  productShapeId: number;
  relAggregatesId: number;
  /** One IfcRelSpaceBoundary per bounding element (empty if none supplied). */
  spaceBoundaryIds: number[];
}

/** Polygon perimeter, m. */
function polygonPerimeter(pts: ReadonlyArray<readonly [number, number]>): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    s += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return s;
}

function isPolygonParams(p: SpaceInStoreParams): p is SpacePolygonParams {
  return p.Profile === 'polygon';
}

/**
 * SI per project area and volume unit, each on its own; an anchor made by hand states none and means SI. Null for a unit
 * the file declares and nobody can read: a number in an unknown unit would be wrong, so the space goes without the values.
 */
function areaAndVolumeScales(anchor: SpatialAnchor): { area: number | null; volume: number | null } {
  const given = anchor.readMeasureUnitScale ? undefined : anchor.getMeasureUnitScales?.();
  const area = anchor.readMeasureUnitScale ? anchor.readMeasureUnitScale('IfcAreaMeasure') : given?.areaUnitScale ?? 1;
  const volume = anchor.readMeasureUnitScale ? anchor.readMeasureUnitScale('IfcVolumeMeasure') : given?.volumeUnitScale ?? 1;
  if (area === null) console.warn("[addSpaceToStore] The areas of the space were left out: the project's area unit cannot be read");
  if (volume === null) console.warn("[addSpaceToStore] The volume of the space was left out: the project's volume unit cannot be read");
  return { area, volume };
}

export function addSpaceToStore(
  editor: StoreEditor,
  anchor: SpatialAnchor,
  params: SpaceInStoreParams,
): SpaceBuildResult {
  return buildSpaceInStore(editor, anchor, params, { omitCommonPset: false });
}

/** Internal split path may attach saved property records instead of creating a second set. */
export function buildSpaceInStore(
  editor: StoreEditor,
  anchor: SpatialAnchor,
  params: SpaceInStoreParams,
  options: { omitCommonPset: boolean },
): SpaceBuildResult {
  const polygon = isPolygonParams(params);
  if (params.Position !== undefined) {
    assertFinitePoint3({ Position: params.Position }, 'addSpaceToStore');
  }
  const placementOrigin: [number, number, number] = polygon
    ? params.Position ?? [0, 0, 0]
    : params.Position;

  assertPositiveFinite([params.Height], 'addSpaceToStore: Height must be positive');
  if (!polygon) {
    assertPositiveFinite(
      [params.Width, params.Depth],
      'addSpaceToStore: Width and Depth must be positive',
    );
  }

  const PredefinedType = params.PredefinedType ?? 'INTERNAL';
  // IFC2X3's occurrence uses InteriorOrExteriorSpace, not IfcSpaceTypeEnum.
  // IFCX uses the existing IFC4 positional adapter for basic spaces.
  const registry = getSchemaRegistryForVersion(anchor.schema === 'IFC2X3' || anchor.schema === 'IFC4X3' ? anchor.schema : 'IFC4');
  const classification = registry.entities.IfcSpace.allAttributes![9];
  if (!registry.enums[classification.type].includes(PredefinedType)) {
    throw new Error(`addSpaceToStore: IfcSpace.${classification.name} must be one of ${registry.enums[classification.type].join(', ')}`);
  }
  if (PredefinedType === 'USERDEFINED' && !params.ObjectType?.trim()) {
    throw new Error('addSpaceToStore: IfcSpace.ObjectType is required for USERDEFINED');
  }

  // Geometry coordinates must land in the file's native length unit —
  // params are metres, the file may be millimetres (a space baked into a
  // mm model used to export 1000× too small). Areas and volumes are
  // converted below, by the file's own AREAUNIT and VOLUMEUNIT.
  const n = (metres: number) => toNativeLength(anchor, metres);
  const placementId = emitLocalPlacement(
    editor,
    anchor.storeyPlacementId,
    [n(placementOrigin[0]), n(placementOrigin[1]), n(placementOrigin[2])],
  );
  const profileId = polygon
    ? emitPolygonProfile(editor, params.OuterCurve.map(([x, y]): [number, number] => [n(x), n(y)]))
    : emitRectangleProfile(editor, n(params.Width), n(params.Depth), n(params.Width / 2), n(params.Depth / 2));
  const solidId = emitExtrudedSolid(editor, profileId, n(params.Height));
  const { shapeRepId, productShapeId } = emitBodyRepresentation(editor, anchor.bodyContextId, solidId);

  // IfcSpace attribute order:
  //   GlobalId, OwnerHistory, Name, Description, ObjectType,
  //   ObjectPlacement, Representation, LongName, CompositionType,
  //   PredefinedType (IFC4 IfcSpaceTypeEnum) / InteriorOrExteriorSpace
  //   (IFC2X3 IfcInternalOrExternalEnum), ElevationWithFlooring
  // INTERNAL is a valid value in both enums, so it makes a safe default.
  const attrs: Array<unknown> = [
    productGuid(params, anchor.guidRandom),
    ownerHistoryRef(anchor.ownerHistoryId),
    stepText(params.Name ?? 'Space'),
    stepText(params.Description),
    stepText(params.ObjectType),
    `#${placementId}`,
    `#${productShapeId}`,
    stepText(params.LongName),
    '.ELEMENT.',
    `.${PredefinedType}.`,
    null,
  ];
  const spaceId = editor.addEntity('IfcSpace', attrs as Parameters<StoreEditor['addEntity']>[1]).expressId;

  // Spatial-structure parents use IfcRelAggregates, not the
  // ContainedInSpatialStructure rel that IfcElement subtypes use.
  const relAggregatesId = editor.addEntity('IfcRelAggregates', [
    generateIfcGuid(anchor.guidRandom),
    ownerHistoryRef(anchor.ownerHistoryId),
    null,
    null,
    `#${anchor.storeyId}`,
    [`#${spaceId}`],
  ]).expressId;

  // Qto_SpaceBaseQuantities — attached via the property view (createQuantitySet)
  // rather than as raw IfcElementQuantity entities, so they surface in the
  // properties panel (getQuantitiesForEntity) AND export, from one source.
  // `area` is the OuterCurve polygon's own footprint — the fallback used only
  // when a caller omits `netFloorArea` / `grossFloorArea`. A caller whose
  // OuterCurve isn't the inner (room-side) face — e.g. a centreline or
  // outer-face boundary — must pass `netFloorArea` explicitly, else
  // NetFloorArea comes out equal to or larger than GrossFloorArea.
  // GrossFloorArea/GrossVolume take the supplied centreline measure.
  const area = polygon ? polygonArea(params.OuterCurve) : params.Width * params.Depth;
  const perimeter = polygon
    ? polygonPerimeter(params.OuterCurve)
    : 2 * (params.Width + params.Depth);
  const grossArea = params.grossFloorArea ?? area;
  // Every quantity names no unit of its own, so it is in the project's unit for its measure (#14947).
  const scales = areaAndVolumeScales(anchor);
  const areas = scales.area === null ? null : { gross: grossArea / scales.area, net: (params.netFloorArea ?? area) / scales.area };
  editor.addQuantitySet(spaceId, 'Qto_SpaceBaseQuantities', [
    ...(areas ? [
      { name: 'GrossFloorArea', value: areas.gross, quantityType: 'AREA' as const },
      { name: 'NetFloorArea', value: areas.net, quantityType: 'AREA' as const },
    ] : []),
    { name: 'GrossPerimeter', value: n(params.grossPerimeter ?? perimeter), quantityType: 'LENGTH' },
    { name: 'NetPerimeter', value: n(params.netPerimeter ?? perimeter), quantityType: 'LENGTH' },
    { name: 'Height', value: n(params.Height), quantityType: 'LENGTH' },
    ...(scales.volume !== null ? [{ name: 'GrossVolume', value: grossArea * params.Height / scales.volume, quantityType: 'VOLUME' as const }] : []),
  ]);

  // Pset_SpaceCommon — the standard IfcSpace pset, so the space carries real
  // properties (not just an empty schema template). Planned areas mirror the
  // measured ones; EXTERNAL must agree with IsExternal per Pset_SpaceCommon.
  // Split rooms whose source already owns a file Pset_SpaceCommon omit this
  // overlay set so the source's property records can be reused losslessly (#14891).
  if (!options.omitCommonPset) {
    editor.addPropertySet(spaceId, 'Pset_SpaceCommon', [
      { name: 'Reference', value: params.Name ?? '', type: 'LABEL' },
      { name: 'IsExternal', value: PredefinedType === 'EXTERNAL', type: 'BOOLEAN' },
      ...(areas ? [
        { name: 'GrossPlannedArea', value: areas.gross, type: 'REAL' as const },
        { name: 'NetPlannedArea', value: areas.net, type: 'REAL' as const },
      ] : []),
    ]);
  }

  // Space boundaries — one IfcRelSpaceBoundary per bounding element. Attribute
  // order is stable across IFC2X3/IFC4: GlobalId, OwnerHistory, Name,
  // Description, RelatingSpace, RelatedBuildingElement, ConnectionGeometry,
  // PhysicalOrVirtualBoundary, InternalOrExternalBoundary. Connection geometry
  // + internal/external classification are future refinements.
  const spaceBoundaryIds: number[] = [];
  for (const boundary of params.boundaries ?? []) {
    const boundaryId = editor.addEntity('IfcRelSpaceBoundary', [
      generateIfcGuid(anchor.guidRandom),
      ownerHistoryRef(anchor.ownerHistoryId),
      null,
      null,
      `#${spaceId}`,
      `#${boundary.elementId}`,
      null,
      `.${boundary.physicalOrVirtual ?? 'PHYSICAL'}.`,
      `.${boundary.internalOrExternal ?? 'NOTDEFINED'}.`,
    ] as Parameters<StoreEditor['addEntity']>[1]).expressId;
    spaceBoundaryIds.push(boundaryId);
  }

  return {
    spaceId,
    placementId,
    profileId,
    solidId,
    shapeRepId,
    productShapeId,
    relAggregatesId,
    spaceBoundaryIds,
  };
}
