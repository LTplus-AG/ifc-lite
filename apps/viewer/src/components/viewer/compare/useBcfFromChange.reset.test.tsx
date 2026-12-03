/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: focusing another change closes the BCF form and clears the
 * "created" notice. That reset ran in an effect, so the commit that showed the
 * new change still had the old form and notice.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, renderCommits } from '@/test/render.js';
import { installHeldCapture, type HeldCapture } from '@/test/bcf-held-capture.js';
import { useViewerStore } from '@/store/index.js';
import { useBcfFromChange } from './useBcfFromChange';

const MODELS = [{ name: 'Revision.ifc' }];

function Host({ selectedKey }: { selectedKey: string }) {
  const bcf = useBcfFromChange(MODELS, selectedKey);
  return <>
    <button data-open onClick={() => bcf.setFormOpen(true)}>open</button>
    <button data-created onClick={() => bcf.setCreatedTitle('Wall topic')}>created</button>
    <output data-key={selectedKey}>{`${selectedKey}|form:${bcf.formOpen}|created:${bcf.createdTitle}`}</output>
  </>;
}

let capture: HeldCapture;
beforeEach(() => {
  capture = installHeldCapture();
  useViewerStore.setState({ bcfProject: null, models: new Map(), hiddenEntities: new Set(), isolatedEntities: null });
});
afterEach(() => { cleanup(); capture.dispose(); });

test('#12305 useBcfFromChange closes the form and clears the notice on the first commit for a new change', () => {
  const ui = renderCommits(<Host selectedKey="change-1" />, container => container.querySelector('output')?.textContent);
  const press = (selector: string) => act(() => { ui.container.querySelector<HTMLButtonElement>(selector)!.click(); });
  press('[data-open]');
  press('[data-created]');
  assert.equal(ui.container.querySelector('output')?.textContent, 'change-1|form:true|created:Wall topic');
  // Closing the form runs the hook's own capture-reset effect, which adds a later commit.
  assert.equal(ui.rerender(<Host selectedKey="change-2" />)[0], 'change-2|form:false|created:null');
});
