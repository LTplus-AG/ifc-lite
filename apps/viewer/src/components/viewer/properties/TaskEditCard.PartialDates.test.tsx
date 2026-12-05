/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { advance, blur, cleanup, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { TaskEditCard } from './TaskEditCard.js';

afterEach(cleanup);

for (const field of ['start', 'finish'] as const) {
  it(`an incomplete ${field} date preserves the stored window through debounce and blur (#12397)`, async () => {
    const taskTime = {
      scheduleStart: '2024-01-01T00:00:00',
      scheduleFinish: '2024-02-01T00:00:00',
    };
    const card = mountTask(taskTime);
    const input = card.querySelector<HTMLInputElement>(`#task-${field}`);
    assert.ok(input);
    const original = input.value;
    // A datetime-local reports an empty value when a date segment is blank.
    type(input, '');
    await advance(260);
    assert.deepEqual(storedTime(), taskTime);
    blur(input);
    assert.equal(input.value, original);
    assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);

    type(input, '2024-01-15T00:00');
    await advance(260);
    const updated = field === 'start' ? storedTime()?.scheduleStart : storedTime()?.scheduleFinish;
    assert.equal(updated, '2024-01-15T00:00:00');
  });

  for (const trigger of ['debounce', 'blur'] as const) {
    it(`clearing a valid ${field} draft cancels its pending ${trigger} commit (#12397)`, async () => {
      const taskTime = {
        scheduleStart: '2024-01-01T00:00:00',
        scheduleFinish: '2024-02-01T00:00:00',
      };
      const card = mountTask(taskTime);
      const input = card.querySelector<HTMLInputElement>(`#task-${field}`);
      assert.ok(input);
      const original = input.value;

      type(input, '2024-01-15T00:00');
      type(input, '');
      if (trigger === 'debounce') {
        await advance(260);
        assert.deepEqual(storedTime(), taskTime);
        assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
      }
      blur(input);
      assert.deepEqual(storedTime(), taskTime);
      assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
      assert.equal(input.value, original);
    });
  }
}

function mountTask(taskTime: NonNullable<ScheduleTaskInfo['taskTime']>) {
  const task: ScheduleTaskInfo = {
    expressId: 1,
    globalId: 't1',
    name: 'Foundations',
    isMilestone: false,
    taskTime,
    productExpressIds: [],
    productGlobalIds: [],
    controllingScheduleGlobalIds: [],
    childGlobalIds: [],
  };
  useViewerStore.setState({
    editEnabled: true,
    scheduleData: { tasks: [task], workSchedules: [], sequences: [], hasSchedule: true },
    scheduleUndoStack: [],
    scheduleRedoStack: [],
    selectedEntityIds: new Set(),
  });
  return render(<TaskEditCard taskGlobalId={task.globalId} />);
}

function storedTime() {
  return useViewerStore.getState().scheduleData?.tasks[0].taskTime;
}
