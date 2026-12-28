/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { cleanup, press, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { SCHEDULE_STACK_MAX } from '@/store/slices/schedule-undo-actions';
import { useGanttBarDrag } from './useGanttBarDrag.js';

const DAY = 86_400_000;
const rangeStart = Date.parse('2025-01-01T00:00:00Z');

function makeExtraction(): ScheduleExtraction {
  const task: ScheduleTaskInfo = {
    expressId: 1,
    globalId: 'task-1',
    name: 'Task 0',
    isMilestone: false,
    childGlobalIds: [],
    productExpressIds: [],
    productGlobalIds: [],
    controllingScheduleGlobalIds: [],
    taskTime: {
      scheduleStart: '2025-01-01T00:00:00',
      scheduleFinish: '2025-01-02T00:00:00',
      scheduleDuration: 'P1D',
    },
  };
  return { tasks: [task], workSchedules: [], sequences: [], hasSchedule: true };
}

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function Harness() {
  // 10 days across 1000 px with week scale (1-day snap): 100 px === 1 day.
  const drag = useGanttBarDrag({
    range: { start: rangeStart, end: rangeStart + 10 * DAY, synthetic: false },
    pixelWidth: 1000,
    scale: 'week',
  });
  return (
    <svg>
      <rect
        data-testid="task-bar"
        onPointerDown={(event) => drag.onPointerDown(event, 'task-1', 'shift')}
      />
      <text data-testid="live-task">{drag.live.taskGlobalId ?? 'none'}</text>
    </svg>
  );
}

it('#15623 cancelling a Gantt drag at the 50-entry undo limit restores dates without evicting history', () => {
  useViewerStore.getState().setScheduleData(makeExtraction());
  for (let i = 1; i <= SCHEDULE_STACK_MAX; i++) {
    useViewerStore.getState().updateTask('task-1', { name: `Task ${i}` });
  }
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, SCHEDULE_STACK_MAX);
  const oldestBefore = useViewerStore.getState().scheduleUndoStack[0];

  const ui = render(<Harness />);
  const bar = ui.querySelector('[data-testid="task-bar"]');
  assert.ok(bar);

  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 200 }));
  });
  assert.equal(useViewerStore.getState().scheduleData?.tasks[0]?.taskTime?.scheduleStart, '2025-01-02T00:00:00');

  press(window, 'Escape');

  const afterCancel = useViewerStore.getState();
  assert.equal(afterCancel.scheduleTransaction.active, false);
  assert.equal(afterCancel.scheduleData?.tasks[0]?.taskTime?.scheduleStart, '2025-01-01T00:00:00');
  assert.equal(afterCancel.scheduleData?.tasks[0]?.taskTime?.scheduleFinish, '2025-01-02T00:00:00');
  assert.equal(afterCancel.scheduleUndoStack.length, SCHEDULE_STACK_MAX);
  assert.strictEqual(afterCancel.scheduleUndoStack[0], oldestBefore, 'cancelling must not evict oldest undo entry');

  // Committing a real drag at the 50-entry limit records the pre-drag snapshot and trims to 50.
  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 200 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 200 }));
  });
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, SCHEDULE_STACK_MAX);
  assert.equal(useViewerStore.getState().scheduleData?.tasks[0]?.taskTime?.scheduleStart, '2025-01-02T00:00:00');

  useViewerStore.getState().undoScheduleEdit();
  assert.equal(useViewerStore.getState().scheduleData?.tasks[0]?.taskTime?.scheduleStart, '2025-01-01T00:00:00');
});

it('#15623 clicking, sub-snap jittering, or cancelling a Gantt bar drag preserves the redo stack', () => {
  useViewerStore.getState().setScheduleData(makeExtraction());
  useViewerStore.getState().updateTask('task-1', { name: 'Renamed' });
  useViewerStore.getState().undoScheduleEdit();
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
  assert.equal(useViewerStore.getState().scheduleRedoStack.length, 1);
  assert.equal(useViewerStore.getState().scheduleIsEdited, false);

  const ui = render(<Harness />);
  const bar = ui.querySelector('[data-testid="task-bar"]');
  assert.ok(bar);

  // Plain click without moving.
  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100 }));
  });
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
  assert.equal(useViewerStore.getState().scheduleRedoStack.length, 1);
  assert.equal(useViewerStore.getState().scheduleIsEdited, false);

  // Tiny sub-snap pointer jitter then release.
  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 104 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 104 }));
  });
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
  assert.equal(useViewerStore.getState().scheduleRedoStack.length, 1);
  assert.equal(useViewerStore.getState().scheduleIsEdited, false);

  // Drag away by 1 day then press Escape.
  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 200 }));
  });
  press(window, 'Escape');
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
  assert.equal(useViewerStore.getState().scheduleRedoStack.length, 1);
  assert.equal(useViewerStore.getState().scheduleIsEdited, false);

  // Drag away by 1 day, return to exact original position, and release.
  act(() => {
    bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 200 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100 }));
  });
  assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0);
  assert.equal(useViewerStore.getState().scheduleRedoStack.length, 1);
  assert.equal(useViewerStore.getState().scheduleIsEdited, false);

  // Redo still replays the earlier undone rename.
  useViewerStore.getState().redoScheduleEdit();
  assert.equal(useViewerStore.getState().scheduleData?.tasks[0]?.name, 'Renamed');
});
