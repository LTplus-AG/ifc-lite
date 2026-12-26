/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LoadLevel } from '../contract.js';
import { testCard } from '../test-card.js';
import { contextFor } from '../test/from-disk.js';
import { load as city } from './city/index.js';
import { load as site } from './site/index.js';

const levels: [string, LoadLevel, string][] = [['site', site, 'life/site-routes.json'], ['city', city, 'life/steamer.bin']];

for (const [name, load, lastFile] of levels) {
  test(`${name}: a visitor who leaves while it is put on the graphics card leaves nothing there`, async () => {
    const whole = testCard();
    const abort = new AbortController();
    const level = await load(contextFor(whole.renderer, abort.signal));
    assert.ok(whole.done.length > 3 && whole.held().length > 0, 'nothing was put on the card, so this shows nothing');
    level.dispose();
    abort.abort();
    assert.deepEqual(whole.held(), [], 'the level does not free everything itself');

    for (let last = 1; last <= whole.done.length; last += 1) {
      if (whole.done[last - 1].kind === 'clear') continue; // The draw follows in the same breath.
      const leaving = new AbortController();
      const { renderer, held, done } = testCard((_, count) => { if (count === last) leaving.abort(); });
      await assert.rejects(load(contextFor(renderer, leaving.signal)), { name: 'AbortError' });
      assert.equal(done.length, last, `drawn on after step ${last}`);
      assert.deepEqual(held(), [], `something stayed after step ${last}`);
    }
  });

  test(`${name}: a visitor who leaves before that gets nothing on the graphics card`, async () => {
    const leaving = new AbortController();
    const { renderer, held, done } = testCard();
    await assert.rejects(load(contextFor(renderer, leaving.signal, (path) => { if (path === lastFile) leaving.abort(); })), { name: 'AbortError' });
    assert.equal(done.length + held().length, 0);
  });
}
