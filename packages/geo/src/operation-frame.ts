/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createEpsgCrsCatalog, lookupEpsgByCode } from '@ifc-lite/data';
import { extractWktBoundingBox, extractWktHorizontalCrs, extractWktSpatialMetadata } from './spatial-wkt.js';
import { placementDatumShiftOf, type CrsDatumShift, type CrsEngine, type CrsTransformer } from './transformer.js';
import type { NormalizedTransformFrame, TransformFrame, TransformRefusalReason } from './operation-types.js';

interface ResolvedFrame {
  kind: 'resolved';
  frame: NormalizedTransformFrame;
  transformer: CrsTransformer;
  placementDatumShift: CrsDatumShift;
  scale: number;
}

let catalogPromise: ReturnType<typeof createEpsgCrsCatalog> | undefined;

/** EPSG:7415 = Amersfoort / RD New + NAP height (EPSG horizontal 28992, vertical 5709). */
const COMPOUNDS: Readonly<Record<string, readonly [number, string]>> = { '7415': [28992, 'EPSG:5709'] };

export async function resolveOperationFrame(
  input: TransformFrame, engine: CrsEngine,
): Promise<ResolvedFrame | { kind: 'refused'; reason: TransformRefusalReason }> {
  if (input.coordinateEpoch !== undefined) return { kind: 'refused', reason: 'unsupported-epoch' };
  const wkt = input.crs.wkt;
  const metadata = wkt ? extractWktSpatialMetadata(wkt) : undefined;
  const catalog = await (catalogPromise ??= createEpsgCrsCatalog());
  // Reuse the catalog's anchored EPSG/URN/name parser. URI wrapping is lexical only.
  const label = String(input.crs.epsg ?? input.crs.name ?? '').trim();
  const uri = /^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\/(\d+)$/i.exec(label);
  const resolvedCode = catalog.resolveName(uri ? `EPSG:${uri[1]}` : label);
  let crs = !wkt && resolvedCode !== undefined ? { epsg: resolvedCode } : input.crs;
  let verticalId = metadata?.verticalId ?? null;
  const rawId = resolvedCode === undefined ? undefined : String(resolvedCode);
  if (!wkt && rawId) {
    const compound = COMPOUNDS[rawId];
    if (compound) {
      crs = { epsg: compound[0] };
      verticalId = compound[1];
    } else if ((await lookupEpsgByCode(rawId))?.kind === 'Compound') {
      return { kind: 'refused', reason: 'unsupported-compound' };
    }
  }
  if (wkt && /^\s*(?:COMPOUNDCRS|COMPD_CS)\s*\[/i.test(wkt)) {
    const horizontal = extractWktHorizontalCrs(wkt);
    if (!horizontal) return { kind: 'refused', reason: 'unsupported-compound' };
    crs = { wkt: horizontal };
  }
  if (verticalId && input.vertical && input.vertical.datum !== verticalId) {
    return { kind: 'refused', reason: 'vertical-declaration-conflict' };
  }
  const transformer = await engine.resolveCrs(crs);
  if (!transformer) return { kind: 'refused', reason: 'unsupported-crs' };
  const axes = metadata?.axes;
  if (axes && (axes[2] !== 'up' || !['east,north', 'north,east'].includes(axes.slice(0, 2).join(',')))) {
    return { kind: 'refused', reason: 'unsupported-axis' };
  }
  const nativeUnit = transformer.kind === 'geographic' ? null
    : metadata?.horizontalUnitToMetres ?? transformer.linearUnit?.toMetres ?? null;
  if (transformer.kind === 'projected' && nativeUnit === null) return { kind: 'refused', reason: 'unsupported-unit' };
  const verticalUnit = input.vertical?.unitToMetres ?? metadata?.verticalUnitToMetres ?? 1;
  if (!Number.isFinite(verticalUnit) || verticalUnit <= 0) return { kind: 'refused', reason: 'unsupported-unit' };
  if (input.vertical && metadata?.verticalUnitToMetres !== undefined
    && input.vertical.unitToMetres !== metadata.verticalUnitToMetres) {
    return { kind: 'refused', reason: 'vertical-declaration-conflict' };
  }
  const horizontalUnit = input.horizontalUnit ?? 'native';
  const catalogArea = transformer.epsg === null ? undefined : catalog.lookup(transformer.epsg)?.areaOfUse;
  const area = (wkt ? extractWktBoundingBox(wkt) : undefined) ?? catalogArea;
  return {
    kind: 'resolved', transformer,
    placementDatumShift: placementDatumShiftOf(transformer),
    scale: horizontalUnit === 'metre' || transformer.kind === 'geographic' ? 1 : nativeUnit!,
    frame: {
      horizontalCrsId: transformer.epsg === null ? metadata?.horizontalId ?? null : `EPSG:${transformer.epsg}`,
      verticalCrsId: input.vertical?.datum ?? verticalId,
      nativeUnitToMetres: nativeUnit,
      horizontalKind: transformer.kind,
      axisOrder: input.axisOrder ?? (axes?.[0] === 'north' ? 'north-east' : 'east-north'),
      horizontalUnit,
      verticalUnitToMetres: verticalUnit,
      areaOfUse: area ? { west: area.west, south: area.south, east: area.east, north: area.north } : null,
      coordinateEpoch: null,
    },
  };
}
