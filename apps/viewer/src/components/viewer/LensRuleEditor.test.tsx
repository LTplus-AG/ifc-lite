/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { LensRule } from '@ifc-lite/lens';
import { emptyFilterGroup } from '@ifc-lite/rules';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { LensRuleEditor } from './LensRuleEditor';

afterEach(cleanup);

const rule: LensRule = {
  id: 'doors', enabled: true, name: 'Doors', action: 'colorize', color: '#aa2233', groups: [],
  unreadableLegacy: { criteria: null, reason: 'Unknown condition' },
};

it('exposes reorder help on focus and sends keyboard moves from the current lens rule (#13381)', async () => {
  const moves: number[][] = [];
  const ui = render(<LensRuleEditor rule={rule} index={2} onChange={() => {}} onDuplicate={() => {}}
    onRemove={() => {}} onMove={(from, to) => moves.push([from, to])} />);
  const handle = ui.querySelector<HTMLButtonElement>('button[aria-label^="Reorder rule"]')!;
  assert.equal(handle.getAttribute('draggable'), 'true');
  act(() => { handle.focus(); });
  await settle();
  assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Drag to reorder (or arrow keys)');
  press(handle, 'ArrowUp');
  press(handle, 'ArrowDown');
  assert.deepEqual(moves, [[2, 1], [2, 3]]);
});

it('edits a lens rule through its native action select and replaces an unreadable condition explicitly (#13381)', () => {
  const changes: Partial<LensRule>[] = [];
  const actions: string[] = [];
  const ui = render(<LensRuleEditor rule={rule} index={0} onChange={patch => changes.push(patch)}
    onDuplicate={() => actions.push('duplicate')} onRemove={() => actions.push('remove')} />);
  type(ui.querySelector<HTMLInputElement>('input[aria-label="Rule name"]')!, 'Windows');
  type(ui.querySelector<HTMLInputElement>('input[aria-label="Rule color"]')!, '#112233');
  const select = ui.querySelector<HTMLSelectElement>('select[aria-label="Rule action"]')!;
  act(() => {
    select.value = 'hide';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.deepEqual(changes, [{ name: 'Windows' }, { color: '#112233' }, { action: 'hide' }]);
  click(ui.querySelector('[role="alert"] button')!);
  assert.deepEqual(changes[3], { groups: [emptyFilterGroup()], unreadableLegacy: undefined });
  click(ui.querySelector('button[aria-label="Duplicate rule"]')!);
  click(ui.querySelector('button[aria-label="Remove rule"]')!);
  assert.deepEqual(actions, ['duplicate', 'remove']);
});
