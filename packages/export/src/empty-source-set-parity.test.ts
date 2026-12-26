/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const fixture: {
  header: string[];
  footer: string[];
  sources: Record<string, string[]>;
  cases: { name: string; source: string; edits: Partial<Mutation>[]; occurrence: string[]; ownerType: string[]; keepGuids: string[]; keepRecords?: string[];
    noPropertyBase?: boolean; isolatedOccurrence?: boolean; newEntities?: NewEntity[] }[];
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/empty_source_set_ownership.json', import.meta.url), 'utf8'));

const refs = (slot: string) => Array.from(slot.matchAll(/#\d+/g), match => match[0]);

describe('empty source set ownership (#15105)', () => {
  const cases = fixture.cases.flatMap(test => test.newEntities
    ? [{ test, reopen: false }, { test, reopen: true }]
    : [{ test, reopen: false }]);
  for (const { test, reopen } of cases) {
    it(reopen ? `${test.name} (reopened)` : test.name, async () => {
      const input = [...fixture.header, ...fixture.sources[test.source], ...fixture.footer].join('\n');
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
      function makeView(): MutablePropertyView {
        const view = new MutablePropertyView(null, 'model');
        if (!test.noPropertyBase) view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
        view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
        return view;
      }
      const view = makeView();
      const mutations = test.edits.map((edit, timestamp) => ({ id: String(timestamp), timestamp, modelId: 'model', ...edit }));
      if (test.newEntities) {
        const sourceMax = Math.max(...store.entityIndex.byId.keys());
        view.setExpressIdWatermark(sourceMax);
      }
      let from = 0;
      for (const [index, row] of mutations.entries()) {
        if (row.type !== 'CREATE_ENTITY') continue;
        const entity = test.newEntities?.find(body => body.expressId === row.entityId);
        if (!entity) throw new Error(`No fixture payload for entity #${row.entityId}`);
        view.importMutations(JSON.stringify({ modelId: 'model', mutations: mutations.slice(from, index) }));
        expect(view.createEntity(entity.type, entity.attributes).expressId).toBe(entity.expressId);
        from = index + 1;
      }
      view.importMutations(JSON.stringify({ modelId: 'model', mutations: mutations.slice(from) }));
      const savedView = reopen ? makeView() : view;
      if (reopen) {
        for (const entity of view.getNewEntities()) savedView.restoreNewEntity(entity);
        savedView.importMutations(view.exportMutations());
      }
      const text = new TextDecoder().decode(new StepExporter(store, savedView).export({ schema: 'IFC4' }).content);

      const rows = new Map(text.split('\n').flatMap(line => {
        const id = /^#\d+/.exec(line)?.[0];
        const record = id && readStepSlots(line);
        return id && record ? [[id, record] as const] : [];
      }));
      const setsOf = (owner: string) => [...rows.values()].flatMap(({ type, slots }) =>
        type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(owner) ? refs(slots[5]) : []);
      const occurrenceSets = setsOf('#10');
      const ownSets = refs(rows.get('#50')?.slots[5] ?? '$');
      const membersOf = (sets: string[], expected: string[]) => {
        expect(new Set(sets).size).toBe(sets.length);
        expect(sets.map(id => {
          const set = rows.get(id);
          expect(set).toBeDefined();
          const members = refs(set!.slots[set!.type === 'IFCPROPERTYSET' ? 4 : 5]);
          if (members.length === 0) return 'empty';
          expect(members).toHaveLength(1);
          const member = rows.get(members[0]);
          expect(member).toBeDefined();
          return member!.type === 'IFCPROPERTYSINGLEVALUE' ? member!.slots[2] : ',' + Number(member!.slots[3]);
        }).sort()).toEqual([...expected].sort());
      };
      membersOf(occurrenceSets, test.occurrence);
      membersOf(ownSets, test.ownerType);
      if (test.isolatedOccurrence) {
        const peerSets = setsOf('#11');
        membersOf(peerSets, test.occurrence);
        expect(occurrenceSets.some(id => peerSets.includes(id))).toBe(false);
      }
      for (const guid of test.keepGuids) expect(text.split("'" + guid + "'")).toHaveLength(2);
      for (const record of test.keepRecords ?? []) expect(rows.has(record.slice(0, -1))).toBe(true);
    });
  }
});

it('bakes a deletion of the only empty source set into a merged file (#15105)', async () => {
  const input = [...fixture.header, ...fixture.sources['property single occurrence'], ...fixture.footer].join('\n');
  const parser = new IfcParser();
  const store = await parser.parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const otherStore = await parser.parseColumnar(new TextEncoder().encode([...fixture.header, ...fixture.footer].join('\n')).buffer,
    { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  view.deletePropertySet(10, 'P');

  const { content } = await new MergedExporter([
    { id: 'first', name: 'Edited', dataStore: store, mutationView: view },
    { id: 'second', name: 'Other', dataStore: otherStore },
  ]).exportAsync({ schema: 'IFC4' });
  const end = new TextDecoder().decode(content);
  expect(end).toContain('IFCWALL(');
  expect(end).not.toContain('IFCPROPERTYSET(');
});
