/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** "Edit" in the properties marks what can be changed; changing never needs it. */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { AttributeEditorField } from './properties/AttributeEditorField.js';
import { EditMarksButton, EditMarksContext } from './properties/EditMarks.js';

function Row() {
  const [shown, setShown] = useState(false);
  return (
    <EditMarksContext.Provider value={{ shown, toggle: () => setShown((on) => !on) }}>
      <EditMarksButton />
      <AttributeEditorField modelId="m" entityId={1} attrName="Name" currentValue="Wall A" />
    </EditMarksContext.Provider>
  );
}
const edit = (host: HTMLElement) => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!;
const pencil = (host: HTMLElement) => host.querySelector('button[aria-label]')!;
afterEach(cleanup);

describe('Edit marks in the properties', () => {
  it('a worded switch shows the pencils, and hides them again', () => {
    const host = render(<Row />);
    assert.equal(edit(host).getAttribute('aria-pressed'), 'false');
    assert.ok(pencil(host).classList.contains('opacity-0'));
    assert.ok(pencil(host).classList.contains('focus-visible:opacity-100'), 'the keyboard still finds the pencil');
    click(edit(host));
    assert.equal(edit(host).getAttribute('aria-pressed'), 'true');
    assert.ok(!pencil(host).classList.contains('opacity-0'));
    click(edit(host));
    assert.ok(pencil(host).classList.contains('opacity-0'));
  });

  it('a click on the value edits it without the switch', () => {
    const host = render(<Row />);
    click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Wall A')!);
    assert.equal(host.querySelector('input')?.value, 'Wall A');
  });
});
