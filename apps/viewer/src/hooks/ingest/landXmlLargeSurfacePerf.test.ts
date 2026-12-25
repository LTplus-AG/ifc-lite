/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds3D } from '../../utils/localParsingUtils.js';
import {
  buildLandXmlSurfaceComponents,
  buildLandXmlSurfaceMesh,
  connectedFaceComponents,
  parseLandXmlGeometry,
  preflightLandXmlGeometry,
  type LandXmlTinDocument,
  type LandXmlTinSurface,
} from './landXmlIngest.js';
import { precisionFaceBatches } from './landXmlPrecisionBatches.js';
import { parseLandXmlViewerModelAsync, parseLandXmlViewerModelFromBlobAsync } from './landXmlViewerModel.js';
import { parseLandXmlSourceInCurrentRealm } from './landXmlWasm.js';

function makeGridSurface(
  cols: number,
  rows: number,
  options: {
    sourceId?: string;
    name?: string;
    eastingOrigin?: number;
    northingOrigin?: number;
    idPrefix?: string;
    extraUnusedPoints?: number;
    duplicatePointIds?: boolean;
    hiddenEveryN?: number;
  } = {},
): LandXmlTinSurface {
  const sourceId = options.sourceId ?? 'landxml:surface:1';
  const name = options.name ?? 'SurveyTIN';
  const east0 = options.eastingOrigin ?? 450_000;
  const north0 = options.northingOrigin ?? 5_200_000;
  const prefix = options.idPrefix ?? '';
  const points: LandXmlTinSurface['points'] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = `${prefix}${r * cols + c + 1}`;
      points.push({
        sourceId: `${sourceId}:point:${id}`,
        id,
        northing: north0 + r * 2,
        easting: east0 + c * 2,
        elevation: 400 + Math.sin(r * 0.17) * 3 + Math.cos(c * 0.13) * 2,
      });
    }
  }
  if (options.duplicatePointIds && points.length > 4) {
    // Re-insert earlier point ids with updated coordinates (last-wins world coords,
    // both array positions preserved by filter order).
    const first = points[0]!;
    const mid = points[Math.floor(points.length / 2)]!;
    points.splice(2, 0, { ...first, elevation: first.elevation + 1.5 });
    points.push({ ...mid, easting: mid.easting + 0.25, elevation: mid.elevation - 0.5 });
  }
  for (let u = 0; u < (options.extraUnusedPoints ?? 0); u++) {
    const id = `${prefix}unused-${u}`;
    points.push({
      sourceId: `${sourceId}:point:${id}`,
      id,
      northing: 900_000_000 + u,
      easting: 800_000_000 + u,
      elevation: 700_000_000,
    });
  }
  const faces: LandXmlTinSurface['faces'] = [];
  const faceVisibility: boolean[] = [];
  const faceSourceIds: string[] = [];
  let hiddenFaceCount = 0;
  let fi = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const p00 = `${prefix}${r * cols + c + 1}`;
      const p10 = `${prefix}${r * cols + c + 2}`;
      const p01 = `${prefix}${(r + 1) * cols + c + 1}`;
      const p11 = `${prefix}${(r + 1) * cols + c + 2}`;
      for (const tri of [[p00, p10, p11], [p00, p11, p01]] as const) {
        fi++;
        const visible = options.hiddenEveryN ? fi % options.hiddenEveryN !== 0 : true;
        if (!visible) hiddenFaceCount++;
        faces.push(tri);
        faceVisibility.push(visible);
        faceSourceIds.push(`${sourceId}:face:${fi}`);
      }
    }
  }
  return {
    sourceId,
    ordinal: 1,
    sourcePath: `LandXML/Surfaces/Surface[1]`,
    properties: {},
    definitionProperties: {},
    name,
    kind: 'tin',
    renderState: 'rendered',
    points,
    sourceDataPoints: [],
    faces,
    faceSourceIds,
    faceVisibility,
    hiddenFaceCount,
    boundaries: [],
    breaklines: [],
    contours: [],
  };
}

function makeDoc(
  surfaces: LandXmlTinSurface[],
  units: LandXmlTinDocument['units'] = {
    linearUnit: 'meter',
    elevationUnit: 'meter',
    linearScaleToMeters: 1,
    elevationScaleToMeters: 1,
    assumed: false,
  },
  coordinateSystem?: LandXmlTinDocument['coordinateSystem'],
): LandXmlTinDocument {
  return {
    format: 'landxml',
    schema: 'LandXML-1.2',
    capabilities: { renderableTin: true, preservedOnlySurfaces: 0, unknownExtensions: 0 },
    version: '1.2',
    units,
    ...(coordinateSystem ? { coordinateSystem } : {}),
    surfaces,
    extensions: [],
    warnings: [],
    alignments: [],
    profiles: [],
    crossSections: [],
    crossSectionSurfaces: [],
    roadways: [],
    capabilityDiagnostics: [],
    preservedOnlyExtensions: [],
    pipeNetworks: null,
    rendering: { meshProvenance: [], surfaceCounts: [] },
  };
}

/** Independent slow reference implementation of single-chunk mesh construction. */
function slowReferenceBuildSurfaceMesh(
  surface: LandXmlTinSurface,
  expressId: number,
  linearScale: number,
  elevationScale: number,
  originOverride?: [number, number, number],
): { mesh: MeshData | null; degenerateFaces: number; bounds: Bounds3D | null; renderedFaces: LandXmlTinSurface['faces']; unrenderedFaces: LandXmlTinSurface['faces'] } {
  const worldById = new Map<string, { x: number; y: number; z: number }>();
  for (const point of surface.points) {
    worldById.set(point.id, {
      x: point.easting * linearScale,
      y: point.elevation * elevationScale,
      z: -point.northing * linearScale,
    });
  }
  let degenerateFaces = 0;
  const retainedFaces = surface.faces.filter((face) => {
    const a = worldById.get(face[0])!;
    const b = worldById.get(face[1])!;
    const c = worldById.get(face[2])!;
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
    const length = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
    if (Number.isFinite(length) && length > Number.EPSILON) return true;
    degenerateFaces++;
    return false;
  });
  if (retainedFaces.length === 0) return { mesh: null, degenerateFaces, bounds: null, renderedFaces: [], unrenderedFaces: [] };
  const referencedPointIds = new Set(retainedFaces.flatMap((face) => face));
  const retainedPoints = surface.points.filter((point) => referencedPointIds.has(point.id));
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of retainedPoints) {
    const world = worldById.get(point.id)!;
    minX = Math.min(minX, world.x); minY = Math.min(minY, world.y); minZ = Math.min(minZ, world.z);
    maxX = Math.max(maxX, world.x); maxY = Math.max(maxY, world.y); maxZ = Math.max(maxZ, world.z);
  }
  const origin: [number, number, number] = originOverride ?? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const positions = new Float32Array(retainedPoints.length * 3);
  const indexById = new Map<string, number>();
  retainedPoints.forEach((point, index) => {
    const world = worldById.get(point.id)!;
    indexById.set(point.id, index);
    positions[index * 3] = world.x - origin[0];
    positions[index * 3 + 1] = world.y - origin[1];
    positions[index * 3 + 2] = world.z - origin[2];
  });
  const indices: number[] = [];
  const renderedFaces: LandXmlTinSurface['faces'] = [];
  const unrenderedFaces: LandXmlTinSurface['faces'] = [];
  const normalSums = new Float64Array(positions.length);
  for (const face of retainedFaces) {
    const a = indexById.get(face[0])!;
    let b = indexById.get(face[1])!;
    let c = indexById.get(face[2])!;
    const ax = positions[a * 3]!, ay = positions[a * 3 + 1]!, az = positions[a * 3 + 2]!;
    const bx = positions[b * 3]!, by = positions[b * 3 + 1]!, bz = positions[b * 3 + 2]!;
    const cx = positions[c * 3]!, cy = positions[c * 3 + 1]!, cz = positions[c * 3 + 2]!;
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(length) || length <= Number.EPSILON) {
      unrenderedFaces.push(face);
      continue;
    }
    if (ny < 0) {
      [b, c] = [c, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    indices.push(a, b, c);
    renderedFaces.push(face);
    for (const index of [a, b, c]) {
      normalSums[index * 3] += nx;
      normalSums[index * 3 + 1] += ny;
      normalSums[index * 3 + 2] += nz;
    }
  }
  if (indices.length === 0) {
    if (!originOverride) {
      const a = worldById.get(retainedFaces[0]![0])!;
      const retried = slowReferenceBuildSurfaceMesh(surface, expressId, linearScale, elevationScale, [a.x, a.y, a.z]);
      return { ...retried, degenerateFaces: degenerateFaces + retried.degenerateFaces };
    }
    return { mesh: null, degenerateFaces, bounds: null, renderedFaces: [], unrenderedFaces };
  }
  if (renderedFaces.length !== retainedFaces.length) {
    const compacted = slowReferenceBuildSurfaceMesh({ ...surface, faces: renderedFaces }, expressId, linearScale, elevationScale);
    return {
      ...compacted,
      degenerateFaces: degenerateFaces + compacted.degenerateFaces,
      unrenderedFaces: [...unrenderedFaces, ...compacted.unrenderedFaces],
    };
  }
  const normals = new Float32Array(normalSums.length);
  for (let i = 0; i < normalSums.length; i += 3) {
    const length = Math.hypot(normalSums[i]!, normalSums[i + 1]!, normalSums[i + 2]!);
    if (length > Number.EPSILON) {
      normals[i] = normalSums[i]! / length;
      normals[i + 1] = normalSums[i + 1]! / length;
      normals[i + 2] = normalSums[i + 2]! / length;
    } else {
      normals[i + 1] = 1;
    }
  }
  return {
    mesh: { expressId, positions, normals, indices: new Uint32Array(indices), color: [0.42, 0.62, 0.32, 1], origin },
    degenerateFaces,
    bounds: { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } },
    renderedFaces,
    unrenderedFaces: [],
  };
}

/** Count indexed element reads on an array without wall-clock assertions. */
function countElementReads<T>(arr: T[]): { proxy: T[]; reads(): number } {
  let count = 0;
  const proxy = new Proxy(arr, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) count++;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, reads: () => count };
}

describe('LandXML large-surface linear indexing and preflight reuse', () => {
  it('builds one point index per surface instead of rescanning all points per chunk', () => {
    // 100x100 grid = 10,000 points, 19,602 faces => 7 chunks of <= 3,000 triangles.
    const surface = makeGridSurface(100, 100);
    const pointCounter = countElementReads(surface.points);
    const trackedSurface: LandXmlTinSurface = { ...surface, points: pointCounter.proxy };
    const units = { linearScaleToMeters: 1, elevationScaleToMeters: 1 };

    const built = buildLandXmlSurfaceComponents(trackedSurface, units, 1);
    assert.equal(built.components.length, 7);

    // Before: precisionFaceBatches (1x P) + 7 chunks x (worldById P + filter P) = 15x P = 150,000 reads.
    // After: 1x P (index) + 2x retained vertices across chunks (~2.1x P) <= 4x P, independent of chunk count.
    const readsPerPoint = pointCounter.reads() / surface.points.length;
    assert.ok(
      readsPerPoint < 5,
      `expected O(P) point reads independent of chunk count, got ${pointCounter.reads()} reads (${readsPerPoint.toFixed(2)}x P across ${built.components.length} chunks)`,
    );
  });

  it('does not rebuild the point map per disconnected face component in precisionFaceBatches', () => {
    const points: LandXmlTinSurface['points'] = [];
    const faces: LandXmlTinSurface['faces'] = [];
    const faceVisibility: boolean[] = [];
    const faceSourceIds: string[] = [];
    // 25 disconnected triangles (75 points, 25 connected components).
    for (let k = 0; k < 25; k++) {
      const base = k * 3;
      points.push(
        { sourceId: `p-${base}`, id: `p-${base}`, northing: k * 10, easting: 0, elevation: 0 },
        { sourceId: `p-${base + 1}`, id: `p-${base + 1}`, northing: k * 10, easting: 2, elevation: 0 },
        { sourceId: `p-${base + 2}`, id: `p-${base + 2}`, northing: k * 10 + 2, easting: 0, elevation: 1 },
      );
      faces.push([`p-${base}`, `p-${base + 1}`, `p-${base + 2}`]);
      faceVisibility.push(true);
      faceSourceIds.push(`f-${k}`);
    }
    const surface: LandXmlTinSurface = {
      ...makeGridSurface(2, 2),
      points, faces, faceVisibility, faceSourceIds, hiddenFaceCount: 0,
    };
    const pointCounter = countElementReads(surface.points);
    const built = buildLandXmlSurfaceComponents({ ...surface, points: pointCounter.proxy }, { linearScaleToMeters: 1, elevationScaleToMeters: 1 }, 1);
    assert.equal(built.components.length, 25);
    // Before: 25 * (1 + 2) = 75x P = 5,625 reads. After: 1x P + 2x retained = 3x P = 225 reads.
    const readsPerPoint = pointCounter.reads() / points.length;
    assert.ok(
      readsPerPoint < 5,
      `expected O(P) point reads across 25 disconnected components, got ${pointCounter.reads()} (${readsPerPoint.toFixed(2)}x P)`,
    );
  });

  it('runs a single build pass in parseLandXmlGeometry when preflight is omitted', () => {
    const surface = makeGridSurface(50, 50); // 4,802 faces => 2 chunks
    const visCounter = countElementReads(surface.faceVisibility);
    const doc = makeDoc([{ ...surface, faceVisibility: visCounter.proxy }]);

    const direct = parseLandXmlGeometry(doc);
    assert.equal(direct.geometryResult.meshes.length, 2);

    // On main, preflightLandXmlGeometry + build each iterate every faceVisibility entry
    // (plus .some(Boolean)), reading > 2 * F entries. Single pass reads <= F + 2 entries.
    const maxExpectedSinglePassReads = surface.faces.length + 2;
    assert.ok(
      visCounter.reads() <= maxExpectedSinglePassReads,
      `expected single-pass faceVisibility reads <= ${maxExpectedSinglePassReads}, got ${visCounter.reads()}`,
    );

    // Output must still match explicit two-pass preflight byte-for-byte.
    const plainDoc = makeDoc([surface]);
    const explicitPreflight = preflightLandXmlGeometry(plainDoc);
    const twoPass = parseLandXmlGeometry(plainDoc, explicitPreflight);
    assert.deepEqual(direct, twoPass);
  });

  it('matches slow reference byte-for-byte across chunk borders (2999, 3000, 3001 faces)', () => {
    // 70x45 grid has 2 * 69 * 44 = 6,072 faces; slice to exact boundary counts.
    const full = makeGridSurface(70, 45);
    for (const faceCount of [2_999, 3_000, 3_001]) {
      const surface: LandXmlTinSurface = {
        ...full,
        faces: full.faces.slice(0, faceCount),
        faceVisibility: full.faceVisibility.slice(0, faceCount),
        faceSourceIds: full.faceSourceIds.slice(0, faceCount),
      };
      const expectedChunks = Math.ceil(faceCount / 3_000);
      const doc = makeDoc([surface]);
      const actual = parseLandXmlGeometry(doc);
      assert.equal(actual.geometryResult.meshes.length, expectedChunks, `faceCount=${faceCount}`);
      assert.equal(actual.geometryResult.totalTriangles, faceCount);

      // Recompute each chunk with the independent slow reference and compare every byte.
      const built = buildLandXmlSurfaceComponents(surface, { linearScaleToMeters: 1, elevationScaleToMeters: 1 }, 1);
      const connected = connectedFaceComponents(surface.faces);
      assert.equal(connected.length, 1);
      const pending: LandXmlTinSurface['faces'][] = [];
      for (let end = connected[0]!.length; end > 0; end -= 3_000) {
        pending.push(connected[0]!.slice(Math.max(0, end - 3_000), end));
      }
      let chunkIdx = 0;
      while (pending.length > 0) {
        const chunkFaces = pending.pop()!;
        const ref = slowReferenceBuildSurfaceMesh({ ...surface, faces: chunkFaces }, chunkIdx + 1, 1, 1);
        assert.deepEqual(built.components[chunkIdx]!.mesh, ref.mesh);
        assert.deepEqual(built.components[chunkIdx]!.bounds, ref.bounds);
        chunkIdx++;
      }
      assert.equal(chunkIdx, expectedChunks);
    }
  });

  it('matches slow reference on duplicate point ids, unused outliers, hidden faces, degenerate faces, non-numeric ids, and feet units in one surface', () => {
    const base = makeGridSurface(45, 45, {
      idPrefix: 'pt_',
      duplicatePointIds: true,
      extraUnusedPoints: 20,
      hiddenEveryN: 7,
    });
    // Add Object.prototype-colliding ids, degenerate face, and disconnected island.
    const specialPoints: LandXmlTinSurface['points'] = [
      ...base.points,
      { sourceId: 'sp-proto', id: '__proto__', northing: 5_200_500, easting: 450_500, elevation: 410 },
      { sourceId: 'sp-ctor', id: 'constructor', northing: 5_200_500, easting: 450_510, elevation: 410 },
      { sourceId: 'sp-str', id: 'toString', northing: 5_200_510, easting: 450_500, elevation: 412 },
      // Duplicate of __proto__ with different elevation (last-wins coords, both entries retained).
      { sourceId: 'sp-proto-dup', id: '__proto__', northing: 5_200_500, easting: 450_500, elevation: 411 },
    ];
    const specialFaces: LandXmlTinSurface['faces'] = [
      ...base.faces,
      ['__proto__', 'constructor', 'toString'],
      ['__proto__', '__proto__', 'toString'], // degenerate
    ];
    const surface: LandXmlTinSurface = {
      ...base,
      points: specialPoints,
      faces: specialFaces,
      faceVisibility: [...base.faceVisibility, true, true],
      faceSourceIds: [...base.faceSourceIds, 'face-proto-valid', 'face-proto-degen'],
    };

    const units = {
      linearUnit: 'USSurveyFoot',
      elevationUnit: 'feet',
      linearScaleToMeters: 1200 / 3937,
      elevationScaleToMeters: 0.3048,
      assumed: false,
    };
    const built = buildLandXmlSurfaceComponents(surface, units, 1);
    assert.equal(built.droppedDegenerateFaces, 1);

    // Compare every produced component against the slow reference.
    const visibleFaces = surface.faces.filter((_, i) => surface.faceVisibility[i]);
    const refMeshes: MeshData[] = [];
    let refDegenerate = 0;
    let nextId = 1;
    for (const cc of connectedFaceComponents(visibleFaces)) {
      for (const batch of precisionFaceBatches(surface, cc, units.linearScaleToMeters, units.elevationScaleToMeters)) {
        const pending: LandXmlTinSurface['faces'][] = [];
        for (let end = batch.length; end > 0; end -= 3_000) {
          pending.push(batch.slice(Math.max(0, end - 3_000), end));
        }
        while (pending.length > 0) {
          const chunk = pending.pop()!;
          const ref = slowReferenceBuildSurfaceMesh({ ...surface, faces: chunk }, nextId, units.linearScaleToMeters, units.elevationScaleToMeters);
          refDegenerate += ref.degenerateFaces;
          if (ref.mesh) {
            refMeshes.push(ref.mesh);
            nextId++;
          }
        }
      }
    }
    assert.equal(built.droppedDegenerateFaces, refDegenerate);
    assert.equal(built.components.length, refMeshes.length);
    for (let i = 0; i < refMeshes.length; i++) {
      assert.deepEqual(built.components[i]!.mesh, refMeshes[i]);
    }

    // Also verify single-pass parseLandXmlGeometry matches explicit preflight two-pass.
    const doc = makeDoc([surface], units, { horizontalDatum: 'EPSG:2227', verticalDatum: 'EPSG:5703', name: 'NAD83 / rotated' });
    const direct = parseLandXmlGeometry(doc);
    const twoPass = parseLandXmlGeometry(doc, preflightLandXmlGeometry(doc));
    assert.deepEqual(direct, twoPass);
  });

  it('handles multiple surfaces, empty surfaces, and preserved-only surfaces in one file with exact counts and warnings', () => {
    const emptySurface: LandXmlTinSurface = {
      ...makeGridSurface(2, 2, { sourceId: 's-empty', name: 'EmptyTIN' }),
      points: [], faces: [], faceVisibility: [], faceSourceIds: [], hiddenFaceCount: 0,
    };
    const degenOnlySurface: LandXmlTinSurface = {
      ...makeGridSurface(2, 2, { sourceId: 's-degen', name: 'DegenOnly' }),
      faces: [['1', '1', '1']],
      faceVisibility: [true],
      faceSourceIds: ['s-degen:f1'],
      hiddenFaceCount: 0,
    };
    const s1 = makeGridSurface(45, 45, { sourceId: 's-1', name: 'TerrainA', eastingOrigin: 450_000 });
    const s2 = makeGridSurface(50, 50, { sourceId: 's-2', name: 'TerrainB', eastingOrigin: 451_000 });
    const preserved: LandXmlTinSurface = {
      ...makeGridSurface(2, 2, { sourceId: 's-vol', name: 'CutFill' }),
      kind: 'volume',
      renderState: 'preserved_only',
    };

    const doc = makeDoc([emptySurface, degenOnlySurface, s1, preserved, s2]);
    const direct = parseLandXmlGeometry(doc);
    const twoPass = parseLandXmlGeometry(doc, preflightLandXmlGeometry(doc));
    assert.deepEqual(direct, twoPass);
    assert.deepEqual(direct.surfaceNames, ['TerrainA', 'TerrainB']);
    assert.ok(direct.warnings.some((w) => w.includes('Skipped 1 degenerate face(s) in surface "DegenOnly"')));
    assert.ok(direct.warnings.some((w) => w.includes('Skipped surface "DegenOnly" because it has no non-degenerate faces')));
    assert.equal(direct.semanticDocument.rendering.surfaceCounts.length, 5);
  });

  it('handles missing point references identically to main across precisionFaceBatches, buildLandXmlSurfaceMesh, and WASM', async () => {
    const surface = makeGridSurface(3, 3);
    const badFace: [string, string, string] = ['1', '2', 'missing-point'];
    const badSurface: LandXmlTinSurface = {
      ...surface,
      faces: [...surface.faces, badFace],
      faceVisibility: [...surface.faceVisibility, true],
      faceSourceIds: [...surface.faceSourceIds, 'f-bad'],
    };
    const batches = precisionFaceBatches(badSurface, badSurface.faces, 1, 1);
    assert.deepEqual(batches.at(-1), [badFace], 'missing-point face stays isolated in its own batch');
    assert.throws(() => buildLandXmlSurfaceMesh({ ...badSurface, faces: [badFace] }, 1, 1, 1), TypeError);

    const xmlMissing = `<?xml version="1.0"?><LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
      <Units><Metric linearUnit="meter" elevationUnit="meter"/></Units>
      <Surfaces><Surface name="bad"><Definition surfType="TIN">
        <Pnts><P id="1">0 0 0</P><P id="2">0 1 0</P><P id="3">1 0 0</P></Pnts>
        <Faces><F>1 2 999</F></Faces>
      </Definition></Surface></Surfaces></LandXML>`;
    await assert.rejects(parseLandXmlViewerModelAsync(new TextEncoder().encode(xmlMissing).buffer), /LXML009: face references unknown point/);
    await assert.rejects(parseLandXmlViewerModelFromBlobAsync(new Blob([xmlMissing])), /LXML009: face references unknown point/);
  });

  it('produces identical direct and streamed Blob output with breaklines, boundaries, alignments, invisible i="1" faces, feet, and rotated CRS', async () => {
    // 45x45 grid (~3,872 faces => 2 chunks) with invisible i="1" faces, unused points, breaklines, boundaries, and alignment.
    const pts: string[] = [];
    const cols = 45, rows = 45;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const id = r * cols + c + 1;
        pts.push(`<P id="${id}">${5_200_000 + r * 5} ${2_600_000 + c * 5} ${(400 + Math.sin(r * 0.2) * 2).toFixed(3)}</P>`);
      }
    }
    pts.push('<P id="999999">900000000 800000000 700000000</P>');
    const faces: string[] = [];
    let fi = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const p00 = r * cols + c + 1;
        const p10 = r * cols + c + 2;
        const p01 = (r + 1) * cols + c + 1;
        const p11 = (r + 1) * cols + c + 2;
        fi++;
        faces.push(fi % 11 === 0 ? `<F i="1">${p00} ${p10} ${p11}</F>` : `<F>${p00} ${p10} ${p11}</F>`);
        fi++;
        faces.push(`<F>${p00} ${p11} ${p01}</F>`);
      }
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units><Imperial areaUnit="squareFoot" linearUnit="foot" volumeUnit="cubicFeet" temperatureUnit="fahrenheit" pressureUnit="inchHG" elevationUnit="feet"/></Units>
  <CoordinateSystem name="RotatedFootGrid" epsgCode="2227" rotationAngle="35.5" horizontalDatum="NAD83" verticalDatum="NAVD88"/>
  <Alignments><Alignment name="MainRoad" length="100" staStart="0"><CoordGeom><Line length="100"><Start>5200000 2600000</Start><End>5200100 2600100</End></Line></CoordGeom></Alignment></Alignments>
  <Surfaces>
    <Surface name="SiteTerrain">
      <SourceData>
        <Boundaries><Boundary bndType="outer"><PntList3D>5200000 2600000 400 5200220 2600000 400 5200220 2600220 400 5200000 2600220 400</PntList3D></Boundary></Boundaries>
        <Breaklines><Breakline name="ridge"><PntList3D>5200010 2600010 402 5200150 2600150 401</PntList3D></Breakline></Breaklines>
      </SourceData>
      <Definition surfType="TIN">
        <Pnts>${pts.join('')}</Pnts>
        <Faces>${faces.join('')}</Faces>
      </Definition>
    </Surface>
  </Surfaces>
</LandXML>`;
    const encoded = new TextEncoder().encode(xml);
    const direct = await parseLandXmlViewerModelAsync(encoded.buffer.slice(0));
    const streamed = await parseLandXmlViewerModelFromBlobAsync(new Blob([encoded]));

    assert.equal(direct.geometryResult.meshes.length, 2);
    assert.deepEqual(streamed.geometryResult.meshes, direct.geometryResult.meshes);
    assert.equal(streamed.geometryResult.totalVertices, direct.geometryResult.totalVertices);
    assert.equal(streamed.geometryResult.totalTriangles, direct.geometryResult.totalTriangles);
    assert.deepEqual(streamed.geometryResult.coordinateInfo.originShift, direct.geometryResult.coordinateInfo.originShift);
    assert.equal(streamed.geometryResult.coordinateInfo.hasLargeCoordinates, direct.geometryResult.coordinateInfo.hasLargeCoordinates);
    assert.deepEqual(streamed.warnings, direct.warnings);
    assert.deepEqual(streamed.surfaceNames, direct.surfaceNames);
    assert.deepEqual(streamed.semanticDocument.rendering, direct.semanticDocument.rendering);
    assert.equal(streamed.semanticDocument.alignments.length, 1);
    assert.equal(streamed.semanticDocument.surfaces[0]!.boundaries.length, 1);
    assert.equal(streamed.semanticDocument.surfaces[0]!.breaklines.length, 1);
    assert.ok(streamed.semanticDocument.surfaces[0]!.hiddenFaceCount > 0);
  });

  it('never leaks cancelled or failed first-pass state into a subsequent load', async () => {
    const unitless = `<?xml version="1.0"?><LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
      <Surfaces><Surface name="no-units"><Definition surfType="TIN">
        <Pnts><P id="1">0 0 0</P><P id="2">0 10 0</P><P id="3">10 0 1</P></Pnts>
        <Faces><F>1 2 3</F></Faces>
      </Definition></Surface></Surfaces></LandXML>`;
    const blob = new Blob([unitless]);

    // 1) Failed first pass (missing Units) must reject; retry with assumedLinearUnit succeeds.
    await assert.rejects(parseLandXmlViewerModelFromBlobAsync(blob), /LXML009|Units/);
    const retried = await parseLandXmlViewerModelFromBlobAsync(blob, () => true, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'foot');
    assert.equal(retried.geometryResult.meshes.length, 1);
    assert.ok(Math.abs(retried.geometryResult.coordinateInfo.originalBounds.max.x - 3.048) < 1e-6);

    // 2) Cancelled pass mid-preflight must reject and never poison a following load of the same Blob.
    let current = true;
    await assert.rejects(
      parseLandXmlViewerModelFromBlobAsync(blob, () => current, undefined, () => { current = false; }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'meter'),
      /LandXML parsing cancelled/,
    );
    const afterCancel = await parseLandXmlViewerModelFromBlobAsync(blob, () => true, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'meter');
    assert.equal(afterCancel.geometryResult.meshes.length, 1);
    assert.ok(Math.abs(afterCancel.geometryResult.coordinateInfo.originalBounds.max.x - 10) < 1e-6);

    // 3) Explicit mismatched preflight still throws the exact envelope error.
    const doc = makeDoc([makeGridSurface(5, 5)]);
    assert.throws(
      () => parseLandXmlGeometry(doc, { componentCount: 99, frame: null }),
      /LandXML second pass did not reproduce its preflight component envelope/,
    );
    // 4) Empty/0-byte Blob still throws the exact cursor limit message.
    await assert.rejects(
      parseLandXmlViewerModelFromBlobAsync(new Blob([])),
      /LandXML source size is outside the WASM cursor limit/,
    );
  });

  const repoRoot = resolve(import.meta.dirname, '../../../../..');
  for (const rel of [
    'tests/models/landxml/producers/autodesk-civil3d-2020-international-foot-tin.xml',
    'tests/models/landxml/federation/bonsai-topo-control-v1/terrain.xml',
    'tests/models/landxml/producers/aplitop-mdt-8.0-alignment.xml',
    'tests/models/landxml/producers/bentley-openroads-designer-10.09-us-survey-foot-alignment.xml',
  ]) {
    it(`matches explicit two-pass preflight and streamed Blob on ${rel.split('/').at(-1)}`, async (t) => {
      const file = resolve(repoRoot, rel);
      if (!existsSync(file)) { t.skip(`run pnpm fixtures to fetch ${rel}`); return; }
      const fileBytes = readFileSync(file);
      const ab = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
      const parsed = await parseLandXmlSourceInCurrentRealm(ab);
      const direct = parseLandXmlGeometry(parsed);
      const twoPass = parseLandXmlGeometry(parsed, preflightLandXmlGeometry(parsed));
      assert.deepEqual(direct, twoPass, `single-pass vs two-pass mismatch on ${rel}`);

      const streamed = await parseLandXmlViewerModelFromBlobAsync(new Blob([fileBytes]));
      assert.deepEqual(streamed.geometryResult.meshes, direct.geometryResult.meshes, `blob vs direct meshes mismatch on ${rel}`);
      assert.equal(streamed.geometryResult.totalVertices, direct.geometryResult.totalVertices, `totalVertices mismatch on ${rel}`);
      assert.equal(streamed.geometryResult.totalTriangles, direct.geometryResult.totalTriangles, `totalTriangles mismatch on ${rel}`);
      assert.deepEqual(streamed.geometryResult.coordinateInfo.originShift, direct.geometryResult.coordinateInfo.originShift, `originShift mismatch on ${rel}`);
      assert.equal(streamed.geometryResult.coordinateInfo.hasLargeCoordinates, direct.geometryResult.coordinateInfo.hasLargeCoordinates, `hasLargeCoordinates mismatch on ${rel}`);
      assert.deepEqual(streamed.warnings, direct.warnings, `warnings mismatch on ${rel}`);
      assert.deepEqual(streamed.surfaceNames, direct.surfaceNames, `surfaceNames mismatch on ${rel}`);
      assert.deepEqual(streamed.semanticDocument.rendering, direct.semanticDocument.rendering, `rendering mismatch on ${rel}`);
    });
  }

  it('preserves f32 collapse retry (originOverride and compaction) with shared point index', () => {
    // Two triangles in one chunk separated by 1e9 m so centering at midpoint collapses
    // the 1 m triangles in f32, triggering both originOverride retry and post-cast compaction.
    const surface: LandXmlTinSurface = {
      ...makeGridSurface(2, 2),
      points: [
        { sourceId: 'p1', id: '1', northing: 0, easting: 0, elevation: 0 },
        { sourceId: 'p2', id: '2', northing: 0, easting: 1, elevation: 0 },
        { sourceId: 'p3', id: '3', northing: 1, easting: 0, elevation: 0 },
        { sourceId: 'p4', id: '4', northing: 0, easting: 1e9, elevation: 0 },
        { sourceId: 'p5', id: '5', northing: 0, easting: 1e9 + 1, elevation: 0 },
        { sourceId: 'p6', id: '6', northing: 1, easting: 1e9, elevation: 0 },
      ],
      faces: [['1', '2', '3'], ['4', '5', '6']],
      faceVisibility: [true, true],
      faceSourceIds: ['f1', 'f2'],
      hiddenFaceCount: 0,
    };
    const actual = buildLandXmlSurfaceMesh(surface, 1, 1, 1);
    const ref = slowReferenceBuildSurfaceMesh(surface, 1, 1, 1);
    assert.deepEqual(actual, ref);
    assert.equal(actual.renderedFaces.length, 1);
    assert.equal(actual.unrenderedFaces.length, 1);
  });

  it('recovers cleanly after a malformed UTF-8 stream fragment payload', async () => {
    const { payload } = await import('./landXmlStreamWire.js');
    assert.throws(() => payload([new Uint8Array([0xff, 0xfe])], 2), /malformed JSON payload/);
    assert.deepEqual(payload([new TextEncoder().encode('{"ok":true}')], 11), { ok: true });
  });
});
