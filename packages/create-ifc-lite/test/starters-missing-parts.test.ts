/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The starters' own loading code, run as a user gets it: a refused length unit,
 * shapes the engine skipped, and a graphics card that refuses the upload each
 * have to end with a clear message instead of a picture that silently lacks parts.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeHall } from './support/hall.js';
import { installNodeWorkers } from './support/node-worker.js';

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});

import { createReactTemplate } from '../src/templates/react.js';
import { createServerNativeTemplate } from '../src/templates/server-native.js';
import { createServerTemplate } from '../src/templates/server.js';
import { createThreejsTemplate } from '../src/templates/threejs.js';

interface ModelMeshes {
  createGeometryProcessor(): GeometryProcessor;
  streamModelMeshes(
    geometry: GeometryProcessor,
    bytes: Uint8Array,
    options?: { signal?: AbortSignal; onSkipped?: (count: number) => void; onPartialUnitRefused?: () => void },
  ): AsyncGenerator<MeshData[]>;
  describeSkipped(count: number): string;
  describeMissing(skipped: number, partialUnitRefused: boolean): string;
  uploadMeshes(
    renderer: { addMeshes(meshes: MeshData[], streaming?: boolean): { ok: true } | { ok: false; reason: 'device-lost' } | { ok: false; reason: 'error'; error: unknown } },
    meshes: MeshData[],
  ): void;
}

const packageDir = join(import.meta.dirname, '..');
const projects: string[] = [];
let workers: ReturnType<typeof installNodeWorkers>;

beforeAll(() => { workers = installNodeWorkers(); });
afterAll(async () => {
  await workers.stop();
  for (const dir of projects) rmSync(dir, { recursive: true, force: true });
});

function create(template: (dir: string, name: string) => void): string {
  const dir = mkdtempSync(join(packageDir, 'tmpclaude-starter-'));
  projects.push(dir);
  template(dir, 'starter');
  return dir;
}

async function sourceOf<T>(dir: string, file: string): Promise<T> {
  return (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'src', file)).href)) as T;
}

describe('starters say when parts cannot be shown', () => {
  it.each([
    ['worker pool', false],
    ['small file', true],
  ] as const)('a file whose length unit cannot be used stops with that message: %s (#16246)', async (_path, small) => {
    const dir = create(createThreejsTemplate);
    const { createGeometryProcessor, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const refused = makeHall({ refusedLengthUnit: true, small, ...(small ? { posts: 2, beams: 1 } : {}) });
    try {
      await geometry.init();
      await expect(async () => {
        for await (const _meshes of streamModelMeshes(geometry, refused.bytes)) { /* drain */ }
      }).rejects.toThrow("This file's length unit cannot be used.");
    } finally {
      geometry.dispose();
    }
  });

  it('without Worker, a refused length unit still stops the load', async () => {
    const dir = create(createThreejsTemplate);
    const { createGeometryProcessor, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const refused = makeHall({ refusedLengthUnit: true });
    const hadWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Reflect.deleteProperty(globalThis, 'Worker');
    try {
      await geometry.init();
      await expect(async () => {
        for await (const _meshes of streamModelMeshes(geometry, refused.bytes)) { /* drain */ }
      }).rejects.toThrow("This file's length unit cannot be used.");
    } finally {
      geometry.dispose();
      if (hadWorker) Object.defineProperty(globalThis, 'Worker', hadWorker);
    }
  });

  it.each([
    ['worker pool', false, true],
    ['small file', true, true],
    ['without Worker', false, false],
  ] as const)('when one project has an unusable length unit, other projects are delivered and partial refusal is reported: %s (#16246)', async (_path, small, withWorker) => {
    const dir = create(createThreejsTemplate);
    const { createGeometryProcessor, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const model = makeHall({ posts: 4, beams: 2, extraRefusedProject: true, small });
    const hadWorker = withWorker ? undefined : Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    if (!withWorker) Reflect.deleteProperty(globalThis, 'Worker');
    const delivered: MeshData[] = [];
    let partialCalls = 0;
    try {
      await geometry.init();
      for await (const meshes of streamModelMeshes(geometry, model.bytes, {
        onPartialUnitRefused: () => { partialCalls++; },
      })) {
        delivered.push(...meshes);
      }
    } finally {
      geometry.dispose();
      if (hadWorker) Object.defineProperty(globalThis, 'Worker', hadWorker);
    }
    expect(partialCalls).toBe(1);
    expect(delivered.map((m) => m.expressId).sort((a, b) => a - b))
      .toEqual([...model.places.keys()].sort((a, b) => a - b));
  });

  it('handles a late or repeated partial length-unit refusal and combines it with skipped shapes (#16246)', async () => {
    const dir = create(createReactTemplate);
    const { createGeometryProcessor, describeMissing, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const hall = makeHall({ posts: 2, beams: 1, small: true });
    const real = geometry.processAdaptive.bind(geometry);
    const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (...args) {
      for await (const event of real(...args)) {
        if (event.type === 'batch') {
          yield event;
          // Partial refusal arriving late (after a batch) and repeated.
          yield { type: 'unitRefused', partial: true };
          yield { type: 'unitRefused', partial: true };
        } else if (event.type === 'complete') {
          yield {
            ...event,
            skippedHungElements: {
              expressIds: [hall.ids.get('Floor')!],
              byType: [{ ifcType: 'IFCSLAB', count: 1 }],
            },
          };
        } else {
          yield event;
        }
      }
    };
    geometry.processAdaptive = processAdaptive;
    const delivered: MeshData[] = [];
    let skipped = 0;
    let partialCalls = 0;
    try {
      await geometry.init();
      for await (const meshes of streamModelMeshes(geometry, hall.bytes, {
        onSkipped: (n) => { skipped = n; },
        onPartialUnitRefused: () => { partialCalls++; },
      })) {
        delivered.push(...meshes);
      }
    } finally {
      geometry.dispose();
    }
    expect(delivered.length).toBe(hall.places.size);
    expect(partialCalls).toBe(1);
    expect(skipped).toBe(1);
    expect(describeMissing(0, false)).toBe('');
    expect(describeMissing(0, true)).toBe('parts of the file are missing because their length unit cannot be used');
    expect(describeMissing(2, false)).toBe('2 shapes did not finish and were skipped');
    expect(describeMissing(skipped, partialCalls > 0)).toBe(
      'parts of the file are missing because their length unit cannot be used; 1 shape did not finish and was skipped',
    );
  });

  it.each([
    [1, /1 shape did not finish and was skipped/],
    [2, /2 shapes did not finish and were skipped/],
  ] as const)('shapes the engine skipped are reported without throwing, and the rest is delivered: %s', async (count, wording) => {
    const dir = create(createReactTemplate);
    const { createGeometryProcessor, describeSkipped, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const hall = makeHall();
    const real = geometry.processAdaptive.bind(geometry);
    let hungJobTimeoutMs = 0;
    const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (...args) {
      hungJobTimeoutMs = args[1]?.hungJobTimeoutMs ?? 0;
      for await (const event of real(...args)) {
        if (event.type === 'complete' && hungJobTimeoutMs > 0) {
          yield {
            ...event,
            skippedHungElements: {
              expressIds: [hall.ids.get('Floor')!, hall.ids.get('Beam 1')!].slice(0, count),
              byType: [{ ifcType: 'IFCSLAB', count }],
            },
          };
        } else {
          yield event;
        }
      }
    };
    geometry.processAdaptive = processAdaptive;
    const delivered: MeshData[] = [];
    let skipped = 0;
    try {
      await geometry.init();
      for await (const meshes of streamModelMeshes(geometry, hall.bytes, { onSkipped: (n) => { skipped = n; } })) {
        delivered.push(...meshes);
      }
    } finally {
      geometry.dispose();
    }
    expect(hungJobTimeoutMs).toBeGreaterThan(0);
    expect(delivered.length).toBeGreaterThan(0);
    expect(skipped).toBe(count);
    expect(describeSkipped(skipped)).toMatch(wording);
  });

  it('a graphics card that refuses the upload stops with that reason', async () => {
    const dir = create(createReactTemplate);
    const { uploadMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const mesh = { expressId: 1 } as MeshData;
    expect(() => uploadMeshes({ addMeshes: () => ({ ok: false, reason: 'device-lost' }) }, [mesh]))
      .toThrow(/graphics card refused the upload/);
    expect(() => uploadMeshes({
      addMeshes: () => ({ ok: false, reason: 'error', error: new Error('out of memory') }),
    }, [mesh])).toThrow(/out of memory/);
    expect(() => uploadMeshes({ addMeshes: () => ({ ok: true }) }, [mesh])).not.toThrow();
  });

  it('the generated React App checks the upload, passes a signal, and guards a second drop', () => {
    const dir = create(createReactTemplate);
    const app = readFileSync(join(dir, 'src/App.tsx'), 'utf8');
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toContain('uploadMeshes(renderer, meshes)');
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toMatch(/streamModelMeshes\(processor, bytes, \{\s*signal: controller\.signal,\s*onSkipped:/);
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toContain('onPartialUnitRefused:');
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toContain('describeMissing(skipped, partialUnitRefused)');
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toContain('busyRef.current');
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).toMatch(/cancelled = true;\s+loadIdRef\.current \+= 1;\s+abortRef\.current\?\.abort\(\);/);
    // @source-text-assertion-ok create-ifc-lite has no React dependency, so the generated App cannot be mounted here
    expect(app).not.toContain('renderer.addMeshes(meshes, true)');
  });
});

describe('the server README drawing example', () => {
  const dir = mkdtempSync(join(packageDir, 'tmpclaude-starter-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const asSent = (m: MeshData) => ({
    express_id: m.expressId, ifc_type: m.ifcType, geometry_class: m.geometryClass, origin: m.origin,
    positions: m.positions, normals: m.normals, indices: m.indices, color: m.color,
  });

  async function runExample(addMeshes: (batch: MeshData[], streaming?: boolean) => unknown): Promise<void> {
    createServerTemplate(dir, 'demo-server');
    const blocks = [...readFileSync(join(dir, 'README.md'), 'utf8').matchAll(/```typescript\n(.*?)```/gs)].map((m) => m[1]);
    // @source-text-assertion-ok finds the example in the scaffolder's emitted README in order to run it
    const lines = blocks.find((block) => block.includes('parseParquetStream('))!.split('\n');
    // @source-text-assertion-ok moves the example's imports to the top of the file that runs it
    const isImport = (line: string) => line.startsWith('import ');
    writeFileSync(join(dir, 'example.ts'), [
      ...lines.filter(isImport),
      'export async function run(client: any, renderer: any, ifcBuffer: any) {',
      ...lines.filter((line) => !isImport(line)),
      '}',
    ].join('\n'));
    const { run } = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'example.ts')).href);

    const hall = makeHall();
    const geometry = new GeometryProcessor({ enableInstancing: false });
    await geometry.init();
    const { meshes } = await geometry.process(hall.bytes);
    geometry.dispose();
    await run(
      { parseParquetStream: async (_file: unknown, onBatch: (batch: unknown) => void) => onBatch({ meshes: meshes.map(asSent) }) },
      { addMeshes },
      hall.bytes,
    );
  }

  it('stops with a message when the graphics card refuses the upload', async () => {
    await expect(runExample(() => ({ ok: false, reason: 'device-lost' }))).rejects.toThrow(/graphics card refused the upload/);
  });
});

describe('server starter READMEs', () => {
  it('drop the unmeasured size claim and say which starter is for a local trial', () => {
    const docker = mkdtempSync(join(tmpdir(), 'ifclite-server-'));
    const native = mkdtempSync(join(tmpdir(), 'ifclite-native-'));
    try {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      createServerTemplate(docker, 'demo-server');
      createServerNativeTemplate(native, 'demo-native');
      const dockerReadme = readFileSync(join(docker, 'README.md'), 'utf8');
      const nativeReadme = readFileSync(join(native, 'README.md'), 'utf8');
      const dockerExample = readFileSync(join(docker, 'src/example.ts'), 'utf8');
      const nativeExample = readFileSync(join(native, 'src/example.ts'), 'utf8');
      // @source-text-assertion-ok the README and example log are the scaffolder's emitted output
      expect(dockerReadme).not.toMatch(/15x smaller/);
      // @source-text-assertion-ok the README and example log are the scaffolder's emitted output
      expect(nativeReadme).not.toMatch(/15x smaller/);
      // @source-text-assertion-ok the README and example log are the scaffolder's emitted output
      expect(dockerExample).not.toMatch(/15x smaller/);
      // @source-text-assertion-ok the README and example log are the scaffolder's emitted output
      expect(nativeExample).not.toMatch(/15x smaller/);
      // @source-text-assertion-ok the README is the scaffolder's emitted output
      expect(dockerReadme).toMatch(/production and containerized deployments/);
      // @source-text-assertion-ok the README is the scaffolder's emitted output
      expect(dockerReadme).toMatch(/local trial without Docker/);
      // @source-text-assertion-ok the README is the scaffolder's emitted output
      expect(nativeReadme).toMatch(/local trials/);
      // @source-text-assertion-ok the README is the scaffolder's emitted output
      expect(nativeReadme).toMatch(/production and containerized deployments/);
    } finally {
      vi.restoreAllMocks();
      rmSync(docker, { recursive: true, force: true });
      rmSync(native, { recursive: true, force: true });
    }
  });
});
