/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';
import { parseStepValue, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { ParquetExporter } from './parquet-exporter.js';
import { StepExporter } from './step-exporter.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';

const IFC4_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project','Project text',$,$,$,$,$);
#11=IFCBUILDINGSTOREY('0GUID00000000000000011',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('0GUID00000000000000012',$,$,$,#10,(#11));
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,$);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0GUID00000000000000021',$,$,$,(#20),#11);
ENDSEC;
END-ISO-10303-21;`;

const IFC2X3_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m2x3.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCCALENDARDATE(24,12,2026);
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

interface ExpectedFields {
  globalId: string;
  name: string;
  description: string;
  objectType: string;
}

async function openModel(ifc: string): Promise<{ store: IfcDataStore; view: MutablePropertyView; editor: StoreEditor }> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, {
    disableWorkerScan: true,
  });
  const view = new MutablePropertyView(null, 'parity');
  const editor = new StoreEditor(store, view);
  return { store, view, editor };
}

function saveStep(store: IfcDataStore, view: MutablePropertyView, schema: 'IFC2X3' | 'IFC4'): string {
  const bytes = new StepExporter(store, view).export({ schema, applyMutations: true }).content;
  return new TextDecoder().decode(bytes);
}

/** Read a single STEP record's string fields directly from the saved STEP file. */
function readSavedStepFields(text: string, id: number, schema: 'IFC2X3' | 'IFC4'): ExpectedFields {
  const line = text.split('\n').find((l) => l.startsWith(`#${id}=`));
  expect(line, `saved STEP must contain #${id}`).toBeDefined();
  const match = line!.match(/^#\d+=([A-Z0-9_]+)\((.*)\);$/);
  expect(match, `valid STEP record for #${id}: ${line}`).toBeTruthy();
  const [, typeUpper, argsText] = match!;
  const args = splitTopLevelStepArguments(argsText);
  expect(args, `parseable STEP args for #${id}: ${argsText}`).not.toBeNull();
  const names = getAttributeNamesForSchema(typeUpper, schema);
  expect(names.length).toBeGreaterThan(0);
  const str = (attrName: string): string => {
    const idx = names.indexOf(attrName);
    if (idx < 0 || idx >= args!.length) return '';
    const token = args![idx].trim();
    if (!(token.length >= 2 && token.startsWith("'") && token.endsWith("'"))) return '';
    const parsed = parseStepValue(token);
    return typeof parsed === 'string' ? parsed : '';
  };
  return {
    globalId: str('GlobalId'),
    name: str('Name'),
    description: str('Description'),
    objectType: str('ObjectType'),
  };
}

function decodeParquet(bytes: Uint8Array): Record<string, unknown>[] {
  const table = tableFromIPC(readParquet(bytes).intoIPCStream());
  return table.toArray().map((row) => row.toJSON());
}

async function assertParquetMatchesStep(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
  schema: 'IFC2X3' | 'IFC4',
): Promise<ExpectedFields> {
  const expected = readSavedStepFields(saveStep(store, view, schema), id, schema);

  const parquetRows = decodeParquet(await new ParquetExporter(store, undefined, view).exportTable('entities'));
  const pRow = parquetRows.find((r) => Number(r.ExpressId) === id);
  expect(pRow, `Parquet row for #${id}`).toBeDefined();
  expect({
    globalId: pRow!.GlobalId,
    name: pRow!.Name,
    description: pRow!.Description,
    objectType: pRow!.ObjectType,
  }).toEqual(expected);
  return expected;
}

describe('Parquet entity edits match saved STEP (#14993)', () => {
  // The effective index takes one structural snapshot. Neither row loop may
  // clone the map on a miss, even when a legacy view lacks the point getter.
  it.each([
    { count: 2, legacy: false },
    { count: 24, legacy: false },
    { count: 2, legacy: true },
    { count: 24, legacy: true },
  ])('bounds retype snapshots for $count file and created rows each (legacy=$legacy)', async ({ count, legacy }) => {
    const guid = (id: number) => String(id).padStart(22, '0');
    const walls = Array.from({ length: count }, (_, i) =>
      `#${20 + i}=IFCWALL('${guid(20 + i)}',$,'File ${i}',$,$,$,$,$,$);`);
    const fixture = IFC4_MODEL.replace(/#20=IFCWALL.*;/, () => walls.join('\n'))
      .replace('#21=IFCRELCONTAINEDINSPATIALSTRUCTURE', '#100=IFCRELCONTAINEDINSPATIALSTRUCTURE');
    const { store, view, editor } = await openModel(fixture);
    const cases: { id: number; retyped: boolean }[] = [];
    for (let i = 0; i < count; i++) {
      const created = editor.addEntity('IfcWall', [guid(200 + i), null, `Created ${i}`, null, null, null, null, null, null]);
      for (const id of [20 + i, created.expressId]) {
        const retyped = i % 2 === 0;
        if (retyped) editor.setEntityType(id, 'IfcSlab', { predefinedType: `Custom ${id}` });
        cases.push({ id, retyped });
      }
    }

    // Capture the STEP oracle before counting reads or hiding the point getter.
    const saved = saveStep(store, view, 'IFC4');
    const snapshots = view.getTypeMutations.bind(view);
    let reads = 0;
    view.getTypeMutations = () => { reads++; return snapshots(); };
    const points = new Set<number>();
    if (legacy) {
      Object.defineProperty(view, 'getEntityTypeMutation', { value: undefined });
    } else {
      const point = view.getEntityTypeMutation.bind(view);
      view.getEntityTypeMutation = id => { points.add(id); return point(id); };
    }

    const rows = decodeParquet(await new ParquetExporter(store, undefined, view).exportTable('entities'));
    expect(reads).toBeLessThanOrEqual(1);
    for (const { id, retyped } of cases) {
      if (!legacy) expect(points.has(id)).toBe(true);
      const expected = readSavedStepFields(saved, id, 'IFC4');
      const row = rows.find(r => Number(r.ExpressId) === id);
      const type = retyped ? 'IfcSlab' : 'IfcWall';
      expect(expected.objectType).toBe(retyped ? `Custom ${id}` : '');
      expect(saved).toContain(`#${id}=${type.toUpperCase()}(`);
      expect(row, `Parquet row for #${id}`).toMatchObject({
        GlobalId: expected.globalId, Name: expected.name, Description: expected.description,
        ObjectType: expected.objectType, Type: type,
      });
    }
  });

  it('preserves the distinction between literal text and a reference on one file row', async () => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const slot = getAttributeNamesForSchema('IfcWall', store.schemaVersion).indexOf('Name');
    expect(slot).toBeGreaterThanOrEqual(0);
    editor.setPositionalAttribute(20, slot, stepString('#12'));
    editor.setAttribute(20, 'Description', "'A'");
    editor.setAttribute(20, 'ObjectType', 'Revised type');
    const saved = await assertParquetMatchesStep(store, view, 20, 'IFC4');
    expect(saved).toEqual({
      globalId: '0GUID00000000000000020', name: '#12', description: "'A'", objectType: 'Revised type',
    });
  });

  const namedCases: Array<{ label: string; value: string; expected: string }> = [
    { label: 'plain text', value: 'New', expected: 'New' },
    { label: "quoted 'A'", value: "'A'", expected: "'A'" },
    { label: 'ref-like #12', value: '#12', expected: '#12' },
    { label: 'enum-like .A.', value: '.A.', expected: '.A.' },
    { label: 'cleared $', value: '$', expected: '' },
    { label: 'star text * (#15046)', value: '*', expected: '*' },
  ];

  it.each(namedCases)('file element edited by name ($label) matches saved STEP', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(20, attr, value);
    }
    const result = await assertParquetMatchesStep(store, view, 20, 'IFC4');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  const positionalCases: Array<{ label: string; value: IfcAttributeValue; expected: string }> = [
    { label: 'plain text', value: 'New', expected: 'New' },
    { label: "bare 'A'", value: "'A'", expected: "'A'" },
    { label: 'marked $', value: stepString('$'), expected: '$' },
    { label: 'marked *', value: stepString('*'), expected: '*' },
    { label: 'marked #12', value: stepString('#12'), expected: '#12' },
    { label: "marked 'A'", value: stepString("'A'"), expected: "'A'" },
    { label: 'cleared null', value: null, expected: '' },
    { label: 'cleared $', value: '$', expected: '' },
    { label: 'derived *', value: '*', expected: '' },
    { label: 'unmarked ref #12 (not text)', value: '#12', expected: '' },
  ];

  it.each(positionalCases)('file element edited by position ($label) matches saved STEP', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const field of ['GlobalId', 'Name', 'Description', 'ObjectType']) {
      const slot = getAttributeNamesForSchema('IfcWall', store.schemaVersion).indexOf(field);
      expect(slot).toBeGreaterThanOrEqual(0);
      editor.setPositionalAttribute(20, slot, value);
    }
    const result = await assertParquetMatchesStep(store, view, 20, 'IFC4');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it.each(namedCases)('new element edited afterwards by name ($label) matches saved STEP', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(created.expressId, attr, value);
    }
    const result = await assertParquetMatchesStep(store, view, created.expressId, 'IFC4');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it.each(positionalCases)('new element edited afterwards by position ($label) matches saved STEP', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const field of ['GlobalId', 'Name', 'Description', 'ObjectType']) {
      const slot = getAttributeNamesForSchema('IfcWall', store.schemaVersion).indexOf(field);
      expect(slot).toBeGreaterThanOrEqual(0);
      editor.setPositionalAttribute(created.expressId, slot, value);
    }
    const result = await assertParquetMatchesStep(store, view, created.expressId, 'IFC4');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it('uses IFC2X3 attribute positions for IfcApproval (created, edited by name, and edited by position)', async () => {
    // IFC2X3 IfcApproval: [0: Description, 1: ApprovalDateTime, 2: ApprovalStatus, 3: ApprovalLevel, 4: ApprovalQualifier, 5: Name, 6: Identifier]
    // IFC4   IfcApproval: [0: Identifier, 1: Name, 2: Description, ...]
    const { store, view, editor } = await openModel(IFC2X3_MODEL);
    const approval = editor.addEntity('IfcApproval', ['Initial desc', '#1', 'Approved', null, null, 'Initial name', 'APR-1']);

    // Unedited: must NOT read slot 1 (#1) as Name or slot 2 (Approved) as Description
    const initial = await assertParquetMatchesStep(store, view, approval.expressId, 'IFC2X3');
    expect(initial).toEqual({ globalId: '', name: 'Initial name', description: 'Initial desc', objectType: '' });

    // Edited by name, then cleared by name
    editor.setAttribute(approval.expressId, 'Name', "'A'");
    editor.setAttribute(approval.expressId, 'Description', '#12');
    const byName = await assertParquetMatchesStep(store, view, approval.expressId, 'IFC2X3');
    expect(byName).toEqual({ globalId: '', name: "'A'", description: '#12', objectType: '' });

    editor.setAttribute(approval.expressId, 'Description', '$');
    const clearedByName = await assertParquetMatchesStep(store, view, approval.expressId, 'IFC2X3');
    expect(clearedByName).toEqual({ globalId: '', name: "'A'", description: '', objectType: '' });

    // Check the fixture against the model schema before applying the positional edits.
    const slots = getAttributeNamesForSchema('IfcApproval', store.schemaVersion);
    const nameSlot = slots.indexOf('Name');
    const descriptionSlot = slots.indexOf('Description');
    expect([nameSlot, descriptionSlot]).toEqual([5, 0]);
    editor.setPositionalAttribute(approval.expressId, nameSlot, stepString('$'));
    editor.setPositionalAttribute(approval.expressId, descriptionSlot, stepString('*'));
    const byPos = await assertParquetMatchesStep(store, view, approval.expressId, 'IFC2X3');
    expect(byPos).toEqual({ globalId: '', name: '$', description: '*', objectType: '' });

    editor.setPositionalAttribute(approval.expressId, nameSlot, null);
    editor.setPositionalAttribute(approval.expressId, descriptionSlot, null);
    const cleared = await assertParquetMatchesStep(store, view, approval.expressId, 'IFC2X3');
    expect(cleared).toEqual({ globalId: '', name: '', description: '', objectType: '' });
  });
});
