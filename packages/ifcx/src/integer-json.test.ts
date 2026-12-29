/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType } from '@ifc-lite/data';
import { PARAMETER_VALUES_SET } from '@ifc-lite/mutations';
import * as integerJson from './integer-json.js';
import { ifcxPropertyValue, integerRounding, parseIfcxJson, stringifyIfcx } from './integer-json.js';
import { parseIfcx } from './index.js';
import type { IfcxFile } from './types.js';

const BIG = '1234567890123456789';
const typed = (value: unknown, type = 'IfcInteger') => ({ type, value });

const read = (attributes: string): Record<string, unknown> =>
  (parseIfcxJson(`{"data":[{"path":"a","attributes":{${attributes}}}]}`) as IfcxFile).data[0].attributes as Record<string, unknown>;

describe('parseIfcxJson (#14585)', () => {
  it('keeps the digits of a bare and of a typed integer property', () => {
    assert.deepEqual(read(`"bsi::ifc::prop::Tag": ${BIG}, "user::Low":-9007199254740993,
      "bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${BIG}},"bsi::ifc::v5a::Pset_A::Text":{"type":"IfcInteger","value":"${BIG}"}`), {
      'bsi::ifc::prop::Tag': typed(BIG), 'user::Low': typed('-9007199254740993'),
      'bsi::ifc::v5a::Pset_A::Tag': typed(BIG), 'bsi::ifc::v5a::Pset_A::Text': typed(BIG),
    });
  });

  it('keeps ordinary parseIfcxJson exact for round-trippable typed integers such as 1234567890123456800 (#15106)', () => {
    const ROUND_TRIP = '1234567890123456800';
    assert.deepEqual(
      read(`"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${ROUND_TRIP}},"bsi::ifc::prop::Count":{"type":"IfcInteger","value":${ROUND_TRIP}}`),
      {
        'bsi::ifc::v5a::Pset_A::Tag': typed(ROUND_TRIP),
        'bsi::ifc::prop::Count': typed(ROUND_TRIP),
      },
    );
  });

  it('parseIfcxLayerJson preserves round-trippable numeric typed records while keeping exact bare and non-round-trippable digits (#15106)', () => {
    assert.equal(typeof integerJson.parseIfcxLayerJson, 'function');
    const ROUND_TRIP = '1234567890123456800';
    const TWO_53 = '9007199254740992';
    const text = `{"data":[{"path":"a","attributes":{
      "bsi::ifc::prop::Tag":${BIG},
      "bsi::ifc::prop::OldBare":${ROUND_TRIP},
      "user::Low":-9007199254740993,
      "bsi::ifc::v5a::Pset_A::LegacyNum":{"type":"IfcInteger","value":${ROUND_TRIP}},
      "bsi::ifc::v5a::Pset_A::Two53":{"type":"IfcInteger","value":${TWO_53}},
      "bsi::ifc::prop::Count":{"type":"IfcInteger","value":${ROUND_TRIP}},
      "user::Count":{"type":"IfcInteger","value":${ROUND_TRIP}},
      "bsi::ifc::v5a::Pset_A::Quoted":{"type":"IfcInteger","value":"${ROUND_TRIP}"},
      "bsi::ifc::v5a::Pset_A::ExactNum":{"type":"IfcInteger","value":${BIG}},
      "bsi::ifc::v5a::Pset_A::ExactQuoted":{"type":"IfcInteger","value":"${BIG}"}
    }}]}`;
    const attrs = (integerJson.parseIfcxLayerJson(text) as IfcxFile).data[0].attributes as Record<string, unknown>;
    assert.deepEqual(attrs, {
      'bsi::ifc::prop::Tag': typed(BIG),
      'bsi::ifc::prop::OldBare': typed(ROUND_TRIP),
      'user::Low': typed('-9007199254740993'),
      'bsi::ifc::v5a::Pset_A::LegacyNum': typed(Number(ROUND_TRIP)),
      'bsi::ifc::v5a::Pset_A::Two53': typed(Number(TWO_53)),
      'bsi::ifc::prop::Count': typed(Number(ROUND_TRIP)),
      'user::Count': typed(Number(ROUND_TRIP)),
      'bsi::ifc::v5a::Pset_A::Quoted': typed(ROUND_TRIP),
      'bsi::ifc::v5a::Pset_A::ExactNum': typed(BIG),
      'bsi::ifc::v5a::Pset_A::ExactQuoted': typed(BIG),
    });
  });

  it('leaves every number that is no large integer property as JSON.parse reads it', () => {
    const text = `{"extra":${BIG},"data":[null,{"path":"a","attributes":{
      "bsi::ifc::prop::Safe":9007199254740991,"bsi::ifc::prop::Real":1234567890123456789.5,"bsi::ifc::prop::Exp":1234567890123456789e2,
      "bsi::ifc::prop::Fraction":0.1234567890123456789,"bsi::ifc::prop::Label":" ${BIG} ","bsi::ifc::prop::Quote":"a\\\\\\"b, ${BIG}, \\\\",
      "bsi::ifc::v5a::Qto_A::Count":${BIG},"bsi::ifc::v5a::Pset_A::Real":{"type":"IfcReal","value":${BIG}},
      "ifclite::x":${BIG},"ifcxparam::x":{"n":[${BIG}]},"usd::usdgeom::mesh":{"points":[[${BIG},1,-${BIG}]]},"bsi::ifc::prop::List":[${BIG}]}}]}`;
    assert.deepEqual(parseIfcxJson(text), JSON.parse(text));
  });

  it('leaves a flat quantity a number, and keeps the digits of a stored input of the same name', () => {
    assert.deepEqual(read(`"bsi::ifc::prop::Count":${BIG},"bsi::ifc::prop::NetVolume":${BIG},"user::Set::GrossArea":${BIG},"user::${PARAMETER_VALUES_SET}::Length":${BIG}`), {
      'bsi::ifc::prop::Count': Number(BIG), 'bsi::ifc::prop::NetVolume': Number(BIG), 'user::Set::GrossArea': Number(BIG),
      [`user::${PARAMETER_VALUES_SET}::Length`]: typed(BIG),
    });
  });

  it('keeps a large flat quantity in the quantity table (#14585)', async () => {
    const text = `{"header":{"id":"x","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"a","timestamp":"t"},"imports":[],"schemas":{},"data":[
      {"path":"wall","attributes":{"bsi::ifc::class":{"code":"IfcWall","uri":"u"},"bsi::ifc::prop::Count":${BIG},"bsi::ifc::prop::Tag":${BIG}}}]}`;
    const { entities, properties, quantities } = await parseIfcx(new TextEncoder().encode(text).buffer);
    const wall = entities.expressId[0];
    assert.deepEqual(quantities.getForEntity(wall).flatMap((set) => set.quantities.map(({ name, value }) => [name, value])), [['Count', Number(BIG)]]);
    assert.deepEqual(properties.getForEntity(wall).flatMap((set) => set.properties.map(({ name, value }) => [name, value])), [['Tag', BIG]]);
  });

  it('leaves the numbers of a baked node alone, which its stored digest covers', () => {
    const text = `{"data":[{"path":"b","attributes":{"ifcxparam::baked":{},"bsi::ifc::prop::Tag":${BIG}}},
      {"path":"b","attributes":{"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${BIG}}}}]}`;
    assert.deepEqual(parseIfcxJson(text), JSON.parse(text));
  });

  it('reads any JSON root and reports invalid JSON as JSON.parse does', () => {
    assert.equal(parseIfcxJson(BIG), Number(BIG));
    assert.deepEqual(parseIfcxJson(`[${BIG}]`), [Number(BIG)]);
    assert.deepEqual(parseIfcxJson(`{"data":{"a": ${BIG} }}`), { data: { a: Number(BIG) } });
    for (const bad of [`{"a": ${BIG}`, `{"a": ${BIG}, "b`, `[0${BIG}]`, `[-, ${BIG}, 1]`]) assert.throws(() => parseIfcxJson(bad), SyntaxError);
    // An unquoted key is no JSON, however large, also next to a value that is a large integer.
    for (const key of [BIG, `-${BIG}`, `${BIG} `, `${BIG}\n\t`]) {
      for (const bad of [`{${key}:7}`, `{"a":1,${key}:[${BIG}]}`, `{"data":[{"path":"a","attributes":{${key}:7,"user::Tag":${BIG}}}]}`]) {
        assert.throws(() => parseIfcxJson(bad), SyntaxError, bad);
      }
    }
  });
});

describe('stringifyIfcx (#14585)', () => {
  const file = (attributes: Record<string, unknown>) => ({ data: [{ path: 'a', attributes }, { path: 'b' }] });

  it('writes a bare number under a flat or user key and the typed record under a pset-qualified key', () => {
    const doc = file({ 'bsi::ifc::prop::Tag': typed(BIG), 'user::Plus': typed(`+0${BIG}`), 'bsi::ifc::v5a::Pset_A::Tag': typed(BIG) });
    const text = stringifyIfcx(doc, false);
    assert.ok(text.includes(`"bsi::ifc::prop::Tag":${BIG},"user::Plus":${BIG},`), text);
    assert.ok(text.includes(`"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":"${BIG}"}`), text);
    assert.deepEqual(doc.data[0].attributes?.['bsi::ifc::prop::Tag'], typed(BIG));
    assert.deepEqual(parseIfcxJson(text), file({ 'bsi::ifc::prop::Tag': typed(BIG), 'user::Plus': typed(BIG), 'bsi::ifc::v5a::Pset_A::Tag': typed(BIG) }));
  });

  it('gives a foreign attribute back in the form it had (#14585)', () => {
    const attributes = `"vendor::serial":${BIG},"vendor::typed":{"type":"IfcInteger","value":${BIG}},"vendor::text":{"type":"IfcInteger","value":"${BIG}"},"bsi::ifc::prop::Tag":${BIG}`;
    const text = `{"data":[{"path":"a","attributes":{${attributes}}}]}`;
    const rounded = Number(BIG);
    // The foreign number is a double, as before; only its form is kept.
    assert.equal(stringifyIfcx(parseIfcxJson(text) as IfcxFile, false),
      `{"data":[{"path":"a","attributes":{"vendor::serial":${rounded},"vendor::typed":{"type":"IfcInteger","value":${rounded}},"vendor::text":{"type":"IfcInteger","value":"${BIG}"},"bsi::ifc::prop::Tag":${BIG}}}]}`);
  });

  it('is JSON.stringify for a document without such an integer', () => {
    const doc = file({ 'bsi::ifc::prop::Tag': 7, 'bsi::ifc::prop::Label': BIG, 'bsi::ifc::prop::Small': typed('7') });
    assert.equal(stringifyIfcx(doc, true), JSON.stringify(doc, null, 2));
    assert.equal(stringifyIfcx(doc, false), JSON.stringify(doc));
  });
});

describe('integerRounding (#14585)', () => {
  it('reports a bare exact integer and a value the session already rounded', () => {
    const { Integer, Label } = PropertyValueType;
    assert.deepEqual(integerRounding(BIG, Integer, true), { valueLost: false });
    assert.equal(integerRounding(BIG, Integer, false), null);
    assert.deepEqual(integerRounding(Number(BIG), Integer, false), { valueLost: true });
    assert.equal(integerRounding(Number.MAX_SAFE_INTEGER, Integer, true), null);
    assert.equal(integerRounding(BIG, Label, true), null);
    assert.equal(ifcxPropertyValue(BIG, Label), BIG);
  });
});
