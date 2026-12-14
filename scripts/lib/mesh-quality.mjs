// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Mesh quality checks for scripts/test-geometry-regression.mjs. Pure: takes a
// mesh's typed arrays and counts, returns issue strings. The caller fails a
// model only on `criticalIssues`.

/**
 * Analyze mesh quality and return issues found
 */
export function analyzeMeshQuality(mesh) {
  const vertices = mesh.positions;
  const indices = mesh.indices;
  const normals = mesh.normals;
  const vertexCount = mesh.vertexCount;
  const triangleCount = mesh.triangleCount;

  const issues = [];

  // Check bounding box reasonableness
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < vertexCount; i++) {
    const x = vertices[i * 3];
    const y = vertices[i * 3 + 1];
    const z = vertices[i * 3 + 2];

    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
      issues.push(`Non-finite coordinates at vertex ${i}`);
      continue;
    }

    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }

  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  const maxSize = Math.max(sizeX, sizeY, sizeZ);

  // Check for unreasonably large bounding boxes (e.g., 1km spans for small elements)
  if (maxSize > 1000) {
    issues.push(`Unreasonably large bounding box: ${maxSize.toFixed(1)}m span`);
  }

  // Check for flat geometry (all vertices in a plane)
  const FLAT_THRESHOLD = 0.001; // 1mm
  if (sizeX < FLAT_THRESHOLD || sizeY < FLAT_THRESHOLD || sizeZ < FLAT_THRESHOLD) {
    issues.push(`Flat geometry detected: size (${sizeX.toFixed(6)}, ${sizeY.toFixed(6)}, ${sizeZ.toFixed(6)})`);
  }

  // Check vertex clusters (fragmented geometry)
  const clusters = new Map();
  const clusterSize = 50; // 50m bins
  for (let i = 0; i < vertexCount; i++) {
    const x = vertices[i * 3];
    const y = vertices[i * 3 + 1];
    const cx = Math.floor(x / clusterSize);
    const cy = Math.floor(y / clusterSize);
    const key = `${cx},${cy}`;
    clusters.set(key, (clusters.get(key) || 0) + 1);
  }

  if (clusters.size > 3) {
    issues.push(`Fragmented geometry: ${clusters.size} separate vertex clusters`);
  }

  // Analyze triangles
  let degenerateCount = 0;
  let stretchedCount = 0;
  const AREA_THRESHOLD = 1e-8;
  const EDGE_THRESHOLD = 50; // 50m edge threshold

  for (let t = 0; t < triangleCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) {
      issues.push(`Invalid triangle indices at triangle ${t}`);
      continue;
    }

    const p0 = [vertices[i0 * 3], vertices[i0 * 3 + 1], vertices[i0 * 3 + 2]];
    const p1 = [vertices[i1 * 3], vertices[i1 * 3 + 1], vertices[i1 * 3 + 2]];
    const p2 = [vertices[i2 * 3], vertices[i2 * 3 + 1], vertices[i2 * 3 + 2]];

    // Check for stretched triangles
    const edge01 = Math.sqrt((p1[0] - p0[0]) ** 2 + (p1[1] - p0[1]) ** 2 + (p1[2] - p0[2]) ** 2);
    const edge12 = Math.sqrt((p2[0] - p1[0]) ** 2 + (p2[1] - p1[1]) ** 2 + (p2[2] - p1[2]) ** 2);
    const edge20 = Math.sqrt((p0[0] - p2[0]) ** 2 + (p0[1] - p2[1]) ** 2 + (p0[2] - p2[2]) ** 2);
    const maxEdge = Math.max(edge01, edge12, edge20);

    if (maxEdge > EDGE_THRESHOLD) {
      stretchedCount++;
    }

    // Check for degenerate triangles
    const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const cross = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    const area = 0.5 * Math.sqrt(cross[0] ** 2 + cross[1] ** 2 + cross[2] ** 2);

    if (area === 0 || area < AREA_THRESHOLD) {
      degenerateCount++;
    }
  }

  if (degenerateCount > 0) {
    issues.push(`${degenerateCount} degenerate triangles (zero or near-zero area)`);
  }

  if (stretchedCount > 0) {
    const ratio = (stretchedCount / triangleCount * 100).toFixed(1);
    issues.push(`${stretchedCount} stretched triangles (edge > ${EDGE_THRESHOLD}m) - ${ratio}%`);
  }

  // Validate normals
  if (normals.length === vertices.length) {
    let invalidNormalCount = 0;
    for (let i = 0; i < vertexCount; i++) {
      const nx = normals[i * 3];
      const ny = normals[i * 3 + 1];
      const nz = normals[i * 3 + 2];

      if (!isFinite(nx) || !isFinite(ny) || !isFinite(nz)) {
        invalidNormalCount++;
        continue;
      }

      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (len < 0.9 || len > 1.1) {
        invalidNormalCount++;
      }
    }

    if (invalidNormalCount > 0) {
      issues.push(`${invalidNormalCount} invalid normals (non-unit length or non-finite)`);
    }
  }

  return issues;
}

/**
 * The issues that fail a model: non-finite coordinates and out-of-range
 * indices. Fragmented geometry is a warning, not a critical issue, as
 * legitimate geometry can span large areas.
 */
export function criticalIssues(issues) {
  return issues.filter(issue =>
    issue.includes('Non-finite') ||
    issue.includes('Invalid triangle')
  );
}
