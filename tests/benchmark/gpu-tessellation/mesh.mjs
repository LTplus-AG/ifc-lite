// SPDX-License-Identifier: MPL-2.0

export function readCpuMesh(mesh) {
  return { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, origin: mesh.origin };
}

export function growBounds(bounds, positions, origin) {
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const v = positions[i + axis] + origin[axis];
      if (!Number.isFinite(v)) continue;
      bounds[axis] = Math.min(bounds[axis], v);
      bounds[axis + 3] = Math.max(bounds[axis + 3], v);
    }
  }
}

export function measureCpu(renderer, meshes) {
  const words = renderer.GPU_VERTEX_WORDS;
  const origin = meshes[0]?.origin ?? [0, 0, 0];
  const vertices = new Float64Array(meshes.reduce((n, m) => n + m.positions.length / 3 * words, 0));
  const indices = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
  let vertex = 0;
  let index = 0;
  for (const m of meshes) {
    const count = m.positions.length / 3;
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        vertices[(vertex + i) * words + axis] = m.positions[i * 3 + axis] + (m.origin[axis] - origin[axis]);
        vertices[(vertex + i) * words + 3 + axis] = m.normals[i * 3 + axis];
      }
    }
    for (const value of m.indices) indices[index++] = value < count ? value + vertex : 0xffff_ffff;
    vertex += count;
  }
  const metrics = renderer.measurePackedGpuMesh(vertices, indices, 0, indices.length);
  return {
    ...metrics,
    bboxMin: metrics.bboxMin.map((v, axis) => v + origin[axis]),
    bboxMax: metrics.bboxMax.map((v, axis) => v + origin[axis]),
    triangleCount: metrics.nonDegenerateTris,
  };
}

export function measureGpu(renderer, spans) {
  const words = renderer.GPU_VERTEX_WORDS;
  const vertices = new Float32Array(spans.reduce((n, span) => n + span.vertexCount * words, 0));
  const indices = new Uint32Array(spans.reduce((n, span) => n + span.indexCount, 0));
  let vertex = 0;
  let index = 0;
  let invalidEntityLanes = 0;
  const spanFailures = [];
  for (const [ordinal, span] of spans.entries()) {
    const metrics = renderer.measurePackedGpuMesh(span.vertices, span.indices, span.indexOffset, span.indexCount,
      { offset: span.vertexOffset, count: span.vertexCount });
    if (span.shaderFlag) {
      spanFailures.push({ criterion: 'shader-flag', magnitude: { span: ordinal, flag: span.shaderFlag } });
    }
    if (!metrics.nonDegenerateTris || metrics.invalidIndices || metrics.invalidVertices) {
      spanFailures.push({ criterion: 'span-geometry', magnitude: { span: ordinal, triangles: metrics.nonDegenerateTris,
        invalidIndices: metrics.invalidIndices, invalidVertices: metrics.invalidVertices } });
    } else {
      if (metrics.openEdges || metrics.nonManifoldEdges) {
        spanFailures.push({ criterion: 'span-watertightness', magnitude: { span: ordinal,
          openEdges: metrics.openEdges, nonManifoldEdges: metrics.nonManifoldEdges } });
      }
      if (!(metrics.signedVolume > 0) || metrics.outwardNormalRatio < 0.99) {
        spanFailures.push({ criterion: 'span-outward-normals', magnitude: { span: ordinal,
          signedVolume: metrics.signedVolume, aligned: metrics.outwardNormalRatio } });
      }
    }
    vertices.set(span.vertices.subarray(span.vertexOffset * words, (span.vertexOffset + span.vertexCount) * words), vertex * words);
    for (let i = span.indexOffset; i < span.indexOffset + span.indexCount; i++) {
      const local = span.indices[i] - span.vertexOffset;
      indices[index++] = local >= 0 && local < span.vertexCount ? local + vertex : 0xffff_ffff;
      if (local >= 0 && local < span.vertexCount
        && span.lanes[span.indices[i] * words + words - 1] !== (span.entityId & 0xff_ffff)) invalidEntityLanes++;
    }
    vertex += span.vertexCount;
  }
  return { ...renderer.measurePackedGpuMesh(vertices, indices, 0, indices.length), invalidEntityLanes, spanFailures };
}

export function compare(renderer, gpu, cpu, modelSize) {
  const failures = [...(gpu.spanFailures ?? [])];
  if (!cpu || cpu.nonDegenerateTris === 0 || cpu.invalidIndices || cpu.invalidVertices) {
    failures.push({ criterion: 'cpu-reference', magnitude: cpu ?? 'missing CPU mesh' });
  }
  if (gpu.nonDegenerateTris === 0 || gpu.invalidIndices || gpu.invalidVertices || gpu.invalidEntityLanes) {
    failures.push({
      criterion: 'gpu-geometry', magnitude: {
        triangles: gpu.nonDegenerateTris, invalidIndices: gpu.invalidIndices,
        invalidVertices: gpu.invalidVertices, invalidEntityLanes: gpu.invalidEntityLanes,
      },
    });
  }
  if (!cpu?.nonDegenerateTris) return failures;
  const bboxTolerance = renderer.EQUIVALENCE_BBOX_REL_TOL;
  const report = renderer.checkMeshEquivalence(gpu, cpu, modelSize);
  // The shared oracle applies a one-metre floor. The corpus contract uses the
  // actual model diagonal, including models smaller than one metre.
  const bboxError = report.bboxRelError * Math.max(modelSize, 1) / modelSize;
  if (!(bboxError <= bboxTolerance)) {
    failures.push({ criterion: 'bbox', magnitude: { relativeError: bboxError, tolerance: bboxTolerance } });
  }
  const volumeTolerance = renderer.EQUIVALENCE_VOLUME_REL_TOL;
  if (!(report.volumeRelError <= volumeTolerance)) {
    failures.push({
      criterion: 'volume', magnitude: { relativeError: report.volumeRelError, tolerance: volumeTolerance,
        cpuSignedVolume: cpu.signedVolume, gpuSignedVolume: gpu.signedVolume },
    });
  }
  // Independently closed solids can share an edge after product-wide
  // welding. Compare that topology with the CPU product while requiring
  // each dispatched solid to be closed in measureGpu.
  if (gpu.openEdges !== cpu.openEdges || gpu.nonManifoldEdges !== cpu.nonManifoldEdges) {
    failures.push({
      criterion: 'watertightness', magnitude: { cpuOpen: cpu.openEdges, cpuNonManifold: cpu.nonManifoldEdges,
        gpuOpen: gpu.openEdges, gpuNonManifold: gpu.nonManifoldEdges },
    });
  }
  if (!report.normalOrientationOk || !(gpu.signedVolume > 0) || gpu.outwardNormalRatio < 0.99) {
    failures.push({
      criterion: 'outward-normals', magnitude: { cpuAligned: cpu.outwardNormalRatio, gpuAligned: gpu.outwardNormalRatio,
        cpuSignedVolume: cpu.signedVolume, gpuSignedVolume: gpu.signedVolume },
    });
  }
  return failures;
}
