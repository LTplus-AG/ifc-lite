/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resetFeaturesForTest } from '@/lib/features';
import { installFakeWorker } from '@/test/race';
import { readStreetscapePlan } from './streetscapeContextClient';

test('with third-party services switched off the site plan asks nobody', async t => {
  const install = installFakeWorker();
  t.after(() => { install.restore(); resetFeaturesForTest(); });
  const fetched = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const box = [4.8835, 52.3695, 4.8865, 52.3713] as [number, number, number, number];
  resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
  await assert.rejects(readStreetscapePlan({ bounds: box, sources: [], fallback: { bounds: box } }, new AbortController().signal), /disabled by privacy settings/);
  assert.equal(install.workers.length, 0);
  assert.equal(fetched.mock.callCount(), 0);
});
