/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A notice that stays until someone closes it, such as an export warning, can be read and closed (#15116). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { cleanup, render } from '@/test/render.js';
import { toastExportWarnings } from '@/components/viewer/export-step-result';
import { resolve } from '@/i18n/registry';
import { Toaster, toast } from './toast.js';
import { dismiss, getToasts } from './toast-store.js';

const WARNING = 'The unit "SPAN" of Qto_Own.Courses is left out.';
const warn = (text: string) => toastExportWarnings([text], resolve as Parameters<typeof toastExportWarnings>[1]);
const messages = () => getToasts().map(item => item.message);

afterEach(() => {
  act(() => { for (const { id } of getToasts()) dismiss(id); });
  cleanup();
});

it('newer passing notices do not push an export warning out', () => {
  warn(WARNING);
  for (const text of ['one', 'two', 'three', 'four']) toast.info(text);
  toast.success('saved');
  assert.equal(getToasts().length, 3);
  assert.ok(messages()[0].includes(WARNING), messages().join(' | '));
  assert.deepEqual(messages().slice(1), ['four', 'saved']);
});

it('a notice with a button still makes room for an export warning', () => {
  toast.info('open it', { label: 'Open', onClick: () => {} });
  warn(WARNING);
  toast.error('failed');
  toast.info('done');
  assert.ok(messages().some(text => text.includes(WARNING)), messages().join(' | '));
  assert.ok(!messages().includes('open it'));
});

it('the text of a very long warning scrolls beside its close button', () => {
  const root = render(<Toaster />);
  act(() => warn('Pset_'.repeat(2000)));
  const row = root.querySelector('[data-toast-seq]');
  const text = [...row?.querySelectorAll('span') ?? []].find(part => part.textContent?.includes('Pset_Pset_'));
  assert.ok(text);
  assert.ok(text.classList.contains('overflow-y-auto') && [...text.classList].some(name => name.startsWith('max-h-')), text.className);
  const close = row?.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('viewerShell.toast.dismiss')}"]`);
  assert.ok(close && !text.contains(close));
  act(() => close.click());
  assert.deepEqual(messages(), []);
});
