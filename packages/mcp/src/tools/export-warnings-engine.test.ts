/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tools that hand the model's IFC bytes to the geometry engine say what writing the
 * pending edits lost (#14672). Only the engine is a mock, so this runs without wasm.
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const FILE_BYTES = new Uint8Array([1, 2, 3]);
const ENGINE_WARNING = 'the engine has its own warning';

vi.mock('@ifc-lite/geometry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ifc-lite/geometry')>()),
  GeometryProcessor: class {
    async init(): Promise<void> {}
    exportIfcx = () => FILE_BYTES;
    exportUsd = () => FILE_BYTES;
    dispose(): void {}
  },
  exportCityJson: async () => ({ text: '{}', warnings: [ENGINE_WARNING] }),
  exportRhinoScene: async () => ({}),
}));
vi.mock('@ifc-lite/rhino3dm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ifc-lite/rhino3dm')>()),
  writeRhino3dm: async () => ({ bytes: FILE_BYTES, objectCount: 1, warnings: [ENGINE_WARNING] }),
}));
vi.mock('@ifc-lite/export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ifc-lite/export')>()),
  exportRustArtifact: () => FILE_BYTES,
  exportEnergyArtifact: async () => ({ text: '{}', warnings: [ENGINE_WARNING] }),
  exportUsdzFromIfc: async () => ({
    bytes: FILE_BYTES,
    stageName: 'scene.usda',
    units: 'centimeters',
    metersPerUnit: 0.01,
    upAxis: 'Y',
    meshCount: 1,
    textureCount: 0,
    entryCount: 1,
    warnings: [ENGINE_WARNING],
  }),
  exportRadianceFromIfc: async () => ({
    files: { 'scene.rif': 'ZONE=I 0 1 0 1 0 1\n' },
    materials: [],
    grids: [],
    sky: {
      skyType: 'cie-clear', latitude: 47.3769, longitude: 8.5417, elevation: 0, northAngle: 0,
      dateIso: '2026-06-21T12:00:00.000Z', solarAltitude: 60, solarAzimuth: 180,
      sunAboveHorizon: true, zenithRadiance: 10, groundReflectance: 0.2, locationSource: 'option',
    },
    stats: { meshCount: 1, polygonCount: 1, glazingPolygonCount: 0, materialCount: 0, spaceCount: 0, totalSensorPoints: 0 },
    warnings: [ENGINE_WARNING],
  }),
  packRadianceBundle: () => FILE_BYTES,
  countGlbMeshes: () => 1, countObjVertices: () => 1, countJsonldNodes: () => 1, countUsdMeshes: () => 1,
  generateLod0: async () => ({ elements: [{}] }),
  generateLod1: async () => ({ glb: FILE_BYTES, meta: { status: 'ok', failedElements: [] } }),
}));

import { PropertyValueType } from '@ifc-lite/data';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { validateInput } from '../validate.js';
import { exportTools } from './export.js';
import { transformTools } from './transform.js';
import { source } from './__fixtures__/export-session.js';

const LOST = 'The unit "furlong" could not be written for Pset_New.A of IfcBuildingStorey';

let tmp: string;
let ctx: ToolContext;
beforeAll(async () => { tmp = await realpath(await mkdtemp(join(tmpdir(), 'mcp-export-warnings-engine-'))); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
beforeEach(async () => {
  ctx = {
    registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER,
    signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModelFromBytes(source, 'm.ifc', 'm'));
});

/** What the tool returns, checked against its declared output. */
async function call(name: string, input: Record<string, unknown>) {
  const tool = [...exportTools, ...transformTools].find(candidate => candidate.name === name)!;
  const result = await tool.handler({ file_path: join(tmp, `${name}.out`), ...input }, ctx);
  const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('');
  expect(result.isError, text).toBeUndefined();
  if (tool.outputSchema) expect(validateInput(tool.outputSchema, result.structuredContent as Record<string, unknown>).valid).toBe(true);
  return { text, warnings: (result.structuredContent?.warnings ?? []) as string[] };
}

/** Each tool, and the warnings it has of its own. */
const TOOLS: [string, Record<string, unknown>, string[]][] = [
  ...['export_glb', 'export_gltf', 'export_obj', 'export_jsonld', 'export_ifcx', 'export_usd']
    .map((name): [string, Record<string, unknown>, string[]] => [name, {}, []]),
  ['model_lod', { level: 0 }, []],
  ['model_lod', { level: 1 }, []],
  ...['export_3dm', 'export_cityjson', 'export_cityjsonseq', 'export_hbjson', 'export_dfjson', 'export_usdz', 'export_radiance']
    .map((name): [string, Record<string, unknown>, string[]] => [name, {}, [ENGINE_WARNING]]),
];

describe('a unit that could not be written into the IFC bytes for the engine', () => {
  it.each(TOOLS)('is reported by %s %j', async (name, input, own) => {
    const clean = await call(name, input);
    expect(clean.warnings, 'without edits').toEqual(own);
    for (const warning of own) expect(clean.text, 'without edits').toContain(warning);

    const { backend } = ctx.registry.get('m')!;
    backend.mutate.setProperty({ modelId: 'm', expressId: 41 }, 'Pset_New', 'B', 'text');
    backend.getMutationView()!.setProperty(41, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    const { text, warnings } = await call(name, input);
    expect(warnings).toEqual([expect.stringContaining(LOST), ...own]);
    expect(text).toContain(LOST);
    for (const warning of own) expect(text).toContain(warning);
  });
});
