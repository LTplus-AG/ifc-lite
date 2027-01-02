/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The starters' own `main.ts`, with a page that has no screen (#16103):
 * - A second file is chosen while the first one is loading. Only its parts may be in the scene.
 * - A file without drawable parts leaves the camera alone, and the next file is visible.
 * - A refused length unit, and shapes the engine skipped, show a message instead of a silent gap.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EngineStore, type ArcRotateCamera } from '@babylonjs/core';
import * as THREE from 'three';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeHall } from './support/hall.js';
import { installNodeWorkers } from './support/node-worker.js';

const drawn = vi.hoisted(() => ({ scene: undefined as unknown, camera: undefined as unknown }));
/** When set, the next complete event reports these skipped shapes. */
const skip = vi.hoisted(() => ({
  report: undefined as undefined | { expressIds: number[]; byType: Array<{ ifcType: string; count: number }> },
  hungJobTimeoutMs: 0,
}));

/**
 * How many steps of a load are running: start the engine, read the file, stream.
 * The next step begins as soon as one ends, and a step counts a moment longer.
 * So zero means that every load has ended.
 */
const loads = vi.hoisted(() => ({
  running: 0,
  begin() { this.running++; },
  end() { setTimeout(() => { this.running--; }); },
}));

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});
vi.mock('@ifc-lite/geometry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/geometry')>();
  return {
    ...actual,
    GeometryProcessor: class extends actual.GeometryProcessor {
      override async init() {
        loads.begin();
        try { await super.init(); } finally { loads.end(); }
      }
      override async *processAdaptive(...args: Parameters<InstanceType<typeof actual.GeometryProcessor>['processAdaptive']>) {
        loads.begin();
        try {
          skip.hungJobTimeoutMs = args[1]?.hungJobTimeoutMs ?? 0;
          for await (const event of super.processAdaptive(...args)) {
            // The engine skips hung shapes only when recovery was requested.
            if (skip.report && event.type === 'complete' && skip.hungJobTimeoutMs > 0) {
              yield { ...event, skippedHungElements: skip.report };
            } else yield event;
          }
        } finally { loads.end(); }
      }
    },
  };
});
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    render(scene: unknown, camera: unknown) { Object.assign(drawn, { scene, camera }); }
  },
}));
vi.mock('three/addons/controls/OrbitControls.js', async () => {
  const { Vector3 } = await vi.importActual<typeof import('three')>('three');
  return { OrbitControls: class { target = new Vector3(); update() {} } };
});
vi.mock('@babylonjs/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@babylonjs/core')>();
  return {
    ...actual,
    Engine: class extends actual.NullEngine { override runRenderLoop() {} },
    ArcRotateCamera: class extends actual.ArcRotateCamera { override attachControl() {} },
  };
});

import { createBabylonjsTemplate } from '../src/templates/babylonjs.js';
import { createThreejsTemplate } from '../src/templates/threejs.js';

const packageDir = join(import.meta.dirname, '..');
const projects: string[] = [];
const hall = makeHall({ posts: 40, beams: 5, at: { x: -80, y: 60 } });

class TestFile extends File {
  override async arrayBuffer(): Promise<ArrayBuffer> {
    loads.begin();
    try { return await super.arrayBuffer(); } finally { loads.end(); }
  }
}
const first = new TestFile([makeHall().bytes as BlobPart], 'first.ifc');
const second = new TestFile([hall.bytes as BlobPart], 'second.ifc');
const empty = new TestFile([makeHall({ nothingBuilt: true }).bytes as BlobPart], 'empty.ifc');
const refused = new TestFile([makeHall({ refusedLengthUnit: true }).bytes as BlobPart], 'refused.ifc');
const smallRefused = new TestFile([makeHall({ refusedLengthUnit: true, small: true, posts: 2, beams: 1 }).bytes as BlobPart], 'small-refused.ifc');
const partialHall = makeHall({ posts: 40, beams: 5, at: { x: -80, y: 60 }, extraRefusedProject: true });
const smallPartialHall = makeHall({ posts: 2, beams: 1, at: { x: -80, y: 60 }, small: true, extraRefusedProject: true });
const partialFile = new TestFile([partialHall.bytes as BlobPart], 'partial.ifc');
const smallPartialFile = new TestFile([smallPartialHall.bytes as BlobPart], 'small-partial.ifc');
const partialEmpty = new TestFile([makeHall({ nothingBuilt: true, extraRefusedProject: true, small: true }).bytes as BlobPart], 'partial-empty.ifc');

let workers: ReturnType<typeof installNodeWorkers>;
let fileInput: EventTarget & { files?: File[] };
let status: { textContent: string };
/** Called inside the page's own code, at the moment it writes its status. */
let onStatus: (text: string) => void;

beforeAll(() => { workers = installNodeWorkers(); });
beforeEach(() => {
  skip.report = undefined;
  skip.hungJobTimeoutMs = 0;
  fileInput = new EventTarget();
  onStatus = () => {};
  let text = '';
  status = {
    get textContent() { return text; },
    set textContent(value) { text = value; onStatus(value); },
  };
  const page: Record<string, unknown> = { 'file-input': fileInput, status, viewer: { parentElement: { clientWidth: 200, clientHeight: 100 } } };
  vi.stubGlobal('document', { getElementById: (id: string) => page[id] });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('requestAnimationFrame', () => 0);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await workers.stop();
  for (const dir of projects) rmSync(dir, { recursive: true, force: true });
});

async function startPage(template: (dir: string, name: string) => void): Promise<void> {
  // Inside this package, so that the imports of the project find the installed libraries.
  const dir = mkdtempSync(join(packageDir, 'tmpclaude-starter-'));
  projects.push(dir);
  template(dir, 'starter');
  await import(/* @vite-ignore */ pathToFileURL(join(dir, 'src', 'main.ts')).href);
}

function choose(file: File): void {
  fileInput.files = [file];
  fileInput.dispatchEvent(new Event('change'));
}

/** Every load has ended, also one that should have been stopped or failed. */
async function allLoaded(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve)); // the load has begun
  await vi.waitFor(() => {
    expect(loads.running).toBe(0);
    expect(status.textContent).toMatch(/ — |^Error:/);
  }, { timeout: 20_000 });
}

/** Express id and triangles of every mesh in the scene, sorted by id. */
type Shown = Array<[number, number]>;
const readThree = (): Shown => {
  const shown: Shown = [];
  (drawn.scene as THREE.Scene).traverse((object) => {
    if (object instanceof THREE.Mesh) shown.push([object.userData.expressId, object.geometry.getIndex()!.count / 3]);
  });
  return shown.sort(([a], [b]) => a - b);
};
const readBabylon = (): Shown => EngineStore.LastCreatedScene!.meshes
  .map((mesh): [number, number] => [mesh.metadata.expressId, mesh.getTotalIndices() / 3])
  .sort(([a], [b]) => a - b);

const shownFor = (model: ReturnType<typeof makeHall>): Shown =>
  [...model.places].map(([id, place]): [number, number] => [id, place.triangles]).sort(([a], [b]) => a - b);
const placesShown: Shown = shownFor(hall);

/** Where the camera stands, how far it sees, and what it makes of that. */
const threeCamera = (): number[] => {
  const camera = drawn.camera as THREE.PerspectiveCamera;
  return [...camera.position.toArray(), camera.near, camera.far, ...camera.projectionMatrix.elements];
};
const babylonCamera = (): number[] => {
  const camera = EngineStore.LastCreatedScene!.activeCamera as ArcRotateCamera;
  return [...camera.target.asArray(), camera.alpha, camera.beta, camera.radius, camera.minZ, camera.maxZ, ...camera.getViewMatrix(true).asArray()];
};

describe.each([
  ['three.js', createThreejsTemplate, readThree, threeCamera],
  ['Babylon.js', createBabylonjsTemplate, readBabylon, babylonCamera],
] as const)('%s starter', (_name, template, read, camera) => {
  it.each(['right away', 'after the first parts'])('a second file while the first one is loading: %s', async (moment) => {
    await startPage(template);
    let chosen = false;
    const chooseSecond = () => { if (!chosen) { chosen = true; choose(second); } };
    if (moment === 'after the first parts') onStatus = (text) => { if (/^Loaded \d+ meshes/.test(text)) chooseSecond(); };
    choose(first);
    if (moment === 'right away') chooseSecond();
    await allLoaded();
    expect(chosen, 'the first file has to deliver parts').toBe(true);
    expect(status.textContent).toBe(`second.ifc — ${hall.places.size} meshes`);
    expect(read()).toEqual(placesShown);
  }, 40_000);

  it('a file without drawable parts leaves the camera alone, and the next file is visible', async () => {
    await startPage(template);
    choose(second);
    await allLoaded();
    const fitted = camera();

    await startPage(template);
    const start = camera();
    choose(empty);
    await allLoaded();
    expect(camera()).toEqual(start);
    expect(read()).toEqual([]);
    expect(status.textContent).toBe('empty.ifc — no drawable parts. An unsupported length unit can also leave nothing to show.');

    choose(second);
    await allLoaded();
    expect(read()).toEqual(placesShown);
    expect(camera()).toEqual(fitted);
    expect(fitted).not.toEqual(start);
    expect(fitted.every(Number.isFinite)).toBe(true);
  }, 40_000);

  it.each([
    ['worker pool', refused],
    ['small file', smallRefused],
  ] as const)('a file whose length unit cannot be used says so, and does not call it empty: %s (#16246)', async (_path, file) => {
    await startPage(template);
    const start = camera();
    choose(file);
    await allLoaded();
    expect(status.textContent).toBe("Error: This file's length unit cannot be used.");
    expect(camera()).toEqual(start);
    expect(read()).toEqual([]);
  }, 40_000);

  it.each([
    ['worker pool', partialFile, partialHall],
    ['small file', smallPartialFile, smallPartialHall],
  ] as const)('when one project has an unusable length unit, other projects stay visible and the camera fits them: %s (#16246)', async (_path, file, expected) => {
    await startPage(template);
    const start = camera();
    choose(file);
    await allLoaded();
    expect(read()).toEqual(shownFor(expected));
    expect(camera()).not.toEqual(start);
    expect(camera().every(Number.isFinite)).toBe(true);
    expect(status.textContent).toBe(
      `${file.name} — ${expected.places.size} meshes (parts of the file are missing because their length unit cannot be used)`,
    );
  }, 40_000);

  it('combines a partial length-unit refusal with skipped shapes (#16246)', async () => {
    // Express id outside `partialHall.places` so the skipped shape is not also asserted as drawn.
    skip.report = { expressIds: [999_999], byType: [{ ifcType: 'IFCSLAB', count: 1 }] };
    await startPage(template);
    const start = camera();
    choose(partialFile);
    await allLoaded();
    expect(skip.hungJobTimeoutMs).toBeGreaterThan(0);
    expect(read()).toEqual(shownFor(partialHall));
    expect(camera()).not.toEqual(start);
    expect(camera().every(Number.isFinite)).toBe(true);
    expect(status.textContent).toBe(
      `partial.ifc — ${partialHall.places.size} meshes (parts of the file are missing because their length unit cannot be used; 1 shape did not finish and was skipped)`,
    );
  }, 40_000);

  it('when nothing is left after a partial length-unit refusal, the status says so and the camera stays (#16246)', async () => {
    await startPage(template);
    const start = camera();
    choose(partialEmpty);
    await allLoaded();
    expect(camera()).toEqual(start);
    expect(read()).toEqual([]);
    expect(status.textContent).toBe(
      'partial-empty.ifc — parts of the file are missing because their length unit cannot be used; nothing left to show',
    );
  }, 40_000);

  it.each([
    [1, '1 shape did not finish and was skipped'],
    [2, '2 shapes did not finish and were skipped'],
  ] as const)('skipped shapes stay on screen, the camera is fitted, and the message uses the right number: %s', async (count, wording) => {
    skip.report = {
      expressIds: [hall.ids.get('Floor')!, hall.ids.get('Beam 1')!].slice(0, count),
      byType: [{ ifcType: 'IFCSLAB', count }],
    };
    await startPage(template);
    const start = camera();
    choose(second);
    await allLoaded();
    expect(skip.hungJobTimeoutMs).toBeGreaterThan(0);
    expect(read().length).toBeGreaterThan(0);
    expect(camera()).not.toEqual(start);
    expect(camera().every(Number.isFinite)).toBe(true);
    expect(status.textContent).toBe(`second.ifc — ${hall.places.size} meshes (${wording})`);
  }, 40_000);

  it('when every shape was skipped, the status says nothing is left and the camera stays', async () => {
    skip.report = { expressIds: [1], byType: [{ ifcType: 'IFCSLAB', count: 1 }] };
    await startPage(template);
    const start = camera();
    choose(empty);
    await allLoaded();
    expect(skip.hungJobTimeoutMs).toBeGreaterThan(0);
    expect(camera()).toEqual(start);
    expect(read()).toEqual([]);
    expect(status.textContent).toBe('empty.ifc — 1 shape did not finish and was skipped; nothing left to show');
  }, 40_000);
});
