/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCrsEngine, type CrsEngine } from './transformer.js';
import { resolveOperationFrame } from './operation-frame.js';
import type { WktBoundingBox } from './spatial-wkt.js';
import type { TransformOperationMetadata, TransformOperationRequest, TransformOperationResult, TransformRefusalReason } from './operation-types.js';

function within(area: WktBoundingBox | null, lon: number, lat: number): boolean {
  return area === null || (lat >= area.south && lat <= area.north
    && (area.west <= area.east ? lon >= area.west && lon <= area.east : lon >= area.west || lon <= area.east));
}

/** The engine suffix isolates loaded grids; it is not part of operation identity. */
function stableDefinition(definition: string): string { return definition.replace(/~engine\d+/g, ''); }

/** Stable local description fingerprint; not a cryptographic signature or EPSG operation identifier. */
function identity(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return `ifc-lite:horizontal-v1:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Resolve source-to-target placement through the existing CRS engine. No network
 * unless the supplied engine has loaders. Vertical coordinates remain unchanged
 * unless a verified `verticalGrid` shift pin is supplied.
 * A finite requested tolerance is a requirement, not an accuracy claim: cross-CRS
 * operations need explicit permission when their conversion accuracy is unknown.
 */
export async function resolveTransformOperation(
  request: TransformOperationRequest, engine: CrsEngine = createCrsEngine(),
): Promise<TransformOperationResult> {
  const refuse = (reason: TransformRefusalReason): TransformOperationResult => ({ kind: 'refused', reason });
  if (!Number.isFinite(request.requestedToleranceMetres) || request.requestedToleranceMetres < 0
    || (request.sourceAccuracyMetres !== undefined
      && (!Number.isFinite(request.sourceAccuracyMetres) || request.sourceAccuracyMetres < 0))) return refuse('invalid-request');
  const source = await resolveOperationFrame(request.source, engine);
  if (source.kind === 'refused') return source;
  const target = await resolveOperationFrame(request.target, engine);
  if (target.kind === 'refused') return target;
  const [s, t] = [source.frame, target.frame];
  if (!Number.isFinite(s.verticalUnitToMetres) || s.verticalUnitToMetres <= 0
    || !Number.isFinite(t.verticalUnitToMetres) || t.verticalUnitToMetres <= 0) {
    return refuse('unsupported-unit');
  }
  let verticalRefusal: TransformRefusalReason | null = null;
  let verticalGridApplied: { grid: NonNullable<TransformOperationRequest['verticalGrid']>; sign: 1 | -1 } | null = null;
  if (s.verticalCrsId === null || t.verticalCrsId === null) verticalRefusal = 'vertical-unknown';
  else if (s.verticalCrsId !== t.verticalCrsId) {
    const g = request.verticalGrid;
    if (g && Number.isFinite(g.accuracyMetres) && g.accuracyMetres >= 0 && /^[a-f0-9]{64}$/i.test(g.sha256)) {
      if (g.sourceVerticalCrs === s.verticalCrsId && g.targetVerticalCrs === t.verticalCrsId) {
        verticalGridApplied = { grid: g, sign: 1 };
      } else if (g.sourceVerticalCrs === t.verticalCrsId && g.targetVerticalCrs === s.verticalCrsId) {
        verticalGridApplied = { grid: g, sign: -1 };
      } else {
        verticalRefusal = 'vertical-mismatch';
      }
    } else {
      verticalRefusal = 'vertical-mismatch';
    }
  } else if (s.verticalUnitToMetres !== t.verticalUnitToMetres) verticalRefusal = 'vertical-unit-mismatch';
  if (verticalRefusal && request.verticalPolicy !== 'context-preview-unconverted') return refuse(verticalRefusal);

  // Identity must compare the actual operation definition, not just nominal EPSG ids:
  // a WKT can override an EPSG CRS's datum operation. Avoid a lossy WGS84 pivot.
  // Vertical shift grids also evaluate in WGS84, so an active grid still requires
  // an authorized horizontal lookup before certifying conversion accuracy.
  const sameCrs = source.transformer.definition === target.transformer.definition;
  const horizontalLookups = sameCrs ? (verticalGridApplied ? [source] : []) : [source, target];
  if (horizontalLookups.some(({ placementDatumShift }) => placementDatumShift === 'grid-unavailable'
    || (placementDatumShift === 'helmert-approximation' && !request.allowApproximate))) {
    return refuse('required-grid-unavailable');
  }
  const conversionMetres = sameCrs
    ? (verticalGridApplied
      ? (source.transformer.datumShift === 'as-defined' ? verticalGridApplied.grid.accuracyMetres : null)
      : 0)
    : null;
  const toleranceMet = conversionMetres !== null && conversionMetres <= request.requestedToleranceMetres;
  if (!toleranceMet && request.accuracyPolicy !== 'allow-unestablished') return refuse('accuracy-unestablished');
  const definitions = [stableDefinition(source.transformer.definition), stableDefinition(target.transformer.definition)] as const;
  const method = sameCrs ? 'same-crs-normalization' : 'horizontal-via-wgs84';
  const grids = [...new Set([
    ...definitions.flatMap((definition) =>
      /(?:^|\s)\+nadgrids=([^\s]+)/.exec(definition)?.[1]?.split(',') ?? []),
    ...(verticalGridApplied ? [verticalGridApplied.grid.gridId] : []),
  ])];
  const gridDigests = verticalGridApplied ? [verticalGridApplied.grid.sha256] as const : null;
  const verticalStatus = verticalGridApplied
    ? 'grid-converted' as const
    : verticalRefusal ? 'assumed-unconverted' as const : 'unchanged-compatible' as const;
  const outputHeightReference = verticalGridApplied
    ? { datum: t.verticalCrsId, unitToMetres: t.verticalUnitToMetres }
    : { datum: s.verticalCrsId, unitToMetres: s.verticalUnitToMetres };
  const operation: TransformOperationMetadata = {
    id: identity(JSON.stringify({ definitions, source: s, target: t, method, verticalRefusal, gridDigests })),
    description: `${s.horizontalCrsId ?? 'WKT CRS'} to ${t.horizontalCrsId ?? 'WKT CRS'}; ${method}; ${verticalGridApplied ? `Z via ${verticalGridApplied.grid.gridId}` : 'Z unchanged'}`,
    source: s, target: t,
    provenance: {
      backend: '@ifc-lite/geo' as const, method, definitions,
      datumShifts: [source.transformer.datumShift, target.transformer.datumShift] as const,
      grids, gridDigests, coordinateEpoch: null,
    },
    accuracy: {
      conversionMetres,
      sourceMetres: request.sourceAccuracyMetres ?? null,
      requestedToleranceMetres: request.requestedToleranceMetres,
      toleranceStatus: toleranceMet ? 'met' as const : 'unestablished' as const,
    },
    verticalStatus,
    outputHeightReference,
    trustedForAnalysis: toleranceMet && verticalRefusal === null,
  };
  return {
    kind: 'supported', operation,
    transform([a, b, z]) {
      if (!Number.isFinite(a) || !Number.isFinite(b) || (z !== undefined && !Number.isFinite(z))) return null;
      const swapSource = s.axisOrder === 'north-east';
      const x = (swapSource ? b : a) * source.scale;
      const y = (swapSource ? a : b) * source.scale;
      let outputX = x, outputY = y;
      let wgs84: readonly [number, number] | readonly [number, number, number] | null = null;
      if (sameCrs) {
        if (s.areaOfUse || t.areaOfUse || source.transformer.kind === 'geographic' || (verticalGridApplied && z !== undefined)) {
          wgs84 = source.transformer.toWgs84([x, y]);
          if (!wgs84 || !within(s.areaOfUse, wgs84[0], wgs84[1]) || !within(t.areaOfUse, wgs84[0], wgs84[1])) return null;
        }
      } else {
        wgs84 = source.transformer.toWgs84([x, y]);
        if (!wgs84 || !within(s.areaOfUse, wgs84[0], wgs84[1]) || !within(t.areaOfUse, wgs84[0], wgs84[1])) return null;
        const projected = target.transformer.fromWgs84(wgs84);
        if (!projected) return null;
        outputX = projected[0];
        outputY = projected[1];
      }
      const east = outputX / target.scale;
      const north = outputY / target.scale;
      if (!Number.isFinite(east) || !Number.isFinite(north)) return null;
      const swapTarget = t.axisOrder === 'north-east';
      const first = swapTarget ? north : east;
      const second = swapTarget ? east : north;
      if (z === undefined) return [first, second];
      if (verticalGridApplied) {
        if (!wgs84) return null;
        const shift = verticalGridApplied.grid.evaluate(wgs84[0], wgs84[1]);
        if (shift === null || !Number.isFinite(shift)) return null;
        const convertedZ = (z * s.verticalUnitToMetres + verticalGridApplied.sign * shift) / t.verticalUnitToMetres;
        if (!Number.isFinite(convertedZ)) return null;
        return [first, second, convertedZ];
      }
      return [first, second, z];
    },
  };
}
