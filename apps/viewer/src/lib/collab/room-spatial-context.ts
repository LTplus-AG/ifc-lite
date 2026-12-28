/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #6499: immutable spatial facts belong to the model slot, not its GUID roots. */
import { computeTransformMatrix, extractGeoreferencingOnDemand, type GeoreferenceInfo, type IfcDataStore, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import type { AABB, CoordinateInfo, RtcFrame, Vec3 } from '@ifc-lite/geometry';
import type { CollabSession, ModelSlot } from '@ifc-lite/collab';
import type { ViewerModelPayload } from '@/hooks/ingest/viewerModelIngest';
import { positionCompletion } from '@/lib/geo/complete-position';
import { foreignPositionFields, getEffectiveGeoreference, getIfcLengthUnitScale, inferMapUnitScale, type GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import { markGeoreferenceStated, markGeoreferenceUnstated } from '@/lib/geo/georef-edit-refusal';
import { collabNotice, isRoomNoticeError, roomNoticeError } from './collab-notices';
import { roomSymbolicSource } from './room-symbolic-source';

// Older snapshots omit the marker. Never infer authorship from a numeric unit ratio.
type RoomGeoreference = GeoreferenceInfo & { implicitScale?: boolean };

interface RoomSpatialContext {
  version: 1;
  georeferencing: RoomGeoreference | null;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale: number;
}

type SupportedGeorefSource = Exclude<NonNullable<GeoreferenceInfo['source']>, 'rigidOperation'>;
const SUPPORTED_SOURCES: Readonly<Record<SupportedGeorefSource, true>> = {
  mapConversion: true,
  ePSetMapConversion: true,
  siteLocation: true,
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isSupportedSource(value: unknown): value is SupportedGeorefSource {
  return typeof value === 'string' && Object.hasOwn(SUPPORTED_SOURCES, value);
}
function parseVec3(value: unknown): Vec3 | null {
  if (!record(value) || !finite(value.x) || !finite(value.y) || !finite(value.z)) return null;
  return { x: value.x, y: value.y, z: value.z };
}
function parseBounds(value: unknown): AABB | null {
  if (!record(value)) return null;
  const min = parseVec3(value.min);
  const max = parseVec3(value.max);
  if (!min || !max) return null;
  return min.x <= max.x && min.y <= max.y && min.z <= max.z ? { min, max } : null;
}
function parseOptionalFinite(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  return finite(value) ? { ok: true, value } : { ok: false };
}
function parseOptionalString(value: unknown): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  return typeof value === 'string' ? { ok: true, value } : { ok: false };
}
/** Which of `names` a marker lists; `undefined` without one, and `null` for anything else. */
function parseNames<T extends string>(value: unknown, names: readonly T[]): T[] | undefined | null {
  if (value === undefined) return undefined;
  return Array.isArray(value) && value.every((name) => names.includes(name)) ? names.filter((name) => value.includes(name)) : null;
}
function parseMapConversion(value: unknown): MapConversion | null {
  if (!record(value)) return null;
  // A rigid operation is refused whatever carries it: an ePSet_RigidOperation reports the ePSet source (#12262).
  if (value.operation !== undefined) return null;
  if (!finite(value.id) || !finite(value.sourceCRS) || !finite(value.targetCRS)
    || !finite(value.eastings) || !finite(value.northings) || !finite(value.orthogonalHeight)) return null;
  const xAxisAbscissa = parseOptionalFinite(value.xAxisAbscissa);
  const xAxisOrdinate = parseOptionalFinite(value.xAxisOrdinate);
  const scale = parseOptionalFinite(value.scale);
  const factorX = parseOptionalFinite(value.factorX);
  const factorY = parseOptionalFinite(value.factorY);
  const factorZ = parseOptionalFinite(value.factorZ);
  const unstated = parseNames(value.unstated, ['eastings', 'northings', 'orthogonalHeight']);
  const zeroFactors = parseNames(value.zeroFactors, ['factorX', 'factorY', 'factorZ']);
  if (unstated === null || zeroFactors === null) return null;
  if (!xAxisAbscissa.ok || !xAxisOrdinate.ok || !scale.ok || !factorX.ok || !factorY.ok || !factorZ.ok) return null;
  return {
    id: value.id,
    sourceCRS: value.sourceCRS,
    targetCRS: value.targetCRS,
    eastings: value.eastings,
    northings: value.northings,
    orthogonalHeight: value.orthogonalHeight,
    ...(xAxisAbscissa.value !== undefined ? { xAxisAbscissa: xAxisAbscissa.value } : {}),
    ...(xAxisOrdinate.value !== undefined ? { xAxisOrdinate: xAxisOrdinate.value } : {}),
    ...(scale.value !== undefined ? { scale: scale.value } : {}),
    ...(factorX.value !== undefined ? { factorX: factorX.value } : {}),
    ...(factorY.value !== undefined ? { factorY: factorY.value } : {}),
    ...(factorZ.value !== undefined ? { factorZ: factorZ.value } : {}),
    ...(unstated?.length ? { unstated } : {}),
    ...(zeroFactors?.length ? { zeroFactors } : {}),
  };
}
function parseProjectedCrs(value: unknown): ProjectedCRS | null {
  if (!record(value) || !finite(value.id) || typeof value.name !== 'string') return null;
  if (value.kind !== undefined && value.kind !== 'geographic') return null;
  if (value.mapUnitResolved !== undefined && typeof value.mapUnitResolved !== 'boolean') return null;
  const description = parseOptionalString(value.description);
  const geodeticDatum = parseOptionalString(value.geodeticDatum);
  const verticalDatum = parseOptionalString(value.verticalDatum);
  const mapProjection = parseOptionalString(value.mapProjection);
  const mapZone = parseOptionalString(value.mapZone);
  const mapUnit = parseOptionalString(value.mapUnit);
  const wellKnownText = parseOptionalString(value.wellKnownText);
  const mapUnitScale = parseOptionalFinite(value.mapUnitScale);
  if (!description.ok || !geodeticDatum.ok || !verticalDatum.ok || !mapProjection.ok
    || !mapZone.ok || !mapUnit.ok || !wellKnownText.ok || !mapUnitScale.ok) return null;
  if (mapUnitScale.value !== undefined && mapUnitScale.value <= 0) return null;
  return {
    id: value.id,
    name: value.name,
    ...(value.kind !== undefined ? { kind: value.kind } : {}),
    ...(description.value !== undefined ? { description: description.value } : {}),
    ...(geodeticDatum.value !== undefined ? { geodeticDatum: geodeticDatum.value } : {}),
    ...(verticalDatum.value !== undefined ? { verticalDatum: verticalDatum.value } : {}),
    ...(mapProjection.value !== undefined ? { mapProjection: mapProjection.value } : {}),
    ...(mapZone.value !== undefined ? { mapZone: mapZone.value } : {}),
    ...(mapUnit.value !== undefined ? { mapUnit: mapUnit.value } : {}),
    ...(mapUnitScale.value !== undefined ? { mapUnitScale: mapUnitScale.value } : {}),
    ...(value.mapUnitResolved !== undefined ? { mapUnitResolved: value.mapUnitResolved } : {}),
    ...(wellKnownText.value !== undefined ? { wellKnownText: wellKnownText.value } : {}),
  };
}
function parseGeoreference(value: unknown): { ok: true; value: RoomGeoreference | null } | { ok: false } {
  if (value === null) return { ok: true, value: null };
  if (!record(value) || typeof value.hasGeoreference !== 'boolean') return { ok: false };
  let source: SupportedGeorefSource | undefined;
  if (value.source !== undefined) {
    if (!isSupportedSource(value.source)) return { ok: false };
    source = value.source;
  }
  let mapConversion: MapConversion | undefined;
  if (value.mapConversion !== undefined) {
    const parsed = parseMapConversion(value.mapConversion);
    if (!parsed) return { ok: false };
    mapConversion = parsed;
  }
  if (value.implicitScale !== undefined && typeof value.implicitScale !== 'boolean') return { ok: false };
  if (value.implicitScale && mapConversion?.scale === undefined) return { ok: false };
  let projectedCRS: ProjectedCRS | undefined;
  if (value.projectedCRS !== undefined) {
    const parsed = parseProjectedCrs(value.projectedCRS);
    if (!parsed) return { ok: false };
    projectedCRS = parsed;
  }
  let transformMatrix: number[] | undefined;
  if (value.transformMatrix !== undefined) {
    if (!Array.isArray(value.transformMatrix) || value.transformMatrix.length !== 16 || !value.transformMatrix.every(finite)) {
      return { ok: false };
    }
    transformMatrix = [...value.transformMatrix];
  }
  return {
    ok: true,
    value: {
      hasGeoreference: value.hasGeoreference,
      ...(value.implicitScale ? { implicitScale: true } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(mapConversion !== undefined ? { mapConversion } : {}),
      ...(projectedCRS !== undefined ? { projectedCRS } : {}),
      ...(transformMatrix !== undefined ? { transformMatrix } : {}),
    },
  };
}
function parseCoordinateInfo(value: unknown): CoordinateInfo | null {
  if (!record(value) || typeof value.hasLargeCoordinates !== 'boolean') return null;
  const originShift = parseVec3(value.originShift);
  const originalBounds = parseBounds(value.originalBounds);
  const shiftedBounds = parseBounds(value.shiftedBounds);
  if (!originShift || !originalBounds || !shiftedBounds) return null;
  const buildingRotation = parseOptionalFinite(value.buildingRotation);
  const lengthUnitScale = parseOptionalFinite(value.lengthUnitScale);
  const boundsRecoveryFallbackCount = parseOptionalFinite(value.boundsRecoveryFallbackCount);
  if (!buildingRotation.ok || !lengthUnitScale.ok || !boundsRecoveryFallbackCount.ok) return null;
  if (lengthUnitScale.value !== undefined && lengthUnitScale.value <= 0) return null;
  let wasmRtcOffset: Vec3 | undefined;
  if (value.wasmRtcOffset !== undefined) {
    wasmRtcOffset = parseVec3(value.wasmRtcOffset) ?? undefined;
    if (!wasmRtcOffset) return null;
  }
  let wasmRtcFrame: RtcFrame | undefined;
  if (value.wasmRtcFrame !== undefined) {
    const frameVec = parseVec3(value.wasmRtcFrame);
    if (!frameVec || !record(value.wasmRtcFrame) || typeof value.wasmRtcFrame.needsShift !== 'boolean') return null;
    wasmRtcFrame = { ...frameVec, needsShift: value.wasmRtcFrame.needsShift };
  }
  let siteOrigin: Vec3 | undefined;
  if (value.siteOrigin !== undefined) {
    const parsed = parseVec3(value.siteOrigin);
    if (!parsed) return null;
    siteOrigin = parsed;
  }
  return {
    originShift,
    originalBounds,
    shiftedBounds,
    hasLargeCoordinates: value.hasLargeCoordinates,
    ...(boundsRecoveryFallbackCount.value !== undefined ? { boundsRecoveryFallbackCount: boundsRecoveryFallbackCount.value } : {}),
    ...(wasmRtcOffset !== undefined ? { wasmRtcOffset } : {}),
    ...(wasmRtcFrame !== undefined ? { wasmRtcFrame } : {}),
    ...(buildingRotation.value !== undefined ? { buildingRotation: buildingRotation.value } : {}),
    ...(siteOrigin !== undefined ? { siteOrigin } : {}),
    ...(lengthUnitScale.value !== undefined ? { lengthUnitScale: lengthUnitScale.value } : {}),
  };
}

/** One validator for owner writes and untrusted persisted/remote slot reads. */
export function decodeRoomSpatialContext(value: unknown): RoomSpatialContext | undefined {
  if (value === undefined) return undefined; // Rooms created before #6499 retain their zero frame.
  const invalid = () => roomNoticeError(collabNotice.spatialInvalid());
  if (!record(value) || value.version !== 1 || !finite(value.lengthUnitScale) || value.lengthUnitScale <= 0) {
    throw invalid();
  }
  const georeferencing = parseGeoreference(value.georeferencing);
  if (!georeferencing.ok) throw invalid();
  let coordinateInfo: CoordinateInfo | undefined;
  if (value.coordinateInfo !== undefined) {
    const parsed = parseCoordinateInfo(value.coordinateInfo);
    if (!parsed) throw invalid();
    coordinateInfo = parsed;
  }
  return {
    version: 1,
    georeferencing: georeferencing.value,
    ...(coordinateInfo !== undefined ? { coordinateInfo } : {}),
    lengthUnitScale: value.lengthUnitScale,
  };
}

/** JSON copy: Yjs records are immutable values and must not alias the owner's live frame. */
export function createRoomSpatialContext(
  store: IfcDataStore,
  frame?: CoordinateInfo,
  mutations?: GeorefMutationDataLike,
): Record<string, unknown> {
  const effective = getEffectiveGeoreference(store, frame, mutations);
  const original: RoomGeoreference | null = extractGeoreferencingOnDemand(store);
  const implicitScale = mutations?.mapConversion?.scale === undefined
    ? original?.implicitScale
    : mutations.implicitMapConversion?.includes('scale') && !mutations.explicitMapConversion?.includes('scale');
  const georeferencing = effective ? {
    ...(implicitScale ? { implicitScale: true } : {}),
    hasGeoreference: effective.hasGeoreference,
    mapConversion: effective.mapConversion,
    projectedCRS: effective.projectedCRS,
    source: effective.source,
    transformMatrix: effective.mapConversion ? computeTransformMatrix(effective.mapConversion) : effective.transformMatrix,
  } : original;
  const value: RoomSpatialContext = { version: 1, georeferencing, coordinateInfo: frame, lengthUnitScale: getIfcLengthUnitScale(store) };
  // Validate before stringify, which otherwise converts non-finite numbers into null.
  decodeRoomSpatialContext(value);
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * Authoritative room facts do not inherit local coordinate defaults. A surviving native CRS can be updated without
 * inventing a conversion; a recipient with no such source record needs an explicit complete position for export.
 */
export function receivedGeorefMutations(
  georeferencing: Pick<RoomGeoreference, 'mapConversion' | 'projectedCRS' | 'implicitScale'>,
  store?: IfcDataStore | null,
  view?: { isDeleted(id: number): boolean },
): GeorefMutationDataLike {
  const pending = { mapConversion: georeferencing.mapConversion, projectedCRS: georeferencing.projectedCRS };
  const completion = positionCompletion(store, pending, view, { inheritSourcePosition: false });
  const mapConversion = completion.length
    ? { ...pending.mapConversion, ...Object.fromEntries(completion.map(({ field, value }) => [field, value])) }
    : pending.mapConversion;
  const roomMap = georeferencing.mapConversion;
  const roomUnstated = roomMap?.unstated ?? [];
  const sourceGeo = store?.sourceGeoreferencing !== undefined
    ? store.sourceGeoreferencing
    : (store ? extractGeoreferencingOnDemand(store) : null);
  // The restored store already carries the unreadable unit. Replaying its display label as an edit
  // would turn a peer's datum change into a choice of METRE and replace the native STEP reference.
  const sourceCrs = sourceGeo?.projectedCRS;
  const roomCrs = pending.projectedCRS;
  // A guest can join during a pick and remember that pick as the source. A readable label marked
  // unresolved is still a fallback after undo; an actual edit to a readable unit clears that marker.
  if (roomCrs?.mapUnitResolved === false && (inferMapUnitScale(roomCrs.mapUnit) !== undefined
    || (sourceCrs?.mapUnitResolved === false && roomCrs.mapUnit === sourceCrs.mapUnit))) {
    pending.projectedCRS = { ...roomCrs };
    delete pending.projectedCRS.mapUnit;
    delete pending.projectedCRS.mapUnitResolved;
  }
  const sourceMap = sourceGeo?.mapConversion;
  const sourceUnstated = sourceMap?.unstated ?? [];
  const foreign = foreignPositionFields(sourceGeo, georeferencing.projectedCRS);
  const positionFields = ['eastings', 'northings', 'orthogonalHeight'] as const;
  const explicit = roomMap
    ? positionFields.filter((field) =>
      finite(roomMap[field])
      && !roomUnstated.includes(field)
      && (sourceUnstated.includes(field) || foreign.includes(field) || roomMap[field] !== sourceMap?.[field]))
    : [];
  const implicit: (keyof MapConversion)[] = [...new Set([...roomUnstated, ...completion.map(({ field }) => field)])];
  if (georeferencing.implicitScale && roomMap?.scale !== undefined) implicit.push('scale');
  return {
    ...pending,
    mapConversion,
    ...(explicit.length ? { explicitMapConversion: explicit } : {}),
    ...(implicit.length ? { implicitMapConversion: implicit } : {}),
  };
}

/** STEP resource ids have no counterpart in a root-only room snapshot. */
export function roomGeoreference(georef: GeoreferenceInfo | null): GeoreferenceInfo | null {
  return georef ? {
    ...georef,
    mapConversion: georef.mapConversion ? { ...georef.mapConversion, id: 0, sourceCRS: 0, targetCRS: 0 } : undefined,
    projectedCRS: georef.projectedCRS ? { ...georef.projectedCRS, id: 0 } : undefined,
  } : null;
}

// Nullable received facts do not delete the native source's resource identity.
// Keep only proven ids, not an old visible georeference or a store-owning ref.
type NativeResourceIds = {
  mapConversion?: Pick<NonNullable<GeoreferenceInfo['mapConversion']>, 'id' | 'sourceCRS' | 'targetCRS'>;
  projectedCRS?: Pick<NonNullable<GeoreferenceInfo['projectedCRS']>, 'id'>;
};
const nativeResourceIds = new WeakMap<IfcDataStore, NativeResourceIds>();
const nativeConversion = (store: IfcDataStore, id: number): boolean =>
  ['IfcMapConversion', 'IfcMapConversionScaled'].includes(store.entities.getTypeName(id));

/** Restore format-independent facts before registering the reconstructed model. */
export function restoreRoomSpatialFacts(store: IfcDataStore, context: RoomSpatialContext): void {
  const previous = extractGeoreferencingOnDemand(store);
  const resources = { ...nativeResourceIds.get(store) };
  if (previous?.mapConversion && nativeConversion(store, previous.mapConversion.id)) {
    const { id, sourceCRS, targetCRS } = previous.mapConversion;
    resources.mapConversion = { id, sourceCRS, targetCRS };
  }
  if (previous?.projectedCRS && store.entities.getTypeName(previous.projectedCRS.id) === 'IfcProjectedCRS') {
    resources.projectedCRS = { id: previous.projectedCRS.id };
  }
  if (resources.mapConversion || resources.projectedCRS) nativeResourceIds.set(store, resources);
  const georef = roomGeoreference(structuredClone(context.georeferencing));
  // Only a native store can prove these ids still refer to its resource rows.
  // Dense recipient stores keep zero ids even when a source blob is attached.
  if (georef?.mapConversion && resources.mapConversion && nativeConversion(store, resources.mapConversion.id)) {
    Object.assign(georef.mapConversion, resources.mapConversion);
  }
  if (georef?.projectedCRS && resources.projectedCRS
    && store.entities.getTypeName(resources.projectedCRS.id) === 'IfcProjectedCRS') {
    georef.projectedCRS.id = resources.projectedCRS.id;
  }
  // The nodes of the file that carry it, which an export has to use again (#14805).
  if (georef && previous?.ifcxPaths) georef.ifcxPaths = previous.ifcxPaths;
  store.georeferencing = georef;
  markGeoreferenceStated(store);
  store.lengthUnitScale = context.lengthUnitScale;
}

/** Stores rebuilt from the room: they know the position only from its facts, unlike the owner's, who can write damaged ones again. */
const rebuiltFromRoom = new WeakSet<IfcDataStore>();

/** The facts of a room model became unreadable or went away: until readable ones arrive nobody may edit from the old ones. True when that applies. */
export function forgetRoomSpatialFacts(store: IfcDataStore | null): boolean {
  if (!store || !rebuiltFromRoom.has(store)) return false;
  markGeoreferenceUnstated(store);
  return true;
}

/** What the room says at this moment. A slot listed when a rebuild began can be older: the facts may have changed while it ran. */
export function currentSpatialFacts(doc: CollabSession['doc'], { slotId }: ModelSlot): { spatialContext?: unknown } {
  return { spatialContext: doc.getMap<{ spatialContext?: unknown } | undefined>('models').get(slotId)?.spatialContext };
}

export function applyRoomSpatialContext(payload: ViewerModelPayload, slot: { spatialContext?: unknown }, notify: (message: string) => void): void {
  rebuiltFromRoom.add(payload.dataStore);
  try {
    const decoded = decodeRoomSpatialContext(slot.spatialContext);
    const context = decoded ? structuredClone(decoded) : undefined;
    if (!context) {
      // Neither the room nor an attached file says: an edit would be completed with 0 (#14602).
      if (payload.dataStore.georeferencing === undefined) markGeoreferenceUnstated(payload.dataStore);
      return;
    }
    restoreRoomSpatialFacts(payload.dataStore, context);
    if (context.coordinateInfo) {
      payload.geometryResult.coordinateInfo = context.coordinateInfo;
      const symbolic = roomSymbolicSource(payload.dataStore);
      if (symbolic) {
        symbolic.rtcFrame = context.coordinateInfo.wasmRtcFrame;
        symbolic.originShift = context.coordinateInfo.originShift;
        symbolic.legacyRtcOffset = context.coordinateInfo.wasmRtcFrame ? undefined : context.coordinateInfo.wasmRtcOffset;
      }
    }
  } catch (error) {
    // Also with the file attached: the owner may have changed its position since.
    markGeoreferenceUnstated(payload.dataStore);
    if (!isRoomNoticeError(error)) console.warn('[collab] room spatial context could not be applied:', error);
    notify(isRoomNoticeError(error) ? error.message : collabNotice.spatialNotApplied());
  }
}
