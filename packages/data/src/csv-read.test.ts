/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
// Through the package entry point, so the revert oracle can still load this file (#13761).
import * as data from './index.js';

describe('parseCsvText unclosed quote (#13761)', () => {
  it('reads the rest of the text into the cell by default, as before', () => {
    expect(data.parseCsvText('H,N\nx,"oops\ny,ok').rows.map((row) => row.fields)).toEqual([['x', 'oops\ny,ok']]);
  });

  it("throws when the caller opts into 'error'", () => {
    expect(() => data.parseCsvText('H,N\nx,"oops\ny,ok', ',', false, 'error')).toThrow(/unclosed/i);
  });

  it('always throws in strict mode', () => {
    expect(() => data.parseCsvText('H,N\nx,"oops', ',', true)).toThrow(/unclosed/i);
  });
});

describe('parseCsvText quoted empty final record (#13761)', () => {
  it('keeps an explicitly quoted empty last record, with or without a final newline', () => {
    expect(data.parseCsvText('H\nx\n""').rows.map((row) => row.fields)).toEqual([['x'], ['']]);
    expect(data.parseCsvText('H\nx\n""\n').rows.map((row) => row.fields)).toEqual([['x'], ['']]);
  });

  it('still drops the blank line a final newline leaves', () => {
    expect(data.parseCsvText('H\nx\n').rows.map((row) => row.fields)).toEqual([['x']]);
  });
});
