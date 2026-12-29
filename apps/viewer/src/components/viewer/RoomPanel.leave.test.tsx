/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14875: leaving a room removes the model of someone who joined, and with it every edit that was never sent. The panel
 * asks first, and only then.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog.js';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { noteOrigin } from '@/lib/collab/sent-edits.js';
import { roomSlotRef } from '@/lib/collab/model-slot-ref.js';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { cleanup, click, render } from '@/test/render.js';
import { RoomPanel } from './RoomPanel.js';

const MODEL = 'room-model';
const initial = useViewerStore.getState();
let left = 0, closed = 0, view: MutablePropertyView;

const button = (label: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.trim() === label);
const press = async (label: string) => {
  const target = button(label);
  assert.ok(target, `the "${label}" button is there`);
  await act(async () => { click(target); await new Promise((next) => setTimeout(next, 0)); });
};
const question = () => document.querySelector('[role="alertdialog"]');
const measure = () => view.setQuantity(1, 'Qto', 'Length', 4, QuantityType.Length);

beforeEach(() => {
  left = 0; closed = 0;
  view = new MutablePropertyView(null, MODEL);
  useViewerStore.setState({
    ...fixtureModels(fixtureModel(MODEL)),
    collabRoomId: 'leave', collabStatus: 'connected', collabRole: 'editor', collabSeedPhase: 'none',
    collabRoomModels: new Map([[MODEL, roomSlotRef(0)]]), mutationViews: new Map([[MODEL, view]]),
    stopCollab: () => { left++; },
  });
});
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });
const show = () => render(<TooltipProvider><RoomPanel onClose={() => { closed++; }} /><ConfirmDialogHost /></TooltipProvider>);

describe('leaving a room (#14875)', () => {
  it('asks when an edit was never sent, stays on cancel, and leaves once confirmed', async () => {
    measure();
    view.setQuantity(1, 'Qto', 'Width', 2, QuantityType.Length);
    noteOrigin(view, [view.setQuantity(1, 'Qto', 'Height', 3, QuantityType.Length).id], 'sent');
    show();
    await press('Leave session');
    assert.match(question()?.textContent ?? '', /have not been sent to the session\. Number of these changes: 2\./);
    assert.equal(left, 0);
    await press('Cancel');
    assert.equal(question(), null);
    assert.deepEqual([left, closed], [0, 0]);
    await press('Leave session');
    await press('Leave and discard changes');
    assert.deepEqual([left, closed], [1, 1]);
  });

  it('leaves at once when there is no edit, or the room has them all', async () => {
    show();
    await press('Leave session');
    assert.equal(left, 1);
    noteOrigin(view, [measure().id], 'sent');
    await press('Leave session');
    assert.equal(question(), null);
    assert.equal(left, 2);
  });

  it('does not ask the person who shared the model, who keeps it', async () => {
    measure();
    useViewerStore.setState({ collabSeedPhase: 'ready' });
    show();
    await press('Leave session');
    assert.equal(question(), null);
    assert.equal(left, 1);
  });

  it('does not leave another room that was joined while the question was open', async () => {
    measure();
    show();
    await press('Leave session');
    act(() => useViewerStore.setState({ collabRoomId: 'another' }));
    await press('Leave and discard changes');
    assert.equal(left, 0);
  });

  it('does not end a new session of the same room that began while the question was open', async () => {
    const session = () => ({}) as NonNullable<ReturnType<typeof useViewerStore.getState>['collabSession']>;
    useViewerStore.setState({ collabSession: session() });
    measure();
    show();
    await press('Leave session');
    act(() => useViewerStore.setState({ collabSession: session() }));
    await press('Leave and discard changes');
    assert.deepEqual([left, closed], [0, 0]);
  });
});
