/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render, waitFor } from '@/test/render';
import { resetFeaturesForTest } from '@/lib/features';
import { ViewportWelcomeCard } from '../ViewportWelcomeCard';
import { FederationSetupControlsHost } from '../FederationSetupControlsHost';

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
});

function welcome() {
  return render(<>
    <ViewportWelcomeCard webgpu={{ supported: true, checking: false }} recentFiles={[]}
      onOpenClick={() => assert.fail('expected a setup picker')}
      onStartBlank={() => assert.fail('expected a setup picker')}
      loadFile={async () => assert.fail('review must precede any load')} />
    <FederationSetupControlsHost />
  </>);
}

function selectFiles(input: HTMLInputElement, files: File[]) {
  act(() => {
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function button(label: string) {
  return Array.from(document.querySelectorAll('button')).find(el => el.textContent === label);
}

it('keeps the saved setup available after cancelling or choosing the wrong source files', async () => {
  const ui = welcome();
  const open = button('Reopen federation setup');
  const setup = ui.querySelector<HTMLInputElement>('input[accept=".json,application/json"]');
  assert.ok(open && setup);
  let picked = false;
  setup.onclick = () => { picked = true; };
  click(open);
  assert.ok(picked);
  const slots = ['Architecture.ifc', 'Services.ifc'].map(name => ({
    name, fileSize: 3, fingerprintHex: null, visible: true, collapsed: false, anchor: false,
  }));
  selectFiles(setup, [new File([JSON.stringify({ formatVersion: 1, slots })], 'job.federation.json')]);
  await waitFor(() => !!button('Choose source files'), 'the setup lists expected model files');
  const dialog = document.querySelector('[role="dialog"]');
  const sources = ui.querySelector<HTMLInputElement>('input[type="file"][multiple]');
  const choose = button('Choose source files');
  assert.ok(sources && choose && dialog);
  assert.match(dialog.textContent ?? '', /Architecture\.ifc.*Services\.ifc/);
  let opens = 0;
  sources.onclick = () => { opens++; };
  click(choose);
  selectFiles(sources, []);
  click(choose);
  assert.equal(opens, 2);
  selectFiles(sources, [new File(['abc'], 'Unrelated.ifc')]);
  await waitFor(() => !!button('Restore federation')?.disabled, 'no matches cannot restore');
  const retry = button('Choose source files');
  assert.ok(retry);
  click(retry);
  selectFiles(sources, slots.map(slot => new File(['abc'], slot.name)));
  await waitFor(() => button('Restore federation')?.disabled === false, 'same setup can be matched again');
  assert.doesNotMatch(dialog.textContent ?? '', /Missing/);
  const cancel = button('Cancel');
  assert.ok(cancel);
  click(cancel);
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

it('hides the setup picker when the host switches federation setup off', () => {
  resetFeaturesForTest({ default: 'all', disable: ['files.federation-setup'] });
  welcome();
  assert.equal(button('Reopen federation setup'), undefined);
});
