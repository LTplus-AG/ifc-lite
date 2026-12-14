/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spreadsheet import. The tables mirror the IDS Composer's test sheets
 * (property matrix, requirement list); oracles are the IDS parser, the
 * conformance audit and the grounding gate, as for IDS-Light.
 */

import { auditIDSDocument, parseIDS, writeIdsXml, type IDSPropertyFacet } from '@ifc-lite/ids';
import { beforeAll, describe, expect, it } from 'vitest';
import { counterIds } from '../../test/corpus.js';
import { createLintContext } from '../lint/context.js';
import type { LintContext } from '../lint/types.js';
import { detectSheetColumns, importSheet, sheetTableFromGrid, type SheetTable } from './sheet.js';
import { inferValue } from './value-infer.js';

let lint: LintContext;
beforeAll(async () => {
  lint = await createLintContext();
});

const MATRIX: SheetTable = {
  name: 'Walls and doors',
  headers: ['Entity', 'PropertySet', 'Property', 'DataType', 'Value', 'Cardinality', 'Internal ID'],
  rows: [
    ['IfcWall', 'Pset_WallCommon', 'FireRating', 'IFCLABEL', 'EI30', 'required', 'A1'],
    ['IfcWall', 'Pset_WallCommon', 'FireRating', 'IFCLABEL', 'EI60', 'required', 'A2'],
    ['IfcWall', 'Pset_WallCommon', 'LoadBearing', '', 'true', 'mandatory', 'A3'],
    ['Wall', 'Pset_WallCommon', 'ThermalTransmittance', 'IFCTHERMALTRANSMITTANCEMEASURE', '0.2', 'optional', 'A4'],
    ['IfcWall', 'Pset_WallCommon', 'ThermalTransmittance', 'IFCTHERMALTRANSMITTANCEMEASURE', '0.35', 'optional', 'A5'],
    ['', '', '', '', '', '', ''],
    ['IfcDoor', 'Pset_DoorCommon', 'FireRating', '', '', 'yes', 'B1'],
    ['IfcDoor', '', 'Name', '', '', 'required', 'B2'],
  ],
};

function imported(table: SheetTable, format: 'xlsx' | 'csv' = 'xlsx') {
  const out = importSheet(table, { format, newId: counterIds(0x5ee7), gate: lint.gate, ref: 'walls.xlsx' });
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  return withoutTitleNote(out);
}

/** The untitled-file note comes from buildImport for every format; one test below pins it for sheets. */
function withoutTitleNote<T extends { notes: { ref: string }[] }>(out: T): T {
  return { ...out, notes: out.notes.filter((n) => n.ref !== 'title') };
}

describe('detectSheetColumns', () => {
  it('recognises common header spellings and ignores the rest', () => {
    expect(detectSheetColumns(['Requirement Name', 'IFC Entity', 'Property Set', 'Property Name', 'Required Value', 'Required/Optional', 'Author'])).toEqual({
      specification: 0, entity: 1, propertySet: 2, property: 3, value: 4, cardinality: 5,
    });
  });
});

describe('importSheet', () => {
  it('groups rows into specifications and requirements, audit-clean and gate-clean', async () => {
    const { state, notes, specCount } = imported(MATRIX);
    // No notes: the grounding gate passed every op too.
    expect(notes).toEqual([]);
    expect(specCount).toBe(2);
    expect(state.history.past[0].source).toEqual({ by: 'import', format: 'xlsx', ref: 'walls.xlsx' });
    const xml = writeIdsXml(state.doc.ids);
    expect((await auditIDSDocument(xml)).issues.filter((i) => i.severity === 'error')).toEqual([]);

    const ids = parseIDS(xml);
    expect(ids.info.title).toBe('Walls and doors');
    const [wall, door] = ids.specifications;
    expect([wall.name, door.name]).toEqual(['IFCWALL', 'IFCDOOR']);
    expect(wall.requirements).toHaveLength(3);
    const [fire, bearing, u] = wall.requirements.map((r) => r.facet as IDSPropertyFacet);
    // Two rows, two values: an enumeration.
    expect(fire.value).toMatchObject({ type: 'enumeration', values: ['EI30', 'EI60'] });
    // No data type in the sheet: the standard one from the schema tables.
    expect(bearing.dataType).toMatchObject({ value: 'IFCBOOLEAN' });
    expect(wall.requirements[2].optionality).toBe('optional');
    // Numbers: the range they span.
    expect(u.value).toMatchObject({ type: 'bounds', minInclusive: 0.2, maxInclusive: 0.35 });
    // A row without a property set is an attribute.
    expect(door.requirements.map((r) => [r.facet.type, r.optionality])).toEqual([['property', 'required'], ['attribute', 'required']]);
    expect((door.requirements[0].facet as IDSPropertyFacet).dataType).toMatchObject({ value: 'IFCLABEL' });
  });

  it('uses the specification column, splits Pset.Name, and notes what it could not read', () => {
    const { state, notes } = imported({
      headers: ['Spec', 'Element', 'Property', 'Value', 'Presence', 'IFC Version'],
      rows: [
        ['Fire doors', 'IfcDoor', 'Pset_DoorCommon.FireRating', 'EI30', 'sometimes', 'IFC4X3'],
        ['Fire doors', 'IfcWindow', 'Pset_DoorCommon.IsExternal', 'TRUE', '', ''],
        ['Rooms', 'room', 'Name', '', '', 'IFC5'],
        ['Rooms', '', 'Description', '', '', ''],
      ],
    }, 'csv');
    expect(notes).toEqual([
      { ref: 'row 3', message: 'specification "Fire doors" covers more than one entity or predefined type; one specification each' },
      { ref: 'row 4', message: 'IFC version "IFC5" not recognised; ignored' },
      { ref: 'row 5', message: 'no entity; row left out' },
      { ref: 'row 2', message: 'cardinality "sometimes" not recognised; read as required' },
      { ref: 'row 4', message: 'no IFC version read for specification "Rooms"; using IFC4' },
    ]);
    const [doors, windows, rooms] = state.doc.ids.specifications;
    expect(doors).toMatchObject({ name: 'Fire doors', ifcVersions: ['IFC4X3_ADD2'] });
    expect(doors.requirements).toHaveLength(1);
    expect(doors.requirements[0].facet).toMatchObject({ propertySet: { value: 'Pset_DoorCommon' }, baseName: { value: 'FireRating' }, value: { value: 'EI30' } });
    // A shared name over another entity is that entity's own specification, not a requirement on doors (#13369).
    expect(windows).toMatchObject({ name: 'Fire doors', ifcVersions: ['IFC4X3_ADD2'], applicability: { facets: [{ name: { value: 'IFCWINDOW' } }] } });
    expect(windows.requirements[0].facet).toMatchObject({ baseName: { value: 'IsExternal' } });
    expect(rooms.applicability.facets[0]).toMatchObject({ name: { value: 'IFCSPACE' } });
  });

  it('fills a specification\'s blank description and version from a later row, and compares versions by name (#13369)', () => {
    const { state, notes } = imported({
      headers: ['Spec', 'Entity', 'Property', 'Description', 'IFC Version'],
      rows: [
        ['Walls', 'IfcWall', 'Pset_WallCommon.FireRating', '', ''],
        ['Walls', 'IfcWall', 'Pset_WallCommon.IsExternal', 'External walls', 'IFC2X3'],
        ['Walls', 'IfcWall', 'Pset_WallCommon.LoadBearing', '', 'ifc2x3'],
      ],
    }, 'csv');
    expect(notes).toEqual([]);
    expect(state.doc.ids.specifications[0]).toMatchObject({ description: 'External walls', ifcVersions: ['IFC2X3'] });
    // An unread version is ignored, so a later readable one still decides; a repeat of it is noted once.
    const unread = imported({
      headers: ['Spec', 'Entity', 'Property', 'IFC Version'],
      rows: [['Walls', 'IfcWall', 'Pset_WallCommon.FireRating', 'IFC5'], ['Walls', 'IfcWall', 'Pset_WallCommon.IsExternal', 'IFC2X3'], ['Walls', 'IfcWall', 'Pset_WallCommon.LoadBearing', 'ifc 5']],
    }, 'csv');
    expect(unread.notes).toEqual([{ ref: 'row 2', message: 'IFC version "IFC5" not recognised; ignored' }]);
    expect(unread.state.doc.ids.specifications[0].ifcVersions).toEqual(['IFC2X3']);
  });

  it('keeps specifications apart whatever their cells hold (#13369)', () => {
    const { state } = imported({
      headers: ['Spec', 'Entity', 'Predefined Type', 'Property'],
      rows: [['A|IFCWINDOW', 'IfcDoor', '', 'Pset_DoorCommon.FireRating'], ['A', 'IfcWindow', 'IFCDOOR|', 'Pset_WindowCommon.IsExternal']],
    }, 'csv');
    expect(state.doc.ids.specifications.map((sp) => sp.name)).toEqual(['A|IFCWINDOW', 'A']);
  });

  it('cites the row of a requirement the audit leaves out (#13369)', () => {
    const out = importSheet({ headers: ['Entity', 'Property', 'Cardinality'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'required'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'optional']] }, { format: 'csv' });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes.map((n) => n.ref)).toContain('row 3');
    expect(out.notes.map((n) => n.ref)).not.toContain('row 2');
  });

  it('keeps codes as written, reads odd cardinality text safely, splits Pset.Name in an empty set cell, and numbers notes by worksheet row', () => {
    const { state, notes } = imported({
      headers: ['Entity', 'PropertySet', 'Property', 'Value', 'Cardinality'],
      rows: [
        ['IfcWall', 'Pset_WallCommon', 'Reference', '007', ''],
        ['IfcDoor', 'Pset_DoorCommon', 'Reference', '01', 'constructor'],
        ['IfcDoor', 'Pset_DoorCommon', 'Reference', '02', ''],
        ['IfcDoor', '', 'Pset_DoorCommon.FireRating', 'EI30', ''],
      ],
      rowNumbers: [2, 3, 5, 9],
    });
    expect(notes).toEqual([{ ref: 'row 3', message: 'cardinality "constructor" not recognised; read as required' }]);
    const [wall, door] = state.doc.ids.specifications;
    expect(wall.requirements[0].facet).toMatchObject({ value: { type: 'simpleValue', value: '007' }, dataType: { value: 'IFCIDENTIFIER' } });
    // Codes with a leading zero are an enumeration, not a range from 1 to 2.
    expect(door.requirements[0].facet).toMatchObject({ value: { type: 'enumeration', values: ['01', '02'] } });
    expect(door.requirements[0].optionality).toBe('required');
    expect(door.requirements[1].facet).toMatchObject({ type: 'property', propertySet: { value: 'Pset_DoorCommon' }, baseName: { value: 'FireRating' } });
  });

  it('never ranges attribute values, and reads a named text type as text without schema tables', () => {
    const out = importSheet({
      headers: ['Entity', 'PropertySet', 'Property', 'DataType', 'Value'],
      rows: [['IfcSpace', '', 'Name', '', '101'], ['IfcSpace', '', 'Name', '', '205'], ['IfcSpace', 'Pset_X', 'Code', 'IfcLabel', '10'], ['IfcSpace', 'Pset_X', 'Code', 'IfcLabel', '20']],
    });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.state.doc.ids.specifications[0].requirements.map((r) => r.facet)).toMatchObject([
      { type: 'attribute', value: { type: 'enumeration', values: ['101', '205'] } },
      { type: 'property', value: { type: 'enumeration', values: ['10', '20'] } },
    ]);
  });

  it('refuses a sheet without an entity column', () => {
    expect(importSheet({ headers: ['Property', 'Value'], rows: [['FireRating', 'EI30']] })).toEqual({
      ok: false,
      errors: [{ ref: 'headers', message: 'no column names the IFC entity (headers: Property, Value)' }],
    });
    expect(importSheet({ headers: ['Entity'], rows: [] })).toMatchObject({ ok: false, errors: [{ ref: 'rows' }] });
  });

  it('titles the document after the sheet, or the file when the sheet has no name', () => {
    const named = importSheet({ name: 'Walls', headers: ['Entity'], rows: [['IfcWall']] }, { format: 'csv', ref: 'reqs.csv' });
    expect(named.ok && [named.state.doc.ids.info.title, named.notes]).toEqual(['Walls', []]);
    const nameless = importSheet({ headers: ['Entity'], rows: [['IfcWall']] }, { format: 'csv', ref: 'reqs.csv' });
    expect(nameless.ok && [nameless.state.doc.ids.info.title, nameless.notes]).toEqual(['reqs', [{ ref: 'title', message: 'no title; using "reqs"' }]]);
  });
});

describe('inferValue', () => {
  it('follows the Composer value analyzer', () => {
    expect(inferValue(['EI30'])).toEqual({ value: { kind: 'equals', value: 'EI30' } });
    expect(inferValue(['3', ' 3 '])).toEqual({ value: { kind: 'equals', value: '3' } });
    expect(inferValue(['1.5', '-2', '10'])).toEqual({ value: { kind: 'range', min: -2, max: 10 } });
    expect(inferValue(['1.5', '-2'], 'xs:string')).toEqual({ value: { kind: 'oneOf', values: ['1.5', '-2'] } });
    expect(inferValue(['01', '02'])).toEqual({ value: { kind: 'oneOf', values: ['01', '02'] } });
    expect(inferValue(['01', '02'], 'xs:double')).toEqual({ value: { kind: 'range', min: 1, max: 2, base: 'xs:double' } });
    expect(inferValue(['A', 'B', 'A'])).toEqual({ value: { kind: 'oneOf', values: ['A', 'B'] } });
    const codes = Array.from({ length: 12 }, (_, i) => `R${String(i + 10)}`);
    expect(inferValue(codes)).toEqual({ value: { kind: 'pattern', pattern: '[A-Za-z]+[0-9]+' } });
    expect(inferValue(['', ' '])).toEqual({ reason: 'no values' });
    // XSD regex has no `\$` escape: `$` stays literal, its metacharacters are escaped.
    const priced = Array.from({ length: 11 }, (_, i) => `$${i + 10}.-`);
    expect(inferValue(priced)).toEqual({ value: { kind: 'pattern', pattern: '$[0-9]+\\.\\-' } });
    expect(inferValue(Array.from({ length: 11 }, (_, i) => 'x'.repeat(i + 1)))).toEqual({ reason: '11 distinct values with no common shape' });
    // Digit and letter runs of any length share a shape.
    const ratings = ['EI30', 'EI60', 'EI90', 'EI120', 'EI240', 'REI30', 'REI60', 'REI90', 'REI120', 'E30', 'E60'];
    expect(inferValue(ratings)).toEqual({ value: { kind: 'pattern', pattern: '[A-Za-z]+[0-9]+' } });
    // A number too large for a double is no range bound.
    expect(inferValue(['1', '1e400'])).toEqual({ value: { kind: 'oneOf', values: ['1', '1e400'] } });
    // Listed numbers are those values, however many: a range would admit others.
    expect(inferValue(['3', '1'], 'xs:double', true)).toEqual({ value: { kind: 'oneOf', values: ['3', '1'], base: 'xs:double' } });
    const eleven = Array.from({ length: 11 }, (_, i) => String(i));
    expect(inferValue(eleven, 'xs:double', true)).toEqual({ value: { kind: 'oneOf', values: eleven, base: 'xs:double' } });
  });
});

describe('sheet layout', () => {
  const ok = (table: SheetTable) => {
    const out = importSheet(table, { format: 'csv', newId: counterIds(0x5ee8) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    return withoutTitleNote(out);
  };
  const reqs = (out: ReturnType<typeof ok>) => out.state.doc.ids.specifications[0].requirements;

  it('reads boolean values as IDS-Light does (#13369)', () => {
    const facets = (rows: string[][]) => {
      const out = importSheet({ headers: ['Entity', 'Property', 'DataType', 'Value', 'Required'], rows }, { format: 'csv', newId: counterIds(0x5ee9) });
      if (!out.ok) throw new Error(JSON.stringify(out.errors));
      return { notes: withoutTitleNote(out).notes, facets: out.state.doc.ids.specifications[0].requirements.map((r) => r.facet) };
    };
    const value = (f: { type: string }) => (f as IDSPropertyFacet).value;
    // Excel writes TRUE: the xs:boolean word is true.
    const one = facets([['IfcWall', 'Pset_WallCommon.IsExternal', 'Boolean', 'TRUE', 'required'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCBOOLEAN', '0', 'required']]);
    expect(one.facets.map(value)).toEqual([{ type: 'simpleValue', value: 'true' }, { type: 'simpleValue', value: 'false' }]);
    expect(one.notes).toEqual([]);
    // Both values on a kept boolean type allow anything; a word the written type rejects leaves the requirement out.
    const both = facets([['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCBOOLEAN', 'TRUE;FALSE', 'required'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCBOOLEAN', 'yes', 'required']]);
    expect(both.facets.map(value)).toEqual([undefined]);
    expect(both.notes).toEqual([
      { ref: 'row 2', message: 'a boolean allows any of its values; no value constraint' },
      { ref: 'row 3', message: 'left out: "yes" is not a boolean' },
    ]);
    // A prohibited property keeps no type, so both values still restrict it.
    const prohibited = facets([['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCBOOLEAN', 'true;false', 'prohibited']]);
    expect(prohibited.facets.map(value)).toEqual([{ type: 'enumeration', values: ['true', 'false'] }]);
  });

  it('refuses a read cell XML cannot carry, naming its row and column (#13369)', () => {
    const out = importSheet({ headers: ['Entity', 'Property', 'Value'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'EI\u000160']], name: 'Walls' }, { format: 'csv' });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.errors).toEqual([{ ref: 'Walls!row 2, Value', message: expect.stringContaining('XML cannot carry') }]);
    // A column nothing reads never reaches the IDS.
    expect(importSheet({ headers: ['Entity', 'Property', 'Checked by'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'see\u0001note']] }, { format: 'csv' }).ok).toBe(true);
  });

  it('gives a prohibited property no data type, noting one the sheet named (#13369)', () => {
    const out = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', 'prohibited'], ['IfcWall', 'Pset_WallCommon.IsExternal', '', 'prohibited']],
    });
    const facets = reqs(out).map((r) => r.facet);
    expect(reqs(out).map((r) => r.optionality)).toEqual(['prohibited', 'prohibited']);
    expect(facets.map((f) => (f.type === 'property' ? f.dataType : 'not a property'))).toEqual([undefined, undefined]);
    expect(out.notes).toEqual([{ ref: 'row 2', message: 'a prohibited property has no datatype; dropped' }]);
  });

  it('reads a checkbox column: blank rows are optional', () => {
    const out = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '✓'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '']],
    });
    expect(out.notes).toEqual([]);
    expect(reqs(out).map((r) => r.optionality)).toEqual(['required', 'optional']);
    // Among words, a stray mark leaves blanks required.
    const worded = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', 'x'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', ''], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', 'optional']],
    });
    expect(reqs(worded).map((r) => r.optionality)).toEqual(['required', 'required', 'optional']);
    // A placeholder reads as blank; a word the table does not know still counts as a word.
    const dashed = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', 'x'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', ''], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', '-']],
    });
    expect(reqs(dashed).map((r) => r.optionality)).toEqual(['required', 'optional', 'optional']);
    expect(dashed.notes).toEqual([]);
    const german = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', 'x'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', ''], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', 'Pflicht']],
    });
    expect(reqs(german).map((r) => r.optionality)).toEqual(['required', 'required', 'required']);
    expect(german.notes).toEqual([{ ref: 'row 4', message: 'cardinality "Pflicht" not recognised; read as required' }]);
    // An emoji check mark is a mark; a placeholder does not hide a later word; 1 and 0 are words.
    const mixed = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [
        ['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '✔\uFE0F'],
        ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', ''],
        ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', '-'],
        ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', 'optional'],
      ],
    });
    expect(reqs(mixed).map((r) => r.optionality)).toEqual(['required', 'required', 'optional']);
    expect(mixed.notes).toEqual([]);
    // Ticked and unticked boxes; Ja is a mark like yes.
    const boxes = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '☑'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '☐'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', ''], ['IfcWall', 'Pset_WallCommon.Combustible', 'IFCLABEL', 'Ja'], ['IfcWall', 'Pset_WallCommon.Compartmentation', 'IFCLABEL', '✔\uFE0E']],
    });
    expect(reqs(boxes).map((r) => r.optionality)).toEqual(['required', 'optional', 'optional', 'required', 'required']);
    expect(boxes.notes).toEqual([]);
    // ☒ is a tick, and next to ticks a cross is the contrast; dash and dot runs and n/a are blank.
    const crossed = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '☒'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '---'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', 'N/A'], ['IfcWall', 'Pset_WallCommon.Combustible', 'IFCLABEL', '✗']],
    });
    expect(reqs(crossed).map((r) => r.optionality)).toEqual(['required', 'optional', 'optional', 'optional']);
    expect(crossed.notes).toEqual([{ ref: 'row 5', message: 'crosses next to ticks read as optional' }]);
    // More glyphs; n.a. forms are blank; × next to ○ or ✓ is a no.
    const glyphs = ok({
      headers: ['Entity', 'Property', 'DataType', 'Required'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '√'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', 'n. a.'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', '✕'], ['IfcWall', 'Pset_WallCommon.Combustible', 'IFCLABEL', 'tba']],
    });
    expect(reqs(glyphs).map((r) => r.optionality)).toEqual(['required', 'optional', 'optional', 'optional']);
    expect(glyphs.notes).toEqual([{ ref: 'row 4', message: 'crosses next to ticks read as optional' }]);
    const circles = ok({ headers: ['Entity', 'Property', 'DataType', 'Required'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '○'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '×'], ['IfcWall', 'Pset_WallCommon.LoadBearing', 'IFCLABEL', '']] });
    expect(reqs(circles).map((r) => r.optionality)).toEqual(['required', 'optional', 'optional']);
    // Crosses alone are the ticks.
    const crossesOnly = ok({ headers: ['Entity', 'Property', 'DataType', 'Required'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '❌'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '']] });
    expect(reqs(crossesOnly).map((r) => r.optionality)).toEqual(['required', 'optional']);
    // An entity-only row's cardinality does not decide how blanks read.
    const headed = ok({ headers: ['Entity', 'Property', 'DataType', 'Required'], rows: [['IfcWall', '', '', 'mandatory'], ['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '✓'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '']] });
    expect(reqs(headed).map((r) => r.optionality)).toEqual(['required', 'optional']);
    // A leading minus is no separator: -1 is noted, not read as 1.
    const minus = ok({ headers: ['Entity', 'Property', 'DataType', 'Required'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '-1'], ['IfcWall', 'Pset_WallCommon.IsExternal', '', 'must-not']] });
    expect(reqs(minus).map((r) => r.optionality)).toEqual(['required', 'prohibited']);
    expect(minus.notes).toEqual([{ ref: 'row 2', message: 'cardinality "-1" not recognised; read as required' }]);
    const binary = ok({ headers: ['Entity', 'Property', 'DataType', 'Required'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'IFCLABEL', '1'], ['IfcWall', 'Pset_WallCommon.IsExternal', 'IFCLABEL', '0']] });
    expect(reqs(binary).map((r) => r.optionality)).toEqual(['required', 'optional']);
    expect(binary.notes).toEqual([]);
  });

  it('leaves out what a dropped value would widen; no-value marks are noted; names match by case', () => {
    const out = ok({
      headers: ['Entity', 'Facet', 'PropertySet', 'Property', 'DataType', 'Value', 'Required'],
      rows: [
        // Dropping `maybe` would prohibit IsExternal outright.
        ['IfcWall', 'property', 'Pset_WallCommon', 'IsExternal', 'Boolean', 'maybe', 'prohibited'],
        // `-` and `n/a` mark no value, so FireRating lists only the two ratings.
        ['IfcWall', 'property', 'Pset_WallCommon', 'FireRating', '', 'EI30;-', 'required'],
        ['IfcWall', 'property', 'Pset_WallCommon', 'FireRating', '', 'n/a', 'required'],
        ['IfcWall', 'property', 'Pset_WallCommon', 'FireRating', '', 'EI60', 'required'],
        // IDS names match by case: two properties.
        ['IfcWall', 'property', 'Pset_Custom', 'Code', '', 'A', 'required'],
        ['IfcWall', 'property', 'Pset_Custom', 'code', '', 'B', 'required'],
        // A material names no property.
        ['IfcWall', 'material', '', 'Concrete', '', '', 'required'],
        // Left out for its missing set, with no note about its value.
        ['IfcWall', 'property', '', 'Width', 'Length', 'abc', 'required'],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'left out: "maybe" is not a boolean' },
      { ref: 'row 3', message: '"-", "n/a" read as no value' },
      { ref: 'row 8', message: 'a material names no property; the property columns are ignored' },
      { ref: 'row 9', message: 'a property needs a property set and a name; left out' },
    ]);
    const facets = reqs(out).map((r) => r.facet);
    expect(facets.map((f) => (f.type === 'property' ? (f as IDSPropertyFacet).baseName : f.type))).toEqual([
      { type: 'simpleValue', value: 'FireRating' },
      { type: 'simpleValue', value: 'Code' },
      { type: 'simpleValue', value: 'code' },
      'material',
    ]);
    expect(facets[0]).toMatchObject({ value: { type: 'enumeration', values: ['EI30', 'EI60'] } });
    // `NA` and `?` may be codes, so they stay values; `TBC`, `...` and `N/A` mark none, noted once per mark.
    const codes = ok({
      headers: ['Entity', 'Facet', 'Property', 'System', 'Value'],
      rows: [
        ['IfcWall', 'classification', '', 'Uniclass', 'NA'],
        ['IfcWall', 'classification', '', 'Local', '?'],
        ['IfcWall', 'property', 'Pset_X.Note', '', 'TBC;...;N/A;n/a'],
        // Material rows naming different things stay two requirements.
        ['IfcWall', 'material', 'Concrete', '', 'C30'],
        ['IfcWall', 'material', 'Steel', '', 'S355'],
      ],
    });
    expect(reqs(codes).map((r) => r.facet)).toMatchObject([
      { type: 'classification', value: { type: 'simpleValue', value: 'NA' } },
      { type: 'classification', value: { type: 'simpleValue', value: '?' } },
      { type: 'property', baseName: { value: 'Note' } },
      { type: 'material', value: { type: 'simpleValue', value: 'C30' } },
      { type: 'material', value: { type: 'simpleValue', value: 'S355' } },
    ]);
    expect(reqs(codes)[2].facet).not.toHaveProperty('value');
    expect(codes.notes).toEqual([
      { ref: 'row 4', message: '"TBC", "...", "N/A" read as no value' },
      { ref: 'row 5', message: 'a material names no property; the property columns are ignored' },
      { ref: 'row 6', message: 'a material names no property; the property columns are ignored' },
    ]);
  });

  it('lists numbers listed in one cell, and reads a decimal comma for a numeric type', () => {
    // With the schema tables, which know the measure is numeric.
    const out = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value'],
      rows: [
        ['IfcWall', 'Pset_X.Rating', 'IfcReal', '30;60;90'],
        ['IfcWall', 'Pset_WallCommon.ThermalTransmittance', 'IfcThermalTransmittanceMeasure', '0,25'],
        ['IfcWall', 'Pset_WallCommon.ThermalTransmittance', 'IfcThermalTransmittanceMeasure', '0,30'],
        // A trailing separator lists nothing.
        ['IfcWall', 'Pset_X.Width', 'IfcLengthMeasure', '100'],
        ['IfcWall', 'Pset_X.Width', 'IfcLengthMeasure', '300;'],
        // Three digits after a comma may be thousands: not read as a decimal.
        ['IfcWall', 'Pset_X.Area', 'IfcAreaMeasure', '1,000'],
        ['IfcWall', 'Pset_X.Area', 'IfcAreaMeasure', '2,500'],
        // A leading 0 cannot be a thousands group, and decides for the group.
        ['IfcWall', 'Pset_X.U', 'IfcThermalTransmittanceMeasure', '0,180'],
        ['IfcWall', 'Pset_X.U', 'IfcThermalTransmittanceMeasure', '1,180'],
      ],
    }, 'csv');
    expect(out.state.doc.ids.specifications[0].requirements.map((r) => (r.facet as IDSPropertyFacet).value)).toMatchObject([
      { type: 'enumeration', values: ['30', '60', '90'] },
      { type: 'bounds', minInclusive: 0.25, maxInclusive: 0.3 },
      { type: 'bounds', minInclusive: 100, maxInclusive: 300 },
      { type: 'bounds', minInclusive: 0.18, maxInclusive: 1.18 },
    ]);
    // A value its written type rejects leaves the requirement out, as for IDS-Light.
    expect(out.notes).toContainEqual({ ref: 'row 7', message: 'left out: "1,000" is not a number, as the data type needs' });
    // Without a data type, listed numbers are still numbers.
    const untyped = ok({ headers: ['Entity', 'Property', 'Value'], rows: [['IfcWall', 'Pset_X.Rating', '30;60;90']] });
    // No type named: any data type passes; the numbers still compare as numbers.
    expect(reqs(untyped)[0].facet).not.toHaveProperty('dataType');
    expect(reqs(untyped)[0].facet).toMatchObject({ value: { type: 'enumeration', base: 'xs:double' } });
    // An IDS-Light word names a numeric type without schema tables: `0,2` is a decimal comma.
    const length = ok({ headers: ['Entity', 'Property', 'DataType', 'Value'], rows: [['IfcWall', 'Qto_X.Width', 'Length', '0,2']] });
    expect(reqs(length)[0].facet).toMatchObject({ dataType: { value: 'IFCLENGTHMEASURE' }, value: { type: 'simpleValue', value: '0.2' } });
  });

  it('names data types as IFC types, and reads an entity-only row as applicability alone', () => {
    const out = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value'],
      rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'Label', 'EI30'], ['IfcWall', 'Qto_WallBaseQuantities.Width', 'Length', '0.2'], ['IfcSlab', '', '', '']],
    });
    expect(out.notes.filter((n) => !n.message.startsWith('GATE-'))).toEqual([]);
    const [wall, slab] = out.state.doc.ids.specifications;
    expect(wall.requirements.map((r) => (r.facet as IDSPropertyFacet).dataType)).toMatchObject([{ value: 'IFCLABEL' }, { value: 'IFCLENGTHMEASURE' }]);
    expect(slab.requirements).toEqual([]);
  });

  it('reads IDS-Light datatype words without schema tables', () => {
    const out = ok({ headers: ['Entity', 'Property', 'DataType'], rows: [['IfcWall', 'Qto_WallBaseQuantities.Width', 'Length'], ['IfcWall', 'Pset_X.Note', 'Text']] });
    expect(reqs(out).map((r) => (r.facet as IDSPropertyFacet).dataType)).toMatchObject([{ value: 'IFCLENGTHMEASURE' }, { value: 'IFCTEXT' }]);
  });

  it('reads numeric classification codes as codes, not a range', () => {
    const out = ok({ headers: ['Entity', 'System', 'Value'], rows: [['IfcWall', 'eBKP', '21'], ['IfcWall', 'eBKP', '22'], ['IfcWall', 'eBKP', '27']] });
    expect(reqs(out)[0].facet).toMatchObject({ type: 'classification', value: { type: 'enumeration', values: ['21', '22', '27'] } });
  });

  it('splits a cell listing several values', () => {
    const out = ok({ headers: ['Entity', 'Property', 'Allowed values'], rows: [['IfcWall', 'Pset_WallCommon.FireRating', 'EI30; EI60\nEI90']] });
    expect(reqs(out)[0].facet).toMatchObject({ value: { type: 'enumeration', values: ['EI30', 'EI60', 'EI90'] } });
  });

  it('notes a later row that disagrees on version or description', () => {
    const out = ok({
      headers: ['Specification', 'Entity', 'IFC Version', 'Description', 'Property'],
      rows: [['Walls', 'IfcWall', 'IFC4', 'All walls', 'Pset_WallCommon.FireRating'], ['Walls', 'IfcWall', 'IFC4X3', 'All walls', 'Pset_WallCommon.IsExternal'], ['Walls', 'IfcWall', 'IFC4X3', 'All walls', 'Pset_WallCommon.LoadBearing']],
    });
    expect(out.notes).toEqual([{ ref: 'row 3', message: 'IFC version IFC4X3 differs from IFC4 earlier in specification "Walls"; the first is kept' }]);
  });

  it('finds the header row under a title', () => {
    const table = sheetTableFromGrid([['Wall requirements v2', ''], ['', ''], ['Entity', 'Property'], ['IfcWall', 'Pset_WallCommon.FireRating']], 'Walls');
    expect(table).toEqual({ headers: ['Entity', 'Property'], rows: [['IfcWall', 'Pset_WallCommon.FireRating']], rowNumbers: [4], name: 'Walls' });
    expect(sheetTableFromGrid([['a'], ['b']])).toEqual({ headers: ['a'], rows: [['b']] });
  });
});
