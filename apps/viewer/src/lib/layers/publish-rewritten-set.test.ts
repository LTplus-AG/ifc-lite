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

it('publishes only the new members of a set that was deleted and written again', async () => {
  const view = new MutablePropertyView(null, 'model-1');
  const { Label } = PropertyValueType, { Length } = QuantityType;
  view.setOnDemandExtractor(() => [{ name: 'Pset_Own', globalId: 'p', properties: ['Kept', 'Gone'].map(name => ({ name, type: Label, value: 'old' })) }]);
  view.setQuantityExtractor(() => [{ name: 'Qto_Own', globalId: 'q', quantities: [{ name: 'Kept', type: Length, value: 1 }, { name: 'Gone', type: Length, value: 2 }] }]);
  view.deletePropertySet(7, 'Pset_Own');
  view.setProperty(7, 'Pset_Own', 'Kept', 'new', Label);
  view.deleteQuantitySet(7, 'Qto_Own');
  view.setQuantity(7, 'Qto_Own', 'Kept', 3, Length);
  view.setQuantity(7, 'Qto_Own', 'Added', 4, Length);
  const { file } = publishViewerDraft({
    store: await BrowserLayerStore.open(), stackFiles: [base], mutations: view.getMutations(),
    pathOf: id => (id === 7 ? 'wall' : undefined), intent: 'Replace two sets', authorPrincipal: 'author', refName: 'local', created: '2026-07-11T12:00:00Z',
  });
  const wall = extractStackState([base, file]).get('wall')!;
  assert.deepStrictEqual(wall.components.get('pset:Pset_Own'), { [key('Pset_Own', 'Kept')]: label('new') });
  assert.deepStrictEqual(wall.components.get('qset:Qto_Own'), { [key('Qto_Own', 'Kept')]: 3, [key('Qto_Own', 'Added')]: 4 });
});
