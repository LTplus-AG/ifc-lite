/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-driven pre-write validation for `entity_create` (#16210 Repair 1).
 *
 * Drives the real `entity_create` tool and full `MCPServer` dispatch path
 * (importing only exports that already exist on `main` for revert-oracle
 * safety) to prove invalid enum strings, wrong argument shapes, non-positive
 * lengths/radii, unresolved `#N` references, and unknown/abstract classes are
 * refused with `INVALID_INPUT` before mutating the session overlay.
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
import { ToolExecutionError } from '../errors.js';
import { createMCPServer } from '../index.js';
import { mutationTools } from './mutate.js';
import { queryTools } from './query-tools.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJ00000000000000001',$,'Proj',$,$,$,$,(#2),#5);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCUNITASSIGNMENT((#6,#7,#8));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#9=IFCDIRECTION((0.,0.,1.));
#10=IFCAXIS2PLACEMENT3D(#4,$,$);
#70=IFCWALL('0WALL00000000000000001',$,'Wall',$,$,$,$,'W-1',$);
ENDSEC;
END-ISO-10303-21;
`;

let tmp: string;
let ctx: ToolContext;

const TOOLS = [...mutationTools, ...queryTools];

async function call(name: string, input: Record<string, unknown>): Promise<CallToolResult> {
  const found = TOOLS.find((t) => t.name === name);
  if (!found) throw new Error(`${name} not registered`);
  try {
    return await found.handler(input, ctx);
  } catch (err) {
    if (err instanceof ToolExecutionError) return err.toToolResult();
    throw err;
  }
}

async function session(): Promise<void> {
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModel(join(tmp, 'm.ifc'), { modelId: 'm' }));
}

async function pendingState(): Promise<{ count: number; text: string }> {
  const diff = await call('mutation_diff', {});
  return {
    count: (diff.structuredContent as { count: number }).count,
    text: (diff.content?.[0] as { text?: string } | undefined)?.text ?? '',
  };
}

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-entity-create-val-'));
  await writeFile(join(tmp, 'm.ifc'), MODEL, 'utf-8');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('entity_create schema validation (#16210 Repair 1)', () => {
  it('explains dot-wrapped STEP enum syntax in its tool description', () => {
    const tool = mutationTools.find((t) => t.name === 'entity_create');
    expect(tool?.description).toContain('.DIFFERENCE.');
    expect(tool?.description).toContain('.AREA.');
  });

  it('returns INVALID_INPUT (not INTERNAL_ERROR) for unknown and abstract classes via MCPServer', async () => {
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(join(tmp, 'm.ifc'), { modelId: 'm' }));
    const server = createMCPServer({
      registry,
      scope: fullScope(),
      config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
    });
    const channel = { progress: NOOP_PROGRESS, signal: new AbortController().signal };

    const unknown = await server.callTool(
      { name: 'entity_create', arguments: { type: 'IfcWallx', attributes: [] } },
      channel,
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
    expect(unknown.structuredContent?.code).not.toBe('INTERNAL_ERROR');
    expect(unknown.structuredContent?.message).toMatch(/IfcWallx/);

    const abstractRes = await server.callTool(
      { name: 'entity_create', arguments: { type: 'IfcProduct', attributes: [] } },
      channel,
    );
    expect(abstractRes.isError).toBe(true);
    expect(abstractRes.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
    expect(abstractRes.structuredContent?.code).not.toBe('INTERNAL_ERROR');

    const diff = await server.callTool({ name: 'mutation_diff', arguments: {} }, channel);
    expect(diff.content?.[0]).toMatchObject({ text: 'No pending mutations.' });
  });

  it('refuses plain enum strings ("DIFFERENCE", "AREA") with STEP dot-syntax guidance and leaves session untouched', async () => {
    await session();

    const badArea = await call('entity_create', {
      type: 'IfcRectangleProfileDef',
      attributes: ['AREA', null, null, 4, 3],
    });
    expect(badArea.isError).toBe(true);
    expect(badArea.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcRectangleProfileDef', attribute: 'ProfileType', index: 0 },
    });
    expect(String(badArea.structuredContent?.message)).toContain('.AREA.');

    const badDiff = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['DIFFERENCE', '#10', '#10'],
    });
    expect(badDiff.isError).toBe(true);
    expect(badDiff.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcBooleanResult', attribute: 'Operator', index: 0 },
    });
    expect(String(badDiff.structuredContent?.message)).toContain('.DIFFERENCE.');

    const badEnumVal = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['.BOGUS.', '#10', '#10'],
    });
    expect(badEnumVal.isError).toBe(true);
    expect(badEnumVal.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });
  });

  it('refuses wrong argument shapes such as nested coordinates on IfcPolyline', async () => {
    await session();

    const nestedPoly = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
    });
    expect(nestedPoly.isError).toBe(true);
    expect(nestedPoly.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcPolyline', attribute: 'Points', index: 0 },
    });
    expect(String(nestedPoly.structuredContent?.message)).toMatch(/IfcCartesianPoint.*#N|#N.*IfcCartesianPoint/);

    const shortPoly = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [['#4']],
    });
    expect(shortPoly.isError).toBe(true);
    expect(shortPoly.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });
  });

  it('refuses non-positive lengths and radii (e.g. IfcCircleProfileDef radius -1 or 0)', async () => {
    await session();

    for (const badRadius of [-1, 0]) {
      const res = await call('entity_create', {
        type: 'IfcCircleProfileDef',
        attributes: ['.AREA.', null, null, badRadius],
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({
        code: 'INVALID_INPUT',
        details: { type: 'IfcCircleProfileDef', attribute: 'Radius', index: 3 },
      });
      expect(String(res.structuredContent?.message)).toMatch(/IfcPositiveLengthMeasure/);
    }

    const badDepth = await call('entity_create', {
      type: 'IfcExtrudedAreaSolid',
      attributes: ['#4', '#10', '#9', -2.5],
    });
    expect(badDepth.isError).toBe(true);
    expect(badDepth.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcExtrudedAreaSolid', attribute: 'Depth', index: 3 },
    });

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });
  });

  it('refuses unresolved #N references (absent or deleted) while allowing valid staged references', async () => {
    await session();

    // Absent entity #99999 on a direct entity-typed slot.
    const unresolved = await call('entity_create', {
      type: 'IfcExtrudedAreaSolid',
      attributes: ['#99999', '#10', '#9', 1],
    });
    expect(unresolved.isError).toBe(true);
    expect(unresolved.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcExtrudedAreaSolid', attribute: 'SweptArea', index: 0, unresolvedRef: 99999 },
    });
    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });

    // Valid staged reference control: create points, polyline, profile, and solid referencing overlay IDs.
    const p1 = await call('entity_create', { type: 'IfcCartesianPoint', attributes: [[0, 0]] });
    const p2 = await call('entity_create', { type: 'IfcCartesianPoint', attributes: [[1, 0]] });
    expect(p1.isError).toBeUndefined();
    expect(p2.isError).toBeUndefined();
    const p1Id = (p1.structuredContent as { expressId: number }).expressId;
    const p2Id = (p2.structuredContent as { expressId: number }).expressId;

    const poly = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [[`#${p1Id}`, `#${p2Id}`]],
    });
    expect(poly.isError).toBeUndefined();

    const circle = await call('entity_create', {
      type: 'IfcCircleProfileDef',
      attributes: ['.AREA.', null, null, 0.5],
    });
    expect(circle.isError).toBeUndefined();
    const circleId = (circle.structuredContent as { expressId: number }).expressId;

    const solid = await call('entity_create', {
      type: 'IfcExtrudedAreaSolid',
      attributes: [`#${circleId}`, '#10', '#9', 3.5],
    });
    expect(solid.isError).toBeUndefined();
    const solidId = (solid.structuredContent as { expressId: number }).expressId;

    // Unresolved #99999 on an entity-only SELECT slot (IfcBooleanResult.SecondOperand).
    const badBoolRef = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['.DIFFERENCE.', `#${solidId}`, '#99999'],
    });
    expect(badBoolRef.isError).toBe(true);
    expect(badBoolRef.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcBooleanResult', attribute: 'SecondOperand', index: 2, unresolvedRef: 99999 },
    });

    // Deleted (tombstoned) entity cannot be referenced either.
    const del = await call('entity_delete', { express_id: 70 });
    expect(del.isError).toBeUndefined();
    const refDeleted = await call('entity_create', {
      type: 'IfcRelAggregates',
      attributes: ['1RelDeletedRef00000001', null, null, null, '#1', ['#70']],
    });
    expect(refDeleted.isError).toBe(true);
    expect(refDeleted.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { unresolvedRef: 70 },
    });
  });

  it('reports invalid entity_create steps as failed inside mutation_batch without queuing them', async () => {
    await session();
    const batch = await call('mutation_batch', {
      operations: [
        { tool: 'entity_create', args: { type: 'IfcCircleProfileDef', attributes: ['.AREA.', null, null, 0.5] } },
        { tool: 'entity_create', args: { type: 'IfcCircleProfileDef', attributes: ['AREA', null, null, 0.5] } },
        { tool: 'entity_create', args: { type: 'IfcWallx', attributes: [] } },
      ],
    });
    const results = (batch.structuredContent as { results: Array<{ ok: boolean; error?: string }> }).results;
    expect(results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(results[1].error).toContain('.AREA.');
    expect(results[2].error).toMatch(/IfcWallx/);
    expect((await pendingState()).count).toBe(1);
  });
});
