/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { IfcDataStore, ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, click, render, renderCommits } from '@/test/render.js';
import { GanttDragTooltip } from './GanttDragTooltip.js';
import { GanttPanel } from './GanttPanel.js';
import { GanttTaskBar } from './GanttTaskBar.js';
import { GanttTaskTree } from './GanttTaskTree.js';
import { GenerateAdvancedPanel } from './GenerateAdvancedPanel.js';
import { GenerateScheduleDialog } from './GenerateScheduleDialog.js';
import { HeightStrategyPanel } from './HeightStrategyPanel.js';
import type { FlattenedTask } from './schedule-utils.js';
import { useGanttBarDrag } from './useGanttBarDrag.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

const DAY = 86_400_000;
const RANGE_START = Date.parse('2025-01-01T00:00:00Z');
const RANGE_END = RANGE_START + 10 * DAY;

function makeTask(id: string, overrides: Partial<ScheduleTaskInfo> = {}): ScheduleTaskInfo {
  return {
    expressId: 1,
    globalId: id,
    name: `Task ${id}`,
    isMilestone: false,
    childGlobalIds: [],
    productExpressIds: [],
    productGlobalIds: [],
    controllingScheduleGlobalIds: [],
    taskTime: {
      scheduleStart: '2025-01-02T00:00:00',
      scheduleFinish: '2025-01-04T00:00:00',
      scheduleDuration: 'P2D',
      completion: 50,
    },
    ...overrides,
  };
}

function oneStoreyStore(): IfcDataStore {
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
      getName: (id: number) => (id === 100 ? 'Ground' : 'Wall A'),
      getGlobalId: (id: number) => (id === 100 ? 'storey-0000' : 'wall-A'),
    },
  } as unknown as IfcDataStore;
}

test('GanttDragTooltip uses semantic info-border and popover tokens without sky palette classes', () => {
  const container = render(
    <GanttDragTooltip
      live={{
        taskGlobalId: 't1',
        mode: 'shift',
        liveStartMs: RANGE_START,
        liveFinishMs: RANGE_START + 2 * DAY,
      }}
    />,
  );
  const output = container.querySelector('output');
  assert.ok(output, 'Expected <output> tooltip');
  assert.match(output.className, /\bborder-info-border\b/);
  assert.match(output.className, /\bbg-popover\b/);
  assert.match(output.className, /\btext-popover-foreground\b/);
  assert.doesNotMatch(output.className, /\bsky-/);
});

test('GanttTaskBar uses CSS custom property tokens instead of raw hex literals', () => {
  const selectedIds: Array<string> = [];
  const normalTask = makeTask('normal');
  const criticalTask = makeTask('crit', {
    expressId: 2,
    taskTime: { scheduleStart: '2025-01-02T00:00:00', scheduleFinish: '2025-01-04T00:00:00', isCritical: true, completion: 40 },
  });
  const milestoneTask = makeTask('mile', { expressId: 3, isMilestone: true });

  const container = render(
    <svg width={600} height={140}>
      <GanttTaskBar
        task={normalTask}
        rowIndex={0}
        start={RANGE_START + DAY}
        finish={RANGE_START + 3 * DAY}
        rangeStart={RANGE_START}
        rangeEnd={RANGE_END}
        pixelWidth={600}
        playbackTime={RANGE_START + 5 * DAY}
        isSelected={false}
        isDragging={true}
        onHover={() => {}}
        onSelect={(id) => selectedIds.push(id)}
        onPointerDown={() => {}}
      />
      <GanttTaskBar
        task={criticalTask}
        rowIndex={1}
        start={RANGE_START + DAY}
        finish={RANGE_START + 3 * DAY}
        rangeStart={RANGE_START}
        rangeEnd={RANGE_END}
        pixelWidth={600}
        playbackTime={RANGE_START + 5 * DAY}
        isSelected={true}
        isDragging={false}
        onHover={() => {}}
        onSelect={(id) => selectedIds.push(id)}
        onPointerDown={() => {}}
      />
      <GanttTaskBar
        task={milestoneTask}
        rowIndex={2}
        start={RANGE_START + 4 * DAY}
        finish={RANGE_START + 4 * DAY}
        rangeStart={RANGE_START}
        rangeEnd={RANGE_END}
        pixelWidth={600}
        playbackTime={RANGE_START + 5 * DAY}
        isSelected={false}
        isDragging={false}
        onHover={() => {}}
        onSelect={(id) => selectedIds.push(id)}
        onPointerDown={() => {}}
      />
    </svg>,
  );

  const svg = container.querySelector('svg');
  assert.ok(svg);
  assert.doesNotMatch(svg.innerHTML, /#[0-9a-fA-F]{3,8}/);

  const rects = Array.from(svg.querySelectorAll('rect'));
  const fills = rects.map((r) => r.getAttribute('fill') ?? '');
  const strokes = rects.map((r) => r.getAttribute('stroke') ?? '');
  assert.ok(fills.includes('var(--color-overlay-accent)'));
  assert.ok(fills.includes('var(--color-status-danger)'));
  assert.ok(fills.includes('var(--color-scrim)'));
  assert.ok(strokes.includes('var(--color-status-info)'));
  assert.ok(strokes.includes('var(--color-foreground)'));

  const diamond = svg.querySelector('polygon');
  assert.ok(diamond);
  assert.equal(diamond.getAttribute('fill'), 'var(--color-status-warn)');

  const groups = Array.from(svg.querySelectorAll('g'));
  click(groups[0]);
  assert.deepEqual(selectedIds, ['normal']);
});

test('GanttTaskTree adopts Button primitives and status/danger tokens', () => {
  const expanded: string[] = [];
  let cleared = 0;

  const rows: FlattenedTask[] = [
    { task: makeTask('parent', { childGlobalIds: ['child'] }), depth: 0, hasChildren: true, expanded: false },
    { task: makeTask('milestone', { isMilestone: true }), depth: 1, hasChildren: false, expanded: false },
    { task: makeTask('critical', { taskTime: { isCritical: true } }), depth: 1, hasChildren: false, expanded: false },
  ];

  const container = render(
    <GanttTaskTree
      rows={rows}
      selectedGlobalIds={new Set(['critical'])}
      hoveredGlobalId={null}
      onToggleExpand={(id) => expanded.push(id)}
      onSelect={() => {}}
      onBackgroundClick={() => { cleared += 1; }}
      onHover={() => {}}
      scrollTop={0}
      onScroll={() => {}}
    />,
  );

  assert.doesNotMatch(container.innerHTML, /\b(?:amber|red)-[0-9]/);
  const buttons = Array.from(container.querySelectorAll('button'));
  assert.equal(buttons.length, 2);

  const [expandButton, clearButton] = buttons;
  const expandClasses = expandButton.className.trim().split(/\s+/);
  assert.ok(expandClasses.includes('rounded-none'));
  assert.ok(expandClasses.includes('text-muted-foreground'));
  assert.ok(expandClasses.includes('hover:text-foreground'));
  assert.ok(expandClasses.includes('[&_svg]:size-3'));
  assert.ok(!expandClasses.includes('[&_svg]:size-4'));

  const clearClasses = clearButton.className.trim().split(/\s+/);
  assert.ok(clearClasses.includes('rounded-none'));
  assert.ok(clearClasses.includes('hover:bg-transparent'));
  assert.ok(clearClasses.includes('focus-visible:outline-solid'));
  assert.ok(!clearClasses.includes('focus-visible:outline-none'));

  assert.ok(container.querySelector('svg.text-status-warn.fill-status-warn'));
  assert.ok(container.querySelector('svg.text-status-danger.fill-status-danger'));
  assert.ok(container.querySelector('span.text-danger'));

  click(expandButton);
  click(clearButton);
  assert.deepEqual(expanded, ['parent']);
  assert.equal(cleared, 1);
});

test('GanttPanel, GanttToolbar, and GanttTimeline use HiddenFileInput, Input range, scale tokens, and CSS cursor stroke', () => {
  const scheduleData: ScheduleExtraction = {
    tasks: [makeTask('t1', { expressId: 0 })],
    workSchedules: [],
    sequences: [],
    hasSchedule: true,
  };
  useViewerStore.setState({
    ifcDataStore: oneStoreyStore(),
    scheduleData,
    scheduleRange: { start: RANGE_START, end: RANGE_END, synthetic: true },
    playbackTime: RANGE_START + 2 * DAY,
    ganttTimeScale: 'day',
    selectedTaskGlobalIds: new Set(['t1']),
    scheduleIsEdited: true,
    scheduleSourceModelId: '__legacy__',
  });

  const container = render(<GanttPanel />);

  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(fileInput, 'Expected <HiddenFileInput> file element');
  assert.equal(fileInput.className, 'hidden');

  const toolbarHtml = container.innerHTML;
  assert.doesNotMatch(toolbarHtml, /\bamber-|#0ea5e9|rgba\(/);
  assert.doesNotMatch(toolbarHtml, /\b(?:min-w-\[240px\]|w-\[180px\]|w-\[110px\]|w-\[90px\])\b/);
  assert.ok(container.querySelector('.min-w-60'));
  assert.ok(container.querySelector('.w-45'));
  assert.ok(container.querySelector('.w-27\\.5'));
  assert.ok(container.querySelector('.w-22\\.5'));
  assert.ok(container.querySelector('span.text-warn'));

  const sliders = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="range"]'));
  assert.equal(sliders.length, 2);
  for (const slider of sliders) {
    const classes = slider.className.trim().split(/\s+/);
    assert.ok(classes.includes('border-0'));
    assert.ok(classes.includes('shadow-none'));
    assert.ok(classes.includes('accent-primary'));
  }

  const timeline = container.querySelector('[data-testid="gantt-timeline"]');
  assert.ok(timeline);
  const timelineSlider = timeline.querySelector<HTMLInputElement>('[data-testid="gantt-timeline-slider"]');
  assert.ok(timelineSlider, 'Expected GanttTimeline range slider');
  const sliderClasses = timelineSlider.className.trim().split(/\s+/);
  assert.ok(sliderClasses.includes('focus-visible:outline-solid'));
  assert.ok(!sliderClasses.includes('focus-visible:outline-none'));
  const cursorLine = Array.from(timeline.querySelectorAll('line')).find(
    (line) => line.getAttribute('stroke-dasharray') === '4 2',
  );
  assert.ok(cursorLine, 'Expected GanttTimeline playback cursor line');
  assert.equal(cursorLine.getAttribute('stroke'), 'var(--color-status-info)');
});

test('GenerateScheduleDialog, GenerateAdvancedPanel, and HeightStrategyPanel use semantic warn tokens, Buttons, and Input range', () => {
  useViewerStore.setState({ ifcDataStore: null, models: new Map(), activeModelId: null });
  render(<GenerateScheduleDialog open onOpenChange={() => {}} />);

  const emptyHtml = document.body.innerHTML;
  assert.doesNotMatch(emptyHtml, /\bamber-/);
  assert.ok(document.body.querySelector('.border-warn-border.bg-warn-surface'));
  assert.ok(document.body.querySelector('svg.text-warn'));

  cleanup();
  useViewerStore.setState({ ifcDataStore: oneStoreyStore() });
  render(<GenerateScheduleDialog open onOpenChange={() => {}} />);

  const strategyButtons = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
  assert.equal(strategyButtons.length, 5);
  for (const button of strategyButtons) {
    const classes = button.className.trim().split(/\s+/);
    assert.ok(classes.includes('whitespace-normal'));
    assert.ok(classes.includes('font-normal'));
  }
  const disabledStrategy = strategyButtons.find((b) => b.disabled);
  assert.ok(disabledStrategy);
  assert.match(disabledStrategy.className, /\bdisabled:pointer-events-auto\b/);
  assert.match(disabledStrategy.className, /\bdisabled:opacity-60\b/);

  cleanup();
  let advancedOpen = false;
  let tol = 2;
  let subgroup: 'none' | 'class' | 'type' | 'name' = 'none';
  const advContainer = render(
    <div>
      <GenerateAdvancedPanel
        open={advancedOpen}
        onOpenChange={(next) => { advancedOpen = next; }}
        strategy="IfcBuildingStorey"
        lagDays={0}
        predefinedType="CONSTRUCTION"
        scheduleName=""
        linkSequences={true}
        skipEmptyGroups={true}
        onChange={() => {}}
        createWorkPlan={false}
        onCreateWorkPlanChange={() => {}}
        workPlanName=""
        onWorkPlanNameChange={() => {}}
      />
      <HeightStrategyPanel
        heightTolerance={tol}
        elementZSubgroup={subgroup}
        onHeightToleranceChange={(v) => { tol = v; }}
        onSubgroupChange={(s) => { subgroup = s; }}
      />
    </div>,
  );

  const advToggle = advContainer.querySelector<HTMLButtonElement>('button[aria-expanded]');
  assert.ok(advToggle);
  assert.match(advToggle.className, /\bjustify-start\b/);
  assert.match(advToggle.className, /\bwhitespace-normal\b/);
  click(advToggle);
  assert.equal(advancedOpen, true);

  const tolSlider = advContainer.querySelector<HTMLInputElement>('#gen-tol');
  assert.ok(tolSlider);
  assert.match(tolSlider.className, /\bborder-0\b/);
  assert.match(tolSlider.className, /\bshadow-none\b/);

  const subgroupButtons = Array.from(advContainer.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
  assert.equal(subgroupButtons.length, 4);
  for (const button of subgroupButtons) {
    assert.match(button.className, /\bwhitespace-normal\b/);
  }
  click(subgroupButtons[1]);
  assert.equal(subgroup, 'class');
});

function DragHarness({ scale }: { scale: 'day' | 'week' }) {
  const drag = useGanttBarDrag({
    range: { start: RANGE_START, end: RANGE_END, synthetic: false },
    pixelWidth: 300,
    scale,
  });
  return (
    <svg>
      <rect
        data-testid="drag-bar"
        onPointerDown={(event) => drag.onPointerDown(event, 'task-1', 'shift')}
      />
    </svg>
  );
}

function spyPointerMoveListeners(): { active: Set<EventListenerOrEventListenerObject>; restore: () => void } {
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  const active = new Set<EventListenerOrEventListenerObject>();

  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (type === 'pointermove') active.add(listener);
    return origAdd(type, listener, options);
  }) as typeof window.addEventListener;

  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => {
    if (type === 'pointermove') active.delete(listener);
    return origRemove(type, listener, options);
  }) as typeof window.removeEventListener;

  return {
    active,
    restore: () => {
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    },
  };
}

test('useGanttBarDrag removes the exact pointermove listener when scale changes before drag', () => {
  const task = makeTask('task-1');
  const data: ScheduleExtraction = { tasks: [task], workSchedules: [], sequences: [], hasSchedule: true };
  useViewerStore.setState({
    scheduleData: data,
    scheduleUndoStack: [],
    scheduleRedoStack: [],
    scheduleTransaction: { active: false, label: '', pushedAt: -1 },
  });

  const spy = spyPointerMoveListeners();
  try {
    const { container, rerender } = renderCommits(<DragHarness scale="day" />, () => null);
    rerender(<DragHarness scale="week" />);
    const bar = container.querySelector('[data-testid="drag-bar"]');
    assert.ok(bar);

    act(() => {
      bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 50 }));
    });
    assert.equal(spy.active.size, 1, 'Expected pointermove listener during drag');

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 110 }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 110 }));
    });

    assert.equal(
      spy.active.size,
      0,
      'Expected exact pointermove listener added at pointerdown to be removed on pointerup after scale change',
    );
  } finally {
    spy.restore();
  }
});

test('useGanttBarDrag aborts the open schedule transaction and detaches listeners on unmount mid-drag', () => {
  const task = makeTask('task-1');
  const data: ScheduleExtraction = { tasks: [task], workSchedules: [], sequences: [], hasSchedule: true };
  useViewerStore.setState({
    scheduleData: data,
    scheduleUndoStack: [],
    scheduleRedoStack: [],
    scheduleTransaction: { active: false, label: '', pushedAt: -1 },
  });

  const spy = spyPointerMoveListeners();
  try {
    const container = render(<DragHarness scale="day" />);
    const bar = container.querySelector('[data-testid="drag-bar"]');
    assert.ok(bar);

    act(() => {
      bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 50 }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 110 }));
    });
    assert.equal(useViewerStore.getState().scheduleTransaction.active, true);
    assert.equal(spy.active.size, 1);
    assert.notEqual(
      useViewerStore.getState().scheduleData?.tasks[0]?.taskTime?.scheduleStart,
      task.taskTime?.scheduleStart,
    );

    cleanup();

    assert.equal(spy.active.size, 0, 'Expected unmount mid-drag to detach pointermove listener');
    assert.equal(
      useViewerStore.getState().scheduleTransaction.active,
      false,
      'Expected unmount mid-drag to abort open schedule transaction',
    );
    assert.equal(
      useViewerStore.getState().scheduleData?.tasks[0]?.taskTime?.scheduleStart,
      task.taskTime?.scheduleStart,
      'Expected unmount mid-drag to roll back tentative task time edits',
    );
  } finally {
    spy.restore();
  }
});
