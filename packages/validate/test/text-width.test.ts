/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { conformsText } from '../src/runtime/value-types.js';

describe('EXPRESS text widths (#14268)', () => {
  it('rejects oversized values without materializing the string as an array', () => {
    const text = '😀'.repeat(10_000);
    const from = vi.spyOn(Array, 'from');
    try {
      const valid = conformsText('STRING', text, 22, true);
      const copied = from.mock.calls.some(([input]) => input === text);
      expect(valid).toBe(false);
      expect(copied).toBe(false);
    } finally {
      from.mockRestore();
    }
  });

  it('counts Unicode code points for fixed and maximum string widths', () => {
    expect(conformsText('STRING', 'A😀B', 3, true)).toBe(true);
    expect(conformsText('STRING', 'A😀B', 2)).toBe(false);
    expect(conformsText('STRING', '😀', 2, true)).toBe(false);
    expect(conformsText('STRING', '', 0, true)).toBe(true);
  });

  it('counts unpaired surrogates individually', () => {
    expect(conformsText('STRING', '\ud800A\udc00', 3, true)).toBe(true);
    expect(conformsText('STRING', '\ud800\ud800\udc00', 2, true)).toBe(true);
    expect(conformsText('STRING', '\udc00', 0)).toBe(false);
  });

  it('retains binary validation and bit widths', () => {
    expect(conformsText('BINARY', '17', 3, true)).toBe(true);
    expect(conformsText('BINARY', '17', 2)).toBe(false);
    expect(conformsText('BINARY', '4F')).toBe(false);
  });
});
