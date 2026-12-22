/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { ifcxPropertyValue, integerRounding, parseIfcxJson, stringifyIfcx } from './integer-json.js';
import type { IfcxFile } from './types.js';

const BIG = '1234567890123456789';
const typed = (value: unknown, type = 'IfcInteger') => ({ type, value });

const read = (attributes: string): Record<string, unknown> =>
  (parseIfcxJson(`{"data":[{"path":"a","attributes":{${attributes}}}]}`) as IfcxFile).data[0].attributes as Record<string, unknown>;

describe('parseIfcxJson (#14585)', () => {
  it('keeps the digits of a bare and of a typed integer property', () => {
    expect(read(`"bsi::ifc::prop::Tag": ${BIG}, "user::Low":-9007199254740993,
      "bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${BIG}},"bsi::ifc::v5a::Pset_A::Text":{"type":"IfcInteger","value":"${BIG}"}`)).toEqual({
      'bsi::ifc::prop::Tag': typed(BIG), 'user::Low': typed('-9007199254740993'),
      'bsi::ifc::v5a::Pset_A::Tag': typed(BIG), 'bsi::ifc::v5a::Pset_A::Text': typed(BIG),
    });
  });

  it('leaves every number that is no large integer property as JSON.parse reads it', () => {
    const text = `{"extra":${BIG},"data":[null,{"path":"a","attributes":{
      "bsi::ifc::prop::Safe":9007199254740991,"bsi::ifc::prop::Real":1234567890123456789.5,"bsi::ifc::prop::Exp":1234567890123456789e2,
      "bsi::ifc::prop::Fraction":0.1234567890123456789,"bsi::ifc::prop::Label":" ${BIG} ","bsi::ifc::prop::Quote":"a\\\\\\"b, ${BIG}, \\\\",
      "bsi::ifc::v5a::Qto_A::Count":${BIG},"bsi::ifc::v5a::Pset_A::Real":{"type":"IfcReal","value":${BIG}},
      "ifclite::x":${BIG},"ifcxparam::x":{"n":[${BIG}]},"usd::usdgeom::mesh":{"points":[[${BIG},1,-${BIG}]]},"bsi::ifc::prop::List":[${BIG}]}}]}`;
    expect(parseIfcxJson(text)).toEqual(JSON.parse(text));
  });

  it('leaves the numbers of a baked node alone, which its stored digest covers', () => {
    const text = `{"data":[{"path":"b","attributes":{"ifcxparam::baked":{},"bsi::ifc::prop::Tag":${BIG}}},
      {"path":"b","attributes":{"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${BIG}}}}]}`;
    expect(parseIfcxJson(text)).toEqual(JSON.parse(text));
  });

  it('reads any JSON root and reports invalid JSON as JSON.parse does', () => {
    expect(parseIfcxJson(BIG)).toBe(Number(BIG));
    expect(parseIfcxJson(`[${BIG}]`)).toEqual([Number(BIG)]);
    expect(parseIfcxJson(`{"data":{"a": ${BIG} }}`)).toEqual({ data: { a: Number(BIG) } });
    for (const bad of [`{"a": ${BIG}`, `{"a": ${BIG}, "b`, `[0${BIG}]`, `[-, ${BIG}, 1]`]) expect(() => parseIfcxJson(bad)).toThrow(SyntaxError);
  });
});

describe('stringifyIfcx (#14585)', () => {
  const file = (attributes: Record<string, unknown>) => ({ data: [{ path: 'a', attributes }, { path: 'b' }] });

  it('writes a bare number under a flat or user key and the typed record under a pset-qualified key', () => {
    const doc = file({ 'bsi::ifc::prop::Tag': typed(BIG), 'user::Plus': typed(`+0${BIG}`), 'bsi::ifc::v5a::Pset_A::Tag': typed(BIG) });
    const text = stringifyIfcx(doc, false);
    expect(text).toContain(`"bsi::ifc::prop::Tag":${BIG},"user::Plus":${BIG},`);
    expect(text).toContain(`"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":"${BIG}"}`);
    expect(doc.data[0].attributes).toHaveProperty(['bsi::ifc::prop::Tag'], typed(BIG));
    expect(parseIfcxJson(text)).toEqual(file({ 'bsi::ifc::prop::Tag': typed(BIG), 'user::Plus': typed(BIG), 'bsi::ifc::v5a::Pset_A::Tag': typed(BIG) }));
  });

  it('gives a foreign attribute back in the form it had (#14585)', () => {
    const attributes = `"vendor::serial":${BIG},"vendor::typed":{"type":"IfcInteger","value":${BIG}},"vendor::text":{"type":"IfcInteger","value":"${BIG}"},"bsi::ifc::prop::Tag":${BIG}`;
    const text = `{"data":[{"path":"a","attributes":{${attributes}}}]}`;
    const rounded = Number(BIG);
    // The foreign number is a double, as before; only its form is kept.
    expect(stringifyIfcx(parseIfcxJson(text) as IfcxFile, false)).toBe(
      `{"data":[{"path":"a","attributes":{"vendor::serial":${rounded},"vendor::typed":{"type":"IfcInteger","value":${rounded}},"vendor::text":{"type":"IfcInteger","value":"${BIG}"},"bsi::ifc::prop::Tag":${BIG}}}]}`);
  });

  it('is JSON.stringify for a document without such an integer', () => {
    const doc = file({ 'bsi::ifc::prop::Tag': 7, 'bsi::ifc::prop::Label': BIG, 'bsi::ifc::prop::Small': typed('7') });
    expect(stringifyIfcx(doc, true)).toBe(JSON.stringify(doc, null, 2));
    expect(stringifyIfcx(doc, false)).toBe(JSON.stringify(doc));
  });
});

describe('integerRounding (#14585)', () => {
  it('reports a bare exact integer and a value the session already rounded', () => {
    const { Integer, Label } = PropertyValueType;
    expect(integerRounding(BIG, Integer, true)).toEqual({ valueLost: false });
    expect(integerRounding(BIG, Integer, false)).toBeNull();
    expect(integerRounding(Number(BIG), Integer, false)).toEqual({ valueLost: true });
    expect(integerRounding(Number.MAX_SAFE_INTEGER, Integer, true)).toBeNull();
    expect(integerRounding(BIG, Label, true)).toBeNull();
    expect(ifcxPropertyValue(BIG, Label)).toBe(BIG);
  });
});
