/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewerHostConfig } from '../../vite-plugins/viewer-host-config';

type Hook = (this: unknown, options: { input?: unknown }) => { input?: unknown } | null;

function setup(env: Record<string, string>) {
  const [preload, config] = viewerHostConfig();
  (config.configResolved as (c: unknown) => void)({ base: '/', root: '/repo/apps/viewer', logger: undefined, env });
  return (input: unknown) => (preload.options as Hook).call({}, { input });
}

test('the hosted build adds the viewer as a build input so its startup graph is tagged $initial (#13220)', () => {
  const options = setup({ VITE_VIEWER_CONFIG_URL: 'https://example.invalid/config.json' });
  assert.deepEqual(options({ main: '/repo/apps/viewer/index.html' })?.input, {
    main: '/repo/apps/viewer/index.html',
    viewer: '/repo/apps/viewer/src/bootstrap.tsx',
  });
  assert.throws(() => options('/repo/apps/viewer/index.html'), /expected named build inputs/);
});

test('the stock build leaves the build inputs alone (#13220)', () => {
  assert.equal(setup({})({ main: '/repo/apps/viewer/index.html' }), null);
});
