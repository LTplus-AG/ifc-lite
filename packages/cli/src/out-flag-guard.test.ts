/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12143: an `--out` that cannot be what the user meant has to be refused before any
 * handler runs. Each case below exited 0 and did something else:
 *
 *   export m.ifc --format csv --out --type IfcWall   wrote a file named `--type`
 *   export m.ifc --format csv --out                  wrote to stdout
 *   create wall --out a.ifc --out b.ifc              silently wrote a.ifc only
 */

import { describe, it, expect } from 'vitest';
import { checkOutFlag as check, takesOut } from './out-flag-commands.js';

const model = 'm.ifc';

describe('checkOutFlag accepts what is well formed', () => {
  it('no --out', () => expect(check([model, '--format', 'csv'])).toBeNull());
  it('a distinct output path', () => expect(check([model, '--out', 'o.csv'])).toBeNull());
  it('an output named like another flag\'s value', () => expect(check([model, '--format', 'csv', '--out', 'csv'])).toBeNull());
  it('an output path before the input', () => expect(check(['--out', 'o.csv', model])).toBeNull());
});

describe('checkOutFlag refuses an --out that is not a path', () => {
  it('a following flag is not swallowed as the path', () => {
    expect(check([model, '--format', 'csv', '--out', '--type', 'IfcWall'])).toMatch(/followed by --type/);
  });
  it('a following short flag is not swallowed as the path either', () => {
    expect(check([model, '--format', 'csv', '--out', '-x'])).toMatch(/followed by -x/);
  });
  it('an empty --out, such as an unset shell variable', () => {
    expect(check([model, '--format', 'csv', '--out', ''])).toMatch(/empty/);
  });
  it('a trailing --out', () => {
    expect(check([model, '--format', 'csv', '--out'])).toMatch(/last argument/);
  });
  it('a repeated --out', () => {
    expect(check(['wall', '--out', 'a.ifc', '--out', 'b.ifc'])).toMatch(/2 times/);
  });
});

describe('takesOut', () => {
  it('allows --out for ext keygen but not ext verify (#12143)', () => {
    expect(takesOut('ext', ['keygen', '--out', 'k'])).toBe(true);
    expect(takesOut('ext', ['verify', 'b.iflx'])).toBe(false);
  });
  it('treats a command named like an Object.prototype member as an ordinary unknown command', () => {
    for (const command of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(takesOut(command, ['x'])).toBe(false);
    }
  });
});
