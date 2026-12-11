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

// ═══════════════════════════════════════════════════════════════════
// 4. CAMERA WITH INERTIA
// ═══════════════════════════════════════════════════════════════════
let camTheta = Math.PI * 0.25;
let camPhi = Math.PI * 0.3;
let camDist = 50;
let camTarget = [0, 0, 0];
// Smooth orbit targets — mouse input writes here, render loop lerps toward them
let camThetaTarget = camTheta;
let camPhiTarget = camPhi;
const ORBIT_SMOOTHING = 0.35; // lerp factor per frame (higher = snappier)
// Inertia
let camVelTheta = 0, camVelPhi = 0;
let camVelPanX = 0, camVelPanY = 0, camVelPanZ = 0;
const FRICTION = 0.88;
// Animation
let camAnimating = false;
let camAnimStart, camAnimDuration, camAnimFrom, camAnimTo;

function getCamPos() {
  const sp = Math.sin(camPhi), cp = Math.cos(camPhi);
  const st = Math.sin(camTheta), ct = Math.cos(camTheta);
  return [
    camTarget[0] + camDist * sp * ct,
    camTarget[1] + camDist * cp,
    camTarget[2] + camDist * sp * st,
  ];
}

function fitCamera() {
  const cx = (boundsMin[0] + boundsMax[0]) / 2;
  const cy = (boundsMin[1] + boundsMax[1]) / 2;
  const cz = (boundsMin[2] + boundsMax[2]) / 2;
  const dx = boundsMax[0] - boundsMin[0];
  const dy = boundsMax[1] - boundsMin[1];
  const dz = boundsMax[2] - boundsMin[2];
  const maxDim = Math.max(dx, dy, dz, 0.1);
  camTarget = [cx, cy, cz];
  camDist = maxDim * 1.5;
  camTheta = camThetaTarget = Math.PI * 0.25;
  camPhi = camPhiTarget = Math.PI * 0.3;
  camVelTheta = camVelPhi = camVelPanX = camVelPanY = camVelPanZ = 0;
}

function flyTo(targetPos, dist) {
  camAnimating = true;
  camAnimStart = performance.now();
  camAnimDuration = 600;
  camAnimFrom = { target: [...camTarget], dist: camDist };
  camAnimTo = { target: targetPos, dist };
  camVelTheta = camVelPhi = camVelPanX = camVelPanY = camVelPanZ = 0;
}

function updateCamAnimation() {
  if (camAnimating) {
    const t = Math.min(1, (performance.now() - camAnimStart) / camAnimDuration);
    const ease = t < 0.5 ? 2*t*t : 1-(-2*t+2)*(-2*t+2)/2;
    camTarget = camAnimFrom.target.map((v,i) => v + (camAnimTo.target[i]-v)*ease);
    camDist = camAnimFrom.dist + (camAnimTo.dist - camAnimFrom.dist) * ease;
    if (t >= 1) camAnimating = false;
  }
  // Smooth orbit: lerp actual angles toward targets every frame
  camTheta += (camThetaTarget - camTheta) * ORBIT_SMOOTHING;
  camPhi += (camPhiTarget - camPhi) * ORBIT_SMOOTHING;

  // Inertia (only when not dragging)
  if (!isDragging) {
    camThetaTarget += camVelTheta;
    camPhiTarget = Math.max(0.05, Math.min(Math.PI - 0.05, camPhiTarget + camVelPhi));
    camTarget[0] += camVelPanX;
    camTarget[1] += camVelPanY;
    camTarget[2] += camVelPanZ;
    camVelTheta *= FRICTION; camVelPhi *= FRICTION;
    camVelPanX *= FRICTION; camVelPanY *= FRICTION; camVelPanZ *= FRICTION;
    if (Math.abs(camVelTheta) < 1e-5) camVelTheta = 0;
    if (Math.abs(camVelPhi) < 1e-5) camVelPhi = 0;
  }
}

// Mouse controls
let isDragging = false;
let isPanning = false;
let lastMouse = [0, 0];
let mouseDownPos = [0, 0];
let didDrag = false;
const DRAG_THRESHOLD = 3; // px – movement beyond this suppresses click

canvas.addEventListener('mousedown', (e) => {
  isDragging = true;
  didDrag = false;
  isPanning = e.button === 1 || e.button === 2 || e.shiftKey;
  lastMouse = [e.clientX, e.clientY];
  mouseDownPos = [e.clientX, e.clientY];
  camVelTheta = camVelPhi = camVelPanX = camVelPanY = camVelPanZ = 0;
  e.preventDefault();
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('mouseup', () => { isDragging = false; isPanning = false; });

window.addEventListener('mousemove', (e) => {
  if (!isDragging) return;
  if (!didDrag) {
    const totalDx = e.clientX - mouseDownPos[0];
    const totalDy = e.clientY - mouseDownPos[1];
    if (totalDx * totalDx + totalDy * totalDy > DRAG_THRESHOLD * DRAG_THRESHOLD) {
      didDrag = true;
    }
  }
  const dx = e.clientX - lastMouse[0];
  const dy = e.clientY - lastMouse[1];
  lastMouse = [e.clientX, e.clientY];

  if (isPanning) {
    const panSpeed = camDist * 0.0015;
    // Compute camera right and up vectors for screen-aligned panning
    const ct = Math.cos(camTheta), st = Math.sin(camTheta);
    const rightX = st, rightZ = -ct;
    camVelPanX = -dx * panSpeed * rightX;
    camVelPanZ = -dx * panSpeed * rightZ;
    camVelPanY = dy * panSpeed;
    camTarget[0] += camVelPanX;
    camTarget[1] += camVelPanY;
    camTarget[2] += camVelPanZ;
  } else {
    camVelTheta = dx * 0.004;
    camVelPhi = -dy * 0.004;
    camThetaTarget += camVelTheta;
    camPhiTarget = Math.max(0.05, Math.min(Math.PI - 0.05, camPhiTarget + camVelPhi));
  }
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  camDist *= 1 + e.deltaY * 0.001;
  camDist = Math.max(0.01, camDist);
}, { passive: false });

// Touch controls
let lastTouches = [];
canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  lastTouches = [...e.touches].map(t => [t.clientX, t.clientY]);
}, { passive: false });
canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();
  const touches = [...e.touches].map(t => [t.clientX, t.clientY]);
  if (touches.length === 1 && lastTouches.length >= 1) {
    const dx = touches[0][0] - lastTouches[0][0];
    const dy = touches[0][1] - lastTouches[0][1];
    camThetaTarget -= dx * 0.005;
    camPhiTarget = Math.max(0.05, Math.min(Math.PI - 0.05, camPhiTarget - dy * 0.005));
  } else if (touches.length === 2 && lastTouches.length >= 2) {
    const d1 = Math.hypot(lastTouches[1][0]-lastTouches[0][0], lastTouches[1][1]-lastTouches[0][1]);
    const d2 = Math.hypot(touches[1][0]-touches[0][0], touches[1][1]-touches[0][1]);
    camDist *= d1 / Math.max(d2, 1);
    camDist = Math.max(0.01, camDist);
  }
  lastTouches = touches;
}, { passive: false });

// ═══════════════════════════════════════════════════════════════════
// 5. PICKING
// ═══════════════════════════════════════════════════════════════════
let pickFbo = null, pickTex = null, pickDepth = null;
let pickW = 0, pickH = 0;

function ensurePickFbo() {
  if (pickFbo && pickW === canvas.width && pickH === canvas.height) return;
  if (pickFbo) { gl.deleteFramebuffer(pickFbo); gl.deleteTexture(pickTex); gl.deleteRenderbuffer(pickDepth); }
  pickW = canvas.width; pickH = canvas.height;
  pickFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, pickFbo);
  pickTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, pickTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pickW, pickH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pickTex, 0);
  pickDepth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, pickDepth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, pickW, pickH);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, pickDepth);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

canvas.addEventListener('click', (e) => {
  if (didDrag) return; // Was a drag, not a click
  if (!pickVao || drawCount === 0) return;
  ensurePickFbo();
  const mvp = getMVP();

  // Render entity IDs into pick FBO using dedicated pick shader + pick VAO
  gl.bindFramebuffer(gl.FRAMEBUFFER, pickFbo);
  gl.viewport(0, 0, pickW, pickH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.BLEND);

  gl.useProgram(pickProg);
  gl.uniformMatrix4fv(pMVP, false, mvp);
  gl.bindVertexArray(pickVao);
  gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_INT, 0);
  gl.bindVertexArray(null);

  // Read pixel
  const dpr = Math.min(window.devicePixelRatio, 2);
  const px = Math.floor(e.clientX * dpr);
  const py = pickH - Math.floor(e.clientY * dpr) - 1;
  const pixel = new Uint8Array(4);
  gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.enable(gl.BLEND);

  const pickIndex = (pixel[0] << 16) | (pixel[1] << 8) | pixel[2];
  const pickedId = pickIndexToEntity.get(pickIndex);
  if (pickIndex > 0 && pickedId !== undefined && entityMap.has(pickedId)) {
    showPickInfo(pickedId);
    const info = entityMap.get(pickedId);
    fetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'picked', expressId: pickedId, ifcType: info.ifcType }),
    }).catch(() => {});
  } else {
    document.getElementById('pick-info').style.display = 'none';
  }
});

function showPickInfo(eid) {
  const info = entityMap.get(eid);
  if (!info) return;
  const el = document.getElementById('pick-info');
  el.style.display = 'block';
  // Render model-supplied values as text.
  el.textContent = '';
  const row = (cls, text) => {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = text;
    return d;
  };
  el.appendChild(row('label', 'Entity #' + eid));
  el.appendChild(row('value', info.ifcType));
  el.appendChild(row('label', 'Triangles'));
  el.appendChild(row('value', Math.floor(info.indexCount / 3).toLocaleString()));
}

// ═══════════════════════════════════════════════════════════════════
// 6. COMMAND HANDLER
// ═══════════════════════════════════════════════════════════════════
const colorOverrides = new Map();
const STOREY_PALETTE = [
  [0.23,0.55,0.96,1],[0.16,0.73,0.44,1],[0.90,0.30,0.24,1],
  [0.95,0.77,0.06,1],[0.60,0.36,0.71,1],[1.0,0.50,0.05,1],
  [0.10,0.74,0.74,1],[0.83,0.33,0.58,1],[0.38,0.70,0.24,1],
  [0.35,0.47,0.85,1],
];

function applyColorOverrides(colArray) {
  for (const [eid, color] of colorOverrides) {
    const info = entityMap.get(eid);
    if (!info) continue;
    for (const seg of info.segments) {
      for (let i = 0; i < seg.vertexCount; i++) {
        const vi = (seg.vertexStart + i) * 4;
        colArray[vi] = color[0]; colArray[vi+1] = color[1];
        colArray[vi+2] = color[2]; colArray[vi+3] = color[3];
      }
    }
  }
}

// Track which entity IDs have changed since last refreshColors
let colorDirtyAll = true; // true = full rebuild needed (initial load, reset)
const colorDirtyEntities = new Set();

function markColorDirty(eid) { colorDirtyEntities.add(eid); }
function markAllColorsDirty() { colorDirtyAll = true; }

function refreshColors() {
  if (!vao) return;

  if (colorDirtyAll) {
    // Full rebuild — needed after initial load or reset
    const col = mergeFloat32(colors, totalVertices * 4);
    applyColorOverrides(col);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    colorDirtyAll = false;
    colorDirtyEntities.clear();
    return;
  }

  // Partial update — only update changed entities via bufferSubData
  if (colorDirtyEntities.size === 0) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, colBuffer);
  for (const eid of colorDirtyEntities) {
    const info = entityMap.get(eid);
    if (!info) continue;
    const override = colorOverrides.get(eid);
    for (const seg of info.segments) {
      const buf = new Float32Array(seg.vertexCount * 4);
      if (override) {
        for (let i = 0; i < seg.vertexCount; i++) {
          buf[i*4] = override[0]; buf[i*4+1] = override[1];
          buf[i*4+2] = override[2]; buf[i*4+3] = override[3];
        }
      } else {
        // Restore default color from the original colors array
        const dc = info.defaultColor;
        for (let i = 0; i < seg.vertexCount; i++) {
          buf[i*4] = dc[0]; buf[i*4+1] = dc[1]; buf[i*4+2] = dc[2]; buf[i*4+3] = dc[3];
        }
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, seg.vertexStart * 4 * 4, buf);
    }
  }
  colorDirtyEntities.clear();
}

const NAMED_COLORS = {
  red:[1,0,0,1],green:[0,0.7,0,1],blue:[0,0.3,1,1],yellow:[1,0.9,0,1],
  orange:[1,0.5,0,1],purple:[0.6,0.2,0.8,1],cyan:[0,0.8,0.8,1],
  white:[1,1,1,1],pink:[1,0.4,0.7,1],gray:[0.5,0.5,0.5,1],
};

function resolveColor(c) {
  if (typeof c === 'string') return NAMED_COLORS[c.toLowerCase()] || [1,0,0,1];
  if (Array.isArray(c)) return c;
  return [1,0,0,1];
}

function matchesType(info, type) {
  // Require exact IFC EXPRESS name match (e.g. "IfcWall", not "Wall")
  return info.ifcType === type;
}

function getEntityBoundsForFilter(filterFn) {
  const tMin = [Infinity,Infinity,Infinity], tMax = [-Infinity,-Infinity,-Infinity];
  let found = false;
  for (const [eid, info] of entityMap) {
    if (!filterFn(eid, info)) continue;
    found = true;
    for (let k = 0; k < 3; k++) {
      tMin[k] = Math.min(tMin[k], info.boundsMin[k]);
      tMax[k] = Math.max(tMax[k], info.boundsMax[k]);
    }
  }
  if (!found) return null;
  return { min: tMin, max: tMax };
}

function handleCommand(cmd) {
  showCmdLog(cmd.action);
  switch (cmd.action) {
    case 'colorize': {
      const color = resolveColor(cmd.color);
      for (const [eid, info] of entityMap) {
        if (matchesType(info, cmd.type)) { colorOverrides.set(eid, color); markColorDirty(eid); }
      }
      refreshColors();
      break;
    }
    case 'isolate': {
      const types = cmd.types || [cmd.type];
      for (const [eid, info] of entityMap) {
        if (!types.some(t => matchesType(info, t))) {
          colorOverrides.set(eid, [0.3, 0.3, 0.35, 0.06]);
        } else {
          colorOverrides.delete(eid);
        }
        markColorDirty(eid);
      }
      refreshColors();
      break;
    }
    case 'xray': {
      const opacity = cmd.opacity ?? 0.15;
      for (const [eid, info] of entityMap) {
        if (matchesType(info, cmd.type)) {
          const dc = info.defaultColor;
          colorOverrides.set(eid, [dc[0], dc[1], dc[2], opacity]);
          markColorDirty(eid);
        }
      }
      refreshColors();
      break;
    }
    case 'flyto': {
      const bounds = getEntityBoundsForFilter((eid, info) =>
        cmd.ids ? cmd.ids.includes(eid) : matchesType(info, cmd.type)
      );
      if (bounds) {
        const center = bounds.min.map((v,i) => (v + bounds.max[i]) / 2);
        const dim = Math.max(...bounds.max.map((v,i) => v - bounds.min[i]), 0.1);
        flyTo(center, dim * 1.5);
      }
      break;
    }
    case 'colorizeEntities': {
      const color = resolveColor(cmd.color);
      for (const id of cmd.ids) { colorOverrides.set(id, color); markColorDirty(id); }
      refreshColors();
      break;
    }
    case 'isolateEntities': {
      const idSet = new Set(cmd.ids);
      for (const [eid] of entityMap) {
        if (!idSet.has(eid)) {
          colorOverrides.set(eid, [0.3, 0.3, 0.35, 0.06]);
        } else {
          colorOverrides.delete(eid);
        }
        markColorDirty(eid);
      }
      refreshColors();
      break;
    }
    case 'hideEntities': {
      for (const id of cmd.ids) { colorOverrides.set(id, [0, 0, 0, 0]); markColorDirty(id); }
      refreshColors();
      break;
    }
    case 'showEntities': {
      for (const id of cmd.ids) { colorOverrides.delete(id); markColorDirty(id); }
      refreshColors();
      break;
    }
    case 'resetColorEntities': {
      for (const id of cmd.ids) { colorOverrides.delete(id); markColorDirty(id); }
      refreshColors();
      break;
    }
    case 'selectEntities': {
      const first = cmd.ids?.find(id => entityMap.has(id));
      if (first !== undefined) showPickInfo(first);
      else document.getElementById('pick-info').style.display = 'none';
      break;
    }
    case 'highlight': {
      for (const id of (cmd.ids || [])) { colorOverrides.set(id, [1, 0.9, 0, 1]); markColorDirty(id); }
      refreshColors();
      break;
    }

    case 'section': {
      sectionEnabled = true;
      // Accept both flat (cmd.axis/cmd.position) and nested (cmd.section.axis/position) formats
      const sec = cmd.section || cmd;
      const axis = (sec.axis || 'y').toLowerCase();
      const axisIdx = axis === 'x' ? 0 : axis === 'z' ? 2 : 1;
      // Support "center", percentage strings like "50%", or absolute numbers
      let pos;
      const rawPos = sec.position;
      if (rawPos === 'center' || rawPos === undefined) {
        pos = (boundsMin[axisIdx] + boundsMax[axisIdx]) / 2;
      } else if (typeof rawPos === 'string' && rawPos.endsWith('%')) {
        const pct = parseFloat(rawPos) / 100;
        pos = boundsMin[axisIdx] + (boundsMax[axisIdx] - boundsMin[axisIdx]) * pct;
      } else {
        pos = Number(rawPos) || 0;
      }
      sectionPlane = [
        axis === 'x' ? 1 : 0,
        axis === 'y' ? 1 : 0,
        axis === 'z' ? 1 : 0,
        pos,
      ];
      break;
    }
    case 'clearSection':
      sectionEnabled = false;
      break;

    // ── Color by storey (Y-based binning, adaptive to model scale) ──
    case 'colorByStorey': {
      // Compute adaptive bin size from model Y extent instead of hardcoded 3m
      const yExtent = boundsMax[1] - boundsMin[1];
      // Aim for ~3-10 storeys; clamp bin size to reasonable range
      const targetStoreys = Math.max(3, Math.min(10, Math.round(yExtent / 3)));
      const binSize = Math.max(yExtent / targetStoreys, 0.01);
      const yGroups = new Map();
      for (const [eid, info] of entityMap) {
        const avgY = (info.boundsMin[1] + info.boundsMax[1]) / 2;
        const bin = Math.floor((avgY - boundsMin[1]) / binSize);
        if (!yGroups.has(bin)) yGroups.set(bin, []);
        yGroups.get(bin).push(eid);
      }
      const sortedBins = [...yGroups.keys()].sort((a,b) => a-b);
      for (let i = 0; i < sortedBins.length; i++) {
        const color = STOREY_PALETTE[i % STOREY_PALETTE.length];
        for (const eid of yGroups.get(sortedBins[i])) colorOverrides.set(eid, color);
      }
      markAllColorsDirty();
      refreshColors();
      break;
    }

    // ── Add geometry (live creation streaming) ──
    case 'addGeometry': {
      if (!wasmApi || !cmd.ifcContent) break;
      // Each addGeometry call gets a unique ID namespace to prevent collisions
      nextIdNamespace++;
      const idOffset = nextIdNamespace * ID_NAMESPACE_SIZE;
      parseMeshesViaPrePass(wasmApi, cmd.ifcContent, {
        batchSize: 50,
        onBatch: (meshes) => {
          const batch = meshes.map(m => ({
            expressId: m.expressId + idOffset,
            ifcType: m.ifcType || 'Created',
            positions: foldOrigin(m.positions, m.origin),
            normals: m.normals,
            indices: m.indices,
            color: [m.color[0], m.color[1], m.color[2], m.color[3] ?? 1],
          }));
          addMeshBatch(batch);
          // Track and auto-highlight new geometry in green
          for (const m of batch) {
            createdEntityIds.add(m.expressId);
            colorOverrides.set(m.expressId, [0.2, 0.9, 0.4, 1]);
            markColorDirty(m.expressId);
          }
          refreshColors();
          document.getElementById('model-stats').textContent =
            totalTriangles.toLocaleString() + ' triangles, ' +
            entityMap.size.toLocaleString() + ' entities';
        },
      }).catch(err => console.error('addGeometry error:', err));
      break;
    }

    // ── Programmatic camera views (for CLI/LLM) ──
    case 'setView': {
      // Named views: front, back, left, right, top, bottom, iso
      // theta = azimuth around Y, phi = angle from Y+ (0=top, PI/2=horizon)
      const VIEWS = {
        front:  { theta: 0,               phi: Math.PI * 0.4 },
        back:   { theta: Math.PI,          phi: Math.PI * 0.4 },
        left:   { theta: Math.PI * 1.5,    phi: Math.PI * 0.4 },
        right:  { theta: Math.PI * 0.5,    phi: Math.PI * 0.4 },
        top:    { theta: 0,               phi: 0.05 },
        bottom: { theta: 0,               phi: Math.PI - 0.05 },
        iso:    { theta: Math.PI * 0.25,   phi: Math.PI * 0.3 },
      };
      const view = cmd.view?.toLowerCase();
      const preset = VIEWS[view];
      if (preset) {
        camAnimating = true;
        camAnimStart = performance.now();
        camAnimDuration = 500;
        camAnimFrom = { target: [...camTarget], dist: camDist };
        camAnimTo = { target: [...camTarget], dist: camDist };
        // Animate theta/phi by setting target directly after animation
        camTheta = camThetaTarget = preset.theta;
        camPhi = camPhiTarget = preset.phi;
        camVelTheta = camVelPhi = 0;
      }
      break;
    }

    case 'camera': { // bim.viewer.setCamera/SDK; state: Partial<CameraState> {mode?,position?,target?,up?} — mode/up unused (perspective-only)
      const s = (cmd && cmd.state) || {};
      if (Array.isArray(s.target)) camTarget = [s.target[0], s.target[1], s.target[2]];
      if (Array.isArray(s.position)) {
        const dx = s.position[0] - camTarget[0], dy = s.position[1] - camTarget[1], dz = s.position[2] - camTarget[2], dist = Math.hypot(dx, dy, dz);
        if (dist > 1e-9) { camDist = dist; camPhi = camPhiTarget = Math.acos(Math.max(-1, Math.min(1, dy / dist))); camTheta = camThetaTarget = Math.atan2(dz, dx); }
      }
      camAnimating = false; camVelTheta = camVelPhi = camVelPanX = camVelPanY = camVelPanZ = 0;
      break;
    }

    // ── Remove created geometry ──
    case 'removeCreated': {
      // Hide all entities added via addGeometry by making them fully transparent
      for (const eid of createdEntityIds) {
        colorOverrides.set(eid, [0, 0, 0, 0]);
        markColorDirty(eid);
      }
      createdEntityIds.clear();
      refreshColors();
      document.getElementById('model-stats').textContent =
        totalTriangles.toLocaleString() + ' triangles, ' +
        entityMap.size.toLocaleString() + ' entities';
      break;
    }

    // ── General ──
    case 'showall':
      colorOverrides.clear();
      markAllColorsDirty();
      refreshColors();
      break;
    case 'reset':
      colorOverrides.clear();
      sectionEnabled = false;
      markAllColorsDirty();
      refreshColors();
      fitCamera();
      break;
    case 'connected':
      break;
    default:
      console.log('Unknown command:', cmd);
  }
}

function showCmdLog(action) {
  if (action === 'connected') return;
  const el = document.getElementById('cmd-log');
  el.style.display = 'block';
  el.textContent = '> ' + action;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.style.display = 'none'; }, 2500);
}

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
