/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * {@link GeorefFacts} from a parsed `IfcDataStore`: every georeferencing
 * source (via the parser's candidates reader), the units, and the coordinate
 * magnitudes read straight from the STEP entities.
 *
 * Reads the file as authored. A caller holding georeference edits (the write
 * API) applies them to the returned facts before diagnosing.
 */

import {
  EntityExtractor,
  extractGeoreferenceCandidatesOnDemand,
  extractGeoreferencingOnDemand,
  forEachTypeId,
  LazyByTypeMap,
  sampleTypeIds,
  type GeoreferenceInfo,
  type IfcDataStore,
  type MapConversion,
  type ProjectedCRS,
} from '@ifc-lite/parser';
import { coordinateMagnitudes, hasPostalAddress, modelContextFacts, rootSpatialPlacements, type EntityReader } from './coordinates.js';
import type { Vec2 } from './types.js';
import type { CrsFact, GeorefFacts, GeoreferenceSourceFact, OperationFact } from './types.js';

export interface CollectGeorefFactsOptions {
  /** Coordinate tuples to sample per family for {@link CoordinateMagnitudes.geometry}; default 2048. */
  maxSampledPoints?: number;
}

function operationFact(conversion: MapConversion, source: OperationFact['source']): OperationFact {
  const fact: OperationFact = {
    source,
    entityId: conversion.id,
    eastings: conversion.eastings,
    northings: conversion.northings,
    orthogonalHeight: conversion.orthogonalHeight,
  };
  if (conversion.xAxisAbscissa !== undefined) fact.xAxisAbscissa = conversion.xAxisAbscissa;
  if (conversion.xAxisOrdinate !== undefined) fact.xAxisOrdinate = conversion.xAxisOrdinate;
  if (conversion.scale !== undefined) fact.scale = conversion.scale;
  if (conversion.factorX !== undefined) fact.factorX = conversion.factorX;
  if (conversion.factorY !== undefined) fact.factorY = conversion.factorY;
  if (conversion.factorZ !== undefined) fact.factorZ = conversion.factorZ;
  return fact;
}

function crsFact(crs: ProjectedCRS, source: CrsFact['source']): CrsFact {
  const fact: CrsFact = { source, entityId: crs.id, name: crs.name };
  for (const key of ['description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone', 'mapUnit', 'wellKnownText'] as const) {
    const value = crs[key];
    if (value !== undefined) fact[key] = value;
  }
  if (crs.mapUnitScale !== undefined) fact.mapUnitScale = crs.mapUnitScale;
  return fact;
}

/**
 * The operation and CRS one reading carries. A rigid operation and a geographic CRS are labelled as such whether an
 * entity or an ePSet (`ePSet_RigidOperation`, `ePSet_GeographicCRS`) carries them, so the checks treat a translation
 * as one and never reproject lon/lat degrees as a projected easting/northing; anything else takes the given label.
 */
function sourceFact(
  info: GeoreferenceInfo | null,
  operation: 'IfcMapConversion' | 'ePSet_MapConversion',
  crs: 'IfcProjectedCRS' | 'ePSet_ProjectedCRS',
): GeoreferenceSourceFact | undefined {
  if (!info) return undefined;
  const out: GeoreferenceSourceFact = {};
  if (info.mapConversion) out.operation = operationFact(info.mapConversion, info.mapConversion.operation === 'rigidOperation' ? 'IfcRigidOperation' : operation);
  if (info.projectedCRS) out.crs = crsFact(info.projectedCRS, info.projectedCRS.kind === 'geographic' ? 'IfcGeographicCRS' : crs);
  return out.operation || out.crs ? out : undefined;
}

/** Bytes scanned for a record's first reference: "#1234567=IFCAXIS2PLACEMENT3D(#1234566," fits easily. */
const FIRST_REFERENCE_SCAN_BYTES = 64;
const OPEN = 0x28; // (
const HASH = 0x23; // #
const SPACE = 0x20;

/** The `#n` right after a record's opening parenthesis, from raw bytes; undefined when the first attribute is not a reference. */
export function firstReferenceIn(bytes: Uint8Array): number | undefined {
  let i = bytes.indexOf(OPEN);
  if (i < 0) return undefined;
  i++;
  while (i < bytes.length && bytes[i] <= SPACE) i++;
  if (bytes[i] !== HASH) return undefined;
  let n = 0;
  let digits = 0;
  for (i++; i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39; i++, digits++) n = n * 10 + (bytes[i] - 0x30);
  // A reference cut by the scan window is not trusted.
  return digits > 0 && i < bytes.length && n > 0 ? n : undefined;
}

interface ByteRangeIndexLike {
  getByteRange(id: number): { byteOffset: number; byteLength: number } | undefined;
}

function hasGetByteRange(index: unknown): index is ByteRangeIndexLike {
  return typeof index === 'object' && index !== null && typeof (index as Partial<ByteRangeIndexLike>).getByteRange === 'function';
}

/** A cached {@link EntityReader} over the store's STEP source. */
export function storeEntityReader(store: IfcDataStore): EntityReader | null {
  const index = store.entityIndex;
  const source = store.source;
  if (!source?.length || !index) return null;
  const extractor = new EntityExtractor(source);
  const cache = new Map<number, { type: string; attributes: unknown[] } | null>();
  // @raw-entity-enumeration-ok diagnoses the file as authored; a caller with georeference edits patches the facts instead
  const byId = index.byId;
  const compactById = hasGetByteRange(byId) ? byId : null;
  const deferredCompact = hasGetByteRange(store.deferredEntityIndex) ? store.deferredEntityIndex : null;
  const refOf = (id: number) => byId.get(id) ?? store.deferredEntityIndex?.get(id);
  const rangeOf = (id: number) =>
    (compactById ? compactById.getByteRange(id) : byId.get(id))
    ?? (deferredCompact ? deferredCompact.getByteRange(id) : store.deferredEntityIndex?.get(id));
  // @raw-entity-enumeration-ok reads the authored STEP records the georeference lives in, not the live (edited) table
  const byType = index.byType;
  const lazyByType = byType instanceof LazyByTypeMap ? byType : null;
  return {
    get(id) {
      let entity = cache.get(id);
      if (entity === undefined) {
        const ref = refOf(id);
        entity = ref ? extractor.extractEntity(ref) : null;
        cache.set(id, entity);
      }
      return entity ?? undefined;
    },
    idsOfType: (type) => byType.get(type) ?? [],
    ...(lazyByType ? {
      forEachIdOfType: (type: string, fn: (id: number) => void) => forEachTypeId(lazyByType, type, fn),
      countOfType: (type: string) => lazyByType.getCount(type),
      sampleIdsOfType: (type: string, max: number, exclude?: ReadonlyMap<number, unknown>) => sampleTypeIds(lazyByType, type, max, exclude),
    } : {}),
    firstReference(id) {
      const range = rangeOf(id);
      if (!range) return undefined;
      return firstReferenceIn(source.slice(range.byteOffset, range.byteOffset + Math.min(range.byteLength, FIRST_REFERENCE_SCAN_BYTES)));
    },
    recordPrefix(id, maxBytes) {
      const range = rangeOf(id);
      if (!range) return undefined;
      return source.decodeUtf8(range.byteOffset, range.byteOffset + Math.min(range.byteLength, maxBytes));
    },
  };
}

/**
 * Collect the facts {@link diagnoseGeoreference} reads. Null for a store with
 * no STEP source (IFCX / tabular stores carry no IFC georeferencing entities).
 */
export function collectGeorefFacts(store: IfcDataStore, options: CollectGeorefFactsOptions = {}): GeorefFacts | null {
  const reader = storeEntityReader(store);
  const candidates = extractGeoreferenceCandidatesOnDemand(store);
  if (!reader || !candidates) return null;

  const facts: GeorefFacts = {
    schemaVersion: store.schemaVersion,
    lengthUnitScale: store.lengthUnitScale ?? 1,
    lengthUnitDeclared: store.lengthUnitSource === 'declared',
  };
  // The georeference of a later project in another length unit, or with units that cannot be read (#14634).
  const own = extractGeoreferencingOnDemand(store)?.projectLengthUnitScale;
  if (own !== undefined && own !== facts.lengthUnitScale) facts.georeferenceLengthUnitScale = own;
  const entities = sourceFact(candidates.entities, 'IfcMapConversion', 'IfcProjectedCRS');
  if (entities) facts.entities = entities;
  const ePSet = sourceFact(candidates.ePSetMapConversion, 'ePSet_MapConversion', 'ePSet_ProjectedCRS');
  if (ePSet) facts.ePSet = ePSet;
  if (candidates.mapConversions.length > 1) {
    facts.additionalMapConversions = candidates.mapConversions.map(({ conversion, targetCRS }) => {
      const source: GeoreferenceSourceFact = { operation: operationFact(conversion, 'IfcMapConversion') };
      if (targetCRS) source.crs = crsFact(targetCRS, targetCRS.kind === 'geographic' ? 'IfcGeographicCRS' : 'IfcProjectedCRS');
      return source;
    });
  }
  const site = candidates.siteLocation?.mapConversion;
  if (site) {
    // The parser's legacy-site reading stores longitude/latitude/elevation in the conversion's slots.
    facts.siteLocation = { siteId: site.id, latitude: site.northings, longitude: site.eastings, elevation: site.orthogonalHeight };
  }
  if (hasPostalAddress(reader)) facts.hasPostalAddress = true;
  Object.assign(facts, modelContextFacts(reader));
  const siteId = site?.id ?? reader.idsOfType('IFCSITE')[0];
  facts.coordinates = coordinateMagnitudes(reader, siteId, options.maxSampledPoints);
  const roots = rootSpatialPlacements(reader);
  if (roots.length > 0) facts.rootSpatialPlacements = roots;
  return facts;
}

/**
 * The 3D model context's authored TrueNorth (x, y), as written, or undefined
 * when the file has no STEP source or leaves TrueNorth unset. The vector is in
 * the context's own XY plane, which is the frame the drawn geometry is in
 * (the WorldCoordinateSystem is not applied to geometry), so it needs no
 * further turn to orient a plan.
 */
export function readModelTrueNorth(store: IfcDataStore): Vec2 | undefined {
  const reader = storeEntityReader(store);
  return reader ? modelContextFacts(reader).trueNorth : undefined;
}
