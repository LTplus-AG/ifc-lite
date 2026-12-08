/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12143: `--out=x.csv` was not `--out` at all. Every reader looks the flag up
 * by its exact token, so the `=` form wrote to stdout, created nothing and
 * exited 0. `main()` now splits `--out=path` into `--out path` first, and only
 * `--out`: a general `--name=value` split would turn `--force=false` on.
 */

import { describe, it, expect } from 'vitest';
import { splitInlineOut } from './output.js';

describe('splitInlineOut (#12143)', () => {
  it('splits --out=path, keeping an = inside the path', () => {
    expect(splitInlineOut(['m.ifc', '--out=a=b.csv'])).toEqual(['m.ifc', '--out', 'a=b.csv']);
  });
  it('turns --out= into an empty path, which the --out check refuses', () => {
    expect(splitInlineOut(['--out='])).toEqual(['--out', '']);
  });
  it('leaves every other --name=value whole, so a boolean written --force=false is not switched on', () => {
    expect(splitInlineOut(['--force=false', '--format=csv', '--output=x'])).toEqual(['--force=false', '--format=csv', '--output=x']);
  });
  it('leaves everything after a bare -- untouched', () => {
    expect(splitInlineOut(['--', '--out=x'])).toEqual(['--', '--out=x']);
  });
});
