/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Section caps and IfcAnnotation overlays under cutting planes and a clip box, on the production
 * Renderer, read back from a real WebGPU device.
 *
 * Their clip block holds 14 planes, where that of the model (`section-extra-planes.gpu.ts`) holds 7.
 * With more than 8, Apple GPUs answered "nothing is clipped" for every plane while the helper
 * indexed its by-value parameter with the loop variable; only a real device shows that.
 *
 * Everything lies in the plane y = 0, seen from above. Each family is drawn alone. A sample must
 * be drawn exactly where the analytical answer keeps it; samples within 0.5 m of a cut are skipped.
 */

import { Renderer } from '../../packages/renderer/src/index.js';

type Vec3 = [number, number, number];
type Family = 'annotation line' | 'annotation fill' | 'cap fill' | 'cap outline';

interface Cut { normal: Vec3; distance: number; flipped: boolean }
interface State { name: string; cuts: Cut[]; box?: { min: Vec3; max: Vec3 } }

export interface OverlayClipRow { family: Family; state: string; kept: number; removed: number; wrong: Vec3[] }
export interface OverlayClipReport {
  adapter: { vendor?: string; architecture?: string; description?: string } | null;
  rows: OverlayClipRow[]; errors: string[];
}

const CSS = { width: 640, height: 480 };
const MARGIN_METRES = 0.5;
const XS = [-9, -6, -3, 0, 3, 6, 9], ZS = [-6, -4, -2, 0, 2, 4, 6];
const WEST = -10, EAST = 10, NORTH = -7, SOUTH = 7;

const EAST_CUT: Cut = { normal: [1, 0, 0], distance: 4.5, flipped: false }; // keeps x <= 4.5
const WEST_CUT: Cut = { normal: [1, 0, 0], distance: -4.5, flipped: true }; // keeps x >= -4.5
const SOUTH_CUT: Cut = { normal: [0, 0, 1], distance: 3, flipped: false }; // keeps z <= 3
const far = (normal: Vec3): Cut => ({ normal, distance: 100_000, flipped: false });
const STATES: State[] = [
  { name: 'none', cuts: [] },
  { name: 'one cut', cuts: [EAST_CUT] },
  { name: 'three cuts, one flipped', cuts: [EAST_CUT, WEST_CUT, SOUTH_CUT] },
  { name: 'clip box alone', cuts: [], box: { min: [-7.5, -1, -5], max: [1.5, 1, 1] } },
  // With the six box faces, 13 planes or more: the last ones must be read too.
  { name: 'seven cuts and the clip box', cuts: [far([1, 0, 0]), far([0, 0, 1]), far([-1, 0, 0]), far([0, 0, -1]), far([1, 0, 0]), WEST_CUT, SOUTH_CUT],
    box: { min: [-20, -1, -5], max: [1.5, 1, 20] } },
  { name: 'none again', cuts: [] },
];

/** Signed distance to the nearest cut: positive where every cut keeps the point. */
function clearance({ cuts, box }: State, p: Vec3): number {
  const sides = cuts.map(({ normal: n, distance, flipped }) => (distance - (p[0] * n[0] + p[1] * n[1] + p[2] * n[2])) * (flipped ? -1 : 1));
  if (box) for (const axis of [0, 2]) sides.push(p[axis]! - box.min[axis]!, box.max[axis]! - p[axis]!);
  return Math.min(Infinity, ...sides);
}

/** One line per row of samples, in the plane's own coordinates. */
const ROWS = ZS.map(z => ({ start: { x: WEST, y: z }, end: { x: EAST, y: z } }));
const CORNERS = [{ x: WEST, y: NORTH }, { x: EAST, y: NORTH }, { x: EAST, y: SOUTH }, { x: WEST, y: SOUTH }];
const PLAN = { origin: [0, 0, 0] as Vec3, tangent: [1, 0, 0] as Vec3, bitangent: [0, 0, 1] as Vec3 };

function show(renderer: Renderer, family: Family): void {
  const rows = family === 'annotation line' ? new Float32Array(ROWS.flatMap(({ start, end }) => [start.x, 0, start.y, end.x, 0, end.y])) : null;
  renderer.setLineOverlay('annotation', rows, { sectionClipped: true });
  renderer.uploadAnnotationFills3D(family !== 'annotation fill' ? [] : [{
    points: new Float32Array(CORNERS.flatMap(({ x, y }) => [x, y])), holesOffsets: new Uint32Array(0), worldY: 0,
    color: [0.8, 0.1, 0.1, 1], sectionClipped: true,
  }]);
  renderer.uploadSection2DOverlay(
    family === 'cap fill' ? [{ polygon: { outer: CORNERS, holes: [] }, ifcType: 'IfcWall', expressId: 1, color: [0.8, 0.1, 0.1, 1] }] : [],
    family === 'cap outline' ? ROWS.map(line => ({ line, category: 'cut' })) : [],
    'down', 50, undefined, false, PLAN);
}

/** The frame's pixels, and whether anything but the background is within a pixel of a point. */
async function decode(dataUrl: string): Promise<(x: number, y: number) => boolean> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d');
  if (!context) throw new Error('2D probe context unavailable');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, width, height);
  return (x, y) => {
    const column = Math.round(x * width / CSS.width), row = Math.round(y * height / CSS.height);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const i = ((row + dy) * width + column + dx) * 4;
      if ([0, 1, 2].some(channel => Math.abs(data[i + channel]! - data[channel]!) > 24)) return true;
    }
    return false;
  };
}

const section = ({ normal, distance, flipped }: Cut) => ({ axis: 'down' as const, position: 50, enabled: true, showGizmo: false, normal, distance, flipped });

export async function runOverlaySectionClipWitness(): Promise<OverlayClipReport> {
  const report: OverlayClipReport = { adapter: null, rows: [], errors: [] };
  if (!navigator.gpu) throw new Error('WebGPU is unavailable');
  const canvas = document.createElement('canvas');
  canvas.width = CSS.width; canvas.height = CSS.height;
  canvas.style.cssText = `display:block;width:${CSS.width}px;height:${CSS.height}px`;
  document.body.replaceChildren(canvas);
  const renderer = new Renderer(canvas);
  try {
    await renderer.init();
    report.adapter = renderer.getAdapterInfo();
    const device = renderer.getGPUDevice();
    if (!device) throw new Error('Renderer initialized without a live GPU device');
    device.addEventListener('uncapturederror', (e: Event) => report.errors.push((e as GPUUncapturedErrorEvent).error.message));
    const camera = renderer.getCamera();
    camera.setPosition(0, 40, 0.5);
    camera.setTarget(0, 0, 0);
    for (const family of ['annotation line', 'annotation fill', 'cap fill', 'cap outline'] as const) {
      show(renderer, family);
      const cap = family.startsWith('cap');
      for (const state of STATES) {
        // A cap lies on the primary plane and the other cuts clip it; an annotation is clipped by the primary too.
        const [primary, ...extras] = [...(cap ? [{ normal: [0, 1, 0] as Vec3, distance: 0, flipped: false }] : []), ...state.cuts];
        renderer.render({
          clearColor: [1, 1, 1, 1],
          ...(primary ? { sectionPlane: { ...section(primary), showCap: family === 'cap fill', showOutlines: family === 'cap outline' } } : {}),
          ...(extras.length ? { extraSectionPlanes: extras.map(section) } : {}),
          ...(state.box ? { clipBox: { ...state.box, enabled: true } } : {}),
        });
        await device.queue.onSubmittedWorkDone();
        const screenshot = await renderer.captureScreenshot();
        if (!screenshot) throw new Error(`no screenshot for ${family}, ${state.name}`);
        const drawn = await decode(screenshot);
        const row: OverlayClipRow = { family, state: state.name, kept: 0, removed: 0, wrong: [] };
        for (const x of XS) for (const z of ZS) {
          const room = clearance(state, [x, 0, z]);
          if (Math.abs(room) < MARGIN_METRES) continue;
          const screen = camera.projectToScreen({ x, y: 0, z }, CSS.width, CSS.height);
          if (!screen) throw new Error(`sample ${x}, ${z} is off screen`);
          if (room > 0) row.kept++; else row.removed++;
          if (drawn(screen.x, screen.y) !== room > 0) row.wrong.push([x, 0, z]);
        }
        report.rows.push(row);
      }
    }
    return report;
  } finally {
    renderer.destroy();
  }
}
