/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { Rule, type FilterRule } from '@ifc-lite/rules';
import { useViewerStore } from '@/store';
import { cleanup, renderCommits } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { useFilterRuleOptions } from './useFilterRuleOptions';

const initial = useViewerStore.getState();
const wall = 'IfcWall';
const beam = 'IfcBeam';
const slab = 'IfcSlab';

async function parsedModel(id: string) {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('test','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0Wal100000000000000001',$,'Wall',$,$,$,$,$,.STANDARD.);
#2=IFCBEAM('0Bem200000000000000002',$,'Beam',$,$,$,$,$,.BEAM.);
#3=IFCSLAB('0Sla300000000000000003',$,'Slab',$,$,$,$,$,.FLOOR.);
#4=IFCPROPERTYSINGLEVALUE('Flag',$,IFCLABEL('example'),$);
#5=IFCPROPERTYSET('0Pse500000000000000005',$,'Pset_${id}_Wall',$,(#4));
#6=IFCPROPERTYSET('0Pse600000000000000006',$,'Pset_${id}_Beam',$,(#4));
#7=IFCPROPERTYSET('0Pse700000000000000007',$,'Pset_${id}_Slab',$,(#4));
#8=IFCRELDEFINESBYPROPERTIES('0Rel800000000000000008',$,$,$,(#1),#5);
#9=IFCRELDEFINESBYPROPERTIES('0Rel900000000000000009',$,$,$,(#2),#6);
#10=IFCRELDEFINESBYPROPERTIES('0Rel100000000000000010',$,$,$,(#3),#7);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, id);
  configureMutationView(view, store);
  return { model: { ...fixtureModel(id), ifcDataStore: store, maxExpressId: 10 }, store, view };
}

function install(...models: Awaited<ReturnType<typeof parsedModel>>[]) {
  act(() => useViewerStore.setState({
    models: new Map(models.map(({ model }) => [model.id, model])),
    activeModelId: models[0].model.id,
    ifcDataStore: models[0].store,
    mutationViews: new Map(models.map(({ model, view }) => [model.id, view])),
    mutationVersion: 0,
  }));
}

afterEach(() => {
  cleanup();
  act(() => useViewerStore.setState(initial, true));
  localStorage.clear();
});

const nameRules = (value: string) => [
  Rule.ifcType([wall]),
  Rule.property('Pset_A_Wall', 'Flag', 'isSet', ''),
  Rule.name('contains', value),
];

function mount(rules: readonly FilterRule[]) {
  let options: ReturnType<typeof useFilterRuleOptions>;
  function Probe({ rules: current }: { rules: readonly FilterRule[] }) {
    options = useFilterRuleOptions(current);
    return null;
  }
  const view = renderCommits(<Probe rules={rules} />, () => options.psetQto);
  return {
    current: () => options.psetQto,
    psetNames: () => options.psetQto?.psets.map(([name]) => name),
    rerender: (next: readonly FilterRule[]) => view.rerender(<Probe rules={next} />),
    during: view.during,
  };
}

test('#15259 four name-rule keystrokes reuse the scoped property suggestions', async (t) => {
  const model = await parsedModel('A');
  install(model);
  const lookups = t.mock.method(model.store.entityIndex.byType, 'get');
  const options = mount(nameRules('seed'));
  assert.deepEqual(options.psetNames(), ['Pset_A_Wall']);
  assert.ok(lookups.mock.callCount() > 0);

  const stable = options.current();
  lookups.mock.resetCalls();
  for (const text of ['w', 'wa', 'wal', 'wall']) {
    options.rerender(nameRules(text));
    assert.deepEqual(options.current(), stable);
  }
  assert.equal(lookups.mock.callCount(), 0);
});

test('#15259 class changes, property edits and model switches refresh suggestions', async (t) => {
  const first = await parsedModel('A');
  const second = await parsedModel('B');
  install(first, second);
  const property = Rule.property('Pset_A_Wall', 'Flag', 'isSet', '');
  const options = mount([Rule.ifcType([wall]), property]);
  const lookups = t.mock.method(first.store.entityIndex.byType, 'get');

  for (const [types, expected] of [
    [[beam], ['Pset_A_Beam']],
    [[beam, wall], ['Pset_A_Beam', 'Pset_A_Wall']],
    [[wall, beam], ['Pset_A_Beam', 'Pset_A_Wall']],
    [[wall], ['Pset_A_Wall']],
  ] as const) {
    lookups.mock.resetCalls();
    options.rerender([Rule.ifcType([...types]), property]);
    assert.deepEqual(options.psetNames(), expected);
    assert.ok(lookups.mock.callCount() > 0, `rescoped to ${types.join(', ')}`);
  }

  options.during(() => {
    first.view.setProperty(1, 'Pset_Edited', 'Flag', 'edited');
    useViewerStore.setState((state) => ({ mutationVersion: state.mutationVersion + 1 }));
    // Publish the revision held by the settled store before the next input.
    window.dispatchEvent(new window.Event('keydown'));
  });
  assert.deepEqual(options.psetNames(), ['Pset_A_Wall', 'Pset_Edited']);

  options.during(() => useViewerStore.setState({ activeModelId: second.model.id }));
  assert.deepEqual(options.psetNames(), ['Pset_B_Wall']);

  options.rerender([Rule.ifcType([wall])]);
  assert.deepEqual(options.psetNames(), ['Pset_B_Beam', 'Pset_B_Slab', 'Pset_B_Wall']);

  options.rerender([Rule.ifcType([slab]), property]);
  assert.deepEqual(options.psetNames(), ['Pset_B_Slab']);
});
