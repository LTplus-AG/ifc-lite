/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { posthog } from '@/lib/analytics';
import { cleanup, render } from '@/test/render.js';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';

afterEach(cleanup);

function Throws(): never {
  throw new TypeError('Failed to fetch dynamically imported module: https://viewer.example/assets/ViewTab.js');
}

it('keeps the ribbon View tab fallback on one row so its reload control fits the 48px band', ({ mock }) => {
  mock.method(posthog, 'captureException', () => undefined);
  mock.method(console, 'error', () => undefined);
  const container = render(
    <div className="h-12 overflow-y-hidden">
      <ChunkErrorBoundary label="View tab" layout="inline"><Throws /></ChunkErrorBoundary>
    </div>,
  );
  const alert = container.querySelector<HTMLElement>('[role="alert"]');
  assert.ok(alert, 'the fallback renders');
  assert.doesNotMatch(alert.className, /min-h-|flex-col/, 'an inline fallback must not stack or demand more height than the band');
  assert.match(alert.className, /h-full/);
  assert.equal(alert.querySelector('button')?.textContent, 'Reload');
  assert.match(alert.textContent ?? '', /View/);
});

it('keeps the stacked fallback by default', ({ mock }) => {
  mock.method(posthog, 'captureException', () => undefined);
  mock.method(console, 'error', () => undefined);
  const container = render(<ChunkErrorBoundary label="View tab"><Throws /></ChunkErrorBoundary>);
  assert.match(container.querySelector<HTMLElement>('[role="alert"]')?.className ?? '', /min-h-\[160px\]/);
});
