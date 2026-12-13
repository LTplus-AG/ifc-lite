/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Opening IDS-Light and requirement sheets in Studio: the file adapters in front of `@ifc-lite/ids-authoring`. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { useViewerStore } from '@/store';
import { loadIdsStudioRuntime } from './runtime-loader';
import { importStudioFile } from './import';
import { xlsxTable } from './xlsx-table';

const LIGHT = `ids:
  title: Doors
  ifcVersion: IFC4
  author: Teacher
  rules:
    - entity: IfcDoor
      properties:
        - name: Pset_DoorCommon.FireRating
          allowed_values: [EI30, EI60]
`;

async function workbook(rows: ExcelJS.CellValue[][]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Requirements');
  for (const row of rows) ws.addRow(row);
  const buf = await wb.xlsx.writeBuffer();
  return buf instanceof ArrayBuffer ? buf : new Uint8Array(buf).buffer;
}

/** ASCII text as UTF-16LE with a BOM, as Windows tools save "Unicode". */
function utf16le(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) bytes[2 + i * 2] = text.charCodeAt(i);
  return bytes;
}

describe('Studio import of IDS-Light and sheets', () => {
  it('opens IDS-Light YAML and reports its notes', async () => {
    const opened = await importStudioFile(new File([LIGHT], 'doors.yaml'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.format, 'yaml');
    assert.equal(opened.doc.ids.info.title, 'Doors');
    assert.equal(opened.doc.ids.specifications[0].requirements[0].facet.type, 'property');
    assert.deepEqual(opened.notes, ['ids.author: "Teacher" is not an e-mail address, which IDS requires; left out']);
  });

  it('opens in Studio with its import entry, which names the file', async () => {
    const opened = await importStudioFile(new File([LIGHT], 'doors.yaml'));
    assert.ok(opened.ok && opened.state, JSON.stringify(opened));
    await loadIdsStudioRuntime();
    useViewerStore.getState().idsStudioOpen(opened.state);
    try {
      assert.deepEqual(useViewerStore.getState().idsStudioState?.history.past.map((e) => e.source), [{ by: 'import', format: 'yaml', ref: 'doors.yaml' }]);
    } finally {
      useViewerStore.getState().idsStudioClose();
    }
  });

  it('refuses an IDS-Light file over 1 MB before reading it', async () => {
    const file = new File([LIGHT], 'big.yaml');
    Object.defineProperty(file, 'size', { value: 2 << 20 });
    Object.defineProperty(file, 'arrayBuffer', { value: () => assert.fail('read') });
    assert.deepEqual(await importStudioFile(file), { ok: false, error: 'input: larger than 1 MB; an import reads at most that' });
  });

  it('decodes UTF-16 YAML', async () => {
    const opened = await importStudioFile(new File([utf16le(LIGHT)], 'doors.yaml'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.doc.ids.info.title, 'Doors');
  });

  it('opens a semicolon CSV with a BOM, titled by the file name', async () => {
    const csv = '﻿Entity;PropertySet;Property;Value\nIfcWall;Pset_WallCommon;FireRating;EI30\nIfcWall;Pset_WallCommon;IsExternal;TRUE\n';
    const opened = await importStudioFile(new File([csv], 'walls.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.format, 'csv');
    assert.equal(opened.doc.ids.info.title, 'walls');
    const reqs = opened.doc.ids.specifications[0].requirements.map((r) => r.facet);
    // IsExternal names no data type; the schema tables give its standard one.
    assert.deepEqual(reqs.map((f) => f.type === 'property' && f.dataType), [
      { type: 'simpleValue', value: 'IFCLABEL' },
      { type: 'simpleValue', value: 'IFCBOOLEAN' },
    ]);
    assert.deepEqual(opened.notes, []);
  });

  it('decodes a UTF-16 CSV (Excel "Unicode Text") instead of reading NUL-interleaved headers', async () => {
    const opened = await importStudioFile(new File([utf16le('Entity\tProperty\nIfcWall\tName\n')], 'u16.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.deepEqual(opened.doc.ids.specifications[0].requirements.map((r) => r.facet.type), ['attribute']);
  });

  it('reads the first worksheet of an xlsx as displayed text', async () => {
    const bytes = await workbook([
      ['Entity', 'Pset', 'Property', 'Value', 'Required'],
      ['IfcSlab', 'Pset_SlabCommon', 'LoadBearing', true, 'yes'],
      ['IfcSlab', 'Pset_SlabCommon', 'ThermalTransmittance', 0.25, 'no'],
    ]);
    const table = await xlsxTable(bytes, 'slabs');
    assert.deepEqual(table, {
      headers: ['Entity', 'Pset', 'Property', 'Value', 'Required'],
      rows: [['IfcSlab', 'Pset_SlabCommon', 'LoadBearing', 'true', 'yes'], ['IfcSlab', 'Pset_SlabCommon', 'ThermalTransmittance', '0.25', 'no']],
      rowNumbers: [2, 3],
      name: 'slabs',
    });
    const opened = await importStudioFile(new File([bytes], 'slabs.xlsx'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.format, 'xlsx');
    assert.deepEqual(opened.doc.ids.specifications[0].requirements.map((r) => r.optionality), ['required', 'optional']);
  });

  it('reads an xlsx date cell as an ISO date', async () => {
    const table = await xlsxTable(await workbook([['Entity', 'Attribute', 'Value'], ['IfcProject', 'Description', new Date(Date.UTC(2024, 0, 15))]]), 'dates');
    assert.deepEqual(table.rows, [['IfcProject', 'Description', '2024-01-15']]);
    const computed = await xlsxTable(await workbook([['Entity', 'Attribute', 'Value'], ['IfcProject', 'Description', { formula: 'DATE(2024,1,15)', result: new Date(Date.UTC(2024, 0, 15)) }]]), 'dates');
    assert.deepEqual(computed.rows, [['IfcProject', 'Description', '2024-01-15']]);
  });

  it('finds the delimiter of a CSV with a title line above the header', async () => {
    const opened = await importStudioFile(new File(['Legend: x = required, blank = optional, v2\nEntity;PropertySet;Property\nIfcWall;Pset_WallCommon;FireRating\n'], 'titled.csv'));
    assert.ok(opened.ok, JSON.stringify(opened));
  });

  it('turns a sheet it cannot read into an error, not a document', async () => {
    const opened = await importStudioFile(new File(['Name,Value\nx,1\n'], 'x.csv'));
    assert.deepEqual(opened, { ok: false, error: 'headers: no column names the IFC entity (headers: Name, Value)' });
  });
});
