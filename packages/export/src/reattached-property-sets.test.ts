/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property set deleted by name and attached again later in the journal
 * (#15365). `rust/export/tests/issue_15365_reattached_property_sets.rs` runs
 * the same cases through the Rust writer.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';

const fixture: {
  header: string[];
  footer: string[];
  sources: Record<string, string[]>;
  cases: { name: string; source: string; edits: Partial<Mutation>[]; newEntities?: NewEntity[];
    /** Owner -> each set it has: members of the file by reference, new ones by value. */
    sets: Record<string, string[][]>; keep: string[]; gone: string[];
    /** Text the file has, for records with a new id. */
    text?: string[] }[];
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/reattached_property_sets.json', import.meta.url), 'utf8'));

const refs = (slot: string): string[] => slot.match(/#\d+/g) ?? [];
const sorted = (sets: string[][]) => sets.map(set => [...set].sort()).sort((a, b) => a.join().localeCompare(b.join()));

describe('a later explicit write restores the attachments it names (#15365)', () => {
  // A creation row that matches no restored body is reported and skipped.
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(fixture.cases)('$name', async test => {
    const input = [...fixture.header, ...fixture.sources[test.source], ...fixture.footer].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'model');
    // As the viewer and StoreEditor do: a named write replaces a positional edit of its slot.
    view.setAttributeSource(store);
    view.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
    view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    for (const entity of test.newEntities ?? []) view.restoreNewEntity(entity);
    const mutations = test.edits.map((edit, index) => ({ id: String(index), timestamp: index, modelId: 'model', ...edit }));
    view.importMutations(JSON.stringify({ modelId: 'model', mutations }));

    const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00' }).content);
    const lines = text.split('\n');
    const rows = new Map(lines.flatMap(line => {
      const id = /^#\d+/.exec(line)?.[0], record = id && readStepSlots(line);
      return id && record ? [[id, record] as const] : [];
    }));
    const members = (set: string) => refs(rows.get(set)?.slots[4] ?? '').map(id =>
      rows.has(id) && input.includes(`\n${id}=`) ? id : rows.get(id)?.slots[2] ?? `missing member ${id}`);
    for (const [owner, expected] of Object.entries(test.sets)) {
      const attached = [...rows.values()].flatMap(({ type, slots }) =>
        type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(owner) ? refs(slots[5]) : []);
      const own = rows.get(owner);
      if (own?.type === 'IFCWALLTYPE') attached.push(...refs(own.slots[5]));
      for (const set of attached) expect(rows.has(set), `${set} of ${owner} is written`).toBe(true);
      expect(sorted(attached.map(members)), owner).toEqual(sorted(expected));
    }
    for (const row of test.keep) expect(lines.some(line => line.startsWith(row)), `${row} is kept`).toBe(true);
    for (const row of test.gone) expect(lines.some(line => line.startsWith(row)), `${row} is gone`).toBe(false);
    for (const part of test.text ?? []) expect(text).toContain(part);
  });
});
