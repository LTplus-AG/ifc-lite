/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StoreySummary } from '@ifc-lite/create';
import { registerKeyboardBinding } from '@/lib/commands/dispatcher';
import { cleanup, press, render } from '@/test/render.js';
import { StoreyDeletePanel } from './StoreyDeletePanel.js';

const storey = (expressId: number, Name: string, elevation: number): StoreySummary =>
  ({ expressId, GlobalId: `guid-${expressId}`, Name, elevation, height: 3, elementCount: 2 });

afterEach(cleanup);

function mount() {
  let cancelled = 0;
  const ui = render(
    <StoreyDeletePanel row={storey(2, 'First', 3)} others={[storey(3, 'Second', 6), storey(1, 'Ground', 0)]}
      defaultTargetId={1} error={null} onMove={() => {}} onDeleteContents={() => {}} onCancel={() => { cancelled += 1; }} />,
  );
  const trigger = ui.querySelector<HTMLButtonElement>('button[role="combobox"]');
  assert.ok(trigger, 'the Move to select is shown');
  act(() => trigger.focus());
  return { trigger, cancelled: () => cancelled };
}

describe('StoreyDeletePanel keyboard', () => {
  it('opens the Move to list with ArrowDown', () => {
    const { trigger } = mount();
    press(trigger, 'ArrowDown');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'ArrowDown opens the list');
    assert.equal(document.querySelectorAll('[role="option"]').length, 2);
  });

  it('picks a storey by typing its name', () => {
    const { trigger } = mount();
    assert.match(trigger.textContent ?? '', /Ground/);
    press(trigger, 's');
    assert.match(trigger.textContent ?? '', /Second/, 'typing selects the matching storey');
  });

  it('keeps its keys from the workspace shortcuts, and Escape cancels once', () => {
    const ran: string[] = [];
    const seen: string[] = [];
    const listen = (event: KeyboardEvent) => { seen.push(event.key); };
    const off = ['h', 'escape'].map((key) => registerKeyboardBinding({
      id: `test.${key}`, when: 'global', keys: [{ key }], layer: 'global', run: () => { ran.push(key); },
    }));
    window.addEventListener('keydown', listen);
    try {
      press(document.body, 'h');
      assert.deepEqual(ran, ['h'], 'the shortcut is live outside the panel');
      const { trigger, cancelled } = mount();
      press(trigger, 'h');
      press(trigger, 'Escape');
      assert.equal(cancelled(), 1);
      assert.deepEqual(ran, ['h'], 'no workspace shortcut ran from the panel');
      assert.deepEqual(seen, ['h'], 'window never saw the panel keys');
    } finally {
      window.removeEventListener('keydown', listen);
      off.forEach((remove) => remove());
    }
  });
});
