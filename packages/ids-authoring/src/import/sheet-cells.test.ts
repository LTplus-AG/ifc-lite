/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sheet cells read as their row means them: blank cardinalities, URIs, data type names,
 * listed numbers, placeholders and names (#13369 PR2, Neon r2).
 * Oracle: the IDS audit (no errors) on the written XML, and the facets written.
 */

import { auditIDSDocument, writeIdsXml } from '@ifc-lite/ids';
import { beforeAll, describe, expect, it } from 'vitest';
import { counterIds } from '../../test/corpus.js';
import { createLintContext } from '../lint/context.js';
import type { LintContext } from '../lint/types.js';
import { importSheet, type SheetTable } from './sheet.js';
import { inferValue } from './value-infer.js';

let lint: LintContext;
beforeAll(async () => {
  lint = await createLintContext();
});

const imported = (table: SheetTable, gate = false, ref?: string) => {
  const out = importSheet(table, { format: 'csv', newId: counterIds(0x5ef0), ...(ref ? { ref } : {}), ...(gate ? { gate: lint.gate } : {}) });
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  return out;
};
const requirements = (out: ReturnType<typeof imported>) => out.state.doc.ids.specifications.flatMap((s) => s.requirements);
const auditErrors = async (out: ReturnType<typeof imported>) =>
  (await auditIDSDocument(writeIdsXml(out.state.doc.ids))).issues.filter((i) => i.severity === 'error').map((i) => i.code);

describe('sheet cells read as their row means them (#13369 PR2)', () => {
  it('never gives a blank cardinality the prohibited of a sibling row, and keeps the required row\'s metadata', () => {
    const out = imported({
      headers: ['Entity', 'Facet', 'Property', 'Value', 'Required', 'URI', 'Instructions'],
      rows: [
        ['IfcWall', 'material', '', 'Asbestos', 'prohibited', '', ''],
        ['IfcWall', 'material', '', 'Concrete', '', '', ''],
        // An optional row first: the required row's URI and instructions are kept, the values in sheet order.
        ['IfcWall', 'property', 'Pset_X.Fire', 'EI60', 'optional', 'https://example.org/optional', 'Optional note'],
        ['IfcWall', 'property', 'Pset_X.Fire', 'EI30', 'required', 'https://example.org/required', 'Required note'],
        ['IfcWall', 'property', 'Pset_X.Fire', 'EI90', 'optional', '', ''],
      ],
    });
    expect(requirements(out).map((r) => [r.facet.type, r.optionality, 'value' in r.facet ? r.facet.value : undefined])).toEqual([
      ['material', 'required', { type: 'simpleValue', value: 'Concrete' }],
      ['material', 'prohibited', { type: 'simpleValue', value: 'Asbestos' }],
      ['property', 'required', { type: 'enumeration', values: ['EI60', 'EI30', 'EI90'] }],
    ]);
    expect(out.notes).toContainEqual({ ref: 'row 2', message: 'rows of one requirement are prohibited and allowed; the prohibited rows are a requirement of their own' });
    expect(requirements(out)[2]).toMatchObject({ facet: { uri: 'https://example.org/required' }, instructions: 'Required note' });
    // A value problem in an optional row before the required one is cited at that row, the part's first.
    const cited = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value', 'Required'],
      rows: [['IfcWall', 'Acme_X.P', 'IfcLengthMeasure', 'abc', 'optional'], ['IfcWall', 'Acme_X.P', 'IfcLengthMeasure', '5', 'required'], ['IfcWall', 'Acme_X.Q', '', 'x', 'required']],
    });
    expect(cited.notes).toContainEqual({ ref: 'row 2', message: 'left out: "abc" is not a number, as the data type needs' });
    // A prohibited part writes no data type, but the first still reads its values.
    const banned = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value', 'Required'],
      rows: [
        ['IfcWall', 'Acme_X.P', 'IfcLabel', 'A', 'prohibited'], ['IfcWall', 'Acme_X.P', 'IfcText', 'B', 'prohibited'],
        // Read as integers, `abc` leaves the part out, though IfcLabel would hold it.
        ['IfcWall', 'Acme_X.Q', 'IfcInteger', '1', 'prohibited'], ['IfcWall', 'Acme_X.Q', 'IfcLabel', 'abc', 'prohibited'],
      ],
    });
    expect(banned.notes.filter((n) => n.ref !== 'title')).toEqual([
      { ref: 'row 3', message: 'data type "IfcText" differs from "IfcLabel"; values are read as "IfcLabel"' },
      { ref: 'row 2', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'row 5', message: 'data type "IfcLabel" differs from "IfcInteger"; values are read as "IfcInteger"' },
      { ref: 'row 4', message: 'left out: "abc" is not a number, as the data type needs' },
    ]);
    // A note about a data type or URI cites the row holding it.
    const typed = imported({
      headers: ['Entity', 'Property', 'DataType', 'Value', 'Required', 'URI'],
      rows: [['IfcWall', 'Acme_X.P', '', '5', 'optional', ''], ['IfcWall', 'Acme_X.P', 'm²', '6', 'required', 'not a uri']],
    });
    expect(typed.notes.filter((n) => n.ref !== 'title')).toEqual([
      { ref: 'row 2', message: 'rows of one requirement say required and optional; read as required, allowing the optional rows\' values too' },
      { ref: 'row 3', message: 'data type "m²" is not a known IFC data type; ignored' },
      { ref: 'row 3', message: '"not a uri" is not an http, https, ftp or urn URI; dropped' },
    ]);
  });

  it('keeps only URIs xs:anyURI and the gate accept, with a safe scheme', async () => {
    const bad = ['https://example.org/a%ZZ', 'https://example.org/a#b#c', 'https://example.org/a b', 'urn:foo bar', 'javascript:alert(1)', 'file:///etc/passwd', 'https://example.org/a[1]', 'urn:', 'https://a[b]@example.org/x', 'https://a[b]@[::1]/', 'https://[::1]@example.org/', 'http:[::1]/a', 'http:/[::1]/a', 'http:\\\\[::1]\\a', 'http://a@b@[::1]/',
      // An empty port, a second `@` in any authority, a bracketed host outside the authority (libxml2 refuses each).
      'http://[::1]:', 'http://[::1]:/p', 'http://[::1]:?a=1', 'http://[::1]:#f', 'http://example.org:', 'http://example.org:/p', 'http://a@b@example.org/', 'https://example.org/?u=http://[::1]/', 'urn:x:y?u=http://[::1]/'];
    // Brackets around an IPv6 host are fine.
    const good = ['https://example.org/a%20b#c', 'urn:isbn:0451450523', 'https://[::1]:8080/p?q=1#f', 'https://u@[::1]/p', 'https://[::1]', 'https://[::1]?q=1', 'https://[::1]#f', 'HTTPS://[::1]/', 'https://[::1]:8080'];
    const out = imported({
      headers: ['Entity', 'Property', 'Value', 'URI'],
      rows: [...bad, ...good].map((uri, i) => ['IfcWall', `Pset_X.P${i}`, 'x', uri]),
    });
    expect(out.notes.filter((n) => n.ref !== 'title').map((n) => n.message)).toEqual(bad.map((u) => `"${u}" is not an http, https, ftp or urn URI; dropped`));
    expect(requirements(out).map((r) => ('uri' in r.facet ? r.facet.uri : undefined))).toEqual([...bad.map(() => undefined), ...good]);
    expect(await auditErrors(out)).toEqual([]);
  });

  it('writes only data types the schema knows; IfcLength is IfcLengthMeasure, IfcTime stays itself', async () => {
    const rows = [
      ['IfcWall', 'Acme_X.A', 'free text', 'x'],
      ['IfcWall', 'Acme_X.B', 'none', 'x'],
      ['IfcWall', 'Acme_X.C', 'IFCNONEXISTENTMEASURE', '1'],
      ['IfcWall', 'Acme_X.D', 'Length', '1'],
      // Short for IfcLengthMeasure, which the tables know.
      ['IfcWall', 'Acme_X.E', 'IfcLength', '1'],
    ];
    const gated = imported({ headers: ['Entity', 'Property', 'DataType', 'Value'], rows }, true);
    expect(requirements(gated).map((r) => ('dataType' in r.facet && r.facet.dataType?.type === 'simpleValue' ? r.facet.dataType.value : undefined))).toEqual([undefined, undefined, undefined, 'IFCLENGTHMEASURE', 'IFCLENGTHMEASURE']);
    expect(gated.notes.map((n) => n.message).filter((m) => m.startsWith('data type'))).toEqual(['free text', 'none', 'IFCNONEXISTENTMEASURE'].map((t) => `data type "${t}" is not a known IFC data type; ignored`));
    expect(await auditErrors(gated)).toEqual([]);
    // Without the tables the IDS measure map decides: prose is no type, a measure it knows reads as xs:double.
    const plain = imported({ headers: ['Entity', 'Property', 'DataType', 'Value'], rows: [rows[0], ['IfcWall', 'Acme_X.P', 'IfcPressureMeasure', '100'], ['IfcWall', 'Acme_X.P', 'IfcPressureMeasure', '200']] });
    expect(requirements(plain).map((r) => r.facet)).toMatchObject([
      { baseName: { value: 'A' } },
      { dataType: { value: 'IFCPRESSUREMEASURE' }, value: { type: 'bounds', minInclusive: 100, maxInclusive: 200, base: 'xs:double' } },
    ]);
    expect(requirements(plain)[0].facet).not.toHaveProperty('dataType');
    // IFC2X3 has no IfcTime: it is noted, not turned into IfcTimeMeasure (a number), and the times stay values.
    const time = imported({ headers: ['Entity', 'Property', 'DataType', 'Value', 'IFC Version'], rows: [['IfcWall', 'Acme_X.Start', 'IfcTime', '08:00:00;12:00:00', 'IFC2X3']] }, true);
    expect(time.notes).toContainEqual({ ref: 'row 2', message: 'data type "IfcTime" is not in IFC2X3; ignored' });
    // The IDS-Light word for it reads the same.
    const word = imported({ headers: ['Entity', 'Property', 'DataType', 'Value', 'IFC Version'], rows: [['IfcWall', 'Acme_X.Start', 'Time', '08:00:00', 'IFC2X3']] }, true);
    expect(word.notes).toContainEqual({ ref: 'row 2', message: 'data type "Time" is not in IFC2X3; ignored' });
    expect(requirements(word)[0].facet).not.toHaveProperty('dataType');
    expect(requirements(time)[0].facet).toMatchObject({ value: { type: 'enumeration', values: ['08:00:00', '12:00:00'] } });
  });

  it('keeps listed integer and decimal literals as written, and reads no decimal comma in an integer', () => {
    expect(inferValue(['1000000000000000000000', '2000000000000000000000'], 'xs:integer', true)).toEqual({ value: { kind: 'oneOf', values: ['1000000000000000000000', '2000000000000000000000'], base: 'xs:integer' } });
    expect(inferValue(['0.0000001', '0.0000002'], 'xs:decimal', true)).toEqual({ value: { kind: 'oneOf', values: ['0.0000001', '0.0000002'], base: 'xs:decimal' } });
    // Not listed, ends a number cannot print exactly make no range.
    expect(inferValue(['9007199254740993', '9007199254740995'], 'xs:integer')).toEqual({ value: { kind: 'oneOf', values: ['9007199254740993', '9007199254740995'], base: 'xs:integer' } });
    expect(inferValue(['0.10000000000000000001', '0.3'], 'xs:double')).toEqual({ value: { kind: 'oneOf', values: ['0.10000000000000000001', '0.3'], base: 'xs:double' } });
    expect(inferValue(['1.50', '+2', '007'], 'xs:double')).toEqual({ value: { kind: 'range', min: 1.5, max: 7, base: 'xs:double' } });
    // An exponent or a minus zero the number writes exactly still spans a range, or lists numbers.
    expect(inferValue(['1e3', '2E3', '-0'], 'xs:double')).toEqual({ value: { kind: 'range', min: -0, max: 2000, base: 'xs:double' } });
    expect(inferValue(['1e3', '2'], undefined, true)).toEqual({ value: { kind: 'oneOf', values: [1000, 2] } });
    expect(inferValue(['1e-400', '5'], 'xs:double')).toEqual({ value: { kind: 'oneOf', values: ['1e-400', '5'], base: 'xs:double' } });
    expect(inferValue(['1,0'], 'xs:integer')).toEqual({ reason: '"1,0" is not a number, as the data type needs', bad: true });
    // Every literal at an end must print back, whichever is listed first.
    for (const values of [['1', '1.00000000000000000001'], ['1.00000000000000000001', '1'], ['10', '1', '0.99999999999999999']]) {
      expect(inferValue(values, 'xs:decimal')).toEqual({ value: { kind: 'oneOf', values, base: 'xs:decimal' } });
    }
    // 15 significant digits print back however large the integer.
    expect(inferValue(['10000000000000000', '20000000000000000'], undefined)).toEqual({ value: { kind: 'range', min: 1e16, max: 2e16 } });
  });

  it('splits Set.Name only with no property set written; a placeholder System or Facet is blank', () => {
    const out = imported({
      headers: ['Entity', 'Facet', 'PropertySet', 'Property', 'System', 'Value'],
      rows: [
        ['IfcWall', 'property', 'Pset_A', 'Pset_B.Width', '', '1'],
        ['IfcWall', '-', '', 'Pset_X.Depth', 'n/a', '2'],
      ],
    });
    expect(requirements(out).map((r) => r.facet)).toMatchObject([
      { type: 'property', propertySet: { value: 'Pset_A' }, baseName: { value: 'Pset_B.Width' } },
      { type: 'property', propertySet: { value: 'Pset_X' }, baseName: { value: 'Depth' } },
    ]);
    expect(out.notes.filter((n) => n.ref !== 'title')).toEqual([]);
  });

  it('bans exactly the numbers prohibited rows give; reads multiplicities; a placeholder name or value is blank', () => {
    const out = imported({
      headers: ['Entity', 'PredefinedType', 'Property', 'DataType', 'Value', 'Cardinality'],
      rows: [
        ['IfcWall', '-', 'Acme_X.LoadClass', 'IfcInteger', '1', 'prohibited'],
        ['IfcWall', '-', 'Acme_X.LoadClass', 'IfcInteger', '5', 'prohibited'],
        ['IfcWall', '-', 'Acme_X.Note', 'IfcLabel', 'x', '0..1'],
        ['IfcWall', '-', 'Acme_X.Mark', '', 'y', '1..*'],
        // Placeholders in every other cell: the specification alone.
        ['IfcSlab', 'n/a', '-', '-', '-', '-'],
        // `NA` may be a name: only no-value marks blank a name cell.
        ['IfcPipeSegment', '', 'Acme_Pipe.NA', 'IfcLabel', '100', '0..unbounded'],
        ['IfcPipeSegment', '?', 'Acme_Pipe.Size', '', '200', '1..unbounded'],
        // No entity is `?`: the row is left out.
        ['?', '', 'Acme_X.Y', '', '1', ''],
        // A bare `?` names nothing; with only a placeholder value too: the specification alone.
        ['IfcDoor', '', '?', '', '?', ''],
      ],
    });
    expect(out.state.doc.ids.specifications.map((s) => s.requirements.length)).toEqual([3, 0, 2, 0]);
    expect(out.notes).toContainEqual({ ref: 'row 9', message: 'no entity; row left out' });
    expect(out.state.doc.ids.specifications[2].applicability.facets[0]).not.toHaveProperty('predefinedType');
    expect(out.state.doc.ids.specifications[2].requirements[1]).toMatchObject({ optionality: 'required', facet: { baseName: { value: 'Size' } } });
    expect(out.state.doc.ids.specifications[2].requirements[0]).toMatchObject({ optionality: 'optional', facet: { baseName: { value: 'NA' } } });
    const [wall, slab] = out.state.doc.ids.specifications;
    expect(wall.applicability.facets[0]).not.toHaveProperty('predefinedType');
    expect(wall.requirements.map((r) => [r.optionality, r.facet])).toMatchObject([
      ['prohibited', { value: { type: 'enumeration', values: ['1', '5'] } }],
      ['optional', {}],
      ['required', {}],
    ]);
    expect(slab.requirements).toEqual([]);
    expect(out.notes.filter((n) => n.ref !== 'title' && !n.message.startsWith('a prohibited') && n.message !== 'no entity; row left out')).toEqual([]);
  });

  it('reads text examples as examples beside one list cell, but listed numbers never as a range', () => {
    const ratings = ['EI30', 'EI60', 'EI90', 'EI120', 'EI240', 'REI30', 'REI60', 'REI90', 'REI120', 'E30', 'E60'];
    const out = imported({ headers: ['Entity', 'Property', 'Value'], rows: [...ratings.map((v) => ['IfcWall', 'Acme_X.Fire', v]), ['IfcWall', 'Acme_X.Fire', 'EI30;EI60']] });
    expect(requirements(out)[0].facet).toMatchObject({ value: { type: 'pattern', pattern: '[A-Za-z]+[0-9]+' } });
    const numbers = imported({ headers: ['Entity', 'Property', 'DataType', 'Value'], rows: [['IfcWall', 'Acme_X.N', 'IfcInteger', '30;60'], ['IfcWall', 'Acme_X.N', 'IfcInteger', '90']] });
    expect(requirements(numbers)[0].facet).toMatchObject({ value: { type: 'enumeration', values: ['30', '60', '90'] } });
    // No row a single example: the texts are exact, however many. (A bare `NA` property name is kept.)
    const codes = Array.from({ length: 12 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`);
    const listed = imported({ headers: ['Entity', 'PropertySet', 'Property', 'Value'], rows: [['IfcWall', 'Acme_X', 'NA', codes.join(';')]] });
    expect(requirements(listed)[0].facet).toMatchObject({ baseName: { value: 'NA' }, value: { type: 'enumeration', values: codes } });
  });

  it('reads a blank sheet name or file stem as none', () => {
    const blank = imported({ headers: ['Entity'], rows: [['IfcWall']], name: '   ' }, false, '   .csv');
    expect(blank.state.doc.ids.info.title).toBe('Untitled');
    expect(blank.notes).toEqual([{ ref: 'title', message: 'no title; using "Untitled"' }]);
  });
});
