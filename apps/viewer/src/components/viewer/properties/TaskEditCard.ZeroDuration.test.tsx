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

it('Duration shows a stored zero after blur (#12399)', async () => {
  const start = '2024-01-01T00:00:00';
  const card = mountTask({ scheduleStart: start, scheduleDuration: 'P31D' });
  const duration = card.querySelector<HTMLInputElement>('#task-dur');
  assert.ok(duration);
  type(duration, '0');
  await advance(260);
  assert.equal(storedTime()?.scheduleDuration, 'PT0S');
  assert.equal(storedTime()?.scheduleFinish, start);
  blur(duration);
  assert.equal(duration.value, '0');
});

it('Duration shows an explicit zero without a date pair (#12399)', () => {
  const card = mountTask({ scheduleDuration: 'PT0S' });
  const duration = card.querySelector<HTMLInputElement>('#task-dur');
  assert.ok(duration);
  assert.equal(duration.value, '0');
});

it('Duration stays blank when there is no duration or date pair (#12399)', () => {
  const card = mountTask({ scheduleStart: '2024-01-01T00:00:00' });
  const duration = card.querySelector<HTMLInputElement>('#task-dur');
  assert.ok(duration);
  assert.equal(duration.value, '');
});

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
