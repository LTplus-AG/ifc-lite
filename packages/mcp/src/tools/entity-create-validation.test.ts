/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-driven pre-write validation for `entity_create` (#16210 Repair 1).
 *
 * Drives the real `entity_create` tool and full `MCPServer` dispatch path
 * (importing only exports that already exist on `main` for revert-oracle
 * safety) to prove:
 *   - schema-specific instantiability (IFC2X3 concrete `IfcRepresentationContext`
 *     vs abstract `IfcProfileDef`, and the converse in IFC4X3);
 *   - unknown/abstract classes return `INVALID_INPUT`, never `INTERNAL_ERROR`;
 *   - plain enum strings (`"DIFFERENCE"`, `"AREA"`), wrong shapes (nested
 *     `IfcPolyline` coordinates, 2-component `IfcCartesianPointList3D` rows),
 *     surplus positional args, missing mandatory attributes, non-positive
 *     lengths/radii, unresolved `#N` refs, and wrong-type `#N` / SELECT entity
 *     references (existing and staged) are refused before mutating the overlay;
 *   - typed SELECT values (`["IfcLengthMeasure", 2]`) normalize and survive
 *     `model_save` without turning into `$`;
 *   - `mutation_batch` supports same-batch staged references and preserves
 *     expressId continuity across failed steps.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import type { CallToolResult } from '../protocol/index.js';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { HeadlessLikeBackend } from '../headless-backend.js';
import { loadIfcModel } from '../loader.js';
import { ToolExecutionError } from '../errors.js';
import { createMCPServer } from '../index.js';
import { mutationTools } from './mutate.js';
import { queryTools } from './query-tools.js';

const MODEL_4X3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m4x3.ifc','2027-01-02T00:00:00',(''),(''),'','','');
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
#81=IFCPROPERTYSET('0PSET00000000000000001',$,'Pset_WallCommon',$,(#82));
#82=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#83=IFCRELDEFINESBYPROPERTIES('0RELP00000000000000001',$,$,$,(#70),#81);
ENDSEC;
END-ISO-10303-21;
`;

const MODEL_2X3 = MODEL_4X3.replace("FILE_SCHEMA(('IFC4X3_ADD2'))", "FILE_SCHEMA(('IFC2X3'))");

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

async function session(file = 'm4x3.ifc'): Promise<void> {
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModel(join(tmp, file), { modelId: 'm' }));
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
  await writeFile(join(tmp, 'm4x3.ifc'), MODEL_4X3, 'utf-8');
  await writeFile(join(tmp, 'm2x3.ifc'), MODEL_2X3, 'utf-8');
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

  it('honours schema-specific instantiability in IFC2X3 vs IFC4X3', async () => {
    // IFC2X3: IfcRepresentationContext is concrete; IfcProfileDef is abstract; IfcRoad does not exist.
    await session('m2x3.ifc');
    const concrete2x3 = await call('entity_create', {
      type: 'IfcRepresentationContext',
      attributes: ['Model', 'Model'],
    });
    expect(concrete2x3.isError).toBeUndefined();
    expect(typeof (concrete2x3.structuredContent as { expressId: number }).expressId).toBe('number');

    // Omitted trailing optional attributes pad to full EXPRESS arity with $ on the concrete-type path.
    const empty2x3 = await call('entity_create', {
      type: 'IfcRepresentationContext',
      attributes: [],
    });
    expect(empty2x3.isError).toBeUndefined();
    const empty2x3Id = (empty2x3.structuredContent as { expressId: number }).expressId;
    const partial2x3 = await call('entity_create', {
      type: 'IfcRepresentationContext',
      attributes: ['Model'],
    });
    expect(partial2x3.isError).toBeUndefined();
    const partial2x3Id = (partial2x3.structuredContent as { expressId: number }).expressId;
    const saved2x3 = join(tmp, 'concrete-2x3-arity.ifc');
    expect((await call('model_save', { file_path: saved2x3 })).isError).toBeUndefined();
    const text2x3 = await readFile(saved2x3, 'utf-8');
    expect(text2x3).toMatch(new RegExp(`#${empty2x3Id}\\s*=\\s*IFCREPRESENTATIONCONTEXT\\(\\$\\s*,\\$\\)`));
    expect(text2x3).toMatch(new RegExp(`#${partial2x3Id}\\s*=\\s*IFCREPRESENTATIONCONTEXT\\('Model',\\$\\)`));

    const abstract2x3 = await call('entity_create', {
      type: 'IfcProfileDef',
      attributes: ['.AREA.', null],
    });
    expect(abstract2x3.isError).toBe(true);
    expect(abstract2x3.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    const wrongSchemaClass = await call('entity_create', {
      type: 'IfcRoad',
      attributes: ['1Road00000000000000001'],
    });
    expect(wrongSchemaClass.isError).toBe(true);
    expect(wrongSchemaClass.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    // IFC4X3: converse — IfcRepresentationContext is abstract; IfcProfileDef is concrete.
    await session('m4x3.ifc');
    const abstract4x3 = await call('entity_create', {
      type: 'IfcRepresentationContext',
      attributes: ['Model', 'Model'],
    });
    expect(abstract4x3.isError).toBe(true);
    expect(abstract4x3.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    const concrete4x3 = await call('entity_create', {
      type: 'IfcProfileDef',
      attributes: ['.AREA.', null],
    });
    expect(concrete4x3.isError).toBeUndefined();
  });

  it('returns INVALID_INPUT (not INTERNAL_ERROR) for unknown and abstract classes via MCPServer', async () => {
    const registry = new InMemoryModelRegistry();
    registry.add(await loadIfcModel(join(tmp, 'm4x3.ifc'), { modelId: 'm' }));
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

  it('refuses surplus positional args, omitted mandatory slots, nested IfcPolyline coords, and 2D IfcCartesianPointList3D rows', async () => {
    await session();

    // Surplus positional argument past schema length.
    const surplus = await call('entity_create', {
      type: 'IfcCircleProfileDef',
      attributes: ['.AREA.', null, null, 0.5, 'extra'],
    });
    expect(surplus.isError).toBe(true);
    expect(surplus.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    // Omitted mandatory attributes (null, "$", and truncated array) plus non-derived "*".
    for (const badAttrs of [
      ['.AREA.', null, null, null],
      ['.AREA.', null, null, '$'],
      ['.AREA.', null, null, '*'],
      ['.AREA.'],
    ]) {
      const res = await call('entity_create', { type: 'IfcCircleProfileDef', attributes: badAttrs });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({
        code: 'INVALID_INPUT',
        details: { type: 'IfcCircleProfileDef', attribute: 'Radius', index: 3 },
      });
    }

    // "*" is also refused on non-derived optional slots and on attributes[0] even when global_id is supplied.
    const nonDerivedOptionalStar = await call('entity_create', {
      type: 'IfcCircleProfileDef',
      attributes: ['.AREA.', '*', null, 0.5],
    });
    expect(nonDerivedOptionalStar.isError).toBe(true);
    expect(nonDerivedOptionalStar.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcCircleProfileDef', attribute: 'ProfileName', index: 1 },
    });

    const starWithGlobalId = await call('entity_create', {
      type: 'IfcWall',
      global_id: '1StarSlot0Test00000001',
      attributes: ['*'],
    });
    expect(starWithGlobalId.isError).toBe(true);
    expect(starWithGlobalId.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcWall', attribute: 'GlobalId', index: 0 },
    });

    // "*", unbalanced quotes, and invalid ISO 10303-21 padding bits inside IfcPixelTexture.Pixel are refused before staging.
    for (const badPixel of [['*'], ['"0FF'], ['0FF"'], ['3A'], ['1'], ['2'], ['3']]) {
      const pixelBad = await call('entity_create', {
        type: 'IfcPixelTexture',
        attributes: [true, true, null, null, null, 1, 1, 1, badPixel],
      });
      expect(pixelBad.isError).toBe(true);
      expect(pixelBad.structuredContent).toMatchObject({
        code: 'INVALID_INPUT',
        details: { type: 'IfcPixelTexture', attribute: 'Pixel', index: 8 },
      });
    }

    const missingBoolOp = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: [null, '#10', '#10'],
    });
    expect(missingBoolOp.isError).toBe(true);
    expect(missingBoolOp.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcBooleanResult', attribute: 'Operator', index: 0 },
    });

    // Nested coordinate arrays on IfcPolyline instead of point references.
    const nestedPoly = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
    });
    expect(nestedPoly.isError).toBe(true);
    expect(nestedPoly.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcPolyline', attribute: 'Points', index: 0 },
    });

    // IfcCartesianPointList3D requires 3 components per row (not 2 or 4).
    const bad2dRow = await call('entity_create', {
      type: 'IfcCartesianPointList3D',
      attributes: [[[0, 0], [1, 0]]],
    });
    expect(bad2dRow.isError).toBe(true);
    expect(bad2dRow.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcCartesianPointList3D', attribute: 'CoordList', index: 0 },
    });

    const bad4dRow = await call('entity_create', {
      type: 'IfcCartesianPointList3D',
      attributes: [[[0, 0, 0, 1]]],
    });
    expect(bad4dRow.isError).toBe(true);
    expect(bad4dRow.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });

    // Positive controls: valid 3D point list and STEP derived "*" on IfcSIUnit.
    const good3dList = await call('entity_create', {
      type: 'IfcCartesianPointList3D',
      attributes: [[[0, 0, 0], [1, 0, 0], [1, 1, 0]]],
    });
    expect(good3dList.isError).toBeUndefined();

    const goodUnit = await call('entity_create', {
      type: 'IfcSIUnit',
      attributes: ['*', '.LENGTHUNIT.', null, '.METRE.'],
    });
    expect(goodUnit.isError).toBeUndefined();

    const goodPixel = await call('entity_create', {
      type: 'IfcPixelTexture',
      attributes: [true, true, null, null, null, 1, 1, 1, ['0', '30', '31', '23b', '0FF']],
    });
    expect(goodPixel.isError).toBeUndefined();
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

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });
  });

  it('validates reference existence, entity subtype, and SELECT membership for existing and staged entities', async () => {
    await session();

    // Absent entity #99999.
    const unresolved = await call('entity_create', {
      type: 'IfcExtrudedAreaSolid',
      attributes: ['#99999', '#10', '#9', 1],
    });
    expect(unresolved.isError).toBe(true);
    expect(unresolved.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { type: 'IfcExtrudedAreaSolid', attribute: 'SweptArea', index: 0, unresolvedRef: 99999 },
    });

    // Existing entity of the WRONG type: #9 is IfcDirection, not IfcCartesianPoint.
    const wrongPointType = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [['#9', '#4']],
    });
    expect(wrongPointType.isError).toBe(true);
    expect(wrongPointType.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: 9, referencedType: 'IfcDirection' },
    });

    // Existing entity outside SELECT IfcBooleanOperand (#10 is IfcAxis2Placement3D).
    const wrongBoolOperand = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['.DIFFERENCE.', '#10', '#9'],
    });
    expect(wrongBoolOperand.isError).toBe(true);
    expect(wrongBoolOperand.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: 10, referencedType: 'IfcAxis2Placement3D' },
    });

    expect(await pendingState()).toEqual({ count: 0, text: 'No pending mutations.' });

    // Staged positive controls (inheritance + SELECT membership).
    const p1 = (await call('entity_create', { type: 'IfcCartesianPoint', attributes: [[0, 0]] })).structuredContent as { expressId: number };
    const p2 = (await call('entity_create', { type: 'IfcCartesianPoint', attributes: [[1, 0]] })).structuredContent as { expressId: number };
    expect((await call('entity_create', { type: 'IfcPolyline', attributes: [[`#${p1.expressId}`, `#${p2.expressId}`]] })).isError).toBeUndefined();

    const stagedDir = (await call('entity_create', { type: 'IfcDirection', attributes: [[1, 0, 0]] })).structuredContent as { expressId: number };
    const wrongStagedPoint = await call('entity_create', {
      type: 'IfcPolyline',
      attributes: [[`#${stagedDir.expressId}`, `#${p1.expressId}`]],
    });
    expect(wrongStagedPoint.isError).toBe(true);
    expect(wrongStagedPoint.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: stagedDir.expressId, referencedType: 'IfcDirection' },
    });

    const circle = (await call('entity_create', { type: 'IfcCircleProfileDef', attributes: ['.AREA.', null, null, 0.5] })).structuredContent as { expressId: number };
    const solid1 = (await call('entity_create', { type: 'IfcExtrudedAreaSolid', attributes: [`#${circle.expressId}`, '#10', '#9', 3.5] })).structuredContent as { expressId: number };
    const solid2 = (await call('entity_create', { type: 'IfcExtrudedAreaSolid', attributes: [`#${circle.expressId}`, '#10', '#9', 2.0] })).structuredContent as { expressId: number };

    // Staged entity outside IfcBooleanOperand (IfcCircleProfileDef is not a solid/boolean operand).
    const wrongStagedOperand = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['.DIFFERENCE.', `#${solid1.expressId}`, `#${circle.expressId}`],
    });
    expect(wrongStagedOperand.isError).toBe(true);
    expect(wrongStagedOperand.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: circle.expressId, referencedType: 'IfcCircleProfileDef' },
    });

    // Valid staged solids (IfcExtrudedAreaSolid -> IfcSolidModel in IfcBooleanOperand) succeed.
    const validBool = await call('entity_create', {
      type: 'IfcBooleanResult',
      attributes: ['.DIFFERENCE.', `#${solid1.expressId}`, `#${solid2.expressId}`],
    });
    expect(validBool.isError).toBeUndefined();

    // Tombstoned entity cannot be referenced.
    expect((await call('entity_delete', { express_id: 70 })).isError).toBeUndefined();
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

  it('type-checks deferredEntityIndex atoms and retyped overlay entities', async () => {
    // (a) Deferred property atom (#82 = IfcPropertySingleValue): absent from entityIndex.byId, present in deferredEntityIndex.
    const bytes = new TextEncoder().encode(MODEL_4X3);
    const deferredStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, {
      deferPropertyAtomIndex: true,
      disableWorkerScan: true,
    });
    expect(deferredStore.entityIndex.byId.has(82)).toBe(false);
    expect(deferredStore.deferredEntityIndex?.has(82)).toBe(true);

    const deferredBackend = new HeadlessLikeBackend(deferredStore, 'deferred.ifc', 'def');
    ctx = {
      registry: new InMemoryModelRegistry(),
      scope: fullScope(),
      progress: NOOP_PROGRESS,
      log: SILENT_LOGGER,
      signal: new AbortController().signal,
      config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
    };
    ctx.registry.add({
      id: 'def',
      name: 'deferred.ifc',
      store: deferredStore,
      backend: deferredBackend,
      bim: createBimContext({ backend: deferredBackend }),
      loadedAt: Date.now(),
    });

    const deferredWrongPoint = await call('entity_create', {
      model_id: 'def',
      type: 'IfcPolyline',
      attributes: [['#82', '#4']],
    });
    expect(deferredWrongPoint.isError).toBe(true);
    expect(deferredWrongPoint.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: 82, referencedType: 'IfcPropertySingleValue' },
    });

    const deferredWrongOperand = await call('entity_create', {
      model_id: 'def',
      type: 'IfcBooleanResult',
      attributes: ['.DIFFERENCE.', '#82', '#10'],
    });
    expect(deferredWrongOperand.isError).toBe(true);
    expect(deferredWrongOperand.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: 82, referencedType: 'IfcPropertySingleValue' },
    });

    // Positive control: deferred IfcPropertySingleValue IS valid inside IfcPropertySet.HasProperties.
    const deferredValidPset = await call('entity_create', {
      model_id: 'def',
      type: 'IfcPropertySet',
      attributes: ['1PsetDeferred000000001', null, 'Pset_Deferred', null, ['#82']],
    });
    expect(deferredValidPset.isError).toBeUndefined();

    // (b) Retyped entities use their effective overlay type, not their original type.
    await session();
    const editor = ctx.registry.get('m')!.backend.ensureEditor();
    const wall2 = (await call('entity_create', {
      type: 'IfcWall',
      attributes: ['1WallRetypeHost0000001', null, 'Host', null, null, null, null, null, null],
    })).structuredContent as { expressId: number };
    // Initially #70 is IfcWall -> invalid as IfcRelVoidsElement.RelatedOpeningElement.
    const beforeRetype = await call('entity_create', {
      type: 'IfcRelVoidsElement',
      attributes: ['1RelBeforeRetype000001', null, null, null, `#${wall2.expressId}`, '#70'],
    });
    expect(beforeRetype.isError).toBe(true);
    expect(beforeRetype.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: 70, referencedType: 'IfcWall' },
    });

    // Retype #70 to IfcOpeningElement -> now accepted as RelatedOpeningElement.
    editor.setEntityType(70, 'IfcOpeningElement');
    const afterRetype = await call('entity_create', {
      type: 'IfcRelVoidsElement',
      attributes: ['1RelAfterRetype0000001', null, null, null, `#${wall2.expressId}`, '#70'],
    });
    expect(afterRetype.isError).toBeUndefined();

    // Retype a staged IfcOpeningElement to IfcWall -> now refused as RelatedOpeningElement.
    const stagedOpening = (await call('entity_create', {
      type: 'IfcOpeningElement',
      attributes: ['1OpenRetypeAway0000001', null, 'Open', null, null, null, null, null, null],
    })).structuredContent as { expressId: number };
    editor.setEntityType(stagedOpening.expressId, 'IfcWall');
    const refusedStagedRetype = await call('entity_create', {
      type: 'IfcRelVoidsElement',
      attributes: ['1RelRefusedStaged00001', null, null, null, `#${wall2.expressId}`, `#${stagedOpening.expressId}`],
    });
    expect(refusedStagedRetype.isError).toBe(true);
    expect(refusedStagedRetype.structuredContent).toMatchObject({
      code: 'INVALID_INPUT',
      details: { referencedId: stagedOpening.expressId, referencedType: 'IfcWall' },
    });
  });

  it('refuses unsupported aggregate SELECT members and preserves exact integers and typed tokens on save', async () => {
    await session();

    // Ambiguous bare number on IfcValue is refused instead of silently saving "$".
    const bareNumber = await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Width', null, 2, null],
    });
    expect(bareNumber.isError).toBe(true);
    expect(bareNumber.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });

    // Aggregate-valued defined-type SELECT members that StepExporter cannot serialize are refused.
    for (const badAggregate of [
      ['IfcComplexNumber', [1, 2]],
      { typed: { type: 'IfcComplexNumber', value: [1, 2] } },
      'IFCCOMPLEXNUMBER((1.,2.))',
      ['IfcCompoundPlaneAngleMeasure', [45, 30, 0]],
    ]) {
      const res = await call('entity_create', {
        type: 'IfcPropertySingleValue',
        attributes: ['Complex', null, badAggregate, null],
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
    }

    // Invalid constrained typed values and non-integer strings on integer slots are refused.
    for (const badTyped of [
      ['IfcPositiveLengthMeasure', -2],
      ['IfcPositiveInteger', '-9007199254740993'],
      ['IfcInteger', '2.5'],
    ]) {
      const res = await call('entity_create', {
        type: 'IfcPropertySingleValue',
        attributes: ['Bad', null, badTyped, null],
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({ code: 'INVALID_INPUT' });
    }

    // Valid tuples and explicit typed strings (including > MAX_SAFE_INTEGER exact digits) survive model_save intact.
    const tupleLen = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Width', null, ['IfcLengthMeasure', 2], null],
    })).structuredContent as { expressId: number };
    const explicitLen = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Height', null, 'IFCLENGTHMEASURE(2.)', null],
    })).structuredContent as { expressId: number };
    const bigIntStr = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['BigId', null, 'IFCINTEGER(9007199254740993)', null],
    })).structuredContent as { expressId: number };
    const bigPosTuple = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['BigPos', null, ['IfcPositiveInteger', '9007199254740993'], null],
    })).structuredContent as { expressId: number };
    const explicitBool = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Flag', null, 'IFCBOOLEAN(.T.)', null],
    })).structuredContent as { expressId: number };
    const explicitLabel = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Mat', null, "IFCLABEL('Steel')", null],
    })).structuredContent as { expressId: number };
    // Typed STEP strings with ISO 10303-21 escape directives decode before staging so saving does not double backslashes.
    const escapedLabel = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Umlaut', null, "IFCLABEL('\\X2\\00E4\\X0\\')", null],
    })).structuredContent as { expressId: number };
    // Omitted trailing DERIVE + optional attributes pad as *, $ (never dropped or $ for DERIVE).
    const baseProfile = (await call('entity_create', {
      type: 'IfcCircleProfileDef',
      attributes: ['.AREA.', null, null, 0.5],
    })).structuredContent as { expressId: number };
    const mirroredOmitted = (await call('entity_create', {
      type: 'IfcMirroredProfileDef',
      attributes: ['.AREA.', null, `#${baseProfile.expressId}`],
    })).structuredContent as { expressId: number };
    // String-backed SELECT token looking like an enum (".AREA.") exports as IFCDESCRIPTIVEMEASURE('.AREA.'), never $.
    const textIndentDot = (await call('entity_create', {
      type: 'IfcTextStyleTextModel',
      attributes: ['.AREA.', null, null, null, null, null, null],
    })).structuredContent as { expressId: number };
    // Reserved STEP token "*" inside a STRING list exports quoted as ('*'), never bare (*).
    const postalStar = (await call('entity_create', {
      type: 'IfcPostalAddress',
      attributes: [null, null, null, null, ['*'], null, null, null, null, null],
    })).structuredContent as { expressId: number };
    // Accepted BINARY values (bare hex or double-quoted) save as ISO 10303-21 BINARY literals ("0FF"), not quoted strings.
    const pixelBare = (await call('entity_create', {
      type: 'IfcPixelTexture',
      attributes: [true, true, null, null, null, 1, 1, 1, ['0FF']],
    })).structuredContent as { expressId: number };
    const pixelQuoted = (await call('entity_create', {
      type: 'IfcPixelTexture',
      attributes: [true, true, null, null, null, 1, 1, 1, ['"0FF"']],
    })).structuredContent as { expressId: number };
    const binaryProp = (await call('entity_create', {
      type: 'IfcPropertySingleValue',
      attributes: ['Bin', null, ['IfcBinary', '0ff'], null],
    })).structuredContent as { expressId: number };

    const outPath = join(tmp, 'select-roundtrip.ifc');
    const saved = await call('model_save', { file_path: outPath });
    expect(saved.isError).toBeUndefined();
    const text = await readFile(outPath, 'utf-8');
    expect(text).toMatch(new RegExp(`#${tupleLen.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('Width',\\$,IFCLENGTHMEASURE\\(2\\.\\),\\$\\)`));
    expect(text).toMatch(new RegExp(`#${explicitLen.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('Height',\\$,IFCLENGTHMEASURE\\(2\\.\\),\\$\\)`));
    expect(text).toMatch(new RegExp(`#${bigIntStr.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('BigId',\\$,IFCINTEGER\\(9007199254740993\\),\\$\\)`));
    expect(text).toMatch(new RegExp(`#${bigPosTuple.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('BigPos',\\$,IFCPOSITIVEINTEGER\\(9007199254740993\\),\\$\\)`));
    expect(text).toMatch(new RegExp(`#${explicitBool.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('Flag',\\$,IFCBOOLEAN\\(\\.T\\.\\),\\$\\)`));
    expect(text).toMatch(new RegExp(`#${explicitLabel.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('Mat',\\$,IFCLABEL\\('Steel'\\),\\$\\)`));
    expect(text).toContain(`#${escapedLabel.expressId}=IFCPROPERTYSINGLEVALUE('Umlaut',$,IFCLABEL('\\X2\\00E4\\X0\\'),$);`);
    expect(text).toMatch(new RegExp(`#${mirroredOmitted.expressId}\\s*=\\s*IFCMIRROREDPROFILEDEF\\(\\.AREA\\.,\\$,#${baseProfile.expressId},\\*,\\$\\)`));
    expect(text).toMatch(new RegExp(`#${textIndentDot.expressId}\\s*=\\s*IFCTEXTSTYLETEXTMODEL\\(IFCDESCRIPTIVEMEASURE\\('\\.AREA\\.'\\),\\$,\\$,\\$,\\$,\\$,\\$\\)`));
    expect(text).toMatch(new RegExp(`#${postalStar.expressId}\\s*=\\s*IFCPOSTALADDRESS\\(\\$\\s*,\\$\\s*,\\$\\s*,\\$\\s*,\\('\\*'\\),\\$,\\$,\\$,\\$,\\$\\)`));
    expect(text).toMatch(new RegExp(`#${pixelBare.expressId}\\s*=\\s*IFCPIXELTEXTURE\\(\\.T\\.,\\.T\\.,\\$,\\$,\\$,1,1,1,\\("0FF"\\)\\)`));
    expect(text).toMatch(new RegExp(`#${pixelQuoted.expressId}\\s*=\\s*IFCPIXELTEXTURE\\(\\.T\\.,\\.T\\.,\\$,\\$,\\$,1,1,1,\\("0FF"\\)\\)`));
    expect(text).toMatch(new RegExp(`#${binaryProp.expressId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\('Bin',\\$,IFCBINARY\\("0FF"\\),\\$\\)`));
  });

  it('supports same-batch staged references and preserves expressId continuity across failed steps in mutation_batch', async () => {
    await session();
    // Highest source expressId in MODEL_4X3 is #83, so the first created entity gets #84.
    const batch = await call('mutation_batch', {
      operations: [
        { tool: 'entity_create', args: { type: 'IfcCircleProfileDef', attributes: ['.AREA.', null, null, 0.5] } },
        { tool: 'entity_create', args: { type: 'IfcCircleProfileDef', attributes: ['AREA', null, null, 0.5] } },
        { tool: 'entity_create', args: { type: 'IfcWallx', attributes: [] } },
        { tool: 'entity_create', args: { type: 'IfcExtrudedAreaSolid', attributes: ['#84', '#10', '#9', 2.5] } },
      ],
    });
    const results = (
      batch.structuredContent as { results: Array<{ ok: boolean; result?: { expressId?: number }; error?: string }> }
    ).results;
    expect(results.map((r) => r.ok)).toEqual([true, false, false, true]);
    expect(results[0].result?.expressId).toBe(84);
    expect(results[1].error).toContain('.AREA.');
    expect(results[2].error).toMatch(/IfcWallx/);
    // Failed steps must not allocate or skip expressIds: step 4 gets #85 and resolves #84 from step 1.
    expect(results[3].result?.expressId).toBe(85);
    expect((await pendingState()).count).toBe(2);
  });
});
