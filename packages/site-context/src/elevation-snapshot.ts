/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import { readElevationMosaic } from './providers/elevation-mosaic.js';
import { planElevationWindowCoverage } from './providers/elevation-coverage.js';
import { contextSnapshotFromCityModel, type CityModelData } from './city-model.js';
import type { ContextSnapshot } from './snapshot-types.js';
import type { ElevationWindowGrid, ElevationWindowOptions } from './providers/elevation-types.js';
import {
  classifyTileAdjacency,
  countOpenFourTileCorners,
  isMosaicConnected,
  projectGeoBounds,
  regionsCoverBounds,
  seamStripGeoRegion,
  usableGridGeoRegion,
} from './elevation-mosaic-coverage.js';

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
  usableRegion: [number, number, number, number] | null;
  compatibilityKey: string;
  latticeKey: { crs: string; vertical_crs: string; source_kind: string; sampling: string };
}

/** Bounded COG window -> existing geo operation -> the shared Rust terrain mesher. */
export async function prepareElevationSnapshot(options: ElevationSnapshotOptions): Promise<ContextSnapshot> {
  const { bounds } = options.query;
  const target = elevationTargetFrame(bounds);
  const result = await readElevationMosaic(options.query);
  if (!result.grids.length) throw new Error(`Elevation unavailable: ${result.gaps.map(gap => `${gap.code}: ${gap.message}`).join('; ')}`);
  const decoded: Array<{ snapshot: ContextSnapshot; projected: ProjectedGridData; modelComplete: boolean }> = [];
  for (const grid of result.grids) {
    const query: [number, number, number, number] = [Math.max(bounds[0], grid.source.bounds[0]), Math.max(bounds[1], grid.source.bounds[1]),
      Math.min(bounds[2], grid.source.bounds[2]), Math.min(bounds[3], grid.source.bounds[3])];
    decoded.push(await decodeGrid(grid, query, target, result.transport, options));
  }
  const snapshots = decoded.map((d) => d.snapshot);
  const seamSnaps: ContextSnapshot[] = [];
  const snapshot = snapshots[0];
  let requiredSeams = 0;
  let bridgedSeams = 0;
  const bridgedEdges: Array<[number, number]> = [];
  const bridgedRegions: Array<[number, number, number, number]> = [];
  const bridgedPatches: Array<{ bounds: [number, number, number, number]; sourceId: string }> = [];
  if (decoded.length > 1) {
    for (let i = 0; i < decoded.length; i++) {
      for (let j = i + 1; j < decoded.length; j++) {
        const a = decoded[i].projected;
        const b = decoded[j].projected;
        const adj = classifyTileAdjacency(a.grid.source.bounds, b.grid.source.bounds);
        if (!adj) continue;
        requiredSeams++;
        if (!options.buildHeightGridSeam || !adj.aligned) continue;
        const [first, second] = adj.swap ? [b, a] : [a, b];
        const seamPayload = new TextEncoder().encode(JSON.stringify({
          side: adj.side, key_a: first.latticeKey, key_b: second.latticeKey, max_spacing_m: 1500,
          grid_a: { width: first.width, height: first.height, positions: first.positions, valid: first.valid, metadata: {} },
          grid_b: { width: second.width, height: second.height, positions: second.positions, valid: second.valid, metadata: {} },
        }));
        const seamModel = options.buildHeightGridSeam(seamPayload);
        if (seamModel && seamModel.features.length > 0) {
          const seamPrefix = `seam:${first.grid.source.id}:${second.grid.source.id}`;
          const seamSnap = await contextSnapshotFromCityModel(seamModel, {
            id: seamPrefix,
            name: 'Qualified terrain seam bridge',
            format: 'HeightGrid',
            providerId: 'copernicus',
            datasetId: `${first.grid.source.id}+${second.grid.source.id}`,
            release: first.grid.source.revision,
            rights: first.grid.source.rights,
            outputFrame: { crs: target, verticalCrs: first.grid.frame.verticalCrs },
            originalFrame: first.grid.frame,
            operation: { kind: 'converted', description: 'Same-lattice border bridge between compatible converted adjacent grids; no interpolation; conversion accuracy unestablished.', accuracyMetres: null },
          });
          for (let f = 0; f < seamSnap.layers[0].features.length; f++) {
            const feature = seamSnap.layers[0].features[f]!;
            feature.id = seamSnap.layers[0].features.length === 1
              ? `${seamPrefix}:${feature.id}`
              : `${seamPrefix}:${f}:${feature.id}`;
          }
          snapshots.push(seamSnap);
          seamSnaps.push(seamSnap);
          if (seamSnap.layers[0].complete) {
            bridgedSeams++;
            bridgedEdges.push([i, j]);
            if (first.usableRegion && second.usableRegion) {
              const strip = seamStripGeoRegion(first.usableRegion, second.usableRegion, adj.side);
              if (strip) {
                bridgedRegions.push(strip);
                bridgedPatches.push({ bounds: [...strip], sourceId: seamPrefix });
              }
            }
          }
        }
      }
    }
  }
  const openCornerCells = decoded.length >= 4
    ? countOpenFourTileCorners(decoded.map((d) => d.projected))
    : 0;
  const connected = isMosaicConnected(decoded.length, bridgedEdges);
  if (snapshots.length > 1 || result.gaps.length) {
    const layer = snapshot.layers[0];
    layer.features = snapshots.flatMap(item => item.layers[0].features);
    layer.attribution = snapshots.flatMap(item => item.layers[0].attribution);
    layer.issues = snapshots.flatMap(item => item.layers[0].issues);
    const seamPolicy = bridgedSeams > 0 ? 'qualified-same-lattice-border-bridge' : result.seamPolicy;
    const tileRegions = decoded.map((d) => d.projected.usableRegion).filter((r): r is [number, number, number, number] => r !== null);
    const usableRegions = [...tileRegions, ...bridgedRegions];
    const allTilesUsable = decoded.every(
      (d) =>
        d.modelComplete
        && d.projected.usableRegion !== null
        && d.snapshot.layers[0]!.features.length > 0
        && d.snapshot.layers[0]!.coverage.status !== 'unknown',
    );
    const allSeamsComplete = seamSnaps.every((s) => s.layers[0].complete);
    const coversRequest = allTilesUsable && regionsCoverBounds(usableRegions, bounds);
    const requestedExtent = await projectGeoBounds(bounds, target, decoded[0]!.projected.grid.frame.verticalCrs);
    let receivedExtent: [number, number, number, number] | null = null;
    if (coversRequest && usableRegions.length > 0) {
      const unionGeo: [number, number, number, number] = [
        Math.min(...usableRegions.map((r) => r[0])),
        Math.min(...usableRegions.map((r) => r[1])),
        Math.max(...usableRegions.map((r) => r[2])),
        Math.max(...usableRegions.map((r) => r[3])),
      ];
      const projUnion = await projectGeoBounds(unionGeo, target, decoded[0]!.projected.grid.frame.verticalCrs);
      receivedExtent = [
        Math.min(projUnion[0], requestedExtent[0]),
        Math.min(projUnion[1], requestedExtent[1]),
        Math.max(projUnion[2], requestedExtent[2]),
        Math.max(projUnion[3], requestedExtent[3]),
      ];
    }
    layer.complete = result.gaps.length === 0
      && allTilesUsable
      && allSeamsComplete
      && requiredSeams >= decoded.length - 1
      && bridgedSeams === requiredSeams
      && openCornerCells === 0
      && connected
      && coversRequest
      && receivedExtent !== null;
    const rawReasons = [
      ...result.gaps.map(gap => `${gap.code}: ${gap.message}`),
      ...(decoded.length > 1 && bridgedSeams === 0
        ? ['Independent source lattices retain open centre-to-centre seams; no interpolation or welding.']
        : decoded.length > 1 && bridgedSeams < requiredSeams
          ? [`Mosaic retains ${requiredSeams - bridgedSeams} of ${requiredSeams} unbridged tile border seam(s).`]
          : []),
      ...(decoded.length > 1 && !connected && bridgedSeams > 0
        ? ['Mosaic tiles are not connected into one bridged surface.']
        : []),
      ...(openCornerCells > 0
        ? [`Mosaic retains ${openCornerCells} unbridged 4-tile central corner cell(s).`]
        : []),
      ...decoded.flatMap((d) => (!d.modelComplete || d.projected.usableRegion === null ? d.snapshot.layers[0]!.coverage.reasons : [])),
      ...(!allSeamsComplete ? ['One or more terrain seam bridges reported incomplete coverage.'] : []),
      ...(!coversRequest ? ['Mosaic decoded samples do not completely cover the requested extent.'] : []),
    ];
    const reasons = layer.complete
      ? []
      : rawReasons.length > 0
        ? [...new Set(rawReasons)]
        : ['Incomplete elevation mosaic coverage.'];
    layer.coverage = {
      status: layer.complete ? 'complete' : 'partial',
      requestedExtent,
      receivedExtent: layer.complete ? receivedExtent : null,
      reasons,
    };
    snapshot.sources = snapshots.flatMap(item => item.sources);
    const provenance = {
      ...layer.provenance,
      receivedTerrainCoverage: {
        frame: 'EPSG:4326',
        complete: layer.complete,
        patches: [
          ...decoded.flatMap((d) => (d.projected.usableRegion
            ? [{ bounds: [...d.projected.usableRegion], sourceId: d.projected.grid.source.id }]
            : [])),
          ...bridgedPatches,
        ],
      },
      mosaic: {
        seamPolicy, requiredSeams, bridgedSeams, openCornerCells,
        gaps: result.gaps.map(gap => ({ bounds: [...gap.bounds], sourceId: gap.sourceId, code: gap.code, message: gap.message })),
      },
    } as Record<string, unknown>;
    if (!layer.complete) {
      delete provenance.terrainReplacement;
    } else {
      provenance.terrainReplacement = {
        compatibilityKey: decoded[0]!.projected.compatibilityKey,
        sourceId: decoded.map((d) => d.projected.grid.source.id).join('+'),
      };
    }
    layer.provenance = provenance as typeof layer.provenance;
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
  transport: { requests: number; bytes: number }, options: ElevationSnapshotOptions): Promise<{ snapshot: ContextSnapshot; projected: ProjectedGridData; modelComplete: boolean }> {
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
  const tileComplete = model.complete && received.complete;
  snapshot.layers[0].complete = tileComplete;
  snapshot.layers[0].coverage.status = tileComplete ? 'complete' : 'partial';
  const requestCorners = [[bounds[0], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[1]], [bounds[2], bounds[3]]]
    .map(([x, y]) => operation.transform([x, y, 0]));
  if (requestCorners.some(point => !point)) throw new Error('Elevation coverage bounds cannot be projected');
  const corners = requestCorners.filter(point => point !== null);
  const projectedBounds: [number, number, number, number] = [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])),
    Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
  snapshot.layers[0].coverage.requestedExtent = projectedBounds;
  snapshot.layers[0].coverage.receivedExtent = tileComplete ? [...projectedBounds] : null;
  snapshot.layers[0].coverage.reasons = tileComplete
    ? []
    : ['Nodata, grid-edge gaps or unavailable coverage planning retain baseline terrain.', ...received.issues];
  snapshot.layers[0].provenance = { ...snapshot.layers[0].provenance,
    ...(tileComplete ? { terrainReplacement: { compatibilityKey, sourceId: grid.source.id } } : {}),
    receivedTerrainCoverage: { frame: 'EPSG:4326', complete: tileComplete,
      patches: received.patches.map(patch => ({ bounds: [...patch.bounds], sourceId: patch.sourceId })) } };
  snapshot.layers[0].issues.push({ code: 'context-heights-approximate', severity: 'warning', message: 'Heights are EGM2008 and can differ from the project datum by a metre or more.' });
  snapshot.layers[0].issues.push({ code: 'elevation-context-not-survey', severity: 'warning', message: 'Provider-average DSM overview; includes canopy and structures. Original EGM2008 heights are unchanged. Horizontal conversion accuracy is unestablished.' });
  return {
    snapshot,
    modelComplete: model.complete,
    projected: {
      grid,
      width: grid.width,
      height: grid.height,
      positions,
      valid,
      usableRegion: usableGridGeoRegion(grid),
      compatibilityKey,
      latticeKey: {
        crs: target,
        vertical_crs: grid.frame.verticalCrs ?? 'unknown',
        source_kind: grid.source.kind,
        sampling: `${grid.sampling.pixelInterpretation}-${grid.sampling.overviewResampling}-${grid.sampling.imageIndex}`,
      },
    },
  };
}
