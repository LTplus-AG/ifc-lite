/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { createRef } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { PlainButton } from './plain-button.js';

afterEach(cleanup);

it('leaves the surrounding form alone unless it is asked to submit', () => {
  const submits: string[] = [];
  const ui = render(<form onSubmit={(event) => { event.preventDefault(); submits.push('submit'); }}>
    <PlainButton>Row</PlainButton>
    <PlainButton type="submit">Send</PlainButton>
  </form>);
  const [row, send] = ui.querySelectorAll('button');
  click(row);
  assert.deepEqual(submits, []);
  click(send);
  assert.deepEqual(submits, ['submit']);
});

it('keeps its focus ring inside a full-width row and lets the caller override layout', () => {
  const ref = createRef<HTMLButtonElement>();
  const ui = render(<PlainButton ref={ref} row className="w-40 text-2xs text-muted-foreground">Row</PlainButton>);
  const button = ui.querySelector('button')!;
  assert.equal(ref.current, button);
  for (const name of ['focus-visible:ring-1', 'focus-visible:ring-inset', 'text-left', 'w-40', 'text-2xs', 'text-muted-foreground']) {
    assert.ok(button.classList.contains(name), name);
  }
  assert.ok(!button.classList.contains('w-full'), 'the caller width wins');
});

it('can still be hovered while disabled, so its title is readable', () => {
  const button = render(<PlainButton disabled title="Why not">Row</PlainButton>).querySelector('button')!;
  assert.ok(button.disabled);
  assert.ok(![...button.classList].some((name) => name.includes('pointer-events-none')));
});
