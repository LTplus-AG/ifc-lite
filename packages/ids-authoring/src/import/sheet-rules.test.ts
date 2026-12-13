/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sheet rows the IDS could not hold as written: values under their data type, data type
 * names, cardinalities that must not merge, and the cells IDS requires or checks.
 * Oracle: the IDS audit (no errors) on the written XML.
 */

import { auditIDSDocument, writeIdsXml } from '@ifc-lite/ids';
import { beforeAll, describe, expect, it } from 'vitest';
import { counterIds } from '../../test/corpus.js';
import { createLintContext } from '../lint/context.js';
import type { LintContext } from '../lint/types.js';
import { importSheet, type SheetTable } from './sheet.js';

let lint: LintContext;
beforeAll(async () => {
  lint = await createLintContext();
});

const imported = (table: SheetTable, gate = false) => {
  const out = importSheet(table, { format: 'csv', newId: counterIds(0x5ef0), ...(gate ? { gate: lint.gate } : {}) });
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  return { ...out, notes: out.notes.filter((n) => n.ref !== 'title') };
};
const auditErrors = async (out: ReturnType<typeof imported>) =>
  (await auditIDSDocument(writeIdsXml(out.state.doc.ids))).issues.filter((i) => i.severity === 'error').map((i) => i.code);
const facets = (out: ReturnType<typeof imported>) => out.state.doc.ids.specifications.flatMap((s) => s.requirements.map((r) => r.facet));

describe('sheet values under their data type (#13369 PR2)', () => {
  it('writes integer, date and duration values under their base, and leaves out what the base rejects', async () => {
    const out = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value'],
      rows: [
        ['IfcWall', 'Pset_X.Count', 'Integer', '1'],
        ['IfcWall', 'Pset_X.Count', 'Integer', '5'],
        ['IfcWall', 'Pset_X.Built', 'IfcDate', '2025-01-01;2025-06-30'],
        ['IfcWall', 'Pset_X.Life', 'IfcDuration', 'P10Y'],
        ['IfcWall', 'Pset_X.Half', 'IfcInteger', '1.5'],
        ['IfcWall', 'Pset_X.Never', 'IfcDate', '0000-01-01'],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 6', message: 'left out: "1.5" is not a valid xs:integer literal' },
      { ref: 'row 7', message: 'left out: "0000-01-01" is not a valid xs:date literal' },
    ]);
    expect(facets(out)).toMatchObject([
      { value: { type: 'bounds', base: 'xs:integer', minInclusive: 1, maxInclusive: 5 } },
      { value: { type: 'enumeration', base: 'xs:date', values: ['2025-01-01', '2025-06-30'] } },
      { value: { type: 'simpleValue', value: 'P10Y' } },
    ]);
    expect(await auditErrors(out)).toEqual([]);
  });

  it('ignores a data type cell that names no IFC type', async () => {
    const out = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value'],
      rows: [
        ['IfcWall', 'Pset_X.A', '-', 'x'],
        ['IfcWall', 'Pset_X.B', 'xs:string', 'x'],
        ['IfcWall', 'Pset_X.C', 'm²', 'x'],
        ['IfcWall', 'Pset_X.D', '__proto__', 'x'],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 3', message: 'data type "xs:string" is not a known IFC data type; ignored' },
      { ref: 'row 4', message: 'data type "m²" is not a known IFC data type; ignored' },
      { ref: 'row 5', message: 'data type "__proto__" is not a known IFC data type; ignored' },
    ]);
    expect(facets(out).map((f) => ('dataType' in f ? f.dataType : undefined))).toEqual([undefined, undefined, undefined, undefined]);
    expect(await auditErrors(out)).toEqual([]);
  });
});

describe('sheet rows that must not merge or pass as written (#13369 PR2)', () => {
  it('keeps prohibited rows apart, merges required and optional as required, and notes a differing data type', () => {
    const out = imported({
      headers: ['Entity', 'Facet', 'Property', 'DataType', 'Value', 'Required'],
      rows: [
        ['IfcWall', 'material', '', '', 'Concrete', 'required'],
        ['IfcWall', 'material', '', '', 'Asbestos', 'prohibited'],
        ['IfcWall', 'property', 'Pset_X.Mark', 'IfcLabel', 'A', 'required'],
        ['IfcWall', 'property', 'Pset_X.Mark', 'IfcText', 'B', ''],
        // Apart, optional Fire = EI60 would fail every wall required Fire = EI30 passes.
        ['IfcWall', 'property', 'Pset_X.Fire', 'Label', 'EI30', 'required'],
        ['IfcWall', 'property', 'Pset_X.Fire', 'IfcLabel', 'EI60', 'optional'],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'rows of one requirement are prohibited and allowed; the prohibited rows are a requirement of their own' },
      { ref: 'row 5', message: 'data type "IfcText" differs from "IfcLabel"; the first is kept' },
      { ref: 'row 6', message: 'rows of one requirement say required and optional; read as required, allowing the optional rows\' values too' },
    ]);
    expect(out.state.doc.ids.specifications[0].requirements.map((r) => [r.facet.type, r.optionality])).toEqual([
      ['material', 'required'],
      ['material', 'prohibited'],
      ['property', 'required'],
      ['property', 'required'],
    ]);
    expect(facets(out)[3]).toMatchObject({ value: { type: 'enumeration', values: ['EI30', 'EI60'] } });
    // Each part reads its own rows' data type and instructions; a non-IFC type name does not hide a later one.
    const parts = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value', 'Required', 'Instructions'],
      rows: [
        ['IfcWall', 'Pset_X.Code', 'IfcInteger', 'abc', 'prohibited', ''],
        ['IfcWall', 'Pset_X.Code', '', 'X1', 'required', 'Use X codes'],
        ['IfcWall', 'Pset_X.Kind', 'xs:string', 'A', 'required', ''],
        ['IfcWall', 'Pset_X.Kind', 'IfcLabel', 'B', 'required', ''],
      ],
    });
    const reqs = parts.state.doc.ids.specifications[0].requirements;
    expect(reqs.map((r) => [r.optionality, r.instructions ?? ''])).toEqual([['required', 'Use X codes'], ['required', '']]);
    expect(reqs[0].facet).toMatchObject({ value: { type: 'simpleValue', value: 'X1' } });
    expect(reqs[0].facet).not.toHaveProperty('dataType');
    expect(reqs[1].facet).toMatchObject({ dataType: { value: 'IFCLABEL' } });
    expect(parts.notes).toContainEqual({ ref: 'row 2', message: 'left out: "abc" is not a number, as the data type needs' });
  });

  it('leaves out a classification with no system, and a specification left with no requirement', () => {
    const out = imported({
      headers: ['Entity', 'Facet', 'System', 'Value'],
      rows: [
        ['IfcWall', 'classification', '', 'EF_25_10'],
        ['IfcDoor', 'classification', 'Uniclass', 'EF_25_30'],
        // A row naming only the entity still makes a specification.
        ['IfcSlab', '', '', ''],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'a classification needs a system; left out' },
      { ref: 'row 2', message: 'left out: none of its requirements could be written' },
    ]);
    expect(out.state.doc.ids.specifications.map((s) => s.name)).toEqual(['IFCDOOR', 'IFCSLAB']);
  });

  it('drops a URI that does not parse, and a title XML cannot carry', () => {
    const out = imported({
      headers: ['Entity', 'Property', 'Value', 'URI'],
      rows: [
        ['IfcWall', 'Pset_X.A', 'x', 'http://[bad'],
        ['IfcWall', 'Pset_X.B', 'x', 'https://identifier.buildingsmart.org/uri/x'],
        ['IfcWall', 'Pset_X.C', 'x', '-'],
      ],
    });
    expect(out.notes).toEqual([{ ref: 'row 2', message: '"http://[bad" is not an http, https, ftp or urn URI; dropped' }]);
    expect(facets(out).map((f) => ('uri' in f ? f.uri : undefined))).toEqual([undefined, 'https://identifier.buildingsmart.org/uri/x', undefined]);
    // A name XML cannot carry is no title: the document is named as an untitled one.
    const bad = importSheet({ headers: ['Entity'], rows: [['IfcWall']], name: 'Walls\u0001Bad' }, { format: 'csv', ref: 'walls.csv', newId: counterIds(0x5ef1) });
    if (!bad.ok) throw new Error(JSON.stringify(bad.errors));
    expect(bad.state.doc.ids.info.title).toBe('walls');
    expect(bad.notes).toContainEqual({ ref: 'sheet name', message: 'holds a character XML cannot carry; not used as the title' });
    const named = importSheet({ headers: ['Entity'], rows: [['IfcWall']] }, { format: 'csv', ref: 'walls\u0001.csv', newId: counterIds(0x5ef2) });
    if (!named.ok) throw new Error(JSON.stringify(named.errors));
    expect(named.state.doc.ids.info.title).toBe('Untitled');
  });

  it('splits Set.Name only for a property, trimmed; bans exactly the values a prohibited row lists', () => {
    const many = Array.from({ length: 11 }, (_, i) => 'x'.repeat(i + 1)).join(';');
    const out = imported({
      headers: ['Entity', 'Facet', 'Property', 'Value', 'Required'],
      rows: [
        ['IfcWall', 'material', 'Concrete.C30', 'C30', 'required'],
        // A plural facet word is that facet.
        ['IfcWall', 'Properties', 'Pset_X.Depth', '', 'required'],
        ['IfcWall', '', 'Pset_X . Width', '', 'required'],
        ['IfcWall', 'property', 'Pset_X.Code', many, 'prohibited'],
        // No-value marks that differ only in spaces and dots are one mark.
        ['IfcWall', 'property', 'Pset_X.Note', 'n.a.;n / a;N/A', 'required'],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'a material names no property; the property columns are ignored' },
      { ref: 'row 6', message: '"n.a." read as no value' },
    ]);
    expect(facets(out)[1]).toMatchObject({ propertySet: { value: 'Pset_X' }, baseName: { value: 'Depth' } });
    expect(facets(out)[2]).toMatchObject({ propertySet: { value: 'Pset_X' }, baseName: { value: 'Width' } });
    // Eleven values share no shape: banned one by one, not by a pattern or left out.
    expect(facets(out)[3]).toMatchObject({ baseName: { value: 'Code' }, value: { type: 'enumeration', values: many.split(';') } });
  });

  it('splits Set.Name only on a property row: the property facet, or no facet word, letter-led beside a system', () => {
    const out = imported({
      headers: ['Entity', 'Facet', 'Property', 'System', 'Value'],
      rows: [
        ['IfcWall', 'Classifications', 'Ss_25.10', 'Uniclass', 'Ss_25_10'],
        // A property ignores the system, and rows differing only in it are one requirement.
        ['IfcWall', 'property', 'Pset_WallCommon.FireRating', 'Uniclass', 'EI30'],
        ['IfcWall', 'property', 'Pset_WallCommon.FireRating', '', 'EI60'],
        // No facet word: beside a system a code is not split, and the row is a classification by its Value cell.
        ['IfcWall', '', '21.11', 'NL-SfB', 'x'],
        ['IfcWall', '', 'C02.01', 'eBKP-H', 'y'],
        // A set and name, both letter-led, still split beside a system, and the property ignores it.
        ['IfcWall', '', 'Pset_WallCommon.AcousticRating', 'Uniclass', 'A'],
        // A word the sheet does not know splits nothing, and is noted once per reading in a specification.
        ['IfcWall', 'Eigenschaft', 'Pset_X.Depth', '', ''],
        ['IfcWall', 'Eigenschaft', 'Pset_X.Width', '', ''],
        ['IfcWall', 'Eigenschaft', '', 'Uniclass', 'Ss_25'],
        ['IfcSlab', 'Eigenschaft', 'Pset_X.Depth', '', ''],
      ],
    });
    expect(out.notes).toEqual([
      { ref: 'row 8', message: 'facet "Eigenschaft" not recognised; read as attribute' },
      { ref: 'row 10', message: 'facet "Eigenschaft" not recognised; read as classification' },
      { ref: 'row 11', message: 'facet "Eigenschaft" not recognised; read as attribute' },
      { ref: 'row 2', message: 'a classification names no property; the property columns are ignored' },
      { ref: 'row 3', message: 'a property has no system; the system column is ignored' },
      { ref: 'row 5', message: 'a classification names no property; the property columns are ignored' },
      { ref: 'row 6', message: 'a classification names no property; the property columns are ignored' },
      { ref: 'row 7', message: 'a property has no system; the system column is ignored' },
    ]);
    expect(facets(out).map((f) => f.type)).toEqual(['classification', 'property', 'classification', 'classification', 'property', 'attribute', 'attribute', 'classification', 'attribute']);
    expect(facets(out)[1]).toMatchObject({ value: { type: 'enumeration', values: ['EI30', 'EI60'] } });
  });

  it('beside a system with no facet word, reads Set.Name by its letters alone (a recorded limit)', () => {
    const out = imported({
      headers: ['Entity', 'Property', 'System', 'Value'],
      rows: [
        // Letter-led on both sides: read as a property, though a sheet may mean a classification reference.
        ['IfcWall', 'Uniclass.Pr', 'Uniclass', 'A'],
        // A digit-led name: read as a classification code. A Facet column saying `property` reads it as one.
        ['IfcWall', 'Pset_Acme.3DModelRef', 'Uniclass', 'B'],
      ],
    });
    expect(facets(out)).toMatchObject([
      { type: 'property', propertySet: { value: 'Uniclass' }, baseName: { value: 'Pr' } },
      { type: 'classification', system: { value: 'Uniclass' }, value: { value: 'B' } },
    ]);
  });

  it('leaves out a prohibited row whose value misses the type the schema tables give', () => {
    const out = imported({
      headers: ['Entity', 'Property', 'Value', 'Required'],
      rows: [
        ['IfcWall', 'Pset_WallCommon.IsExternal', 'maybe', 'prohibited'],
        ['IfcWall', 'Pset_WallCommon.LoadBearing', 'maybe', 'required'],
      ],
    }, true);
    // Required, the guessed type's miss only drops the value; prohibited, dropping it would prohibit the property.
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'left out: "maybe" is not a boolean' },
      { ref: 'row 3', message: '"maybe" is not a boolean; no value constraint' },
    ]);
  });
});
