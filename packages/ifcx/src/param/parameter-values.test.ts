/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a parametric object shows (LTplus-AG/ifcx-param#34): its stored input
 * values, as one `IfcxParam_Values` set, and no other `ifcxparam::` key.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { PropertyValueType } from '@ifc-lite/data';
import { parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxFile, IfcxNode } from '../types.js';

const SET = 'IfcxParam_Values';
const KEY = 'org.example::air.valve';
const value = (id: string) => `ifcxparam::value::${KEY}::${id}`;
const slot = (id: string) => `ifcxparam::slot::${KEY}::${id}`;
const cls = (code: string) => ({ code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${code}` });

const DEFINITION = JSON.stringify({
  class: 'IfcValve', enums: { DN: [{ id: 'dn25' }, { id: 'dn32' }] }, form: 'canonical', id: 'example.org/air/valve',
  inputs: {
    angle: { type: 'angle' }, area: { type: 'area' }, body: { type: 'material' }, dn: { type: { enum: 'DN' } },
    drop: { type: 'temperatureDifference' }, handle: { type: { slot: { class: 'IfcDiscreteAccessory' } } },
    label: { type: 'string' }, length: { type: 'length' }, mass: { type: 'mass' }, motor: { type: 'power' },
    motorised: { type: 'boolean' }, turns: { type: 'integer' }, volume: { type: 'volume' },
  },
  version: '1.0.0',
});
const DIGEST = `sha256-${createHash('sha256').update(DEFINITION).digest('hex')}`;
const REF = { definition: 'example.org/air/valve@1.0.0', digest: DIGEST };

const file = (data: IfcxNode[], id = 'test'): IfcxFile => ({
  header: { id, ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-12-19T00:00:00Z' },
  imports: [], schemas: {}, data,
});
const buffer = (f: IfcxFile): ArrayBuffer => new TextEncoder().encode(JSON.stringify(f)).buffer as ArrayBuffer;

function scene(typeValues: Record<string, unknown>, ownValues: Record<string, unknown> = {}, { embed = true, ref = REF as unknown } = {}): IfcxNode[] {
  return [
    { path: 'project', children: { Valve_1: 'valve', ...(embed ? { [`definition:${DIGEST.slice(7)}`]: 'doc' } : {}) },
      attributes: { 'bsi::ifc::class': cls('IfcProject'), 'ifcxparam::bakeProfile': { representations: ['Body'] } } },
    ...(embed ? [{ path: 'doc', attributes: { 'ifcxparam::definition': DEFINITION } }] : []),
    { path: 'brass', attributes: { 'bsi::ifc::material': { code: 'BRASS', uri: 'https://example.org/BRASS' } } },
    { path: 'type', attributes: {
      'bsi::ifc::class': cls('IfcValve'), 'ifcxparam::ref': ref, 'ifcxparam::row': 'V25',
      'ifcxparam::catalog': { manufacturer: 'Example Ltd', uri: 'https://example.org/valve' },
      'ifcxparam::classification': [{ system: 'ETIM', code: 'EC1' }],
      'ifcxparam::ifc': { type: { PredefinedType: 'ISOLATING' } },
      'bsi::ifc::prop::TypeName': 'V25', ...typeValues,
    } },
    { path: 'valve', inherits: { valveType: 'type' }, attributes: {
      'bsi::ifc::class': cls('IfcValve'), 'ifcxparam::derived': { inputsHash: 'x' },
      'ifcxparam::stale': { status: 'stale', reason: 'inputs' }, ...ownValues,
    } },
  ];
}

type Result = Awaited<ReturnType<typeof parseIfcx>>;
const sets = (r: Result, path: string) => r.properties.getForEntity(r.pathToId.get(path)!);
const params = (r: Result, path: string) =>
  Object.fromEntries((sets(r, path).find((s) => s.name === SET)?.properties ?? []).map((p) => [p.name, p]));
const values = (r: Result, path: string) => Object.fromEntries(Object.entries(params(r, path)).map(([k, p]) => [k, p.value]));

describe('parameter values as properties (ifcx-param#34)', () => {
  it('shows quantities with the SI measure of their input type', async () => {
    const r = await parseIfcx(buffer(file(scene({
      [value('length')]: 2, [value('angle')]: 1.5, [value('area')]: 0.25, [value('volume')]: 0.5,
      [value('mass')]: 3, [value('motor')]: 40, [value('drop')]: 5,
    }))));
    // #14287 The viewer uses the generated set identity to distinguish a same-name user set.
    assert.equal(sets(r, 'type').find(s => s.name === SET)?.globalId, SET);
    const read = params(r, 'type');
    assert.deepEqual(Object.fromEntries(Object.entries(read).map(([k, p]) => [k, [p.value, p.type, p.dataType]])), {
      length: [2, PropertyValueType.Real, 'IFCLENGTHMEASURE'],
      angle: [1.5, PropertyValueType.Real, 'IFCPLANEANGLEMEASURE'],
      area: [0.25, PropertyValueType.Real, 'IFCAREAMEASURE'],
      volume: [0.5, PropertyValueType.Real, 'IFCVOLUMEMEASURE'],
      mass: [3, PropertyValueType.Real, 'IFCMASSMEASURE'],
      motor: [40, PropertyValueType.Real, 'IFCPOWERMEASURE'],
      // A difference: the temperature measure would shift it by 273.15 when shown in Celsius.
      drop: [5, PropertyValueType.Real, undefined],
    });
  });

  it('shows enum, boolean, string, integer, material and slot values as what they say', async () => {
    const r = await parseIfcx(buffer(file(scene({
      [value('dn')]: 'dn25', [value('motorised')]: false, [value('label')]: 'a::b', [value('turns')]: 4_000_000_000,
      [value('body')]: { ref: 'brass' }, [slot('handle')]: { definition: 'example.org/lever@1.0.0', digest: DIGEST, values: {} },
    }))));
    assert.deepEqual(values(r, 'type'), {
      dn: 'dn25', motorised: false, label: 'a::b', turns: 4_000_000_000, body: 'BRASS', handle: 'example.org/lever@1.0.0',
    });
    assert.equal(params(r, 'type').motorised.type, PropertyValueType.Boolean);
  });

  it('shows a material path that resolves to no material node as the path', async () => {
    const r = await parseIfcx(buffer(file(scene({ [value('body')]: { ref: 'gone' } }))));
    assert.deepEqual(values(r, 'type'), { body: 'gone' });
  });

  it('shows type values on the occurrence, the occurrence\'s own value over them', async () => {
    const r = await parseIfcx(buffer(file(scene({ [value('length')]: 2, [value('dn')]: 'dn25' }, { [value('length')]: 3 }))));
    assert.deepEqual(values(r, 'valve'), { length: 3, dn: 'dn25' });
    assert.equal(params(r, 'valve').length.dataType, 'IFCLENGTHMEASURE');
    assert.deepEqual(values(r, 'type'), { length: 2, dn: 'dn25' });
  });

  it('shows no other ifcxparam key, as a property or as a quantity', async () => {
    // A capitalised `Length` is what the quantity-name rule would otherwise claim.
    const r = await parseIfcx(buffer(file(scene({ [value('Length')]: 2 }))));
    for (const path of ['project', 'type', 'valve']) {
      const names = sets(r, path).map((s) => s.name);
      assert.deepEqual(names.filter((n) => /param/i.test(n)), path === 'project' ? [] : [SET], path);
      assert.deepEqual(r.quantities.getForEntity(r.pathToId.get(path)!), [], path);
    }
    assert.deepEqual(values(r, 'type'), { Length: 2 });
  });

  it('gives no unit when no embedded definition has the pinned digest', async () => {
    const forged = { ...REF, digest: `sha256-${'0'.repeat(64)}` };
    for (const options of [{ embed: false }, { ref: forged }]) {
      const read = params(await parseIfcx(buffer(file(scene({ [value('length')]: 2 }, {}, options)))), 'type');
      assert.deepEqual([read.length.value, read.length.type, read.length.dataType], [2, PropertyValueType.Real, undefined]);
    }
  });

  it('#14287 preserves stored values without typing them from misplaced or noncanonical definitions', async () => {
    const noncanonical = ' ' + DEFINITION;
    const digest = `sha256-${createHash('sha256').update(noncanonical).digest('hex')}`;
    const misplaced = scene({ [value('length')]: 2 }, {}, { embed: false });
    misplaced.push({ path: 'orphan', attributes: { 'ifcxparam::definition': DEFINITION } });
    const invalid = scene({ [value('length')]: 2 }, {}, { embed: false, ref: { ...REF, digest } });
    invalid[0].children = { ...invalid[0].children, [`definition:${digest.slice(7)}`]: 'doc' };
    invalid.push({ path: 'doc', attributes: { 'ifcxparam::definition': noncanonical } });
    for (const nodes of [misplaced, invalid]) {
      const source = buffer(file(nodes));
      const layer = { name: 'valves.ifcx', buffer: source };
      for (const model of [await parseIfcx(source), await parseFederatedIfcx([layer])]) {
        const { length } = params(model, 'valve');
        assert.deepEqual([length.value, length.type, length.dataType], [2, PropertyValueType.Real, undefined]);
      }
    }
  });

  it('reads only the inputs of the pinned definition', async () => {
    const r = await parseIfcx(buffer(file(scene({ [value('length')]: 2, 'ifcxparam::value::org.example::air.other::length': 9 }))));
    assert.deepEqual(values(r, 'type'), { length: 2 });
  });

  it('gives no unit when the pinned digest names a document of another id or version', async () => {
    for (const definition of ['example.org/air/valve@2.0.0', 'example.org/air-valve@1.0.0']) {
      const key = definition.startsWith('example.org/air/') ? KEY : 'org.example::air-valve';
      const r = await parseIfcx(buffer(file(scene({ [`ifcxparam::value::${key}::length`]: 2 }, {}, { ref: { definition, digest: DIGEST } }))));
      assert.deepEqual([params(r, 'type').length.value, params(r, 'type').length.dataType], [2, undefined], definition);
    }
  });

  it('reads an integer input as an integer, and as a real only past 32 bits', async () => {
    for (const [turns, type] of [[4, PropertyValueType.Integer], [-4, PropertyValueType.Integer], [4_000_000_000, PropertyValueType.Real]]) {
      const read = params(await parseIfcx(buffer(file(scene({ [value('turns')]: turns })))), 'type').turns;
      assert.deepEqual([read.value, read.type], [turns, type]);
    }
  });

  it('shows every stored value, untyped, when the pin is missing or malformed', async () => {
    const other = 'ifcxparam::value::org.example::air.other::length';
    for (const definition of [undefined, 'garbage', 'garbage@1', 'example.org/air/valve', 'example.org/air/valve@1', '@1.0.0']) {
      const r = await parseIfcx(buffer(file(scene({ [value('length')]: 2, [other]: 9 }, {}, { ref: { definition, digest: DIGEST } }))));
      // Two definitions may share an input id: the second is told apart by its definition.
      assert.deepEqual(values(r, 'type'), { length: 2, 'org.example::air.other::length': 9 }, definition);
      assert.equal(params(r, 'type').length.dataType, undefined, definition);
    }
  });

  it('shows the stored value alone, whatever shape a layer states under the set name', async () => {
    const stated: unknown[] = [{ type: 'IfcReal', value: 7 }, 7, 'seven', true, [7, 8], { nested: 7 }, null];
    for (const shape of stated) {
      const r = await parseFederatedIfcx([
        { name: 'base', buffer: buffer(file(scene({ [value('length')]: 2 }), 'base')) },
        { name: 'typed', buffer: buffer(file([{ path: 'valve', attributes: { [`bsi::ifc::v5a::${SET}::length`]: { type: 'IfcReal', value: 6 } } }], 'typed')) },
        { name: 'edit', buffer: buffer(file([{ path: 'valve', attributes: {
          [`bsi::ifc::v5a::${SET}::length`]: shape, [`bsi::ifc::v5a::${SET}::extra`]: shape, 'bsi::ifc::prop::Length': 7,
        } }], 'edit')) },
      ]);
      const label = JSON.stringify(shape);
      assert.deepEqual(sets(r, 'valve').filter((s) => s.name === SET).map((s) => s.properties.map((p) => [p.name, p.value])), [[['length', 2]]], label);
      const quantities = r.quantities.getForEntity(r.pathToId.get('valve')!);
      assert.deepEqual(quantities.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]), [['Qto_ValveBaseQuantities', [['Length', 7]]]], label);
    }
  });

  it('keeps a flat property a hidden entry of the set would mirror', async () => {
    const r = await parseIfcx(buffer(file(scene({ [value('length')]: 2 }, { [`bsi::ifc::v5a::${SET}::Length`]: 7, 'bsi::ifc::prop::Length': 7 }))));
    assert.deepEqual(r.quantities.getForEntity(r.pathToId.get('valve')!).map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]),
      [['Qto_ValveBaseQuantities', [['Length', 7]]]]);
  });

  it('reads a federated stack alike: a later layer changes the type value every occurrence shows', async () => {
    const r = await parseFederatedIfcx([
      { name: 'base', buffer: buffer(file(scene({ [value('length')]: 2, [value('dn')]: 'dn25' }), 'base')) },
      { name: 'edit', buffer: buffer(file([{ path: 'type', attributes: { [value('length')]: 4 } }], 'edit')) },
    ]);
    for (const path of ['type', 'valve']) {
      assert.deepEqual(values(r, path), { length: 4, dn: 'dn25' }, path);
      assert.equal(params(r, path).length.dataType, 'IFCLENGTHMEASURE', path);
      assert.deepEqual(sets(r, path).map((s) => s.name).sort(), ['IFC Properties', SET], path);
    }
    assert.equal(r.entities.getTypeName(r.pathToId.get('type')!), 'IfcValveType');
  });

  it('leaves a file without ifcxparam keys as it was', async () => {
    const r = await parseIfcx(buffer(file([
      { path: 'project', attributes: { 'bsi::ifc::class': cls('IfcProject') }, children: { Wall: 'wall' } },
      { path: 'wall', attributes: {
        'bsi::ifc::class': cls('IfcWall'), 'bsi::ifc::prop::Width': 0.3, 'bsi::ifc::prop::IsExternal': true,
        'vendor::custom::Code': 'W1', 'bsi::ifc::v5a::Pset_WallCommon::FireRating': 'F60',
      } },
    ])));
    const read = sets(r, 'wall').map((s) => [s.name, s.properties.map((p) => [p.name, p.value, 'dataType' in p])]);
    assert.deepEqual(read, [
      ['IFC Properties', [['IsExternal', true, false]]],
      ['Vendor Custom', [['Code', 'W1', false]]],
      ['Pset_WallCommon', [['FireRating', 'F60', false]]],
    ]);
    assert.deepEqual(r.quantities.getForEntity(r.pathToId.get('wall')!)[0].quantities.map((q) => [q.name, q.value]), [['Width', 0.3]]);
  });
});
