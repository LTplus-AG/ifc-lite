/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A replayed detach that names a predefined set hides nothing, so it is no change either (#14736). */
import { describe, expect, it, vi } from 'vitest';
import { IfcParser, extractPredefinedPropertySetNames, extractPredefinedPropertySetRefs, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const LINING = '1Ce0tO3vL7gR2pN6mS4aU1', BLANK = '1Ce0tO3vL7gR2pN6mS4aU2', EMPTY = '1Ce0tO3vL7gR2pN6mS4aU3', ORDINARY = '1Ce0tO3vL7gR2pN6mS4aU4';
const DOOR = 20, TYPE = 60, NAME = 'Lining';

/** A door and a door type, each with a lining, one without values, an ordinary set without
 * properties and an ordinary one with a property, all of one name. */
const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lining.ifc','2026-12-23T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCDOOR('2Z2BGIG3j5fRzbeoRb82L1',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#21=IFCDOORLININGPROPERTIES('${LINING}',$,'${NAME}',$,0.1,0.05,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORLININGPROPERTIES('${BLANK}',$,'${NAME}',$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#23=IFCPROPERTYSET('${EMPTY}',$,'${NAME}',$,());
#24=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#25=IFCPROPERTYSET('${ORDINARY}',$,'${NAME}',$,(#24));
#31=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV1',$,$,$,(#20),#21);
#32=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#20),#22);
#33=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV3',$,$,$,(#20),#23);
#34=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV4',$,$,$,(#20),#25);
#60=IFCDOORTYPE('02noD_fgv7DRHMvfv0SV01',$,'DT',$,$,(#21,#22,#23,#25),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
ENDSEC;
END-ISO-10303-21;`;

async function open(lookup: 'sets' | 'names' = 'sets') {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setPredefinedSetNames((id, occurrence, current = view) => lookup === 'names'
    ? extractPredefinedPropertySetNames(store, id, current, occurrence) : extractPredefinedPropertySetRefs(store, id, current, occurrence));
  const refs = (id: number) => extractPredefinedPropertySetRefs(store, id, view);
  const save = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-12-23T08:00:00' }).content);
  return { view, refs, save };
}
/** A detach recorded without a reader, as an older change file has it. */
function detached(id: number, globalId: string, setName = NAME): string {
  const journal = new MutablePropertyView(null, 'm');
  journal.deletePropertySet(id, setName, { globalId });
  return journal.exportMutations();
}
const listed = (view: MutablePropertyView, id: number) => view.getEffectiveChanges().filter(change => change.entityId === id && change.kind === 'pset-deleted').map(change => change.setGlobalId);
const pending = (view: MutablePropertyView, id: number) => [view.hasPendingChanges(), view.hasChanges(id), view.getPendingWriteGroupCount(), view.getModifiedEntityCount()];

describe.each([['an ordinary element', DOOR], ['a type', TYPE]])('a replayed detach on %s', (_what, id) => {
  it.each([['with values', LINING], ['without values', BLANK]])('counts nothing when it names a predefined set %s', async (_which, globalId) => {
    const { view, refs, save } = await open();
    const untouched = save();
    view.importMutations(detached(id, globalId));
    expect(view.getEffectiveChanges()).toEqual([]);
    expect(view.getEffectiveChanges(id)).toEqual([]);
    expect(pending(view, id)).toEqual([false, false, 0, 0]);
    expect(refs(id).map(set => set.globalId)).toEqual([LINING, BLANK]);
    expect(save()).toBe(untouched);
    // The journal keeps the entry, so that a further export says the same.
    expect(view.getMutations()).toHaveLength(1);
  });

  it.each([['with a property', ORDINARY], ['without properties, which no reader lists', EMPTY], ['the file does not have', '3Ce0tO3vL7gR2pN6mS4aU9']])(
    'still counts when it names an ordinary set %s', async (_which, globalId) => {
      const { view } = await open();
      view.importMutations(detached(id, globalId));
      expect(listed(view, id)).toEqual([globalId]);
      expect(pending(view, id)).toEqual([true, true, 1, 1]);
    });

  it('counts only the detach that hides a set, and other edits beside it', async () => {
    const { view } = await open();
    view.importMutations(detached(id, LINING));
    view.importMutations(detached(id, ORDINARY));
    expect(listed(view, id)).toEqual([ORDINARY]);
    expect(view.getPendingWriteGroupCount()).toBe(1);
    view.setAttribute(id, 'Name', 'Edited');
    expect(view.getPendingWriteGroupCount()).toBe(2);
    expect(view.getEffectiveChanges(id).map(change => change.kind).sort()).toEqual(['attribute', 'pset-deleted']);
  });

  it.each([['with the record number', true], ['without a record number', false]])(
    'stays listed %s after a predefined set took over the GlobalId', async (_which, inSession) => {
      const { view, refs } = await open();
      if (inSession) expect(view.deletePropertySet(id, NAME, { globalId: ORDINARY }).setExpressId).toBe(25);
      else view.importMutations(detached(id, ORDINARY));
      view.setPositionalAttribute(25, 0, '1Ce0tO3vL7gR2pN6mS4aU8');
      view.setPositionalAttribute(21, 0, ORDINARY);
      expect(listed(view, id)).toEqual([ORDINARY]);
      expect(view.hasChanges(id)).toBe(true);
      expect(refs(id).map(set => set.globalId)).toEqual([ORDINARY, BLANK]);
    });

  it('compares a predefined set by what it was called in the file', async () => {
    const { view } = await open();
    view.importMutations(detached(id, LINING));
    view.setPositionalAttribute(21, 0, '1Ce0tO3vL7gR2pN6mS4aU8');
    expect(listed(view, id)).toEqual([]);
    expect(view.hasChanges(id)).toBe(false);
  });
});

it('still counts the detach where a host gives only the names, which do not say which set is meant', async () => {
  const { view } = await open('names');
  view.importMutations(detached(DOOR, LINING));
  expect(listed(view, DOOR)).toEqual([LINING]);
});

it('recognises a predefined set that the session added to an element', async () => {
  const { view } = await open();
  const own = '1Ce0tO3vL7gR2pN6mS4aU7';
  view.importMutations(detached(DOOR, own));
  expect(listed(view, DOOR)).toEqual([own]);
  const lining = view.createEntity('IFCDOORLININGPROPERTIES', [own, null, NAME, ...Array<null>(14).fill(null)]);
  view.createEntity('IFCRELDEFINESBYPROPERTIES', ['2Df1uP4wM8hS3qO7nT5bV8', null, null, null, [`#${DOOR}`], `#${lining.expressId}`]);
  expect(listed(view, DOOR)).toEqual([]);
});

it('asks the reader again only after a change, and follows undo and redo', async () => {
  const { view } = await open();
  view.importMutations(detached(DOOR, ORDINARY));
  const read = vi.fn(() => []);
  view.setOnDemandExtractor(read);
  expect(view.hasPendingChanges()).toBe(true);
  const reads = read.mock.calls.length;
  expect([view.hasPendingChanges(), view.getPendingWriteGroupCount(), view.hasChanges(DOOR)]).toEqual([true, 1, true]);
  expect(read.mock.calls.length).toBe(reads);
  const { before, after } = view.getMutations()[0].setOverlay!;
  view.restoreSetOverlay(before);
  expect(view.hasPendingChanges()).toBe(false);
  view.restoreSetOverlay(after);
  expect(view.hasPendingChanges()).toBe(true);
});
