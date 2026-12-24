/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15039: an IFCX file has the quantities the session measures from the shape of an element. */

import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { Ifc5Exporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

const PREFIX = 'bsi::ifc::v5a::Qto_WallBaseQuantities::';

/** The sample model with a new wall of 8 m, 0.2 m and 3 m. */
async function session() {
  const bytes = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  configureAuthoredQuantityReader(store, view);
  const wall = addOrdinaryElementInStore(new StoreEditor(store, view), resolveSpatialAnchor(store, 42, view),
    { kind: 'wall', params: { Name: 'new wall', Start: [0, 5, 0], End: [8, 5, 0], Thickness: 0.2, Height: 3 } });
  const written = () => {
    const { content, stats } = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    const nodes = (JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] }).data;
    const attributes = nodes.find((node) => node.attributes?.['bsi::ifc::prop::Name'] === 'new wall')!.attributes!;
    const values = Object.entries(attributes).filter(([key]) => key.startsWith(PREFIX));
    return {
      file: Object.fromEntries(values.map(([key, value]) => [key.slice(PREFIX.length), value])),
      leftOut: stats.quantitiesLeftOut.filter(({ entityId }) => entityId === wall),
    };
  };
  return { store, view, wall, written };
}

it('a new wall has every quantity the session shows for it', async () => {
  const { view, wall, written } = await session();
  const shown = view.getQuantitiesForEntity(wall).flatMap(({ quantities }) => quantities.map(({ name }) => name));
  expect(shown).toContain('NetVolume');
  const { file, leftOut } = written();
  expect(leftOut).toEqual([]);
  expect(Object.keys(file).sort()).toEqual([...shown].sort());
  expect(file).toMatchObject({
    Length: { type: 'IfcQuantityLength', value: 8, unit: 'm' }, Height: { type: 'IfcQuantityLength', value: 3, unit: 'm' },
    GrossSideArea: { type: 'IfcQuantityArea', value: 24, unit: 'm²' }, NetVolume: { type: 'IfcQuantityVolume', value: 4.8, unit: 'm³' },
  });
});

it('after an edit of the length unit its lengths follow, and its areas and volumes are named', async () => {
  const { store, view, wall, written } = await session();
  // @raw-entity-enumeration-ok finds the length unit of the sample file, to edit it
  const unit = store.entityIndex.byType.get('IFCSIUNIT')!.find((id) => String(store.getEntity(id)?.attributes[1]).includes('LENGTHUNIT'))!;
  const before = written().file.Length as { value: number };
  view.setPositionalAttribute(unit, 2, '.KILO.');
  const { file, leftOut } = written();
  expect((file.Length as { value: number }).value).toBeCloseTo(before.value * 1000 / (store.lengthUnitScale ?? 1));
  const sized = view.getQuantitiesForEntity(wall).flatMap(({ quantities }) => quantities).filter(({ type }) => type !== QuantityType.Length);
  expect(leftOut.map(({ quantityName, reason }) => [quantityName, reason])).toEqual(sized.map(({ name }) => [name, 'unknown-unit']));
  expect(leftOut.length).toBeGreaterThan(0);
});
