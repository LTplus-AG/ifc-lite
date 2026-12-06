/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TaskEditCard's text drafts follow the store when the task changes under
 * them (switching task, undo) and are left alone otherwise (#12220: the sync
 * moved from a side effect inside useMemo to a conditional setState during
 * render). A field being typed into keeps its draft through its own debounced
 * commit and re-seeds on blur (#12306).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { advance, blur, cleanup, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { TaskEditCard } from './TaskEditCard.js';

type ScheduleData = ReturnType<typeof useViewerStore.getState>['scheduleData'];

const BOTH_DATES = { scheduleStart: '2024-01-01T00:00:00', scheduleFinish: '2024-02-01T00:00:00' };
/**
 * A start and a duration but no finish. A duration commit on a task with both
 * dates is discarded by the store (#12396), so only this shape shows the typed
 * duration reaching the store.
 */
const START_AND_DURATION = { scheduleStart: '2024-01-01T00:00:00', scheduleDuration: 'P31D' };

function task(globalId: string, name: string, taskTime: object = BOTH_DATES) {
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
    taskTime,
  };
}

function field(container: HTMLElement, id: string): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  assert.ok(input, `the ${id} field must render`);
  return input;
}

function nameInput(container: HTMLElement): HTMLInputElement {
  return field(container, 'task-name');
}

const storedTime = () => useViewerStore.getState().scheduleData?.tasks[0].taskTime;
/** Each time commit pushes one undo snapshot, so this counts the commits that ran. */
const commits = () => useViewerStore.getState().scheduleUndoStack.length;
/** Past the card's 200 ms time-commit debounce. */
const pastDebounce = () => advance(260);

function seed(t1Time?: object) {
  useViewerStore.setState({
    editEnabled: true,
    scheduleData: { tasks: [task('t1', 'Foundations', t1Time), task('t2', 'Walls')], workSchedules: [] } as unknown as ScheduleData,
    scheduleUndoStack: [],
    selectedEntityIds: new Set(),
  });
}

beforeEach(() => seed());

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

describe('TaskEditCard: a debounced commit does not rewrite the field being typed in (#12306)', () => {
  it('Duration keeps a typed 0 after its commit', async () => {
    seed(START_AND_DURATION);
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    type(field(container, 'task-dur'), '0');
    await pastDebounce();
    assert.equal(storedTime()?.scheduleDuration, 'PT0S', 'the 0-day duration was committed');
    assert.equal(field(container, 'task-dur').value, '0');
  });

  it('Duration keeps "1." through its commit, so the next keystroke gives 1.5', async () => {
    seed(START_AND_DURATION);
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    type(field(container, 'task-dur'), '1.');
    await pastDebounce();
    assert.equal(storedTime()?.scheduleDuration, 'P1D', 'the 1-day duration was committed');
    assert.equal(field(container, 'task-dur').value, '1.');
    type(field(container, 'task-dur'), '1.5');
    await pastDebounce();
    // The first commit wrote a finish, so the store now keeps it over the new duration (#12396).
    assert.equal(commits(), 2, 'the 1.5-day duration was committed');
    assert.equal(field(container, 'task-dur').value, '1.5');
  });

  it('a pending time commit leaves the Name draft alone, and the edited Start keeps its draft', async () => {
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    type(field(container, 'task-start'), '2024-01-03T00:00');
    type(nameInput(container), 'Footings');
    await pastDebounce();
    assert.equal(storedTime()?.scheduleStart, '2024-01-03T00:00:00', 'the start edit was committed');
    assert.equal(nameInput(container).value, 'Footings');
    assert.equal(field(container, 'task-start').value, '2024-01-03T00:00');
  });

  it('a field not being edited follows the store: Duration shows what a Start commit derives', async () => {
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    assert.equal(field(container, 'task-dur').value, '31');
    type(field(container, 'task-start'), '2024-01-11T00:00');
    await pastDebounce();
    assert.equal(field(container, 'task-dur').value, '21');
  });

  it('blur re-seeds the field from the store, including after a refused commit', async () => {
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    // A finish before the start is refused by the store; the typed draft stays until blur.
    type(field(container, 'task-finish'), '2023-12-01T00:00');
    await pastDebounce();
    assert.equal(storedTime()?.scheduleFinish, '2024-02-01T00:00:00');
    assert.equal(field(container, 'task-finish').value, '2023-12-01T00:00');
    blur(field(container, 'task-finish'));
    assert.equal(field(container, 'task-finish').value, '2024-02-01T00:00');
  });

  it('undo after a committed time edit shows the restored value', () => {
    const container = render(<TaskEditCard taskGlobalId="t1" />);
    type(field(container, 'task-start'), '2024-01-11T00:00');
    blur(field(container, 'task-start'));
    assert.equal(storedTime()?.scheduleStart, '2024-01-11T00:00:00');
    act(() => useViewerStore.getState().undoScheduleEdit());
    assert.equal(field(container, 'task-start').value, '2024-01-01T00:00');
    assert.equal(field(container, 'task-dur').value, '31');
  });
});
