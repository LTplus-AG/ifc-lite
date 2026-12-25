/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeometryProcessor } from '@ifc-lite/geometry';
import type { DoorTopologyEvidence } from '@ifc-lite/sdk';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { undoPendingMutations } from './mutation-undo.js';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { loadIfcModel } from '../loader.js';
import { buildDefaultToolRegistry } from './index.js';

const wallPath = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
const wasmPath = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
let root: string;
let ctx: ToolContext;

beforeAll(async () => {
  if (!existsSync(wasmPath)) {
    console.warn('Geometry diagnostics require pnpm build:wasm');
    return;
  }
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasmPath) });
});
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-model-health-')));
  ctx = {
    registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
    log: SILENT_LOGGER, signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [root, dirname(wallPath)] },
  };
});
afterEach(async () => {
  for (const model of ctx.registry.list()) model.backend.dispose();
  await rm(root, { recursive: true, force: true });
});

async function run(name: string, input: Record<string, unknown>) {
  const tool = buildDefaultToolRegistry().get(name);
  expect(tool).not.toBeNull();
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool.handler(input, ctx);
}

// P5b follow-up to #11583.
it('computes statistics from a real IFC wall model', async () => {
  const model = await loadIfcModel(wallPath);
  ctx.registry.add(model);
  const result = await run('model_stats', {});
  expect(result.structuredContent).toMatchObject({
    schema: model.store.schemaVersion, elements: { IfcWall: 1 }, validation: { duplicateGlobalIds: 0 },
  });
});

it('reports converted SI totals and source units in model_stats (#12374)', async () => {
  const imperialPath = join(root, 'imperial.ifc');
  await writeFile(imperialPath, `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('imp.ifc','2026-12-06T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#11=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#12);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCCONVERSIONBASEDUNIT(#10,.AREAUNIT.,'square foot',#11);
#21=IFCUNITASSIGNMENT((#7,#13));
#22=IFCPROJECT('0000000000000000000001',#5,'P',$,$,$,$,$,#21);
#40=IFCWALL('0000000000000000000010',#5,'W1',$,$,$,$,$,.NOTDEFINED.);
#41=IFCRELDEFINESBYPROPERTIES('0000000000000000000011',#5,$,$,(#40),#42);
#42=IFCELEMENTQUANTITY('0000000000000000000012',#5,'Qto_WallBaseQuantities',$,$,(#43));
#43=IFCQUANTITYAREA('GrossSideArea',$,$,100.,$);
ENDSEC;
END-ISO-10303-21;
`);
  ctx.registry.add(await loadIfcModel(imperialPath));
  const result = await run('model_stats', {});
  expect(result.structuredContent).toMatchObject({
    quantities: { totalWallArea: 9.29, sourceUnits: { totalWallArea: ['square foot'] } },
  });
  expect(result.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringContaining('converted to SI from square foot'),
  });
});

it.skipIf(!existsSync(wasmPath))('runs the Rust geometry diagnostics on the wall model', async () => {
  ctx.registry.add(await loadIfcModel(wallPath));
  const result = await run('model_diagnose_geometry', { type: 'IfcWall' });
  expect(result.structuredContent).toMatchObject({
    diagnostics: { worstHosts: expect.any(Array), totalCsgFailures: expect.any(Number) },
  });
});

it('evaluates a delivery recipe and refuses secondary files outside its allowed paths', async () => {
  const recipePath = join(root, 'delivery.json');
  await writeFile(recipePath, JSON.stringify({ models: [wallPath], structural: true }));
  const result = await run('model_delivery', { recipe_path: recipePath });
  expect(result.structuredContent).toMatchObject({
    report: { models: [{ path: wallPath }], checks: [{ type: 'structural', status: expect.stringMatching(/^(pass|fail)$/) }] },
  });
  ctx.config.allowedPaths = [root];
  await expect(run('model_delivery', { recipe_path: recipePath }))
    .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});

it.skipIf(!existsSync(wasmPath))('uses real WASM for door topology even when Tauri is detected (#12430)', async () => {
  ctx.registry.add(await loadIfcModel(wallPath));
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  try {
    const graph = await run('model_door_topology', { limit: 1 });
    expect(graph.structuredContent).toMatchObject({
      spaces: [1494], doors: [], unavailable_spaces: [], total_doors: 0, next_offset: null,
    });
    const route = await run('model_door_topology', { from_space: 1, to_space: 2 });
    expect(route.structuredContent).toEqual({ status: 'unknown_space', space: 1 });
  } finally {
    vi.unstubAllGlobals();
  }
  await expect(run('model_door_topology', { from_space: 1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

const topologyFixture = fileURLToPath(new URL('../../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url));
it.skipIf(!existsSync(wasmPath) || !existsSync(topologyFixture))('pages a real route without dropping the joining space (#12430)', async () => {
  ctx.registry.add(await loadIfcModel(topologyFixture));
  const args = { from_space: 20909, to_space: 21283, limit: 1 };
  const first = await run('model_door_topology', args);
  const second = await run('model_door_topology', { ...args, offset: 1 });
  expect(first.structuredContent).toMatchObject({
    status: 'found', spaces: [20909, 34191], doors: [17468], total_doors: 2, next_offset: 1,
    work_limit_reached: false,
  });
  expect(second.structuredContent).toMatchObject({
    status: 'found', spaces: [34191, 21283], doors: [19199], total_doors: 2, next_offset: null,
    work_limit_reached: false,
  });
});

const duplexFixture = fileURLToPath(new URL('../../../../tests/models/ara3d/duplex.ifc', import.meta.url));
it.skipIf(!existsSync(wasmPath) || !existsSync(duplexFixture))('reads every authored boundary of a disputed door (#12540)', async () => {
  ctx.registry.add(await loadIfcModel(duplexFixture));
  const all = await run('model_door_topology', { limit: 100 });
  const offset = (all.structuredContent as { doors: DoorTopologyEvidence[] }).doors.findIndex(({ door }) => door === 35413);
  const page = await run('model_door_topology', { limit: 1, offset });
  const paged = (page.structuredContent as { doors: (DoorTopologyEvidence & { authored_boundary_count: number })[] }).doors;
  expect(paged).toMatchObject([{ door: 35413, authored_boundary_count: 6 }]);
  expect(paged[0].authored_boundaries).toHaveLength(1);
  const detail = await run('model_door_topology', { door: 35413 });
  expect(detail.structuredContent).toMatchObject({
    door: { door: 35413, spaces: [1059, 3197], routing_eligible: false, authored_boundary_count: 6 },
  });
  const spaces = (detail.structuredContent as { door: DoorTopologyEvidence }).door.authored_boundaries.map(({ space }) => space);
  expect(spaces).toHaveLength(6);
  expect(new Set(spaces)).toEqual(new Set([819, 1059, 3197]));
  await expect(run('model_door_topology', { door: 1 })).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
  for (const extra of [{ from_space: 1059, to_space: 3197 }, { spatial: true }, { limit: 5 }]) {
    await expect(run('model_door_topology', { door: 35413, ...extra })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
});

it.skipIf(!existsSync(wasmPath) || !existsSync(topologyFixture))('pages spatial routes using connector IDs (#12430)', async () => {
  ctx.registry.add(await loadIfcModel(topologyFixture));
  const result = await run('model_door_topology', {
    spatial: true, from_space: 20909, to_space: 21283, offset: 1, limit: 1,
  });
  expect(result.structuredContent).toMatchObject({
    status: 'found', spaces: [34191, 21283], connectors: [19199],
    total_connectors: 2, work_limit_reached: false, next_offset: null,
  });
});

it.skipIf(!existsSync(wasmPath))('reuses cached door topology across pages/routes and invalidates on mutation and undo', async () => {
  const model = await loadIfcModel(wallPath);
  ctx.registry.add(model);
  const spy = vi.spyOn(GeometryProcessor.prototype, 'doorTopology');
  try {
    const p1 = await run('model_door_topology', { offset: 0, limit: 1 });
    const p2 = await run('model_door_topology', { offset: 1, limit: 1 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(p1.structuredContent).toMatchObject({ spaces: [1494], total_spaces: 1 });
    expect(p2.structuredContent).toMatchObject({ spaces: [], total_spaces: 1 });

    await run('model_door_topology', { spatial: true, offset: 0, limit: 1 });
    await run('model_door_topology', { spatial: true, offset: 1, limit: 1 });
    expect(spy).toHaveBeenCalledTimes(2);

    await run('model_door_topology', { from_space: 1, to_space: 2, offset: 0, limit: 1 });
    await run('model_door_topology', { from_space: 1, to_space: 2, offset: 1, limit: 1 });
    expect(spy).toHaveBeenCalledTimes(3);

    // Mutate the model: cache must invalidate, then reuse at the new revision.
    model.backend.ensureEditor();
    const view = model.backend.getMutationView()!;
    view.setAttribute(1222, 'Name', 'Renamed Wall');
    await run('model_door_topology', { offset: 0, limit: 1 });
    await run('model_door_topology', { offset: 1, limit: 1 });
    expect(spy).toHaveBeenCalledTimes(4);

    // Undo the mutation: cache must invalidate again.
    undoPendingMutations(view, 1);
    await run('model_door_topology', { offset: 0, limit: 1 });
    expect(spy).toHaveBeenCalledTimes(5);
  } finally {
    spy.mockRestore();
  }
});

it.skipIf(!existsSync(wasmPath))('reuses cached geometry diagnostics across filtered follow-up calls', async () => {
  ctx.registry.add(await loadIfcModel(wallPath));
  const spy = vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry');
  try {
    const all = await run('model_diagnose_geometry', {});
    const byType = await run('model_diagnose_geometry', { type: 'IfcWall' });
    const byId = await run('model_diagnose_geometry', { express_id: 1222 });
    expect(spy).toHaveBeenCalledTimes(1);
    const allDiag = (all.structuredContent as { diagnostics: { totalCsgFailures: number } }).diagnostics;
    const typeDiag = (byType.structuredContent as { diagnostics: { totalCsgFailures: number } }).diagnostics;
    const idDiag = (byId.structuredContent as { diagnostics: { totalCsgFailures: number } }).diagnostics;
    expect(typeDiag.totalCsgFailures).toBe(allDiag.totalCsgFailures);
    expect(idDiag.totalCsgFailures).toBe(allDiag.totalCsgFailures);
  } finally {
    spy.mockRestore();
  }
});

it.skipIf(!existsSync(wasmPath) || !existsSync(duplexFixture))('isolates cached topology and diagnostics from caller mutation', async () => {
  ctx.registry.add(await loadIfcModel(duplexFixture));
  const firstDoor = await run('model_door_topology', { door: 35413 });
  const doorData = (firstDoor.structuredContent as { door: { spaces: number[]; authored_boundaries: Array<{ space: number }> } }).door;
  const origSpaces = [...doorData.spaces];
  const origBoundarySpace = doorData.authored_boundaries[0].space;
  doorData.spaces[0] = 999_999;
  doorData.authored_boundaries[0].space = 888_888;

  const secondDoor = await run('model_door_topology', { door: 35413 });
  const secondData = (secondDoor.structuredContent as { door: { spaces: number[]; authored_boundaries: Array<{ space: number }> } }).door;
  expect(secondData.spaces).toEqual(origSpaces);
  expect(secondData.authored_boundaries[0].space).toBe(origBoundarySpace);

  const firstPage = await run('model_door_topology', { limit: 5 });
  const pageDoor = (firstPage.structuredContent as { doors: Array<{ spaces: number[] | null }> }).doors.find((d) => d.spaces !== null);
  if (pageDoor?.spaces) {
    const saved = [...pageDoor.spaces];
    pageDoor.spaces[0] = 777_777;
    const nextPage = await run('model_door_topology', { limit: 5 });
    const reloaded = (nextPage.structuredContent as { doors: Array<{ spaces: number[] | null }> }).doors.find((d) => d.spaces !== null);
    expect(reloaded?.spaces).toEqual(saved);
  }

  const firstDiag = await run('model_diagnose_geometry', {});
  const diagObj = (firstDiag.structuredContent as { diagnostics: { worstHosts: Array<{ productId: number; ifcType: string }> } }).diagnostics;
  if (diagObj.worstHosts.length > 0) {
    const origProductId = diagObj.worstHosts[0].productId;
    diagObj.worstHosts[0].productId = 999_999;
    const secondDiag = await run('model_diagnose_geometry', {});
    const secondHosts = (secondDiag.structuredContent as { diagnostics: { worstHosts: Array<{ productId: number }> } }).diagnostics.worstHosts;
    expect(secondHosts[0].productId).toBe(origProductId);
  }
});

it.skipIf(!existsSync(wasmPath) || !existsSync(topologyFixture))('does not cache diagnostics or topology under a store swapped mid-await', async () => {
  const model = await loadIfcModel(wallPath);
  const replacement = await loadIfcModel(topologyFixture);
  ctx.registry.add(model);
  const diagSpy = vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry');
  const topoSpy = vi.spyOn(GeometryProcessor.prototype, 'doorTopology');
  try {
    const origWithMat = model.store.source.withMaterializedAsync.bind(model.store.source);
    let swapped = false;
    vi.spyOn(model.store.source, 'withMaterializedAsync').mockImplementation(async (fn) => {
      const result = await origWithMat(fn);
      if (!swapped) {
        swapped = true;
        model.store = replacement.store;
      }
      return result;
    });

    await run('model_diagnose_geometry', {});
    expect(diagSpy).toHaveBeenCalledTimes(1);
    // Second call sees replacement.store and must NOT reuse wallPath's diagnostics.
    await run('model_diagnose_geometry', {});
    expect(diagSpy).toHaveBeenCalledTimes(2);

    // Same in-flight store swap check for model_door_topology.
    const model2 = await loadIfcModel(wallPath);
    ctx.registry.add({ ...model2, id: 'm2' });
    const loaded2 = ctx.registry.get('m2')!;
    const origWithMat2 = loaded2.store.source.withMaterializedAsync.bind(loaded2.store.source);
    let swapped2 = false;
    vi.spyOn(loaded2.store.source, 'withMaterializedAsync').mockImplementation(async (fn) => {
      const result = await origWithMat2(fn);
      if (!swapped2) {
        swapped2 = true;
        loaded2.store = replacement.store;
      }
      return result;
    });
    const firstTopo = await run('model_door_topology', { model_id: 'm2', limit: 5 });
    expect(topoSpy).toHaveBeenCalledTimes(1);
    const secondTopo = await run('model_door_topology', { model_id: 'm2', limit: 5 });
    expect(topoSpy).toHaveBeenCalledTimes(2);
    expect((secondTopo.structuredContent as { total_spaces: number }).total_spaces)
      .not.toBe((firstTopo.structuredContent as { total_spaces: number }).total_spaces);
  } finally {
    diagSpy.mockRestore();
    topoSpy.mockRestore();
    replacement.backend.dispose();
  }
});
