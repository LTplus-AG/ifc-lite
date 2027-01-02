/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { OPEN_FILE_REASONS, type Ambiguity } from '@ifc-lite/encoding';
import { loadSchema, Model, validateDataStore, validateModel, validateStepText } from '../src/index.js';

const file = (data: string) => `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('x.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCDIRECTION((0.,0.,0.));
${data}
ENDSEC;END-ISO-10303-21;
`;
const OPEN: Array<[Ambiguity, string]> = [["text", "#2=IFCLABEL('\\S\\'');"], ['comment', '/* a *\n/'], ['slashes', '/*/ a */'], ['zero', '/*\0*/']];

describe('a file with characters that the checks do not support yet', () => {
  for (const [name, data] of OPEN) it(`stays open as a whole: ${name}`, async () => {
    const text = file(data);
    const store = await new IfcParser().parseColumnar(Uint8Array.from(text, sign => sign.charCodeAt(0)).buffer as ArrayBuffer);
    for (const report of [await validateStepText(text), await validateDataStore(store)]) {
      expect(report).toMatchObject({ schema: 'IFC4_ADD2_TC1', schemaIdentifiers: ['IFC4'], valid: false, findings: [], stats: { instances: 0 } });
      expect(report.notEvaluated).toEqual([{ scope: 'schema', owner: 'file', label: 'content', reason: OPEN_FILE_REASONS[name] }]);
    }
  });

  for (const input of ['text', 'store'] as const) it(`keeps the result on a model from ${input}`, async () => {
    const text = file('/*/ a */');
    const schema = await loadSchema('IFC4');
    const model = input === 'text' ? Model.fromStepText(text, schema)
      : Model.fromDataStore(await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer), schema);
    const report = validateModel(model, { categories: [] });
    expect(report).toMatchObject({ schema: schema.name, valid: false, findings: [], stats: { instances: 0 } });
    expect(report.notEvaluated).toEqual([{ scope: 'schema', owner: 'file', label: 'content', reason: OPEN_FILE_REASONS.slashes }]);
  });

  it('reports the file before a missing or unknown schema', async () => {
    for (const header of ['', "FILE_SCHEMA(('OTHER'));"]) {
      const report = await validateStepText(file('/*/ a */').replace("FILE_SCHEMA(('IFC4'));", header));
      expect(report).toMatchObject({ schema: 'unsupported', valid: false, findings: [] });
      expect(report.notEvaluated).toEqual([{ scope: 'schema', owner: 'file', label: 'content', reason: OPEN_FILE_REASONS.slashes }]);
    }
  });

  it('is checked as before without them', async () => {
    const report = await validateStepText(file('/* a */'));
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.stats.instances).toBe(1);
  });

  it.each(['{', 'glTF', '3D Geometry File Format 70'])('refuses prefixed STEP stores parsed by parseColumnar (%s)', async prefix => {
    const text = prefix + file('/*/ a */').replace('#1=IFCDIRECTION((0.,0.,0.));', '#1=IFCDIRECTION((1.,0.,0.));');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
    const schema = await loadSchema('IFC4');
    for (const report of [await validateDataStore(store), validateModel(Model.fromDataStore(store, schema))]) {
      expect(report).toMatchObject({ valid: false, findings: [], stats: { instances: 0 } });
      expect(report.notEvaluated).toEqual([{ scope: 'schema', owner: 'file', label: 'content', reason: OPEN_FILE_REASONS.slashes }]);
    }
  });

  it('does not flag a tabular JSON store containing ISO-10303-21 as STEP ambiguity', async () => {
    const json = JSON.stringify({ header: { id: 'x.ifcx' }, data: [{ path: 'a', attributes: { note: 'ISO-10303-21;/*/' } }] });
    const bytes = new TextEncoder().encode(json);
    const report = await validateDataStore({
      sourceKind: 'tabular',
      source: {
        byteLength: bytes.byteLength,
        slice: (s, e) => bytes.subarray(s, e),
        decodeUtf8: (s, e) => new TextDecoder().decode(bytes.subarray(s, e)),
      },
      entityIndex: { byId: new Map() },
    });
    expect(report.schema).toBe('unsupported');
    expect(report.notEvaluated).toEqual([]);
  });
});
