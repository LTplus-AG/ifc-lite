/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two property sets share a property record, one of them is deleted by name and
 * attached again, and a rename moves the record's property into the other
 * (#15365). The Rust writer refuses every rename, so it has no such cases.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, propertyKey, type Mutation } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1A00000000000000000001',$,'First',$,$,$,$,$,$);
#2=IFCWALL('1A00000000000000000002',$,'Second',$,$,$,$,$,$);
#11=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Office'),$);
#12=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);
#20=IFCPROPERTYSET('1A00000000000000000020',$,'P',$,(#11,#12));
#21=IFCRELDEFINESBYPROPERTIES('1A00000000000000000021',$,$,$,(#1),#20);
#30=IFCPROPERTYSET('1A00000000000000000030',$,'X',$,(#12));
#31=IFCRELDEFINESBYPROPERTIES('1A00000000000000000031',$,$,$,(#1),#30);
ENDSEC;
END-ISO-10303-21;`;

const MOVED = ['Layers', 'LayersAlias', 'Reference'];

async function open() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  view.setAttributeSource(store);
  view.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
  view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
  const save = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00' }).content);
  return { view, save };
}

/** Set name -> the names of its members, for the sets the file gives `owner`. */
function setsOf(text: string, owner: string): Record<string, string[]> {
  const rows = new Map(text.split('\n').flatMap(line => {
    const id = /^#\d+/.exec(line)?.[0], record = id && readStepSlots(line);
    return id && record ? [[id, record] as const] : [];
  }));
  const refs = (slot = ''): string[] => slot.match(/#\d+/g) ?? [];
  const nameIn = (id: string, slot: number) => (rows.get(id)?.slots[slot] ?? `missing ${id}`).replaceAll("'", '');
  const sets = [...rows.values()].flatMap(({ type, slots }) =>
    type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(owner) ? refs(slots[5]) : []);
  expect(new Set(sets.map(id => nameIn(id, 2))).size, `each set of ${owner} is there once`).toBe(sets.length);
  return Object.fromEntries(sets.map(id => [nameIn(id, 2), refs(rows.get(id)?.slots[4]).map(member => nameIn(member, 0)).sort()]));
}

function overlayAfter(mutation: Mutation) {
  const after = mutation.setOverlay?.after;
  if (after?.kind !== 'property') throw new Error('no property set overlay');
  return after;
}

describe('a rename out of a set that was deleted and attached again (#15365)', () => {
  it('leaves no set behind when the attached set only held the moved record', async () => {
    const { view, save } = await open();
    view.renameProperty([1], { psetName: 'X', propName: 'Layers' }, { psetName: 'P', propName: 'LayersAlias' });

    // The writes of a room split, which gives the second element the sets of the first (`space-areas.ts`).
    const attach = (name: string, id: string, members: string[]) => {
      const set = view.createEntity('IfcPropertySet', [`1A000000000000000000${id}0`, null, name, null, members]);
      view.createEntity('IfcRelDefinesByProperties', [`1A000000000000000000${id}1`, null, null, null, ['#2'], `#${set.expressId}`]);
    };
    const carry = (name: string) => {
      const after = overlayAfter(view.createPropertySet(2, name, [], true));
      after.created = null;
      after.entries = view.getPropertyMutationsForSet(1, name).map(([member, edit]) => [propertyKey(2, name, member), { ...edit }]);
      view.restoreSetOverlay(after);
    };
    attach('P', '4', ['#11', '#12']);
    const deletion = overlayAfter(view.deletePropertySet(2, 'X', { besidePredefined: true }));
    deletion.masked = true;
    view.restoreSetOverlay(deletion);
    attach('X', '5', ['#12']);
    carry('X');
    carry('P');

    const text = save();
    expect(setsOf(text, '#1')).toEqual({ P: MOVED });
    expect(setsOf(text, '#2')).toEqual({ P: MOVED });
    expect(text.match(/=IFCPROPERTYLISTVALUE\('LayersAlias',\$,\(IFCLABEL\('p'\),IFCLABEL\('q'\)\),\$\)/g)).toHaveLength(2);
  });

  it.each([false, true])('keeps the attached set and the renamed copy of its record (record edited: %s)', async edited => {
    const { view, save } = await open();
    if (edited) view.setAttribute(12, 'Description', 'Changed');
    view.renameProperty([1], { psetName: 'X', propName: 'Layers' }, { psetName: 'P', propName: 'LayersAlias' });
    view.deletePropertySet(1, 'X');
    view.setPositionalAttribute(31, 5, '#30');

    const text = save();
    expect(setsOf(text, '#1')).toEqual({ P: MOVED, X: ['Layers'] });
    expect(text).toMatch(/=IFCPROPERTYLISTVALUE\('LayersAlias',/);
  });
});
