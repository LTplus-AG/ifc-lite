/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live-session MCP undo of type-changing single-property updates preserves the
 * prior value, PropertyValueType, IFC dataType, and IFC unit reference across
 * live overlay, STEP export (with sibling pset rewrite), and reopen.
 *
 * Serialized overlays (`snapshotOverlay`/`restoreOverlay`) do not persist
 * in-memory compound records, but each record names the type and unit before
 * its edit (#14668). In a history of an earlier version, without them, raw
 * `UPDATE_PROPERTY` replay refuses incompatible value/type pairs atomically
 * rather than corrupting exports.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { EntityNode } from '@ifc-lite/query';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { ToolErrorCode } from '../errors.js';
import { loadIfcModel } from '../loader.js';
import { exportTools } from './export.js';
import { mutationTools } from './mutate.js';
import { undoPendingMutations } from './mutation-undo.js';
import { scriptTools } from './script-run.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');
const FZK_FIXTURE = resolve(REPO_ROOT, 'apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc');
const SNAPSHOT_HASH = 'a'.repeat(64);

/** The snapshot as an earlier version wrote it: records without the type and unit before the edit (#14668). */
function earlierVersion(snapshot: string): string {
  const saved = JSON.parse(snapshot) as OverlaySnapshotV1;
  for (const row of saved.journal) { delete row.oldFromFile; delete row.oldValueType; delete row.oldUnit; }
  return JSON.stringify(saved);
}

const SYNTHETIC_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('type-change-undo.ifc','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10= IFCWALL('0000000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);
#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);
#22= IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('W-01'),$);
#23= IFCPROPERTYSINGLEVALUE('LogicalUnknown',$,IFCLOGICAL(.U.),$);
#24= IFCPROPERTYSINGLEVALUE('UnsetProp',$,$,$);
#25= IFCPROPERTYSINGLEVALUE('ClearHeight',$,IFCLENGTHMEASURE(2.75),#31);
#26= IFCPROPERTYSET('0000000000000000000026',$,'Pset_WallCommon',$,(#20,#21,#22,#23,#24,#25));
#27= IFCRELDEFINESBYPROPERTIES('0000000000000000000027',$,$,$,(#10),#26);
ENDSEC;
END-ISO-10303-21;
`;

const TOOLS = [...mutationTools, ...exportTools, ...scriptTools];
function tool(name: string) {
  const found = TOOLS.find(t => t.name === name);
  if (!found) throw new Error(`Tool not found: ${name}`);
  return found;
}

async function parseStep(text: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

function findProperty(store: IfcDataStore, expressId: number, pset: string, prop: string) {
  return new EntityNode(store, expressId).properties()
    .find(set => set.name === pset)?.properties
    .find(p => p.name === prop);
}

let tmp: string;
let syntheticPath: string;
let exportSeq = 0;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-undo-type-change-'));
  syntheticPath = join(tmp, 'synthetic.ifc');
  await writeFile(syntheticPath, SYNTHETIC_IFC, 'utf8');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function openSession(modelPath: string) {
  const ctx: ToolContext = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp, dirname(FZK_FIXTURE)] },
  };
  const model = await loadIfcModel(modelPath, { modelId: 'm' });
  ctx.registry.add(model);
  return { ctx, model };
}

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const res = await tool(name).handler(input, ctx);
  expect(res.isError, `${name}: ${JSON.stringify(res.structuredContent)}`).toBeUndefined();
  return res;
}

async function exportAndReopen(ctx: ToolContext): Promise<{ text: string; store: IfcDataStore }> {
  const outPath = join(tmp, `export-${exportSeq++}.ifc`);
  await call(ctx, 'export_ifc', { model_id: 'm', file_path: outPath });
  const text = await readFile(outPath, 'utf8');
  const store = await parseStep(text);
  return { text, store };
}

describe('MCP undo of type-changing single-property edits on real AC20-FZK-Haus.ifc', () => {
  it('preserves #15042 ArchiCADProperties.Typ IFCLABEL(Wand) after 90 -> undo with sibling pset rewrite', async () => {
    const { ctx, model } = await openSession(FZK_FIXTURE);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 15042, pset: 'ArchiCADProperties', name: 'SiblingRewrite', value: 'keep',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 15042, pset: 'ArchiCADProperties', name: 'Typ', value: 90,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });

    const view = model.backend.getMutationView()!;
    expect(view.getPropertyMutation(15042, 'ArchiCADProperties', 'Typ')).toBeUndefined();
    const live = view.getForEntity(15042).find(s => s.name === 'ArchiCADProperties')?.properties.find(p => p.name === 'Typ');
    expect(live).toMatchObject({ name: 'Typ', value: 'Wand', type: PropertyValueType.String, dataType: 'IFCLABEL' });

    const { text, store } = await exportAndReopen(ctx);
    expect(text).toContain("#15100= IFCPROPERTYSINGLEVALUE('Typ',$,IFCLABEL('Wand'),$);");
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Typ',\$,\$,\$\)/);
    expect(findProperty(store, 15042, 'ArchiCADProperties', 'Typ')).toMatchObject({
      name: 'Typ', value: 'Wand', type: PropertyValueType.String, dataType: 'IFCLABEL',
    });
    expect(findProperty(store, 15042, 'ArchiCADProperties', 'SiblingRewrite')).toMatchObject({
      name: 'SiblingRewrite', value: 'keep',
    });
  });

  it('preserves #14502 ArchiCADProperties.Drehwinkel IFCPLANEANGLEMEASURE(209.999897142) after 180 -> undo with sibling rewrite', async () => {
    const { ctx, model } = await openSession(FZK_FIXTURE);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 14502, pset: 'ArchiCADProperties', name: 'SiblingRewrite', value: 'keep',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 14502, pset: 'ArchiCADProperties', name: 'Drehwinkel', value: 180,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });

    const view = model.backend.getMutationView()!;
    expect(view.getPropertyMutation(14502, 'ArchiCADProperties', 'Drehwinkel')).toBeUndefined();
    const live = view.getForEntity(14502).find(s => s.name === 'ArchiCADProperties')?.properties.find(p => p.name === 'Drehwinkel');
    expect(live).toMatchObject({
      name: 'Drehwinkel', value: 209.999897142, type: PropertyValueType.Real, dataType: 'IFCPLANEANGLEMEASURE',
    });

    const { text, store } = await exportAndReopen(ctx);
    expect(text).toContain("#14572= IFCPROPERTYSINGLEVALUE('Drehwinkel',$,IFCPLANEANGLEMEASURE(209.999897142),$);");
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Drehwinkel',\$,IFCINTEGER\(210\),\$\)/);
    expect(findProperty(store, 14502, 'ArchiCADProperties', 'Drehwinkel')).toMatchObject({
      name: 'Drehwinkel', value: 209.999897142, type: PropertyValueType.Real, dataType: 'IFCPLANEANGLEMEASURE',
    });
    expect(findProperty(store, 14502, 'ArchiCADProperties', 'SiblingRewrite')).toMatchObject({
      name: 'SiblingRewrite', value: 'keep',
    });
  });
});

describe('MCP undo of type-changing, unit-bearing, null, repeated, same-type, batch, and script edits', () => {
  it('restores IFCLABEL(R90), IFCTHERMALTRANSMITTANCEMEASURE(0.24), and IFC unit reference (#31) under sibling pset rewrite', async () => {
    const { ctx, model } = await openSession(syntheticPath);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-02',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 90,
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'ThermalTransmittance', value: 1,
    });
    // Repeated edit on a property carrying an explicit IFC unit reference (#31)
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'ClearHeight', value: 3.1,
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'ClearHeight', value: 3,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 4 });

    const view = model.backend.getMutationView()!;
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'FireRating')).toBeUndefined();
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'ThermalTransmittance')).toBeUndefined();
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'ClearHeight')).toBeUndefined();

    const { text, store } = await exportAndReopen(ctx);
    expect(text).toContain("#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);");
    expect(text).toContain("#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);");
    expect(text).toContain("#25= IFCPROPERTYSINGLEVALUE('ClearHeight',$,IFCLENGTHMEASURE(2.75),#31);");
    expect(findProperty(store, 10, 'Pset_WallCommon', 'FireRating')).toMatchObject({
      value: 'R90', type: PropertyValueType.String, dataType: 'IFCLABEL',
    });
    expect(findProperty(store, 10, 'Pset_WallCommon', 'ThermalTransmittance')).toMatchObject({
      value: 0.24, type: PropertyValueType.Real, dataType: 'IFCTHERMALTRANSMITTANCEMEASURE',
    });
    expect(findProperty(store, 10, 'Pset_WallCommon', 'ClearHeight')).toMatchObject({
      value: 2.75, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'm',
    });
    expect(findProperty(store, 10, 'Pset_WallCommon', 'Reference')).toMatchObject({ value: 'W-02' });
  });

  it('handles null, IFCLOGICAL(.U.), and unset ($) properties across type-changing edits and undo', async () => {
    const { ctx } = await openSession(syntheticPath);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-02',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: null,
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 90,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    let reopened = await exportAndReopen(ctx);
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'FireRating')).toMatchObject({
      value: null, type: PropertyValueType.String,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });

    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'LogicalUnknown', value: 1,
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'UnsetProp', value: 1,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 2 });

    reopened = await exportAndReopen(ctx);
    expect(reopened.text).toContain("#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);");
    expect(reopened.text).toContain("#23= IFCPROPERTYSINGLEVALUE('LogicalUnknown',$,IFCLOGICAL(.U.),$);");
    expect(reopened.text).toContain("#24= IFCPROPERTYSINGLEVALUE('UnsetProp',$,$,$);");
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'LogicalUnknown')).toMatchObject({
      value: null, type: PropertyValueType.Logical, dataType: 'IFCLOGICAL',
    });
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'UnsetProp')).toMatchObject({
      value: null, type: PropertyValueType.String,
    });
  });

  it('supports partial rollback of a failing mutation_batch and clean undo of repeated/same-type edits', async () => {
    const { ctx, model } = await openSession(syntheticPath);
    // Non-atomic batch: steps 1-2 succeed, step 3 fails on a missing entity.
    const batch = await call(ctx, 'mutation_batch', {
      model_id: 'm',
      operations: [
        { tool: 'entity_set_property', args: { express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-02' } },
        { tool: 'entity_set_property', args: { express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 90 } },
        { tool: 'entity_set_property', args: { express_id: 999999, pset: 'Pset_WallCommon', name: 'Ghost', value: 'nope' } },
      ],
    });
    const results = (batch.structuredContent as { results: Array<{ ok: boolean }> }).results;
    expect(results.map(r => r.ok)).toEqual([true, true, false]);

    // Roll back only step 2 (type-changing FireRating); step 1 (Reference) stays queued.
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    let reopened = await exportAndReopen(ctx);
    expect(reopened.text).toContain("#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);");
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'FireRating')).toMatchObject({
      value: 'R90', type: PropertyValueType.String, dataType: 'IFCLABEL',
    });
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'Reference')).toMatchObject({ value: 'W-02' });

    // Roll back step 1 -> overlay is completely clean.
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    const view = model.backend.getMutationView()!;
    expect(view.hasChanges()).toBe(false);

    // Repeated same-type -> type-changing -> step-by-step undo + identical-value undo.
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-03',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 'R120',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 90,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    reopened = await exportAndReopen(ctx);
    expect(findProperty(reopened.store, 10, 'Pset_WallCommon', 'FireRating')).toMatchObject({
      value: 'R120', type: PropertyValueType.String, dataType: 'IFCLABEL',
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 2 });
    expect(view.hasChanges()).toBe(false);

    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 'R90',
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    expect(view.hasChanges()).toBe(false);
    expect(view.getPropertyMutation(10, 'Pset_WallCommon', 'FireRating')).toBeUndefined();
  });

  it('losslessly undoes script_run_mutate bim.mutate.setProperty and edits on renamed properties', async () => {
    const { ctx, model } = await openSession(syntheticPath);
    const scriptOut = await call(ctx, 'script_run_mutate', {
      model_id: 'm',
      code: `
        const wall = bim.query.byType('IfcWall')[0];
        bim.mutate.setProperty(wall, 'Pset_WallCommon', 'Reference', 'W-02');
        bim.mutate.setProperty(wall, 'Pset_WallCommon', 'FireRating', 90);
        bim.mutate.setProperty(wall, 'Pset_WallCommon', 'ThermalTransmittance', 1);
        bim.mutate.setProperty(wall, 'Pset_WallCommon', 'ClearHeight', 3);
        'done';
      `,
    });
    expect(scriptOut.structuredContent).toMatchObject({ mode: 'mutate', mutations_queued: 4 });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 3 });

    const { text, store } = await exportAndReopen(ctx);
    expect(text).toContain("#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('R90'),$);");
    expect(text).toContain("#21= IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);");
    expect(text).toContain("#25= IFCPROPERTYSINGLEVALUE('ClearHeight',$,IFCLENGTHMEASURE(2.75),#31);");
    expect(findProperty(store, 10, 'Pset_WallCommon', 'ClearHeight')).toMatchObject({
      value: 2.75, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'm',
    });

    // Nested recordIfRenamed + outer recordCompoundMutation on entity_set_property
    const view = model.backend.getMutationView()!;
    view.renameProperty([10], { psetName: 'Pset_WallCommon', propName: 'FireRating' }, { psetName: 'Pset_WallCommon', propName: 'FireClass' });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireClass', value: 90,
    });
    await call(ctx, 'mutation_undo', { model_id: 'm', n: 1 });
    const afterUndo = await exportAndReopen(ctx);
    expect(findProperty(afterUndo.store, 10, 'Pset_WallCommon', 'FireClass')).toMatchObject({
      value: 'R90', type: PropertyValueType.String, dataType: 'IFCLABEL',
    });
  });
});

describe('undo in a restored overlay (#14668)', () => {
  it('brings back value, type and unit of edited and deleted properties', async () => {
    const store = await parseStep(SYNTHETIC_IFC);
    const open = () => {
      const view = new MutablePropertyView(store.properties, 'm');
      view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
      return view;
    };
    const view = open(), set = 'Pset_WallCommon', before = structuredClone(view.getForEntity(10));
    view.setProperty(10, set, 'FireRating', 90, PropertyValueType.Integer);
    view.setProperty(10, set, 'ClearHeight', 'high', PropertyValueType.Label);
    view.setProperty(10, set, 'ClearHeight', 3, PropertyValueType.Real, 'MILLIMETRE');
    view.deleteProperty(10, set, 'ClearHeight');
    const restored = open();
    restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: SNAPSHOT_HASH }), { sourceContentHash: SNAPSHOT_HASH });
    const row = () => restored.getForEntity(10)[0].properties.find(p => p.name === 'ClearHeight');
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(row()).toMatchObject({ value: 3, type: PropertyValueType.Real, unit: 'MILLIMETRE' });
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(row()).toMatchObject({ value: 'high', type: PropertyValueType.Label });
    expect(undoPendingMutations(restored, 2)).toBe(2);
    expect(restored.getForEntity(10)).toEqual(before);
    const save = (from: MutablePropertyView) => new TextDecoder().decode(new StepExporter(store, from).export({ schema: 'IFC4', applyMutations: true }).content);
    const records = (text: string) => text.split('\n').filter(line => line.includes('IFCPROPERTY'));
    expect(records(save(restored))).toEqual(records(save(open())));
  });
});

describe('fail-closed raw replay of a history of an earlier version', () => {
  it('refuses unrecorded type-changing replay after overlay snapshot/restore without corrupting state', async () => {
    const { ctx, model } = await openSession(syntheticPath);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-02',
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'FireRating', value: 90,
    });
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'ThermalTransmittance', value: 1,
    });

    // Round-trip through serialized OverlaySnapshotV1 (drops in-memory compound records).
    const snapshot = earlierVersion(snapshotOverlay(model.backend.getMutationView()!, { sourceContentHash: SNAPSHOT_HASH }));
    const store = await parseStep(SYNTHETIC_IFC);
    const restored = new MutablePropertyView(store.properties, 'm');
    restored.setOnDemandExtractor((id, current = restored, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
    restoreOverlay(restored, snapshot, { sourceContentHash: SNAPSHOT_HASH });

    const beforeJournal = restored.getMutations();
    // Single-step refusal on ThermalTransmittance (0.24 -> 1): fails closed with zero state corruption.
    expect(() => undoPendingMutations(restored, 1)).toThrow(/cannot safely revert unrecorded type-changing property update/);
    expect(restored.getMutations()).toEqual(beforeJournal);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1);

    // Multi-step refusal is atomic: even if a newer same-type edit sits above it, nothing is popped or corrupted.
    restored.setProperty(10, 'Pset_WallCommon', 'Reference', 'W-03', PropertyValueType.String);
    const beforeMulti = restored.getMutations();
    expect(() => undoPendingMutations(restored, 2)).toThrow(/cannot safely revert unrecorded type-changing property update/);
    expect(restored.getMutations()).toEqual(beforeMulti);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'Reference')).toBe('W-03');

    // Same-type raw update on top of the restored overlay still undoes cleanly.
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'Reference')).toBe('W-02');
    const exported = new TextDecoder().decode(new StepExporter(store, restored).export({ schema: 'IFC4', applyMutations: true }).content);
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('W-02'),$)");
  });

  it('reverts restored raw UPDATE_PROPERTY with null oldValue under Real ($) and Logical (.U.) while keeping non-null refusal atomic (#14356)', async () => {
    const { ctx, model } = await openSession(syntheticPath);
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'Reference', value: 'W-02',
    });
    // Incompatible non-null edit below valid null-prior edits (used to verify atomic multi-step refusal).
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'ThermalTransmittance', value: 1,
    });
    // Absent ($) base property updated to Real -> records UPDATE_PROPERTY with oldValue: null, valueType: Real.
    await call(ctx, 'entity_set_property', {
      model_id: 'm', express_id: 10, pset: 'Pset_WallCommon', name: 'UnsetProp', value: 1.5,
    });
    // Same-type Logical edit from IFCLOGICAL(.U.) (oldValue: null) -> true under Logical.
    const liveView = model.backend.getMutationView()!;
    liveView.setProperty(10, 'Pset_WallCommon', 'LogicalUnknown', true, PropertyValueType.Logical);

    const snapshot = earlierVersion(snapshotOverlay(liveView, { sourceContentHash: SNAPSHOT_HASH }));
    const store = await parseStep(SYNTHETIC_IFC);
    const restored = new MutablePropertyView(store.properties, 'm');
    restored.setOnDemandExtractor((id, current = restored, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
    restoreOverlay(restored, snapshot, { sourceContentHash: SNAPSHOT_HASH });

    // Multi-step undo reaching the incompatible non-null ThermalTransmittance entry stays atomic:
    // neither LogicalUnknown nor UnsetProp is popped or reverted.
    const beforeAtomic = restored.getMutations();
    expect(beforeAtomic).toHaveLength(4);
    expect(beforeAtomic[2]).toMatchObject({
      type: 'UPDATE_PROPERTY',
      propName: 'UnsetProp',
      oldValue: null,
      newValue: 1.5,
      valueType: PropertyValueType.Real,
    });
    expect(beforeAtomic[3]).toMatchObject({
      type: 'UPDATE_PROPERTY',
      propName: 'LogicalUnknown',
      oldValue: null,
      newValue: true,
      valueType: PropertyValueType.Logical,
    });
    expect(() => undoPendingMutations(restored, 3)).toThrow(/cannot safely revert unrecorded type-changing property update/);
    expect(restored.getMutations()).toEqual(beforeAtomic);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'LogicalUnknown')).toBe(true);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'UnsetProp')).toBe(1.5);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1);

    // Undo LogicalUnknown (true -> null under Logical): consumes entry and preserves IFCLOGICAL(.U.).
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(restored.getMutations()).toHaveLength(3);
    expect(restored.getMutations().some(m => m.propName === 'LogicalUnknown')).toBe(false);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'LogicalUnknown')).toBeNull();

    // Undo UnsetProp (1.5 -> null under Real): consumes entry and exports absent ($).
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(restored.getMutations()).toHaveLength(2);
    expect(restored.getMutations().some(m => m.propName === 'UnsetProp')).toBe(false);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'UnsetProp')).toBeNull();

    const exported = new TextDecoder().decode(new StepExporter(store, restored).export({ schema: 'IFC4', applyMutations: true }).content);
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('UnsetProp',$,$,$)");
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('LogicalUnknown',$,IFCLOGICAL(.U.),$)");
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('W-02'),$)");

    const reopened = await parseStep(exported);
    expect(findProperty(reopened, 10, 'Pset_WallCommon', 'UnsetProp')).toMatchObject({
      name: 'UnsetProp', value: null, type: PropertyValueType.String,
    });
    expect(findProperty(reopened, 10, 'Pset_WallCommon', 'LogicalUnknown')).toMatchObject({
      name: 'LogicalUnknown', value: null, type: PropertyValueType.Logical, dataType: 'IFCLOGICAL',
    });
    expect(findProperty(reopened, 10, 'Pset_WallCommon', 'Reference')).toMatchObject({
      name: 'Reference', value: 'W-02',
    });

    // Incompatible non-null ThermalTransmittance entry beneath them still refuses atomically with INVALID_INPUT.
    const beforeFinalRefusal = restored.getMutations();
    let refusalError: unknown;
    try {
      undoPendingMutations(restored, 1);
    } catch (error) {
      refusalError = error;
    }
    expect(refusalError).toMatchObject({
      code: ToolErrorCode.INVALID_INPUT,
      message: expect.stringMatching(/cannot safely revert unrecorded type-changing property update/),
    });
    expect(restored.getMutations()).toEqual(beforeFinalRefusal);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1);
  });

  it('reverts restored null-to-Real UPDATE_PROPERTY on real AC20-FZK-Haus.ifc and exports absent ($) cleanly (#14356)', async () => {
    const fzkText = await readFile(FZK_FIXTURE, 'utf8');
    const sourceStore = await parseStep(fzkText);
    const view = new MutablePropertyView(sourceStore.properties, 'm');
    view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(sourceStore, id, current, occ));

    view.setProperty(14502, 'ArchiCADProperties', 'SiblingRewrite', 'keep', PropertyValueType.String);
    view.setProperty(14502, 'ArchiCADProperties', 'Drehwinkel', null, PropertyValueType.Real);
    view.setProperty(14502, 'ArchiCADProperties', 'Drehwinkel', 1.5, PropertyValueType.Real);

    const snapshot = snapshotOverlay(view, { sourceContentHash: SNAPSHOT_HASH });
    const restoredStore = await parseStep(fzkText);
    const restored = new MutablePropertyView(restoredStore.properties, 'm');
    restored.setOnDemandExtractor((id, current = restored, occ = id) => extractPropertiesOnDemand(restoredStore, id, current, occ));
    restoreOverlay(restored, snapshot, { sourceContentHash: SNAPSHOT_HASH });

    const beforeUndo = restored.getMutations();
    expect(beforeUndo).toHaveLength(3);
    expect(beforeUndo[2]).toMatchObject({
      type: 'UPDATE_PROPERTY',
      propName: 'Drehwinkel',
      oldValue: null,
      newValue: 1.5,
      valueType: PropertyValueType.Real,
    });
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(restored.getMutations()).toEqual(beforeUndo.slice(0, 2));
    expect(restored.getPropertyValue(14502, 'ArchiCADProperties', 'Drehwinkel')).toBeNull();

    const exported = new TextDecoder().decode(new StepExporter(restoredStore, restored).export({ schema: 'IFC2X3', applyMutations: true }).content);
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('Drehwinkel',$,$,$)");
    expect(exported).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Drehwinkel',\$,IFCREAL\(1\.5\),\$\)/);

    const reopened = await parseStep(exported);
    expect(findProperty(reopened, 14502, 'ArchiCADProperties', 'Drehwinkel')).toMatchObject({
      name: 'Drehwinkel', value: null,
    });
    expect(findProperty(reopened, 14502, 'ArchiCADProperties', 'SiblingRewrite')).toMatchObject({
      name: 'SiblingRewrite', value: 'keep',
    });
  });

  it('restores exact wide Integer digits but refuses a label atomically in legacy undo (#14356)', async () => {
    const digits = '100000000000000000001'; // Number would lose the last digit.
    const store = await parseStep(SYNTHETIC_IFC.replace("IFCLABEL('W-01')", `IFCINTEGER(${digits})`));
    const open = () => {
      const view = new MutablePropertyView(store.properties, 'm');
      view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
      return view;
    };
    const view = open(), set = 'Pset_WallCommon';
    view.setProperty(10, set, 'FireRating', 90, PropertyValueType.Integer);
    view.setProperty(10, set, 'Reference', 2, PropertyValueType.Integer);
    const source = { sourceContentHash: SNAPSHOT_HASH };
    const restored = open();
    restoreOverlay(restored, earlierVersion(snapshotOverlay(view, source)), source);

    const before = restored.getMutations();
    expect(() => undoPendingMutations(restored, 2)).toThrow(/FireRating/);
    expect(restored.getMutations()).toEqual(before);
    expect(restored.getPropertyValue(10, set, 'FireRating')).toBe(90);
    expect(restored.getPropertyValue(10, set, 'Reference')).toBe(2);
    expect(undoPendingMutations(restored, 1)).toBe(1);
    expect(restored.getPropertyValue(10, set, 'Reference')).toBe(digits);
    const step = new StepExporter(store, restored).export({ schema: 'IFC4', applyMutations: true });
    expect(new TextDecoder().decode(step.content)).toContain(`IFCINTEGER(${digits})`);
  });

  it('refuses restored ±1e21 Real->Integer raw undo atomically while allowing adjacent ±1e20 under Integer and ±1e21 under Real (#14356)', async () => {
    const bigRealIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('step-integer-bounds.ifc','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#10= IFCWALL('0000000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20= IFCPROPERTYSINGLEVALUE('BigPos',$,IFCREAL(1.E+21),$);
#21= IFCPROPERTYSINGLEVALUE('BigNeg',$,IFCREAL(-1.E+21),$);
#22= IFCPROPERTYSINGLEVALUE('AdjPos',$,IFCINTEGER(100000000000000000000),$);
#23= IFCPROPERTYSINGLEVALUE('AdjNeg',$,IFCINTEGER(-100000000000000000000),$);
#24= IFCPROPERTYSINGLEVALUE('SameRealPos',$,IFCREAL(1.E+21),$);
#25= IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('W-01'),$);
#26= IFCPROPERTYSET('0000000000000000000026',$,'Pset_WallCommon',$,(#20,#21,#22,#23,#24,#25));
#27= IFCRELDEFINESBYPROPERTIES('0000000000000000000027',$,$,$,(#10),#26);
ENDSEC;
END-ISO-10303-21;
`;
    const sourceStore = await parseStep(bigRealIfc);
    const view = new MutablePropertyView(sourceStore.properties, 'm');
    view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(sourceStore, id, current, occ));

    view.setProperty(10, 'Pset_WallCommon', 'Reference', 'W-02', PropertyValueType.String);
    view.setProperty(10, 'Pset_WallCommon', 'BigPos', 1, PropertyValueType.Integer);
    view.setProperty(10, 'Pset_WallCommon', 'BigNeg', 1, PropertyValueType.Integer);
    view.setProperty(10, 'Pset_WallCommon', 'AdjPos', 2, PropertyValueType.Integer);
    view.setProperty(10, 'Pset_WallCommon', 'AdjNeg', -2, PropertyValueType.Integer);
    view.setProperty(10, 'Pset_WallCommon', 'SameRealPos', 2.5, PropertyValueType.Real);

    const snapshot = earlierVersion(snapshotOverlay(view, { sourceContentHash: SNAPSHOT_HASH }));
    const restoredStore = await parseStep(bigRealIfc);
    const restored = new MutablePropertyView(restoredStore.properties, 'm');
    restored.setOnDemandExtractor((id, current = restored, occ = id) => extractPropertiesOnDemand(restoredStore, id, current, occ));
    restoreOverlay(restored, snapshot, { sourceContentHash: SNAPSHOT_HASH });

    // Multi-step undo reaching BigNeg (-1e21 -> Integer) refuses atomically without popping top valid entries.
    const beforeMulti = restored.getMutations();
    expect(beforeMulti).toHaveLength(6);
    let multiError: unknown;
    try {
      undoPendingMutations(restored, 4);
    } catch (error) {
      multiError = error;
    }
    expect(multiError).toMatchObject({
      code: ToolErrorCode.INVALID_INPUT,
      message: expect.stringMatching(/cannot safely revert unrecorded type-changing property update/),
    });
    expect(restored.getMutations()).toEqual(beforeMulti);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'SameRealPos')).toBe(2.5);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'AdjNeg')).toBe(-2);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'AdjPos')).toBe(2);

    // Adjacent valid values undo cleanly: ±1e21 under Real and ±1e20 under Integer.
    expect(undoPendingMutations(restored, 3)).toBe(3);
    expect(restored.getMutations()).toEqual(beforeMulti.slice(0, 3));
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'SameRealPos')).toBe(1e21);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'AdjPos')).toBe('100000000000000000000');
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'AdjNeg')).toBe('-100000000000000000000');

    const exported = new TextDecoder().decode(new StepExporter(restoredStore, restored).export({ schema: 'IFC4', applyMutations: true }).content);
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('AdjPos',$,IFCINTEGER(100000000000000000000),$)");
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('AdjNeg',$,IFCINTEGER(-100000000000000000000),$)");
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('SameRealPos',$,IFCREAL(1.E+21),$)");

    // Now BigNeg (-1e21 -> Integer) and BigPos (+1e21 -> Integer) refuse atomically.
    const beforeNeg = restored.getMutations();
    let negError: unknown;
    try {
      undoPendingMutations(restored, 1);
    } catch (error) {
      negError = error;
    }
    expect(negError).toMatchObject({ code: ToolErrorCode.INVALID_INPUT });
    expect(restored.getMutations()).toEqual(beforeNeg);
    expect(restored.getPropertyValue(10, 'Pset_WallCommon', 'BigNeg')).toBe(1);

    // Also prove +1e21 directly as top-of-stack refuses atomically.
    const posView = new MutablePropertyView(sourceStore.properties, 'm');
    posView.setOnDemandExtractor((id, current = posView, occ = id) => extractPropertiesOnDemand(sourceStore, id, current, occ));
    posView.setProperty(10, 'Pset_WallCommon', 'BigPos', 1, PropertyValueType.Integer);
    const posSnap = earlierVersion(snapshotOverlay(posView, { sourceContentHash: SNAPSHOT_HASH }));
    const posStore = await parseStep(bigRealIfc);
    const posRestored = new MutablePropertyView(posStore.properties, 'm');
    posRestored.setOnDemandExtractor((id, current = posRestored, occ = id) => extractPropertiesOnDemand(posStore, id, current, occ));
    restoreOverlay(posRestored, posSnap, { sourceContentHash: SNAPSHOT_HASH });
    const beforePos = posRestored.getMutations();
    let posError: unknown;
    try {
      undoPendingMutations(posRestored, 1);
    } catch (error) {
      posError = error;
    }
    expect(posError).toMatchObject({ code: ToolErrorCode.INVALID_INPUT });
    expect(posRestored.getMutations()).toEqual(beforePos);
    expect(posRestored.getPropertyValue(10, 'Pset_WallCommon', 'BigPos')).toBe(1);
  });
});
