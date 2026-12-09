/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { resolveCsvDelimiter } from './csv-separator.js';

describe('resolveCsvDelimiter', () => {
  it('defaults to a comma and keeps a single character as given', () => {
    expect(resolveCsvDelimiter(undefined)).toBe(',');
    expect(resolveCsvDelimiter(';')).toBe(';');
    expect(resolveCsvDelimiter('|')).toBe('|');
    expect(resolveCsvDelimiter('\t')).toBe('\t');
  });

  it('reads backslash-t (what a shell passes for \'\\t\') as TAB', () => {
    expect(resolveCsvDelimiter('\\t')).toBe('\t');
  });

  it.each([[''], ['||'], ['tab'], ['\\n'], ['"'], ['\n'], ['\r']])(
    'refuses %j: not one character a reader can split on',
    (raw) => {
      expect(() => resolveCsvDelimiter(raw)).toThrow(/Invalid CSV separator/);
    },
  );
});
