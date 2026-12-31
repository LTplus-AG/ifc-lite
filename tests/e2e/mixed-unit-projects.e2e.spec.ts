/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A file with one project in metres and one in millimetres, far from the origin, is drawn whole and
 * beside its own grid lines, whichever project comes first (#14634).
 *
 * The viewer picks one local origin for the whole file. It used to read every project's coordinates in
 * the first project's units: metres first gave a blank view, millimetres first drew the model at
 * full survey coordinates. The small files take the one-shot pre-pass, the ones above 2 MiB stream through
 * the workers. Positions are read from the scene the renderer draws, not from the store.
 */

import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { GPU_STRICT, watchGpuDeviceLoss } from './gpu-device-loss';
import { AXIS_LENGTH_M, MIXED_UNIT_CASES, WALL_SIZE_M, mixedUnitModel, type MixedUnitCase, type MixedUnitOptions } from './mixed-unit-projects.fixture';
import { recordViewportWitness } from './viewport-acceptance';

const LOAD_TIMEOUT_MS = 120_000;
/** Above the size from which the viewer streams through its workers. */
const STREAMED_BYTES = 2.2 * 1024 * 1024;
const MILLIMETRE = 1e-3;

interface GridReply { flat?: { polyOwner: Uint32Array; polyStart: Uint32Array; polyPoints: Float32Array } }
interface Model { idOffset: number; geometryResult: { coordinateInfo?: { wasmRtcOffset?: { x: number; y: number; z: number } } } | null }
type ViewerWindow = typeof globalThis & {
  __ifc_lite_viewer_store__?: { getState(): {
    loading: boolean; geometryStreamingActive: boolean; error: string | null; models: Map<string, Model>;
    typeVisibility: { ifcGrid: boolean };
    toggleTypeVisibility(type: 'ifcGrid'): void;
    cameraCallbacks: { fitAll?(): void; isCameraTweening?(): boolean };
  } };
  __ifc_lite_scene_owner__?: (globalId: number) => { corners: number[]; screen: { x: number; y: number } | null };
  __ifc_lite_grid_line_vertices__?: () => number;
  __gridLines?: Record<number, number[]>;
};

/** Keeps the plan points `[x, z, …]` of every line the overlay worker returns, by the express id of its owner. */
function keepGridLines(): void {
  const lines: Record<number, number[]> = {};
  (globalThis as ViewerWindow).__gridLines = lines;
  const RealWorker = globalThis.Worker;
  globalThis.Worker = class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', (event: MessageEvent<GridReply | null>) => {
        const flat = event.data?.flat;
        if (!flat?.polyOwner) return;
        flat.polyOwner.forEach((owner, i) => {
          lines[owner] = Array.from(flat.polyPoints.subarray(flat.polyStart[i]! * 2, flat.polyStart[i + 1]! * 2));
        });
      });
    }
  };
}

/** The box of every wall as drawn, in the renderer's Y-up frame, and its centre on the screen. */
function drawnWalls(page: Page, ids: number[]) {
  return page.evaluate((walls) => {
    const g = globalThis as ViewerWindow;
    const [model] = g.__ifc_lite_viewer_store__!.getState().models.values();
    return walls.map((id) => {
      const { corners, screen } = g.__ifc_lite_scene_owner__!(model!.idOffset + id);
      const along = (axis: number) => corners.filter((_, index) => index % 3 === axis);
      return { low: [0, 1, 2].map((axis) => Math.min(...along(axis))), high: [0, 1, 2].map((axis) => Math.max(...along(axis))), screen };
    });
  }, ids);
}

function drawsWhole(title: string, place: MixedUnitCase, counts: readonly [number, number], options: MixedUnitOptions): void {
  test(`${place.first} first at ${place.distance}, ${title}: walls and grid lines are drawn together`, async ({ page }, testInfo) => {
    const model = mixedUnitModel(place, counts, options);
    const path = testInfo.outputPath('mixed-units.ifc');
    writeFileSync(path, model.text);
    const errors: string[] = [];
    // A software GPU may report errors of its own; a position the renderer refuses is never one of those.
    const refused = GPU_STRICT ? /\[WebGPU\]|\bRTE\b/ : /\bRTE\b/;
    page.on('console', (message) => { if (message.type() === 'error' && refused.test(message.text())) errors.push(message.text()); });
    page.on('pageerror', (error) => { if (refused.test(error.message)) errors.push(error.message); });
    const gpu = await watchGpuDeviceLoss(page);
    await page.addInitScript(keepGridLines);
    await page.goto('/?perf.fastPath=0&perf.opfsCache=0');
    await page.waitForFunction(() => {
      const g = globalThis as ViewerWindow;
      return Boolean(g.__ifc_lite_viewer_store__ && g.__ifc_lite_scene_owner__);
    }, null, { timeout: LOAD_TIMEOUT_MS });
    await page.locator('#file-input-open').setInputFiles(path);

    const ids = model.walls.map((wall) => wall.id);
    await gpu.raceLoss('the load', () => page.waitForFunction((walls) => {
      const g = globalThis as ViewerWindow, state = g.__ifc_lite_viewer_store__!.getState();
      const [loaded] = state.models.values();
      return !state.loading && !state.geometryStreamingActive && loaded !== undefined
        && walls.every((id) => g.__ifc_lite_scene_owner__!(loaded.idOffset + id).corners.length > 0);
    }, ids, { timeout: LOAD_TIMEOUT_MS }));

    const offset = await page.evaluate(() => {
      const [loaded] = (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().models.values();
      const found = loaded!.geometryResult?.coordinateInfo?.wasmRtcOffset;
      return found ? { x: found.x, y: found.y, z: found.z } : null;
    });
    expect(offset, 'the file has a local origin').not.toBeNull();
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(offset![axis], `the local origin is the one the native pipeline picks, ${axis}`).toBeCloseTo(model.offset[axis], 6);
    }

    // Every wall of both projects at its own place: Y-up, so east is x and north is -z.
    const walls = await drawnWalls(page, ids);
    walls.forEach(({ low, high }, i) => {
      const { id, east, north } = model.walls[i]!;
      const x = east - model.offset.x, z = model.offset.y - north;
      const expected = [x - WALL_SIZE_M.east / 2, 0, z - WALL_SIZE_M.north / 2, x + WALL_SIZE_M.east / 2, WALL_SIZE_M.up, z + WALL_SIZE_M.north / 2];
      const away = Math.max(...[...low, ...high].map((value, k) => Math.abs(value - expected[k]!)));
      expect(away, `wall #${id} from ${low.join(', ')} to ${high.join(', ')}`).toBeLessThan(MILLIMETRE);
    });

    // Each project's grid axis starts at the centre of its first wall, as drawn.
    for (const { id, from } of model.axes) {
      const { low, high } = walls[ids.indexOf(from.id)]!;
      const [x, z] = [(low[0]! + high[0]!) / 2, (low[2]! + high[2]!) / 2];
      await expect.poll(async () => {
        const line = await page.evaluate((axis) => (globalThis as ViewerWindow).__gridLines![axis] ?? null, id);
        return line?.length === 4 ? Math.max(...[x, z, x + AXIS_LENGTH_M, z].map((value, k) => Math.abs(line[k]! - value))) : null;
      }, { message: `grid axis #${id} is at wall #${from.id}`, timeout: LOAD_TIMEOUT_MS }).toBeLessThan(MILLIMETRE);
    }
    expect(await page.evaluate(() => (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().typeVisibility.ifcGrid)).toBe(true);
    // Each axis is one line of two points. The count follows the view: a hidden grid leaves nothing to count.
    const gridLineVertices = () => page.evaluate(() => (globalThis as ViewerWindow).__ifc_lite_grid_line_vertices__?.() ?? 0);
    const toggleGrid = () => page.evaluate(() => (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().toggleTypeVisibility('ifcGrid'));
    const uploaded = model.axes.length * 2, seen: number[] = [];
    await expect.poll(gridLineVertices, { message: 'grid lines are on the 3D view' }).toBe(uploaded);
    seen.push(await gridLineVertices());
    await toggleGrid();
    await expect.poll(gridLineVertices, { message: 'a hidden grid leaves the 3D view' }).toBe(0);
    seen.push(await gridLineVertices());
    await toggleGrid();
    await expect.poll(gridLineVertices, { message: 'the grid is back on the 3D view' }).toBe(uploaded);
    seen.push(await gridLineVertices());
    testInfo.annotations.push({ type: 'grid-line-vertices', description: `shown ${seen[0]}, hidden ${seen[1]}, shown again ${seen[2]}` });

    // `Fit all` brings the whole model into view, and it is really drawn there.
    await page.evaluate(() => (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().cameraCallbacks.fitAll?.());
    await page.waitForFunction(() => !(globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().cameraCallbacks.isCameraTweening?.());
    const { width, height } = page.viewportSize()!;
    for (const { screen } of await drawnWalls(page, ids)) {
      expect(screen, 'a wall is on the screen after Fit all').not.toBeNull();
      expect(screen!.x > 0 && screen!.x < width && screen!.y > 0 && screen!.y < height, `wall at ${screen!.x}, ${screen!.y}`).toBe(true);
    }
    await recordViewportWitness(page, gpu, testInfo, 'fit-all');
    expect(errors, 'the renderer refused nothing').toEqual([]);
  });
}

for (const place of MIXED_UNIT_CASES) {
  drawsWhole('a small file', place, [1, 2], {});
  drawsWhole('a streamed file', place, [20, 60], { minBytes: STREAMED_BYTES });
}
// The streaming pre-pass reports an offset at the 50th element, before it has seen that the last 60 belong
// to another project, and corrects it before any worker meshes.
drawsWhole('a streamed file whose second project is recorded last', MIXED_UNIT_CASES[0]!, [20, 60], { lateProject: true, minBytes: STREAMED_BYTES });
