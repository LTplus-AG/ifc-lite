/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The shared settings-section heading (#13381). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible.js';
import { CollapsibleSectionHeader } from './CollapsibleSectionHeader.js';

afterEach(cleanup);

it('opens and closes its section, says which, and does not submit a host form', () => {
  let submitted = 0;
  const ui = render(<form onSubmit={(event) => { event.preventDefault(); submitted++; }}>
    <Collapsible><CollapsibleSectionHeader title="Templates" meta={0} /><CollapsibleContent>Body</CollapsibleContent></Collapsible>
  </form>);
  const header = ui.querySelector('button')!;
  assert.equal(header.textContent, 'Templates0');
  assert.equal(header.getAttribute('aria-expanded'), 'false');
  click(header);
  assert.equal(header.getAttribute('aria-expanded'), 'true');
  assert.match(ui.textContent!, /Body/);
  click(header);
  assert.doesNotMatch(ui.textContent!, /Body/);
  assert.equal(submitted, 0);
});
