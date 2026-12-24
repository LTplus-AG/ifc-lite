/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model added while the first one is still loading lands where it lands when added afterwards.
 *
 * Both files are generated: many doors that share one shape, at survey-size coordinates without a
 * georeference. Such geometry is GPU-instanced and cannot be moved into another frame once meshed,
 * so the added model has to be meshed against the first one's offset, which the first one only
 * knows once its pre-pass reports it.
 *
 * The first load is held at exactly that report: its pre-pass worker's messages are kept back until
 * the test lets them through. By then the viewer shows a preview made from the start of the file, whose
 * offset is another one: it comes from fewer elements than the final one. No step waits for a fixed time. Positions are read from the scene the
 * renderer draws, not from the store.
 *
 * Another case adds a model from the local cache, stored beside one model and then added to another (#14592).
 * The last one adds two models at the same time to an open one that has no offset for them (#14647).
 */

import { writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

type Point = readonly [number, number, number]; // IFC metres, Z-up
const SITE: Point = [2_600_000, 1_200_000, 400];
const NEIGHBOUR: Point = [2_600_500, 1_199_700, 410]; // 500 m east, 300 m south, 10 m up
/** Enough to pass 2 MiB: smaller files are meshed without the worker pool, which is what instances. */
const DOORS = 7500;
/** Doors before a gap longer than what the preview reads. The final offset is the median of the first 50, the preview's of these. */
const PREVIEWED_DOORS = 20, GAP_BYTES = 2 * 1024 * 1024;
/** The smallest file the viewer caches, with room to spare. */
const CACHED_BYTES = 10.5 * 1024 * 1024;
const LOAD_TIMEOUT_MS = 120_000;

interface SceneOwner { instance: boolean; flat: unknown[] | null; corners: number[] }
interface Model { id: string; name: string; idOffset: number; loadState?: string; loadPath?: string; geometryResult: { meshes: unknown[]; coordinateInfo?: { wasmRtcOffset?: { x: number; y: number; z: number } } } | null }
interface Held { held: boolean; release(through: 'frame' | 'all'): void }
type ViewerWindow = typeof globalThis & {
  __ifc_lite_viewer_store__?: { getState(): { loading: boolean; geometryStreamingActive: boolean; loadingFileName: string | null; models: Map<string, Model> } };
  __ifc_lite_scene_owner__?: (globalId: number) => SceneOwner;
  __heldPrimary?: Held;
};

/**
 * Doors that all map one box, on a 100-wide grid from `at`, with a gap after the first ones. Returns the first and last door's id.
 * `cached` also adds a wall that is drawn flat (a model without any is never stored) and blank lines up to the cached size.
 */
function doorsAt(at: Point, name: string, cached: boolean, count = DOORS): { text: string; first: number; last: number } {
  const lines = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    `FILE_NAME('${name}.ifc','2026-12-22T00:00:00',(''),(''),'','','');`, "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    '#1=IFCCARTESIANPOINT((0.,0.,0.));', '#2=IFCAXIS2PLACEMENT3D(#1,$,$);', '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#4=IFCUNITASSIGNMENT((#3));', "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#2,$);",
    '#6=IFCCARTESIANPOINT((0.,0.));', '#7=IFCAXIS2PLACEMENT2D(#6,$);', '#8=IFCRECTANGLEPROFILEDEF(.AREA.,$,#7,0.9,2.1);',
    '#9=IFCDIRECTION((0.,0.,1.));', '#11=IFCEXTRUDEDAREASOLID(#8,#2,#9,0.05);',
    "#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#11));", '#16=IFCREPRESENTATIONMAP(#2,#13);',
    '#17=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);', '#18=IFCLOCALPLACEMENT($,#2);',
    "#19=IFCSITE('0000000000000000000001',$,'Site',$,$,#18,$,$,.ELEMENT.,$,$,$,$,$);", '#20=IFCLOCALPLACEMENT(#18,#2);',
    "#21=IFCBUILDING('0000000000000000000002',$,'Building',$,$,#20,$,$,.ELEMENT.,$,$,$);", '#22=IFCLOCALPLACEMENT(#20,#2);',
    "#23=IFCBUILDINGSTOREY('0000000000000000000003',$,'Storey',$,$,#22,$,$,.ELEMENT.,0.);",
    `#24=IFCPROJECT('0000000000000000000004',$,'${name}',$,$,$,$,(#5),#4);`,
  ];
  const doors: number[] = [];
  let id = 25;
  for (let i = 0; i < count; i++, id += 7) {
    if (i === PREVIEWED_DOORS) lines.push('\n'.repeat(GAP_BYTES));
    const x = at[0] + (i % 100) * 1.5, y = at[1] + Math.floor(i / 100) * 2.5;
    lines.push(`#${id}=IFCMAPPEDITEM(#16,#17);`, `#${id + 1}=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#${id}));`,
      `#${id + 2}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 1}));`, `#${id + 3}=IFCCARTESIANPOINT((${x.toFixed(1)},${y.toFixed(1)},${at[2].toFixed(1)}));`,
      `#${id + 4}=IFCAXIS2PLACEMENT3D(#${id + 3},$,$);`, `#${id + 5}=IFCLOCALPLACEMENT(#22,#${id + 4});`,
      `#${id + 6}=IFCDOOR('1${i.toString(36).padStart(21, '0')}',$,'Door_${i}',$,$,#${id + 5},#${id + 2},$,2.1,0.9,$,$,$);`);
    doors.push(id + 6);
  }
  const products = [...doors];
  if (cached) {
    lines.push(`#${id}=IFCEXTRUDEDAREASOLID(#8,#2,#9,3.);`, `#${id + 1}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#${id}));`,
      `#${id + 2}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 1}));`, `#${id + 3}=IFCCARTESIANPOINT((${at[0].toFixed(1)},${(at[1] - 5).toFixed(1)},${at[2].toFixed(1)}));`,
      `#${id + 4}=IFCAXIS2PLACEMENT3D(#${id + 3},$,$);`, `#${id + 5}=IFCLOCALPLACEMENT(#22,#${id + 4});`,
      `#${id + 6}=IFCWALL('2000000000000000000001',$,'Wall',$,$,#${id + 5},#${id + 2},$,$);`);
    products.push(id + 6);
    id += 7;
  }
  lines.push(`#${id}=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#24,(#19));`,
    `#${id + 1}=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#19,(#21));`,
    `#${id + 2}=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#21,(#23));`,
    `#${id + 3}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000008',$,$,$,(${products.map((product) => `#${product}`).join(',')}),#23);`,
    'ENDSEC;', 'END-ISO-10303-21;', '');
  if (cached) lines.splice(-3, 0, '\n'.repeat(Math.max(0, CACHED_BYTES - lines.join('\n').length)));
  return { text: lines.join('\n'), first: doors[0], last: doors[count - 1] };
}

function writeModel(testInfo: TestInfo, name: string, at: Point, cached = false) {
  const { text, first, last } = doorsAt(at, name, cached);
  expect(Buffer.byteLength(text), 'large enough for the worker pool').toBeGreaterThan(2 * 1024 * 1024);
  const path = testInfo.outputPath(`${name}.ifc`);
  writeFileSync(path, text);
  return { path, first, last };
}

/**
 * Keeps back the messages of the first worker that reports a frame (the pre-pass `meta` event), that
 * report included, until released: first only the report, then everything after it.
 */
function holdFirstFrame(): void {
  const RealWorker = globalThis.Worker;
  let owner: Worker | null = null;
  let open: 'none' | 'frame' | 'all' = 'none';
  const kept: MessageEvent[] = [];
  const passing = new WeakSet<Event>();
  const pass = (count: number) => {
    for (const { data } of kept.splice(0, count)) {
      const event = new MessageEvent('message', { data });
      passing.add(event);
      owner!.dispatchEvent(event);
    }
  };
  (globalThis as ViewerWindow).__heldPrimary = {
    get held() { return owner !== null; },
    release(through) { open = through; pass(through === 'frame' ? 1 : kept.length); },
  };
  globalThis.Worker = class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      // Registered before anyone else can listen, so stopping the event here keeps it from all of them.
      this.addEventListener('message', (event) => {
        if (passing.has(event) || open === 'all') return;
        const data = event.data as { type?: string; event?: { type?: string } } | null;
        owner ??= data?.type === 'prepass-stream' && data.event?.type === 'meta' ? this : null;
        if (owner !== this) return;
        event.stopImmediatePropagation();
        kept.push(event);
      });
    }
  };
}

async function openViewer(page: Page, hold: boolean): Promise<void> {
  if (hold) await page.addInitScript(holdFirstFrame);
  // Both loads run the ordinary pipeline from the start: no snapshot reopen, no worker that meshed the file at the pick.
  await page.goto('/?perf.fastPath=0&perf.opfsCache=0');
  await page.waitForFunction(() => {
    const g = globalThis as ViewerWindow;
    return Boolean(g.__ifc_lite_viewer_store__ && g.__ifc_lite_scene_owner__);
  }, null, { timeout: LOAD_TIMEOUT_MS });
}

/** Every door named here is in the drawn scene and nothing is loading. */
async function settled(page: Page, doors: Record<string, number[]>): Promise<void> {
  await page.waitForFunction((expected) => {
    const g = globalThis as ViewerWindow, state = g.__ifc_lite_viewer_store__!.getState();
    const models = [...state.models.values()];
    return !state.loading && !state.geometryStreamingActive && models.length === Object.keys(expected).length
      && models.every((model) => expected[model.name]?.every((door) => g.__ifc_lite_scene_owner__!(model.idOffset + door).corners.length > 0));
  }, doors, { timeout: LOAD_TIMEOUT_MS });
}

/** The low corner of the named door as drawn (Y-up render frame), and what drew it. */
function drawn(page: Page, name: string, door: number) {
  return page.evaluate(({ name, door }) => {
    const g = globalThis as ViewerWindow;
    const model = [...g.__ifc_lite_viewer_store__!.getState().models.values()].find((entry) => entry.name === name)!;
    const owner = g.__ifc_lite_scene_owner__!(model.idOffset + door);
    const low = [0, 1, 2].map((axis) => Math.min(...owner.corners.filter((_, index) => index % 3 === axis)));
    return { low, loadPath: model.loadPath, instanced: owner.instance, flat: owner.flat?.length ?? 0, flatInModel: model.geometryResult?.meshes.length ?? 0,
      offset: model.geometryResult?.coordinateInfo?.wasmRtcOffset ?? null };
  }, { name, door });
}

for (const order of ['after the first one', 'while the first one is still loading'] as const) {
  test(`an instanced model added ${order} is drawn at its distance in the world`, async ({ page }, testInfo) => {
    const parallel = order !== 'after the first one';
    const primary = writeModel(testInfo, 'primary', SITE), added = writeModel(testInfo, 'added', NEIGHBOUR);
    const doors = { 'primary.ifc': [primary.first, primary.last], 'added.ifc': [added.first, added.last] };
    await openViewer(page, parallel);
    await page.locator('#file-input-open').setInputFiles(primary.path);
    if (parallel) {
      await page.waitForFunction(() => (globalThis as ViewerWindow).__heldPrimary!.held, null, { timeout: LOAD_TIMEOUT_MS });
      await page.waitForFunction(() => {
        const [model] = (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().models.values();
        return Boolean(model?.geometryResult?.coordinateInfo?.wasmRtcOffset);
      }, null, { timeout: LOAD_TIMEOUT_MS });
      const added$ = page.waitForEvent('console', { predicate: (message) => message.text().startsWith('[useIfc] Stream complete for added.ifc'), timeout: LOAD_TIMEOUT_MS });
      await page.locator('#file-input-add').setInputFiles(added.path);
      await page.waitForFunction(() => (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().loadingFileName === 'added.ifc', null, { timeout: LOAD_TIMEOUT_MS });
      const first = () => page.evaluate(() => {
        const [model] = (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().models.values();
        return { name: model.name, loadState: model.loadState, frame: model.geometryResult?.coordinateInfo?.wasmRtcOffset ?? null };
      });
      const preview = await first();
      expect(preview, 'the add started while the first model showed its preview').toMatchObject({ name: 'primary.ifc', loadState: 'streaming-geometry' });
      await page.evaluate(() => (globalThis as ViewerWindow).__heldPrimary!.release('frame'));
      await added$; // meshed whole while the first model, its frame aside, is still held
      expect(await first()).toMatchObject({ name: 'primary.ifc', loadState: 'streaming-geometry' });
      await page.evaluate(() => (globalThis as ViewerWindow).__heldPrimary!.release('all'));
      await settled(page, doors);
      expect((await drawn(page, 'primary.ifc', primary.first)).offset, 'the preview had another offset').not.toEqual(preview.frame);
    } else {
      await settled(page, { 'primary.ifc': doors['primary.ifc'] });
      await page.locator('#file-input-add').setInputFiles(added.path);
    }
    await settled(page, doors);

    for (const which of ['first', 'last'] as const) {
      const a = await drawn(page, 'primary.ifc', primary[which]), b = await drawn(page, 'added.ifc', added[which]);
      for (const door of [a, b]) expect(door, 'drawn by the instanced pipeline only').toMatchObject({ instanced: true, flat: 0, flatInModel: 0 });
      expect(a.offset, 'the first model is meshed against an offset').not.toBeNull();
      const apart = b.low.map((value, axis) => value - a.low[axis]);
      // East 500, up 10, south 300, in the renderer's Y-up axes.
      for (const [axis, metres] of [500, 10, 300].entries()) expect(apart[axis], `${which} door, axis ${axis}: ${apart.join(', ')}`).toBeCloseTo(metres, 2);
    }
  });
}

test('an instanced model from the cache, stored beside another first model, is drawn at its distance in the world', async ({ page }, testInfo) => {
  const elsewhere: Point = [SITE[0] - 700, SITE[1] + 200, SITE[2] - 5];
  const before = writeModel(testInfo, 'before', SITE), primary = writeModel(testInfo, 'primary', elsewhere), added = writeModel(testInfo, 'added', NEIGHBOUR, true);
  const addTo = async (name: string, first: typeof before) => {
    await openViewer(page, false);
    await page.locator('#file-input-open').setInputFiles(first.path);
    await settled(page, { [name]: [first.first, first.last] });
    await page.locator('#file-input-add').setInputFiles(added.path);
    await settled(page, { [name]: [first.first, first.last], 'added.ifc': [added.first, added.last] });
  };
  const saved = page.waitForEvent('console', { predicate: (message) => message.text().includes('Cache saved successfully'), timeout: LOAD_TIMEOUT_MS * 2 });
  await addTo('before.ifc', before);
  expect((await drawn(page, 'added.ifc', added.first)).loadPath).toBe('wasm');
  await saved; // only this file is large enough to be stored
  await addTo('primary.ifc', primary);

  for (const which of ['first', 'last'] as const) {
    const a = await drawn(page, 'primary.ifc', primary[which]), b = await drawn(page, 'added.ifc', added[which]);
    expect(b, 'served from the cache, drawn by the instanced pipeline only').toMatchObject({ loadPath: 'cache', instanced: true, flat: 0 });
    // East 1200, up 15, south 500, in the renderer's Y-up axes.
    const apart = b.low.map((value, axis) => value - a.low[axis]);
    for (const [axis, metres] of [1200, 15, 500].entries()) expect(apart[axis], `${which} door, axis ${axis}: ${apart.join(', ')}`).toBeCloseTo(metres, 2);
    expect(b.offset, 'moved onto the first model\'s offset').toEqual(a.offset);
  }
});

test('two instanced models added at the same time are drawn at their distance in the world', async ({ page }, testInfo) => {
  const local = doorsAt([0, 0, 0], 'local', false, 10), localPath = testInfo.outputPath('local.ifc'); // small: drawn flat, without an offset
  writeFileSync(localPath, local.text);
  const one = writeModel(testInfo, 'one', SITE), two = writeModel(testInfo, 'two', NEIGHBOUR);
  await openViewer(page, false);
  await page.locator('#file-input-open').setInputFiles(localPath);
  await settled(page, { 'local.ifc': [local.first, local.last] });
  await page.evaluate(holdFirstFrame); // from here: holds the first added model
  await page.locator('#file-input-add').setInputFiles(one.path);
  await page.waitForFunction(() => (globalThis as ViewerWindow).__heldPrimary!.held, null, { timeout: LOAD_TIMEOUT_MS });
  await page.locator('#file-input-add').setInputFiles(two.path);
  await page.waitForFunction(() => (globalThis as ViewerWindow).__ifc_lite_viewer_store__!.getState().loadingFileName === 'two.ifc', null, { timeout: LOAD_TIMEOUT_MS });
  await page.evaluate(() => (globalThis as ViewerWindow).__heldPrimary!.release('all'));
  await settled(page, { 'local.ifc': [local.first, local.last], 'one.ifc': [one.first, one.last], 'two.ifc': [two.first, two.last] });

  for (const which of ['first', 'last'] as const) {
    const a = await drawn(page, 'one.ifc', one[which]), b = await drawn(page, 'two.ifc', two[which]);
    for (const door of [a, b]) expect(door, 'drawn by the instanced pipeline only').toMatchObject({ instanced: true, flat: 0, flatInModel: 0 });
    const apart = b.low.map((value, axis) => value - a.low[axis]);
    // East 500, up 10, south 300, in the renderer's Y-up axes.
    for (const [axis, metres] of [500, 10, 300].entries()) expect(apart[axis], `${which} door, axis ${axis}: ${apart.join(', ')}`).toBeCloseTo(metres, 2);
  }
});
