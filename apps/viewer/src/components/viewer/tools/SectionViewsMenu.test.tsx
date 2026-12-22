/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { strict as assert } from 'node:assert';
import { it } from 'node:test';
import { act } from 'react';
import { cleanup, click, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useSavedSectionCuts } from '@/store/savedSectionCutsStore';
import { SectionViewsMenu } from './SectionViewsMenu';

const safariConfirmation = { isComposing: false, keyCode: 229 };

function enter(field: HTMLInputElement, init: KeyboardEventInit = {}) {
  const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
  act(() => { field.dispatchEvent(event); });
  return event.defaultPrevented;
}

it('saves and renames only committed text, reapplies the cut and removes it (#13381)', () => {
  const viewer = useViewerStore.getState();
  const saved = useSavedSectionCuts.getState();
  try {
    const ui = render(<SectionViewsMenu compact />);
    const trigger = ui.querySelector('button')!;
    click(trigger);
    const menu = () => document.querySelector('[data-testid="section-views-menu"]')!;
    const field = menu().querySelector('input')!;
    const save = menu().querySelector('button')!;
    assert.ok(save.disabled);
    act(() => useViewerStore.setState({ sectionPlane: { ...viewer.sectionPlane, enabled: true, name: 'Floor' } }));
    assert.ok(!save.disabled);
    type(field, '  Lobby  ');
    assert.equal(enter(field, { isComposing: true }), false);
    assert.equal(useSavedSectionCuts.getState().cuts.length, 0);
    assert.equal(enter(field, safariConfirmation), false);
    assert.equal(field.value, '  Lobby  ');
    assert.equal(useSavedSectionCuts.getState().cuts.length, 0);
    assert.ok(enter(field));
    assert.equal(field.value, '');
    assert.equal(useSavedSectionCuts.getState().cuts[0].name, 'Lobby');
    click(menu().querySelector('button[aria-label="Rename"]')!);
    const edit = menu().querySelector('li input');
    assert.ok(edit instanceof HTMLInputElement);
    assert.equal(document.activeElement, edit);
    type(edit, 'Entry');
    assert.equal(enter(edit, safariConfirmation), false);
    assert.equal(document.activeElement, edit);
    assert.equal(useSavedSectionCuts.getState().cuts[0].name, 'Lobby');
    assert.ok(enter(edit));
    const apply = menu().querySelector('button[aria-current="true"]')!;
    assert.ok(apply.textContent?.includes('Entry'));
    act(() => useViewerStore.setState({ sectionPlane: viewer.sectionPlane }));
    click(apply);
    assert.equal(useViewerStore.getState().sectionPlane.name, 'Floor');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    click(trigger);
    click(menu().querySelector('button[aria-label="Delete"]')!);
    assert.equal(menu().querySelector('li'), null);
    assert.equal(useSavedSectionCuts.getState().activeCutId, null);
  } finally {
    cleanup();
    useSavedSectionCuts.setState(saved, true);
    useViewerStore.setState(viewer, true);
  }
});
