/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter, type StepExportOptions } from './step-exporter.js';

type AttachedValue = { owner: number; set: string; description?: string; property: string; value: string };
type Edits = NonNullable<StepExportOptions['georefMutations']>;
const vectors: {
  source: string[];
  cases: Array<{
    name: string;
    omit: number[];
    add?: string[];
    log: { mutations: unknown[]; georefMutations: Edits };
    contains: string[];
    absent?: string[];
    attached?: AttachedValue[];
    memberships: Record<string, number[]>;
    removed: number[];
    warning: string | null;
  }>;
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/georef_set_retention_vectors.json', import.meta.url), 'utf8'));

/** Check the edited value through the relationships and member records in the actual export. */
function expectAttachedValues(text: string, expected: readonly AttachedValue[]): void {
  const rows = new Map(text.split('\n').flatMap(line => {
    const id = /^#\d+/.exec(line)?.[0];
    const row = id !== undefined ? readStepSlots(line) : null;
    return id !== undefined && row ? [[id, row] as const] : [];
  }));
  const refs = (slot: string): string[] => slot.match(/#\d+/g) ?? [];
  for (const { owner, set, description, property, value } of expected) {
    const found = [...rows.values()].some(relation => relation.type === 'IFCRELDEFINESBYPROPERTIES'
      && refs(relation.slots[4]).includes('#' + owner)
      && refs(relation.slots[5]).some(id => {
        const pset = rows.get(id);
        return pset?.type === 'IFCPROPERTYSET' && pset.slots[2] === "'" + set + "'"
          && (description === undefined || pset.slots[3] === description)
          && refs(pset.slots[4]).some(member => {
            const row = rows.get(member);
            return row?.type === 'IFCPROPERTYSINGLEVALUE' && row.slots[0] === "'" + property + "'" && row.slots[2] === value;
          });
      }));
    expect(found, '#' + owner + ' ' + set + '.' + property + ' = ' + value + (description ? ' with Description ' + description : '')).toBe(true);
  }
}

describe('retention and final units in georeferencing property sets (#14603)', () => {
  for (const c of vectors.cases) {
    it(c.name, async () => {
      const lines = vectors.source.filter(line => !c.omit.some(id => line.startsWith('#' + id + '=')));
      lines.splice(lines.lastIndexOf('ENDSEC;'), 0, ...c.add ?? []);
      const source = lines.join('\n') + '\n';
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
      const view = new MutablePropertyView(null, 'model');
      view.setAttributeSource(store);
      view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
      view.importMutations(JSON.stringify(c.log));
      const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', georefMutations: c.log.georefMutations });
      const text = new TextDecoder().decode(content);
      for (const record of c.contains) expect(text).toContain(record);
      for (const record of c.absent ?? []) expect(text).not.toContain(record);
      if (c.attached) expectAttachedValues(text, c.attached);
      for (const id of c.removed) expect(text).not.toMatch(new RegExp('#' + id + '\\b'));
      for (const [name, members] of Object.entries(c.memberships)) {
        const set = text.split('\n').find(line => line.includes('=IFCPROPERTYSET(') && line.includes(",'" + name + "',"));
        expect(set).toBeDefined();
        for (const id of members) expect(set).toMatch(new RegExp('#' + id + '\\b'));
      }
      if (c.warning) expect(stats.warnings.join('\n')).toContain(c.warning);
    });
  }

  it('keeps in-place georeferencing and legacy sets out of a delta export', async () => {
    const source = vectors.source.join('\n') + '\n';
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
    const { content, stats } = new StepExporter(store).export({
      schema: 'IFC4', deltaOnly: true, georefMutations: { mapConversion: { eastings: 5 } },
    });
    expect(new TextDecoder().decode(content)).not.toMatch(/^#\d+=/m);
    expect(stats.warnings.join('\n')).toContain('georeferencing edits');
  });
});
