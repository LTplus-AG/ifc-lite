/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-Chromium WebGPU verification & filmstrip telemetry for 1:1 adaptive
 * surface panning across perspective close-up (0.2 m with deep target), mid
 * (15 m), far (500 m), orthographic close-up (0.2 m) and far (50 m), mouse
 * drag, trackpad/wheel pan, two-finger touch pan, and a real BIM sample.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { rendererColorFrame } from './federation-control-triplet.rendering';

interface Vec3 { x: number; y: number; z: number }
interface Viewpoint {
  position: Vec3; target: Vec3; up: Vec3; fov: number;
  projectionMode: 'perspective' | 'orthographic'; orthoSize?: number;
}
interface PanTelemetry {
  name: string;
  startPx: { x: number; y: number };
  expectedDeltaPx: { dx: number; dy: number };
  actualDeltaPx: { dx: number; dy: number };
  driftPx: number;
  speedRatio: number;
}

const TELEMETRY_ONLY = process.env.CAMERA_PAN_E2E_TELEMETRY_ONLY === '1';
const OUT_DIR = process.env.CAMERA_PAN_E2E_OUT_DIR ?? '';

/** 100 m × 40 m facade with flush colored pilasters at front plane (`z_viewer = +10.0`). */
function adaptivePanFacadeIfc(): { name: string; content: string } {
  const lines: string[] = [];
  const add = (e: string) => { lines.push(`#${lines.length + 1}=${e};`); return lines.length; };
  let g = 0;
  const guid = () => `2CamAdaptivePan00000${String(g++).padStart(2, '0')}`;
  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const up = add('IFCDIRECTION((0.,0.,1.))');
  const east = add('IFCDIRECTION((1.,0.,0.))');
  const axes = add(`IFCAXIS2PLACEMENT3D(#${origin},#${up},#${east})`);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${axes},$)`);
  const units = add(`IFCUNITASSIGNMENT((#${add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')}))`);
  const project = add(`IFCPROJECT('${guid()}',$,'AdaptivePanFacade',$,$,$,$,(#${ctx}),#${units})`);
  const sitePlace = add(`IFCLOCALPLACEMENT($,#${axes})`);
  const site = add(`IFCSITE('${guid()}',$,'Site',$,$,#${sitePlace},$,$,.ELEMENT.,$,$,$,$,$)`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,#${project},(#${site}))`);
  const profAt = add(`IFCAXIS2PLACEMENT2D(#${add('IFCCARTESIANPOINT((0.,0.))')},$)`);
  const products: number[] = [];
  const box = (type: string, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, rgb: [number, number, number]) => {
    const style = add(`IFCSURFACESTYLE($,.BOTH.,(#${add(`IFCSURFACESTYLESHADING(#${add(`IFCCOLOURRGB($,${rgb.join(',')})`)},0.)`)}))`);
    const solid = add(`IFCEXTRUDEDAREASOLID(#${add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${profAt},${sx},${sy})`)},#${axes},#${up},${sz})`);
    add(`IFCSTYLEDITEM(#${solid},(#${style}),$)`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${add(`IFCSHAPEREPRESENTATION(#${ctx},'Body','SweptSolid',(#${solid}))`)}))`);
    const place = add(`IFCLOCALPLACEMENT(#${sitePlace},#${add(`IFCAXIS2PLACEMENT3D(#${add(`IFCCARTESIANPOINT((${cx},${cy},${cz}))`)},#${up},#${east})`)})`);
    products.push(add(`${type}('${guid()}',$,'${type}',$,$,#${place},#${shape},$,.NOTDEFINED.)`));
  };
  box('IFCWALL', 0, -9.75, 0, 100, 0.5, 40, [0.84, 0.85, 0.87]);
  box('IFCWALL', 0, 9.75, 0, 100, 0.5, 40, [0.72, 0.74, 0.78]);
  box('IFCSLAB', 0, 0, -0.5, 100, 20, 0.5, [0.68, 0.68, 0.65]);
  box('IFCCOLUMN', 0, -9.951, 19.6, 0.04, 0.1, 0.8, [0.86, 0.18, 0.18]);
  box('IFCCOLUMN', -0.055, -9.951, 19.6, 0.025, 0.1, 0.8, [0.16, 0.58, 0.68]);
  box('IFCCOLUMN', 0.055, -9.951, 19.6, 0.025, 0.1, 0.8, [0.9, 0.62, 0.14]);
  box('IFCCOLUMN', -12, -9.951, 0, 2.0, 0.1, 40, [0.18, 0.48, 0.72]);
  box('IFCCOLUMN', 12, -9.951, 0, 2.0, 0.1, 40, [0.82, 0.44, 0.16]);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${products.map((id) => `#${id}`).join(',')}),#${site})`);
  return {
    name: 'camera-adaptive-pan-facade.ifc',
    content: ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
      "FILE_NAME('camera-adaptive-pan-facade.ifc','2026-12-10T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n'),
  };
}

test.beforeAll(() => { if (OUT_DIR) mkdirSync(OUT_DIR, { recursive: true }); });

async function saveShot(page: Page, group: string, name: string): Promise<void> {
  if (!OUT_DIR) return;
  const dir = join(OUT_DIR, group);
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, `${name}.png`), await rendererColorFrame(page)); }
  catch { await page.screenshot({ path: join(dir, `${name}.png`) }); }
}

async function loadIfc(page: Page, spec: { filePath?: string; synthetic?: { name: string; content: string } }) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('ifclite-theme', 'light'));
  await page.goto('/');
  if (spec.filePath) await page.locator('#file-input-open').setInputFiles(spec.filePath);
  else if (spec.synthetic) {
    await page.locator('#file-input-open').setInputFiles({
      name: spec.synthetic.name, mimeType: 'application/octet-stream', buffer: Buffer.from(spec.synthetic.content),
    });
  }
  await page.waitForFunction(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__?: { getState(): {
      loading: boolean; models: Map<string, unknown>;
      cameraCallbacks: { getViewpoint?: () => unknown; isCameraTweening?: () => boolean };
    } } }).__ifc_lite_viewer_store__;
    const s = store?.getState();
    const settled = (globalThis as { __ifc_lite_scene_settled__?: () => boolean }).__ifc_lite_scene_settled__;
    return !!s && !s.loading && s.models.size === 1 && !!s.cameraCallbacks.getViewpoint?.()
      && !s.cameraCallbacks.isCameraTweening?.() && (settled ? settled() : true);
  }, undefined, { timeout: 180_000 });
  await page.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r)); });
  return page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
      geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } };
      models: Map<string, { geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } } }>;
    } } }).__ifc_lite_viewer_store__;
    const s = store.getState();
    const bounds = s.geometryResult?.coordinateInfo?.shiftedBounds ?? s.models.values().next().value?.geometryResult?.coordinateInfo?.shiftedBounds;
    const r = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.getBoundingClientRect();
    return { bounds: bounds!, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  });
}

async function setPose(page: Page, vp: Viewpoint) {
  await page.evaluate(async (viewpoint) => {
    const store = (globalThis as { __ifc_lite_viewer_store__: {
      getState(): { cameraCallbacks: { applyViewpoint(v: Viewpoint, animate?: boolean, durationMs?: number): void } };
    } }).__ifc_lite_viewer_store__;
    store.getState().cameraCallbacks.applyViewpoint(viewpoint, false, 0);
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
  }, vp);
}

async function readState(page: Page) {
  return page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { getViewpoint(): Viewpoint } } } }).__ifc_lite_viewer_store__;
    const vp = store.getState().cameraCallbacks.getViewpoint();
    const viewProj = (globalThis as { __ifc_lite_view_projection__?: () => number[] }).__ifc_lite_view_projection__?.() ?? [];
    const r = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.getBoundingClientRect();
    return { vp, viewProj, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  });
}

function projectPoint(m: readonly number[], p: Vec3, w: number, h: number) {
  if (m.length !== 16) return null;
  const cx = m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!;
  const cy = m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!;
  const cw = m[3]! * p.x + m[7]! * p.y + m[11]! * p.z + m[15]!;
  return cw > 0 ? { x: ((cx / cw) + 1) * 0.5 * w, y: (1 - (cy / cw)) * 0.5 * h } : null;
}

function summarizeDrift(name: string, s0: { x: number; y: number }, s1: { x: number; y: number } | null, dx: number, dy: number): PanTelemetry {
  const actualDx = s1 ? s1.x - s0.x : Number.NaN, actualDy = s1 ? s1.y - s0.y : Number.NaN;
  const driftPx = s1 ? Math.hypot(actualDx - dx, actualDy - dy) : 99999;
  const speedRatio = s1 ? Math.hypot(actualDx, actualDy) / (Math.hypot(dx, dy) || 1) : 99999;
  return {
    name,
    startPx: { x: Number(s0.x.toFixed(2)), y: Number(s0.y.toFixed(2)) },
    expectedDeltaPx: { dx, dy },
    actualDeltaPx: { dx: Number(actualDx.toFixed(2)), dy: Number(actualDy.toFixed(2)) },
    driftPx: Number(driftPx.toFixed(3)),
    speedRatio: Number(speedRatio.toFixed(4)),
  };
}

test('1:1 adaptive surface panning across 0.2m / 15m / 500m perspective, ortho close-up/far, mouse/wheel/touch', async ({ page }) => {
  const { bounds } = await loadIfc(page, { synthetic: adaptivePanFacadeIfc() });
  const cx = (bounds.min.x + bounds.max.x) / 2, cy = (bounds.min.y + bounds.max.y) / 2, frontZ = bounds.max.z;
  const surfacePt: Vec3 = { x: cx, y: cy, z: frontZ };
  const FOV = Math.PI / 4;
  const results: PanTelemetry[] = [];

  async function measureMousePan(name: string, vp: Viewpoint, dx: number, dy: number, shotPrefix?: string) {
    await setPose(page, vp);
    if (shotPrefix) await saveShot(page, 'facade', `${shotPrefix}-before`);
    const st0 = await readState(page);
    const s0 = projectPoint(st0.viewProj, surfacePt, st0.rect.width, st0.rect.height)!;
    expect(s0, `${name}: landmark visible before pan`).not.toBeNull();
    const startX = st0.rect.left + s0.x, startY = st0.rect.top + s0.y;
    await page.mouse.move(startX, startY);
    await page.mouse.down({ button: 'middle' });
    for (let i = 1; i <= 12; i++) await page.mouse.move(startX + (dx * i) / 12, startY + (dy * i) / 12);
    await page.mouse.up({ button: 'middle' });
    await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); });
    if (shotPrefix) await saveShot(page, 'facade', `${shotPrefix}-after`);
    const st1 = await readState(page);
    results.push(summarizeDrift(name, s0, projectPoint(st1.viewProj, surfacePt, st1.rect.width, st1.rect.height), dx, dy));
  }

  const closePose: Viewpoint = {
    position: { x: cx, y: cy, z: frontZ + 0.2 }, target: { x: cx, y: cy, z: frontZ - 14.8 },
    up: { x: 0, y: 1, z: 0 }, fov: FOV, projectionMode: 'perspective',
  };
  await measureMousePan('mouse-persp-closeup-0.2m', closePose, 120, -60, '01-persp-closeup-0.2m');
  await measureMousePan('mouse-persp-mid-15m', { ...closePose, position: { x: cx, y: cy, z: frontZ + 15 }, target: surfacePt }, 120, -60, '02-persp-mid-15m');
  await measureMousePan('mouse-persp-far-500m', { ...closePose, position: { x: cx, y: cy, z: frontZ + 500 }, target: surfacePt }, 120, -60, '03-persp-far-500m');
  await measureMousePan('mouse-ortho-closeup-0.2m', { position: { x: cx, y: cy, z: frontZ + 50 }, target: surfacePt, up: { x: 0, y: 1, z: 0 }, fov: FOV, projectionMode: 'orthographic', orthoSize: 0.2 }, 120, -60, '04-ortho-closeup-0.2m');
  await measureMousePan('mouse-ortho-far-50m', { position: { x: cx, y: cy, z: frontZ + 50 }, target: surfacePt, up: { x: 0, y: 1, z: 0 }, fov: FOV, projectionMode: 'orthographic', orthoSize: 50 }, 120, -60, '05-ortho-far-50m');

  await setPose(page, closePose);
  const stWheel0 = await readState(page);
  const sWheel0 = projectPoint(stWheel0.viewProj, surfacePt, stWheel0.rect.width, stWheel0.rect.height)!;
  await page.evaluate(({ x, y }) => {
    (globalThis as { __ifc_lite_viewer_store__: { setState(v: object): void } }).__ifc_lite_viewer_store__.setState({ navigationPreset: 'trackpad' });
    const c = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
    for (let i = 0; i < 4; i++) c.dispatchEvent(new WheelEvent('wheel', { deltaX: -30, deltaY: 15, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  }, { x: stWheel0.rect.left + sWheel0.x, y: stWheel0.rect.top + sWheel0.y });
  await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); });
  const stWheel1 = await readState(page);
  results.push(summarizeDrift('wheel-persp-closeup-0.2m', sWheel0, projectPoint(stWheel1.viewProj, surfacePt, stWheel1.rect.width, stWheel1.rect.height), 120, -60));

  await setPose(page, closePose);
  const stTouch0 = await readState(page);
  const sTouch0 = projectPoint(stTouch0.viewProj, surfacePt, stTouch0.rect.width, stTouch0.rect.height)!;
  await page.evaluate(({ x, y }) => {
    const c = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
    const send = (type: string, pts: Array<[number, number]>) => {
      const touches = pts.map(([px, py], i) => new Touch({ identifier: i + 1, target: c, clientX: px, clientY: py }));
      c.dispatchEvent(new TouchEvent(type, { touches, targetTouches: touches, changedTouches: touches, bubbles: true, cancelable: true }));
    };
    send('touchstart', [[x - 25, y], [x + 25, y]]);
    send('touchmove', [[x - 15, y], [x + 35, y]]);
    for (let i = 1; i <= 5; i++) {
      const ox = 10 + (90 * i) / 5, oy = (-50 * i) / 5;
      send('touchmove', [[x - 25 + ox, y + oy], [x + 25 + ox, y + oy]]);
    }
    send('touchend', []);
  }, { x: stTouch0.rect.left + sTouch0.x, y: stTouch0.rect.top + sTouch0.y });
  await page.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); });
  const stTouch1 = await readState(page);
  results.push(summarizeDrift('touch-persp-closeup-0.2m', sTouch0, projectPoint(stTouch1.viewProj, surfacePt, stTouch1.rect.width, stTouch1.rect.height), 100, -50));

  console.log(`[CAMERA_PAN_E2E_TELEMETRY] ${JSON.stringify(results)}`);
  if (OUT_DIR) writeFileSync(join(OUT_DIR, 'pan-telemetry.json'), JSON.stringify(results, null, 2));
  if (!TELEMETRY_ONLY) {
    for (const row of results) {
      expect(row.driftPx, `${row.name} drifted ${row.driftPx} px (speedRatio=${row.speedRatio})`).toBeLessThanOrEqual(0.5);
    }
  }
});

test('real BIM sample (building-architecture.ifc) close-up pan stays finite and smooth', async ({ page }) => {
  const samplePath = join(process.cwd(), 'apps/viewer/public/samples/building-architecture.ifc');
  test.skip(!existsSync(samplePath), `${samplePath} absent`);
  await loadIfc(page, { filePath: samplePath });
  const st0 = await readState(page);
  const cx = st0.rect.left + st0.rect.width * 0.5, cy = st0.rect.top + st0.rect.height * 0.52;
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 16; i++) {
    await page.evaluate(({ x, y }) => {
      document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -120, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }),
      );
    }, { x: cx, y: cy });
  }
  await page.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); });
  await saveShot(page, 'building-architecture', 'closeup-before-pan');
  const beforePan = await readState(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx + i * 12, cy - i * 6);
  await page.mouse.up({ button: 'middle' });
  await page.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); });
  await saveShot(page, 'building-architecture', 'closeup-after-pan');
  const afterPan = await readState(page);
  const movedWorld = Math.hypot(
    afterPan.vp.position.x - beforePan.vp.position.x,
    afterPan.vp.position.y - beforePan.vp.position.y,
    afterPan.vp.position.z - beforePan.vp.position.z,
  );
  console.log(`[CAMERA_PAN_E2E_BIM] ${JSON.stringify({ movedWorld: Number(movedWorld.toFixed(4)), finite: afterPan.viewProj.every(Number.isFinite) })}`);
  expect(afterPan.viewProj.every(Number.isFinite)).toBe(true);
  expect(movedWorld).toBeGreaterThan(1e-4);
});
