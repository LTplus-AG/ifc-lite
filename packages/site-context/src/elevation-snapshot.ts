/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import { readElevationMosaic } from './providers/elevation-mosaic.js';
import { planElevationWindowCoverage } from './providers/elevation-coverage.js';
import { contextSnapshotFromCityModel, type CityModelData } from './city-model.js';
import type { ContextSnapshot } from './snapshot-types.js';
import type { ElevationWindowGrid, ElevationWindowOptions } from './providers/elevation-types.js';

export interface ElevationSnapshotOptions {
  query: ElevationWindowOptions;
  buildHeightGrid(bytes: Uint8Array): CityModelData;
  /** Optional qualified same-lattice border stitcher (`buildHeightGridSeamBytes`). */
  buildHeightGridSeam?(bytes: Uint8Array): CityModelData | null;
  decoderVersion: string;
}

interface ProjectedGridData {
  grid: ElevationWindowGrid;
  width: number;
  height: number;
  positions: number[][];
  valid: boolean[];
  latticeKey: { crs: string; vertical_crs: string; source_kind: string; sampling: string };
}

/** Bounded COG window -> existing geo operation -> the shared Rust terrain mesher. */
export async function prepareElevationSnapshot(options: ElevationSnapshotOptions): Promise<ContextSnapshot> {
  const { bounds } = options.query;
  const target = elevationTargetFrame(bounds);
  const result = await readElevationMosaic(options.query);
  if (!result.grids.length) throw new Error(`Elevation unavailable: ${result.gaps.map(gap => `${gap.code}: ${gap.message}`).join('; ')}`);
  const decoded: Array<{ snapshot: ContextSnapshot; projected: ProjectedGridData }> = [];
  for (const grid of result.grids) {
    const query: [number, number, number, number] = [Math.max(bounds[0], grid.source.bounds[0]), Math.max(bounds[1], grid.source.bounds[1]),
      Math.min(bounds[2], grid.source.bounds[2]), Math.min(bounds[3], grid.source.bounds[3])];
    decoded.push(await decodeGrid(grid, query, target, result.transport, options));
  }
  const snapshots = decoded.map((d) => d.snapshot);
  const snapshot = snapshots[0];
  let bridgedSeams = 0;
  if (decoded.length > 1 && options.buildHeightGridSeam) {
    for (let i = 0; i < decoded.length; i++) {
      for (let j = i + 1; j < decoded.length; j++) {
        const a = decoded[i].projected;
        const b = decoded[j].projected;
        const ew = Math.abs(a.grid.source.bounds[2] - b.grid.source.bounds[0]) < 1e-6 && a.grid.source.bounds[1] === b.grid.source.bounds[1];
        const we = Math.abs(b.grid.source.bounds[2] - a.grid.source.bounds[0]) < 1e-6 && a.grid.source.bounds[1] === b.grid.source.bounds[1];
        const ns = Math.abs(a.grid.source.bounds[1] - b.grid.source.bounds[3]) < 1e-6 && a.grid.source.bounds[0] === b.grid.source.bounds[0];
        const sn = Math.abs(b.grid.source.bounds[1] - a.grid.source.bounds[3]) < 1e-6 && a.grid.source.bounds[0] === b.grid.source.bounds[0];
        const pair: [ProjectedGridData, ProjectedGridData, 'east-west' | 'north-south'] | null =
          ew ? [a, b, 'east-west'] : we ? [b, a, 'east-west'] : ns ? [a, b, 'north-south'] : sn ? [b, a, 'north-south'] : null;
        if (!pair) continue;
        const [first, second, side] = pair;
        const seamPayload = new TextEncoder().encode(JSON.stringify({
          side, key_a: first.latticeKey, key_b: second.latticeKey, max_spacing_m: 1500,
          grid_a: { width: first.width, height: first.height, positions: first.positions, valid: first.valid, metadata: {} },
          grid_b: { width: second.width, height: second.height, positions: second.positions, valid: second.valid, metadata: {} },
        }));
        const seamModel = options.buildHeightGridSeam(seamPayload);
        if (seamModel && seamModel.features.length > 0) {
          const seamSnap = await contextSnapshotFromCityModel(seamModel, {
            id: `seam:${first.grid.source.id}:${second.grid.source.id}`,
            name: 'Qualified terrain seam bridge',
            format: 'HeightGrid',
            providerId: 'copernicus',
            datasetId: `${first.grid.source.id}+${second.grid.source.id}`,
            release: first.grid.source.revision,
            rights: first.grid.source.rights,
            outputFrame: { crs: target, verticalCrs: first.grid.frame.verticalCrs },
            originalFrame: first.grid.frame,
            operation: { kind: 'identity', description: 'Same-lattice border bridge between compatible adjacent grids; no interpolation.', accuracyMetres: null },
          });
          snapshots.push(seamSnap);
          bridgedSeams++;
        }
      }
    }
  }
  if (snapshots.length > 1 || result.gaps.length) {
    const layer = snapshot.layers[0];
    layer.features = snapshots.flatMap(item => item.layers[0].features);
    layer.attribution = snapshots.flatMap(item => item.layers[0].attribution);
    layer.issues = snapshots.flatMap(item => item.layers[0].issues);
    const seamPolicy = bridgedSeams > 0 ? 'qualified-same-lattice-border-bridge' : result.seamPolicy;
    layer.complete = result.gaps.length === 0 && bridgedSeams >= decoded.length - 1 && snapshots.every(item => item.layers[0].complete);
    layer.coverage = { status: layer.complete ? 'complete' : 'partial', requestedExtent: null, receivedExtent: null,
      reasons: [...result.gaps.map(gap => `${gap.code}: ${gap.message}`),
        ...(decoded.length > 1 && bridgedSeams === 0 ? ['Independent source lattices retain open centre-to-centre seams; no interpolation or welding.'] : [])] };
    snapshot.sources = snapshots.flatMap(item => item.sources);
    layer.provenance = { ...layer.provenance, mosaic: { seamPolicy, bridgedSeams,
      gaps: result.gaps.map(gap => ({ bounds: [...gap.bounds], sourceId: gap.sourceId, code: gap.code, message: gap.message })) } };
  }
  return snapshot;
}

/** A finite snapshot uses one UTM applicability partition; corridors split separately. */
export function elevationTargetFrame(bounds: readonly [number, number, number, number]): string {
  const zone = (longitude: number) => Math.min(60, Math.floor((longitude + 180) / 6) + 1);
  if (bounds[0] > bounds[2] || zone(bounds[0]) !== zone(bounds[2]) || bounds[1] < -80 || bounds[3] > 84
    || (bounds[1] < 0 && bounds[3] >= 0)) throw new Error('Elevation query requires separate UTM/hemisphere applicability partitions');
  return `EPSG:${(bounds[1] >= 0 ? 32600 : 32700) + zone((bounds[0] + bounds[2]) / 2)}`;
}

async function decodeGrid(grid: ElevationWindowGrid, bounds: [number, number, number, number], target: string,
  transport: { requests: number; bytes: number }, options: ElevationSnapshotOptions): Promise<{ snapshot: ContextSnapshot; projected: ProjectedGridData }> {
  const operation = await resolveTransformOperation({
    source: { crs: { name: grid.frame.crs! }, axisOrder: 'east-north', vertical: { datum: grid.frame.verticalCrs, unitToMetres: 1 } },
    target: { crs: { name: target }, axisOrder: 'east-north', horizontalUnit: 'metre', vertical: { datum: grid.frame.verticalCrs, unitToMetres: 1 } },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished',
  });
  if (operation.kind === 'refused') throw new Error(`Elevation placement refused: ${operation.reason}`);
  const positions: number[][] = [];
  const valid: boolean[] = [];
  for (let row = 0; row < grid.height; row++) for (let col = 0; col < grid.width; col++) {
    const index = row * grid.width + col;
    const point = operation.transform([grid.origin[0] + col * grid.spacing[0], grid.origin[1] + row * grid.spacing[1], grid.nodata[index] ? 0 : grid.elevations[index]]);
    if (!point || point.length !== 3) throw new Error('Elevation coordinate lies outside the admitted transform');
    positions.push([...point]); valid.push(grid.nodata[index] === 0);
  }
  const encoded = new TextEncoder().encode(JSON.stringify({ width: grid.width, height: grid.height, positions, valid,
    metadata: { format: 'HeightGrid', referenceSystem: target, sourceKind: grid.source.kind } }));
  const model = options.buildHeightGrid(encoded);
  const snapshot = await contextSnapshotFromCityModel(model, {
    id: grid.source.id, name: 'Copernicus DSM pilot', format: 'HeightGrid', providerId: 'copernicus', datasetId: grid.source.id,
    release: grid.source.revision, rights: grid.source.rights,
    outputFrame: { crs: target, verticalCrs: grid.frame.verticalCrs }, originalFrame: grid.frame,
    operation: { kind: 'converted', description: `${operation.operation.description}; source EGM2008 heights unchanged; conversion accuracy unestablished.`, accuracyMetres: null },
    attribution: [{ datasetId: grid.source.id, text: `${grid.source.modifiedAttribution ?? grid.source.attribution}\n${grid.source.liabilityNotice ?? ''}`, licence: 'Copernicus DEM licence', termsUrl: grid.source.termsUrl, restrictions: [...grid.source.rightsConditions], termsVerifiedOn: null }],
    provenance: { originalAttribution: grid.source.attribution, decoderVersion: options.decoderVersion, assetUrl: grid.source.url, etag: grid.source.etag, sourceKind: grid.source.kind,
      uncertainty: [...grid.source.uncertainty], sourceAccuracyMetres: grid.source.accuracyMetres,
      sampling: { ...grid.sampling }, transport: { ...transport }, requestedBounds: bounds },
  });
  for (const feature of snapshot.layers[0].features) feature.id = `${grid.source.id}:${feature.id}`;
  const compatibilityKey = `${target}/${grid.frame.verticalCrs}/${grid.source.kind}/${grid.sampling.overviewResampling}/unestablished`;
  const received = await planElevationWindowCoverage(bounds, grid, compatibilityKey);
  snapshot.layers[0].coverage.status = received.complete ? 'complete' : 'partial';
  const requestCorners = [[bounds[0], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[1]], [bounds[2], bounds[3]]]
    .map(([x, y]) => operation.transform([x, y, 0]));
  if (requestCorners.some(point => !point)) throw new Error('Elevation coverage bounds cannot be projected');
  const corners = requestCorners.filter(point => point !== null);
  const projectedBounds: [number, number, number, number] = [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])),
    Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
  snapshot.layers[0].coverage.requestedExtent = projectedBounds;
  snapshot.layers[0].coverage.receivedExtent = received.complete ? [...projectedBounds] : null;
  snapshot.layers[0].coverage.reasons = received.complete
    ? []
    : ['Nodata, grid-edge gaps or unavailable coverage planning retain baseline terrain.', ...received.issues];
  snapshot.layers[0].provenance = { ...snapshot.layers[0].provenance,
    ...(received.complete ? { terrainReplacement: { compatibilityKey, sourceId: grid.source.id } } : {}),
    receivedTerrainCoverage: { frame: 'EPSG:4326', complete: received.complete,
      patches: received.patches.map(patch => ({ bounds: [...patch.bounds], sourceId: patch.sourceId })) } };
  snapshot.layers[0].issues.push({ code: 'elevation-context-not-survey', severity: 'warning', message: 'Provider-average DSM overview; includes canopy and structures. Original EGM2008 heights are unchanged. Horizontal conversion accuracy is unestablished.' });
  return {
    snapshot,
    projected: {
      grid,
      width: grid.width,
      height: grid.height,
      positions,
      valid,
      latticeKey: {
        crs: target,
        vertical_crs: grid.frame.verticalCrs ?? 'unknown',
        source_kind: grid.source.kind,
        sampling: `${grid.sampling.pixelInterpretation}-${grid.sampling.overviewResampling}-${grid.sampling.imageIndex}`,
      },
    },
  };
}
