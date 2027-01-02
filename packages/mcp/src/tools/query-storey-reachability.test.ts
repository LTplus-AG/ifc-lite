/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209 (MCP consumer):
 * - `count_entities` (`group_by: 'storey'`), `query_entities` (`in_storey`),
 *   and `containment_chain` resolve a wall listed under disconnected storey A
 *   before project-connected storey B to storey B.
 * - `geometry_volume`, `geometry_area`, `geometry_bbox`, and `quantity_diff`
 *   skip omitted (`$`) quantity measurements while keeping explicit `0.`.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CallToolResult } from '../protocol/index.js';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { buildDefaultResourceRegistry } from '../resources/index.js';
import { queryTools } from './query-tools.js';
import { geometryTools } from './geometry.js';
import { diffTools } from './diff.js';

const guid = (n: number): string => `MCPR${String(n).padStart(18, '0')}`;

const REACHABILITY_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('disconnected-storey-mcp.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Storey A',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCBUILDINGSTOREY('${guid(32)}',$,'Storey B',$,$,$,$,$,.ELEMENT.,3.);
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#32));
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40),#31);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(51)}',$,$,$,(#40),#32);
ENDSEC;
END-ISO-10303-21;
`;

function buildQuantityModel(secondLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('qty-mcp.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#31));
#40=IFCWALL('${guid(40)}',$,'Wall 1',$,$,$,$,'W1',$);
#41=IFCWALL('${guid(41)}',$,'Wall 2',$,$,$,$,'W2',$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#40,#41),#31);
#60=IFCQUANTITYVOLUME('GrossVolume',$,$,5.,$);
#61=IFCQUANTITYAREA('GrossSideArea',$,$,10.,$);
#62=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#63=IFCELEMENTQUANTITY('${guid(63)}',$,'Qto_WallBaseQuantities',$,$,(#60,#61,#62));
#64=IFCRELDEFINESBYPROPERTIES('${guid(64)}',$,$,$,(#40),#63);
#70=IFCQUANTITYVOLUME('GrossVolume',$,$,${secondLiteral},$);
#71=IFCQUANTITYAREA('GrossSideArea',$,$,${secondLiteral},$);
#72=IFCQUANTITYLENGTH('Length',$,$,${secondLiteral},$);
#73=IFCELEMENTQUANTITY('${guid(73)}',$,'Qto_WallBaseQuantities',$,$,(#70,#71,#72));
#74=IFCRELDEFINESBYPROPERTIES('${guid(74)}',$,$,$,(#41),#73);
ENDSEC;
END-ISO-10303-21;
`;
}

function buildSingleWallQuantityModel(measureLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('qty-single-mcp.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#20=IFCBUILDING('${guid(20)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('${guid(31)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#20));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#20,(#31));
#41=IFCWALL('${guid(41)}',$,'Wall Solo',$,$,$,$,'W1',$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#41),#31);
#70=IFCQUANTITYVOLUME('GrossVolume',$,$,${measureLiteral},$);
#73=IFCELEMENTQUANTITY('${guid(73)}',$,'Qto_WallBaseQuantities',$,$,(#70));
#74=IFCRELDEFINESBYPROPERTIES('${guid(74)}',$,$,$,(#41),#73);
ENDSEC;
END-ISO-10303-21;
`;
}

let tmpDir: string;
const ctx: ToolContext = {
  registry: new InMemoryModelRegistry(),
  scope: fullScope(),
  progress: NOOP_PROGRESS,
  log: SILENT_LOGGER,
  signal: new AbortController().signal,
  config: { ...DEFAULT_CONFIG },
};

const allTools = [...queryTools, ...geometryTools, ...diffTools];

async function call(name: string, input: Record<string, unknown>): Promise<CallToolResult> {
  const tool = allTools.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} not registered`);
  const result = await tool.handler(input, ctx);
  expect(result.isError).toBeUndefined();
  return result;
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-storey-reach-'));
  const reachPath = join(tmpDir, 'disconnected-storey.ifc');
  const missingQtyPath = join(tmpDir, 'qty-missing.ifc');
  const zeroQtyPath = join(tmpDir, 'qty-zero.ifc');
  const onlyMissingPath = join(tmpDir, 'qty-only-missing.ifc');
  const onlyZeroPath = join(tmpDir, 'qty-only-zero.ifc');
  await writeFile(reachPath, REACHABILITY_MODEL, 'utf8');
  await writeFile(missingQtyPath, buildQuantityModel('$'), 'utf8');
  await writeFile(zeroQtyPath, buildQuantityModel('0.'), 'utf8');
  await writeFile(onlyMissingPath, buildSingleWallQuantityModel('$'), 'utf8');
  await writeFile(onlyZeroPath, buildSingleWallQuantityModel('0.'), 'utf8');
  ctx.registry.add(await loadIfcModel(reachPath, { modelId: 'reach' }));
  ctx.registry.add(await loadIfcModel(missingQtyPath, { modelId: 'qty-missing' }));
  ctx.registry.add(await loadIfcModel(zeroQtyPath, { modelId: 'qty-zero' }));
  ctx.registry.add(await loadIfcModel(onlyMissingPath, { modelId: 'qty-only-missing' }));
  ctx.registry.add(await loadIfcModel(onlyZeroPath, { modelId: 'qty-only-zero' }));
}, 60_000);

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('MCP query tools prefer project-connected storey over disconnected storey (#16209)', () => {
  it('count_entities group_by storey attributes wall to project-connected Storey B', async () => {
    const out = await call('count_entities', { model_id: 'reach', type: 'IfcWall', group_by: 'storey' });
    expect(out.structuredContent).toMatchObject({
      groupBy: 'storey',
      groups: [{ key: 'Storey B', count: 1 }],
      total: 1,
    });
  });

  it('query_entities with in_storey matches wall under Storey B (1) and not Storey A (0)', async () => {
    const inB = await call('query_entities', { model_id: 'reach', type: 'IfcWall', in_storey: guid(32) });
    expect(inB.structuredContent).toMatchObject({ count: 1 });
    expect((inB.structuredContent?.entities as Array<{ expressId: number }>).map((e) => e.expressId)).toEqual([40]);

    const inA = await call('query_entities', { model_id: 'reach', type: 'IfcWall', in_storey: guid(31) });
    expect(inA.structuredContent).toMatchObject({ count: 0, entities: [] });
  });

  it('containment_chain walks through project-connected Storey B up to IfcProject', async () => {
    const chain = await call('containment_chain', { model_id: 'reach', express_id: 40 });
    const path = chain.structuredContent?.path as Array<{ expressId: number }>;
    expect(path.map((p) => p.expressId)).toEqual([1, 20, 32, 40]);
  });
});

describe('MCP geometry and diff tools exclude missing ($) quantities while keeping explicit 0. (#16209)', () => {
  it('geometry_volume and geometry_area return null and do not count missing ($), but count explicit 0.', async () => {
    const volMissing = await call('geometry_volume', { model_id: 'qty-missing', express_ids: [40, 41] });
    expect(volMissing.structuredContent).toMatchObject({
      total: 5,
      counted: 1,
      results: [{ expressId: 40, volume: 5 }, { expressId: 41, volume: null }],
    });
    expect(volMissing.structuredContent?.unconvertible).toBeUndefined();

    const volZero = await call('geometry_volume', { model_id: 'qty-zero', express_ids: [40, 41] });
    expect(volZero.structuredContent).toMatchObject({
      total: 5,
      counted: 2,
      results: [{ expressId: 40, volume: 5 }, { expressId: 41, volume: 0 }],
    });

    const areaMissing = await call('geometry_area', { model_id: 'qty-missing', express_ids: [40, 41] });
    expect(areaMissing.structuredContent).toMatchObject({
      total: 10,
      counted: 1,
      results: [{ expressId: 40, area: 10 }, { expressId: 41, area: null }],
    });

    const areaZero = await call('geometry_area', { model_id: 'qty-zero', express_ids: [40, 41] });
    expect(areaZero.structuredContent).toMatchObject({
      total: 10,
      counted: 2,
      results: [{ expressId: 40, area: 10 }, { expressId: 41, area: 0 }],
    });
  });

  it('geometry_bbox skips missing ($) without flagging unconvertible', async () => {
    const bboxMissing = await call('geometry_bbox', { model_id: 'qty-missing', express_ids: [40, 41] });
    expect(bboxMissing.structuredContent).toMatchObject({
      missing: 1,
      boxes: [
        { expressId: 40, bbox: { length: 4, width: null, height: null } },
        { expressId: 41, bbox: null },
      ],
    });
    expect(bboxMissing.structuredContent?.unconvertible).toBeUndefined();
  });

  it('model_diff by_content distinguishes missing ($) from explicit 0. in fingerprints', async () => {
    const diff = await call('model_diff', { a: 'qty-missing', b: 'qty-zero', by_content: true });
    const contentDiff = diff.structuredContent?.contentDiff as { counts: { modified: number } };
    expect(contentDiff.counts.modified).toBeGreaterThanOrEqual(1);
  });

  it('get_entity, get_entities_bulk, and entity resource serialize missing ($) as null and explicit 0. as 0', async () => {
    type QtySetRow = { name: string; quantities: Array<{ name: string; value: number | null }> };

    const entityMissing = await call('get_entity', { model_id: 'qty-missing', express_id: 41, include: ['quantities'] });
    const missingQs = (entityMissing.structuredContent?.quantities as QtySetRow[])[0].quantities;
    expect(missingQs.find((q) => q.name === 'GrossVolume')?.value).toBeNull();
    expect(missingQs.find((q) => q.name === 'GrossSideArea')?.value).toBeNull();

    const entityZero = await call('get_entity', { model_id: 'qty-zero', express_id: 41, include: ['quantities'] });
    const zeroQs = (entityZero.structuredContent?.quantities as QtySetRow[])[0].quantities;
    expect(zeroQs.find((q) => q.name === 'GrossVolume')?.value).toBe(0);
    expect(zeroQs.find((q) => q.name === 'GrossSideArea')?.value).toBe(0);

    const bulkMissing = await call('get_entities_bulk', {
      model_id: 'qty-missing',
      express_ids: [41],
      include: ['quantities'],
    });
    const bulkMissingEntities = bulkMissing.structuredContent?.entities as Record<string, { quantities: QtySetRow[] }>;
    expect(bulkMissingEntities[guid(41)].quantities[0].quantities.find((q) => q.name === 'GrossVolume')?.value).toBeNull();

    const bulkZero = await call('get_entities_bulk', {
      model_id: 'qty-zero',
      express_ids: [41],
      include: ['quantities'],
    });
    const bulkZeroEntities = bulkZero.structuredContent?.entities as Record<string, { quantities: QtySetRow[] }>;
    expect(bulkZeroEntities[guid(41)].quantities[0].quantities.find((q) => q.name === 'GrossVolume')?.value).toBe(0);

    const resources = buildDefaultResourceRegistry();
    const missingUri = `ifc-lite://model/qty-missing/entity/${guid(41)}`;
    const missingProvider = resources.matchProvider(missingUri);
    if (!missingProvider) throw new Error('expected entity resource provider for qty-missing');
    const missingText = (await missingProvider.read(missingUri, ctx))[0]?.text;
    if (typeof missingText !== 'string') throw new Error('expected text resource for qty-missing');
    const missingPayload = JSON.parse(missingText) as { quantities: QtySetRow[] };
    expect(missingPayload.quantities[0].quantities.find((q) => q.name === 'GrossVolume')?.value).toBeNull();

    const zeroUri = `ifc-lite://model/qty-zero/entity/${guid(41)}`;
    const zeroProvider = resources.matchProvider(zeroUri);
    if (!zeroProvider) throw new Error('expected entity resource provider for qty-zero');
    const zeroText = (await zeroProvider.read(zeroUri, ctx))[0]?.text;
    if (typeof zeroText !== 'string') throw new Error('expected text resource for qty-zero');
    const zeroPayload = JSON.parse(zeroText) as { quantities: QtySetRow[] };
    expect(zeroPayload.quantities[0].quantities.find((q) => q.name === 'GrossVolume')?.value).toBe(0);
  });

  it('quantity_diff omits all-missing ($) groups and distinguishes missing ($) from measured 0.', async () => {
    const missingBoth = await call('quantity_diff', {
      a: 'qty-only-missing',
      b: 'qty-only-missing',
      type: 'IfcWall',
      quantity: 'Volume',
    });
    expect(missingBoth.structuredContent?.rows).toEqual([]);

    const missingVsZero = await call('quantity_diff', {
      a: 'qty-only-missing',
      b: 'qty-only-zero',
      type: 'IfcWall',
      quantity: 'Volume',
    });
    expect(missingVsZero.structuredContent?.rows).toEqual([
      { key: 'IfcWall', left: null, right: 0, delta: null, deltaPct: null },
    ]);

    const zeroBoth = await call('quantity_diff', {
      a: 'qty-only-zero',
      b: 'qty-only-zero',
      type: 'IfcWall',
      quantity: 'Volume',
    });
    expect(zeroBoth.structuredContent?.rows).toEqual([
      { key: 'IfcWall', left: 0, right: 0, delta: 0, deltaPct: null },
    ]);
  });
});
