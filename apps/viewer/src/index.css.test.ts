/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The closed-state chevron rule in `index.css` must use a descendant
 * selector (#13046): EntityPositionSection wraps the ChevronDown icon in
 * a <span>, so the direct-child selector never matched and the chevron
 * did not rotate when the section collapsed.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, 'index.css'), 'utf-8');

describe('inspector chevron closed-state selector (#13046)', () => {
  it('uses a descendant selector so the rotation reaches the wrapped icon', () => {
    assert.match(
      CSS,
      /\[data-state="closed"\]\s+\.inspector-chevron\s*\{[^}]*transform:\s*rotate\(-90deg\)/,
    );
  });

  it('does not use a direct-child selector that misses the wrapper span', () => {
    assert.doesNotMatch(CSS, /\[data-state="closed"\]\s*>\s*\.inspector-chevron/);
  });
});
