/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14827: a set that was deleted and written again has only its new members in the published layer. */

import { it } from 'node:test';
import assert from 'node:assert';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { extractStackState } from '@ifc-lite/merge';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { BrowserLayerStore } from './browser-store.js';
import { publishViewerDraft } from './publish.js';

const key = (set: string, member: string) => `bsi::ifc::v5a::${set}::${member}`;
const label = (value: string) => ({ type: 'IfcLabel', value });
const base: IfcxFile = {
  header: { id: 'base-layer', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-07-11T00:00:00Z' },
  imports: [],
  schemas: {},
  data: [{
    path: 'wall',
    attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: 'u' },
      [key('Pset_Own', 'Kept')]: label('old'), [key('Pset_Own', 'Gone')]: label('old'),
      [key('Qto_Own', 'Kept')]: 1, [key('Qto_Own', 'Gone')]: 2,
    },
  }],
};

function baseView() {
  const view = new MutablePropertyView(null, 'model-1');
  const { Label } = PropertyValueType, { Length } = QuantityType;
  view.setOnDemandExtractor(() => [{ name: 'Pset_Own', globalId: 'p', properties: ['Kept', 'Gone'].map(name => ({ name, type: Label, value: 'old' })) }]);
  view.setQuantityExtractor(() => [{ name: 'Qto_Own', globalId: 'q', quantities: [{ name: 'Kept', type: Length, value: 1 }, { name: 'Gone', type: Length, value: 2 }] }]);
  return view;
}

async function publish(view: MutablePropertyView) {
  return publishViewerDraft({
    store: await BrowserLayerStore.open(), stackFiles: [base], mutations: view.getMutations(),
    pathOf: id => (id === 7 ? 'wall' : undefined), intent: 'Replace two sets', authorPrincipal: 'author', refName: 'local', created: '2026-07-11T12:00:00Z',
  });
}

it('publishes only the new members of a set that was deleted and written again', async () => {
  const view = baseView();
  const { Label } = PropertyValueType, { Length } = QuantityType;
  view.deletePropertySet(7, 'Pset_Own');
  view.setProperty(7, 'Pset_Own', 'Kept', 'new', Label);
  view.deleteQuantitySet(7, 'Qto_Own');
  view.setQuantity(7, 'Qto_Own', 'Kept', 3, Length);
  view.setQuantity(7, 'Qto_Own', 'Added', 4, Length);
  const { file } = await publish(view);
  const wall = extractStackState([base, file]).get('wall')!;
  assert.deepStrictEqual(wall.components.get('pset:Pset_Own'), { [key('Pset_Own', 'Kept')]: label('new') });
  assert.deepStrictEqual(wall.components.get('qset:Qto_Own'), { [key('Qto_Own', 'Kept')]: 3, [key('Qto_Own', 'Added')]: 4 });
});

for (const mode of ['whole sets', 'individual members'] as const) {
  it(`#14827 keeps __proto__ on the wire and after composition when replacing via ${mode}`, async () => {
    const view = baseView();
    const { Label } = PropertyValueType, { Length } = QuantityType;
    view.deletePropertySet(7, 'Pset_Own');
    view.deleteQuantitySet(7, 'Qto_Own');
    const properties = [{ name: '__proto__', value: 'north', type: Label }, { name: 'Reference', value: 'A', type: Label }];
    const quantities = [{ name: '__proto__', value: 3, quantityType: Length }, { name: 'Added', value: 4, quantityType: Length }];
    if (mode === 'whole sets') {
      view.createPropertySet(7, 'Pset_Own', properties);
      view.createQuantitySet(7, 'Qto_Own', quantities);
    } else {
      for (const p of properties) view.setProperty(7, 'Pset_Own', p.name, p.value, p.type);
      for (const q of quantities) view.setQuantity(7, 'Qto_Own', q.name, q.value, q.quantityType);
    }
    const { file, skippedCount } = await publish(view);
    assert.strictEqual(skippedCount, 0);
    const pset = { [key('Pset_Own', '__proto__')]: label('north'), [key('Pset_Own', 'Reference')]: label('A') };
    const qset = { [key('Qto_Own', '__proto__')]: 3, [key('Qto_Own', 'Added')]: 4 };
    const attributes = file.data.find(node => node.path === 'wall')?.attributes;
    assert.ok(attributes);
    for (const [name, value] of Object.entries({ ...pset, ...qset })) {
      assert.deepStrictEqual(attributes[name], value, name);
    }
    const wall = extractStackState([base, file]).get('wall')!;
    assert.deepStrictEqual(wall.components.get('pset:Pset_Own'), pset);
    assert.deepStrictEqual(wall.components.get('qset:Qto_Own'), qset);
  });
}
