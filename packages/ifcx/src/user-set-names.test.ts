/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15572: `IfcxWriter` keeps set and property names apart, also where they contain `::`. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  EntityTableBuilder, PropertyTableBuilder, PropertyValueType, StringTable, type PropertySet,
} from '@ifc-lite/data';
// Import the built view without the mutations barrel's unrelated query engine;
// tsx's test loader resolves that engine's regex-guard types condition.
import { MutablePropertyView } from '../../mutations/dist/mutable-property-view.js';
import { parseIfcx } from './index.js';
import { IfcxWriter } from './writer.js';

type Row = [set: string, name: string, value: number | string];
const WALL = '0wall0000000000000001';

/** The attributes of one wall that has these properties, and the file they are in. */
function write(rows: readonly Row[], viaView: boolean) {
  const strings = new StringTable();
  const entities = new EntityTableBuilder(1, strings);
  entities.add(1, 'IFCWALL', WALL, '', '', '');
  const table = new PropertyTableBuilder(strings);
  for (const [psetName, propName, value] of rows) {
    const propType = typeof value === 'number' ? PropertyValueType.Real : PropertyValueType.Label;
    table.add({ entityId: 1, psetName, psetGlobalId: '', propName, propType, value });
  }
  const properties = table.build();
  const mutationView = viaView ? new MutablePropertyView(properties, 'm') : undefined;
  const { content } = new IfcxWriter({ entities: entities.build(), strings, properties, mutationView }).export();
  const attributes = (JSON.parse(content) as { data: { attributes: Record<string, unknown> }[] }).data[0].attributes;
  return { content, keys: Object.keys(attributes).filter((key) => key.startsWith('user::')) };
}

async function reopen(content: string) {
  const parsed = await parseIfcx(new TextEncoder().encode(content).buffer as ArrayBuffer);
  const id = parsed.pathToId.get(WALL)!;
  const rowsOf = (sets: PropertySet[]): Row[] =>
    sets.flatMap((set) => set.properties.map((property): Row => [set.name, property.name, property.value as string]));
  return { properties: rowsOf(parsed.properties.getForEntity(id)), quantities: parsed.quantities.getForEntity(id).flatMap((set) => set.quantities) };
}

const sorted = (rows: readonly Row[]): string[] => rows.map((row) => JSON.stringify(row)).sort();

const NAMES: Row[] = [
  ['A::B', 'C', 'a'], ['A', 'B::C', 'b'],
  // Colons where the set name meets the property name.
  ['A:', 'B', 'c'], ['A', ':B', 'd'], ['A::', 'B', 'e'], ['A', '::B', 'f'], [':', 'B', 'g'], ['::A', 'B', 'h'], [':A', 'B', 'i'],
  // Names that look like the escaped form.
  ['A%3A%3AB', 'C', 'j'], ['A%253A::B', 'C', 'k'], ['A%3A::B', 'C', 'l'], ['100%', 'B%3A', 'm'],
  // Names that differ in case or in a space only.
  ['a', 'B::C', 'n'], ['A B', 'C', 'o'],
];

describe('IfcxWriter: names with "::" (#15572)', () => {
  for (const viaView of [false, true]) {
    const source = viaView ? 'a mutation view' : 'the property table';

    it(`writes one key for each property of ${source}`, () => {
      assert.strictEqual(new Set(write(NAMES, viaView).keys).size, NAMES.length);
    });

    it(`reads each property of ${source} back under its own set and name`, async () => {
      const { properties } = await reopen(write(NAMES, viaView).content);
      assert.deepStrictEqual(sorted(properties), sorted(NAMES.map(([set, name, value]): Row => [`User ${set}`, name, value])));
    });
  }

  it('keeps the plain key for every other name, and escapes only the set name', () => {
    assert.deepStrictEqual(write([['Pset_WallCommon', 'FireRating', 'x'], ['Q:X', 'a:b:', 'x'], ['50%', 'c', 'x'], ['A::B', 'C::D', 'x']], false).keys, [
      'user::Pset_WallCommon::FireRating', 'user::Q:X::a:b:', 'user::50%::c', 'user::::A%3A%3AB::C::D',
    ]);
  });

  it('keeps quantity names apart too', async () => {
    const { quantities } = await reopen(write([['A::B', 'Width', 1], ['A', 'B::Width', 2]], false).content);
    assert.deepStrictEqual(quantities.map(({ name, value }) => [name, value]).sort(), [['B::Width', 2], ['Width', 1]]);
  });
});

describe('IFCX re-export of parsed property sets (#15572)', () => {
  const input = JSON.stringify({
    header: { id: 'r', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
    imports: [], schemas: {},
    data: [{ path: WALL, attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: '' },
      'bsi::ifc::prop::Name': 'East',
      'bsi::ifc::prop::Description': 'Original',
      'user::User Fidelity::Name': 'Separate property',
      'user::::A%3A%3AB::C': 'Escaped',
      'user::Fidelity::Mark': 'old',
    } }],
  });
  it('keeps authored namespaces through three writes, edits and an attribute clear', async () => {
    let content = input;
    for (let pass = 0; pass < 3; pass++) {
      const model = await parseIfcx(new TextEncoder().encode(content).buffer);
      const id = model.pathToId.get(WALL)!;
      const view = new MutablePropertyView(model.properties, 'r');
      if (!pass) {
        view.setAttribute(id, 'Name', 'West');
        view.setAttribute(id, 'Description', '$');
        view.setProperty(id, 'User Fidelity', 'Mark', 'new', PropertyValueType.Label);
        view.setProperty(id, 'User Fidelity', 'Extra', 'added', PropertyValueType.Label);
      }
      content = new IfcxWriter({ ...model, properties: pass === 1 ? undefined : model.properties, mutationView: pass === 2 ? undefined : view }).export().content;
      const { ['bsi::ifc::class']: classification, ...attrs } = JSON.parse(content).data[0].attributes;
      assert.equal(classification.code, 'IfcWall');
      assert.deepStrictEqual(attrs, {
        'bsi::ifc::prop::Name': 'West',
        'user::User Fidelity::Name': 'Separate property',
        'user::::A%3A%3AB::C': 'Escaped',
        'user::Fidelity::Mark': 'new',
        'user::Fidelity::Extra': 'added',
      });
    }
  });

  it('keeps colliding literal and projected sets distinct across saves (#15859)', async () => {
    const model = await parseIfcx(new TextEncoder().encode(input).buffer);
    const id = model.pathToId.get(WALL)!;
    const view = new MutablePropertyView(model.properties, 'r');
    view.setProperty(id, 'Fidelity', 'Mark', 'literal', PropertyValueType.Label);
    let content = new IfcxWriter({ ...model, mutationView: view }).export().content;
    for (let pass = 0; pass < 2; pass++) {
      const attrs = JSON.parse(content).data[0].attributes;
      assert.equal(attrs['user::Fidelity::Mark'], 'literal');
      assert.equal(attrs['user::User Fidelity::Mark'], 'old');
      assert.equal(attrs['user::User User Fidelity::Name'], 'Separate property');
      if (!pass) content = new IfcxWriter(await parseIfcx(new TextEncoder().encode(content).buffer)).export().content;
    }
  });

  it('does not reinterpret display-like names on a STEP table', () => {
    assert.deepStrictEqual(write([['User Fidelity', 'Name', 'literal'], ['IFC Properties', 'Name', 'stored']], false).keys,
      ['user::User Fidelity::Name', 'user::IFC Properties::Name']);
  });
});
