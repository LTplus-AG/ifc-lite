/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { IfcDataStore, ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { GanttPanel } from './GanttPanel.js';
import { formatDateTime } from './schedule-utils.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE = Date.UTC(2026, 0, 1);

function stubStore(): IfcDataStore {
  return {
    spatialHierarchy: {
      project: { expressId: 0, type: 0, name: 'Project', children: [], elements: [] },
      byStorey: new Map([[100, [1]]]),
      byBuilding: new Map([[99, [1]]]),
      bySite: new Map(),
      bySpace: new Map(),
      storeyElevations: new Map([[100, 0]]),
      storeyHeights: new Map(),
      elementToStorey: new Map(),
      getStoreyElements: () => [],
      getStoreyByElevation: () => null,
      getContainingSpace: () => null,
      getPath: () => [],
    },
    entities: {
      getName: () => 'Wall',
      getGlobalId: () => 'wall-gid',
    },
  } as unknown as IfcDataStore;
}

function buildSchedule(nTasks: number, opts?: { countMilestoneReads?: Map<string, number> }): ScheduleExtraction {
  const tasks: ScheduleTaskInfo[] = [];
  for (let i = 0; i < nTasks; i++) {
    const startMs = BASE + i * 2 * DAY;
    const isMile = i % 25 === 24;
    const finishMs = isMile ? startMs : startMs + DAY;
    const task: ScheduleTaskInfo = {
      expressId: i + 1,
      globalId: `task-${i}`,
      name: `Task ${i}`,
      identification: `T${i}`,
      isMilestone: isMile,
      childGlobalIds: [],
      productExpressIds: [],
      productGlobalIds: [],
      controllingScheduleGlobalIds: ['ws-1'],
      taskTime: {
        scheduleStart: new Date(startMs).toISOString(),
        scheduleFinish: new Date(finishMs).toISOString(),
        scheduleDuration: isMile ? 'PT0S' : 'P1D',
        isCritical: i % 10 === 0,
      },
    };
    if (opts?.countMilestoneReads) {
      const reads = opts.countMilestoneReads;
      const gid = task.globalId;
      Object.defineProperty(task, 'isMilestone', {
        enumerable: true,
        configurable: true,
        get() {
          reads.set(gid, (reads.get(gid) ?? 0) + 1);
          return isMile;
        },
      });
    }
    tasks.push(task);
  }
  return {
    hasSchedule: true,
    tasks,
    workSchedules: [{
      expressId: 1,
      globalId: 'ws-1',
      kind: 'WorkSchedule',
      name: 'Main',
      taskGlobalIds: tasks.map(t => t.globalId),
      childScheduleGlobalIds: [],
    }],
    sequences: Array.from({ length: Math.max(0, nTasks - 1) }, (_, i) => ({
      globalId: `seq-${i}`,
      relatingTaskGlobalId: `task-${i}`,
      relatedTaskGlobalId: `task-${i + 1}`,
      sequenceType: 'FINISH_START' as const,
    })),
    workCalendars: [],
  };
}

function seedStore(data: ScheduleExtraction, playbackTime: number) {
  const n = data.tasks.length;
  useViewerStore.setState({
    ...originalState,
    ifcDataStore: stubStore(),
    models: new Map(),
    activeModelId: null,
    scheduleData: data,
    scheduleRange: { start: BASE, end: BASE + Math.max(10, n * 2 + 2) * DAY, synthetic: false },
    activeWorkScheduleId: 'ws-1',
    playbackTime,
    ganttTimeScale: 'week',
    selectedTaskGlobalIds: new Set<string>(),
    hoveredTaskGlobalId: null,
    expandedTaskGlobalIds: new Set<string>(),
    scheduleIsEdited: true,
    scheduleSourceModelId: '__legacy__',
  }, true);
}

test('a playback tick re-renders only bars whose playback phase changed and skips the task tree', () => {
  const milestoneReads = new Map<string, number>();
  const data = buildSchedule(80, { countMilestoneReads: milestoneReads });
  // At BASE + 4*HOUR: task-0 [0..1d] is active, tasks 1..79 are pending.
  seedStore(data, BASE + 4 * HOUR);
  render(<GanttPanel />);

  // Reset counter after initial mount.
  milestoneReads.clear();

  // Tick 1: move within task-0's active window (BASE + 5*HOUR). Zero tasks change phase.
  act(() => {
    useViewerStore.getState().seekSchedule(BASE + 5 * HOUR);
  });
  assert.equal(
    milestoneReads.size,
    0,
    `Expected 0 bar/row renders when no task changes phase, got ${milestoneReads.size}`,
  );

  // Tick 2: cross task-0 finish into the gap before task-1 (BASE + 30*HOUR).
  // Only task-0 transitions active -> done.
  act(() => {
    useViewerStore.getState().seekSchedule(BASE + 30 * HOUR);
  });
  assert.deepEqual(
    Array.from(milestoneReads.keys()),
    ['task-0'],
    'Expected only task-0 to re-render when only task-0 changed phase',
  );

  milestoneReads.clear();
  // Tick 3: cross into task-1's start (BASE + 2*DAY + HOUR).
  // Only task-1 transitions pending -> active.
  act(() => {
    useViewerStore.getState().seekSchedule(BASE + 2 * DAY + HOUR);
  });
  assert.deepEqual(
    Array.from(milestoneReads.keys()),
    ['task-1'],
    'Expected only task-1 to re-render when only task-1 changed phase',
  );
});

test('bars show done, active and pending at the start of a task, and a click still selects and clears', () => {
  const data = buildSchedule(3);
  // task-0: [0, 1d] critical; task-1: [2d, 3d] normal; task-2: [4d, 5d] normal.
  // At t = 2d (exact start of task-1): task-0 is done, task-1 is active, task-2 is pending.
  seedStore(data, BASE + 2 * DAY);
  const container = render(<GanttPanel />);

  const barRects = Array.from(
    container.querySelectorAll('[data-testid="gantt-timeline-body"] g > rect[rx="3"]'),
  );
  assert.equal(barRects.length, 3);
  // task-0 (critical, done)
  assert.equal(barRects[0].getAttribute('fill'), 'var(--color-status-danger)');
  assert.equal(barRects[0].getAttribute('fill-opacity'), '0.95');
  // task-1 (normal, active at exact start boundary)
  assert.equal(
    barRects[1].getAttribute('fill'),
    'color-mix(in srgb, var(--color-overlay-accent) 82%, var(--color-background))',
  );
  assert.equal(barRects[1].getAttribute('fill-opacity'), '0.95');
  // task-2 (normal, pending)
  assert.equal(
    barRects[2].getAttribute('fill'),
    'color-mix(in srgb, var(--color-overlay-accent) 45%, var(--color-background))',
  );
  assert.equal(barRects[2].getAttribute('fill-opacity'), '0.55');

  // Selecting and clearing via background click still works with stabilized callbacks
  const firstCell = container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 0"]');
  assert.ok(firstCell);
  click(firstCell);
  assert.deepEqual(Array.from(useViewerStore.getState().selectedTaskGlobalIds), ['task-0']);
  click(firstCell);
  assert.deepEqual(Array.from(useViewerStore.getState().selectedTaskGlobalIds), []);
});

test('a bar and a milestone change exactly at their first and last moment and keep their tooltips', () => {
  // task-1 runs [2d, 3d]; task-24 is a milestone, start and finish both at 48d.
  const data = buildSchedule(25);
  seedStore(data, BASE);
  const container = render(<GanttPanel />);
  const body = container.querySelector('[data-testid="gantt-timeline-body"]');
  assert.ok(body);
  const tint = (color: string, share: number) => `color-mix(in srgb, var(${color}) ${share}%, var(--color-background))`;
  const accent = '--color-overlay-accent';
  const warn = '--color-status-warn';

  const start = BASE + 2 * DAY, finish = BASE + 3 * DAY, milestone = BASE + 48 * DAY;
  const bar = () => body.querySelectorAll('g > rect[rx="3"]')[1];
  const diamond = () => body.querySelectorAll('g > polygon')[0];
  const cases: Array<[string, () => Element, number, string]> = [
    ['bar before its start', bar, start - 1, tint(accent, 45)],
    ['bar at its start', bar, start, tint(accent, 82)],
    ['bar before its finish', bar, finish - 1, tint(accent, 82)],
    ['bar at its finish', bar, finish, tint(accent, 82)],
    ['bar after its finish', bar, finish + 1, `var(${accent})`],
    ['milestone before its moment', diamond, milestone - 1, 'var(--color-muted-foreground)'],
    ['milestone at its moment', diamond, milestone, tint(warn, 82)],
    ['milestone after its moment', diamond, milestone + 1, `var(${warn})`],
  ];
  for (const [name, element, time, fill] of cases) {
    act(() => {
      useViewerStore.getState().seekSchedule(time);
    });
    assert.equal(element().getAttribute('fill'), fill, name);
  }

  const tooltip = (element: Element) => element.parentElement?.querySelector('title')?.textContent;
  assert.equal(tooltip(bar()), `Task 1\n${formatDateTime(start)} → ${formatDateTime(finish)}`);
  assert.equal(tooltip(diamond()), `Task 24\n${formatDateTime(milestone)}`);
});
