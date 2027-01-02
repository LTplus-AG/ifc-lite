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
});

const ZERO_VEC = { x: 0, y: 0, z: 0 };
const ZERO_BOUNDS = { min: ZERO_VEC, max: ZERO_VEC };

function mockGeometryResult(meshes: MeshData[]): GeometryResult {
  return {
    meshes,
    totalTriangles: meshes.reduce((sum, m) => sum + m.indices.length / 3, 0),
    totalVertices: meshes.reduce((sum, m) => sum + m.positions.length / 3, 0),
    coordinateInfo: {
      originShift: ZERO_VEC,
      originalBounds: ZERO_BOUNDS,
      shiftedBounds: ZERO_BOUNDS,
      hasLargeCoordinates: false,
    },
  };
}

const WALL_AND_PIPE_SAMPLE = SAMPLE.replace(
  "#72= IFCWALL('0aBcDeFgHiJkLmNoPqRsT2',$,'Wall A',$,$,#40,$,'tagA',$);",
  "#72= IFCWALL('0aBcDeFgHiJkLmNoPqRsT2',$,'Wall A',$,$,#40,$,'tagA',$);\n"
  + "#73= IFCPIPESEGMENT('0aBcDeFgHiJkLmNoPqRsT3',$,'Pipe A',$,$,#40,$,'tagP',.RIGIDSEGMENT.);",
);

const secondTriangle: MeshData = {
  positions: new Float32Array([10, 0, 0, 11, 0, 0, 10, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [1, 1, 1, 1],
  expressId: 73,
};

async function loadedCustomModel(content: string) {
  const id = `clash-coverage-${modelId++}`;
  const dir = await mkdtemp(join(tmp, 'coverage-'));
  const path = join(dir, `${id}.ifc`);
  await writeFile(path, content, 'utf-8');
  const context = ctx();
  const loaded = await loadIfcModel(path, { modelId: id, allowedPaths: [tmp] });
  context.registry.add(loaded);
  return { context, id };
}

function toolText(result: Awaited<ReturnType<typeof clashCheck>>): string {
  const block = result.content.find((c) => c.type === 'text');
  if (!block || block.type !== 'text') throw new Error('Expected text content block');
  return block.text;
}

describe('clash_check and clash_matrix ruleCoverage reporting (#16209)', () => {
  it('clash_check reports ruleCoverageOutcome=no-match, ruleCoverage, and warning when one side matches 0 elements', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue(mockGeometryResult([oneTriangle]));
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel();
    const tool = clashTools.find((t) => t.name === 'clash_check')!;
    const result = await tool.handler({ model_id: id, a: 'IfcWall', b: 'IfcDuctSegment' }, context);

    expect(result.isError).toBeFalsy();
    const sc = result.structuredContent as {
      summary: { total: number };
      ruleCoverageOutcome: string;
      ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
    };
    expect(sc.summary.total).toBe(0);
    expect(sc.ruleCoverageOutcome).toBe('no-match');
    expect(sc.ruleCoverage).toHaveLength(1);
    expect(sc.ruleCoverage![0]).toMatchObject({ rule: 'clash_check', matchedA: 1, matchedB: 0 });
    expect(Object.hasOwn(sc.ruleCoverage![0], 'matchedElements')).toBe(false);

    const text = toolText(result);
    expect(text).toContain('WARNING');
    expect(text).toContain('selector B ("IfcDuctSegment") matched 0 elements');
    expect(text).toContain('no comparison ran');
    expect(text).not.toMatch(/matrix/i);
  });

  it('clash_check reports ruleCoverageOutcome=clean with no warning when elements match', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue(mockGeometryResult([oneTriangle]));
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel();
    const tool = clashTools.find((t) => t.name === 'clash_check')!;
    const result = await tool.handler({ model_id: id, a: 'IfcWall' }, context);

    const sc = result.structuredContent as {
      ruleCoverageOutcome: string;
      ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
    };
    expect(sc.ruleCoverageOutcome).toBe('clean');
    expect(sc.ruleCoverage).toHaveLength(1);
    expect(sc.ruleCoverage![0]).toMatchObject({ rule: 'clash_check', matchedA: 1, matchedB: null });
    expect(toolText(result)).not.toContain('WARNING');
    expect(toolText(result)).not.toContain('Note:');
  });

  it('clash_matrix reports ruleCoverageOutcome=no-match, ruleCoverage, and warning on a walls-only model', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue(mockGeometryResult([oneTriangle]));
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedModel();
    const tool = clashTools.find((t) => t.name === 'clash_matrix')!;
    const result = await tool.handler({ model_id: id }, context);

    expect(result.isError).toBeFalsy();
    const sc = result.structuredContent as {
      ruleCount: number;
      summary: { total: number };
      ruleCoverageOutcome: string;
      ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
    };
    expect(sc.summary.total).toBe(0);
    expect(sc.ruleCoverageOutcome).toBe('no-match');
    expect(sc.ruleCoverage).toHaveLength(sc.ruleCount);
    expect(sc.ruleCoverage!.every((c) => c.matchedA === 0 || c.matchedB === 0)).toBe(true);
    expect(sc.ruleCoverage!.every((c) => !Object.hasOwn(c, 'matchedElements'))).toBe(true);

    const text = toolText(result);
    expect(text).toContain('WARNING');
    expect(text).toContain('The clash matrix did NOT run');
  });

  it('clash_matrix reports ruleCoverageOutcome=partial with a coverage note when some rules match', async () => {
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue(mockGeometryResult([oneTriangle, secondTriangle]));
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const { context, id } = await loadedCustomModel(WALL_AND_PIPE_SAMPLE);
    const tool = clashTools.find((t) => t.name === 'clash_matrix')!;
    const result = await tool.handler({ model_id: id }, context);

    expect(result.isError).toBeFalsy();
    const sc = result.structuredContent as {
      ruleCount: number;
      summary: { total: number };
      ruleCoverageOutcome: string;
      ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
    };
    expect(sc.ruleCoverageOutcome).toBe('partial');
    expect(sc.ruleCoverage).toHaveLength(sc.ruleCount);
    expect(sc.ruleCoverage!.some((c) => c.rule === 'MEPxARCH' && c.matchedA === 1 && c.matchedB === 1)).toBe(true);

    const text = toolText(result);
    expect(text).toContain('Note:');
    expect(text).toContain('never ran a comparison');
    expect(text).not.toContain('WARNING');
  });
});
