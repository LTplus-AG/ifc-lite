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
    a.add(...Array.from({ length: 13 }, (_, i) => finding(`a${i}`)));
    b.add(...Array.from({ length: 12 }, (_, i) => finding(`b${i}`)));
    expect([a.size, b.size]).toEqual([13, 12]);
    expect(a.listed()).toEqual([
      ...['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'].map(finding),
      { code: 'more', message: 'and 2 more' },
    ]);
    expect(b.listed()).toEqual([
      ...['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9'].map(finding),
      { code: 'more', message: 'and 2 more' },
    ]);
  });
});
