/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline client script section 6 for the standalone CLI WebGL 2 viewer:
 * per-entity color overrides, incremental buffer refreshes, and the SSE/REST
 * command dispatcher (`handleCommand`).
 */

export const VIEWER_HTML_COMMANDS_SCRIPT = `// ═══════════════════════════════════════════════════════════════════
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
            hasTexture: meshHasOmittedTexture(m),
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
}`;
