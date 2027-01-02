/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { loadSchema, Model, validateDataStore, validateModel, validateStepText } from '../src/index.js';

type Ambiguity = 'text' | 'comment' | 'slashes' | 'zero';
const OPEN_FILE_REASONS: Record<Ambiguity, string> = {
  text: 'This file writes a special character, such as "§", in a form of the old spelling (`\\S\\`) that this check does not support yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'Write the character in the newer spelling, for example `\\X2\\00A7\\X0\\` for "§", and check the file again.',
  comment: 'This file contains `*` and `/` with only line breaks or special characters between them. '
    + 'This check does not support that yet. The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they close a comment, write `*/` without anything in between. Otherwise add a space between them, and check the file again.',
  slashes: 'This file contains the characters `/*/`. This check does not support them yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they start a comment, put a space after `/*`, and check the file again. '
    + 'If it is part of a text, such as a web address, write `/\\X\\2A/` in the file instead.',
  zero: 'This file contains a zero byte (NUL). The file was therefore not fully checked. '
    + 'Export the file again, and check the new file.',
};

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

  it('applies the full Q411 gate across validateDataStore and Model.fromDataStore while keeping scanWarnings gentle', async () => {
    const schema = await loadSchema('IFC4');
    const clean = file('');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(clean).buffer as ArrayBuffer, { disableWorkerScan: true });

    // 1. Dropped retained STEP source bytes on a non-empty store
    const droppedSourceStore = {
      ...store,
      source: { byteLength: 0, decodeUtf8: () => '' },
    };
    for (const report of [await validateDataStore(droppedSourceStore), validateModel(Model.fromDataStore(droppedSourceStore, schema), { categories: [] })]) {
      expect(report.valid).toBe(false);
      expect(report.findings).toEqual([]);
      expect(report.notEvaluated).toEqual([
        expect.objectContaining({ scope: 'schema', owner: 'file', label: 'content', reason: expect.stringMatching(/no retained STEP source/i) }),
      ]);
    }

    // 2. Missing DATA section
    const noDataText = "ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('x.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;END-ISO-10303-21;\n";
    const noDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(noDataText).buffer as ArrayBuffer, { disableWorkerScan: true });
    for (const report of [await validateDataStore(noDataStore), validateModel(Model.fromDataStore(noDataStore, schema), { categories: [] })]) {
      expect(report.valid).toBe(false);
      expect(report.findings).toEqual([]);
      expect(report.notEvaluated).toEqual([
        expect.objectContaining({ scope: 'schema', owner: 'file', label: 'content', reason: expect.stringMatching(/no DATA section/i) }),
      ]);
    }

    // 3. Truncated STEP envelope (missing END-ISO-10303-21;) — even with categories: []
    const truncatedText = clean.replace('END-ISO-10303-21;', '');
    const truncatedStore = await new IfcParser().parseColumnar(new TextEncoder().encode(truncatedText).buffer as ArrayBuffer, { disableWorkerScan: true });
    for (const report of [
      await validateDataStore(truncatedStore, { categories: [] }),
      validateModel(Model.fromDataStore(truncatedStore, schema), { categories: [] }),
    ]) {
      expect(report.valid).toBe(false);
      expect(report.notEvaluated).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ scope: 'schema', owner: 'file', label: 'content', reason: expect.stringMatching(/truncated/i) }),
        ]),
      );
    }

    // 4. Partial-read scanWarnings (e.g. oversized expressId) stay gentle and still evaluate the readable model
    const partialStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(file('#999999999999=IFCDIRECTION((1.,0.,0.));')).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const partialReport = await validateDataStore(partialStore);
    expect(partialReport.stats.instances).toBeGreaterThan(0);
    expect(partialReport.notEvaluated.some(n => n.owner === 'file' && n.label === 'content')).toBe(false);
  });
});
