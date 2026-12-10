/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Self-contained WebGL 2 viewer HTML template for the CLI `view` command.
 *
 * Features: progressive geometry streaming via @ifc-lite/wasm, edge-enhanced
 * rendering (dFdx/dFdy normal discontinuity detection), a distance-faded
 * ground grid, section plane clipping, an orbit camera with smooth inertia,
 * GPU color-ID entity picking, live geometry addition (addGeometry), and the
 * full command API (colorize, isolate, xray, highlight, section, etc).
 *
 * Communication: CLI to browser over Server-Sent Events (/events); browser
 * to CLI via POST /api/command.
 */

import { VIEWER_HTML_SHADERS_SCRIPT } from './viewer-html-shaders.js';
import { VIEWER_HTML_SCENE_SCRIPT } from './viewer-html-scene.js';
import { VIEWER_HTML_CONTROLS_SCRIPT } from './viewer-html-controls.js';
import { VIEWER_HTML_COMMANDS_SCRIPT } from './viewer-html-commands.js';

export function getViewerHtml(modelName: string): string {
  // Escape HTML special characters to prevent injection via crafted filenames
  const safe = modelName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safe} — ifc-lite 3D</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#1a1a2e}
canvas{display:block;width:100%;height:100%;cursor:grab}
canvas:active{cursor:grabbing}
#overlay{position:absolute;top:0;left:0;right:0;pointer-events:none;padding:12px 16px;display:flex;justify-content:space-between;align-items:flex-start}
#info{color:#e0e0e0;font-size:13px;background:rgba(20,20,40,0.85);padding:8px 14px;border-radius:8px;backdrop-filter:blur(8px);pointer-events:auto}
#info h2{font-size:14px;font-weight:600;margin-bottom:2px;color:#fff}
#info span{opacity:0.7;font-size:12px}
#status{color:#e0e0e0;font-size:12px;background:rgba(20,20,40,0.85);padding:8px 14px;border-radius:8px;backdrop-filter:blur(8px);text-align:right;pointer-events:auto}
#progress-wrap{position:absolute;bottom:0;left:0;right:0;height:3px;background:rgba(255,255,255,0.1)}
#progress-bar{height:100%;width:0%;background:linear-gradient(90deg,#4f8cff,#a855f7);transition:width 0.2s}
#pick-info{position:absolute;bottom:16px;left:16px;color:#fff;font-size:12px;background:rgba(20,20,40,0.9);padding:10px 14px;border-radius:8px;backdrop-filter:blur(8px);display:none;max-width:350px;pointer-events:auto}
#pick-info .label{opacity:0.6;font-size:11px;text-transform:uppercase;letter-spacing:0.5px}
#pick-info .value{font-weight:500;margin-bottom:4px}
#cmd-log{position:absolute;bottom:16px;right:16px;color:#a0f0a0;font-size:11px;background:rgba(20,20,40,0.9);padding:8px 12px;border-radius:8px;display:none;pointer-events:auto;max-width:320px;font-family:monospace}
.loading-screen{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#1a1a2e;color:#fff;z-index:10}
.loading-screen h1{font-size:24px;font-weight:300;margin-bottom:8px}
.loading-screen p{font-size:14px;opacity:0.6}
.spinner{width:40px;height:40px;border:3px solid rgba(255,255,255,0.1);border-top-color:#4f8cff;border-radius:50%;animation:spin 0.8s linear infinite;margin-bottom:20px}
@keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div id="loading" class="loading-screen">
  <div class="spinner"></div>
  <h1>Loading ${safe}</h1>
  <p id="loading-text">Initializing WASM engine...</p>
</div>
<canvas id="c" tabindex="0"></canvas>
<div id="overlay">
  <div id="info"><h2>${safe}</h2><span id="model-stats">Loading...</span></div>
  <div id="status"><span id="fps"></span></div>
</div>
<div id="progress-wrap"><div id="progress-bar"></div></div>
<div id="pick-info"></div>
<div id="cmd-log"></div>

<script type="module">
${VIEWER_HTML_SHADERS_SCRIPT}

${VIEWER_HTML_SCENE_SCRIPT}

${VIEWER_HTML_CONTROLS_SCRIPT}

${VIEWER_HTML_COMMANDS_SCRIPT}

// ═══════════════════════════════════════════════════════════════════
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
        const collection = api.processGeometryBatch(
          bytes, jobSlice, pre.unitScale, rtcX, rtcY, rtcZ, pre.needsShift,
          pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
          pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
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
});
</script>
</body>
</html>`;
}
