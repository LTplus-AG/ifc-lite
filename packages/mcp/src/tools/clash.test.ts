/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `meshModel` (#1959 P1 leak): the module never disposed the GeometryProcessor
 * it created to tessellate a model. A long-lived MCP server process
 * accumulates one WASM handle per never-before-clashed model — the fix wraps
 * meshing in try/finally. Both the cancellation-abort throw and the
 * zero-mesh throw are covered, not just the happy path, since a `finally`
 * that only sits around the success return would still leak on those.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { EMPTY_SOURCE_BYTES } from '@ifc-lite/parser';
import type { Clash } from '@ifc-lite/clash';
import { createMCPServer, ToolErrorCode } from '../index.js';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { clashTools, displayClash } from './clash.js';
import { withIfcBytes } from './export-source.js';

const SAMPLE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0aBcDeFgHiJkLmNoPqRsT0',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('0aBcDeFgHiJkLmNoPqRsT1',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#72= IFCWALL('0aBcDeFgHiJkLmNoPqRsT2',$,'Wall A',$,$,#40,$,'tagA',$);
ENDSEC;
END-ISO-10303-21;
`;

const oneTriangle: MeshData = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [1, 1, 1, 1],
  expressId: 72,
};

let tmp: string;
let modelId = 0;

function ctx(): ToolContext {
  return {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG },
  };
}

/** Every test gets its own registry + freshly-loaded model, so meshModel's
 *  module-level WeakMap cache (keyed by the LoadedModel instance) never
 *  serves a stale mesh across `it()`s. */
async function loadedModel(input = 'memory') {
  const id = `clash-dispose-${modelId++}`;
  const dir = await mkdtemp(join(tmp, 'source-'));
  const path = join(dir, `${id}.ifc`);
  await writeFile(path, SAMPLE, 'utf-8');
  const context = ctx();
  const linked = input === 'link' || input === 'retargeted link';
  const entry = linked ? join(tmp, id + '-link.ifc') : path;
  if (linked) await symlink(path, entry);
  const loaded = await loadIfcModel(entry, { modelId: id, allowedPaths: [tmp] });
  if (input === 'retargeted link') {
    await unlink(entry);
    await writeFile(entry + '.other', 'unrelated contents');
    await symlink(entry + '.other', entry);
  }
  // Custom registries can supply a model without the loader's WeakMap entry.
  const model = input === 'custom' ? { ...loaded } : loaded;
  if (input !== 'memory') model.store.source = EMPTY_SOURCE_BYTES;
  context.registry.add(model);
  return { context, id, model, path, dir };
}

function clashCheck(context: ToolContext, id: string) {
  const tool = clashTools.find((t) => t.name === 'clash_check');
  if (!tool) throw new Error('clash_check not registered');
  return tool.handler({ model_id: id }, context);
}

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-dispose-'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function clashOf(distance: number, distanceKind: Clash['distanceKind']): Clash {
  return {
    id: 'c1',
    a: { model: 'm', key: 'a', ref: 1, tag: 'IfcSlab' },
    b: { model: 'm', key: 'b', ref: 2, tag: 'IfcSlab' },
    rule: 'r',
    status: 'hard',
    distance,
    distanceKind,
    point: [0, 0, 0],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    severity: 'major',
  };
}

describe('displayClash distance provenance', () => {
  it('carries distanceKind through to the MCP JSON row, mesh-measured', () => {
    expect(displayClash(clashOf(-0.25, 'mesh')).distanceKind).toBe('mesh');
  });

  it('carries distanceKind through to the MCP JSON row, AABB estimate', () => {
    expect(displayClash(clashOf(-0.25, 'estimate')).distanceKind).toBe('estimate');
  });

  it('carries an absent distanceKind through as undefined, not silently as measured', () => {
    const row = displayClash(clashOf(-0.25, undefined));
    expect('distanceKind' in row).toBe(true);
    expect(row.distanceKind).toBeUndefined();
  });
});

// The file checks on load (#11534) also apply when the store has no resident bytes.
describe.each(['export', 'clash'] as const)('%s model file re-read', (operation) => {
  const swaps = ['symlink', 'FIFO', 'directory', 'different regular file', 'parent directory'];
  it.for([
    ...swaps.map(replacement => ({ input: 'disk', replacement })),
    ...swaps.map(replacement => ({ input: 'link', replacement })),
    { input: 'custom', replacement: 'symlink' },
  ])(
    'refuses a replacement $replacement before consuming bytes ($input)',
    async ({ input, replacement }, { skip }) => {
      if (replacement === 'FIFO' && process.platform === 'win32') skip('mkfifo requires POSIX');
      const { context, id, model, path, dir } = await loadedModel(input);
      if (replacement === 'parent directory') {
        await rename(dir, dir + '.original');
        await mkdir(dir);
      } else {
        await rename(path, path + '.original');
      }
      let release: NodeJS.Timeout | undefined;
      if (replacement === 'symlink') {
        await symlink(path + '.original', path);
      } else if (replacement === 'FIFO') {
        execFileSync('mkfifo', [path]);
        // A regression must fail the test without stranding a blocking reader.
        release = setTimeout(() => closeSync(openSync(path, constants.O_RDWR | constants.O_NONBLOCK)), 1000);
      } else if (replacement === 'directory') {
        await mkdir(path);
      } else {
        await writeFile(path, 'unrelated contents');
      }
      try {
        const init = vi.spyOn(GeometryProcessor.prototype, 'init').mockRejectedValue(new Error('unexpected meshing'));
        const consume = vi.fn(async () => undefined);
        const read = operation === 'export' ? withIfcBytes(model, consume) : clashCheck(context, id);
        await expect(read).rejects.toMatchObject({
          code: 'PERMISSION_DENIED',
          message: 'Cannot re-read the model. Its source is unavailable, has changed, or is not a regular file.',
        });
        expect(consume).not.toHaveBeenCalled();
        expect(init).not.toHaveBeenCalled();
      } finally {
        clearTimeout(release);
      }
    },
  );
});

const sources = ['memory', 'disk', 'link', 'retargeted link', 'custom'];

it.each(sources)('exports the original bytes from %s', async (input) => {
  const { model } = await loadedModel(input);
  expect(await withIfcBytes(model, async bytes => new TextDecoder().decode(bytes))).toBe(SAMPLE);
});

describe('meshModel WASM disposal (#1959 P1 leak)', () => {
  it.each(sources)('meshes the original bytes from %s and disposes the GeometryProcessor', async (source) => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    const mesh = vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue({
      meshes: [oneTriangle],
    } as unknown as GeometryResult);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel(source);
    const result = await clashCheck(context, id);

    expect(new TextDecoder().decode(mesh.mock.calls[0][0])).toBe(SAMPLE);
    expect(result.isError).toBeFalsy();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('disposes the GeometryProcessor handle when meshing yields zero meshes (throw path)', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue({
      meshes: [],
    } as unknown as GeometryResult);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel();
    await expect(clashCheck(context, id)).rejects.toThrow(
      'No mesh geometry could be produced',
    );
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('reports CANCELLED for a direct clash call cancelled during engine startup (#16128)', async () => {
    const { context, id } = await loadedModel();
    const server = createMCPServer({ registry: context.registry, scope: context.scope });
    const controller = new AbortController();
    vi.spyOn(GeometryProcessor.prototype, 'init').mockImplementationOnce(async () => {
      await Promise.resolve();
      controller.abort();
    });
    const result = await server.callTool(
      { name: 'clash_check', arguments: { model_id: id } },
      { signal: controller.signal, progress: NOOP_PROGRESS },
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: ToolErrorCode.CANCELLED, message: 'Clash run cancelled before meshing.',
    });
  });

  it('disposes the GeometryProcessor handle when the run is already aborted (cancellation throw)', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    const processSpy = vi.spyOn(GeometryProcessor.prototype, 'process');
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel();
    const controller = new AbortController();
    controller.abort();
    context.signal = controller.signal;

    await expect(clashCheck(context, id)).rejects.toThrow('Clash run cancelled before meshing.');
    expect(processSpy).not.toHaveBeenCalled();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses unreadable STEP models with PARSE_FAILED and attaches notEvaluated gently for unread records', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue({
      meshes: [oneTriangle],
    } as unknown as GeometryResult);
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id, model } = await loadedModel('memory');
    const badBytes = new TextEncoder().encode(SAMPLE.replace('DATA;', 'DATA;\n/*\0*/'));
    const badStore = {
      ...model.store,
      source: {
        byteLength: badBytes.byteLength,
        slice: (s: number, e: number) => badBytes.subarray(s, e),
        withMaterializedAsync: async <T,>(fn: (b: Uint8Array) => Promise<T>) => fn(badBytes),
      },
    };
    const origStore = model.store;
    (model as { store: unknown }).store = badStore;
    await expect(clashCheck(context, id)).rejects.toMatchObject({ code: 'PARSE_FAILED' });

    (model as { store: unknown }).store = {
      ...origStore,
      unreadRecords: [{ expressId: 99, entityType: 'IFCDOOR', reason: 'Record #99 is too wide to build' }],
      scanWarnings: ['refused: 1 record is too wide to build'],
    };
    const out = await clashCheck(context, id);
    expect(out.content[0]).toMatchObject({ text: expect.stringMatching(/Could not be checked completely/i) });
    expect(out.structuredContent).toMatchObject({
      notEvaluated: [{ expressId: 99, reason: 'Record #99 is too wide to build' }],
    });
  });
});
