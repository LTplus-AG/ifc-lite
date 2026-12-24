/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: a model opened again from the browser's stored copy whose shapes cannot be read. The dialog
 * says so and names the model; that text must not reach error tracking, which never gets model names.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, it, mock } from 'node:test';
import { posthog } from '@/lib/analytics';
import { advance, cleanup, click, render } from '@/test/render';
import { disk, firstOpening, installBrowser, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { GLBExportDialog } from './GLBExportDialog';

before(installBrowser);
after(restoreBrowser);
afterEach(() => { cleanup(); mock.restoreAll(); });

it('#14770 says that shapes could not be read, writes no file and keeps the model name out of telemetry', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  const sent: unknown[] = [];
  mock.method(posthog, 'capture', (...args: unknown[]) => { sent.push(args); });
  mock.method(posthog, 'captureException', (error: Error, ...rest: unknown[]) => { sent.push([error.message, ...rest]); });
  const files = mock.method(URL, 'createObjectURL', () => 'blob:none');

  const button = (label: string) => {
    const found = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    assert.ok(found, `no button labelled "${label}"`);
    return found;
  };
  render(<GLBExportDialog surface="ribbon" />);
  click(button('Export GLB'));
  await advance(1);
  click(button('Export'));
  for (let i = 0; i < 50 && !/could not be read/.test(document.body.textContent ?? ''); i++) await advance(20);

  assert.match(document.body.textContent ?? '', /Some shapes of “house” could not be read/);
  assert.equal(files.mock.callCount(), 0);
  assert.ok(sent.length > 0, 'the failed export is still counted');
  assert.doesNotMatch(JSON.stringify(sent), /house/);
});
