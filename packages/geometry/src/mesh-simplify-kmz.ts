/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mesh-buffer packing and WASM-bridge helpers for `GeometryProcessor.simplifyMeshes`
 * and `GeometryProcessor.exportKmzFromMeshes`.
 */

import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import { GEOM_CLASS_OCCURRENCE, geometryClassOf } from './geometry-class.js';
import type { KmzAltitudeMode, MeshData, SimplifyMeshesResult } from './types.js';

function packPositionNormalIndexBuffers(meshes: readonly MeshData[]): {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  vertexCounts: Uint32Array;
  indexCounts: Uint32Array;
  origins: Float64Array;
} {
  let totalV = 0;
  let totalI = 0;
  for (const m of meshes) {
    totalV += m.positions.length;
    totalI += m.indices.length;
  }
  const positions = new Float32Array(totalV);
  const normals = new Float32Array(totalV);
  const indices = new Uint32Array(totalI);
  const vertexCounts = new Uint32Array(meshes.length);
  const indexCounts = new Uint32Array(meshes.length);
  const origins = new Float64Array(meshes.length * 3);
  let vo = 0;
  let io = 0;
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    positions.set(m.positions, vo);
    if (m.normals && m.normals.length === m.positions.length) normals.set(m.normals, vo);
    indices.set(m.indices, io);
    vertexCounts[i] = m.positions.length / 3;
    indexCounts[i] = m.indices.length;
    const o = m.origin ?? [0, 0, 0];
    origins[i * 3] = o[0];
    origins[i * 3 + 1] = o[1];
    origins[i * 3 + 2] = o[2];
    vo += m.positions.length;
    io += m.indices.length;
  }
  return { positions, normals, indices, vertexCounts, indexCounts, origins };
}

/** Demesh occurrence meshes per element level through the WASM bridge. */
export function simplifyMeshesViaBridge(
  bridge: IfcLiteBridge,
  meshes: MeshData[],
  levels: ReadonlyMap<number, number>,
  options: { originShift?: { x: number; y: number; z: number }; unitScale?: number } = {},
): SimplifyMeshesResult {
  const records = meshes.filter(
    (m) => geometryClassOf(m) === GEOM_CLASS_OCCURRENCE && levels.has(m.expressId) && m.indices.length >= 3,
  );
  const requested = new Set(levels.keys());
  const covered = new Set(records.map((m) => m.expressId));
  const result: SimplifyMeshesResult = { elements: [], skipped: [] };
  for (const id of requested) {
    if (!covered.has(id)) result.skipped.push({ expressId: id, reason: 'no-records' });
  }
  if (records.length === 0) return result;

  const { positions, normals, indices, vertexCounts, indexCounts, origins } = packPositionNormalIndexBuffers(records);
  const l2w = new Float64Array(records.length * 16);
  const l2wPresent = new Uint8Array(records.length);
  const expressIds = new Uint32Array(records.length);
  const recordLevels = new Uint8Array(records.length);

  for (let i = 0; i < records.length; i++) {
    const m = records[i];
    if (m.localToWorld && m.localToWorld.length === 16) {
      l2w.set(m.localToWorld, i * 16);
      l2wPresent[i] = 1;
    }
    expressIds[i] = m.expressId;
    const level = levels.get(m.expressId) ?? 1;
    recordLevels[i] = Number.isFinite(level) ? Math.min(5, Math.max(1, Math.round(level))) : 1;
  }

  const shift = options.originShift ?? { x: 0, y: 0, z: 0 };
  const out = bridge.simplifyMeshes(
    expressIds, recordLevels, positions, normals, indices, vertexCounts, indexCounts,
    origins, l2w, l2wPresent, shift.x, shift.y, shift.z, options.unitScale ?? 1, true,
  );

  try {
    const metaRecord = new Map<number, MeshData>();
    for (const m of records) {
      const cur = metaRecord.get(m.expressId);
      if (!cur || m.indices.length > cur.indices.length) metaRecord.set(m.expressId, m);
    }
    const outIds: Uint32Array = out.elementIds;
    const outLevels: Uint8Array = out.levels;
    const outVertexCounts: Uint32Array = out.vertexCounts;
    const outIndexCounts: Uint32Array = out.indexCounts;
    const renderPositions: Float32Array = out.renderPositions;
    const renderNormals: Float32Array = out.renderNormals;
    const renderIndices: Uint32Array = out.renderIndices;
    const renderOrigins: Float64Array = out.renderOrigins;
    const localPositions: Float64Array = out.localPositions;
    const localIndices: Uint32Array = out.localIndices;
    const trisBefore: Uint32Array = out.trisBefore;
    const trisAfter: Uint32Array = out.trisAfter;
    const cavitiesDropped: Uint32Array = out.cavitiesDropped;

    let rvo = 0;
    let rio = 0;
    for (let i = 0; i < outIds.length; i++) {
      const vCount = outVertexCounts[i] * 3;
      const iCount = outIndexCounts[i];
      const src = metaRecord.get(outIds[i]);
      const render: MeshData = {
        expressId: outIds[i],
        ifcType: src?.ifcType ?? 'IfcBuildingElementProxy',
        positions: renderPositions.slice(rvo, rvo + vCount),
        normals: renderNormals.slice(rvo, rvo + vCount),
        indices: renderIndices.slice(rio, rio + iCount),
        color: src?.color ?? [0.8, 0.8, 0.8, 1],
        origin: [renderOrigins[i * 3], renderOrigins[i * 3 + 1], renderOrigins[i * 3 + 2]],
        geometryClass: 0,
        ...(src?.localToWorld ? { localToWorld: src.localToWorld } : {}),
        ...(src?.material ? { material: src.material } : {}),
      };
      result.elements.push({
        expressId: outIds[i],
        level: outLevels[i],
        render,
        localPositions: localPositions.slice(rvo, rvo + vCount),
        localIndices: localIndices.slice(rio, rio + iCount),
        trisBefore: trisBefore[i],
        trisAfter: trisAfter[i],
        cavitiesDropped: cavitiesDropped[i],
      });
      rvo += vCount;
      rio += iCount;
    }

    const skippedIds: Uint32Array = out.skippedIds;
    const skippedReasons: string[] = out.skippedReasons;
    for (let i = 0; i < skippedIds.length; i++) {
      result.skipped.push({ expressId: skippedIds[i], reason: String(skippedReasons[i] ?? 'unknown') });
    }
    return result;
  } finally {
    out.free();
  }
}

/** Assemble a Google-Earth KMZ archive from already-produced meshes. */
export function exportKmzFromMeshesViaBridge(
  bridge: IfcLiteBridge,
  meshes: MeshData[],
  latitude: number,
  longitude: number,
  altitude: number,
  xAxisAbscissa: number | undefined,
  xAxisOrdinate: number | undefined,
  name: string,
  altitudeMode?: KmzAltitudeMode,
): Uint8Array {
  const { positions, normals, indices, vertexCounts, indexCounts, origins } = packPositionNormalIndexBuffers(meshes);
  const colors = new Float32Array(meshes.length * 4);
  for (let i = 0; i < meshes.length; i++) {
    const c = meshes[i].color ?? [0.8, 0.8, 0.8, 1];
    colors[i * 4] = c[0];
    colors[i * 4 + 1] = c[1];
    colors[i * 4 + 2] = c[2];
    colors[i * 4 + 3] = c[3];
  }
  return bridge.exportKmzFromMeshes(
    positions, normals, indices, vertexCounts, indexCounts, colors, origins,
    latitude, longitude, altitude, xAxisAbscissa, xAxisOrdinate, name, altitudeMode,
  );
}
