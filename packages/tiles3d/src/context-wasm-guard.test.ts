/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skipWithoutContextWasm } from '../test/context-wasm.js';

describe('context WASM test guard (#14445)', () => {
  const present = fileURLToPath(import.meta.url);
  const missing = `${present}.missing`;

  afterEach(() => { vi.unstubAllEnvs(); });

  it('runs the tests whenever the file is there', () => {
    expect(skipWithoutContextWasm(present, undefined)).toBe(false);
    expect(skipWithoutContextWasm(present, '1')).toBe(false);
  });

  it('skips a missing file only when the variable is 1, and otherwise names the variable', () => {
    expect(skipWithoutContextWasm(missing, '1')).toBe(true);
    // Set the variable itself: an `undefined` argument would read the one this run inherited.
    for (const value of [undefined, '', '0', 'true']) {
      vi.stubEnv('IFC_LITE_ALLOW_MISSING_CONTEXT_WASM', value);
      expect(() => skipWithoutContextWasm(missing)).toThrow(/not built.*IFC_LITE_ALLOW_MISSING_CONTEXT_WASM=1/);
    }
  });
});
