/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-Chromium WebGPU verification & filmstrip telemetry for 3D camera
 * orbiting (exact ±90° horizon-locked stop + plan-spin + zero pivot drift)
 * and zoom unstickability (facade approach → push-through → <=25-notch recovery).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { rendererColorFrame } from './federation-control-triplet.rendering';
import { startViewerDevServer, type ViewerDevServer } from './viewer-dev-server';

interface Vec3 { x: number; y: number; z: number }
interface Viewpoint {
  position: Vec3; target: Vec3; up: Vec3; fov: number;
  projectionMode: 'perspective' | 'orthographic'; orthoSize?: number;
}
interface ModelSpec {
  id: string; label: string; filePath?: string;
  syntheticIfc?: () => { name: string; content: string }; optional?: boolean;
}

const TELEMETRY_ONLY = process.env.CAMERA_E2E_TELEMETRY_ONLY === '1';
const OUT_DIR = process.env.CAMERA_E2E_OUT_DIR ?? '';
const EXTRA_MODEL_PATH = process.env.CAMERA_E2E_EXTRA_MODEL ?? '';
/** CDP slowdown (e.g. 4-6) of the page's main thread, not its workers, for every test in this file (#13673). */
const CPU_THROTTLE = Number(process.env.CAMERA_E2E_CPU_THROTTLE || '1');
if (!Number.isFinite(CPU_THROTTLE) || CPU_THROTTLE < 1) throw new Error(`CAMERA_E2E_CPU_THROTTLE must be a number >= 1, got ${process.env.CAMERA_E2E_CPU_THROTTLE}`);

/** Small 2 m × 2 m × 1.5 m hollow-room cabin with interior column (IFC4, metres, Z-up). */
function smallCabinIfc(): { name: string; content: string } {
  const lines: string[] = [];
  const add = (e: string) => { lines.push(`#${lines.length + 1}=${e};`); return lines.length; };
  let g = 0;
  const guid = () => `2CamOrbitSmall00000${String(g++).padStart(3, '0')}`;
  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const up = add('IFCDIRECTION((0.,0.,1.))');
  const east = add('IFCDIRECTION((1.,0.,0.))');
  const axes = add(`IFCAXIS2PLACEMENT3D(#${origin},#${up},#${east})`);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${axes},$)`);
  const units = add(`IFCUNITASSIGNMENT((#${add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')}))`);
  const project = add(`IFCPROJECT('${guid()}',$,'SmallCabin',$,$,$,$,(#${ctx}),#${units})`);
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
  box('IFCSLAB', 0, 0, 0, 2.0, 2.0, 0.12, [0.75, 0.75, 0.72]);
  box('IFCSLAB', 0, 0, 1.4, 2.2, 2.2, 0.14, [0.65, 0.35, 0.25]);
  box('IFCWALL', 0, -0.95, 0.12, 2.0, 0.1, 1.28, [0.85, 0.84, 0.8]);
  box('IFCWALL', 0, 0.95, 0.12, 2.0, 0.1, 1.28, [0.82, 0.82, 0.78]);
  box('IFCWALL', -0.95, 0, 0.12, 0.1, 1.8, 1.28, [0.78, 0.8, 0.84]);
  box('IFCWALL', 0.95, 0, 0.12, 0.1, 1.8, 1.28, [0.78, 0.8, 0.84]);
  box('IFCCOLUMN', 0.2, 0.1, 0.12, 0.25, 0.25, 1.28, [0.85, 0.15, 0.15]);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${products.map((id) => `#${id}`).join(',')}),#${site})`);
  return {
    name: 'camera-orbit-small-cabin.ifc',
    content: ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
      "FILE_NAME('camera-orbit-small-cabin.ifc','2026-12-10T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n'),
  };
}

const HOUSE_PATH = join(process.cwd(), 'tests/models/ara3d/AC20-FZK-Haus.ifc');
const MODELS: ModelSpec[] = [
  { id: 'small-cabin', label: 'Small 2m Cabin', syntheticIfc: smallCabinIfc },
  { id: 'ac20-fzk-haus', label: 'AC20-FZK-Haus', filePath: HOUSE_PATH },
  ...(EXTRA_MODEL_PATH && existsSync(EXTRA_MODEL_PATH) ? [{
    id: basename(EXTRA_MODEL_PATH, '.ifc').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    label: basename(EXTRA_MODEL_PATH), filePath: EXTRA_MODEL_PATH, optional: true,
  }] : []),
];

let server: ViewerDevServer;
test.beforeAll(async () => {
  if (OUT_DIR) mkdirSync(OUT_DIR, { recursive: true });
  server = await startViewerDevServer('camera-orbit-zoom');
});
test.afterAll(async () => { await server?.close(); });

async function saveShot(page: Page, modelId: string, name: string): Promise<void> {
  if (!OUT_DIR) return;
  const dir = join(OUT_DIR, modelId);
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, `${name}.png`), await rendererColorFrame(page)); }
  catch { await page.screenshot({ path: join(dir, `${name}.png`) }); }
}

async function loadModel(page: Page, model: ModelSpec, reducedMotion: 'reduce' | 'no-preference' = 'reduce', deadline?: number) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion });
  await page.addInitScript(() => localStorage.setItem('ifclite-theme', 'light'));
  await page.addInitScript(() => {
    // The next animation frame's timestamp, or null after 100 ms without one, so a wait
    // on frames still wakes, and can meet its deadline, while frames stall (#13673).
    (globalThis as { __nextFrameOr100ms__?: () => Promise<number | null> }).__nextFrameOr100ms__ = () => new Promise((r) => {
      const timer = setTimeout(() => r(null), 100);
      requestAnimationFrame((t) => { clearTimeout(timer); r(t); });
    });
  });
  if (CPU_THROTTLE > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE });
  }
  await page.goto(server.url);
  if (model.filePath) await page.locator('#file-input-open').setInputFiles(model.filePath);
  else if (model.syntheticIfc) {
    const f = model.syntheticIfc();
    await page.locator('#file-input-open').setInputFiles({ name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(f.content) });
  }
  await page.waitForFunction(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__?: { getState(): {
      loading: boolean; models: Map<string, unknown>;
      cameraCallbacks: { getViewpoint?: () => unknown; isCameraTweening?: () => boolean };
    } } }).__ifc_lite_viewer_store__;
    const s = store?.getState();
    const settled = (globalThis as { __ifc_lite_scene_settled__?: () => boolean }).__ifc_lite_scene_settled__;
    const hasViewProj = typeof (globalThis as { __ifc_lite_view_projection__?: unknown }).__ifc_lite_view_projection__ === 'function';
    return !!s && !s.loading && s.models.size === 1 && !!s.cameraCallbacks.getViewpoint?.()
      && hasViewProj && !s.cameraCallbacks.isCameraTweening?.() && (settled ? settled() : true);
  }, undefined, { timeout: deadline === undefined ? 180_000 : Math.max(1, deadline - Date.now()) });
  await page.evaluate(async (deadline) => {
    const nextFrame = (globalThis as { __nextFrameOr100ms__?: () => Promise<number | null> }).__nextFrameOr100ms__!;
    for (let frames = 0; frames < 4; ) {
      if (await nextFrame() !== null) frames++;
      if (deadline !== null && Date.now() > deadline) throw new Error(`Only ${frames} of 4 animation frames ran after load before the test deadline`);
    }
  }, deadline ?? null);
  return page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
      geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } };
      models: Map<string, { geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } } }>;
      cameraCallbacks: { getViewpoint(): Viewpoint };
    } } }).__ifc_lite_viewer_store__;
    const s = store.getState();
    const bounds = s.geometryResult?.coordinateInfo?.shiftedBounds ?? s.models.values().next().value?.geometryResult?.coordinateInfo?.shiftedBounds;
    if (bounds) return { bounds, sceneRadius: Math.hypot(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z) / 2 };
    const vp = s.cameraCallbacks.getViewpoint();
    const d = Math.hypot(vp.position.x - vp.target.x, vp.position.y - vp.target.y, vp.position.z - vp.target.z);
    return { bounds: { min: { x: vp.target.x - d / 2, y: vp.target.y - d / 2, z: vp.target.z - d / 2 }, max: { x: vp.target.x + d / 2, y: vp.target.y + d / 2, z: vp.target.z + d / 2 } }, sceneRadius: d / 2 };
  });
}

async function readCameraState(page: Page) {
  return page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { getViewpoint(): Viewpoint } } } }).__ifc_lite_viewer_store__;
    const vp = store.getState().cameraCallbacks.getViewpoint();
    const readViewProj = (globalThis as { __ifc_lite_view_projection__?: () => number[] }).__ifc_lite_view_projection__;
    if (typeof readViewProj !== 'function') throw new Error('__ifc_lite_view_projection__ hook is missing (#13193)');
    const viewProj = readViewProj();
    if (!Array.isArray(viewProj) || viewProj.length !== 16) {
      throw new Error(`Expected 16-element viewProj matrix, got ${Array.isArray(viewProj) ? viewProj.length : typeof viewProj}`);
    }
    const marker = document.querySelector<HTMLElement>('[data-orbit-pivot-marker]');
    const visible = !!marker && marker.style.visibility === 'visible' && marker.className.includes('opacity-100');
    const markerPos = visible ? { x: parseFloat(marker.style.left), y: parseFloat(marker.style.top) } : null;
    const r = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.getBoundingClientRect();
    return { vp, viewProj, markerPos, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  });
}

function viewBasisFromPose(vp: Viewpoint) {
  const { position: e, target: t, up } = vp;
  let zx = e.x - t.x, zy = e.y - t.y, zz = e.z - t.z;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;
  let xx = up.y * zz - up.z * zy, xy = up.z * zx - up.x * zz, xz = up.x * zy - up.y * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (!(xLen > 1e-9)) {
    const hy = Math.abs(zy) < 0.5 ? 1 : 0, hz = hy === 1 ? 0 : -1;
    xx = hy * zz - hz * zy; xy = hz * zx; xz = -hy * zx; xLen = Math.hypot(xx, xy, xz) || 1;
  }
  xx /= xLen; xy /= xLen; xz /= xLen;
  return {
    right: { x: xx, y: xy, z: xz },
    up: { x: zy * xz - zz * xy, y: zz * xx - zx * xz, z: zx * xy - zy * xx },
    forward: { x: -zx, y: -zy, z: -zz },
  };
}

function basisDelta(vp0: Viewpoint, vp1: Viewpoint) {
  const a = viewBasisFromPose(vp0), b = viewBasisFromPose(vp1);
  const dot = (u: Vec3, v: Vec3) => u.x * v.x + u.y * v.y + u.z * v.z;
  const aCols = [a.right, a.up, { x: -a.forward.x, y: -a.forward.y, z: -a.forward.z }];
  const bCols = [b.right, b.up, { x: -b.forward.x, y: -b.forward.y, z: -b.forward.z }];
  const r = (i: number, j: number) => dot(aCols[i]!, bCols[j]!);
  const angleRad = Math.acos(Math.max(-1, Math.min(1, (r(0, 0) + r(1, 1) + r(2, 2) - 1) * 0.5)));
  const sx = r(2, 1) - r(1, 2), sy = r(0, 2) - r(2, 0), sz = r(1, 0) - r(0, 1), sLen = Math.hypot(sx, sy, sz);
  return { angleRad, leakage: sLen > 1e-12 ? Math.hypot(sy / sLen, sz / sLen) : 0, basis1: b };
}

const elevationDeg = (vp: Viewpoint) => {
  const dx = vp.position.x - vp.target.x, dy = vp.position.y - vp.target.y, dz = vp.position.z - vp.target.z;
  return (Math.asin(Math.max(-1, Math.min(1, dy / (Math.hypot(dx, dy, dz) || 1)))) * 180) / Math.PI;
};

function projectPoint(m: readonly number[], p: Vec3, w: number, h: number) {
  if (m.length !== 16) return null;
  const cx = m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!;
  const cy = m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!;
  const cw = m[3]! * p.x + m[7]! * p.y + m[11]! * p.z + m[15]!;
  return cw > 0 ? { x: ((cx / cw) + 1) * 0.5 * w, y: (1 - (cy / cw)) * 0.5 * h } : null;
}

const distOf = (vp: Viewpoint) => Math.hypot(vp.position.x - vp.target.x, vp.position.y - vp.target.y, vp.position.z - vp.target.z);

for (const model of MODELS) {
  test(`camera orbit zenith + zoom unstickability on ${model.label}`, async ({ page }) => {
    if (model.filePath && !existsSync(model.filePath)) {
      test.skip(true, `Fixture missing (${model.filePath}) — run \`pnpm fixtures\` to fetch it`);
    }
    if (model.optional) test.setTimeout(420_000);
    const { sceneRadius, bounds } = await loadModel(page, model);
    const initial = await readCameraState(page);
    const { rect } = initial;
    await saveShot(page, model.id, '00-home');

    // A: Overhead orbit over off-center roof pivot -> exact +90° -> plan-spin -> tilt back down
    const roof: Vec3 = {
      x: bounds.min.x + (bounds.max.x - bounds.min.x) * 0.68,
      y: bounds.max.y - (bounds.max.y - bounds.min.y) * 0.08,
      z: bounds.min.z + (bounds.max.z - bounds.min.z) * 0.55,
    };
    const roofScr = projectPoint(initial.viewProj, roof, rect.width, rect.height) ?? { x: rect.width * 0.58, y: rect.height * 0.36 };
    const startX = rect.left + Math.max(80, Math.min(rect.width - 80, roofScr.x));
    const startY = rect.top + Math.max(80, Math.min(rect.height - 260, roofScr.y));

    await page.mouse.move(startX, startY);
    await page.waitForTimeout(80);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(startX, startY + 5);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const afterSlop = await readCameraState(page);
    const marker0 = afterSlop.markerPos;
    let curX = startX, curY = startY + 5, prev = afterSlop, markerSamples = 0;
    let maxStepRatio = 0, maxCrossAxisLeakage = 0, maxPivotDriftPx = 0, peakElev = elevationDeg(prev.vp);
    let upsideDownFrames = 0, nonFiniteMatrices = 0, maxOrthonormErr = 0;

    const recordStep = async (dx: number, dy: number, checkVertical: boolean, shotName?: string) => {
      curX += dx; curY += dy;
      await page.mouse.move(curX, curY);
      if (shotName) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      const now = await readCameraState(page);
      if (now.viewProj.length !== 16 || !now.viewProj.every(Number.isFinite)) nonFiniteMatrices++;
      const d = basisDelta(prev.vp, now.vp), b = d.basis1;
      maxOrthonormErr = Math.max(maxOrthonormErr, Math.abs(b.right.x * b.up.x + b.right.y * b.up.y + b.right.z * b.up.z));
      if (b.up.y < -1e-6) upsideDownFrames++;
      const expected = Math.hypot(dx, dy) * 0.01;
      if (expected > 1e-9) maxStepRatio = Math.max(maxStepRatio, d.angleRad / expected);
      if (checkVertical && d.angleRad > 1e-4) maxCrossAxisLeakage = Math.max(maxCrossAxisLeakage, d.leakage);
      peakElev = Math.max(peakElev, elevationDeg(now.vp));
      if (marker0 && now.markerPos) {
        markerSamples++;
        maxPivotDriftPx = Math.max(maxPivotDriftPx, Math.hypot(now.markerPos.x - marker0.x, now.markerPos.y - marker0.y));
      }
      if (shotName) await saveShot(page, model.id, shotName);
      prev = now;
    };

    for (let i = 0; i < 45; i++) await recordStep(0, 4, true, i === 12 ? '01-orbit-mid-60deg' : i === 32 ? '02-orbit-zenith-90deg' : undefined);
    let planSpinElevationDriftDeg = 0, planSpinTotalAngleRad = 0;
    for (let i = 0; i < 24; i++) {
      const before = prev.vp;
      await recordStep(5, 0, false, i === 12 ? '03-orbit-plan-spin-90deg' : undefined);
      planSpinTotalAngleRad += basisDelta(before, prev.vp).angleRad;
      planSpinElevationDriftDeg = Math.max(planSpinElevationDriftDeg, Math.abs(90 - elevationDeg(prev.vp)));
    }
    for (let i = 0; i < 30; i++) await recordStep(0, -4, true, i === 20 ? '04-orbit-tilt-back-down' : undefined);
    await page.mouse.up({ button: 'left' });

    // B: Zero frame-1 snap out of 'top' preset
    const waitTween = async () => expect.poll(
      () => page.evaluate(() => (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { isCameraTweening?(): boolean } } } }).__ifc_lite_viewer_store__.getState().cameraCallbacks.isCameraTweening?.()),
      { timeout: 30_000 },
    ).toBe(false);
    await page.evaluate(() => (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { setPresetView(v: 'top'): void } } } }).__ifc_lite_viewer_store__.getState().cameraCallbacks.setPresetView('top'));
    await waitTween();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const topBefore = await readCameraState(page);
    const tx = rect.left + rect.width * 0.56, ty = rect.top + rect.height * 0.44;
    await page.mouse.move(tx, ty);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(tx + 8, ty);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const topAfterH = await readCameraState(page);
    await page.mouse.up({ button: 'left' });
    const topHorizElevDriftDeg = Math.abs(90 - elevationDeg(topAfterH.vp));
    const topHorizStepRatio = basisDelta(topBefore.vp, topAfterH.vp).angleRad / (8 * 0.01);

    // C: Facade close-up -> tactile hold -> interior push-through -> <=25-notch zoom-out recovery
    await page.evaluate(() => (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { home(): void } } } }).__ifc_lite_viewer_store__.getState().cameraCallbacks.home());
    await waitTween();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const centerX = rect.left + rect.width * 0.5, centerY = rect.top + rect.height * 0.52;
    await page.mouse.move(centerX, centerY);
    await page.waitForTimeout(100);
    const dispatchWheel = async (deltaY: number, x = centerX, y = centerY, waitFrame = false) => {
      await page.evaluate(({ deltaY, x, y }) => {
        document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.dispatchEvent(new WheelEvent('wheel', {
          deltaY, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
      }, { deltaY, x, y });
      if (waitFrame) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    };

    const homeState = await readCameraState(page);
    const homePos = homeState.vp.position, homeTarget = homeState.vp.target;
    const homeDistToCenter = distOf(homeState.vp);
    const homeDir = { x: (homeTarget.x - homePos.x) / homeDistToCenter, y: (homeTarget.y - homePos.y) / homeDistToCenter, z: (homeTarget.z - homePos.z) / homeDistToCenter };

    let minDistDuringIn = Infinity, maxForwardProgress = 0, smallStepHoldNotches = 0;
    let curHoldRun = 0, maxHoldRun = 0, firstDetentProgress: number | null = null, prevPosIn = homePos;
    for (let i = 0; i < 140; i++) {
      await dispatchWheel(-120, centerX, centerY, i === 0 || i === 25 || i === 75 || i % 12 === 0);
      const st = await readCameraState(page);
      minDistDuringIn = Math.min(minDistDuringIn, distOf(st.vp));
      const stepDist = Math.hypot(st.vp.position.x - prevPosIn.x, st.vp.position.y - prevPosIn.y, st.vp.position.z - prevPosIn.z);
      const fwdProgress = (st.vp.position.x - homePos.x) * homeDir.x + (st.vp.position.y - homePos.y) * homeDir.y + (st.vp.position.z - homePos.z) * homeDir.z;
      if (i > 5 && stepDist < 1e-4) {
        smallStepHoldNotches++;
        curHoldRun++;
        maxHoldRun = Math.max(maxHoldRun, curHoldRun);
        if (curHoldRun >= 2 && firstDetentProgress === null) firstDetentProgress = fwdProgress;
      } else {
        curHoldRun = 0;
      }
      prevPosIn = st.vp.position;
      maxForwardProgress = Math.max(maxForwardProgress, fwdProgress);
      if (i === 25) await saveShot(page, model.id, '05-zoom-facade-closeup');
      if (i === 75) await saveShot(page, model.id, '06-zoom-interior-pushthrough');
    }

    const insideState = await readCameraState(page);
    const insidePos = insideState.vp.position, insideFwd = viewBasisFromPose(insideState.vp).forward;
    const postDetentForwardProgress = firstDetentProgress !== null ? maxForwardProgress - firstDetentProgress : 0;
    // Requires BOTH a >=2-notch facade standoff hold (guaranteed minimum from 0.35 detent budget
    // minus <0.1 contact leftover at 0.1/notch; impossible under plain null-pick zoom, which
    // advances >= 0.1 * floor >= 1 mm per notch) AND subsequent interior traversal past the facade.
    const penetratedIntoModel = firstDetentProgress !== null
      && postDetentForwardProgress > 0.1 * sceneRadius
      && maxForwardProgress > homeDistToCenter - sceneRadius * 0.55;
    const requiredAxialTravel = Math.max(0, 0.5 * sceneRadius - distOf(insideState.vp)) - 1e-2;
    let recoveryNotches = -1, distAfter25 = 0, travelAfter25 = 0;
    for (let i = 1; i <= 25; i++) {
      await dispatchWheel(120, centerX, centerY, i === 25);
      const st = await readCameraState(page);
      const d = distOf(st.vp);
      const axial = -((st.vp.position.x - insidePos.x) * insideFwd.x + (st.vp.position.y - insidePos.y) * insideFwd.y + (st.vp.position.z - insidePos.z) * insideFwd.z);
      distAfter25 = d; travelAfter25 = axial;
      if (recoveryNotches === -1 && d >= 0.5 * sceneRadius && axial >= requiredAxialTravel) recoveryNotches = i;
    }
    await saveShot(page, model.id, '07-zoom-fast-recovery');

    // D: 200x empty-space zoom-in -> <=25-notch recovery
    const skyX = rect.left + 20, skyY = rect.top + 20;
    await page.mouse.move(skyX, skyY);
    await page.evaluate(({ x, y }) => {
      const c = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
      for (let i = 0; i < 200; i++) c.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    }, { x: skyX, y: skyY });
    const afterEmptyIn = await readCameraState(page);
    const emptyInDist = distOf(afterEmptyIn.vp);
    if (!TELEMETRY_ONLY) {
      expect(emptyInDist, 'Phase D empty-space zoom-in must reach close-up before recovery').toBeLessThan(0.5 * sceneRadius);
    }
    let emptyRecoveryNotches = -1;
    for (let i = 1; i <= 25; i++) {
      await dispatchWheel(120, skyX, skyY, false);
      const st = await readCameraState(page);
      const travel = Math.hypot(st.vp.position.x - afterEmptyIn.vp.position.x, st.vp.position.y - afterEmptyIn.vp.position.y, st.vp.position.z - afterEmptyIn.vp.position.z);
      if (emptyRecoveryNotches === -1 && distOf(st.vp) >= 0.5 * sceneRadius && travel >= 0.4 * sceneRadius) emptyRecoveryNotches = i;
    }

    const report = {
      model: model.id, sceneRadius: Number(sceneRadius.toFixed(3)),
      orbit: {
        peakElevationDeg: Number(peakElev.toFixed(4)), maxStepRatio: Number(maxStepRatio.toFixed(4)),
        maxCrossAxisLeakage: Number(maxCrossAxisLeakage.toFixed(4)), maxPivotDriftPx: Number(maxPivotDriftPx.toFixed(3)),
        markerSamples, planSpinElevationDriftDeg: Number(planSpinElevationDriftDeg.toFixed(4)),
        planSpinTotalAngleDeg: Number(((planSpinTotalAngleRad * 180) / Math.PI).toFixed(2)),
        upsideDownFrames, nonFiniteMatrices, maxOrthonormErr,
      },
      topPresetFrame1: { topHorizElevDriftDeg: Number(topHorizElevDriftDeg.toFixed(4)), topHorizStepRatio: Number(topHorizStepRatio.toFixed(4)) },
      zoom: {
        minDistDuringIn: Number(minDistDuringIn.toFixed(5)), smallStepHoldNotches, maxHoldRun,
        postDetentForwardProgress: Number(postDetentForwardProgress.toFixed(3)), penetratedIntoModel,
        recoveryNotches, distAfter25: Number(distAfter25.toFixed(3)), travelAfter25: Number(travelAfter25.toFixed(3)), emptyRecoveryNotches,
      },
    };
    console.log(`[CAMERA_E2E_TELEMETRY:${model.id}] ${JSON.stringify(report)}`);
    if (OUT_DIR) writeFileSync(join(OUT_DIR, `${model.id}-telemetry.json`), JSON.stringify(report, null, 2));

    if (!TELEMETRY_ONLY) {
      expect(marker0, 'orbit pivot marker visible').not.toBeNull();
      expect(markerSamples, 'pivot marker tracked').toBeGreaterThanOrEqual(40);
      expect(report.orbit.peakElevationDeg).toBeGreaterThanOrEqual(89.999);
      expect(report.orbit.maxStepRatio).toBeLessThanOrEqual(1.05);
      expect(report.orbit.maxCrossAxisLeakage).toBeLessThan(0.01);
      expect(report.orbit.maxPivotDriftPx).toBeLessThanOrEqual(0.5);
      expect(report.orbit.planSpinElevationDriftDeg).toBeLessThan(1e-3);
      expect(report.orbit.planSpinTotalAngleDeg).toBeGreaterThan(50);
      expect(upsideDownFrames).toBe(0);
      expect(nonFiniteMatrices).toBe(0);
      expect(maxOrthonormErr).toBeLessThan(1e-6);
      expect(topHorizElevDriftDeg).toBeLessThan(1e-3);
      expect(topHorizStepRatio).toBeLessThanOrEqual(1.05);
      expect(minDistDuringIn).toBeGreaterThanOrEqual(0.01);
      expect(maxHoldRun, 'facade standoff detent hold must occur (fails on plain null-pick zoom)').toBeGreaterThanOrEqual(2);
      expect(postDetentForwardProgress, 'must resume interior traversal after facade detent').toBeGreaterThan(0.1 * sceneRadius);
      expect(penetratedIntoModel).toBe(true);
      expect(recoveryNotches).toBeGreaterThan(0);
      expect(recoveryNotches).toBeLessThanOrEqual(25);
      expect(emptyRecoveryNotches).toBeGreaterThan(0);
      expect(emptyRecoveryNotches).toBeLessThanOrEqual(25);
    }
  });
}

test('wheel zoom smoother (prefers-reduced-motion: no-preference) recovers in <= 25 delivered notches', async ({ page }) => {
  const BUDGET_MS = 90_000;
  test.setTimeout(BUDGET_MS);
  // The load settle and frame waits, the steady-frame wait and every notch share one
  // deadline (epoch ms) 10 s inside the budget, checked in the page against Date.now(), so
  // they fail with their own message, not Playwright's timeout (#13673). loadModel's goto
  // and setInputFiles keep Playwright's own timeouts.
  const deadline = Date.now() + BUDGET_MS - 10_000;
  const { sceneRadius } = await loadModel(page, { id: 'small-cabin-smooth', label: 'Small 2m Cabin (Smoothed)', syntheticIfc: smallCabinIfc }, 'no-preference', deadline);
  const { rect } = await readCameraState(page);
  const cx = rect.left + rect.width * 0.5, cy = rect.top + rect.height * 0.52;
  // A notch drains over ~7 animation frames, then the zoom event fires 150 ms later. Frames
  // can stall for seconds after load (spare-worker prewarm), so wait for steady frames
  // first, measured between real frame timestamps.
  await page.evaluate(async (deadline) => {
    const nextFrame = (globalThis as { __nextFrameOr100ms__?: () => Promise<number | null> }).__nextFrameOr100ms__!;
    let streak = 0, frames = 0, lastFrame: number | null = null;
    while (streak < 10) {
      const t = await nextFrame();
      if (Date.now() > deadline) throw new Error(`No run of 10 animation frames under 100 ms apart before the test deadline (${frames} frames ran)`);
      if (t === null) continue;
      frames++;
      streak = lastFrame !== null && t - lastFrame <= 100 ? streak + 1 : 0;
      lastFrame = t;
    }
  }, deadline);
  const dispatchAndDrain = async (deltaY: number, notch: string) => page.evaluate(async ({ deltaY, x, y, deadline, notch }) => {
    const nextFrame = (globalThis as { __nextFrameOr100ms__?: () => Promise<number | null> }).__nextFrameOr100ms__!;
    let zoomed = false;
    const onInteracted = (event: Event) => {
      if ((event as CustomEvent<{ kind?: string }>).detail?.kind === 'zoom') zoomed = true;
    };
    window.addEventListener('ifc-lite:camera-interacted', onInteracted);
    try {
      document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!.dispatchEvent(
        new WheelEvent('wheel', { deltaY, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }),
      );
      // The deadline is checked after every wake, the one that sees the event included, so a late event fails too.
      let frames = 0;
      for (;;) {
        const t = await nextFrame();
        if (Date.now() > deadline) {
          throw new Error(`No zoom camera-interaction event for ${notch} before the test deadline (${frames} animation frames ran since the notch)`);
        }
        if (zoomed) return;
        if (t !== null) frames++;
      }
    } finally {
      window.removeEventListener('ifc-lite:camera-interacted', onInteracted);
    }
  }, { deltaY, x: cx, y: cy, deadline, notch });

  for (let i = 1; i <= 35; i++) await dispatchAndDrain(-120, `zoom-in notch ${i}`);
  const closeDist = distOf((await readCameraState(page)).vp);
  expect(closeDist).toBeGreaterThanOrEqual(0.01);
  if (!TELEMETRY_ONLY) {
    expect(closeDist, 'smoothed inward phase must reach close-up before recovery').toBeLessThan(0.5 * sceneRadius);
  }
  let recoveredAt = -1;
  for (let i = 1; i <= 25; i++) {
    await dispatchAndDrain(120, `zoom-out notch ${i}`);
    if (distOf((await readCameraState(page)).vp) >= 0.5 * sceneRadius) { recoveredAt = i; break; }
  }
  console.log(`[CAMERA_E2E_TELEMETRY:small-cabin-smooth] ${JSON.stringify({ sceneRadius, closeDist, recoveredAt })}`);
  if (!TELEMETRY_ONLY) {
    expect(recoveredAt).toBeGreaterThan(0);
    expect(recoveredAt).toBeLessThanOrEqual(25);
  }
});
