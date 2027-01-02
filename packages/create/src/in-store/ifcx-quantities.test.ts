/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15039: an IFCX file has the quantities the session measures from the shape of an element. */

import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, IfcParser } from '@ifc-lite/parser';
import { refreshedBaseQuantitySets, withRefreshedBaseQuantities } from './base-quantities-refresh.js';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { setElementSizeInStore } from './element-size-edit.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

const PREFIX = 'bsi::ifc::v5a::Qto_WallBaseQuantities::';

const SAMPLE = '../../../../apps/viewer/public/samples/hello-wall.ifc';
/** The sample in millimetres, without a unit for areas and volumes. */
const ONLY_MILLIMETRES = (text: string): string => text
  .replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
  .replace('#9=IFCUNITASSIGNMENT((#2,#8,#3,#4));', '#9=IFCUNITASSIGNMENT((#2,#8));');

/** The sample model with a new wall of 8 m, 0.2 m and 3 m. */
async function session(change: (text: string) => string = (text) => text) {
  const text = await readFile(new URL(SAMPLE, import.meta.url), 'utf8');
  const changed = change(text);
  // A sample with other records must not turn the test into one of the unchanged file.
  if (change === ONLY_MILLIMETRES) expect(changed.match(/\.MILLI\.,\.METRE\.|\(\(#2,#8\)\)/g)).toHaveLength(2);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(changed).buffer as ArrayBuffer, { disableWorkerScan: true });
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

it('a file in millimetres that gives no unit for areas and volumes: measured and typed values follow mm² and mm³ (#14995)', async () => {
  const { view, wall, written } = await session(ONLY_MILLIMETRES);
  const measured = { Length: { value: 8, unit: 'm' }, GrossSideArea: { value: 24, unit: 'm²' }, NetVolume: { value: 4.8, unit: 'm³' } };
  expect(written()).toMatchObject({ file: measured, leftOut: [] });
  // Both measured and user-typed values are in the derived mm² unit and export to SI m² (#14995).
  view.setQuantity(wall, 'Qto_WallBaseQuantities', 'GrossSideArea', 25_000_000, QuantityType.Area);
  expect(written()).toMatchObject({ file: { ...measured, GrossSideArea: { value: 25, unit: 'm²' } }, leftOut: [] });
});

it('only the areas and volumes whose own unit was edited are left out, and never a value the user typed', async () => {
  const { view, wall, written } = await session();
  const before = written().file;
  const namesOf = (...types: QuantityType[]) => view.getQuantitiesForEntity(wall).flatMap(({ quantities }) => quantities)
    .filter(({ type }) => types.includes(type)).map(({ name }) => name);
  // #6 is the unit of angles.
  view.setPositionalAttribute(6, 2, '.MILLI.');
  expect(written()).toEqual({ file: before, leftOut: [] });
  view.setPositionalAttribute(4, 2, '.CENTI.');
  view.setQuantity(wall, 'Qto_WallBaseQuantities', 'GrossSideArea', 25, QuantityType.Area);
  view.setQuantity(wall, 'Qto_WallBaseQuantities', 'NetVolume', 5000000, QuantityType.Volume);
  const { file, leftOut } = written();
  expect(file).toMatchObject({ GrossSideArea: { value: 25, unit: 'm²' }, NetVolume: { value: 5, unit: 'm³' } });
  expect(leftOut.map(({ quantityName, reason }) => [quantityName, reason])).toEqual(
    namesOf(QuantityType.Volume).filter((name) => name !== 'NetVolume').map((name) => [name, 'unknown-unit']));
  expect(Object.keys(file)).toEqual(expect.arrayContaining(namesOf(QuantityType.Length, QuantityType.Area)));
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

it('a loaded wall measured again after an edit of its height, in millimetres without a unit for areas', async () => {
  const authored = await session(ONLY_MILLIMETRES);
  const step = new TextDecoder().decode(new StepExporter(authored.store, authored.view).export({ schema: 'IFC4', applyMutations: true }).content);
  // The file already has the number that the higher wall will have: 8 m by 4 m in mm² (#14995).
  const text = step.replace(/(IFCQUANTITYAREA\('GrossSideArea',\$,\$,)24000000\./, (_match, start: string) => `${start}32000000.`);
  expect(text).not.toBe(step);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  configureAuthoredQuantityReader(store, view, (id, current, occurrence) => {
    const own = extractQuantitiesOnDemand(store, id, current);
    return id === occurrence ? withRefreshedBaseQuantities(store, current, id, own) : own;
  });
  view.setQuantityBaseRevisions((current) => refreshedBaseQuantitySets(store, current));
  const { wall } = authored;
  expect(setElementSizeInStore({ dataStore: store, view, editor: new StoreEditor(store, view) }, wall, { kind: 'wall', height: 4 })).toMatchObject({ ok: true });
  view.setQuantity(wall, 'Qto_WallBaseQuantities', 'NetSideArea', 25_000_000, QuantityType.Area);
  const { content, stats } = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, onlyTreeEntities: false });
  const nodes = (JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] }).data;
  const attributes = nodes.find((node) => node.attributes?.['bsi::ifc::prop::Name'] === 'new wall')!.attributes!;
  expect(attributes).toMatchObject({
    [`${PREFIX}GrossSideArea`]: { value: 32, unit: 'm²' }, [`${PREFIX}NetSideArea`]: { value: 25, unit: 'm²' }, [`${PREFIX}GrossVolume`]: { value: 6.4, unit: 'm³' },
    [`${PREFIX}Height`]: { value: 4, unit: 'm' }, [`${PREFIX}Length`]: { value: 8, unit: 'm' },
  });
  expect(stats.quantitiesLeftOut.filter(({ entityId }) => entityId === wall)).toEqual([]);
});
