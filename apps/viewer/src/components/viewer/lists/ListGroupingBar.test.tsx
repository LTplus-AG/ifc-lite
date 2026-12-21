/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The grouping bar's icon actions have names and never submit a host form (#13381). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { ListGroupingBar } from './ListGroupingBar.js';

afterEach(cleanup);

it('names every icon action and runs it without submitting a host form', () => {
  const calls: string[] = [];
  const ui = render(<form onSubmit={(event) => { event.preventDefault(); calls.push('submit'); }}>
    <ListGroupingBar groups={[{ id: 'level', label: 'Level' }]} sums={[]} groupCount={2} count={5} allExpanded={false}
      onRemoveGroup={(id) => calls.push(`remove ${id}`)} onRemoveSum={() => {}} onToggleExpandAll={() => calls.push('expand')}
      onViewChange={(view) => calls.push(view)} />
  </form>);
  const buttons = [...ui.querySelectorAll('button')];
  assert.equal(buttons.length, 3);
  assert.ok(buttons.every((button) => button.getAttribute('aria-label')), 'every icon has a name');
  for (const button of buttons) click(button);
  assert.deepEqual(calls, ['schedule', 'expand', 'remove level']);
});
