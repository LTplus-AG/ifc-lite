/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';

it('reads source and overlay placement references before loading attachment editing', async () => {
  let loadedEditor = false;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (result.url.endsWith('/top-attachment-refresh.ts')) loadedEditor = true;
      return result;
    },
  });
  try {
    const { asRef } = await import('./worldPlacementAxis.js');
    assert.equal(asRef(42), 42);
    assert.equal(asRef('#42'), 42);
    assert.equal(asRef(null), undefined);
    assert.equal(loadedEditor, false, 'reading a placement loaded the attachment editor');

    // Positive control: the real editing entry still reaches the attachment writer.
    const { asExpressIdRef } = await import('../placement-core.js');
    assert.equal(asExpressIdRef('#42'), 42);
    assert.equal(loadedEditor, true);
  } finally {
    hook.deregister();
  }
});
