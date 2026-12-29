/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { Findings } from './findings.js';

describe('findings of the ETIM importer (LTplus-AG/ifcx-param#94)', () => {
  it('stops at the limit of the whole import, and keeps the first ten findings of each product', () => {
    const budget = { left: 11 };
    const [a, b] = [new Findings(budget), new Findings(budget)];
    const finding = (message: string) => ({ code: 'x', message });
    const many = (n: number) => Array.from({ length: n }, (_, i) => finding(String(i)));
    a.add(...many(13));
    b.add(...many(12));
    expect([a.size, a.listed().length, a.listed().at(-1)!.message]).toEqual([13, 12, 'and 2 more']);
    expect([b.size, b.listed().length, b.listed().at(-1)!.message]).toEqual([12, 11, 'and 2 more']);
  });
});
