/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12219: the task card's Add / Remove buttons tell the user how many of the
 * 3D selection were refused because they belong to another federated model.
 */
import '@/test/setup-dom.js';

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { TaskEditCard } from './TaskEditCard.js';

function model(id: string, idOffset: number): FederatedModel {
  return { ...fixtureModel(id, { idOffset }), maxExpressId: 100 };
}

function boot(selection: number[], productExpressIds: number[] = []): void {
  useViewerStore.setState({ ...fixtureModels(model('a', 0), model('b', 1000)), mutationViews: new Map() });
  useViewerStore.getState().setScheduleData({
    hasSchedule: true, workSchedules: [], sequences: [],
    tasks: [{
      globalId: 't', expressId: 1, name: 'Walls', isMilestone: false, childGlobalIds: [],
      productExpressIds, productGlobalIds: productExpressIds.map(String), controllingScheduleGlobalIds: [],
    }],
  });
  useViewerStore.setState({ selectedEntityIds: new Set(selection) });
}

function button(ui: HTMLElement, label: string): HTMLButtonElement {
  const found = [...ui.querySelectorAll('button')].find(b => b.textContent?.startsWith(label));
  assert.ok(found, `the ${label} button renders`);
  return found;
}

const taskProducts = () => useViewerStore.getState().scheduleData!.tasks[0].productExpressIds;
const messages = () => getToasts().map(t => t.message);

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({ scheduleData: null, scheduleSourceModelId: null, models: new Map(), selectedEntityIds: new Set() });
});

describe('TaskEditCard foreign products (#12219)', () => {
  it('Add assigns the schedule model\'s products and reports the foreign ones', () => {
    boot([5, 1005, 1006]);
    const ui = render(<TaskEditCard taskGlobalId="t" />);
    click(button(ui, 'Add'));
    assert.deepEqual(taskProducts(), [5]);
    assert.deepEqual(messages(), [
      '2 selected objects belong to another model and were skipped. A task can only reference objects in its own model.',
    ]);
  });

  it('Remove reports a foreign selection and keeps the task\'s product', () => {
    boot([1005], [5]);
    const ui = render(<TaskEditCard taskGlobalId="t" />);
    click(button(ui, 'Remove'));
    assert.deepEqual(taskProducts(), [5]);
    assert.deepEqual(messages(), [
      '1 selected object belongs to another model and was skipped. A task can only reference objects in its own model.',
    ]);
  });

  it('says nothing when every selected product is the schedule model\'s', () => {
    boot([5, 6]);
    const ui = render(<TaskEditCard taskGlobalId="t" />);
    click(button(ui, 'Add'));
    assert.deepEqual(taskProducts(), [5, 6]);
    assert.deepEqual(messages(), []);
  });
});
