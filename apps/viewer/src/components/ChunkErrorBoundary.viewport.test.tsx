/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, lazy, Suspense } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { resolve } from '@/i18n/registry';
import { __resetStaleDeploymentForTests, reportStaleDeployment } from '@/lib/stale-deployment';
import { ChunkErrorBoundary } from './ChunkErrorBoundary.js';

afterEach(cleanup);

it('keeps the shell usable and offers reload when the 3D view chunk fails on an old version (#13687)', async t => {
  t.after(__resetStaleDeploymentForTests);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const reload = t.mock.method(window.location, 'reload', () => {});
  let fail!: (reason: Error) => void;
  const View = lazy(() => new Promise<{ default: () => null }>((_, reject) => { fail = reject; }));
  let opens = 0;
  const ui = render(<>
    <button onClick={() => { opens++; }}>Open</button>
    <ChunkErrorBoundary label="3D view">
      <Suspense fallback={null}><View /></Suspense>
    </ChunkErrorBoundary>
  </>);
  const open = ui.querySelector('button');
  assert.ok(open);
  await act(async () => {
    fail(new TypeError('Failed to fetch dynamically imported module'));
  });
  assert.equal(ui.querySelector('[role=alert] button'), null, 'no advice to reload before a newer version is known (#14702)');
  assert.ok(ui.querySelector('[role=alert]')?.textContent?.includes(resolve('viewerShell.missingFile.message')));
  act(() => reportStaleDeployment());
  const alert = ui.querySelector('[role=alert]');
  assert.ok(alert);
  assert.match(alert.textContent ?? '', /3D View could not be loaded/);
  assert.equal(ui.querySelector('button'), open);
  click(open);
  assert.equal(opens, 1);
  const retry = alert.querySelector('button');
  assert.equal(retry?.textContent, 'Reload');
  assert.ok(retry);
  assert.equal(reload.mock.callCount(), 0);
  click(retry);
  assert.equal(reload.mock.callCount(), 1);
});
