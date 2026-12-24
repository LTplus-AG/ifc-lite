/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14993: IfcxWriter, Ifc5Exporter and Parquet Entities must report the same
 * GlobalId, Name, Description and ObjectType (where they carry the field) as
 * the saved STEP file, for file elements and newly created ones, after edits by
 * name or by position, using attribute slots from the model's schema.
 */

import { describe, expect, it } from 'vitest';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';
import { parseStepValue, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { IfcxWriter, type IfcxFile } from '@ifc-lite/ifcx';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { Ifc5Exporter } from './ifc5-exporter.js';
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
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer, {
    disableWorkerScan: true,
  });
  const view = new MutablePropertyView(null, 'parity');
  const editor = new StoreEditor(store, view);
  return { store, view, editor };
}

/** Read a single STEP record's string fields directly from the saved STEP file. */
function readSavedStepFields(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
  schema: 'IFC2X3' | 'IFC4',
): ExpectedFields {
  const bytes = new StepExporter(store, view).export({ schema, applyMutations: true }).content;
  const text = new TextDecoder().decode(bytes);
  const line = text.split('\n').find((l) => l.startsWith(`#${id}=`));
  expect(line, `saved STEP must contain #${id}`).toBeDefined();
  const match = line!.match(/^#\d+=([A-Z0-9_]+)\((.*)\);$/);
  expect(match, `valid STEP record for #${id}: ${line}`).toBeTruthy();
  const [, typeUpper, argsText] = match!;
  const args = splitTopLevelStepArguments(argsText);
  expect(args, `parseable STEP args for #${id}: ${argsText}`).not.toBeNull();
  const names = getAttributeNamesForSchema(typeUpper, schema);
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

async function assertAllExportersMatchStep(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
  schema: 'IFC2X3' | 'IFC4',
  typeName: string,
): Promise<ExpectedFields> {
  const expected = readSavedStepFields(store, view, id, schema);

  // 1. Parquet Entities table (GlobalId, Name, Description, ObjectType)
  const parquetRows = decodeParquet(await new ParquetExporter(store, undefined, view).exportTable('entities'));
  const pRow = parquetRows.find((r) => Number(r.ExpressId) === id);
  expect(pRow, `Parquet row for #${id}`).toBeDefined();
  expect({
    globalId: pRow!.GlobalId,
    name: pRow!.Name,
    description: pRow!.Description,
    objectType: pRow!.ObjectType,
  }).toEqual(expected);

  // 2. Ifc5Exporter (GlobalId via path when set, Name, Description)
  const ifc5Exporter = new Ifc5Exporter(store, null, view);
  const ifc5 = JSON.parse(
    ifc5Exporter.export({ onlyTreeEntities: false, includeGeometry: false, includeProperties: false }).content,
  ) as { data: Array<{ path: string; attributes?: Record<string, unknown> }> };
  const ifc5Path = (ifc5Exporter as unknown as { entityUuids: Map<number, string> }).entityUuids.get(id);
  const ifc5Node = ifc5.data.find((n) => n.path === ifc5Path);
  expect(ifc5Node, `Ifc5Exporter node for #${id}`).toBeDefined();
  if (expected.globalId) {
    expect(ifc5Node!.path).toBe(expected.globalId);
  } else {
    expect(ifc5Node!.path).not.toBe('0GUID00000000000000020');
  }
  expect(ifc5Node!.attributes?.['bsi::ifc::prop::Name'] ?? '').toBe(expected.name);
  expect(ifc5Node!.attributes?.['bsi::ifc::prop::Description'] ?? '').toBe(expected.description);

  // 3. IfcxWriter (GlobalId via path when set, Name, Description)
  const ifcx = JSON.parse(
    new IfcxWriter({ ...store, mutationView: view }).export({ includeProperties: false }).content,
  ) as IfcxFile;
  const expectedIfcxPath = expected.globalId || `ifc:${typeName}.${id}`;
  const ifcxNode = ifcx.data.find((n) => n.path === expectedIfcxPath);
  expect(ifcxNode, `IfcxWriter node for #${id} at path ${expectedIfcxPath}`).toBeDefined();
  expect(ifcxNode!.attributes?.['bsi::ifc::prop::Name'] ?? '').toBe(expected.name);
  expect(ifcxNode!.attributes?.['bsi::ifc::prop::Description'] ?? '').toBe(expected.description);

  return expected;
}

describe('IfcxWriter, Ifc5Exporter and Parquet match saved STEP (#14993)', () => {
  it('exports Description and ObjectType from the file without any edit', async () => {
    const { store, view } = await openModel(IFC4_MODEL);
    const expected = await assertAllExportersMatchStep(store, view, 20, 'IFC4', 'IfcWall');
    expect(expected).toEqual({
      globalId: '0GUID00000000000000020',
      name: 'Old',
      description: 'Old text',
      objectType: 'Old type',
    });
    // Also verify spatial element Description without any edit.
    const proj = await assertAllExportersMatchStep(store, view, 10, 'IFC4', 'IfcProject');
    expect(proj.description).toBe('Project text');
  });

  const namedCases: Array<{ label: string; value: string; expected: string }> = [
    { label: 'plain text', value: 'New', expected: 'New' },
    { label: "quoted 'A'", value: "'A'", expected: "'A'" },
    { label: 'ref-like #12', value: '#12', expected: '#12' },
    { label: 'enum-like .A.', value: '.A.', expected: '.A.' },
    { label: 'cleared $', value: '$', expected: '' },
    { label: 'derived *', value: '*', expected: '' },
  ];

  it.each(namedCases)('file element edited by name ($label) matches saved STEP across all exporters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(20, attr, value);
    }
    const result = await assertAllExportersMatchStep(store, view, 20, 'IFC4', 'IfcWall');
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

  it.each(positionalCases)('file element edited by position ($label) matches saved STEP across all exporters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const slot of [0, 2, 3, 4]) {
      editor.setPositionalAttribute(20, slot, value);
    }
    const result = await assertAllExportersMatchStep(store, view, 20, 'IFC4', 'IfcWall');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it.each(namedCases)('new element edited afterwards by name ($label) matches saved STEP across all exporters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(created.expressId, attr, value);
    }
    const result = await assertAllExportersMatchStep(store, view, created.expressId, 'IFC4', 'IfcWall');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it.each(positionalCases)('new element edited afterwards by position ($label) matches saved STEP across all exporters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const slot of [0, 2, 3, 4]) {
      editor.setPositionalAttribute(created.expressId, slot, value);
    }
    const result = await assertAllExportersMatchStep(store, view, created.expressId, 'IFC4', 'IfcWall');
    expect(result).toEqual({ globalId: expected, name: expected, description: expected, objectType: expected });
  });

  it('clearing a spatial element Name does not resurrect the parsed spatialNodeName in Ifc5Exporter', async () => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    editor.setAttribute(10, 'Name', '$');
    const result = await assertAllExportersMatchStep(store, view, 10, 'IFC4', 'IfcProject');
    expect(result.name).toBe('');
  });

  it('uses IFC2X3 attribute positions for IfcApproval (created, edited by name, and edited by position)', async () => {
    // IFC2X3 IfcApproval: [0: Description, 1: ApprovalDateTime, 2: ApprovalStatus, 3: ApprovalLevel, 4: ApprovalQualifier, 5: Name, 6: Identifier]
    // IFC4   IfcApproval: [0: Identifier, 1: Name, 2: Description, ...]
    const { store, view, editor } = await openModel(IFC2X3_MODEL);
    const approval = editor.addEntity('IfcApproval', ['Initial desc', '#1', 'Approved', null, null, 'Initial name', 'APR-1']);

    // Unedited: must NOT read slot 1 (#1) as Name or slot 2 (Approved) as Description
    const initial = await assertAllExportersMatchStep(store, view, approval.expressId, 'IFC2X3', 'IfcApproval');
    expect(initial).toEqual({ globalId: '', name: 'Initial name', description: 'Initial desc', objectType: '' });

    // Edited by name, then cleared by name
    editor.setAttribute(approval.expressId, 'Name', "'A'");
    editor.setAttribute(approval.expressId, 'Description', '#12');
    const byName = await assertAllExportersMatchStep(store, view, approval.expressId, 'IFC2X3', 'IfcApproval');
    expect(byName).toEqual({ globalId: '', name: "'A'", description: '#12', objectType: '' });

    editor.setAttribute(approval.expressId, 'Description', '$');
    const clearedByName = await assertAllExportersMatchStep(store, view, approval.expressId, 'IFC2X3', 'IfcApproval');
    expect(clearedByName).toEqual({ globalId: '', name: "'A'", description: '', objectType: '' });

    // Edited by IFC2X3 positions (slot 5 = Name, slot 0 = Description), then cleared by position
    editor.setPositionalAttribute(approval.expressId, 5, stepString('$'));
    editor.setPositionalAttribute(approval.expressId, 0, stepString('*'));
    const byPos = await assertAllExportersMatchStep(store, view, approval.expressId, 'IFC2X3', 'IfcApproval');
    expect(byPos).toEqual({ globalId: '', name: '$', description: '*', objectType: '' });

    editor.setPositionalAttribute(approval.expressId, 5, null);
    editor.setPositionalAttribute(approval.expressId, 0, null);
    const cleared = await assertAllExportersMatchStep(store, view, approval.expressId, 'IFC2X3', 'IfcApproval');
    expect(cleared).toEqual({ globalId: '', name: '', description: '', objectType: '' });
  });
});
