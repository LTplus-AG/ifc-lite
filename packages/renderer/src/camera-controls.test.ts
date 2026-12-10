/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert';

import type { Vec3, Camera, Mat4 } from './types.js';
import { CameraControls } from './camera-controls.js';
import type { CameraInternalState } from './camera-state.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

function len(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function clampUnit(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return vec3(a.x - b.x, a.y - b.y, a.z - b.z);
}

function approxEqual(a: number, b: number, eps = 1e-6): void {
  assert.ok(
    Math.abs(a - b) < eps,
    `expected ${a} ≈ ${b} (diff=${Math.abs(a - b)})`,
  );
}

function makeMat4(): Mat4 {
  return { m: new Float32Array(16) };
}

function makeCamera(pos: Vec3, target: Vec3): Camera {
  return {
    position: { ...pos },
    target: { ...target },
    up: vec3(0, 1, 0),
    fov: Math.PI / 4,
    aspect: 1,
    near: 0.1,
    far: 1000,
  };
}

function makeState(camera: Camera): CameraInternalState {
  return {
    camera,
    viewMatrix: makeMat4(),
    projMatrix: makeMat4(),
    viewProjMatrix: makeMat4(),
    projectionMode: 'perspective',
    orthoSize: 10,
    sceneBounds: null,
    // `null` is the "no tighter orbit anchor, fall back to sceneBounds" state
    // Camera itself starts in (camera.ts), which is what these tests exercise.
    orbitAnchorBounds: null,
    lensShift: { x: 0, y: 0 },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CameraControls – standard orbit', () => {
  let state: CameraInternalState;
  let controls: CameraControls;

  beforeEach(() => {
    // Camera at (0, 10, 20) looking at origin
    state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 0, 0)));
    controls = new CameraControls(state, () => {});
  });

  it('preserves distance to target after orbit', () => {
    const distBefore = len(sub(state.camera.position, state.camera.target));
    controls.orbit(50, 30);
    const distAfter = len(sub(state.camera.position, state.camera.target));
    approxEqual(distBefore, distAfter, 1e-4);
  });

  it('target stays fixed during standard orbit', () => {
    const tBefore = { ...state.camera.target };
    controls.orbit(100, -50);
    approxEqual(state.camera.target.x, tBefore.x);
    approxEqual(state.camera.target.y, tBefore.y);
    approxEqual(state.camera.target.z, tBefore.z);
  });

  it('horizontal orbit changes theta without changing phi much', () => {
    const posBefore = { ...state.camera.position };
    controls.orbit(100, 0); // purely horizontal
    // Y should stay roughly the same (small drift from sensitivity)
    const dirBefore = sub(posBefore, state.camera.target);
    const dirAfter = sub(state.camera.position, state.camera.target);
    approxEqual(dirAfter.y, dirBefore.y, 0.5);
  });
});

describe('CameraControls – external pivot orbit', () => {
  let state: CameraInternalState;
  let controls: CameraControls;

  beforeEach(() => {
    // Camera at (0, 10, 20) looking at (0, 5, 15)
    // Pivot (orbit center) at (5, 5, 15) — off to the side
    state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 5, 15)));
    controls = new CameraControls(state, () => {});
    controls.setOrbitCenter(vec3(5, 5, 15));
  });

  it('preserves distance from position to pivot', () => {
    const pivot = vec3(5, 5, 15);
    const distBefore = len(sub(state.camera.position, pivot));
    controls.orbit(50, 30);
    const distAfter = len(sub(state.camera.position, pivot));
    approxEqual(distBefore, distAfter, 1e-4);
  });

  it('preserves look distance (|target - position|)', () => {
    const lookBefore = len(sub(state.camera.target, state.camera.position));
    controls.orbit(50, 30);
    const lookAfter = len(sub(state.camera.target, state.camera.position));
    approxEqual(lookBefore, lookAfter, 1e-4);
  });

  it('does NOT snap target to pivot', () => {
    const pivot = vec3(5, 5, 15);
    controls.orbit(80, -40);
    const targetDist = len(sub(state.camera.target, pivot));
    assert.ok(targetDist > 0.1, `target should not coincide with pivot (dist=${targetDist})`);
  });

  it('vertical orbit direction matches standard orbit convention', () => {
    // Dragging mouse down (deltaY > 0) should move camera UP (toward top pole)
    // = position.y relative to pivot should increase
    const pivot = vec3(5, 5, 15);
    const yRelBefore = state.camera.position.y - pivot.y;
    // Large positive deltaY = drag down
    controls.orbit(0, 200);
    const yRelAfter = state.camera.position.y - pivot.y;
    assert.ok(
      yRelAfter > yRelBefore,
      `dragging down should move camera up: yRel ${yRelBefore} → ${yRelAfter}`,
    );
  });

  it('vertical orbit opposite direction also works', () => {
    // Dragging mouse up (deltaY < 0) should move camera DOWN
    const pivot = vec3(5, 5, 15);
    const yRelBefore = state.camera.position.y - pivot.y;
    controls.orbit(0, -200);
    const yRelAfter = state.camera.position.y - pivot.y;
    assert.ok(
      yRelAfter < yRelBefore,
      `dragging up should move camera down: yRel ${yRelBefore} → ${yRelAfter}`,
    );
  });

  it('does not get stuck at the top pole', () => {
    // First orbit to near the top pole
    for (let i = 0; i < 50; i++) controls.orbit(0, 100);
    const posAfterUp = { ...state.camera.position };

    // Now orbit back down — should actually move
    for (let i = 0; i < 50; i++) controls.orbit(0, -100);
    const posAfterDown = { ...state.camera.position };

    const moved = len(sub(posAfterDown, posAfterUp));
    assert.ok(moved > 1, `camera should move away from pole (moved=${moved})`);
  });

  it('does not get stuck at the bottom pole', () => {
    // Orbit to near the bottom pole
    for (let i = 0; i < 50; i++) controls.orbit(0, -100);
    const posAfterDown = { ...state.camera.position };

    // Now orbit back up — should actually move
    for (let i = 0; i < 50; i++) controls.orbit(0, 100);
    const posAfterUp = { ...state.camera.position };

    const moved = len(sub(posAfterUp, posAfterDown));
    assert.ok(moved > 1, `camera should move away from bottom pole (moved=${moved})`);
  });

  it('keeps an upright horizon-locked orthonormal basis even at exact ±90° zenith/nadir', () => {
    for (const dirY of [80, -80] as const) {
      const s = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 5, 15)));
      const c = new CameraControls(s, () => {});
      c.setOrbitCenter(vec3(5, 5, 15));
      for (let i = 0; i < 40; i++) {
        c.orbit(i % 3 === 0 ? 30 : -30, dirY);
        const look = sub(s.camera.target, s.camera.position);
        const lookLen = len(look);
        const upLen = len(s.camera.up);
        const dotFU = (look.x * s.camera.up.x + look.y * s.camera.up.y + look.z * s.camera.up.z) / (lookLen * upLen);
        assert.ok(lookLen > 0 && upLen > 0.999 && upLen < 1.001, `dirY=${dirY} step ${i}: non-unit up=${upLen}`);
        assert.ok(Math.abs(dotFU) < 1e-6, `dirY=${dirY} step ${i}: up not orthogonal to look (dot=${dotFU})`);
        assert.ok(s.camera.up.y >= -1e-6, `dirY=${dirY} step ${i}: flipped upside-down (up.y=${s.camera.up.y})`);
      }
      const look = sub(s.camera.target, s.camera.position);
      const lookY = look.y / len(look);
      if (dirY > 0) assert.ok(lookY < -0.999999, `expected zenith (lookY=${lookY})`);
      else assert.ok(lookY > 0.999999, `expected nadir (lookY=${lookY})`);
      // A subsequent rejected orbit call must clear the stale pitch-clamped flag.
      assert.strictEqual(c.orbit(Number.NaN, 0), false);
      assert.strictEqual(c.consumePitchClamped(), false);
    }
  });

  it('horizontal orbit works near the top pole', () => {
    // Move to near the top pole
    for (let i = 0; i < 50; i++) controls.orbit(0, 100);
    const posBefore = { ...state.camera.position };

    // Horizontal orbit should still work
    controls.orbit(200, 0);
    const posAfter = { ...state.camera.position };

    const moved = len(sub(posAfter, posBefore));
    assert.ok(moved > 0.1, `horizontal orbit should work near pole (moved=${moved})`);
  });

  it('camera can look from above (position.y > pivot.y)', () => {
    // Orbit up repeatedly
    for (let i = 0; i < 40; i++) controls.orbit(0, 100);
    const pivot = vec3(5, 5, 15);
    assert.ok(
      state.camera.position.y > pivot.y,
      `camera should be above pivot (y=${state.camera.position.y}, pivot.y=${pivot.y})`,
    );
  });

  it('stops cleanly at exact nadir without flipping across long drags', () => {
    let prevPhi = Math.acos(clampUnit((state.camera.position.y - state.camera.target.y) / len(sub(state.camera.position, state.camera.target))));
    for (let i = 0; i < 80; i++) {
      controls.orbit(0, -100);
      const dir = sub(state.camera.position, state.camera.target);
      const phi = Math.acos(clampUnit(dir.y / len(dir)));
      assert.ok(phi >= prevPhi - 1e-9, `step ${i}: phi decreased/wrapped (${prevPhi} -> ${phi})`);
      assert.ok(dir.z >= -1e-6 && Math.abs(dir.x) < 1e-6, `step ${i}: azimuth flipped (${dir.x}, ${dir.z})`);
      assert.ok(state.camera.up.y >= -1e-6, `step ${i}: flipped upside-down (up.y=${state.camera.up.y})`);
      prevPhi = phi;
    }
    const look = sub(state.camera.target, state.camera.position);
    assert.ok(look.y / len(look) > 0.999999, `nadir should look straight up (+Y), got look.y=${look.y / len(look)}`);
    const posAtNadir = { ...state.camera.position };
    controls.orbit(0, -100);
    assert.ok(len(sub(state.camera.position, posAtNadir)) < 1e-9, 'further downward drag at nadir must stay stopped');
  });
});

describe('CameraControls – zoom', () => {
  let state: CameraInternalState;
  let controls: CameraControls;

  beforeEach(() => {
    state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 0, 0)));
    controls = new CameraControls(state, () => {});
  });

  it('continues smooth forward dolly without collapsing target distance into sub-mm crawl', () => {
    // Reach the depth floor first, then measure continued forward displacement over a fixed run.
    for (let i = 0; i < 180; i++) controls.zoom(-100);
    const distAtFloor = len(sub(state.camera.position, state.camera.target));
    assert.ok(distAtFloor <= 0.06, `expected camera to reach depth floor first (dist=${distAtFloor})`);
    const posAtFloor = { ...state.camera.position };
    const lookAtFloor = sub(state.camera.target, state.camera.position);
    const lookLen = len(lookAtFloor);

    for (let i = 0; i < 40; i++) controls.zoom(-100);
    const delta = sub(state.camera.position, posAtFloor);
    const forwardProgress = (delta.x * lookAtFloor.x + delta.y * lookAtFloor.y + delta.z * lookAtFloor.z) / lookLen;
    const distance = len(sub(state.camera.position, state.camera.target));
    assert.ok(forwardProgress > 0.1, `camera must keep moving forward at floor (progress=${forwardProgress})`);
    assert.ok(
      distance >= 0.05 - 1e-6,
      `camera must keep a healthy target depth floor instead of collapsing to 10 um (distance=${distance})`,
    );
    for (let i = 0; i < 15; i++) {
      controls.zoom(100);
    }
    const recoveredDist = len(sub(state.camera.position, state.camera.target));
    assert.ok(
      recoveredDist >= 0.5,
      `zoom-out must recover cleanly from close-up without getting stuck (distance=${recoveredDist})`,
    );
  });
});

describe('CameraControls – pan', () => {
  it('moves both position and target by the same offset', () => {
    const state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 0, 0)));
    const controls = new CameraControls(state, () => {});
    const lookBefore = sub(state.camera.target, state.camera.position);
    controls.pan(5, 3);
    const lookAfter = sub(state.camera.target, state.camera.position);
    approxEqual(lookBefore.x, lookAfter.x, 1e-4);
    approxEqual(lookBefore.y, lookAfter.y, 1e-4);
    approxEqual(lookBefore.z, lookAfter.z, 1e-4);
  });

  it('pans in top-down view (camera straight above target)', () => {
    // Top preset view: camera at (0, 100, 0) looking down, screen-up = -Z.
    const state = makeState(makeCamera(vec3(0, 100, 0), vec3(0, 0, 0)));
    state.camera.up = vec3(0, 0, -1);
    const controls = new CameraControls(state, () => {});
    const posBefore = { ...state.camera.position };
    const targetBefore = { ...state.camera.target };

    controls.pan(10, 5);

    const dx = state.camera.position.x - posBefore.x;
    const dy = state.camera.position.y - posBefore.y;
    const dz = state.camera.position.z - posBefore.z;
    const moved = Math.sqrt(dx * dx + dy * dy + dz * dz);
    assert.ok(moved > 1e-4, `pan should produce motion in top view (moved=${moved})`);

    // Position and target move by the same offset (pure pan).
    approxEqual(state.camera.target.x - targetBefore.x, dx, 1e-6);
    approxEqual(state.camera.target.y - targetBefore.y, dy, 1e-6);
    approxEqual(state.camera.target.z - targetBefore.z, dz, 1e-6);
  });

  it('pans along the rendered screen axes after a rolled orbit', () => {
    const state = makeState(makeCamera(vec3(0, 0, 20), vec3(0, 0, 0)));
    state.camera.up = vec3(1, 0, 0);
    const controls = new CameraControls(state, () => {});
    controls.orbit(20, 0); // retains 90° roll
    const posBefore = { ...state.camera.position };
    controls.pan(10, 0);
    const delta = sub(state.camera.position, posBefore);
    // Horizontal drag must move along screen-right (world +Y here), not world X.
    assert.ok(Math.abs(delta.y) > 0.1, `expected motion along rolled screen-right (+Y), got ${JSON.stringify(delta)}`);
    assert.ok(Math.abs(delta.x) < 1e-6, `rolled horizontal pan leaked into rolled screen-up: ${delta.x}`);
  });
});

describe('CameraControls – orbit from preset top view', () => {
  // Pattern (yomotsu/camera-controls, Autodesk Viewer, ThatOpen):
  // setPresetView('top') positions the camera at phi=MIN_PHI (just barely
  // off the +Y pole) with camera.up = (0,1,0). Orbit is then standard
  // spherical with no special pole handling. Phi is clamped to
  // [MIN_PHI, π−MIN_PHI] — both poles are protected from gimbal lock, but
  // the camera is free to traverse the full sphere in between.

  function setupTopPreset(): { state: CameraInternalState; controls: CameraControls } {
    // Approximate what setPresetView('top') produces: camera just barely
    // off the +Y pole (theta=0 in this test → camera slightly to +Z, so
    // screen-up after lookAt with Y-up is +Z direction).
    const dist = 100;
    const poleOffset = Math.sin(0.01) * dist;
    const verticalOffset = Math.cos(0.01) * dist;
    const state = makeState(makeCamera(
      vec3(0, verticalOffset, poleOffset),
      vec3(0, 0, 0),
    ));
    state.camera.up = vec3(0, 1, 0);
    const controls = new CameraControls(state, () => {});
    controls.setOrbitCenter(vec3(0, 0, 0));
    return { state, controls };
  }

  it('keeps an upright horizon-locked orthonormal up vector after orbit', () => {
    const { state, controls } = setupTopPreset();
    controls.orbit(50, -50);
    const forward = sub(state.camera.target, state.camera.position);
    const fLen = len(forward);
    const upLen = len(state.camera.up);
    const dotFU = (forward.x * state.camera.up.x + forward.y * state.camera.up.y + forward.z * state.camera.up.z) / (fLen * upLen);
    const screenRightY = (forward.z * state.camera.up.x - forward.x * state.camera.up.z) / fLen;
    approxEqual(upLen, 1, 1e-6);
    approxEqual(dotFU, 0, 1e-6);
    approxEqual(screenRightY, 0, 1e-6);
    assert.ok(state.camera.up.y > 0, `screen up must remain upright (up.y=${state.camera.up.y})`);
  });

  it('drag-up at top view tilts camera smoothly toward the horizon', () => {
    const { state, controls } = setupTopPreset();
    const phiBefore = Math.acos(clampUnit(state.camera.position.y / len(state.camera.position)));

    // Drag-up: deltaY < 0 → dy > 0 → phi increases toward pi.
    controls.orbit(0, -50);

    const phiAfter = Math.acos(clampUnit(state.camera.position.y / len(state.camera.position)));
    assert.ok(
      phiAfter > phiBefore,
      `phi should increase on drag-up (before=${phiBefore}, after=${phiAfter})`,
    );
    // No X drift: camera was on the YZ plane (theta=0), should stay there.
    approxEqual(state.camera.position.x, 0, 1e-4);
  });

  it('repeated drag-up stops at exact nadir (does not flip)', () => {
    const { state, controls } = setupTopPreset();
    let prevPhi = Math.acos(clampUnit(state.camera.position.y / len(state.camera.position)));
    for (let i = 0; i < 80; i++) {
      controls.orbit(0, -100);
      const phi = Math.acos(clampUnit(state.camera.position.y / len(state.camera.position)));
      assert.ok(phi >= prevPhi - 1e-9, `step ${i}: phi wrapped past nadir (${prevPhi} -> ${phi})`);
      assert.ok(state.camera.position.z >= -1e-6 && Math.abs(state.camera.position.x) < 1e-6, `step ${i}: azimuth flipped`);
      assert.ok(state.camera.up.y >= -1e-6, `step ${i}: up.y flipped (${state.camera.up.y})`);
      prevPhi = phi;
    }
    approxEqual(prevPhi, Math.PI, 1e-6);
    const posAtNadir = { ...state.camera.position };
    controls.orbit(0, -100);
    assert.ok(len(sub(state.camera.position, posAtNadir)) < 1e-9, 'further drag-up at nadir must stay stopped');
  });

  it('continuous drag stays on a single axis (no mid-orbit jump)', () => {
    const { state, controls } = setupTopPreset();
    controls.orbit(0, -10);
    const x1 = state.camera.position.x;
    controls.orbit(0, -10);
    const x2 = state.camera.position.x;
    controls.orbit(0, -10);
    const x3 = state.camera.position.x;
    // Pure vertical drag should never introduce X drift across frames.
    approxEqual(x1, 0, 1e-4);
    approxEqual(x2, 0, 1e-4);
    approxEqual(x3, 0, 1e-4);
  });

});

// ---------------------------------------------------------------------------
// interactionMode — embed `?controls=` (#2934). Was parsed and never applied:
// the URL param reached `EmbedViewerUrlParams.controls` and stopped there,
// with no gate anywhere in the camera controller to restrict orbit/pan/zoom
// against (packages/embed-protocol/src/index.ts used to document this
// explicitly as "NOT YET IMPLEMENTED").
// ---------------------------------------------------------------------------

describe('CameraControls – setInteractionMode (#2934)', () => {
  function setup() {
    const state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 0, 0)));
    const controls = new CameraControls(state, () => {});
    return { state, controls };
  }

  it('defaults to unrestricted: orbit and pan both move the camera', () => {
    const { state, controls } = setup();
    const posBefore = { ...state.camera.position };
    controls.orbit(50, 0);
    assert.notDeepStrictEqual(state.camera.position, posBefore);

    const tgtBefore = { ...state.camera.target };
    controls.pan(50, 0);
    assert.notDeepStrictEqual(state.camera.target, tgtBefore);
  });

  it("'pan' mode: orbit is inert, pan still moves the camera", () => {
    const { state, controls } = setup();
    controls.setInteractionMode('pan');

    const posBefore = { ...state.camera.position };
    controls.orbit(50, 30);
    assert.deepStrictEqual(state.camera.position, posBefore, 'orbit must be a no-op in pan mode');

    const tgtBefore = { ...state.camera.target };
    controls.pan(50, 0);
    assert.notDeepStrictEqual(state.camera.target, tgtBefore, 'pan must still work in pan mode');
  });

  it("'orbit' mode: pan is inert, orbit still moves the camera", () => {
    const { state, controls } = setup();
    controls.setInteractionMode('orbit');

    const tgtBefore = { ...state.camera.target };
    const posBefore = { ...state.camera.position };
    controls.pan(50, 0);
    assert.deepStrictEqual(state.camera.target, tgtBefore, 'pan must be a no-op in orbit mode');
    assert.deepStrictEqual(state.camera.position, posBefore, 'pan must be a no-op in orbit mode');

    controls.orbit(50, 0);
    assert.notDeepStrictEqual(state.camera.position, posBefore, 'orbit must still work in orbit mode');
  });

  // The doc contract for `controls` is "Restricts interactive orbit/pan/zoom
  // ... `'all'` is unrestricted", so zoom is restricted in every mode that is
  // not `'all'` -- not only in `'none'`. Gating zoom on `'none'` alone left
  // `'orbit'` and `'pan'` able to dolly the camera, which the prose already
  // promised they could not.
  it("'orbit' and 'pan' modes: zoom is inert, and 'all' still zooms", () => {
    for (const mode of ['orbit', 'pan'] as const) {
      const { state, controls } = setup();
      controls.setInteractionMode(mode);
      const posBefore = { ...state.camera.position };
      controls.zoom(-50);
      assert.deepStrictEqual(
        state.camera.position,
        posBefore,
        `zoom must be a no-op in ${mode} mode`,
      );
    }

    const { state, controls } = setup();
    controls.setInteractionMode('all');
    const posBefore = { ...state.camera.position };
    controls.zoom(-50);
    assert.notDeepStrictEqual(state.camera.position, posBefore, "zoom must work in 'all' mode");
  });

  it("'none' mode: orbit, pan and zoom are all inert", () => {
    const { state, controls } = setup();
    controls.setInteractionMode('none');

    const posBefore = { ...state.camera.position };
    const tgtBefore = { ...state.camera.target };
    controls.orbit(50, 30);
    controls.pan(50, 30);
    controls.zoom(-50);
    assert.deepStrictEqual(state.camera.position, posBefore);
    assert.deepStrictEqual(state.camera.target, tgtBefore);
  });

  it('switching back to \'all\' restores both gestures', () => {
    const { state, controls } = setup();
    controls.setInteractionMode('none');
    controls.setInteractionMode('all');

    const posBefore = { ...state.camera.position };
    controls.orbit(50, 0);
    assert.notDeepStrictEqual(state.camera.position, posBefore);
  });
});

// `orbit`/`pan`/`zoom` report back whether the gesture applied, so `Camera`
// can gate its own side effects (resetPresetTracking, inertia) on the same
// decision one level up rather than half-applying a rejected gesture
// (#2934 review).
describe('CameraControls – orbit/pan/zoom report whether they applied', () => {
  function setup() {
    const state = makeState(makeCamera(vec3(0, 10, 20), vec3(0, 0, 0)));
    const controls = new CameraControls(state, () => {});
    return { state, controls };
  }

  it('orbit returns false when the mode refuses it, true when it applies', () => {
    const { controls } = setup();
    controls.setInteractionMode('pan');
    assert.strictEqual(controls.orbit(50, 0), false, 'refused by interactionMode');

    controls.setInteractionMode('all');
    assert.strictEqual(controls.orbit(50, 0), true, 'applied');
  });

  it('orbit returns false for a non-finite delta', () => {
    const { controls } = setup();
    assert.strictEqual(controls.orbit(Number.NaN, 0), false, 'refused for a non-finite delta');
  });

  it('pan returns false when the mode refuses it, true when it applies', () => {
    const { controls } = setup();
    controls.setInteractionMode('orbit');
    assert.strictEqual(controls.pan(50, 0), false, 'refused by interactionMode');

    controls.setInteractionMode('all');
    assert.strictEqual(controls.pan(50, 0), true, 'applied');
  });

  it('pan returns false for a non-finite delta', () => {
    const { controls } = setup();
    assert.strictEqual(controls.pan(Number.NaN, 0), false, 'refused for a non-finite delta');
  });

  it("zoom returns false outside 'all', true within it", () => {
    const { controls } = setup();
    controls.setInteractionMode('orbit');
    assert.strictEqual(controls.zoom(-50), false, 'refused by interactionMode');

    controls.setInteractionMode('all');
    assert.strictEqual(controls.zoom(-50), true, 'applied');
  });

  it('zoom returns false for a non-finite delta', () => {
    const { controls } = setup();
    assert.strictEqual(controls.zoom(Number.NaN), false, 'refused for a non-finite delta');
  });
});
