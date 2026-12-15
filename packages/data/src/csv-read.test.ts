/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
// Through the package entry point, so the revert oracle can still load this file (#13761).
import * as data from './index.js';

describe('parseCsvText unclosed quote (#13761)', () => {
  it('reads the rest of the text into the cell by default, as before', () => {
    expect(data.parseCsvText('H,N\nx,"oops\ny,ok').rows.map((row) => row.fields)).toEqual([['x', 'oops\ny,ok']]);
    expect(data.parseCsvText('H\nx\n"').rows.map((row) => row.fields)).toEqual([['x']]);
    expect(data.parseCsvText('"')).toEqual({ header: [], rows: [] });
  });

  it("throws when the caller opts into 'error'", () => {
    expect(() => data.parseCsvText('H,N\nx,"oops\ny,ok', { unclosedQuote: 'error' })).toThrow(/unclosed/i);
  });

  it('always throws in strict mode', () => {
    expect(() => data.parseCsvText('H,N\nx,"oops', { strict: true })).toThrow(/unclosed/i);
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

describe('parseCsvText scaling (#13761)', () => {
  it('never re-scans a growing cell to decide whether a quote opens it', () => {
    const trim = vi.spyOn(String.prototype, 'trim');
    try {
      const { rows } = data.parseCsvText(`H\n${'a"'.repeat(5000)}`);

      expect(rows[0].fields[0]).toHaveLength(10_000);
      expect(trim.mock.calls.length).toBeLessThan(10);
    } finally {
      trim.mockRestore();
    }
  });
});

describe('parseCsvText blank lines (#13761)', () => {
  it('skips blank lines before the header and keeps a blank last line only when asked', () => {
    const text = '\n \nH\nx\n\n';

    expect(data.parseCsvText(text, { skipLeadingBlankLines: true, keepBlankLastLine: true })).toMatchObject({
      header: ['H'],
      rows: [{ fields: ['x'] }, { fields: [''] }],
    });
    expect(data.parseCsvText(text).header).toEqual(['']);
    expect(data.parseCsvText('H\nx\n\n').rows.map((row) => row.fields)).toEqual([['x']]);
  });
});
