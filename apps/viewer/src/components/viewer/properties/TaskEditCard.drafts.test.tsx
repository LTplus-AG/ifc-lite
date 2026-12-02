/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TaskEditCard's text drafts follow the store when the task changes under
 * them (switching task, undo) and are left alone otherwise (#12220: the sync
 * moved from a side effect inside useMemo to a conditional setState during
 * render).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { blur, cleanup, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { TaskEditCard } from './TaskEditCard.js';

type ScheduleData = ReturnType<typeof useViewerStore.getState>['scheduleData'];

function task(globalId: string, name: string) {
  return {
    globalId,
    name,
    identification: `${globalId}-id`,
    isMilestone: false,
    predefinedType: 'CONSTRUCTION',
    productGlobalIds: [],
    productExpressIds: [],
    controllingScheduleGlobalIds: [],
    childGlobalIds: [],
    taskTime: { scheduleStart: '2024-01-01T00:00:00', scheduleFinish: '2024-02-01T00:00:00' },
  };
}

function nameInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('#task-name');
  assert.ok(input, 'the task name field must render');
  return input;
}

beforeEach(() => {
  useViewerStore.setState({
    editEnabled: true,
    scheduleData: { tasks: [task('t1', 'Foundations'), task('t2', 'Walls')], workSchedules: [] } as unknown as ScheduleData,
    scheduleUndoStack: [],
    selectedEntityIds: new Set(),
  });
});

afterEach(cleanup);

describe('TaskEditCard drafts (#12220)', () => {
  it('starts from the task, keeps an uncommitted draft across unrelated renders, and resyncs on undo', () => {
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    const input = nameInput(container);
    assert.equal(input.value, 'Foundations');

    type(input, 'Footings');
    // An unrelated store change re-renders the card; the draft must survive it.
    act(() => useViewerStore.setState({ selectedEntityIds: new Set([1]) }));
    assert.equal(nameInput(container).value, 'Footings');

    blur(nameInput(container));
    assert.equal(useViewerStore.getState().scheduleData?.tasks[0].name, 'Footings');

    act(() => useViewerStore.getState().undoScheduleEdit());
    assert.equal(useViewerStore.getState().scheduleData?.tasks[0].name, 'Foundations');
    assert.equal(nameInput(container).value, 'Foundations');
  });

  it('switching to another task shows that task, not the previous draft', () => {
    let select: (id: string) => void = () => {};
    function Host() {
      const [id, setId] = useState('t1');
      select = setId;
      return <TaskEditCard taskGlobalId={id} />;
    }
    const container = render(<Host />);
    type(nameInput(container), 'Unsaved');
    act(() => select('t2'));
    assert.equal(nameInput(container).value, 'Walls');
  });
});
