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

it('repeated Duration edits move the finish on a dated task (#12396)', async () => {
  const start = '2024-01-01T00:00:00';
  const taskTime = { scheduleStart: start, scheduleFinish: '2024-02-01T00:00:00', scheduleDuration: 'P31D' };
  const card = mountTask(taskTime);
  const duration = card.querySelector<HTMLInputElement>('#task-dur');
  assert.ok(duration);
  type(duration, '1.5');
  await advance(260);
  assert.deepEqual(storedTime(), { ...taskTime, scheduleFinish: '2024-01-02T12:00:00', scheduleDuration: 'P1DT12H' });

  type(duration, '2');
  blur(duration);
  assert.deepEqual(storedTime(), { ...taskTime, scheduleFinish: '2024-01-03T00:00:00', scheduleDuration: 'P2D' });
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 2);

  type(duration, '2.0');
  blur(duration);
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 2);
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
