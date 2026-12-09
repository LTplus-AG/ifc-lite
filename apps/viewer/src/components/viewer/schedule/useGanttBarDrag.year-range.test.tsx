/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useGanttBarDrag } from './useGanttBarDrag.js';

const DAY = 86_400_000;
const start = Date.parse('9999-12-30T00:00:00Z');
const task: ScheduleTaskInfo = {
  expressId: 1, globalId: 'task-1', name: 'Task 1', isMilestone: false,
  childGlobalIds: [], productExpressIds: [], productGlobalIds: [],
  controllingScheduleGlobalIds: [],
  taskTime: { scheduleStart: '9999-12-30T00:00:00', scheduleFinish: '9999-12-31T00:00:00' },
};
const data: ScheduleExtraction = { tasks: [task], workSchedules: [], sequences: [], hasSchedule: true };
const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function Harness() {
  const drag = useGanttBarDrag({ range: { start, end: start + 2 * DAY, synthetic: false }, pixelWidth: 300, scale: 'day' });
  return <svg><rect data-testid="task-bar" onPointerDown={(event) => drag.onPointerDown(event, 'task-1', 'shift')} /></svg>;
}

it('#13128 a bar dragged past year 9999 is not written as an unparseable date', () => {
  useViewerStore.setState({ scheduleData: data, scheduleUndoStack: [], scheduleRedoStack: [],
    scheduleTransaction: { active: false, label: '', pushedAt: -1 } });
  const bar = render(<Harness />).querySelector('[data-testid="task-bar"]')!;
  act(() => { bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 0 })); });
  act(() => { window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300 })); });
  const time = useViewerStore.getState().scheduleData?.tasks[0]?.taskTime;
  assert.equal(time?.scheduleStart, task.taskTime?.scheduleStart);
  assert.equal(time?.scheduleFinish, task.taskTime?.scheduleFinish);
});
