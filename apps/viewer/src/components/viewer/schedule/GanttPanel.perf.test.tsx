/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createPortal } from 'react-dom';
import { Window } from 'happy-dom';
import type { IfcDataStore, ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { GanttPanel } from './GanttPanel.js';
import { formatDateTime } from './schedule-utils.js';
import { GANTT_ROW_HEIGHT } from './GanttTaskTree.js';

const originalState = useViewerStore.getState();

afterEach(async () => {
  cleanup();
  useViewerStore.setState(originalState, true);
  // React lets go of an unmounted page in its next task. Without a turn in between, the pages of all tests add up.
  await new Promise((resolve) => { setTimeout(resolve); });
});

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE = Date.UTC(2026, 0, 1);
/** Above the 500 rows up to which every row is drawn. */
const LARGE = 600;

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

function buildSchedule(
  nTasks: number,
  opts?: {
    countMilestoneReads?: Map<string, number>;
    extraSequences?: ScheduleExtraction['sequences'];
  },
): ScheduleExtraction {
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
  const sequences: ScheduleExtraction['sequences'] = Array.from(
    { length: Math.max(0, nTasks - 1) },
    (_, i) => ({
      globalId: `seq-${i}`,
      relatingTaskGlobalId: `task-${i}`,
      relatedTaskGlobalId: `task-${i + 1}`,
      sequenceType: 'FINISH_START' as const,
    }),
  );
  if (opts?.extraSequences) sequences.push(...opts.extraSequences);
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
    sequences,
    workCalendars: [],
  };
}

function seedStore(data: ScheduleExtraction, playbackTime: number, expandedTaskGlobalIds = new Set<string>()) {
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
    expandedTaskGlobalIds,
    scheduleIsEdited: true,
    scheduleSourceModelId: '__legacy__',
  }, true);
}

function scrollPane(el: HTMLElement, scrollTop: number) {
  act(() => {
    el.scrollTop = scrollTop;
    el.dispatchEvent(new Event('scroll', { bubbles: false }));
  });
}

test('a playback tick re-renders only bars whose playback phase changed and skips the task tree', () => {
  const milestoneReads = new Map<string, number>();
  const data = buildSchedule(80, { countMilestoneReads: milestoneReads });
  // At BASE + 4*HOUR: task-0 [0..1d] is active, tasks 1..79 are pending.
  seedStore(data, BASE + 4 * HOUR);
  render(<GanttPanel />);

  milestoneReads.clear();

  // Tick 1: stay inside task-0's active window. Zero tasks change phase.
  act(() => {
    useViewerStore.getState().seekSchedule(BASE + 5 * HOUR);
  });
  assert.equal(
    milestoneReads.size,
    0,
    `Expected 0 bar/row renders when no task changes phase, got ${milestoneReads.size}`,
  );

  // Tick 2: cross task-0 finish into the gap before task-1 (only task-0 changes active -> done).
  act(() => {
    useViewerStore.getState().seekSchedule(BASE + 30 * HOUR);
  });
  assert.deepEqual(
    Array.from(milestoneReads.keys()),
    ['task-0'],
    'Expected only task-0 to re-render when only task-0 changed phase',
  );

  milestoneReads.clear();
  // Tick 3: cross into task-1's start (only task-1 changes pending -> active).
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
  seedStore(data, BASE + 2 * DAY);
  const container = render(<GanttPanel />);

  const barRects = Array.from(
    container.querySelectorAll('[data-testid="gantt-timeline-body"] g > rect[rx="3"]'),
  );
  assert.equal(barRects.length, 3);
  assert.equal(barRects[0].getAttribute('fill'), 'var(--color-status-danger)');
  assert.equal(barRects[0].getAttribute('fill-opacity'), '0.95');
  assert.equal(
    barRects[1].getAttribute('fill'),
    'color-mix(in srgb, var(--color-overlay-accent) 82%, var(--color-background))',
  );
  assert.equal(barRects[1].getAttribute('fill-opacity'), '0.95');
  assert.equal(
    barRects[2].getAttribute('fill'),
    'color-mix(in srgb, var(--color-overlay-accent) 45%, var(--color-background))',
  );
  assert.equal(barRects[2].getAttribute('fill-opacity'), '0.55');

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

test('large schedules window rows, bars, and arrows while preserving scroll height and ARIA counts', () => {
  const data = buildSchedule(LARGE);
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  const grid = container.querySelector('[data-testid="gantt-task-tree"] table[role="grid"]');
  assert.ok(grid);
  assert.equal(grid.getAttribute('aria-rowcount'), String(LARGE));

  const taskRows = Array.from(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])'));
  assert.ok(taskRows.length > 0 && taskRows.length < 60, `Expected windowed task rows, got ${taskRows.length}`);
  assert.equal(taskRows[0].getAttribute('aria-rowindex'), '1');

  const timelineBody = container.querySelector('[data-testid="gantt-timeline-body"]');
  assert.ok(timelineBody);
  assert.equal(timelineBody.getAttribute('height'), String(LARGE * GANTT_ROW_HEIGHT));

  const bars = container.querySelectorAll('[data-testid="gantt-timeline-body"] g > rect[rx="3"], [data-testid="gantt-timeline-body"] g > polygon');
  assert.ok(bars.length > 0 && bars.length < 60, `Expected windowed bars, got ${bars.length}`);

  const arrows = container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path');
  assert.ok(arrows.length > 0 && arrows.length < 70, `Expected windowed arrows, got ${arrows.length}`);

  // Total height of all <tr>s (task rows + spacer rows) equals exact LARGE * GANTT_ROW_HEIGHT
  const allTrs = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody tr'));
  const totalHeight = allTrs.reduce((sum, tr) => sum + parseInt(tr.style.height || '0', 10), 0);
  assert.equal(totalHeight, LARGE * GANTT_ROW_HEIGHT);

  // Syncing scroll from timeline to task tree mounts the matching scrolled window in both panes
  const timelinePane = container.querySelector<HTMLElement>('[data-testid="gantt-timeline"]');
  assert.ok(timelinePane);
  scrollPane(timelinePane, 200 * GANTT_ROW_HEIGHT);

  const treeTask200 = container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 200"]');
  assert.ok(treeTask200, 'Expected Task 200 mounted in task tree after scrolling timeline');
  assert.equal(treeTask200.closest('tr')?.getAttribute('aria-rowindex'), '201');
  const bar200 = Array.from(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'))
    .find(t => t.textContent?.startsWith('Task 200\n'));
  assert.ok(bar200, 'Expected Task 200 bar mounted in timeline after scroll');
});

test('draws arrows between visible and invisible rows and arrows spanning across the viewport', () => {
  const data = buildSchedule(LARGE, {
    extraSequences: [
      // Visible (row 2) -> offscreen below (row 350)
      { globalId: 'cross-down', relatingTaskGlobalId: 'task-2', relatedTaskGlobalId: 'task-350', sequenceType: 'FINISH_START' },
      // Offscreen above (row 2) -> offscreen below (row 350), spanning across row 200 when scrolled there
      { globalId: 'cross-up', relatingTaskGlobalId: 'task-350', relatedTaskGlobalId: 'task-3', sequenceType: 'FINISH_START' },
    ],
  });
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  const yOf = (row: number) => row * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2;
  const pathList = () => Array.from(
    container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path'),
  ).map(p => p.getAttribute('d') ?? '');

  // At scrollTop = 0: arrow from row 2 (y=70) to row 350 (y=9814) is drawn
  assert.ok(
    pathList().some(d => d.includes(` ${yOf(2)} `) && d.endsWith(` ${yOf(350)}`)),
    'Expected visible-to-offscreen arrow (row 2 -> row 350) to render at top',
  );
  // Arrow completely offscreen (row 380 -> row 381) is NOT drawn at scrollTop = 0
  assert.ok(
    !pathList().some(d => d.includes(` ${yOf(380)} `) && d.endsWith(` ${yOf(381)}`)),
    'Expected purely offscreen arrow (row 380 -> 381) to be culled at top',
  );

  // Scroll to middle (row 200): arrow spanning row 2 -> row 350 passes through the viewport and stays drawn
  const timelinePane = container.querySelector<HTMLElement>('[data-testid="gantt-timeline"]');
  assert.ok(timelinePane);
  scrollPane(timelinePane, 200 * GANTT_ROW_HEIGHT);

  assert.ok(
    pathList().some(d => d.includes(` ${yOf(2)} `) && d.endsWith(` ${yOf(350)}`)),
    'Expected spanning arrow (row 2 -> row 350) to stay rendered while scrolled to row 200',
  );
});

test('keeps the focused row and its neighbors mounted when scrolled away, and unpins on blur', () => {
  const data = buildSchedule(LARGE);
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
  assert.ok(treePane);
  const cell2 = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 2"]');
  assert.ok(cell2);

  act(() => { cell2.focus(); });
  assert.equal(document.activeElement, cell2);

  // Scroll far past Task 2 to row 200
  scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);

  // Task 2 stays mounted with focus, and its Tab neighbors (Task 1, Task 3) stay mounted in document order
  const focusableCells = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'));
  const labels = focusableCells.map(c => c.getAttribute('aria-label'));
  assert.equal(document.activeElement, cell2, 'Focused row must not unmount on scroll');
  assert.ok(labels.includes('Task 1') && labels.includes('Task 2') && labels.includes('Task 3'));
  assert.equal(labels.indexOf('Task 1') + 1, labels.indexOf('Task 2'));
  assert.equal(labels.indexOf('Task 2') + 1, labels.indexOf('Task 3'));

  // Simulate Tab advancing focus from Task 2 -> Task 3 while still scrolled to row 200
  const cell3 = focusableCells.find(c => c.getAttribute('aria-label') === 'Task 3');
  assert.ok(cell3);
  act(() => { cell3.focus(); });
  const labelsAfterTab = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'))
    .map(c => c.getAttribute('aria-label'));
  assert.ok(labelsAfterTab.includes('Task 4'), 'Advancing focus to Task 3 should pin its next Tab neighbor Task 4');

  // Leaving the table clears the pinned focus rows
  const clearBtn = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] > button');
  assert.ok(clearBtn);
  act(() => { clearBtn.focus(); });
  const labelsAfterBlur = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'))
    .map(c => c.getAttribute('aria-label'));
  assert.ok(!labelsAfterBlur.includes('Task 3'), 'Task 3 should unpin after focus leaves the table');
});

test('dragging a row or a bar beyond the visible window stays mounted and commits at the real target index', () => {
  const data = buildSchedule(LARGE);
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
  assert.ok(treePane);
  const row2 = container.querySelector('[data-testid="gantt-task-tree"] tbody tr[aria-rowindex="3"]');
  assert.ok(row2);

  // Start row drag on Task 2, scroll to row 200, and drop on Task 205
  const dataTransfer = { effectAllowed: '', dropEffect: '', setData: () => {} };
  act(() => {
    const startEv = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(startEv, 'dataTransfer', { value: dataTransfer });
    row2.dispatchEvent(startEv);
  });
  scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);

  assert.ok(
    container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 2"]'),
    'Dragged source row must stay mounted when scrolled offscreen',
  );
  const row205 = container.querySelector('[data-testid="gantt-task-tree"] tbody tr[aria-rowindex="206"]');
  assert.ok(row205);
  act(() => {
    const overEv = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(overEv, 'dataTransfer', { value: dataTransfer });
    row205.dispatchEvent(overEv);
    const dropEv = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEv, 'dataTransfer', { value: dataTransfer });
    row205.dispatchEvent(dropEv);
  });
  assert.equal(useViewerStore.getState().scheduleData?.tasks[205]?.globalId, 'task-2');

  // Bar drag: start dragging Task 205's visible bar while scrolled to row 200,
  // scroll back to row 0, verify the dragged bar stays mounted, then move and release.
  const barTitle = Array.from(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'))
    .find(t => t.textContent?.startsWith('Task 205\n'));
  const shiftRect = barTitle?.parentElement?.querySelector('rect.cursor-move');
  assert.ok(shiftRect);
  const startBefore = useViewerStore.getState().scheduleData?.tasks.find(t => t.globalId === 'task-205')?.taskTime?.scheduleStart;
  act(() => {
    shiftRect.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
  });
  scrollPane(treePane, 0);
  // Dragged bar stays mounted even after scrolling back to row 0
  assert.ok(
    Array.from(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'))
      .some(t => t.textContent?.startsWith('Task 205\n')),
    'Actively dragged bar must stay mounted when scrolled offscreen',
  );
  act(() => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250 }));
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250 }));
  });
  const startAfter = useViewerStore.getState().scheduleData?.tasks.find(t => t.globalId === 'task-205')?.taskTime?.scheduleStart;
  assert.notEqual(startAfter, startBefore, 'Bar drag moved offscreen must still commit updated start time');
});

test('collapsing while scrolled down keeps remaining rows visible and print mounts every row and arrow', () => {
  const data = buildSchedule(LARGE);
  // Make task-0 parent of all other tasks
  data.tasks[0].childGlobalIds = data.tasks.slice(1).map(t => t.globalId);
  for (let i = 1; i < data.tasks.length; i++) data.tasks[i].parentGlobalId = 'task-0';

  seedStore(data, BASE + 4 * HOUR, new Set(['task-0']));
  const container = render(<GanttPanel />);

  // Print: beforeprint mounts all rows and arrows; afterprint restores windowing
  act(() => { window.dispatchEvent(new Event('beforeprint')); });
  assert.equal(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length, LARGE);
  assert.equal(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path').length, LARGE - 1);

  act(() => { window.dispatchEvent(new Event('afterprint')); });
  assert.ok(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length < 60);

  // Scroll down to row 80, then collapse task-0 via store toggle
  const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
  assert.ok(treePane);
  scrollPane(treePane, 80 * GANTT_ROW_HEIGHT);
  assert.ok(container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 80"]'));

  act(() => { useViewerStore.getState().toggleTaskExpanded('task-0'); });
  const rowsAfterCollapse = container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])');
  assert.equal(rowsAfterCollapse.length, 1);
  assert.ok(container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 0"]'));
});

test('small schedules mount every row without spacer rows', () => {
  const data = buildSchedule(20);
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  assert.equal(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length, 20);
  assert.equal(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr[aria-hidden="true"]').length, 0);
  assert.equal(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path').length, 19);
});

function installBrowserScrollClamping(viewportHeight = 400): () => void {
  const proto = Element.prototype;
  const origDesc = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
  const rawScrollTop = new WeakMap<Element, number>();

  const maxScrollFor = (el: Element): number | null => {
    const testId = el.getAttribute?.('data-testid');
    if (testId === 'gantt-task-tree') {
      const tableWrap = el.querySelector<HTMLElement>('table[role="grid"]')?.parentElement;
      const rowsHeight = parseInt(tableWrap?.style.height || '0', 10);
      return Math.max(0, 28 + rowsHeight + 24 - viewportHeight);
    }
    if (testId === 'gantt-timeline') {
      const bodySvg = el.querySelector('[data-testid="gantt-timeline-body"]');
      const rowsHeight = Number(bodySvg?.getAttribute('height') ?? '0');
      return Math.max(0, 28 + rowsHeight + 24 - viewportHeight);
    }
    return null;
  };

  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get() {
      const max = maxScrollFor(this);
      const val = rawScrollTop.get(this) ?? (origDesc?.get ? Number(origDesc.get.call(this)) : 0);
      if (max === null) return val;
      const clamped = Math.min(Math.max(0, val), max);
      if (clamped !== val) rawScrollTop.set(this, clamped);
      return clamped;
    },
    set(value: number) {
      const max = maxScrollFor(this);
      const next = max === null ? value : Math.min(Math.max(0, value), max);
      rawScrollTop.set(this, next);
      origDesc?.set?.call(this, next);
    },
  });

  return () => {
    if (origDesc) {
      Object.defineProperty(proto, 'scrollTop', origDesc);
    } else {
      delete (proto as unknown as Record<string, unknown>).scrollTop;
    }
  };
}

test('expanding a collapsed schedule after an empty schedule does not leave a blank top view', () => {
  const restoreScrollTop = installBrowserScrollClamping(400);
  try {
    // 1. Start with a large schedule scrolled to row 200 (scrollTop = 5600).
    seedStore(buildSchedule(LARGE), BASE + 4 * HOUR);
    const container = render(<GanttPanel />);

    const treePane1 = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
    assert.ok(treePane1);
    scrollPane(treePane1, 200 * GANTT_ROW_HEIGHT);
    assert.equal(treePane1.scrollTop, 200 * GANTT_ROW_HEIGHT);

    // 2. Switch through an empty schedule so both panes unmount while parent keeps scrollTop.
    act(() => {
      useViewerStore.setState({ scheduleData: null, scheduleRange: null });
    });
    assert.equal(container.querySelector('[data-testid="gantt-task-tree"]'), null);

    // 3. Load a new schedule with 1 collapsed root (all others hidden).
    const collapsedData = buildSchedule(LARGE);
    collapsedData.tasks[0].childGlobalIds = collapsedData.tasks.slice(1).map(t => t.globalId);
    for (let i = 1; i < collapsedData.tasks.length; i++) collapsedData.tasks[i].parentGlobalId = 'task-0';
    act(() => {
      seedStore(collapsedData, BASE + 4 * HOUR, new Set());
    });

    const treePane2 = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
    assert.ok(treePane2);
    assert.equal(treePane2.scrollTop, 0, 'Short 1-row pane must clamp scrollTop to 0 like a browser');

    // 4. Expand the root to all rows; the top of the viewport (rows 0..10) must be mounted, not blank.
    act(() => {
      useViewerStore.getState().toggleTaskExpanded('task-0');
    });

    assert.equal(treePane2.scrollTop, 0);
    const mountedTreeLabels = Array.from(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'),
    ).map(el => el.getAttribute('aria-label'));
    assert.equal(mountedTreeLabels[0], 'Task 0');
    assert.ok(mountedTreeLabels.includes('Task 1'), `Expected Task 1 mounted at top, got ${mountedTreeLabels.slice(0, 5).join(', ')}`);
    assert.ok(mountedTreeLabels.includes('Task 5'), 'Expected top viewport rows mounted, not blank spacer');

    const firstRow = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] tbody tr');
    assert.equal(firstRow?.getAttribute('aria-rowindex'), '1', 'Top row must not be pushed down by a spacer');

    const mountedBars = Array.from(
      container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'),
    ).map(el => el.textContent ?? '');
    assert.ok(mountedBars.some(t => t.startsWith('Task 0\n')), 'Expected Task 0 bar mounted in timeline');
    assert.ok(mountedBars.some(t => t.startsWith('Task 5\n')), 'Expected Task 5 bar mounted in timeline');
  } finally {
    restoreScrollTop();
  }
});

test('Tab entry from before the scrolled tree lands on the first row and Shift+Tab from behind lands on the last row', () => {
  const data = buildSchedule(LARGE);
  seedStore(data, BASE + 4 * HOUR);
  const container = render(<GanttPanel />);

  const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
  assert.ok(treePane);
  scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);

  const focusableCells = Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'),
  );
  assert.equal(focusableCells[0]?.getAttribute('aria-label'), 'Task 0', 'First tabbable row must be Task 0 even when scrolled to row 200');
  assert.equal(
    focusableCells[focusableCells.length - 1]?.getAttribute('aria-label'),
    'Task 599',
    'Last tabbable row must be Task 599 even when scrolled to row 200',
  );

  // Focusing Task 0 pins Task 1 so the next Tab step continues in document order.
  act(() => { focusableCells[0].focus(); });
  const afterFirstFocus = Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'),
  ).map(c => c.getAttribute('aria-label'));
  assert.equal(afterFirstFocus[0], 'Task 0');
  assert.equal(afterFirstFocus[1], 'Task 1');

  // Focusing Task 599 pins Task 598 so Shift+Tab continues backward in document order.
  const lastCell = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 599"]');
  assert.ok(lastCell);
  act(() => { lastCell.focus(); });
  const afterLastFocus = Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[tabindex="0"]'),
  ).map(c => c.getAttribute('aria-label'));
  assert.equal(afterLastFocus[afterLastFocus.length - 1], 'Task 599');
  assert.equal(afterLastFocus[afterLastFocus.length - 2], 'Task 598');

  // Spacer + row heights must still equal exact LARGE * GANTT_ROW_HEIGHT and keep row 200 at y = 200 * GANTT_ROW_HEIGHT.
  const allTrs = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody tr'));
  let totalHeight = 0;
  let yBeforeRow200 = -1;
  for (const tr of allTrs) {
    if (tr.getAttribute('aria-rowindex') === '201') yBeforeRow200 = totalHeight;
    totalHeight += parseInt(tr.style.height || '0', 10);
  }
  assert.equal(totalHeight, LARGE * GANTT_ROW_HEIGHT);
  assert.equal(yBeforeRow200, 200 * GANTT_ROW_HEIGHT);
});

test('beforeprint mounts all rows synchronously before returning and matchMedia(print) expands without beforeprint', () => {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  let matches = false;
  const origMatchMedia = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query === 'print' ? matches : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        if (query === 'print') listeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        if (query === 'print') listeners.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }),
  });

  try {
    const data = buildSchedule(LARGE);
    seedStore(data, BASE + 4 * HOUR);
    const container = render(<GanttPanel />);

    assert.ok(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length < 60);

    // Dispatch beforeprint OUTSIDE act(): rows and arrows must already be mounted before dispatchEvent returns.
    window.dispatchEvent(new Event('beforeprint'));
    assert.equal(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length,
      LARGE,
      'beforeprint must flushSync all task rows before the event handler returns',
    );
    assert.equal(
      container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path').length,
      LARGE - 1,
      'beforeprint must flushSync all dependency arrows before the event handler returns',
    );

    window.dispatchEvent(new Event('afterprint'));
    assert.ok(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length < 60,
      'afterprint must restore row windowing',
    );

    // matchMedia('print') change without beforeprint must also expand all rows synchronously.
    matches = true;
    for (const cb of listeners) cb({ matches: true, media: 'print' } as MediaQueryListEvent);
    assert.equal(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length,
      LARGE,
      'matchMedia(print) change must mount all rows even without beforeprint',
    );
    assert.equal(
      container.querySelectorAll('[data-testid="gantt-timeline-body"] g > path').length,
      LARGE - 1,
    );

    matches = false;
    for (const cb of listeners) cb({ matches: false, media: 'print' } as MediaQueryListEvent);
    assert.ok(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length < 60,
      'leaving print media must restore windowing',
    );
  } finally {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: origMatchMedia,
    });
  }
});

test('500 vs 501 row threshold, collapse all, and expand all keep panes clamped and mounted', () => {
  // Exact threshold boundary: 500 rows all drawn (0 spacers) vs 501 rows windowed with pinned ends.
  seedStore(buildSchedule(500), BASE + 4 * HOUR);
  const container500 = render(<GanttPanel />);
  assert.equal(container500.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length, 500);
  assert.equal(container500.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr[aria-hidden="true"]').length, 0);
  cleanup();

  seedStore(buildSchedule(501), BASE + 4 * HOUR);
  const container501 = render(<GanttPanel />);
  const rows501 = Array.from(container501.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])'));
  assert.ok(rows501.length < 60, `Expected 501-row schedule to window rows, got ${rows501.length}`);
  assert.equal(rows501[0]?.getAttribute('aria-rowindex'), '1');
  assert.equal(rows501[rows501.length - 1]?.getAttribute('aria-rowindex'), '501');
  const height501 = Array.from(container501.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] tbody tr'))
    .reduce((sum, tr) => sum + parseInt(tr.style.height || '0', 10), 0);
  assert.equal(height501, 501 * GANTT_ROW_HEIGHT);
  cleanup();

  // Collapse all with browser-like clamping (600 rows -> 100 roots, all drawn -> 600 rows windowed again).
  const restoreScrollTop = installBrowserScrollClamping(400);
  try {
    const grouped = buildSchedule(LARGE);
    const expandedRoots = new Set<string>();
    for (let r = 0; r < 100; r++) {
      const rootIdx = r * 6;
      const root = grouped.tasks[rootIdx];
      expandedRoots.add(root.globalId);
      const kids = grouped.tasks.slice(rootIdx + 1, rootIdx + 6);
      root.childGlobalIds = kids.map(k => k.globalId);
      for (const k of kids) k.parentGlobalId = root.globalId;
    }
    seedStore(grouped, BASE + 4 * HOUR, expandedRoots);
    const container = render(<GanttPanel />);
    const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
    const timelinePane = container.querySelector<HTMLElement>('[data-testid="gantt-timeline"]');
    assert.ok(treePane && timelinePane);

    scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);
    assert.equal(timelinePane.scrollTop, 200 * GANTT_ROW_HEIGHT);

    // Collapse all from row 200 -> 100 roots (clamped max scrollTop = 28 + 100*28 + 24 - 400 = 2452).
    act(() => {
      useViewerStore.getState().collapseAllTasks();
    });
    const expectedClamped = 28 + 100 * GANTT_ROW_HEIGHT + 24 - 400;
    assert.equal(treePane.scrollTop, expectedClamped);
    assert.equal(timelinePane.scrollTop, expectedClamped);
    assert.equal(container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr').length, 100);

    // Expand all rows again: panes stay aligned at clamped offset with visible rows mounted.
    act(() => {
      useViewerStore.getState().expandAllTasks();
    });
    const mountedAfterExpand = Array.from(
      container.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])'),
    ).map(tr => Number(tr.getAttribute('aria-rowindex')));
    assert.ok(mountedAfterExpand.includes(90), 'Expected rows around current scrollTop mounted after expandAll');
  } finally {
    restoreScrollTop();
  }
});

test('offscreen hover and selection, scroll-sync echoes, and cancelled drags stay consistent', () => {
  const restoreScrollTop = installBrowserScrollClamping(400);
  try {
    seedStore(buildSchedule(LARGE), BASE + 4 * HOUR);
    const container = render(<GanttPanel />);
    const treePane = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"]');
    const timelinePane = container.querySelector<HTMLElement>('[data-testid="gantt-timeline"]');
    assert.ok(treePane && timelinePane);

    // Select and hover Task 2, then scroll far away to row 200.
    const cell2 = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 2"]');
    assert.ok(cell2);
    click(cell2);
    act(() => {
      cell2.closest('tr')?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    assert.deepEqual(Array.from(useViewerStore.getState().selectedTaskGlobalIds), ['task-2']);

    scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);
    assert.equal(timelinePane.scrollTop, 200 * GANTT_ROW_HEIGHT);

    // Programmatic echo scroll event on synced timeline pane must not bounce back or fight tree scroll.
    act(() => {
      timelinePane.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    assert.equal(treePane.scrollTop, 200 * GANTT_ROW_HEIGHT);

    // Leaving the table clears hover even though the hovered row (Task 2) was unmounted by scrolling.
    act(() => {
      container.querySelector('[data-testid="gantt-task-tree"] table[role="grid"]')?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    assert.equal(useViewerStore.getState().hoveredTaskGlobalId, null);

    // Selection stays intact offscreen, supports multi-select, and still renders selected when scrolled back.
    const cell200 = container.querySelector<HTMLElement>('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 200"]');
    assert.ok(cell200);
    act(() => {
      cell200.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    });
    assert.deepEqual(Array.from(useViewerStore.getState().selectedTaskGlobalIds), ['task-2', 'task-200']);

    // Cancelled row drag offscreen (dragend without drop) unpins the source row cleanly.
    const row200 = cell200.closest('tr');
    assert.ok(row200);
    const dt = { effectAllowed: '', dropEffect: '', setData: () => {} };
    act(() => {
      const startEv = new Event('dragstart', { bubbles: true, cancelable: true });
      Object.defineProperty(startEv, 'dataTransfer', { value: dt });
      row200.dispatchEvent(startEv);
    });
    scrollPane(treePane, 0);
    assert.ok(container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 200"]'));
    const pinnedRow200 = container.querySelector('[data-testid="gantt-task-tree"] tbody tr[aria-rowindex="201"]');
    assert.ok(pinnedRow200);
    act(() => {
      pinnedRow200.dispatchEvent(new Event('dragend', { bubbles: true }));
    });
    assert.equal(
      container.querySelector('[data-testid="gantt-task-tree"] tbody td[aria-label="Task 200"]'),
      null,
      'Cancelled row drag outside the viewport must unpin on dragend',
    );
    assert.equal(
      container.querySelector('[data-testid="gantt-task-tree"] tbody tr[aria-rowindex="3"]')?.getAttribute('aria-selected'),
      'true',
      'Task 2 must remain selected after scrolling away and back',
    );

    // Cancelled bar drag offscreen (pointercancel) rolls back and unpins the bar cleanly.
    const bar2Title = Array.from(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'))
      .find(t => t.textContent?.startsWith('Task 2\n'));
    const shiftRect = bar2Title?.parentElement?.querySelector('rect.cursor-move');
    assert.ok(shiftRect);
    const origStart = useViewerStore.getState().scheduleData?.tasks[2]?.taskTime?.scheduleStart;
    act(() => {
      shiftRect.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
    });
    scrollPane(treePane, 200 * GANTT_ROW_HEIGHT);
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 240 }));
      window.dispatchEvent(new Event('pointercancel'));
    });
    assert.equal(
      useViewerStore.getState().scheduleData?.tasks[2]?.taskTime?.scheduleStart,
      origStart,
      'pointercancel outside the viewport must roll back the bar time',
    );
    assert.equal(
      Array.from(container.querySelectorAll('[data-testid="gantt-timeline-body"] g > title'))
        .some(t => t.textContent?.startsWith('Task 2\n')),
      false,
      'Cancelled bar drag must unpin the offscreen bar',
    );
  } finally {
    restoreScrollTop();
  }
});

const paneOf = (container: HTMLElement, id: 'gantt-task-tree' | 'gantt-timeline') => {
  const pane = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  assert.ok(pane);
  return pane;
};
const drawnRows = (root: ParentNode) => root.querySelectorAll('[data-testid="gantt-task-tree"] tbody tr:not([aria-hidden])').length;

for (const rows of [400, LARGE]) {
  test(`both panes end where the last scroll went when two come before React renders, ${rows} rows`, () => {
    seedStore(buildSchedule(rows), BASE);
    const container = render(<GanttPanel />);
    const tree = paneOf(container, 'gantt-task-tree'), timeline = paneOf(container, 'gantt-timeline');
    for (const [pane, others] of [[tree, timeline], [timeline, tree]]) {
      act(() => {
        for (const top of [300, 900]) {
          pane.scrollTop = top;
          pane.dispatchEvent(new Event('scroll'));
        }
      });
      assert.deepEqual([pane.scrollTop, others.scrollTop], [900, 900]);
      scrollPane(pane, 0);
    }
    act(() => {
      tree.scrollTop = 150;
      tree.dispatchEvent(new Event('scroll'));
      timeline.scrollTop = 300;
      timeline.dispatchEvent(new Event('scroll'));
    });
    assert.equal(tree.scrollTop, timeline.scrollTop);
  });
}

test('a large schedule in a window of its own is printed in full and fills a higher window', () => {
  const view = new Window({ height: 400 }) as unknown as globalThis.Window & typeof globalThis;
  const host = view.document.createElement('div');
  view.document.body.append(host);
  seedStore(buildSchedule(LARGE), BASE);
  render(createPortal(<GanttPanel />, host));
  const before = drawnRows(host);
  assert.ok(before < 60, `${before} rows`);
  window.dispatchEvent(new Event('beforeprint'));
  assert.equal(drawnRows(host), before, 'the print of the main window is not its print');
  view.dispatchEvent(new view.Event('beforeprint'));
  assert.equal(drawnRows(host), LARGE);
  view.dispatchEvent(new view.Event('afterprint'));
  assert.equal(drawnRows(host), before);
  act(() => {
    Object.defineProperty(view, 'innerHeight', { value: 2000, configurable: true });
    view.dispatchEvent(new view.Event('resize'));
  });
  assert.ok(drawnRows(host) > 2000 / GANTT_ROW_HEIGHT);
});

test('the rows that set the column widths stay in the page', (t) => {
  // happy-dom has no canvas: capital letters twice as wide as small ones.
  t.mock.method(HTMLCanvasElement.prototype, 'getContext', () => ({ measureText: (text: string) => ({ width: text.replace(/[A-Z]/g, 'nn').length }) }));
  const data = buildSchedule(LARGE);
  data.tasks[300].name = 'INSTALL DUCTWORK AND MAIN RISERS';
  for (let i = 310; i < 315; i++) data.tasks[i].name = 'install the fittings and little details';
  const time = data.tasks[400].taskTime;
  assert.ok(time);
  time.scheduleDuration = 'P1234D';
  seedStore(data, BASE);
  const container = render(<GanttPanel />);
  const drawn = () => Array.from(container.querySelectorAll('tr[aria-rowindex]'), (row) => row.getAttribute('aria-rowindex'));
  assert.ok(drawn().includes('301') && drawn().includes('401'));
  scrollPane(paneOf(container, 'gantt-task-tree'), 550 * GANTT_ROW_HEIGHT);
  assert.ok(drawn().includes('301') && drawn().includes('401'));
});

test('the timeline reaches its own end, which its scrollbar puts below the end of the tree', () => {
  seedStore(buildSchedule(LARGE), BASE);
  const container = render(<GanttPanel />);
  const tree = paneOf(container, 'gantt-task-tree'), timeline = paneOf(container, 'gantt-timeline');
  const end = 16_000;
  let top = 0;
  Object.defineProperty(tree, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = Math.min(value, end); } });
  scrollPane(timeline, end + 15);
  assert.deepEqual([tree.scrollTop, timeline.scrollTop], [end, end + 15]);
  // The browser reports the tree's own move a little later, and again with a sideways scroll.
  for (let i = 0; i < 2; i++) act(() => { tree.dispatchEvent(new Event('scroll')); });
  assert.deepEqual([tree.scrollTop, timeline.scrollTop], [end, end + 15]);
  // The tree is still scrolled by hand, also back to the very same place.
  for (const by of [end - 64, end]) {
    scrollPane(tree, by);
    assert.deepEqual([tree.scrollTop, timeline.scrollTop], [by, by]);
  }
});

test('up to 500 rows the page is as it was: no counts, no spacers, and moving the focus renders nothing', () => {
  const reads = new Map<string, number>();
  seedStore(buildSchedule(100, { countMilestoneReads: reads }), BASE);
  const container = render(<GanttPanel />);
  assert.equal(container.querySelector('[aria-rowcount], [aria-rowindex], tbody tr[aria-hidden]'), null);
  const cells = container.querySelectorAll<HTMLElement>('[data-testid="gantt-task-tree"] td[tabindex="0"]');
  reads.clear();
  act(() => { cells[3].focus(); });
  act(() => { cells[4].focus(); });
  assert.equal(document.activeElement, cells[4]);
  assert.equal(reads.size, 0);
});
