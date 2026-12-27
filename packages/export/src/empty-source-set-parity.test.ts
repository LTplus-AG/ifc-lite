/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { slotReferences } from './step-reference-list-slot.js';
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
  const reattachment = fixture.cases.find(test => test.name === 'a new relationship reattaches the same empty set after deletion')!;
  const editedThenReattached = {
    ...reattachment,
    name: 'editing then deleting a set before reattaching it survives reopening',
    edits: [{ type: 'CREATE_PROPERTY' as const, entityId: 10, psetName: 'P', propName: 'Reference', newValue: 'B', valueType: 0 }, ...reattachment.edits],
  };
  for (const test of [...fixture.cases, editedThenReattached]) {
    it(test.name, async () => {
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
      const sourceMax = Math.max(...store.entityIndex.byId.keys());
      if (test.newEntities) view.setExpressIdWatermark(sourceMax);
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
      const exportStep = (edited: MutablePropertyView) => new TextDecoder().decode(new StepExporter(store, edited)
        .export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00' }).content);
      const text = exportStep(view);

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

      const reopened = makeView();
      const created = view.getNewEntities();
      for (const entity of created) reopened.restoreNewEntity(entity);
      const journal = view.exportMutations();
      reopened.importMutations(journal);
      const lastAuthoredId = Math.max(sourceMax, ...created.map(entity => entity.expressId));
      const originalGuids = new Set([...input.matchAll(/'([0-9A-Za-z_$]{22})'/g)].map(match => match[1]));
      const normalise = (output: string) => output.replace(
        /^#(\d+)=(?:IFCPROPERTYSET|IFCELEMENTQUANTITY|IFCRELDEFINESBYPROPERTIES)\('([0-9A-Za-z_$]{22})'/gm,
        (head, id: string, guid: string) => Number(id) > lastAuthoredId && !originalGuids.has(guid) ? head.replace(guid, '<GUID>') : head,
      );
      expect(normalise(exportStep(reopened)), 'reopened STEP').toBe(normalise(text));
    });
  }
});

describe('empty source set deletion uses the written Name (#15105)', () => {
  async function exportAfter(edit: (view: MutablePropertyView) => void): Promise<string> {
    const input = [...fixture.header, ...fixture.sources['property single occurrence'], ...fixture.footer].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    edit(view);
    return new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4' }).content);
  }

  it('keeps the set when only the lower-priority named edit matches', async () => {
    const text = await exportAfter(view => {
      view.setPositionalAttribute(31, 2, 'Q');
      view.setAttribute(31, 'Name', 'P');
      view.deletePropertySet(10, 'P');
    });
    const set = text.split('\n').find(line => line.startsWith('#31='));
    expect(set && readStepSlots(set)?.slots[2]).toBe("'Q'");
    expect(text.split('\n').some(line => line.startsWith('#32='))).toBe(true);
  });

  it.each(['#12', '*', '.FOO.'])('deletes a set renamed to the literal %s', async (name) => {
    const text = await exportAfter(view => {
      view.setAttribute(31, 'Name', name);
      view.deletePropertySet(10, name);
    });
    expect(text.split('\n').some(line => line.startsWith('#31=') || line.startsWith('#32='))).toBe(false);
  });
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

describe('explicitly relisting an empty property set (#15365)', () => {
  async function save(source: string, edit: (view: MutablePropertyView) => void) {
    const input = [...fixture.header, ...fixture.sources[source], ...fixture.footer].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    edit(view);
    const output = new StepExporter(store, view).export({ schema: 'IFC4' });
    const lines = new TextDecoder().decode(output.content).split('\n');
    return (id: number) => {
      const line = lines.find(row => row.startsWith(`#${id}=`));
      return line ? readStepSlots(line) : undefined;
    };
  }

  it('restores the original type attachment even when the list is unchanged', async () => {
    const record = await save('property single type', view => {
      view.deletePropertySet(50, 'P');
      view.setPositionalAttribute(50, 5, ['#31']);
    });
    expect(record(50)?.slots[5]).toBe('(#31)');
    expect(record(31)?.type).toBe('IFCPROPERTYSET');
  });

  it.each(['RelatedObjects', 'RelatingPropertyDefinition'])('restores only the relationship edited through %s', async slot => {
    const record = await save('property two empty occurrence', view => {
      view.deletePropertySet(10, 'P');
      if (slot === 'RelatedObjects') view.setPositionalAttribute(32, 4, ['#10']);
      else view.setAttribute(32, 'RelatingPropertyDefinition', '#31');
    });
    expect(record(32)?.slots.slice(4)).toEqual(['(#10)', '#31']);
    expect(record(31)?.type).toBe('IFCPROPERTYSET');
    expect(record(42)).toBeUndefined();
    expect(record(41)).toBeUndefined();
  });

  it('restores all explicitly listed definitions on the occurrence without changing the type', async () => {
    const record = await save('property shared through a typed definition list', view => {
      view.deletePropertySet(10, 'P');
      view.setPositionalAttribute(32, 5, ['#31', '#41']);
    });
    expect(record(32)?.slots[4]).toBe('(#10)');
    expect(slotReferences(record(32)?.slots[5])).toEqual([31, 41]);
    expect(record(50)?.slots[5]).toBe('(#31)');
    expect(record(31)?.type).toBe('IFCPROPERTYSET');
    expect(record(41)?.type).toBe('IFCPROPERTYSET');
  });

  it('serializes the last named definition against the source reference after a draft edit', async () => {
    const record = await save('property single occurrence', view => {
      view.deletePropertySet(10, 'P');
      view.setAttribute(32, 'RelatingPropertyDefinition', 'draft');
      view.setAttribute(32, 'RelatingPropertyDefinition', '#31');
    });
    expect(record(32)?.slots.slice(4)).toEqual(['(#10)', '#31']);
    expect(record(31)?.type).toBe('IFCPROPERTYSET');
  });

  it('leaves the occurrence detached when only the type relists a shared set', async () => {
    const record = await save('property single shared', view => {
      view.deletePropertySet(50, 'P');
      view.deletePropertySet(10, 'P');
      view.setPositionalAttribute(50, 5, ['#31']);
    });
    expect(record(50)?.slots[5]).toBe('(#31)');
    expect(record(31)?.type).toBe('IFCPROPERTYSET');
    expect(record(32)).toBeUndefined();
  });

  it('honors another deletion after the explicit attachment', async () => {
    const record = await save('property single type', view => {
      view.deletePropertySet(50, 'P');
      view.setPositionalAttribute(50, 5, ['#31']);
      view.deletePropertySet(50, 'P');
    });
    expect(record(50)?.slots[5]).toBe('$');
    expect(record(31)).toBeUndefined();
  });

  it('ignores a named reference shadowed by an earlier positional edit', async () => {
    const record = await save('property single occurrence', view => {
      view.setPositionalAttribute(32, 5, '#31');
      view.deletePropertySet(10, 'P');
      view.setAttribute(32, 'RelatingPropertyDefinition', '#31');
    });
    expect(record(32)).toBeUndefined();
    expect(record(31)).toBeUndefined();
  });
});
