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

type GpuUploadOutcome =
  | { ok: true }
  | { ok: false; reason: 'device-lost' }
  | { ok: false; reason: 'error'; error: unknown };

type ModelRenderer = {
  addMeshes(meshes: MeshData[], streaming?: boolean): GpuUploadOutcome;
  fitToView(): void;
};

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
    renderer: { addMeshes(meshes: MeshData[], streaming?: boolean): GpuUploadOutcome },
    meshes: MeshData[],
  ): void;
  createModelLoader<V extends { renderer: ModelRenderer; destroy(): void }>(options: {
    getProcessor(): GeometryProcessor | null;
    createViewer(): Promise<V>;
    onStatus(status: string): void;
    onBusy(busy: boolean): void;
  }): {
    loadFile(file: File): Promise<void>;
    abort(): void;
    setViewer(next: V | null): void;
  };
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
    let hungJobTimeoutMs = 0;
    const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (...args) {
      hungJobTimeoutMs = args[1]?.hungJobTimeoutMs ?? 0;
      for await (const event of real(...args)) {
        if (event.type === 'batch') {
          yield event;
          // Partial refusal arriving late (after a batch) and repeated.
          yield { type: 'unitRefused', partial: true };
          yield { type: 'unitRefused', partial: true };
        } else if (event.type === 'complete' && hungJobTimeoutMs > 0) {
          yield {
            ...event,
            skippedHungElements: {
              expressIds: [999_999],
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
    expect(hungJobTimeoutMs).toBeGreaterThan(0);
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

  it('does not run completion callbacks if aborted while suspended on type-library geometry (#16246)', async () => {
    const dir = create(createThreejsTemplate);
    const { createGeometryProcessor, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    const geometry = createGeometryProcessor();
    const typeMesh: MeshData = {
      expressId: 1,
      ifcType: 'IfcColumnType',
      geometryClass: 1,
      positions: new Float32Array(),
      normals: new Float32Array(),
      indices: new Uint32Array(),
      color: [1, 1, 1, 1],
    };
    const emptyBounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
    const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (_bytes, options) {
      yield { type: 'unitRefused', partial: true };
      yield { type: 'batch', meshes: [typeMesh], totalSoFar: 1 };
      yield {
        type: 'complete',
        totalMeshes: 1,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: emptyBounds,
          shiftedBounds: emptyBounds,
          hasLargeCoordinates: false,
        },
        ...(options?.hungJobTimeoutMs ? { skippedHungElements: { expressIds: [999_999], byType: [{ ifcType: 'IFCWALL', count: 1 }] } } : {}),
      };
    };
    geometry.processAdaptive = processAdaptive;
    const controller = new AbortController();
    let skipped = 0;
    let partialCalls = 0;
    try {
      const stream = streamModelMeshes(geometry, new Uint8Array(), {
        signal: controller.signal,
        onSkipped: (n) => { skipped = n; },
        onPartialUnitRefused: () => { partialCalls++; },
      });
      const first = await stream.next();
      expect(first.done).toBe(false);
      expect(first.value).toEqual([typeMesh]);
      controller.abort();
      const second = await stream.next();
      expect(second.done).toBe(true);
      expect(skipped).toBe(0);
      expect(partialCalls).toBe(0);
    } finally {
      geometry.dispose();
    }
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

  it('React starter loader reports partial refusals, skipped shapes, nothing left, and GPU upload refusal (#16246)', async () => {
    const dir = create(createReactTemplate);
    const { createGeometryProcessor, createModelLoader } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    expect(typeof createModelLoader).toBe('function');
    const geometry = createGeometryProcessor();
    const real = geometry.processAdaptive.bind(geometry);
    let skipReport: undefined | { expressIds: number[]; byType: Array<{ ifcType: string; count: number }> };
    let hungJobTimeoutMs = 0;
    const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (...args) {
      hungJobTimeoutMs = args[1]?.hungJobTimeoutMs ?? 0;
      for await (const event of real(...args)) {
        if (skipReport && event.type === 'complete' && hungJobTimeoutMs > 0) {
          yield { ...event, skippedHungElements: skipReport };
        } else {
          yield event;
        }
      }
    };
    geometry.processAdaptive = processAdaptive;

    let uploadOutcome: GpuUploadOutcome = { ok: true };
    const uploaded: MeshData[] = [];
    const statuses: string[] = [];
    const busyLog: boolean[] = [];
    let fitCalls = 0;
    let destroyCalls = 0;

    const loader = createModelLoader({
      getProcessor: () => geometry,
      createViewer: async () => ({
        renderer: {
          addMeshes: (meshes) => {
            if (uploadOutcome.ok) uploaded.push(...meshes);
            return uploadOutcome;
          },
          fitToView: () => { fitCalls++; },
        },
        destroy: () => { destroyCalls++; },
      }),
      onStatus: (text) => { statuses.push(text); },
      onBusy: (value) => { busyLog.push(value); },
    });

    const partial = makeHall({ posts: 2, beams: 1, small: true, extraRefusedProject: true });
    const partialEmpty = makeHall({ nothingBuilt: true, small: true, extraRefusedProject: true });
    try {
      await geometry.init();

      // Partial length-unit refusal: valid project uploaded, camera fitted, plain-words status.
      await loader.loadFile(new File([partial.bytes as BlobPart], 'partial.ifc'));
      expect(uploaded.map((m) => m.expressId).sort((a, b) => a - b))
        .toEqual([...partial.places.keys()].sort((a, b) => a - b));
      expect(fitCalls).toBe(1);
      expect(statuses.at(-1)).toBe(
        `partial.ifc loaded with ${partial.places.size} meshes (parts of the file are missing because their length unit cannot be used).`,
      );
      expect(busyLog.slice(-2)).toEqual([true, false]);

      // Combined partial refusal and skipped shapes (injected only when hungJobTimeoutMs was passed).
      uploaded.length = 0;
      skipReport = { expressIds: [999_999], byType: [{ ifcType: 'IFCSLAB', count: 1 }] };
      await loader.loadFile(new File([partial.bytes as BlobPart], 'partial.ifc'));
      expect(hungJobTimeoutMs).toBeGreaterThan(0);
      expect(uploaded.length).toBe(partial.places.size);
      expect(fitCalls).toBe(2);
      expect(destroyCalls).toBe(1);
      expect(statuses.at(-1)).toBe(
        `partial.ifc loaded with ${partial.places.size} meshes (parts of the file are missing because their length unit cannot be used; 1 shape did not finish and was skipped).`,
      );

      // Nothing left after partial refusal: status says so, fitToView is not called.
      skipReport = undefined;
      uploaded.length = 0;
      await loader.loadFile(new File([partialEmpty.bytes as BlobPart], 'partial-empty.ifc'));
      expect(uploaded).toEqual([]);
      expect(fitCalls).toBe(2);
      expect(statuses.at(-1)).toBe(
        'partial-empty.ifc: parts of the file are missing because their length unit cannot be used; nothing left to show.',
      );

      // Graphics card refuses upload: stops with message, fitToView is not called, busy resets.
      uploadOutcome = { ok: false, reason: 'device-lost' };
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await loader.loadFile(new File([partial.bytes as BlobPart], 'partial.ifc'));
      } finally {
        errSpy.mockRestore();
      }
      expect(fitCalls).toBe(2);
      expect(statuses.at(-1)).toBe('The graphics card refused the upload.');
      expect(busyLog.at(-1)).toBe(false);
    } finally {
      loader.abort();
      geometry.dispose();
    }
  });

  it('React starter loader ignores a second drop while loading and stops cleanly on abort (#16246)', async () => {
    const dir = create(createReactTemplate);
    const { createGeometryProcessor, createModelLoader } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
    expect(typeof createModelLoader).toBe('function');
    const geometry = createGeometryProcessor();
    const firstModel = makeHall({ posts: 2, beams: 1, small: true });
    const secondModel = makeHall({ posts: 1, beams: 1, small: true });

    let releaseViewer!: () => void;
    let viewerCreations = 0;
    let destroyed = 0;
    let fitCalls = 0;
    const uploaded: MeshData[] = [];
    const statuses: string[] = [];

    const makeSession = () => ({
      renderer: {
        addMeshes: (meshes: MeshData[]): GpuUploadOutcome => {
          uploaded.push(...meshes);
          return { ok: true };
        },
        fitToView: () => { fitCalls++; },
      },
      destroy: () => { destroyed++; },
    });

    const loader = createModelLoader({
      getProcessor: () => geometry,
      createViewer: () => {
        viewerCreations++;
        return new Promise<ReturnType<typeof makeSession>>((resolve) => {
          releaseViewer = () => resolve(makeSession());
        });
      },
      onStatus: (text) => { statuses.push(text); },
      onBusy: () => {},
    });

    try {
      await geometry.init();

      // Second drop while first load is in flight is ignored.
      const firstRun = loader.loadFile(new File([firstModel.bytes as BlobPart], 'first.ifc'));
      const secondRun = loader.loadFile(new File([secondModel.bytes as BlobPart], 'second.ifc'));
      await secondRun;
      expect(viewerCreations).toBe(1);
      releaseViewer();
      await firstRun;
      expect(uploaded.length).toBe(firstModel.places.size);
      expect(fitCalls).toBe(1);
      expect(statuses.at(-1)).toBe(`first.ifc loaded with ${firstModel.places.size} meshes.`);

      // Abort while a load is waiting on createViewer destroys both the previous and late viewers and writes no status after abort.
      const statusCountBeforeAbort = statuses.length;
      const abortedRun = loader.loadFile(new File([secondModel.bytes as BlobPart], 'second.ifc'));
      expect(viewerCreations).toBe(2);
      loader.abort();
      const destroyedOnAbort = destroyed;
      expect(destroyedOnAbort).toBe(1);
      releaseViewer();
      await abortedRun;
      expect(destroyed).toBe(2);
      expect(fitCalls).toBe(1);
      expect(statuses.slice(statusCountBeforeAbort)).toEqual(['Preparing renderer...']);

      // Abort while streaming passes the aborted signal to processAdaptive and skips fitToView and final status.
      let streamSignal: AbortSignal | undefined;
      let releaseStream!: () => void;
      const real = geometry.processAdaptive.bind(geometry);
      const processAdaptive: GeometryProcessor['processAdaptive'] = async function* (...args) {
        streamSignal = args[1]?.signal;
        await new Promise<void>((resolve) => { releaseStream = resolve; });
        yield* real(...args);
      };
      geometry.processAdaptive = processAdaptive;
      const beforeStreamAbort = statuses.length;
      const streamRun = loader.loadFile(new File([secondModel.bytes as BlobPart], 'second.ifc'));
      releaseViewer();
      await vi.waitFor(() => { expect(streamSignal).toBeDefined(); });
      expect(streamSignal?.aborted).toBe(false);
      loader.abort();
      expect(streamSignal?.aborted).toBe(true);
      releaseStream();
      await streamRun;
      expect(fitCalls).toBe(1);
      expect(statuses.slice(beforeStreamAbort)).toEqual(['Preparing renderer...', 'Streaming geometry...']);
    } finally {
      loader.abort();
      geometry.dispose();
    }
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
