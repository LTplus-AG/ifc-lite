/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline client script section 3 for the standalone CLI WebGL 2 viewer:
 * scene buffer state, entity pick-index allocation, mesh batch ingestion, and
 * append-only GPU buffer uploads.
 */

export const VIEWER_HTML_SCENE_SCRIPT = `// ═══════════════════════════════════════════════════════════════════
// 3. SCENE STATE
// ═══════════════════════════════════════════════════════════════════

// Entity tracking: expressId -> { segments[], defaultColor, ifcType, boundsMin, boundsMax }
const entityMap = new Map();
// Merged geometry buffers
let positions = [];   // Float32Array segments
let normals = [];
let indices = [];
let colors = [];      // Per-vertex RGBA
let pickColors = [];  // Per-vertex entity-ID encoding (uploaded once)
let totalVertices = 0;
let totalIndices = 0;
let totalTriangles = 0;

// WebGL buffers
let vao = null;
let posBuffer = null;
let normBuffer = null;
let colBuffer = null;
let idxBuffer = null;
let pickVao = null;    // Separate VAO for pick pass
let pickColBuffer = null;
let drawCount = 0;

// Model bounds
let boundsMin = [Infinity, Infinity, Infinity];
let boundsMax = [-Infinity, -Infinity, -Infinity];

// Type summary
const typeCounts = new Map();

// Omitted surface-texture / UV tracking (this lightweight WebGL2 viewer renders flat vertex colors only)
let omittedTextureMeshCount = 0;
const omittedTextureEntities = new Set();
let warnedOmittedTextureMeshCount = 0;

function meshHasOmittedTexture(mesh) {
  if (!mesh) return false;
  if (mesh.hasTexture) return true;
  if (typeof mesh.textureUrl === 'string' && mesh.textureUrl.length > 0) return true;
  if (typeof mesh.textureId === 'number' && mesh.textureId > 0) return true;
  if (mesh.textureRgba && mesh.textureRgba.length > 0) return true;
  if (mesh.uvs && mesh.uvs.length > 0) return true;
  if (mesh.texture || mesh.textureRef) return true;
  return false;
}

function formatTextureOmissionNotice(meshCount, entityCount) {
  const meshLabel = meshCount === 1 ? '1 textured mesh' : meshCount.toLocaleString() + ' textured meshes';
  const entityLabel = entityCount === 1 ? '1 entity' : entityCount.toLocaleString() + ' entities';
  return 'Surface textures omitted: ' + meshLabel + ' (' + entityLabel + ') rendered with flat vertex colors (lightweight viewer does not render textures or UVs).';
}

function reportOmittedTextures(finalSummary = false) {
  if (omittedTextureMeshCount <= 0) return;
  const notice = formatTextureOmissionNotice(omittedTextureMeshCount, omittedTextureEntities.size);
  const el = document.getElementById('texture-notice');
  if (el) {
    el.textContent = notice;
    el.style.display = 'block';
  }
  const shouldWarn = finalSummary
    ? omittedTextureMeshCount > warnedOmittedTextureMeshCount
    : warnedOmittedTextureMeshCount === 0;
  if (shouldWarn) {
    warnedOmittedTextureMeshCount = omittedTextureMeshCount;
    console.warn('[ifc-lite viewer] ' + notice);
  }
}

// WASM API reference (for addGeometry)
let wasmApi = null;

// Federated ID tracking — each addGeometry call gets its own ID namespace
// to avoid collisions between separately-loaded IFC fragments
let nextIdNamespace = 0;       // Increments per addGeometry call
const ID_NAMESPACE_SIZE = 100000; // IDs per namespace

// Track entity IDs added via addGeometry (for removeCreated)
const createdEntityIds = new Set();

// GPU color-ID picking uses 24 bits (R/G/B). Encoding namespaced expressIds
// directly overflows once ids exceed 2^24-1, so we allocate a dense, monotonic
// pick index per entity (kept < 2^24) and map it back to the real expressId.
const PICK_INDEX_MAX = 0xFFFFFF; // 16,777,215 (2^24 - 1)
let nextPickIndex = 1;          // 0 is reserved for "no entity" (cleared FBO)
const pickIndexToEntity = new Map(); // pickIndex -> expressId

function updateBounds(pos) {
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i+1], z = pos[i+2];
    if (x < boundsMin[0]) boundsMin[0] = x;
    if (y < boundsMin[1]) boundsMin[1] = y;
    if (z < boundsMin[2]) boundsMin[2] = z;
    if (x > boundsMax[0]) boundsMax[0] = x;
    if (y > boundsMax[1]) boundsMax[1] = y;
    if (z > boundsMax[2]) boundsMax[2] = z;
  }
}

function computeEntityBounds(posArr, startVert, vertCount) {
  const bMin = [Infinity, Infinity, Infinity], bMax = [-Infinity, -Infinity, -Infinity];
  const base = startVert * 3;
  for (let i = 0; i < vertCount * 3; i += 3) {
    const x = posArr[base+i], y = posArr[base+i+1], z = posArr[base+i+2];
    if (x < bMin[0]) bMin[0] = x; if (y < bMin[1]) bMin[1] = y; if (z < bMin[2]) bMin[2] = z;
    if (x > bMax[0]) bMax[0] = x; if (y > bMax[1]) bMax[1] = y; if (z > bMax[2]) bMax[2] = z;
  }
  return { min: bMin, max: bMax };
}

function addMeshBatch(meshes) {
  const prevVerts = totalVertices;
  const prevIndices = totalIndices;
  let batchOmittedTextures = 0;
  for (const mesh of meshes) {
    if (meshHasOmittedTexture(mesh)) {
      batchOmittedTextures++;
      omittedTextureMeshCount++;
      omittedTextureEntities.add(mesh.expressId);
    }
    const vStart = totalVertices;
    const vCount = mesh.positions.length / 3;
    const iStart = totalIndices;
    const iCount = mesh.indices.length;
    const ifcType = mesh.ifcType || 'Unknown';

    // Entity bounds from this mesh
    const meshBounds = computeEntityBounds(mesh.positions, 0, vCount);

    // Track entity
    const existing = entityMap.get(mesh.expressId);
    let pickIndex;
    if (!existing) {
      // Allocate a dense pick index (decoupled from the namespaced expressId)
      // so the 24-bit GPU pick color never overflows.
      pickIndex = nextPickIndex;
      if (nextPickIndex < PICK_INDEX_MAX) {
        nextPickIndex++;
        pickIndexToEntity.set(pickIndex, mesh.expressId);
      } else {
        console.warn('Pick index space exhausted; picking disabled for new entities');
        pickIndex = 0; // encodes as "no entity"
      }
      entityMap.set(mesh.expressId, {
        vertexCount: vCount, indexCount: iCount,
        defaultColor: [...mesh.color], ifcType, pickIndex,
        segments: [{ vertexStart: vStart, vertexCount: vCount, indexStart: iStart, indexCount: iCount }],
        boundsMin: meshBounds.min, boundsMax: meshBounds.max,
      });
    } else {
      pickIndex = existing.pickIndex;
      existing.segments.push({ vertexStart: vStart, vertexCount: vCount, indexStart: iStart, indexCount: iCount });
      existing.vertexCount += vCount;
      existing.indexCount += iCount;
      // Expand entity bounds
      for (let k = 0; k < 3; k++) {
        existing.boundsMin[k] = Math.min(existing.boundsMin[k], meshBounds.min[k]);
        existing.boundsMax[k] = Math.max(existing.boundsMax[k], meshBounds.max[k]);
      }
    }

    typeCounts.set(ifcType, (typeCounts.get(ifcType) || 0) + 1);

    positions.push(mesh.positions);
    normals.push(mesh.normals);

    // Offset indices
    const offsetIndices = new Uint32Array(iCount);
    for (let i = 0; i < iCount; i++) offsetIndices[i] = mesh.indices[i] + vStart;
    indices.push(offsetIndices);

    // Per-vertex colors
    const vc = new Float32Array(vCount * 4);
    for (let i = 0; i < vCount; i++) {
      vc[i*4] = mesh.color[0]; vc[i*4+1] = mesh.color[1];
      vc[i*4+2] = mesh.color[2]; vc[i*4+3] = mesh.color[3];
    }
    colors.push(vc);

    // Per-vertex pick color (dense pick index encoded as RGB, uploaded once)
    const pc = new Float32Array(vCount * 4);
    const pr = ((pickIndex >> 16) & 255) / 255;
    const pg = ((pickIndex >> 8) & 255) / 255;
    const pb = (pickIndex & 255) / 255;
    for (let i = 0; i < vCount; i++) {
      pc[i*4] = pr; pc[i*4+1] = pg; pc[i*4+2] = pb; pc[i*4+3] = 1;
    }
    pickColors.push(pc);

    updateBounds(mesh.positions);
    totalVertices += vCount;
    totalIndices += iCount;
    totalTriangles += iCount / 3;
  }
  uploadGeometry(prevVerts, prevIndices);
  if (batchOmittedTextures > 0) {
    reportOmittedTextures(false);
  }
}

// GPU buffer capacity tracking for append-only uploads
let gpuCapVerts = 0;
let gpuCapIndices = 0;

function uploadGeometry(prevVerts = 0, prevIndices = 0) {
  const needsRebuild = !vao || totalVertices > gpuCapVerts || totalIndices > gpuCapIndices;

  if (needsRebuild) {
    // Allocate with 2x headroom to reduce future rebuilds
    gpuCapVerts = Math.max(totalVertices * 2, 65536);
    gpuCapIndices = Math.max(totalIndices * 2, 196608);

    if (!vao) {
      vao = gl.createVertexArray();
      posBuffer = gl.createBuffer();
      normBuffer = gl.createBuffer();
      colBuffer = gl.createBuffer();
      idxBuffer = gl.createBuffer();
      pickVao = gl.createVertexArray();
      pickColBuffer = gl.createBuffer();
    }

    // Full re-upload: merge all arrays and allocate new GPU buffers
    const allPos = mergeFloat32(positions, totalVertices * 3);
    const allNorm = mergeFloat32(normals, totalVertices * 3);
    const allCol = mergeFloat32(colors, totalVertices * 4);
    const allPick = mergeFloat32(pickColors, totalVertices * 4);
    const allIdx = mergeUint32(indices, totalIndices);

    // Main render VAO
    gl.bindVertexArray(vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, gpuCapVerts * 3 * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, allPos);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, normBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, gpuCapVerts * 3 * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, allNorm);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    // Bake any active overrides (isolate/hide/colorize/highlight) into the
    // merged default colors BEFORE uploading. The progressive-load path does
    // not guarantee a follow-up refreshColors(), so relying on colorDirtyAll
    // alone would leave overrides visually dropped until the next user command.
    // Applying into allCol here keeps the over-allocated DYNAMIC_DRAW capacity
    // intact (a full refreshColors would re-allocate the buffer to the exact
    // size and break subsequent append-only chunk uploads).
    // NB: this block is inside the page's HTML template literal — no backticks.
    applyColorOverrides(allCol);
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, gpuCapVerts * 4 * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, allCol);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, gpuCapIndices * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, allIdx);

    gl.bindVertexArray(null);

    // Pick VAO
    gl.bindVertexArray(pickVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, pickColBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, gpuCapVerts * 4 * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, allPick);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
    gl.bindVertexArray(null);

    // Overrides were already baked into the uploaded buffer above; also mark a
    // full reapply pending so any later refreshColors() stays consistent.
    colorDirtyAll = true;
  } else if (prevVerts < totalVertices) {
    // Append-only: just upload the new data at the end of existing buffers
    const newPos = mergeFloat32(positions.slice(getChunkIndex(prevVerts)), (totalVertices - prevVerts) * 3);
    const newNorm = mergeFloat32(normals.slice(getChunkIndex(prevVerts)), (totalVertices - prevVerts) * 3);
    const newCol = mergeFloat32(colors.slice(getChunkIndex(prevVerts)), (totalVertices - prevVerts) * 4);
    const newPick = mergeFloat32(pickColors.slice(getChunkIndex(prevVerts)), (totalVertices - prevVerts) * 4);
    const newIdx = mergeUint32(indices.slice(getChunkIndex(prevIndices, true)), totalIndices - prevIndices);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, prevVerts * 3 * 4, newPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, prevVerts * 3 * 4, newNorm);
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, prevVerts * 4 * 4, newCol);
    gl.bindBuffer(gl.ARRAY_BUFFER, pickColBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, prevVerts * 4 * 4, newPick);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, prevIndices * 4, newIdx);
  }
  drawCount = totalIndices;
}

// Map a vertex/index count to the corresponding chunk array index
function getChunkIndex(targetCount, isIndices = false) {
  let count = 0;
  const arr = isIndices ? indices : positions;
  const divisor = isIndices ? 1 : 3;
  for (let i = 0; i < arr.length; i++) {
    count += arr[i].length / divisor;
    // Strict comparison: return the first chunk that STARTS after the boundary.
    // prevVerts/prevIndices are always exact chunk boundaries, so '>=' would
    // return the last already-uploaded chunk and re-include it in the slice.
    if (count > targetCount) return i;
  }
  return arr.length;
}

function mergeFloat32(arrays, totalLen) {
  const m = new Float32Array(totalLen);
  let off = 0;
  for (const a of arrays) { m.set(a, off); off += a.length; }
  return m;
}
function mergeUint32(arrays, totalLen) {
  const m = new Uint32Array(totalLen);
  let off = 0;
  for (const a of arrays) { m.set(a, off); off += a.length; }
  return m;
}`;
