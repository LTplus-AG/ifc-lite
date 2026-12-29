/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The entity picker marks abstract entities with a translated badge. The
 * options are memoised and `t` is the same function in every locale: keyed on
 * `t`, an open picker kept the badges of the previous language (#13381).
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
installLayout();
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { registerLocale, setLocale } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { wallFixture } from '@/test/ids-studio-fixture';
import { cleanup, render, type } from '@/test/render.js';
import { AddFacetMenu } from './AddFacetMenu';

afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  useViewerStore.getState().idsStudioClose();
});

it('#13381 the abstract badge follows a language switch while the picker is open', async () => {
  registerLocale('qa', { 'idsStudio.picker.abstract': 'QA abstract' });
  const fixture = await wallFixture();
  useViewerStore.getState().idsStudioSetContexts(fixture.contexts);
  useViewerStore.getState().idsStudioOpen(fixture.doc);
  const root = render(<AddFacetMenu specId={fixture.specId} section="applicability" />);

  const facet = root.querySelector('select');
  assert.ok(facet, 'the menu offers the facet types');
  act(() => {
    facet.value = 'entity';
    facet.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const picker = root.querySelector<HTMLInputElement>('input[role="combobox"]');
  assert.ok(picker, 'an entity facet asks for its entity');
  type(picker, 'IfcBuildingElement');
  // IfcBuildingElement is abstract in IFC4, the version of the fixture.
  const badge = () => {
    const row = [...root.querySelectorAll('[role="option"]')].find((option) => option.firstElementChild?.textContent === 'IfcBuildingElement');
    return row?.children[1]?.textContent;
  };
  assert.ok(badge(), 'the abstract entity carries a badge');
  assert.notEqual(badge(), 'QA abstract');

  act(() => setLocale('qa'));
  assert.equal(badge(), 'QA abstract');
});
