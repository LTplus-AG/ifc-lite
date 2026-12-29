/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { stubLcaEdition } from '@/test/lca-edition';
import { render, cleanup, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { collectShares, lcaModelInputs } from '@/lib/lca/collect-shares';
import type { ReadElementVolumes } from '@/lib/lca/volumes-reader';
import { LcaPanel } from './LcaPanel.js';

async function prepareModel() {
  const walls = [10, 11, 12].map((id) => `#${id}=IFCWALL('w${id}',$,'Wall',$,$,$,$,$,$);`);
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER; FILE_SCHEMA(('IFC4')); ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${walls.join('\n')}
ENDSEC; END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const view = createModelMutationView(store, 'a');
  const model = { ...fixtureModel('a', { idOffset: 0 }), ifcDataStore: store };
  return () => {
    act(() => useViewerStore.setState({ ...fixtureModels(model), mutationViews: new Map([['a', view]]), mutationVersion: 0 }));
    return { store, view };
  };
}

async function load() {
  const install = await prepareModel();
  return install();
}

// Each volume read exhausts a slice regardless of the machine's speed.
function reader(t: TestContext) {
  const now = performance.now.bind(performance);
  const reads: number[] = [];
  t.mock.method(performance, 'now', () => now() + reads.length * 50);
  let materialName = 'Beton';
  const read: ReadElementVolumes = (_store, entityId) => {
    reads.push(entityId);
    return { entityId, elementVolume: 1, complete: true,
      associations: [{ unresolved: false, shares: [{ materialName, volume: 1 }] }] };
  };
  return { read, reads, change: () => { materialName = 'Brettschichtholz'; } };
}

describe('first LCA collection (#15259)', () => {
  stubLcaEdition();
  afterEach(cleanup);

  it('returns control between reads and keeps only the complete ordered file', async (t) => {
    await load();
    const { read, reads } = reader(t);
    const panel = render(<LcaPanel readVolumes={read} />);
    assert.deepEqual(reads, [10]);
    assert.equal(panel.querySelector('tbody'), null);
    await waitFor(() => !!panel.querySelector('tbody'), 'assessment');
    assert.deepEqual(reads, [10, 11, 12]);
    const kept = collectShares(lcaModelInputs(useViewerStore.getState()), 0, read);
    assert.deepEqual(kept.map((s) => [s.elementId, s.materialName]), [[10, 'Beton'], [11, 'Beton'], [12, 'Beton']]);
    assert.deepEqual(reads, [10, 11, 12], 'a repeat reads nothing');
  });

  it('abandons the first read pass on an edit and prices only the remaining walls', async (t) => {
    const { view } = await load();
    const { read, reads } = reader(t);
    const panel = render(<LcaPanel readVolumes={read} />);
    view.deleteEntity(10);
    act(() => useViewerStore.setState({ mutationVersion: 1 }));
    await waitFor(() => !!panel.querySelector('tbody'), 'edited assessment');
    assert.match(panel.querySelector('tbody')!.textContent ?? '', /2 elements/);
    assert.deepEqual(reads, [10, 11, 12]);
  });

  it('refreshes physical IDs after a deletion between slices without a store notification', async (t) => {
    const { view } = await load();
    const { read, reads } = reader(t);
    const panel = render(<LcaPanel readVolumes={read} />);
    assert.deepEqual(reads, [10]);
    view.deleteEntity(10);
    await waitFor(() => !!panel.querySelector('tbody'), 'assessment after in-place deletion');
    assert.equal(useViewerStore.getState().mutationVersion, 0);
    assert.deepEqual(reads, [10, 11, 12], 'the restarted pass must skip the deleted wall');
    assert.match(panel.querySelector('tbody')!.textContent ?? '', /2 elements/);
  });

  it('discards a partial read when the graph changes inside the same store', async (t) => {
    const { store } = await load();
    const { read, reads, change } = reader(t);
    const panel = render(<LcaPanel readVolumes={read} />);
    change();
    store.relationships = { ...store.relationships };
    await waitFor(() => !!panel.querySelector('tbody'), 'replacement graph');
    assert.deepEqual(reads, [10, 10, 11, 12]);
    assert.doesNotMatch(panel.querySelector('tbody')!.textContent ?? '', /Beton/);
    assert.match(panel.querySelector('tbody')!.textContent ?? '', /Brettschichtholz/);
  });

  it('stops a removed model even when another store opens under the same id', async (t) => {
    const replace = await prepareModel();
    await load();
    const { read, reads, change } = reader(t);
    const panel = render(<LcaPanel readVolumes={read} />);
    change();
    replace();
    await waitFor(() => !!panel.querySelector('tbody'), 'replacement store');
    assert.deepEqual(reads, [10, 10, 11, 12]);
    assert.doesNotMatch(panel.querySelector('tbody')!.textContent ?? '', /Beton/);
  });
});
