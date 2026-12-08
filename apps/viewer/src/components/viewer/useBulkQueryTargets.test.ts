/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { emptyFilterGroup, type FilterGroup } from '@ifc-lite/rules';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { cleanup, renderCommits } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { configureMutationView } from '@/utils/configureMutationView';
import { resolveBulkQueryIds, useBulkQueryTargets } from './useBulkQueryTargets.js';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('classes.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,$,$);
#1=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCWALLSTANDARDCASE('0Wall00000000000000002',$,'Standard wall',$,$,$,$,$,$);
#3=IFCCURTAINWALL('0Wall00000000000000003',$,'Curtain wall',$,$,$,$,$,$);
#4=IFCWALLTYPE('0Wall00000000000000004',$,'Wall type',$,$,$,$,$,$,.STANDARD.);
#5=IFCSTAIR('0Stair0000000000000005',$,'Stair',$,$,$,$,$,$);
#6=IFCSTAIRFLIGHT('0Stair0000000000000006',$,'Flight',$,$,$,$,$,$,$,$,$,$);
ENDSEC;END-ISO-10303-21;`;

const group = (type: string): FilterGroup[] => [{
  combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: [type] }],
}];

describe('#5898 Bulk Rule targets over parsed IFC', () => {
  it('matches exact IFC classes in one model without sweeping name fragments', async () => {
    const bytes = new TextEncoder().encode(IFC);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('a'), ifcDataStore: store }),
      mutationViews: new Map(),
    });
    const state = useViewerStore.getState();
    assert.ok((await resolveBulkQueryIds(state, 'a', [emptyFilterGroup()])).includes(1),
      'an untouched Query keeps the prior whole-model default');
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(resolveBulkQueryIds(state, 'a', [emptyFilterGroup()], cancelled.signal),
      { name: 'AbortError' }, 'Cancel stops preselection before the effective-candidate walk');
    assert.deepEqual(await resolveBulkQueryIds(state, 'a', group('IfcWall')), [1]);
    assert.deepEqual(await resolveBulkQueryIds(state, 'a', group('IfcCurtainWall')), [3]);
    assert.deepEqual(await resolveBulkQueryIds(state, 'a', group('IfcStair')), [5]);
    assert.deepEqual(await resolveBulkQueryIds(state, 'a', group('IfcStairFlight')), [6]);
  });

  it('unions groups while keeping the requested model boundary', async () => {
    const bytes = new TextEncoder().encode(IFC);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    useViewerStore.setState({
      ...fixtureModels(
        { ...fixtureModel('a'), ifcDataStore: store },
        { ...fixtureModel('b', { idOffset: 1_000_000 }), ifcDataStore: store },
      ),
      mutationViews: new Map(),
    });
    const groups = [...group('IfcWall'), ...group('IfcStair')];
    assert.deepEqual(await resolveBulkQueryIds(useViewerStore.getState(), 'a', groups), [1, 5]);
    assert.deepEqual(await resolveBulkQueryIds(useViewerStore.getState(), 'b', groups), [1, 5]);
  });

  it('queries the live mutation overlay before applying another edit', async () => {
    const bytes = new TextEncoder().encode(IFC);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const view = new MutablePropertyView(store.properties, 'a');
    configureMutationView(view, store);
    view.setProperty(1, 'Pset_Test', 'Rating', 'High', PropertyValueType.String);
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('a'), ifcDataStore: store }),
      mutationViews: new Map([['a', view]]),
    });
    const groups: FilterGroup[] = [{ combinator: 'AND', rules: [{
      kind: 'property', setName: 'Pset_Test', propertyName: 'Rating', op: 'eq', value: 'High',
    }] }];
    assert.deepEqual(await resolveBulkQueryIds(useViewerStore.getState(), 'a', groups), [1]);
    view.setProperty(1, 'Pset_Test', 'Rating', 'Low', PropertyValueType.String);
    assert.deepEqual(await resolveBulkQueryIds(useViewerStore.getState(), 'a', groups), []);
  });
});

it('keeps superseded bulk queries from publishing into the displayed snapshot (#12305)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('a'), ifcDataStore: store }),
    mutationViews: new Map(),
  });
  const wall = group('IfcWall');
  const stair = group('IfcStair');
  const curtainWall = group('IfcCurtainWall');
  function Targets({ groups, suspended }: { groups: FilterGroup[]; suspended: boolean }) {
    const { ids, computing } = useBulkQueryTargets(true, suspended, 'a', groups);
    return createElement('output', null, computing ? 'Computing' : ids.join(','));
  }
  const ui = renderCommits(createElement(Targets, { groups: wall, suspended: false }), node => node.textContent);
  try {
    await act(async () => {});
    assert.equal(ui.container.textContent, '1');
    ui.rerender(createElement(Targets, { groups: stair, suspended: true }));
    assert.equal(ui.container.textContent, '1', 'a bulk write keeps the last displayed targets');

    // Keep the old signal live to exercise the gap before passive cleanup aborts it.
    const deferredAbort = mock.method(AbortController.prototype, 'abort', () => {});
    try {
      const [first] = ui.rerender(createElement(Targets, { groups: stair, suspended: false }));
      assert.equal(first, 'Computing', 'resuming clears the old targets before commit');
      ui.rerender(createElement(Targets, { groups: curtainWall, suspended: true }));
    } finally {
      deferredAbort.mock.restore();
    }
    await act(async () => {});
    assert.equal(ui.container.textContent, 'Computing', 'the superseded stair query cannot publish its target');

    ui.rerender(createElement(Targets, { groups: curtainWall, suspended: false }));
    await act(async () => {});
    assert.equal(ui.container.textContent, '3');
  } finally {
    cleanup();
  }
});

it('read-only Bulk targets and modelReader never configure an allocator (#10139)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer);
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('read'), ifcDataStore: store }), mutationViews: new Map() });
  const allocator = mock.method(MutablePropertyView.prototype, 'configureExpressIdAllocator');
  try {
    const { modelReader } = await import('@/lib/actions/model-change-values');
    const reader = modelReader(useViewerStore.getState(), 'read');
    assert.ok(reader);
    assert.equal(reader.view.getMutationCount(), 0);
    assert.ok((await resolveBulkQueryIds(useViewerStore.getState(), 'read', [emptyFilterGroup()])).includes(1));
    assert.equal(allocator.mock.callCount(), 0, 'read facades need no ownership floor or allocation configuration');
  } finally { allocator.mock.restore(); }
});
