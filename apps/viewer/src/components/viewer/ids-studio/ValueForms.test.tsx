/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, useState } from 'react';
import { emptyForm } from '@/lib/ids-studio/value-model';
import { blur, cleanup, click, press, render, type } from '@/test/render.js';
import { OneOfForm, RangeForm } from './ValueForms';

afterEach(cleanup);

it('edits each range boundary independently and splits the typed unit on blur (#13381)', () => {
  function Range() {
    const [form, setForm] = useState(emptyForm('range'));
    return <RangeForm form={form} onChange={setForm} />;
  }
  const ui = render(<Range />);
  const [min, max] = ui.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]');
  const [lower, upper] = ui.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  type(max, '3500');
  type(min, '2400 mm');
  blur(min);
  assert.equal(min.value, '2400');
  assert.equal(max.value, '3500');
  assert.equal(ui.querySelector<HTMLInputElement>('input[list]')?.value, 'mm');
  press(lower, ' ');
  assert.equal(lower.checked, false);
  press(lower, ' ', { repeat: true });
  assert.equal(lower.checked, false);
  assert.equal(upper.checked, true);
  click(upper);
  assert.equal(upper.checked, false);
});

it('adds, pastes and removes distinct enumeration values without submitting (#13381)', () => {
  let submissions = 0;
  function Enumeration() {
    const [form, setForm] = useState(emptyForm('oneOf'));
    return <form onSubmit={(event) => { event.preventDefault(); submissions++; }}>
      <OneOfForm form={form} onChange={setForm} />
    </form>;
  }
  const ui = render(<Enumeration />);
  const entry = ui.querySelector('input')!;
  type(entry, ' Wall ');
  press(entry, 'Enter');
  assert.equal(entry.value, '');
  const paste = ui.querySelector('button[aria-expanded]')!;
  click(paste);
  assert.equal(paste.getAttribute('aria-expanded'), 'true');
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'Wall\nDoor\tDoor;Slab' } });
  act(() => { ui.querySelector('textarea')!.dispatchEvent(event); });
  assert.equal(event.defaultPrevented, true);
  assert.equal(paste.getAttribute('aria-expanded'), 'false');
  const chips = () => [...ui.querySelectorAll('li')].map((item) => item.textContent);
  assert.deepEqual(chips(), ['Wall', 'Door', 'Slab']);
  click(ui.querySelector('li button[aria-label*="Door"]')!);
  assert.deepEqual(chips(), ['Wall', 'Slab']);
  assert.equal(submissions, 0);
});
