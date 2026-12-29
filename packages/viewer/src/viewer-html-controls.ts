/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline client script sections 4–5 for the standalone CLI WebGL 2 viewer:
 * inertia orbit/pan/zoom camera, mouse and touch controls, and GPU color-ID
 * framebuffer picking.
 */

export const VIEWER_HTML_CONTROLS_SCRIPT = `// ═══════════════════════════════════════════════════════════════════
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
    }).catch(() => { /* swallow-ok: only tells the CLI about the pick; the pick itself is already shown */ });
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
}`;
