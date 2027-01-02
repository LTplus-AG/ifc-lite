/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline client script sections 7–10 for the standalone CLI WebGL 2 viewer:
 * render loop, SSE connection with exponential backoff, canonical pre-pass
 * WASM mesh streaming, initial model loader, and keyboard shortcuts.
 */

export const VIEWER_HTML_RUNTIME_SCRIPT = `// ═══════════════════════════════════════════════════════════════════
// 7. RENDER LOOP
// ═══════════════════════════════════════════════════════════════════
const BG = [0.102, 0.102, 0.18, 1];

function getMVP() {
  const aspect = canvas.width / canvas.height;
  const proj = mat4.perspective(Math.PI / 4, aspect, camDist * 0.001, camDist * 100);
  const eye = getCamPos();
  const view = mat4.lookAt(eye, camTarget, [0, 1, 0]);
  return mat4.multiply(proj, view);
}

function render() {
  updateCamAnimation();
  resize();

  gl.clearColor(...BG);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);

  const mvp = getMVP();

  // ── Draw ground grid ──
  if (boundsMax[0] > boundsMin[0]) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(gridProg);
    gl.uniformMatrix4fv(gMVP, false, mvp);
    gl.uniform1f(gGridY, boundsMin[1] - 0.01);
    const maxDim = Math.max(boundsMax[0]-boundsMin[0], boundsMax[2]-boundsMin[2], 1);
    gl.uniform1f(gGridScale, Math.pow(10, Math.floor(Math.log10(maxDim / 5))));
    gl.uniform1f(gGridExtent, maxDim * 3);
    gl.bindVertexArray(gridVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  // ── Draw model ──
  if (vao && drawCount > 0) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const view = mat4.lookAt(getCamPos(), camTarget, [0, 1, 0]);
    const normMat = mat4.transpose(mat4.invert(view));

    gl.useProgram(prog);
    gl.uniformMatrix4fv(uMVP, false, mvp);
    gl.uniformMatrix4fv(uNormMat, false, normMat);
    gl.uniform1i(uSectionEnabled, sectionEnabled ? 1 : 0);
    gl.uniform4fv(uSectionPlane, sectionPlane);
    gl.uniform1f(uEdgeStrength, 8.0);

    gl.bindVertexArray(vao);
    gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }

  requestAnimationFrame(render);
}

// ═══════════════════════════════════════════════════════════════════
// 8. SSE CLIENT
// ═══════════════════════════════════════════════════════════════════
let sseRetryDelay = 1000;
function connectSSE() {
  const es = new EventSource('/events');
  es.onopen = () => { sseRetryDelay = 1000; }; // Reset backoff on success
  es.onmessage = (e) => {
    try { handleCommand(JSON.parse(e.data)); }
    catch (err) { console.error('SSE parse error:', err); }
  };
  es.onerror = () => {
    es.close();
    setTimeout(connectSSE, sseRetryDelay);
    sseRetryDelay = Math.min(sseRetryDelay * 2, 30000);
  };
}

// ═══════════════════════════════════════════════════════════════════
// 9. MESH STREAMING (pre-pass + job batches — the canonical geometry path)
// ═══════════════════════════════════════════════════════════════════
// Drop-in replacement for the removed legacy wasmApi.parseMeshesAsync.
// Same callback contract: onBatch(meshes, { percent }) and onComplete().
// meshes are MeshDataJs objects (.expressId/.ifcType/.positions/.normals/
// .indices/.color), identical to what the old async API yielded.

// wasm stores each mesh's positions relative to its own per-element local
// frame, not absolute world coordinates -- world position = origin + position
// (see MeshDataJs.origin; local-frame storage defaults ON for wasm so f32
// vertices stay precise at building/georef scale). origin is [0,0,0] when
// positions are already absolute, so this is a no-op in that case (#2261:
// this fold was missing entirely, collapsing every element toward its own
// AABB centre near the shared (0,0,0) origin).
function foldOrigin(positions, origin) {
  if (!origin || (origin[0] === 0 && origin[1] === 0 && origin[2] === 0)) {
    return positions;
  }
  const ox = origin[0], oy = origin[1], oz = origin[2];
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i] + ox;
    out[i + 1] = positions[i + 1] + oy;
    out[i + 2] = positions[i + 2] + oz;
  }
  return out;
}

// A batch call takes one length and one angle scale. A file whose projects use
// different units carries projectUnits, and each unit class then needs a call of
// its own (#14634). Any other file keeps its job list and scales as they are.
function unitBatches(pre, jobs) {
  const units = pre.projectUnits;
  if (!units) return [{ jobs, unitScale: pre.unitScale, planeAngle: pre.planeAngleToRadians }];
  const classOf = new Map();
  units.jobIds.forEach((id, i) => classOf.set(id, units.jobClasses[i]));
  const byClass = new Map();
  for (let at = 0; at < jobs.length; at += 3) {
    const unitClass = classOf.get(jobs[at]) || 0;
    if (!byClass.has(unitClass)) byClass.set(unitClass, []);
    byClass.get(unitClass).push(jobs[at], jobs[at + 1], jobs[at + 2]);
  }
  return [...byClass].map(([unitClass, kept]) => ({
    jobs: Uint32Array.from(kept),
    unitScale: units.lengthScales[unitClass],
    planeAngle: units.planeAngles[unitClass],
  }));
}

async function parseMeshesViaPrePass(api, content, opts) {
  opts = opts || {};
  const batchSize = opts.batchSize || 50;
  const onBatch = opts.onBatch;
  const onComplete = opts.onComplete;

  const bytes = new TextEncoder().encode(content);
  const pre = api.buildPrePassOnce(bytes);
  try {
    const total = (pre && pre.totalJobs) || 0;

    if (pre && pre.jobs && total > 0) {
      const rtcX = pre.rtcOffset ? (pre.rtcOffset[0] || 0) : 0;
      const rtcY = pre.rtcOffset ? (pre.rtcOffset[1] || 0) : 0;
      const rtcZ = pre.rtcOffset ? (pre.rtcOffset[2] || 0) : 0;
      // Cap at ~30 batches like the main viewer's byte-streaming path.
      const step = Math.max(batchSize, Math.ceil(total / 30));
      for (let start = 0; start < total; start += step) {
        const end = Math.min(start + step, total);
        const jobSlice = pre.jobs.slice(start * 3, end * 3);
        for (const batch of unitBatches(pre, jobSlice)) {
          const collection = api.processGeometryBatch(
            bytes, batch.jobs, batch.unitScale, rtcX, rtcY, rtcZ, pre.needsShift,
            pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
            batch.planeAngle, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
          );
          // MeshDataJs getters copy into JS-owned typed arrays, so freeing the
          // WASM handles below is safe. Free every mesh + the collection per
          // batch, or the viewer leaks WASM memory and can OOM on a large load.
          try {
            const meshes = [];
            for (let i = 0; i < collection.length; i++) {
              const m = collection.get(i);
              if (m) meshes.push(m);
            }
            try {
              if (meshes.length && onBatch) {
                onBatch(meshes, { percent: Math.min(100, Math.round((end / total) * 100)) });
              }
            } finally {
              for (const m of meshes) m.free();
            }
          } finally {
            collection.free();
          }
        }
        // Yield to the event loop so the canvas paints progressively.
        await new Promise(r => setTimeout(r, 0));
      }
    }
  } finally {
    if (api.clearPrePassCache) api.clearPrePassCache();
  }

  if (onComplete) onComplete();
}

// ═══════════════════════════════════════════════════════════════════
// 9. LOAD MODEL
// ═══════════════════════════════════════════════════════════════════
async function loadModel() {
  const loadingText = document.getElementById('loading-text');
  const progressBar = document.getElementById('progress-bar');
  const statsEl = document.getElementById('model-stats');

  try {
    loadingText.textContent = 'Initializing geometry engine...';
    const wasm = await import('/wasm/ifc-lite.js');
    await wasm.default();
    const api = new wasm.IfcAPI();
    wasmApi = api; // Store globally for addGeometry

    loadingText.textContent = 'Downloading model...';
    const resp = await fetch('/model.ifc');

    if (resp.status === 204) {
      // Empty mode — no model to load, just wait for commands
      statsEl.textContent = 'Empty scene — waiting for geometry';
    } else {
      if (!resp.ok) throw new Error('The model file is unavailable or was replaced. Reopen the viewer.');
      const buffer = await resp.arrayBuffer();
      const content = new TextDecoder().decode(buffer);
      loadingText.textContent = 'Parsing geometry...';

      let cameraFitted = false;
      await parseMeshesViaPrePass(api, content, {
        batchSize: 50,
        onBatch: (meshes, progress) => {
          const batch = meshes.map(m => ({
            expressId: m.expressId,
            ifcType: m.ifcType || 'Unknown',
            // Fold the per-mesh local frame into world positions -- see foldOrigin's own docstring (#2261).
            positions: foldOrigin(m.positions, m.origin),
            normals: m.normals,
            indices: m.indices,
            color: [m.color[0], m.color[1], m.color[2], m.color[3] ?? 1],
            hasTexture: meshHasOmittedTexture(m),
          }));
          addMeshBatch(batch);
          progressBar.style.width = progress.percent + '%';

          if (!cameraFitted && totalVertices > 0) {
            fitCamera();
            cameraFitted = true;
          }

          statsEl.textContent = totalTriangles.toLocaleString() + ' triangles, ' +
            entityMap.size.toLocaleString() + ' entities (' + Math.round(progress.percent) + '%)';
        },
        onComplete: () => {
          progressBar.style.width = '100%';
          setTimeout(() => { document.getElementById('progress-wrap').style.opacity = '0'; }, 1000);
          reportOmittedTextures(true);
        },
      });

      if (totalVertices > 0) fitCamera();

      statsEl.textContent = totalTriangles.toLocaleString() + ' triangles, ' +
        entityMap.size.toLocaleString() + ' entities';
      statsEl.title = [...typeCounts.entries()].sort((a,b) => b[1]-a[1]).slice(0, 8)
        .map(([t,c]) => t + ': ' + c).join(', ');
    }

    document.getElementById('loading').style.display = 'none';

  } catch (err) {
    loadingText.textContent = 'Error: ' + err.message;
    console.error('Load error:', err);
  }
}

// ═══════════════════════════════════════════════════════════════════
// 10. INIT
// ═══════════════════════════════════════════════════════════════════
requestAnimationFrame(render);
connectSSE();
loadModel();

window.addEventListener('keydown', (e) => {
  if (e.key === 'h' || e.key === 'Home') fitCamera();
  if (e.key === 'Escape') {
    colorOverrides.clear();
    sectionEnabled = false;
    markAllColorsDirty();
    refreshColors();
    document.getElementById('pick-info').style.display = 'none';
  }
});`;
