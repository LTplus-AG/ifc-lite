/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const fixture: {
  schema: 'IFC4X3';
  classes: string[];
  source: string[];
  cases: { description: string; edits: Mutation[] }[];
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/stratum_attribute_order.json', import.meta.url), 'utf8'));

for (const type of fixture.classes) {
  for (const { description, edits } of fixture.cases) {
    it(`writes the newest Description of ${type} (${description}, #15337)`, async () => {
      const source = fixture.source.join('\n').replace('=CLASS(', `=${type}(`);
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
      const view = new MutablePropertyView(null, 'stratum');
      new StoreEditor(store, view);
      view.importMutations(JSON.stringify({ mutations: edits }));
      const { content } = new StepExporter(store, view).export({ schema: fixture.schema, applyMutations: true });
      const line = new TextDecoder().decode(content).split('\n').find(row => row.startsWith('#50='));
      expect(line).toContain(`,'Stratum','${description}',`);
    });
  }
}
