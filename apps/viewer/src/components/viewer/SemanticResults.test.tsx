/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { useSemanticSession } from '@/lib/semantic/session';
import { createMutateAdapter } from '@/sdk/adapters/mutate-adapter';
import { createSelectionAdapter } from '@/sdk/adapters/selection-adapter';
import { cleanup, click, press, render, settle } from '@/test/render';
import { seedSemanticModels } from '@/test/semantic-model-fixture';
import { SemanticResults } from './SemanticResults';

const viewer = useViewerStore.getState();
const session = useSemanticSession.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(viewer, true);
  useSemanticSession.setState(session, true);
});

function mount(ids: string[]) {
  const rows = ids.map(value => ({ GlobalId: { type: 'literal' as const, value } }));
  const ui = render(<SemanticResults results={{ columns: ['GlobalId'], rows }} mapping={{}}
    revisions={new Map()} onError={error => { throw error; }} />);
  const button = (text: string) => {
    const found = [...ui.querySelectorAll('button')].find(item => item.textContent === text);
    assert.ok(found, text);
    return found;
  };
  const box = (row: number) => {
    const input = ui.querySelector<HTMLInputElement>(`input[aria-label="Toggle result row ${row}"]`);
    assert.ok(input);
    return input;
  };
  return { ui, button, box, selection: createSelectionAdapter(useViewerStore) };
}

test('#13381 Space toggles once, and selecting all resolves rows beyond page one', async () => {
  const { authored } = await seedSemanticModels(1);
  const [first, second] = authored.GlobalIds;
  const { button, box, selection } = mount([first, ...Array<string>(49).fill('0000000000000000000888'), second]);
  assert.equal(button('Previous rows').disabled, true);
  assert.equal(box(2).disabled, true);
  press(box(1), ' ');
  assert.deepEqual(selection.get(), [{ modelId: 'm0', expressId: authored.doors[0] }]);
  press(box(1), ' ', { repeat: true });
  assert.equal(box(1).checked, true);
  click(button('Next rows'));
  assert.equal(button('Next rows').disabled, true);
  assert.equal(box(51).checked, false);
  click(button('Select all mapped results'));
  assert.deepEqual(new Set(selection.get().map(ref => ref.expressId)), new Set(authored.doors.slice(0, 2)));
  assert.equal(box(51).checked, true);
  click(button('Clear selection'));
  assert.deepEqual(selection.get(), []);
  click(button('Previous rows'));
  assert.equal(box(1).checked, false);
});

test('#13381 mounted mappings follow edits to the same mutation view and undo', async () => {
  const { authored } = await seedSemanticModels(1);
  useViewerStore.setState({ editEnabled: true });
  const { box } = mount([authored.GlobalIds[0], '0000000000000000000888']);
  const adapter = createMutateAdapter(useViewerStore);
  const ref = { modelId: 'm0', expressId: authored.doors[0] };
  assert.equal(box(1).disabled, false);
  act(() => { adapter.setAttribute(ref, 'GlobalId', '0000000000000000000888'); });
  await settle();
  assert.equal(box(1).disabled, true);
  assert.equal(box(2).disabled, false);
  act(() => { adapter.setAttribute(ref, 'GlobalId', '0000000000000000000889'); });
  await settle();
  assert.equal(box(2).disabled, true);
  act(() => { assert.equal(adapter.undo('m0'), true); });
  await settle();
  assert.equal(box(2).disabled, false);
});

test('#13381 ambiguous mappings require an explicit federated candidate', async () => {
  const { authored } = await seedSemanticModels(2);
  const { ui, box, selection } = mount([authored.GlobalIds[0]]);
  click(box(1));
  assert.deepEqual(selection.get(), []);
  const candidates = ui.querySelectorAll('fieldset button[aria-pressed="false"]');
  assert.equal(candidates.length, 2);
  const secondModel = [...candidates].find(item => item.textContent?.includes('m1'));
  assert.ok(secondModel);
  click(secondModel);
  assert.deepEqual(selection.get(), [{ modelId: 'm1', expressId: authored.doors[0] }]);
  assert.equal(box(1).checked, true);
  assert.equal(ui.querySelector('fieldset'), null);
});
