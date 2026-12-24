/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { decodeXstringXml } from './xlsx-xml-entities.js';
import { escapeXlsxCellText } from './xlsx-text-escape.js';

describe('escapeXlsxCellText', () => {
  it('writes text that a workbook reader gives back unchanged', () => {
    for (const text of ['a_x0041_b', '_x0041_x0042_', '_x005F_x0041_', '_xDEAD_', '__xab12__', 'plain_text', '_x41_']) {
      expect(decodeXstringXml(escapeXlsxCellText(text))).toBe(text);
    }
    expect(escapeXlsxCellText('a_x0041_b')).toBe('a_x005F_x0041_b');
    // A writer that stores the carriage return as `_x000D_` closes the escape with its underscore.
    expect(decodeXstringXml(escapeXlsxCellText('_x0041\r').replace('\r', '_x000D_'))).toBe('_x0041\r');
    expect(escapeXlsxCellText('plain_x')).toBe('plain_x');
  });
});
