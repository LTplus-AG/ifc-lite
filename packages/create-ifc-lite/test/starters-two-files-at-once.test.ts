/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The starters' own `main.ts`, with a page that has no screen: a second file is
 * chosen while the first one is loading. Only its parts may be in the scene (#16103).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EngineStore } from '@babylonjs/core';
import * as THREE from 'three';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeHall } from './support/hall.js';
import { installNodeWorkers } from './support/node-worker.js';

const drawn = vi.hoisted(() => ({ scene: undefined as unknown }));

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    render(scene: unknown) { drawn.scene = scene; }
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
const first = new File([makeHall().bytes as BlobPart], 'first.ifc');
const hall = makeHall({ posts: 40, beams: 5, at: { x: -80, y: 60 } });
const second = new File([hall.bytes as BlobPart], 'second.ifc');

let workers: ReturnType<typeof installNodeWorkers>;
let fileInput: EventTarget & { files?: File[] };
let status: { textContent: string };

beforeAll(() => { workers = installNodeWorkers(); });
beforeEach(() => {
  fileInput = new EventTarget();
  status = { textContent: '' };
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

describe.each([
  ['three.js', createThreejsTemplate, readThree],
  ['Babylon.js', createBabylonjsTemplate, readBabylon],
] as const)('%s starter: a second file while the first one is loading', (_name, template, read) => {
  it.each(['right away', 'after the first parts'])('%s', async (moment) => {
    await startPage(template);
    choose(first);
    if (moment === 'after the first parts') await vi.waitFor(() => expect(status.textContent).toMatch(/^Loaded \d+ meshes/), { timeout: 20_000, interval: 1 });
    choose(second);
    await vi.waitFor(() => expect(status.textContent).toMatch(/^second\.ifc — /), { timeout: 20_000 });
    // Long enough for a load that was not stopped to add its parts.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(status.textContent).toBe(`second.ifc — ${hall.places.size} meshes`);
    expect(read()).toEqual([...hall.places].map(([id, place]) => [id, place.triangles]).sort(([a], [b]) => a - b));
  }, 40_000);
});
