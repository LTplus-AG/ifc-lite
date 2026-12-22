/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { serializeStepValue } from '@ifc-lite/export/step-records';
import { parseStepAttributeList } from './step-record-attrs.js';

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
