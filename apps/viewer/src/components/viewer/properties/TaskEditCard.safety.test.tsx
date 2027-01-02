/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { blur, cleanup, click, render, renderCommits, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { TaskEditCard } from './TaskEditCard.js';

function mkTask(overrides: Partial<ScheduleTaskInfo> & { globalId: string }): ScheduleTaskInfo {
  return {
    expressId: 1,
    name: overrides.globalId,
    isMilestone: false,
    childGlobalIds: [],
    productExpressIds: [],
    productGlobalIds: [],
    controllingScheduleGlobalIds: [],
    ...overrides,
  };
}

function mkExtraction(tasks: ScheduleTaskInfo[]): ScheduleExtraction {
  return { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks };
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.trim() === label,
  );
}

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  localStorage.clear();
  useViewerStore.setState(originalState, true);
});

it('#15624 delete confirmation reports full recursive descendant count and stays cycle-safe', () => {
  useViewerStore.getState().setScheduleData(mkExtraction([
    mkTask({ globalId: 'A', name: 'Root A', childGlobalIds: ['B'] }),
    mkTask({ globalId: 'B', name: 'Child B', parentGlobalId: 'A', childGlobalIds: ['C'] }),
    mkTask({ globalId: 'C', name: 'Grandchild C', parentGlobalId: 'B' }),
    mkTask({ globalId: 'U', name: 'Unrelated' }),
  ]));

  const ui = render(<TaskEditCard taskGlobalId="A" />);
  const arm = findButton(ui, 'Delete task');
  assert.ok(arm, 'Delete task trigger should be rendered');
  click(arm);

  assert.match(ui.textContent ?? '', /Delete \+ 2 descendants\?/);

  const confirm = findButton(ui, 'Delete');
  assert.ok(confirm, 'Confirm Delete button should be rendered');
  click(confirm);

  assert.deepEqual(
    useViewerStore.getState().scheduleData?.tasks.map((t) => t.globalId),
    ['U'],
  );

  // Cycle X -> Y -> X plus a dangling child ID counts only live distinct descendants.
  cleanup();
  useViewerStore.getState().setScheduleData(mkExtraction([
    mkTask({ globalId: 'X', childGlobalIds: ['Y', 'ghost'] }),
    mkTask({ globalId: 'Y', parentGlobalId: 'X', childGlobalIds: ['X'] }),
  ]));
  const cyclicUi = render(<TaskEditCard taskGlobalId="X" />);
  const armCyclic = findButton(cyclicUi, 'Delete task');
  assert.ok(armCyclic);
  click(armCyclic);
  assert.match(cyclicUi.textContent ?? '', /Delete \+ 1 descendant\?/);
});

it('#15624 switching selection disarms delete confirmation without a stale confirm render', () => {
  useViewerStore.getState().setScheduleData(mkExtraction([
    mkTask({ globalId: 'A', name: 'Task A' }),
    mkTask({ globalId: 'B', name: 'Task B' }),
  ]));

  const { container, rerender } = renderCommits(
    <TaskEditCard taskGlobalId="A" />,
    (el) => Boolean(findButton(el, 'Delete')),
  );
  const arm = findButton(container, 'Delete task');
  assert.ok(arm);
  click(arm);
  assert.ok(findButton(container, 'Delete'), 'confirmation should be armed on task A');

  // Even when TaskEditCard stays mounted unkeyed, switching to B must never render an armed Delete button.
  const commitsOnB = rerender(<TaskEditCard taskGlobalId="B" />);
  assert.ok(commitsOnB.every((armed) => armed === false), `stale armed confirm rendered on B: ${JSON.stringify(commitsOnB)}`);
  assert.ok(findButton(container, 'Delete task'));
  assert.equal(findButton(container, 'Delete'), undefined);
  assert.deepEqual(useViewerStore.getState().scheduleData?.tasks.map((t) => t.globalId), ['A', 'B']);

  // Switching back to A must remain disarmed rather than silently re-arming.
  const commitsBackToA = rerender(<TaskEditCard taskGlobalId="A" />);
  assert.ok(commitsBackToA.every((armed) => armed === false));
  assert.equal(findButton(container, 'Delete'), undefined);
});

it('#15625 editing one endpoint or duration preserves explicit UTC offsets without shifting duration', () => {
  useViewerStore.getState().setScheduleData(mkExtraction([
    mkTask({
      globalId: 'tz-pos',
      name: 'Offset +02:00',
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00+02:00',
        scheduleFinish: '2024-05-01T17:00:00+02:00',
        scheduleDuration: 'PT9H',
      },
    }),
    mkTask({
      globalId: 'tz-neg',
      name: 'Offset -05:00',
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00-05:00',
        scheduleFinish: '2024-05-01T17:00:00-05:00',
        scheduleDuration: 'PT9H',
      },
    }),
    mkTask({
      globalId: 'tz-naive',
      name: 'Naive UTC',
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00',
        scheduleFinish: '2024-05-01T17:00:00',
        scheduleDuration: 'PT9H',
      },
    }),
  ]));

  const ui = render(<TaskEditCard taskGlobalId="tz-pos" />);
  const startInput = ui.querySelector<HTMLInputElement>('#task-start');
  const finishInput = ui.querySelector<HTMLInputElement>('#task-finish');
  const durInput = ui.querySelector<HTMLInputElement>('#task-dur');
  assert.ok(startInput && finishInput && durInput);
  assert.equal(startInput.value, '2024-05-01T08:00');
  assert.equal(finishInput.value, '2024-05-01T17:00');

  // Counterexample: edit start from 08:00 to 09:00 and blur -> PT8H (not PT6H).
  type(startInput, '2024-05-01T09:00');
  blur(startInput);
  let tt = useViewerStore.getState().scheduleData?.tasks[0]?.taskTime;
  assert.equal(tt?.scheduleStart, '2024-05-01T09:00:00+02:00');
  assert.equal(tt?.scheduleFinish, '2024-05-01T17:00:00+02:00');
  assert.equal(tt?.scheduleDuration, 'PT8H');

  // Edit finish from 17:00 to 18:00 and blur -> PT9H with +02:00 preserved.
  type(finishInput, '2024-05-01T18:00');
  blur(finishInput);
  tt = useViewerStore.getState().scheduleData?.tasks[0]?.taskTime;
  assert.equal(tt?.scheduleFinish, '2024-05-01T18:00:00+02:00');
  assert.equal(tt?.scheduleDuration, 'PT9H');

  // Edit duration to 0.5 day (12h) and blur -> derived finish stays in +02:00.
  type(durInput, '0.5');
  blur(durInput);
  tt = useViewerStore.getState().scheduleData?.tasks[0]?.taskTime;
  assert.equal(tt?.scheduleStart, '2024-05-01T09:00:00+02:00');
  assert.equal(tt?.scheduleFinish, '2024-05-01T21:00:00+02:00');
  assert.equal(tt?.scheduleDuration, 'PT12H');

  // Negative offset (-05:00) also preserves its offset on single-endpoint edit.
  cleanup();
  const negUi = render(<TaskEditCard taskGlobalId="tz-neg" />);
  const negStart = negUi.querySelector<HTMLInputElement>('#task-start');
  assert.ok(negStart);
  type(negStart, '2024-05-01T10:00');
  blur(negStart);
  const negTt = useViewerStore.getState().scheduleData?.tasks[1]?.taskTime;
  assert.equal(negTt?.scheduleStart, '2024-05-01T10:00:00-05:00');
  assert.equal(negTt?.scheduleDuration, 'PT7H');

  // Naive UTC control stays timezone-free.
  cleanup();
  const naiveUi = render(<TaskEditCard taskGlobalId="tz-naive" />);
  const naiveStart = naiveUi.querySelector<HTMLInputElement>('#task-start');
  assert.ok(naiveStart);
  type(naiveStart, '2024-05-01T09:00');
  blur(naiveStart);
  const naiveTt = useViewerStore.getState().scheduleData?.tasks[2]?.taskTime;
  assert.equal(naiveTt?.scheduleStart, '2024-05-01T09:00:00');
  assert.equal(naiveTt?.scheduleDuration, 'PT8H');
});
