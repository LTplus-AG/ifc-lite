/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { fitSunLightMatrix, cameraFrustumFocusCorners, MAX_SHADOW_NORMAL_BIAS_METRES, resolveShadowNormalBiasMetres, shadowReceiverDepthBias, shadowTexelWorld } from './shadow-light-matrix.js';
import type { Mat4, Vec3 } from './types.js';

/** Transform a world point by a column-major Mat4, returning clip-space xyzw. */
function apply(m: Mat4, p: Vec3): [number, number, number, number] {
  const a = m.m;
  return [
    a[0] * p.x + a[4] * p.y + a[8] * p.z + a[12],
    a[1] * p.x + a[5] * p.y + a[9] * p.z + a[13],
    a[2] * p.x + a[6] * p.y + a[10] * p.z + a[14],
    a[3] * p.x + a[7] * p.y + a[11] * p.z + a[15],
  ];
}

/** NDC (perspective-divide) of a world point through a light matrix. */
function ndc(m: Mat4, p: Vec3): Vec3 {
  const [x, y, z, w] = apply(m, p);
  return { x: x / w, y: y / w, z: z / w };
}

const UNIT_BOX = {
  boundsMin: [-1, -1, -1] as [number, number, number],
  boundsMax: [1, 1, 1] as [number, number, number],
};

describe('fitSunLightMatrix', () => {
  it('bounds whole-site normal bias without changing ordinary texel scaling (#5049)', () => {
    assert.equal(resolveShadowNormalBiasMetres(0.01, 1.5), 0.035);
    assert.equal(resolveShadowNormalBiasMetres(40, 1.5), MAX_SHADOW_NORMAL_BIAS_METRES);
  });
  it('maps the whole model AABB inside the shadow clip cube', () => {
    const fit = fitSunLightMatrix({
      sunDirection: [0.4, 1, 0.3],
      ...UNIT_BOX,
    });
    // Every AABB corner must land in x,y ∈ [-1,1] and reverse-Z z ∈ [0,1].
    for (let i = 0; i < 8; i++) {
      const p: Vec3 = {
        x: (i & 1) ? 1 : -1,
        y: (i & 2) ? 1 : -1,
        z: (i & 4) ? 1 : -1,
      };
      const c = ndc(fit.lightViewProj, p);
      assert.ok(c.x >= -1.0001 && c.x <= 1.0001, `x ${c.x} out of range for corner ${i}`);
      assert.ok(c.y >= -1.0001 && c.y <= 1.0001, `y ${c.y} out of range for corner ${i}`);
      assert.ok(c.z >= -0.0001 && c.z <= 1.0001, `z ${c.z} out of range for corner ${i}`);
    }
  });

  it('uses reverse-Z: nearer-to-sun points get larger depth', () => {
    const fit = fitSunLightMatrix({ sunDirection: [0, 1, 0], ...UNIT_BOX });
    // Sun straight up: the top of the box (y=1) is nearer the sun than the
    // bottom (y=-1), so under reverse-Z its clip z must be larger.
    const top = ndc(fit.lightViewProj, { x: 0, y: 1, z: 0 });
    const bottom = ndc(fit.lightViewProj, { x: 0, y: -1, z: 0 });
    assert.ok(top.z > bottom.z, `top z ${top.z} should exceed bottom z ${bottom.z}`);
  });

  it('returns a finite matrix for a straight-overhead sun', () => {
    const fit = fitSunLightMatrix({ sunDirection: [0, 1, 0], ...UNIT_BOX });
    for (const v of fit.lightViewProj.m) assert.ok(Number.isFinite(v), 'non-finite matrix entry');
    assert.ok(fit.depthRange > 0, 'depth range must be positive');
  });

  it('falls back to a valid matrix for a zero / non-finite sun', () => {
    for (const bad of [[0, 0, 0], [Infinity, 0, 0], [NaN, 1, 0]] as const) {
      const fit = fitSunLightMatrix({ sunDirection: bad, ...UNIT_BOX });
      for (const v of fit.lightViewProj.m) {
        assert.ok(Number.isFinite(v), `non-finite entry for sun ${JSON.stringify(bad)}`);
      }
    }
  });

  it('fits a tighter lateral box to focusCorners than to whole bounds', () => {
    // A small focus region inside a large model should shrink the ortho box.
    const large = {
      boundsMin: [-100, -100, -100] as [number, number, number],
      boundsMax: [100, 100, 100] as [number, number, number],
    };
    const wide = fitSunLightMatrix({ sunDirection: [0, 1, 0], ...large });
    const focused = fitSunLightMatrix({
      sunDirection: [0, 1, 0],
      ...large,
      focusCorners: [
        { x: -1, y: -1, z: -1 }, { x: 1, y: -1, z: -1 },
        { x: -1, y: 1, z: -1 }, { x: 1, y: 1, z: -1 },
        { x: -1, y: -1, z: 1 }, { x: 1, y: -1, z: 1 },
        { x: -1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 },
      ],
    });
    assert.ok(
      focused.orthoHalfWidth < wide.orthoHalfWidth * 0.5,
      `focused half-width ${focused.orthoHalfWidth} not much smaller than ${wide.orthoHalfWidth}`,
    );
  });

  it('still encloses a far occluder in depth when focus is a thin slab', () => {
    // Focus is a thin near slab, but a tall occluder above must still be in the
    // depth range so it can cast into the focus.
    const tall = {
      boundsMin: [-1, -50, -1] as [number, number, number],
      boundsMax: [1, 50, 1] as [number, number, number],
    };
    const fit = fitSunLightMatrix({
      sunDirection: [0, 1, 0],
      ...tall,
      focusCorners: [
        { x: -1, y: -50, z: -1 }, { x: 1, y: -50, z: -1 },
        { x: -1, y: -49, z: -1 }, { x: 1, y: -49, z: -1 },
        { x: -1, y: -50, z: 1 }, { x: 1, y: -50, z: 1 },
        { x: -1, y: -49, z: 1 }, { x: 1, y: -49, z: 1 },
      ],
    });
    // The top occluder (y=50) must still fall within the clip depth [0,1].
    const topOccluder = ndc(fit.lightViewProj, { x: 0, y: 50, z: 0 });
    assert.ok(
      topOccluder.z >= -0.0001 && topOccluder.z <= 1.0001,
      `far occluder z ${topOccluder.z} left the depth range`,
    );
  });
});

describe('cameraFrustumFocusCorners', () => {
  const bigSite = {
    boundsMin: [-100, -1, -100] as [number, number, number],
    boundsMax: [100, 20, 100] as [number, number, number],
  };
  // A camera near the origin looking down -Z at the site centre.
  const cam = {
    eye: { x: 0, y: 10, z: 60 } as Vec3,
    forward: { x: 0, y: 0, z: -1 } as Vec3,
    right: { x: 1, y: 0, z: 0 } as Vec3,
    up: { x: 0, y: 1, z: 0 } as Vec3,
    fovY: (45 * Math.PI) / 180,
    aspect: 1.6,
    ortho: false,
    orthoHalfHeight: 10,
    ...bigSite,
  };

  it('returns the eight frustum corners unclamped (the fit clips them in light space)', () => {
    const corners = cameraFrustumFocusCorners(cam);
    assert.ok(corners, 'expected a focus');
    assert.equal(corners!.length, 8);
    // The far slice of a 45° frustum from z=60 reaches past the site's x range:
    // clamping per axis here is what dropped visible receivers off the map.
    assert.ok(corners!.some((c) => c.x > bigSite.boundsMax[0]), 'far corners should extend past the bounds');
  });

  it('fits a tighter lateral box than whole bounds when zoomed in on a site', () => {
    // A narrow FOV close to the centre sees only a small patch of the site.
    const zoomed = { ...cam, eye: { x: 0, y: 5, z: 20 } as Vec3, fovY: (20 * Math.PI) / 180 };
    const focus = cameraFrustumFocusCorners(zoomed);
    const wide = fitSunLightMatrix({ sunDirection: [0.3, 1, 0.2], ...bigSite });
    const focused = fitSunLightMatrix({ sunDirection: [0.3, 1, 0.2], ...bigSite, focusCorners: focus ?? undefined });
    assert.ok(
      focused.orthoHalfWidth < wide.orthoHalfWidth * 0.8,
      `focused ${focused.orthoHalfWidth} not tighter than bounds ${wide.orthoHalfWidth}`,
    );
  });

  it('returns null when the model is entirely behind the camera', () => {
    const away = { ...cam, forward: { x: 0, y: 0, z: 1 } as Vec3, eye: { x: 0, y: 10, z: 300 } as Vec3 };
    assert.equal(cameraFrustumFocusCorners(away), null);
  });
});

/** Light-space NDC x/y of a world point, for checking map coverage. */
function covered(fit: { lightViewProj: Mat4 }, p: Vec3): boolean {
  const c = ndc(fit.lightViewProj, p);
  return c.x >= -1 && c.x <= 1 && c.y >= -1 && c.y <= 1;
}

describe('stable shadow fit (camera moves must not change the shadows)', () => {
  const site = {
    boundsMin: [-100, -1, -100] as [number, number, number],
    boundsMax: [100, 20, 100] as [number, number, number],
  };
  const sun: [number, number, number] = [-0.6, 0.55, 0.58];
  const camera = (eye: Vec3, target: Vec3) => {
    const f = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const fl = Math.hypot(f.x, f.y, f.z);
    const forward = { x: f.x / fl, y: f.y / fl, z: f.z / fl };
    const r = { x: -forward.z, y: 0, z: forward.x };
    const rl = Math.hypot(r.x, r.z);
    const right = { x: r.x / rl, y: 0, z: r.z / rl };
    const up = {
      x: right.y * forward.z - right.z * forward.y,
      y: right.z * forward.x - right.x * forward.z,
      z: right.x * forward.y - right.y * forward.x,
    };
    return cameraFrustumFocusCorners({
      eye, forward, right, up, fovY: Math.PI / 4, aspect: 1.5, ortho: false, orthoHalfHeight: 10, ...site,
    }) ?? undefined;
  };

  it('keeps a whole-model view on the camera-independent bounds fit', () => {
    const bounds = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048 });
    for (const eye of [{ x: 0, y: 150, z: 300 }, { x: 250, y: 120, z: 120 }, { x: -200, y: -40, z: 250 }]) {
      const fit = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048, focusCorners: camera(eye, { x: 0, y: 5, z: 0 }) });
      assert.deepEqual(Array.from(fit.lightViewProj.m), Array.from(bounds.lightViewProj.m), `refit for eye ${JSON.stringify(eye)}`);
    }
  });

  it('reuses one map while orbiting a close-up within a zoom level', () => {
    const target = { x: 10, y: 5, z: -5 };
    const fits = [0, 0.05, 0.1].map((a) => fitSunLightMatrix({
      sunDirection: sun, ...site, resolution: 2048,
      focusCorners: camera({ x: target.x + 8 * Math.sin(a), y: 45, z: target.z + 8 * Math.cos(a) }, target),
    }));
    const half = fits.map((f) => f.orthoHalfWidth);
    const whole = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048 }).orthoHalfWidth;
    assert.ok(half[0] <= whole * 0.5, `close-up should zoom in, got half-width ${half[0]} of ${whole}`);
    assert.deepEqual(half, [half[0], half[0], half[0]], 'size must stay on its level');
    // The window may slide, but only in whole texels of a model-anchored grid,
    // so occluders rasterise identically: x translation differs by k texels.
    const texel = (2 * half[0]) / 2048;
    for (const f of fits.slice(1)) {
      const shiftNdc = f.lightViewProj.m[12] - fits[0].lightViewProj.m[12];
      const shiftTexels = (shiftNdc * half[0]) / texel;
      assert.ok(Math.abs(shiftTexels - Math.round(shiftTexels)) < 1e-3, `shift ${shiftTexels} is not whole texels`);
    }
  });

  it('covers every visible part of the box (rectangle intersection, not corner clamping)', () => {
    // Receivers the camera can see: points of the site along rays through a
    // screen grid. Each must land inside the shadow map, or it renders lit.
    const visible = (eye: Vec3, target: Vec3): Vec3[] => {
      const f = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
      const fl = Math.hypot(f.x, f.y, f.z);
      const fw = { x: f.x / fl, y: f.y / fl, z: f.z / fl };
      const rl = Math.hypot(fw.x, fw.z);
      const r = { x: -fw.z / rl, y: 0, z: fw.x / rl };
      const up = { x: r.y * fw.z - r.z * fw.y, y: r.z * fw.x - r.x * fw.z, z: r.x * fw.y - r.y * fw.x };
      const t = Math.tan(Math.PI / 8);
      const out: Vec3[] = [];
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
        const u = (-1 + i / 4) * t * 1.5, v = (-1 + j / 4) * t;
        const d = { x: fw.x + r.x * u + up.x * v, y: fw.y + r.y * u + up.y * v, z: fw.z + r.z * u + up.z * v };
        for (let k = 1; k < 600; k += 2) {
          const p = { x: eye.x + d.x * k, y: eye.y + d.y * k, z: eye.z + d.z * k };
          if (p.x >= -100 && p.x <= 100 && p.y >= -1 && p.y <= 20 && p.z >= -100 && p.z <= 100) out.push(p);
        }
      }
      return out;
    };
    const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
    const views: [Vec3, Vec3][] = [
      [{ x: 20, y: 26, z: -77 }, { x: 60, y: 15, z: -18 }], // inside the site, looking across a corner
      [{ x: -5, y: -1, z: -79 }, { x: 39, y: 5, z: -15 }],
      [{ x: 0, y: 25, z: 140 }, { x: 0, y: 0, z: 0 }],
    ];
    for (const [eye, target] of views) {
      const corners = camera(eye, target)!;
      const fit = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048, focusCorners: corners });
      const points = visible(eye, target);
      assert.ok(points.length > 1000, 'the view sees the site');
      const missed = points.filter((p) => !covered(fit, p));
      assert.equal(missed.length, 0, `eye ${JSON.stringify(eye)}: ${missed.length} visible receivers outside the map, e.g. ${JSON.stringify(missed[0])}`);
    }
    // The views have teeth: clamping the corners into the box per axis (the old
    // fit) shrinks the window and drops receivers of the first one.
    const [eye, target] = views[0];
    const clamped = camera(eye, target)!.map((c) => ({
      x: clamp(c.x, site.boundsMin[0], site.boundsMax[0]),
      y: clamp(c.y, site.boundsMin[1], site.boundsMax[1]),
      z: clamp(c.z, site.boundsMin[2], site.boundsMax[2]),
    }));
    const old = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048, focusCorners: clamped });
    assert.ok(visible(eye, target).some((p) => !covered(old, p)), 'clamped corners should miss a visible receiver here');
  });

  it('keeps the snapped window over a focus that fills its zoom level exactly (no padding)', () => {
    // A focus 64 wide on a 128 model selects half-width 32; snapping the centre
    // from 1/128 to 0 used to leave the edge at 32 + 1/128 outside the map.
    const box = { boundsMin: [-64, -1, -64] as [number, number, number], boundsMax: [64, 1, 64] as [number, number, number] };
    const e = 1 / 128;
    const focusCorners = [-32 + e, 32 + e].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ x, y, z }))));
    const fit = fitSunLightMatrix({ sunDirection: [0, 1, 0], ...box, resolution: 2048, lateralPadding: 0, focusCorners });
    for (const p of focusCorners) assert.ok(covered(fit, p), `focus corner ${JSON.stringify(p)} fell outside the map`);
  });

  it('keeps zoomed, snapped windows over every focus near a level boundary', () => {
    // Widths just under, at and over the level-1 size, at many sub-texel
    // offsets: zoomed fits must appear, and every focus edge stays mapped.
    const box = { boundsMin: [-64, -1, -64] as [number, number, number], boundsMax: [64, 1, 64] as [number, number, number] };
    let zoomed = 0;
    for (const width of [63, 63.9, 63.93, 63.95, 63.99, 64]) {
      for (let k = 0; k < 64; k++) {
        const c = (k / 64) * (1 / 16) - 0.4;
        const xs = [c - width / 2, c + width / 2];
        const focusCorners = xs.flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ x, y, z }))));
        const fit = fitSunLightMatrix({ sunDirection: [0, 1, 0], ...box, resolution: 2048, lateralPadding: 0, focusCorners });
        if (fit.orthoHalfWidth < 64) zoomed++;
        for (const p of focusCorners) assert.ok(covered(fit, p), `width ${width} centre ${c}: ${JSON.stringify(p)} outside the map`);
      }
    }
    assert.ok(zoomed >= 64 * 3, `the sweep must exercise zoomed windows, got ${zoomed}`);
  });

  it('gives a fixed receiver the same model-anchored texel while the window slides', () => {
    const target = { x: 10, y: 5, z: -5 };
    const p = { x: 12, y: 0, z: -3 };
    const texels = [0, 0.05, 0.1, 0.4].map((a) => {
      const fit = fitSunLightMatrix({ sunDirection: sun, ...site, resolution: 2048,
        focusCorners: camera({ x: target.x + 8 * Math.sin(a), y: 45, z: target.z + 8 * Math.cos(a) }, target) });
      assert.ok(fit.texelCentre.every(Number.isInteger), `zoomed window centre ${fit.texelCentre} is not whole texels`);
      const c = ndc(fit.lightViewProj, p); // the shader's seed: floor(ndc * resolution / 2 + texelCentre)
      return [Math.floor(c.x * 1024 + fit.texelCentre[0]), Math.floor(c.y * 1024 + fit.texelCentre[1]), fit.orthoHalfWidth];
    });
    for (const t of texels.filter((t) => t[2] === texels[0][2])) assert.deepEqual(t, texels[0]);
  });

  it('sizes texels from the larger side and depth bias from the texel', () => {
    assert.equal(shadowTexelWorld({ orthoHalfWidth: 5, orthoHalfHeight: 10 }, 2048), 20 / 2048);
    assert.equal(shadowReceiverDepthBias(0.01, 20), 0.005 / 20, 'half a texel over the depth span');
    // A whole 1 km site: 0.51 m texels. Flat receivers (slope 1) times the
    // default kernel (1 + 1.59) must stay well under a metre-high caster.
    assert.ok(shadowReceiverDepthBias(0.51, 25) * 25 * 2.59 < 0.1, 'coarse site map lifts flat receivers by centimetres, not a metre');
    assert.equal(shadowReceiverDepthBias(0, 20), 0);
    assert.equal(shadowReceiverDepthBias(0.01, 0), 0);
  });
});
