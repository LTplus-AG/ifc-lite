/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnProperties, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
import { MutablePropertyView, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const original: {
  header: string[];
  footer: string[];
  sources: Record<string, string[]>;
  cases: { name: string; source: string; edits: Partial<Mutation>[]; occurrence: string[]; ownerType: string[]; ownerTypeSlot?: string; keepGuids: string[]; keepRecords?: string[]; omitRecords?: string[];
    noPropertyBase?: boolean; isolatedOccurrence?: boolean; restoreWithoutCreationToken?: boolean; replaySavedPayload?: boolean; visibilityRoots?: number[]; newEntities?: NewEntity[];
    expectedTypeQuantities?: string[]; expectedPeer?: string[]; ownedSourceAtoms?: string[]; sdkMemberDelete?: boolean; checkLiveSession?: boolean; sdkJournal?: boolean; expectedSession?: { owner: number; ownerKind: 'type' | 'occurrence'; sets: Record<string, string>[]; setNames?: string[] } }[];
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/empty_source_set_ownership.json', import.meta.url), 'utf8'));

const chronological: Pick<typeof original, 'sources' | 'cases'> =
  JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/attachment_ownership_sequences.json', import.meta.url), 'utf8'));
const fixture = {
  ...original,
  sources: { ...original.sources, ...chronological.sources },
  cases: [...original.cases, ...chronological.cases],
};

const refs = (slot: string) => Array.from(slot.matchAll(/#\d+/g), match => match[0]);

describe('empty source set ownership (#15105)', () => {
  const reattachment = fixture.cases.find(test => test.name === 'a new relationship reattaches the same empty set after deletion')!;
  const editedThenReattached = {
    ...reattachment,
    name: 'editing then deleting a set before reattaching it survives reopening',
    edits: [{ type: 'CREATE_PROPERTY' as const, entityId: 10, psetName: 'P', propName: 'Reference', newValue: 'B', valueType: 0 }, ...reattachment.edits],
  };
  const quantitySwap = fixture.cases.find(test => test.expectedTypeQuantities)!;
  const relatedOnly = { ...quantitySwap, name: 'type list removal with a relationship-only extractor (#15365)' };
  for (const test of [...fixture.cases, editedThenReattached, relatedOnly]) {
    it(test.name, async () => {
      const input = [...fixture.header, ...fixture.sources[test.source], ...fixture.footer].join('\n');
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
      function makeView(): MutablePropertyView {
        const view = new MutablePropertyView(null, 'model');
        view.setAttributeSource(store);
        if (!test.noPropertyBase) {
          view.setOnDemandExtractor((id, current = view, owner = id) =>
            (test.sdkMemberDelete || test.checkLiveSession) && test.expectedSession?.ownerKind === 'type'
              ? extractTypeEntityOwnProperties(store, id, current) : extractPropertiesOnDemand(store, id, current, owner));
        }
        view.setQuantityExtractor((id, current) => test !== relatedOnly && test.expectedTypeQuantities
          ? extractTypeEntityOwnQuantities(store, id, current) : extractQuantitiesOnDemand(store, id));
        return view;
      }
      const view = makeView();
      const mutations = test.edits.map((edit, timestamp) => ({ id: String(timestamp), timestamp, modelId: 'model', ...edit }));
      const sourceMax = Math.max(...store.entityIndex.byId.keys());
      if (test.newEntities) view.setExpressIdWatermark(sourceMax);
      if (test.replaySavedPayload) {
        for (const entity of test.newEntities ?? []) view.restoreNewEntity(entity);
        view.importMutations(JSON.stringify({ modelId: 'model', mutations }));
      } else {
        let from = 0;
        for (const [index, row] of mutations.entries()) {
          if (row.type !== 'CREATE_ENTITY') continue;
          const entity = test.newEntities?.find(body => body.expressId === row.entityId);
          if (!entity) throw new Error(`No fixture payload for entity #${row.entityId}`);
          view.importMutations(JSON.stringify({ modelId: 'model', mutations: mutations.slice(from, index) }));
          const created = view.createEntity(entity.type, entity.attributes);
          expect(created.expressId).toBe(entity.expressId);
          // The raw model journal must identify the same creation as the SDK's saved body.
          if (created.creationId) row.id = created.creationId;
          from = index + 1;
        }
        view.importMutations(JSON.stringify({ modelId: 'model', mutations: mutations.slice(from) }));
      }
      const visibility = test.visibilityRoots
        ? { visibleOnly: true, hiddenEntityIds: new Set<number>(), isolatedEntityIds: new Set(test.visibilityRoots) } : {};
      const exportStep = (edited: MutablePropertyView) => new TextDecoder().decode(new StepExporter(store, edited)
        .export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00', ...visibility }).content);
      if (test.sdkMemberDelete) {
        expect.soft(view.getMutations().some(row => row.type === 'DELETE_PROPERTY' && row.propName === 'Reference'),
          'SDK recorded the restored member deletion').toBe(true);
      }
      if (test.expectedSession && !test.sdkMemberDelete && !test.sdkJournal) {
        // The ownership model exercises the original journal, including explicit member deletes.
        // The current view can otherwise discard a delete of a member hidden by its name mask.
        view.getMutations = (since = 0) => mutations.slice(since) as Mutation[];
      }
      if (test.expectedTypeQuantities && test !== relatedOnly) {
        expect.soft(view.getQuantitiesForEntity(50).map(set => set.name), 'live type quantities').toEqual(test.expectedTypeQuantities);
      }
      const text = exportStep(view);
      if (test.expectedSession) {
        const { owner, ownerKind, sets, setNames } = test.expectedSession;
        const expected = sets.map((members, index) => JSON.stringify([setNames?.[index] ?? 'P', Object.entries(members)
          .sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => [name, value, null])])).sort();
        const signature = (properties: ReadonlyArray<{ name: string; properties: ReadonlyArray<{ name: string; value: unknown; unit?: string }> }>) => properties
          .filter(set => setNames || set.name === 'P')
          .map(set => JSON.stringify([set.name, [...set.properties].sort((a, b) => a.name.localeCompare(b.name))
            .map(property => [property.name, property.value, property.unit ?? null])])).sort();
        if (test.checkLiveSession) {
          expect.soft(signature(view.getForEntity(owner)), 'property sets read from the live session').toEqual(expected);
        }
        const reopened = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
        const readProperties = ownerKind === 'type' ? extractTypeEntityOwnProperties : extractPropertiesOnDemand;
        expect.soft(signature(readProperties(reopened, owner)), 'property sets read from STEP').toEqual(expected);
      }

      const rowsById = new Map(text.split('\n').flatMap(line => {
        const id = /^#\d+/.exec(line)?.[0];
        const record = id && readStepSlots(line);
        return id && record ? [[id, record] as const] : [];
      }));
      const setsOf = (owner: string) => [...rowsById.values()].flatMap(({ type, slots }) =>
        type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(owner) ? refs(slots[5]) : []);
      const occurrenceSets = setsOf('#10');
      if (test.expectedTypeQuantities) expect(setsOf('#50'), 'type has no occurrence relationships').toEqual([]);
      const ownSlot = rowsById.get('#50')?.slots[5]?.trim();
      const ownSets = refs(ownSlot ?? '$');
      if (test.ownerTypeSlot !== undefined) expect(ownSlot).toBe(test.ownerTypeSlot);
      const membersOf = (sets: string[], expected: string[]) => {
        expect(new Set(sets).size).toBe(sets.length);
        expect(sets.map(id => {
          const set = rowsById.get(id);
          expect(set).toBeDefined();
          const members = refs(set!.slots[set!.type === 'IFCPROPERTYSET' ? 4 : 5]);
          if (members.length === 0) return 'empty';
          const rows = members.map(memberId => {
            const member = rowsById.get(memberId);
            expect(member).toBeDefined();
            return member!;
          });
          const value = ({ type, slots }: typeof rows[number]) => {
            if (type === 'IFCPROPERTYSINGLEVALUE') {
              if (rows.length > 1 && slots[3]?.startsWith('#')) return `${slots[2]}@${slots[3]}`;
              return slots[2];
            }
            if (type === 'IFCQUANTITYLENGTH') return ',' + Number(slots[3]);
            return `${type}(${slots[2]})`;
          };
          if (rows.length === 1 && test.expectedSession === undefined) return value(rows[0]);
          return rows.map(member => `${member.slots[0]}=${value(member)}`).sort().join(', ');
        }).sort()).toEqual([...expected].sort());
      };
      membersOf(occurrenceSets, test.occurrence);
      membersOf(ownSets, test.ownerType);
      if (test.expectedPeer) membersOf(setsOf('#11'), test.expectedPeer);
      for (const atom of test.ownedSourceAtoms ?? []) {
        const attachedIds = [...occurrenceSets, ...ownSets];
        expect(attachedIds).toHaveLength(1);
        expect(refs(rowsById.get(attachedIds[0])?.slots[4] ?? '')).toContain(atom);
      }
      if (test.isolatedOccurrence) {
        const peerSets = setsOf('#11');
        membersOf(peerSets, test.occurrence);
        expect(occurrenceSets.some(id => peerSets.includes(id))).toBe(false);
      }
      for (const guid of test.keepGuids) expect(text.split("'" + guid + "'")).toHaveLength(2);
      for (const record of test.omitRecords ?? []) expect(rowsById.has(record)).toBe(false);
      for (const record of test.keepRecords ?? []) expect(rowsById.has(record.slice(0, -1))).toBe(true);

      const reopened = makeView();
      const created = view.getNewEntities();
      for (const entity of created) {
        reopened.restoreNewEntity(test.restoreWithoutCreationToken ? { ...entity, creationId: undefined } : entity);
      }
      const journal = view.exportMutations();
      reopened.importMutations(journal);
      if (test.expectedSession && !test.sdkMemberDelete && !test.sdkJournal) reopened.getMutations = view.getMutations;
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
