/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13128 — task edits and derived dates never write a date outside years
 * 0000-9999. Before, `toIsoUtc` wrote `NaN-NaN-…` past the Date range and an
 * unparseable `10239-…` beyond year 9999, and those strings were committed.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { parseIsoDate, reconcileTaskTime, toIsoUtc } from './schedule-edit-helpers.js';
import { taskFinishIso } from './schedule-task-dates.js';
import { createScheduleSlice, type ScheduleSlice } from './scheduleSlice.js';

const task = (globalId: string, taskTime: ScheduleTaskInfo['taskTime']): ScheduleTaskInfo => ({
  expressId: 1, globalId, name: globalId, isMilestone: false, childGlobalIds: [],
  productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [], taskTime,
});

function storeWith(...tasks: ScheduleTaskInfo[]) {
  const store = create<ScheduleSlice>()((set, get, api) => createScheduleSlice(set, get, api));
  store.getState().setScheduleData({ hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks });
  return store;
}

const parses = (iso: string | undefined) => iso !== undefined && parseIsoDate(iso) !== undefined;

describe('#13128 schedule dates stay in years 0000-9999', () => {
  it('toIsoUtc refuses a time it cannot write and pads years below 1000', () => {
    assert.equal(toIsoUtc(Date.UTC(10000, 0, 1)), undefined);
    assert.equal(toIsoUtc(9e15), undefined);
    assert.equal(toIsoUtc(Number.NaN), undefined);
    assert.equal(toIsoUtc(Date.UTC(999, 4, 1, 8)), '0999-05-01T08:00:00');
  });

  it('a derived finish outside the range is refused, not written', () => {
    const start = '2026-01-01T08:00:00Z';
    assert.equal(reconcileTaskTime({ scheduleStart: start, scheduleDuration: 'P3000000D' }), null);
    assert.equal(reconcileTaskTime({ scheduleStart: start, scheduleDuration: 'P999999999D' }), null);
    assert.equal(reconcileTaskTime({ scheduleStart: start, scheduleDuration: 'P3000000D' }, true), null);
  });

  it('a duration edit that would end past year 9999 leaves the task unchanged', () => {
    const before = { scheduleStart: '2026-01-01T08:00:00', scheduleFinish: '2026-01-06T08:00:00', scheduleDuration: 'P5D' };
    const store = storeWith(task('a', before));
    store.getState().updateTaskTime('a', { scheduleStart: before.scheduleStart, scheduleDuration: 'P3000000D', scheduleFinish: undefined });
    assert.deepEqual(store.getState().scheduleData!.tasks[0].taskTime, before);
  });

  it('a supplied start or finish with an unparseable, expanded or out-of-range year leaves the task unchanged', () => {
    const before = { scheduleStart: '2026-01-01T08:00:00', scheduleFinish: '2026-01-06T08:00:00', scheduleDuration: 'P5D' };
    const store = storeWith(task('a', before));
    store.getState().updateTaskTime('a', { scheduleFinish: '+010000-01-01T00:00:00' });
    store.getState().updateTaskTime('a', { scheduleStart: '+002026-01-02T08:00:00' });
    store.getState().updateTaskTime('a', { scheduleStart: '-000001-12-30T08:00:00' });
    store.getState().updateTaskTime('a', { scheduleStart: '10239-01-01T08:00:00' });
    assert.deepEqual(store.getState().scheduleData!.tasks[0].taskTime, before);
  });

  it('a derived finish past the range is not reported as a date', () => {
    const endless = task('a', { scheduleStart: '2026-01-01T08:00:00Z', scheduleDuration: 'P999999999D' });
    assert.equal(taskFinishIso(endless), undefined);
  });

  it('a task added after a predecessor ending in year 9999 starts on a writable date', () => {
    const store = storeWith(task('a', { scheduleStart: '9999-12-30T08:00:00', scheduleFinish: '9999-12-31T08:00:00' }));
    const gid = store.getState().addTask({ afterGlobalId: 'a', durationDays: 5 });
    const added = store.getState().scheduleData!.tasks.find(t => t.globalId === gid)!;
    assert.ok(parses(added.taskTime?.scheduleStart), added.taskTime?.scheduleStart);
    assert.ok(parses(added.taskTime?.scheduleFinish), added.taskTime?.scheduleFinish);
    const schedule = store.getState().scheduleData!.workSchedules[0];
    assert.ok(parses(schedule.finishTime), schedule.finishTime);
  });

  it('a task added after a predecessor ending before year 0000 starts on a writable date', () => {
    const store = storeWith(task('a', { scheduleStart: '-000001-12-29T08:00:00Z', scheduleFinish: '-000001-12-30T08:00:00Z' }));
    const gid = store.getState().addTask({ afterGlobalId: 'a', durationDays: 5 });
    const added = store.getState().scheduleData!.tasks.find(t => t.globalId === gid)!;
    assert.ok(parses(added.taskTime?.scheduleStart), added.taskTime?.scheduleStart);
    assert.ok(parses(added.taskTime?.scheduleFinish), added.taskTime?.scheduleFinish);
  });
});
