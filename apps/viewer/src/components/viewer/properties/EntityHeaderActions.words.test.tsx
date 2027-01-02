/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { AssistantSourceContext } from '../assistant/assistant-source-context.js';
import { EntityHeaderActions } from './EntityHeaderActions.js';

const ENTITY = 42;
const originalState = useViewerStore.getState();

beforeEach(() => {
  setLocale('en');
  useViewerStore.setState(originalState, true);
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m', { entities: [{ expressId: ENTITY, type: 'IfcWall', name: 'Wall' }] })),
    selectedEntityId: ENTITY,
    selectedEntityIds: new Set([ENTITY]),
    selectedEntity: { modelId: 'm', expressId: ENTITY },
  });
});
afterEach(() => { cleanup(); useViewerStore.setState(originalState, true); });

const named = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((b) => b.textContent === name);

describe('actions on the selected element', () => {
  it('shows four actions with their words, and one button for the rest', () => {
    const root = render(<EntityHeaderActions />);
    const buttons = [...root.querySelectorAll('button')];
    assert.deepEqual(buttons.map((b) => b.textContent || b.getAttribute('aria-label')), ['Isolate', 'Hide', 'Zoom to', 'Issue', 'More actions']);
  });

  it('Isolate leaves only the selected element, and it stays selected', async () => {
    const root = render(<EntityHeaderActions />);
    click(named(root, 'Isolate')!);
    await settle();
    assert.deepEqual([...useViewerStore.getState().isolatedEntities ?? []], [ENTITY]);
    assert.equal(useViewerStore.getState().selectedEntityId, ENTITY, 'its data stays on screen');
  });

  it('Issue opens the issues and asks for the form of a new one', async () => {
    const root = render(<EntityHeaderActions />);
    click(named(root, 'Issue')!);
    await settle();
    const state = useViewerStore.getState();
    assert.equal(state.bcfPanelVisible, true);
    assert.equal(state.bcfTopicFormRequested, true);
  });

  it('keeps the other actions behind More', async () => {
    const root = render(<AssistantSourceContext panel="properties"><EntityHeaderActions /></AssistantSourceContext>);
    const more = root.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
    more.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    await settle();
    for (const name of ['Show in context (fade the rest, keep it visible)', 'Discuss with AI', 'Display units']) {
      assert.ok(named(document, name), `${name} is in the menu`);
    }
    click(named(document, 'Show in context (fade the rest, keep it visible)')!);
    await settle();
    assert.deepEqual([...useViewerStore.getState().ghostExceptEntities ?? []], [ENTITY]);
  });
});
