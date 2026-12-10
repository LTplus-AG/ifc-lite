/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-Chromium WebGPU verification & filmstrip telemetry for 3D camera
 * orbiting (Option B: exact ±90° horizon-locked stop + plan-spin + zero
 * diagonal wobble / pivot drift) and zoom unstickability (cursor-anchored
 * facade approach → deliberate push-through into interior → fast <=25-notch
 * zoom-out recovery).
 *
 * Env knobs:
 * - `CAMERA_E2E_OUT_DIR`: directory to write JSON telemetry + PNG filmstrips.
 * - `CAMERA_E2E_TELEMETRY_ONLY=1`: record metrics & screenshots without failing
 *   assertions (used to capture the `main` M0 baseline).
 * - `CAMERA_E2E_EXTRA_MODEL`: optional absolute/relative path to an additional
 *   local IFC model (e.g. a large multi-storey building) to verify alongside
 *   the built-in fixtures.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { rendererColorFrame } from './federation-control-triplet.rendering';
import { startViewerDevServer, type ViewerDevServer } from './viewer-dev-server';

interface Vec3 { x: number; y: number; z: number }
interface Viewpoint {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number;
  projectionMode: 'perspective' | 'orthographic';
  orthoSize?: number;
}

interface ModelSpec {
  id: string;
  label: string;
  filePath?: string;
  syntheticIfc?: () => { name: string; content: string };
  optional?: boolean;
}

const TELEMETRY_ONLY = process.env.CAMERA_E2E_TELEMETRY_ONLY === '1';
const OUT_DIR = process.env.CAMERA_E2E_OUT_DIR ?? '';
const EXTRA_MODEL_PATH = process.env.CAMERA_E2E_EXTRA_MODEL ?? '';

function resolveIfcPath(candidates: readonly string[]): string | undefined {
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** Small 2 m × 2 m × 1.5 m hollow-room steel/concrete cabin (IFC4, metres, Z-up). */
function smallCabinIfc(): { name: string; content: string } {
  const lines: string[] = [];
  const add = (entity: string): number => { lines.push(`#${lines.length + 1}=${entity};`); return lines.length; };
  let guids = 0;
  const guid = () => `2CamOrbitSmall00000${String(guids++).padStart(3, '0')}`;
  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const up = add('IFCDIRECTION((0.,0.,1.))');
  const east = add('IFCDIRECTION((1.,0.,0.))');
  const axes = add(`IFCAXIS2PLACEMENT3D(#${origin},#${up},#${east})`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${axes},$)`);
  const units = add(`IFCUNITASSIGNMENT((#${add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')}))`);
  const project = add(`IFCPROJECT('${guid()}',$,'SmallCabin',$,$,$,$,(#${context}),#${units})`);
  const sitePlacement = add(`IFCLOCALPLACEMENT($,#${axes})`);
  const site = add(`IFCSITE('${guid()}',$,'Site',$,$,#${sitePlacement},$,$,.ELEMENT.,$,$,$,$,$)`);
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,#${project},(#${site}))`);
  const profileAt = add(`IFCAXIS2PLACEMENT2D(#${add('IFCCARTESIANPOINT((0.,0.))')},$)`);
  const products: number[] = [];
  const box = (type: string, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, rgb: [number, number, number]) => {
    const shading = add(`IFCSURFACESTYLESHADING(#${add(`IFCCOLOURRGB($,${rgb.join(',')})`)},0.)`);
    const style = add(`IFCSURFACESTYLE($,.BOTH.,(#${shading}))`);
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${profileAt},${sx},${sy})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(#${prof},#${axes},#${up},${sz})`);
    add(`IFCSTYLEDITEM(#${solid},(#${style}),$)`);
    const rep = add(`IFCSHAPEREPRESENTATION(#${context},'Body','SweptSolid',(#${solid}))`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
    const place = add(`IFCAXIS2PLACEMENT3D(#${add(`IFCCARTESIANPOINT((${cx},${cy},${cz}))`)},#${up},#${east})`);
    const placement = add(`IFCLOCALPLACEMENT(#${sitePlacement},#${place})`);
    products.push(add(`${type}('${guid()}',$,'${type}',$,$,#${placement},#${shape},$,.NOTDEFINED.)`));
  };
  // Floor, roof, 4 facade walls (leaving interior cavity), plus interior red column so interior push-through is visually clear.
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
    content: [
      'ISO-10303-21;', 'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
      "FILE_NAME('camera-orbit-small-cabin.ifc','2026-12-10T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'),
  };
}

const HOUSE_PATH = resolveIfcPath([
  join(process.cwd(), 'tests/models/ara3d/AC20-FZK-Haus.ifc'),
]);

const EXTRA_MODEL = EXTRA_MODEL_PATH && existsSync(EXTRA_MODEL_PATH)
  ? {
      id: basename(EXTRA_MODEL_PATH, '.ifc').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      label: basename(EXTRA_MODEL_PATH),
      filePath: EXTRA_MODEL_PATH,
      optional: true,
    }
  : null;

const MODELS: ModelSpec[] = [
  { id: 'small-cabin', label: 'Small 2m Cabin', syntheticIfc: smallCabinIfc },
  ...(HOUSE_PATH ? [{ id: 'ac20-fzk-haus', label: 'AC20-FZK-Haus', filePath: HOUSE_PATH }] : []),
  ...(EXTRA_MODEL ? [EXTRA_MODEL] : []),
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
  // Capture the production WebGPU color buffer (works even on SwiftShader headless where
  // compositor screenshots can blank the canvas), plus a full-page UI shot for ViewCube/scale bar.
  try {
    const colorPng = await rendererColorFrame(page);
    writeFileSync(join(dir, `${name}.png`), colorPng);
  } catch {
    await page.screenshot({ path: join(dir, `${name}.png`) });
  }
}

async function loadModel(
  page: Page,
  model: ModelSpec,
  reducedMotion: 'reduce' | 'no-preference' = 'reduce',
): Promise<{ sceneRadius: number; bounds: { min: Vec3; max: Vec3 } }> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion });
  await page.addInitScript(() => localStorage.setItem('ifclite-theme', 'light'));
  await page.goto(server.url);
  if (model.filePath) {
    await page.locator('#file-input-open').setInputFiles(model.filePath);
  } else if (model.syntheticIfc) {
    const f = model.syntheticIfc();
    await page.locator('#file-input-open').setInputFiles({
      name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(f.content),
    });
  }
  await page.waitForFunction(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__?: { getState(): {
      loading: boolean;
      models: Map<string, unknown>;
      cameraCallbacks: { getViewpoint?: () => unknown; isCameraTweening?: () => boolean };
    } } }).__ifc_lite_viewer_store__;
    const state = store?.getState();
    const settled = (globalThis as { __ifc_lite_scene_settled__?: () => boolean }).__ifc_lite_scene_settled__;
    return !!state && !state.loading && state.models.size === 1
      && !!state.cameraCallbacks.getViewpoint?.()
      && !state.cameraCallbacks.isCameraTweening?.()
      && (settled ? settled() : true);
  }, undefined, { timeout: 180_000 });

  // Wait a couple animation frames for initial fit + render to settle.
  await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
  });

  const info = await page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
      geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } };
      models: Map<string, { geometryResult?: { coordinateInfo?: { shiftedBounds?: { min: Vec3; max: Vec3 } } } }>;
      cameraCallbacks: { getViewpoint(): Viewpoint };
    } } }).__ifc_lite_viewer_store__;
    const s = store.getState();
    const firstModel = s.models.values().next().value;
    const bounds = s.geometryResult?.coordinateInfo?.shiftedBounds
      ?? firstModel?.geometryResult?.coordinateInfo?.shiftedBounds;
    if (bounds) {
      const dx = bounds.max.x - bounds.min.x;
      const dy = bounds.max.y - bounds.min.y;
      const dz = bounds.max.z - bounds.min.z;
      return { bounds, sceneRadius: Math.hypot(dx, dy, dz) / 2 };
    }
    const vp = s.cameraCallbacks.getViewpoint();
    const d = Math.hypot(vp.position.x - vp.target.x, vp.position.y - vp.target.y, vp.position.z - vp.target.z);
    return {
      bounds: {
        min: { x: vp.target.x - d / 2, y: vp.target.y - d / 2, z: vp.target.z - d / 2 },
        max: { x: vp.target.x + d / 2, y: vp.target.y + d / 2, z: vp.target.z + d / 2 },
      },
      sceneRadius: d / 2,
    };
  });
  return info;
}

async function readCameraState(page: Page) {
  return page.evaluate(() => {
    const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
      cameraCallbacks: { getViewpoint(): Viewpoint };
    } } }).__ifc_lite_viewer_store__;
    const vp = store.getState().cameraCallbacks.getViewpoint();
    const viewProj = (globalThis as { __ifc_lite_view_projection__?: () => number[] }).__ifc_lite_view_projection__?.() ?? [];
    const marker = document.querySelector<HTMLElement>('[data-orbit-pivot-marker]');
    const markerVisible = !!marker && marker.style.visibility === 'visible' && marker.className.includes('opacity-100');
    const markerPos = markerVisible ? { x: parseFloat(marker.style.left), y: parseFloat(marker.style.top) } : null;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
    const rect = canvas.getBoundingClientRect();
    return { vp, viewProj, markerPos, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
  });
}

function viewBasisFromPose(vp: Viewpoint) {
  const { position: e, target: t, up } = vp;
  let zx = e.x - t.x, zy = e.y - t.y, zz = e.z - t.z;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;
  let xx = up.y * zz - up.z * zy;
  let xy = up.z * zx - up.x * zz;
  let xz = up.x * zy - up.y * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (!(xLen > 1e-9)) {
    const hy = Math.abs(zy) < 0.5 ? 1 : 0;
    const hz = hy === 1 ? 0 : -1;
    xx = hy * zz - hz * zy;
    xy = hz * zx;
    xz = -hy * zx;
    xLen = Math.hypot(xx, xy, xz) || 1;
  }
  xx /= xLen; xy /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return {
    right: { x: xx, y: xy, z: xz },
    up: { x: yx, y: yy, z: yz },
    forward: { x: -zx, y: -zy, z: -zz },
  };
}

function basisDelta(vp0: Viewpoint, vp1: Viewpoint) {
  const a = viewBasisFromPose(vp0);
  const b = viewBasisFromPose(vp1);
  const dot = (u: Vec3, v: Vec3) => u.x * v.x + u.y * v.y + u.z * v.z;
  const aCols = [a.right, a.up, { x: -a.forward.x, y: -a.forward.y, z: -a.forward.z }];
  const bCols = [b.right, b.up, { x: -b.forward.x, y: -b.forward.y, z: -b.forward.z }];
  const r = (i: number, j: number) => dot(aCols[i]!, bCols[j]!);
  const trace = r(0, 0) + r(1, 1) + r(2, 2);
  const angleRad = Math.acos(Math.max(-1, Math.min(1, (trace - 1) * 0.5)));
  const sx = r(2, 1) - r(1, 2), sy = r(0, 2) - r(2, 0), sz = r(1, 0) - r(0, 1);
  const sLen = Math.hypot(sx, sy, sz);
  const leakage = sLen > 1e-12 ? Math.hypot(sy / sLen, sz / sLen) : 0;
  return { angleRad, leakage, basis1: b };
}

function elevationDeg(vp: Viewpoint): number {
  const dx = vp.position.x - vp.target.x;
  const dy = vp.position.y - vp.target.y;
  const dz = vp.position.z - vp.target.z;
  const d = Math.hypot(dx, dy, dz) || 1;
  return (Math.asin(Math.max(-1, Math.min(1, dy / d))) * 180) / Math.PI;
}

function projectPoint(viewProj: readonly number[], p: Vec3, w: number, h: number): { x: number; y: number } | null {
  if (viewProj.length !== 16) return null;
  const cx = viewProj[0]! * p.x + viewProj[4]! * p.y + viewProj[8]! * p.z + viewProj[12]!;
  const cy = viewProj[1]! * p.x + viewProj[5]! * p.y + viewProj[9]! * p.z + viewProj[13]!;
  const cw = viewProj[3]! * p.x + viewProj[7]! * p.y + viewProj[11]! * p.z + viewProj[15]!;
  if (!(cw > 0)) return null;
  return { x: ((cx / cw) + 1) * 0.5 * w, y: (1 - (cy / cw)) * 0.5 * h };
}

for (const model of MODELS) {
  test(`camera orbit zenith + zoom unstickability on ${model.label}`, async ({ page }) => {
    if (model.optional) test.setTimeout(420_000);
    const { sceneRadius, bounds } = await loadModel(page, model);
    const initial = await readCameraState(page);
    const { rect } = initial;
    await saveShot(page, model.id, '00-home');

    // ---------------------------------------------------------------------
    // SCENARIO A: Overhead orbit over off-center roof point -> exact +90°
    //             -> horizontal plan-spin at +90° -> tilt smoothly back down
    // ---------------------------------------------------------------------
    // Pick an off-center roof point (upper-right corner of scene bounds, projected onto canvas).
    const roofCandidate: Vec3 = {
      x: bounds.min.x + (bounds.max.x - bounds.min.x) * 0.68,
      y: bounds.max.y - (bounds.max.y - bounds.min.y) * 0.08,
      z: bounds.min.z + (bounds.max.z - bounds.min.z) * 0.55,
    };
    const roofScreen = projectPoint(initial.viewProj, roofCandidate, rect.width, rect.height)
      ?? { x: rect.width * 0.58, y: rect.height * 0.36 };
    const startX = rect.left + Math.max(80, Math.min(rect.width - 80, roofScreen.x));
    const startY = rect.top + Math.max(80, Math.min(rect.height - 260, roofScreen.y));

    // Hover to prime depth probe (for large models), then press and break 3px click slop.
    await page.mouse.move(startX, startY);
    await page.waitForTimeout(80);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(startX, startY + 5); // break click slop vertically
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const afterSlop = await readCameraState(page);
    const marker0 = afterSlop.markerPos;
    let markerSamples = 0;

    let curX = startX;
    let curY = startY + 5;
    let prev = afterSlop;
    let maxStepRatio = 0;
    let maxCrossAxisLeakage = 0;
    let maxPivotDriftPx = 0;
    let peakElev = elevationDeg(prev.vp);
    let upsideDownFrames = 0;
    let nonFiniteMatrices = 0;
    let maxOrthonormErr = 0;

    const recordStep = async (dx: number, dy: number, checkVertical: boolean, shotName?: string) => {
      curX += dx;
      curY += dy;
      await page.mouse.move(curX, curY);
      if (shotName) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      const now = await readCameraState(page);
      if (!now.viewProj.every(Number.isFinite)) nonFiniteMatrices++;
      const d = basisDelta(prev.vp, now.vp);
      const b = d.basis1;
      const dotRU = Math.abs(b.right.x * b.up.x + b.right.y * b.up.y + b.right.z * b.up.z);
      maxOrthonormErr = Math.max(maxOrthonormErr, dotRU);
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

    // Drag downward (tilting camera up toward exact +90° zenith)
    for (let i = 0; i < 45; i++) {
      const shot = i === 12 ? '01-orbit-mid-60deg' : i === 32 ? '02-orbit-zenith-90deg' : undefined;
      await recordStep(0, 4, true, shot);
    }

    // Horizontal plan-spin at exact +90° zenith
    let planSpinElevationDriftDeg = 0;
    let planSpinTotalAngleRad = 0;
    for (let i = 0; i < 24; i++) {
      const beforeSpin = prev.vp;
      await recordStep(5, 0, false, i === 12 ? '03-orbit-plan-spin-90deg' : undefined);
      planSpinTotalAngleRad += basisDelta(beforeSpin, prev.vp).angleRad;
      planSpinElevationDriftDeg = Math.max(planSpinElevationDriftDeg, Math.abs(90 - elevationDeg(prev.vp)));
    }

    // Tilt smoothly back down from exact +90° zenith
    for (let i = 0; i < 30; i++) {
      await recordStep(0, -4, true, i === 20 ? '04-orbit-tilt-back-down' : undefined);
    }
    await page.mouse.up({ button: 'left' });

    const orbitMetrics = {
      peakElevationDeg: Number(peakElev.toFixed(4)),
      maxStepRatio: Number(maxStepRatio.toFixed(4)),
      maxCrossAxisLeakage: Number(maxCrossAxisLeakage.toFixed(4)),
      maxPivotDriftPx: Number(maxPivotDriftPx.toFixed(3)),
      markerSamples,
      planSpinElevationDriftDeg: Number(planSpinElevationDriftDeg.toFixed(4)),
      planSpinTotalAngleDeg: Number(((planSpinTotalAngleRad * 180) / Math.PI).toFixed(2)),
      upsideDownFrames,
      nonFiniteMatrices,
      maxOrthonormErr,
    };

    // ---------------------------------------------------------------------
    // SCENARIO B: Zero frame-1 snap out of 'top' preset
    // ---------------------------------------------------------------------
    await page.evaluate(async () => {
      const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
        cameraCallbacks: { setPresetView(v: 'top'): void };
      } } }).__ifc_lite_viewer_store__;
      store.getState().cameraCallbacks.setPresetView('top');
    });
    await expect.poll(
      () => page.evaluate(() => (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { isCameraTweening?(): boolean } } } }).__ifc_lite_viewer_store__.getState().cameraCallbacks.isCameraTweening?.()),
      { timeout: 30_000 },
    ).toBe(false);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const topBefore = await readCameraState(page);
    const tx = rect.left + rect.width * 0.56;
    const ty = rect.top + rect.height * 0.44;
    await page.mouse.move(tx, ty);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(tx + 8, ty); // horizontal drag right past 3px slop
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const topAfterH = await readCameraState(page);
    await page.mouse.up({ button: 'left' });
    const topHorizElevDriftDeg = Math.abs(90 - elevationDeg(topAfterH.vp));
    const topHorizStepRatio = basisDelta(topBefore.vp, topAfterH.vp).angleRad / (8 * 0.01);

    // ---------------------------------------------------------------------
    // SCENARIO C: Close-up facade -> deliberate push-through -> <=25-notch zoom-out
    // ---------------------------------------------------------------------
    await page.evaluate(async () => {
      const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): {
        cameraCallbacks: { home(): void };
      } } }).__ifc_lite_viewer_store__;
      store.getState().cameraCallbacks.home();
    });
    await expect.poll(
      () => page.evaluate(() => (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { isCameraTweening?(): boolean } } } }).__ifc_lite_viewer_store__.getState().cameraCallbacks.isCameraTweening?.()),
      { timeout: 30_000 },
    ).toBe(false);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const centerX = rect.left + rect.width * 0.5;
    const centerY = rect.top + rect.height * 0.52;
    await page.mouse.move(centerX, centerY);
    await page.waitForTimeout(100);

    const dispatchWheel = async (deltaY: number, x = centerX, y = centerY, waitFrame = false) => {
      await page.evaluate(({ deltaY, x, y }) => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
        canvas.dispatchEvent(new WheelEvent('wheel', {
          deltaY, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
      }, { deltaY, x, y });
      if (waitFrame) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    };

    const distOf = (vp: Viewpoint) => Math.hypot(vp.position.x - vp.target.x, vp.position.y - vp.target.y, vp.position.z - vp.target.z);
    const homeState = await readCameraState(page);
    const homePos = homeState.vp.position;
    const homeTarget = homeState.vp.target;
    const homeDir = (() => {
      const dx = homeTarget.x - homePos.x, dy = homeTarget.y - homePos.y, dz = homeTarget.z - homePos.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      return { x: dx / l, y: dy / l, z: dz / l };
    })();

    // Zoom in 140 notches toward center facade: approaches (holding tactile standoff),
    // then pushes through into the building interior with healthy forward target depth.
    let minDistDuringIn = Infinity;
    let maxForwardProgress = 0;
    let smallStepHoldNotches = 0;
    let prevPosIn = homePos;
    for (let i = 0; i < 140; i++) {
      // Wait a GPU render frame every 12 notches and at capture points so live depth probes refresh.
      const needsFrame = i === 0 || i === 25 || i === 75 || i % 12 === 0;
      await dispatchWheel(-120, centerX, centerY, needsFrame);
      const st = await readCameraState(page);
      minDistDuringIn = Math.min(minDistDuringIn, distOf(st.vp));
      const stepDelta = Math.hypot(
        st.vp.position.x - prevPosIn.x,
        st.vp.position.y - prevPosIn.y,
        st.vp.position.z - prevPosIn.z,
      );
      if (i > 10 && stepDelta < 1e-4) smallStepHoldNotches++;
      prevPosIn = st.vp.position;
      const prog = (st.vp.position.x - homePos.x) * homeDir.x
        + (st.vp.position.y - homePos.y) * homeDir.y
        + (st.vp.position.z - homePos.z) * homeDir.z;
      maxForwardProgress = Math.max(maxForwardProgress, prog);
      if (i === 25) await saveShot(page, model.id, '05-zoom-facade-closeup');
      if (i === 75) await saveShot(page, model.id, '06-zoom-interior-pushthrough');
    }

    const insideState = await readCameraState(page);
    const insidePos = insideState.vp.position;
    const insideForward = viewBasisFromPose(insideState.vp).forward;
    const homeDistToCenter = Math.hypot(homePos.x - homeTarget.x, homePos.y - homeTarget.y, homePos.z - homeTarget.z);
    // Did the camera actually penetrate past the front shell toward/into the building center?
    const penetratedIntoModel = maxForwardProgress > homeDistToCenter - sceneRadius * 0.55;

    // Now zoom out at most 25 notches and measure recovery (including axial pull-back)!
    const startDistBeforeOut = distOf(insideState.vp);
    const requiredAxialTravel = Math.max(0, 0.5 * sceneRadius - startDistBeforeOut) - 1e-2;
    let recoveryNotches = -1;
    let distAfter25 = 0;
    let travelAfter25 = 0;
    for (let i = 1; i <= 25; i++) {
      await dispatchWheel(120, centerX, centerY, i === 25);
      const st = await readCameraState(page);
      const d = distOf(st.vp);
      const axialTravel = -(
        (st.vp.position.x - insidePos.x) * insideForward.x
        + (st.vp.position.y - insidePos.y) * insideForward.y
        + (st.vp.position.z - insidePos.z) * insideForward.z
      );
      distAfter25 = d;
      travelAfter25 = axialTravel;
      if (recoveryNotches === -1 && d >= 0.5 * sceneRadius && axialTravel >= requiredAxialTravel) {
        recoveryNotches = i;
      }
    }
    await saveShot(page, model.id, '07-zoom-fast-recovery');

    // ---------------------------------------------------------------------
    // SCENARIO D: 200x empty-space zoom-in -> <=25-notch zoom-out recovery
    // ---------------------------------------------------------------------
    const skyX = rect.left + 20;
    const skyY = rect.top + 20;
    await page.mouse.move(skyX, skyY);
    await page.evaluate(({ x, y }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
      for (let i = 0; i < 200; i++) {
        canvas.dispatchEvent(new WheelEvent('wheel', {
          deltaY: -120, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
      }
    }, { x: skyX, y: skyY });
    const afterEmptyIn = await readCameraState(page);
    const distAfterEmptyIn = distOf(afterEmptyIn.vp);
    let emptyRecoveryNotches = -1;
    for (let i = 1; i <= 25; i++) {
      await dispatchWheel(120, skyX, skyY, false);
      const st = await readCameraState(page);
      const d = distOf(st.vp);
      const travel = Math.hypot(
        st.vp.position.x - afterEmptyIn.vp.position.x,
        st.vp.position.y - afterEmptyIn.vp.position.y,
        st.vp.position.z - afterEmptyIn.vp.position.z,
      );
      if (emptyRecoveryNotches === -1 && d >= 0.5 * sceneRadius && travel >= 0.4 * sceneRadius) {
        emptyRecoveryNotches = i;
      }
    }

    const report = {
      model: model.id,
      sceneRadius: Number(sceneRadius.toFixed(3)),
      orbit: orbitMetrics,
      topPresetFrame1: {
        topHorizElevDriftDeg: Number(topHorizElevDriftDeg.toFixed(4)),
        topHorizStepRatio: Number(topHorizStepRatio.toFixed(4)),
      },
      zoom: {
        minDistDuringIn: Number(minDistDuringIn.toFixed(5)),
        smallStepHoldNotches,
        penetratedIntoModel,
        maxForwardProgress: Number(maxForwardProgress.toFixed(3)),
        homeDistToCenter: Number(homeDistToCenter.toFixed(3)),
        recoveryNotches,
        distAfter25: Number(distAfter25.toFixed(3)),
        travelAfter25: Number(travelAfter25.toFixed(3)),
        distAfterEmpty200In: Number(distAfterEmptyIn.toExponential(3)),
        emptyRecoveryNotches,
      },
    };
    console.log(`[CAMERA_E2E_TELEMETRY:${model.id}] ${JSON.stringify(report)}`);
    if (OUT_DIR) {
      writeFileSync(join(OUT_DIR, `${model.id}-telemetry.json`), JSON.stringify(report, null, 2));
    }

    if (!TELEMETRY_ONLY) {
      expect(marker0, 'orbit pivot marker must appear on picked roof').not.toBeNull();
      expect(orbitMetrics.markerSamples, 'orbit pivot marker must remain tracked throughout drag').toBeGreaterThanOrEqual(40);
      expect(orbitMetrics.peakElevationDeg, 'reached exact +90° zenith').toBeGreaterThanOrEqual(89.999);
      expect(orbitMetrics.maxStepRatio, 'max angular step ratio <= 1.05').toBeLessThanOrEqual(1.05);
      expect(orbitMetrics.maxCrossAxisLeakage, 'cross-axis leakage < 1%').toBeLessThan(0.01);
      expect(orbitMetrics.maxPivotDriftPx, 'pivot screen drift <= 0.5 px').toBeLessThanOrEqual(0.5);
      expect(orbitMetrics.planSpinElevationDriftDeg, 'plan-spin stays at exact +90°').toBeLessThan(1e-3);
      expect(orbitMetrics.planSpinTotalAngleDeg, 'plan-spin rotates smoothly at +90°').toBeGreaterThan(50);
      expect(orbitMetrics.upsideDownFrames, 'never flips upside-down').toBe(0);
      expect(orbitMetrics.nonFiniteMatrices, 'all matrices finite').toBe(0);
      expect(orbitMetrics.maxOrthonormErr, 'strictly orthonormal').toBeLessThan(1e-6);

      expect(topHorizElevDriftDeg, 'top preset frame-1 horiz keeps exact 90°').toBeLessThan(1e-3);
      expect(topHorizStepRatio, 'top preset frame-1 no snap').toBeLessThanOrEqual(1.05);

      expect(minDistDuringIn, 'target depth never collapses to sub-cm crawl').toBeGreaterThanOrEqual(0.01);
      expect(penetratedIntoModel, 'continued scroll-in pushes through into interior').toBe(true);
      expect(recoveryNotches, 'close-up zoom-out recovers in <= 25 notches').toBeGreaterThan(0);
      expect(recoveryNotches, 'close-up zoom-out recovers in <= 25 notches').toBeLessThanOrEqual(25);
      expect(emptyRecoveryNotches, '200x empty-space zoom-in recovers in <= 25 notches').toBeGreaterThan(0);
      expect(emptyRecoveryNotches, '200x empty-space zoom-in recovers in <= 25 notches').toBeLessThanOrEqual(25);
    }
  });
}

test('wheel zoom smoother (prefers-reduced-motion: no-preference) recovers in <= 25 delivered notches', async ({ page }) => {
  const cabin: ModelSpec = { id: 'small-cabin-smooth', label: 'Small 2m Cabin (Smoothed)', syntheticIfc: smallCabinIfc };
  const { sceneRadius } = await loadModel(page, cabin, 'no-preference');
  const initial = await readCameraState(page);
  const { rect } = initial;
  const cx = rect.left + rect.width * 0.5;
  const cy = rect.top + rect.height * 0.52;

  const dispatchAndDrain = async (deltaY: number) => {
    await page.evaluate(async ({ deltaY, x, y }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-viewport="main"]')!;
      const store = (globalThis as { __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { getViewpoint(): Viewpoint } } } }).__ifc_lite_viewer_store__;
      const dist = () => {
        const v = store.getState().cameraCallbacks.getViewpoint();
        return Math.hypot(v.position.x - v.target.x, v.position.y - v.target.y, v.position.z - v.target.z);
      };
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true,
      }));
      // Wait for the wheel-zoom-smoother to drain this notch cleanly.
      const deadline = performance.now() + 1500;
      let still = 0;
      let last = dist();
      while (still < 4 && performance.now() < deadline) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = dist();
        still = Math.abs(now - last) < 1e-7 ? still + 1 : 0;
        last = now;
      }
    }, { deltaY, x: cx, y: cy });
  };

  // Approach close-up with real eased wheel slices, then recover cleanly in <= 25 notches.
  for (let i = 0; i < 35; i++) await dispatchAndDrain(-120);
  const closeState = await readCameraState(page);
  const closeDist = Math.hypot(
    closeState.vp.position.x - closeState.vp.target.x,
    closeState.vp.position.y - closeState.vp.target.y,
    closeState.vp.position.z - closeState.vp.target.z,
  );
  expect(closeDist, 'smoothed zoom-in keeps healthy target depth').toBeGreaterThanOrEqual(0.01);

  let recoveredAt = -1;
  for (let i = 1; i <= 25; i++) {
    await dispatchAndDrain(120);
    const st = await readCameraState(page);
    const d = Math.hypot(
      st.vp.position.x - st.vp.target.x,
      st.vp.position.y - st.vp.target.y,
      st.vp.position.z - st.vp.target.z,
    );
    if (d >= 0.5 * sceneRadius) { recoveredAt = i; break; }
  }
  console.log(`[CAMERA_E2E_TELEMETRY:small-cabin-smooth] ${JSON.stringify({ sceneRadius, closeDist, recoveredAt })}`);
  if (!TELEMETRY_ONLY) {
    expect(recoveredAt, 'smoothed zoom-out recovers in <= 25 notches').toBeGreaterThan(0);
    expect(recoveredAt, 'smoothed zoom-out recovers in <= 25 notches').toBeLessThanOrEqual(25);
  }
});
