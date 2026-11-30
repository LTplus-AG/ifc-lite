/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12143: `--out=x.csv` was not `--out` at all. Every reader looks a flag up by
 * its exact token, so the `=` form wrote to stdout, created nothing and exited
 * 0. `main()` now splits `--name=value` into `--name value` first.
 *
 * A NAMESPACE import: `splitInlineFlagValues` is new, and a named import of a
 * missing export would fail the file at load rather than at the assertions.
 */

import { describe, it, expect } from 'vitest';
import * as output from './output.js';

const split = (args: string[]): string[] | undefined => output.splitInlineFlagValues?.(args);

describe('splitInlineFlagValues (#12143)', () => {
  it('splits a long flag written as --name=value', () => {
    expect(split(['m.ifc', '--out=x.csv', '--format=csv'])).toEqual(['m.ifc', '--out', 'x.csv', '--format', 'csv']);
  });
  it('keeps an = inside the value', () => {
    expect(split(['--where=Name=Wall'])).toEqual(['--where', 'Name=Wall']);
  });
  it('turns --out= into an empty value, which the --out check refuses', () => {
    expect(split(['--out='])).toEqual(['--out', '']);
  });
  it('leaves values, short flags and everything after a bare -- untouched', () => {
    expect(split(['--set', 'Pset.Prop=1', '-o=x', '--', '--port=9'])).toEqual(['--set', 'Pset.Prop=1', '-o=x', '--', '--port=9']);
  });
});
