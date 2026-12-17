/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';
import { cleanup, click, press, render, type } from '@/test/render.js';
import { ClashGroupHeader, ClashGroupingCheckbox, RemoveFromClashGroupButton } from './ClashManualGroupControls.js';
import { ClashManualGroupDialog } from './ClashManualGroupDialog.js';

afterEach(cleanup);

it('routes group actions separately from collapse and blocks duplicate BCF creation (#13381)', () => {
  const calls: string[] = [];
  const ui = render(<ClashGroupHeader
    sectionKey="section" manualGroupId="group" label="North" count={3} collapsed creatingTopic
    onToggle={key => calls.push(key)}
    onFocus={id => calls.push('focus ' + id)}
    onAddToGroup={id => calls.push('add ' + id)}
    onCreateBcf={id => calls.push('topic ' + id)}
    onRename={(id, name) => calls.push(id + ' ' + name)}
    onRemove={id => calls.push('remove ' + id)}
  />);
  const toggle = ui.querySelector('button[aria-expanded="false"]');
  assert.ok(toggle);
  click(toggle);
  for (const title of ['Focus', 'Add', 'Create', 'Rename', 'Ungroup']) {
    const action = ui.querySelector<HTMLButtonElement>(`button[title^="${title}"]`);
    assert.ok(action);
    assert.equal(action.getAttribute('aria-label'), action.title);
    assert.equal(action.disabled, title === 'Create');
    action.click();
  }
  assert.deepEqual(calls, ['section', 'focus group', 'add group', 'group North', 'remove group']);
});

it('toggles a clash once per Space press and removes a member without changing selection (#13381)', () => {
  let removed = 0;
  function Row() {
    const [checked, setChecked] = useState(false);
    return <>
      <ClashGroupingCheckbox checked={checked} onChange={setChecked} clash={{
        id: 'pair', rule: 'hard-clash', status: 'hard', distance: -0.05, severity: 'major',
        point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] },
        a: { key: 'a', ref: 1, model: 'm', tag: 'IfcWall', name: 'Wall' },
        b: { key: 'b', ref: 2, model: 'm', tag: 'IfcColumn' },
      }} />
      <RemoveFromClashGroupButton onClick={() => { removed++; }} />
    </>;
  }
  const ui = render(<Row />);
  const box = ui.querySelector('input');
  assert.ok(box);
  press(box, ' ');
  assert.equal(box.checked, true);
  press(box, ' ', { repeat: true });
  assert.equal(box.checked, true);
  click(ui.querySelector('button')!);
  assert.equal(removed, 1);
  assert.equal(box.checked, true);
  click(ui.querySelector('label')!);
  assert.equal(box.checked, false);
});

it('rejects blank group names and submits a trimmed rename on Enter (#13381)', () => {
  const events: (string | boolean)[] = [];
  render(<ClashManualGroupDialog open initialName="North" mode="rename" memberCount={3}
    onSubmit={name => { events.push(name); return true; }} onOpenChange={open => events.push(open)} />);
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] label input');
  assert.ok(field);
  assert.equal(field.value, 'North');
  assert.equal(field.maxLength, 100);
  type(field, '  ');
  press(field, 'Enter');
  assert.deepEqual(events, []);
  type(field, ' South ');
  press(field, 'Enter');
  assert.deepEqual(events, ['South', false]);
});
