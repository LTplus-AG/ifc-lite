/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the shared schema-aware SELECT qualification parity suite
 * (#14981). Both this test and `rust/export/tests/step_log_select_parity.rs`
 * read `rust/export/tests/fixtures/select_qualification_parity.json` and assert
 * the same exported STEP records.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, type NewEntity } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';

interface ParityCase {
  name: string;
  schema?: StepExportOptions['schema'];
  source: string[];
  log: { mutations: unknown[]; newEntities?: NewEntity[] };
  expectedLines: string[];
  forbiddenSubstrings: string[];
}

const fixturePath = fileURLToPath(
  new URL('../../../rust/export/tests/fixtures/select_qualification_parity.json', import.meta.url),
);

const fixture: { timeStamp: string; cases: ParityCase[] } = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('schema-aware SELECT qualification parity — TypeScript (#14981)', () => {
  it.each(fixture.cases)('$name', async (c) => {
    const bytes = new TextEncoder().encode(`${c.source.join('\n')}\n`);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    for (const entity of c.log.newEntities ?? []) view.restoreNewEntity(entity);
    view.importMutations(JSON.stringify(c.log));

    const detected = store.schemaVersion === 'IFC2X3' || store.schemaVersion === 'IFC4' || store.schemaVersion === 'IFC4X3'
      ? store.schemaVersion
      : 'IFC4';
    const result = new StepExporter(store, view).export({
      schema: c.schema ?? detected,
      applyMutations: true,
    });
    const text = new TextDecoder().decode(result.content);
    const lines = text.split(/\r?\n/);

    for (const expected of c.expectedLines) {
      expect(lines).toContain(expected);
    }
    for (const forbidden of c.forbiddenSubstrings) {
      expect(text).not.toContain(forbidden);
    }
  });
});
