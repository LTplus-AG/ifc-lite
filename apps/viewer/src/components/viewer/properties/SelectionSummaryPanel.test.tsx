/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The multi-selection summary reads and formats what it shows, and shows the same as before (#5900). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser, OccurrenceQuantityReadError, type IfcDataStore } from '@ifc-lite/parser';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { SelectionSummaryPanel } from './SelectionSummaryPanel.js';
import { summarizeSelection } from './selectionSummary.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

/** Walls #101.. ; lengths in metres; every wall has `Shared` (Same, Differs), and a set of its own with 20 numbers. */
async function walls(count: number): Promise<IfcDataStore> {
  const lines = ["#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);", '#2=IFCUNITASSIGNMENT((#3));', '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'];
  for (let i = 0; i < count; i += 1) {
    const wall = 101 + i; const base = 10_000 + i * 100;
    lines.push(`#${wall}=IFCWALL('${String(wall).padStart(22, '0')}',$,'${i === 1 ? '' : `Wall ${i}`}',$,$,$,$,$,$);`,
      `#${base}=IFCPROPERTYSINGLEVALUE('Same',$,IFCLENGTHMEASURE(1234.5),$);`,
      `#${base + 1}=IFCPROPERTYSINGLEVALUE('Differs',$,IFCLENGTHMEASURE(${i % 3}.5),$);`,
      `#${base + 2}=IFCPROPERTYSET('${String(base).padStart(22, '0')}',$,'Shared',$,(#${base},#${base + 1}));`,
      `#${base + 3}=IFCRELDEFINESBYPROPERTIES('${String(base + 1).padStart(22, '0')}',$,$,$,(#${wall}),#${base + 2});`);
    const own = Array.from({ length: 20 }, (_, n) => base + 10 + n);
    own.forEach((id, n) => lines.push(`#${id}=IFCPROPERTYSINGLEVALUE('N${n}',$,IFCLENGTHMEASURE(${n}.25),$);`));
    lines.push(`#${base + 50}=IFCPROPERTYSET('${String(base + 2).padStart(22, '0')}',$,'Own ${i}',$,(${own.map((id) => `#${id}`).join(',')}));`,
      `#${base + 51}=IFCRELDEFINESBYPROPERTIES('${String(base + 3).padStart(22, '0')}',$,$,$,(#${wall}),#${base + 50});`);
  }
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
}

const refs = (count: number) => Array.from({ length: count }, (_, i) => ({ modelId: 'm', expressId: 101 + i }));
const summarize = (store: IfcDataStore, selected: Array<{ modelId: string; expressId: number }>) =>
  summarizeSelection(selected, (modelId) => (modelId === 'm' ? { store, view: undefined, modelName: 'Model' } : null), {}, 'en');

describe('multi-selection summary', () => {
  it('reads the names of the listed elements only, and lists each with its name', async () => {
    const store = await walls(60);
    const read = new Set<number>();
    const getName = store.entities.getName.bind(store.entities);
    store.entities.getName = (id) => { read.add(id); return getName(id); };
    const summary = summarize(store, refs(60));
    assert.deepEqual([...read], refs(50).map((ref) => ref.expressId));
    assert.equal(summary.total, 60);
    assert.deepEqual(summary.elements.map((e) => e.name), refs(50).map((_, i) => (i === 1 ? 'IfcWall #102' : `Wall ${i}`)));
  });

  it('formats no value of a property that is not on every element', async (t) => {
    const store = await walls(30);
    const own = Object.getOwnPropertyDescriptor(Intl.NumberFormat.prototype, 'format')!;
    let formatted = 0;
    Object.defineProperty(Intl.NumberFormat.prototype, 'format', { ...own, get() { formatted += 1; return own.get!.call(this); } });
    t.after(() => { Object.defineProperty(Intl.NumberFormat.prototype, 'format', own); });
    const summary = summarize(store, refs(30));
    assert.deepEqual(summary.properties, [{ name: 'Shared', rows: [
      { name: 'Same', value: '1,234.5 m', distinct: 1 }, { name: 'Differs', value: null, distinct: 3 },
    ] }]);
    assert.ok(formatted <= 60, `${formatted} numbers formatted for 2 shared properties of 30 elements`);
  });

  it('stops reading property sets once nothing can be shared any more', async () => {
    const store = await walls(30);
    const read: number[] = [];
    const getProperties = store.getProperties.bind(store);
    store.getProperties = (id) => { read.push(id); return getProperties(id); };
    // The project carries no property set, so after it no property is on every element.
    const summary = summarize(store, [refs(1)[0]!, { modelId: 'm', expressId: 1 }, ...refs(30).slice(1)]);
    assert.deepEqual(read, [101, 1]);
    assert.deepEqual([summary.compared, summary.properties], [31, []]);
  });

  it('stops reading attributes once none can be shared, and still reports a refused quantity after that', async () => {
    const store = await walls(30);
    const { MutablePropertyView } = await import('@ifc-lite/mutations');
    const view = new MutablePropertyView(null, 'm');
    view.getQuantitiesForEntity = (id) => {
      if (id === 130) throw new OccurrenceQuantityReadError('over the limit');
      return [];
    };
    const read: number[] = [];
    const getAttributeMutations = view.getAttributeMutationsForEntity.bind(view);
    view.getAttributeMutationsForEntity = (id) => { read.push(id); return getAttributeMutations(id); };
    // An element that is not in the file has no attribute.
    const selected = [refs(1)[0]!, { modelId: 'm', expressId: 999_999 }, ...refs(30).slice(1)];
    const summary = summarizeSelection(selected, () => ({ store, view, modelName: 'Model' }), {}, 'en');
    assert.deepEqual(read, [101, 999_999]);
    assert.deepEqual([summary.compared, summary.attributes], [31, []]);
    assert.deepEqual(summary.quantityUnavailable, [{ modelId: 'm', expressId: 130, reason: 'over the limit' }]);
  });

  it('still reports an unreadable quantity set when no quantity is shared', async () => {
    const store = await walls(3);
    const { MutablePropertyView } = await import('@ifc-lite/mutations');
    const view = new MutablePropertyView(null, 'm');
    view.getQuantitiesForEntity = (id) => {
      if (id === 103) throw new OccurrenceQuantityReadError('over the limit');
      return [];
    };
    const summary = summarizeSelection(refs(3), () => ({ store, view, modelName: 'Model' }), {}, 'en');
    assert.deepEqual(summary.quantityUnavailable, [{ modelId: 'm', expressId: 103, reason: 'over the limit' }]);
  });

  it('handles nothing, one, a repeated and a missing element, and a model that is gone', async () => {
    const store = await walls(3);
    const none = summarize(store, []);
    assert.deepEqual([none.total, none.compared, none.elements, none.properties, none.byClass], [0, 0, [], [], []]);
    const one = summarize(store, refs(1));
    assert.deepEqual(one.properties.map((group) => [group.name, group.rows.length]), [['Shared', 2], ['Own 0', 20]]);
    const twice = summarize(store, [refs(1)[0]!, refs(1)[0]!]);
    assert.deepEqual([twice.properties, twice.byClass], [one.properties, [{ label: 'IfcWall', count: 2 }]]);
    const mixed = summarize(store, [...refs(1), { modelId: 'm', expressId: 999_999 }, { modelId: 'gone', expressId: 101 }]);
    assert.deepEqual(mixed.properties, []);
    assert.deepEqual(mixed.elements.map((e) => e.name), ['Wall 0', 'Unknown #999999', 'Unknown #101']);
    assert.deepEqual(mixed.byModel, [{ modelId: 'm', count: 2, label: 'Model' }, { modelId: 'gone', count: 1, label: 'gone' }]);
  });

  it('shows 50 named rows and how many more there are', async () => {
    const store = await walls(60);
    const model = { ...fixtureModel('m'), ifcDataStore: store };
    useViewerStore.setState({ ...fixtureModels(model), selectedEntitiesSet: new Set(refs(60).map((ref) => `${ref.modelId}:${ref.expressId}`)) });
    const ui = render(<SelectionSummaryPanel models={useViewerStore.getState().models} ifcDataStore={null} />);
    const labels = [...ui.querySelectorAll('button[aria-label^="Select only"]')].map((b) => b.getAttribute('aria-label'));
    assert.equal(labels.length, 50);
    assert.match(labels[49]!, /Wall 49/);
    assert.match(ui.textContent!, /10 more/);
  });
});
