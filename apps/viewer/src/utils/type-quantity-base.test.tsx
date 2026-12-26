/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15006: a type's own quantities in the viewer, through the view the app makes.
 * An undone edit has to give the value and the unit of the edit before it, and
 * every reader has to show each set of the type once.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { extractTypeEntityOwnQuantities, extractTypeQuantitiesOnDemand, OccurrenceQuantityReadError, readCurrentTypeQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { refreshedBaseQuantitySets } from '@ifc-lite/create';
import { quantitySetsFor as ruleSets } from '@ifc-lite/rules';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { createQueryAdapter } from '@/sdk/adapters/query-adapter';
import { useViewerStore } from '@/store';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel';
import { render, cleanup } from '@/test/render';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { createListDataProvider } from '@/lib/lists/adapter';
import { createLensDataProvider } from '@/lib/lens/adapter';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { discoverPropertyAndQuantitySchema } from '@/lib/search/filter-schema';
import { contextFor, quantitySetsFor } from '@/hooks/zoneFacts';
import { existingQuantity } from '@/lib/actions/table-cells';
import { modelReader } from '@/lib/actions/model-change-values';
import { isEditedQuantityRefreshEnabled, setEditedQuantityRefresh } from '@/lib/quantities/edited-quantity-refresh';
import { parseStep, seedModel } from '@/test/properties-panel-harness';

const WALL = 10, TYPE = 20, { Length } = QuantityType;
const file = ({ guid = "'0000000000000000000021'", width = '#25' } = {}) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);
#11=IFCWALL('0000000000000000000011',$,'W2',$,$,$,$,$,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'WT',$,$,(#21),$,$,$,.STANDARD.);
#21=IFCELEMENTQUANTITY(${guid},$,'Qto_Type',$,$,(#22,#23));
#22=IFCQUANTITYLENGTH('Width',$,${width},30.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#25=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#26=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#27=IFCCONTEXTDEPENDENTUNIT(#26,.LENGTHUNIT.,'course');
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10,#11),#20);
#40=IFCELEMENTQUANTITY('0000000000000000000040',$,'Qto_Related',$,$,(#41));
#41=IFCQUANTITYLENGTH('Depth',$,$,2.,$);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#20),#40);
#50=IFCELEMENTQUANTITY('0000000000000000000050',$,'Qto_Own',$,$,(#51));
#51=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#52=IFCRELDEFINESBYPROPERTIES('0000000000000000000052',$,$,$,(#10),#50);
ENDSEC;
END-ISO-10303-21;`;

const original = useViewerStore.getState(), refresh = isEditedQuantityRefreshEnabled();
afterEach(() => { cleanup(); useViewerStore.setState(original, true); setEditedQuantityRefresh(refresh); });

async function open(options?: Parameters<typeof file>[0]) {
  const store = await parseStep(file(options));
  seedModel('m', 0, store, WALL);
  useViewerStore.setState({ mutationViews: new Map(), storeEditors: new Map() });
  return { store, view: getOrCreateMutationView(useViewerStore as never, 'm')! };
}
type Sets = readonly { name: string; quantities: readonly { name: string; value?: unknown; unit?: string; explicitUnit?: string }[] }[];
/** `Qto_Type: Width=30 mm, NetVolume=8`, one entry per set, so a set read twice shows twice. */
const list = (sets: Sets | undefined) => (sets ?? []).map(set =>
  `${set.name}: ${set.quantities.map(q => [`${q.name}=${q.value}`, q.explicitUnit ?? q.unit].filter(Boolean).join(' ')).join(', ')}`);
const edit = (value: number, unit?: string | null, name = 'Width') =>
  useViewerStore.getState().setQuantity('m', TYPE, 'Qto_Type', name, value, Length, unit as string | undefined);
const undo = () => useViewerStore.getState().undo('m'), redo = () => useViewerStore.getState().redo('m');
const reopened = (store: IfcDataStore) => parseStep(editedModelBytes(store, useViewerStore.getState().mutationViews.get('m')!));
function panel(id: number): string {
  useViewerStore.setState({ selectedEntity: { modelId: 'm', expressId: id }, propertiesActiveTab: 'quantities' } as never);
  const text = (render(<PropertiesPanel />).textContent ?? '').replace(/Copy \w+ \([^)]*\)/g, '');
  cleanup();
  return text;
}

describe("undo of an edit of a type's own quantity (#15006)", () => {
  /** What the card shows of the type of the wall, and what the saved file says. */
  async function width(store: IfcDataStore): Promise<string> {
    const { mutationViews } = useViewerStore.getState();
    const card = readCurrentTypeQuantities(store, WALL, mutationViews.get('m')!);
    assert.equal(card.reason, null);
    const saved = list(extractTypeQuantitiesOnDemand(await reopened(store), WALL)?.quantities);
    assert.deepEqual(list(card.value?.quantities), saved);
    assert.deepEqual(saved.slice(1), ['Qto_Related: Depth=2']);
    return saved[0];
  }

  for (const [title, unit, shown] of [['names no unit', undefined, 'mm'], ['names another unit', 'cm', 'cm'], ['takes the unit off', null, '']] as const) {
    test(`undo, redo and undo again, when each edit ${title}`, async () => {
      const { store } = await open();
      const states = ['Width=30 mm', `Width=35 ${shown}`.trim(), `Width=36 ${shown}`.trim()].map(text => `Qto_Type: ${text}, NetVolume=8`);
      edit(35, unit); assert.equal(await width(store), states[1]);
      edit(36, unit); assert.equal(await width(store), states[2]);
      undo(); assert.equal(await width(store), states[1]);
      redo(); assert.equal(await width(store), states[2]);
      undo(); assert.equal(await width(store), states[1]);
      undo(); assert.equal(await width(store), states[0]);
      redo(); assert.equal(await width(store), states[1]);
    });
  }

  test('undoing an edit that names a unit gives the unit of the file back, not that one', async () => {
    const { store } = await open();
    edit(35); edit(3, 'cm'); undo();
    assert.equal(await width(store), 'Qto_Type: Width=35 mm, NetVolume=8');
  });

  test('an undone edit keeps a unit that has no size, in the file', async () => {
    const { store, view } = await open({ width: '#27' });
    // The record of the file stays in it, and the written set names the last one.
    const line = () => new TextDecoder().decode(editedModelBytes(store, view)).split('\n').filter(row => row.includes("'Width'")).at(-1)?.replace(/^#\d+=/, '');
    const saved = async () => extractTypeEntityOwnQuantities(await reopened(store), TYPE)[0].quantities[0];
    edit(35); edit(36); undo();
    // The card does not show the quantities of such a type at all (#7353).
    assert.equal(readCurrentTypeQuantities(store, WALL, view).status, 'unavailable');
    assert.equal(line(), "IFCQUANTITYLENGTH('Width',$,#27,35.,$);");
    assert.deepEqual(await saved(), { name: 'Width', type: Length, value: 35, explicitUnitUnresolved: true });
    undo();
    assert.equal(line(), "IFCQUANTITYLENGTH('Width',$,#27,30.,$);");
    assert.deepEqual(await saved(), { name: 'Width', type: Length, value: 30, explicitUnitUnresolved: true });
  });

  for (const [title, unit] of [['with its own unit', '#25'], ['without one', '$']]) test(`a set without a GlobalId can be read and saved again once the edit of a quantity ${title} is undone`, async () => {
    const { store, view } = await open({ guid: '$', width: unit });
    const before = await width(store);
    edit(35);
    assert.equal(readCurrentTypeQuantities(store, WALL, view).reason, 'Native quantity definition identity is missing');
    assert.throws(() => editedModelBytes(store, view), /identity is missing or ambiguous/);
    undo();
    assert.equal(await width(store), before);
    assert.deepEqual(view.getEffectiveChanges(), []);
  });

  test('an edit of the record in the file is the value an undo gives back', async () => {
    const { store, view } = await open();
    view.setPositionalAttribute(22, 3, 31);
    edit(35); undo();
    assert.equal(await width(store), 'Qto_Type: Width=31 mm, NetVolume=8');
  });

  test('refuses an edit instead of recording stale file values when a sibling record is unavailable', async () => {
    const { store, view } = await open();
    view.setPositionalAttribute(22, 3, 31);
    view.deleteEntity(23);
    assert.throws(() => edit(35), OccurrenceQuantityReadError);
    // Restoring the sibling leaves the earlier record edit (31) intact, not overridden by stale 30.
    view.restoreFromTombstone(23);
    assert.equal(await width(store), 'Qto_Type: Width=31 mm, NetVolume=8');
    edit(35); undo();
    assert.equal(await width(store), 'Qto_Type: Width=31 mm, NetVolume=8');
  });
});

describe('every reader shows each set of a type once (#15006)', () => {
  const own = 'Qto_Type: Width=30 mm, NetVolume=8', related = 'Qto_Related: Depth=2', wall = 'Qto_Own: Length=4';
  const edited = own.replace('30', '35');
  const binding = { kind: 'quantity', qsetName: 'Qto_Type', quantityName: 'Width', valueKind: 'number' } as const;

  const READERS: Record<string, (store: IfcDataStore, now: string) => unknown> = {
    'the view, for the type': (_, now) => ({ got: list(useViewerStore.getState().mutationViews.get('m')!.getQuantitiesForEntity(TYPE)), want: [now, related] }),
    'the view, for an element': () => ({ got: list(useViewerStore.getState().mutationViews.get('m')!.getQuantitiesForEntity(WALL)), want: [wall] }),
    // The query adapter gives values without units.
    'the SDK, for the type': (_, now) => ({
      got: createQueryAdapter(useViewerStore as never).quantities({ modelId: 'm', expressId: TYPE }).map(set => `${set.name}: ${set.quantities.map(q => `${q.name}=${q.value}`).join(', ')}`),
      want: [now.replace(' mm', ''), related],
    }),
    'the SDK, for an element': () => ({ got: list(createQueryAdapter(useViewerStore as never).quantities({ modelId: 'm', expressId: WALL })), want: [wall] }),
    'the rules, for the type': (store, now) => ({ got: list(ruleSets(store, TYPE, useViewerStore.getState().mutationViews.get('m'))), want: [now, related] }),
    'lists, inherited': (store, now) => ({ got: list(createListDataProvider(store, '', undefined, useViewerStore.getState().mutationViews.get('m')).getTypeQuantitySets!(WALL)), want: [now, related] }),
    'lists, own': (store) => ({ got: list(createListDataProvider(store, '', undefined, useViewerStore.getState().mutationViews.get('m')).getQuantitySets(WALL)), want: [wall] }),
    'zone facts': () => ({ got: list(quantitySetsFor(contextFor('m', new Map())!, WALL) as Sets).sort(), want: null }),
    'a table of the assistant': (_, now) => ({ got: existingQuantity(modelReader(useViewerStore.getState(), 'm')!, TYPE, 'Qto_Type', 'Width')?.value, want: now === own ? 30 : 35 }),
    'charts, one value for each element': (store, now) => ({
      got: [WALL, 11].map(id => createElementFieldReader(store, useViewerStore.getState().mutationViews.get('m')).readResolved(id, binding as never).value),
      want: [WALL, 11].map(() => (now === own ? 30 : 35)),
    }),
    // The lens reads the sets of a type from the file, without the session's edits.
    'lens rules': () => {
      const { models, mutationViews } = useViewerStore.getState();
      const lens = createLensDataProvider(models, null, mutationViews);
      return { got: [list(lens.getQuantitySets!(WALL) as Sets), lens.getQuantityValue!(WALL, 'Qto_Type', 'Width')], want: [[wall, own, related], 30] };
    },
    'the fields of the search': (store) => {
      const view = useViewerStore.getState().mutationViews.get('m');
      const names = (types?: readonly string[]) => discoverPropertyAndQuantitySchema(store, types, view).qtos.map(([name, fields]) => `${name} ${fields.length}`).sort();
      return {
        got: { whole: names(), wallType: names(['IfcWallType']) },
        want: { whole: ['Qto_Own 1'], wallType: ['Qto_Related 1', 'Qto_Type 2'] },
      };
    },
    'the card of the selected type': (_, now) => {
      const text = panel(TYPE);
      return { got: ['Qto_Type', 'Qto_Related', 'NetVolume', now === own ? '30' : '35'].map(word => text.split(word).length - 1), want: [1, 1, 1, 1] };
    },
    'the fields of charts': (store) => ({
      got: [...createElementFieldReader(store, useViewerStore.getState().mutationViews.get('m')).discover([WALL, 11]).quantities].map(([name, fields]) => `${name} ${fields.length}`).sort(),
      want: ['Qto_Own 1', 'Qto_Related 1', 'Qto_Type 2'],
    }),
  };
  test('the quantities a user lets follow edited geometry (#9026) leave the sets of a type alone', async () => {
    setEditedQuantityRefresh(true);
    const { store, view } = await open();
    assert.deepEqual(list(view.getQuantitiesForEntity(TYPE)), [own, related]);
    edit(34); edit(35);
    assert.deepEqual(list(view.getQuantitiesForEntity(TYPE)), [edited, related]);
    assert.deepEqual(refreshedBaseQuantitySets(store, view), []);
    assert.deepEqual(list(extractTypeQuantitiesOnDemand(await reopened(store), WALL)?.quantities), [edited, related]);
  });

  for (const [name, read] of Object.entries(READERS)) test(name, async () => {
    const { store } = await open();
    const check = (now: string, state: string) => {
      const { got, want } = read(store, now) as { got: unknown; want: unknown };
      if (want === null) return got;
      assert.deepEqual(got, want, state);
      return got;
    };
    const before = check(own, 'before');
    edit(34); edit(35); check(edited, 'edited');
    edit(36); undo(); check(edited, 'undone once');
    undo(); undo(); assert.deepEqual(check(own, 'undone'), before);
  });
});
