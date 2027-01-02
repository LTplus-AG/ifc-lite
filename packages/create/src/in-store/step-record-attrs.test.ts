/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { serializeStepValue } from '@ifc-lite/export/step-records';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { parseStepAttributeList, readFileRecord } from './step-record-attrs.js';

/** The record's arguments, read for a copy and written again. */
const copied = (inner: string) => parseStepAttributeList(inner).map((value) => serializeStepValue(value)).join(',');

describe('a copied record keeps integers beyond 2^53', () => {
  it.each([
    'IFCINTEGER(1234567890123456789)',
    'IFCINTEGER(-9007199254740993)',
    'IFCCOUNTMEASURE(1234567890123456789)',
    'IFCTIMESTAMP(9223372036854775807)',
    '(IFCINTEGER(1234567890123456789),IFCINTEGER(5))',
  ])('%s', (token) => {
    expect(copied(`'Id',$,${token},$`)).toBe(`'Id',$,${token},$`);
  });

  it('never turns the digits into quoted text for a type the writer does not know', () => {
    expect(copied('IFCUNKNOWNTYPE(1234567890123456789)')).not.toContain("'");
  });
});

describe('readFileRecord width (#13610)', () => {
  it('copies a record of 256 attributes and refuses 257, naming the record', async () => {
    const wide = (id: number, width: number) => `#${id}=IFCWALL(${Array(width).fill('$').join(',')});`;
    const step = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wide(1, 256)}\n${wide(2, 257)}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    expect(readFileRecord(store, view, 1)?.attributes).toHaveLength(256);
    expect(() => readFileRecord(store, view, 2)).toThrow('Cannot copy STEP record #2');
  });
});

it('keeps quoted text distinct from references, enums, booleans and omissions in copied records (#14669)', () => {
  const args = "'#12',#12,'.A.',.A.,'*',*,'$',$,('#1','#2'),IFCLABEL('.T.'),IFCBOOLEAN(.T.)";
  expect(copied(args)).toBe(args);
});

it('parses ISO 10303-21 STEP BINARY literals bare, in lists, and typed', () => {
  expect(parseStepAttributeList('"0ff",("0","30","31","23b"),IFCBINARY("0ff")')).toEqual([
    '"0FF"',
    ['"0"', '"30"', '"31"', '"23B"'],
    { typed: { type: 'IFCBINARY', value: '"0FF"' } },
  ]);
  expect(copied('IFCBINARY("0ff")')).toBe('IFCBINARY("0FF")');
  expect(() => parseStepAttributeList('"4FF"')).toThrow('Unreadable STEP token');
  expect(() => parseStepAttributeList('"3A"')).toThrow('Unreadable STEP token');
  expect(() => parseStepAttributeList('"1"')).toThrow('Unreadable STEP token');
  expect(() => parseStepAttributeList('"0FF')).toThrow('Unreadable STEP token');
});
