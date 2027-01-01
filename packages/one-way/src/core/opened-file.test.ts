/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseFile } from '../../contract/house.js';
import { open } from '../index.js';
import { fileOf } from '../model.js';
import { Reports } from './reports.js';

it('each change makes a new state; one that fails leaves the state as it was', async () => {
  const file = fileOf(await open(houseFile(), { shapes: 'none' }));
  const first = await file.now();
  const same = { edits: first.edits, ids: first.ids };
  const order: number[] = [];
  const second = file.change(async (before) => { await Promise.resolve(); order.push(before.revision); return same; });
  const failed = file.change(async (before) => { order.push(before.revision); throw new Error('no'); });
  const third = file.change(async (before) => { order.push(before.revision); return same; });
  await expect(failed).rejects.toThrow('no');
  expect([(await second).revision, (await third).revision, (await file.now()).revision]).toEqual([1, 2, 2]);
  expect(order).toEqual([0, 1, 1]);
  expect([first.revision, (await file.now()).store === first.store]).toEqual([0, true]);
});

const problem = (message: string) => ({ code: 'not-read' as const, message, ids: [] });

it('reports are complete only when all work is done, also work that was added meanwhile', async () => {
  const reports = new Reports();
  const later = async (then: () => void) => { await new Promise((resolve) => { setTimeout(resolve, 2); }); then(); };
  reports.expect(later(() => {
    reports.add(problem('one'));
    reports.expect(later(() => reports.add(problem('two'))));
  }));
  expect(reports.soFar()).toEqual([]);
  expect((await reports.all()).map(({ message }) => message)).toEqual(['one', 'two']);
});

it('if a check breaks, nobody gets a list that looks complete', async () => {
  const reports = new Reports();
  reports.expect(Promise.reject(new Error('engine stopped')));
  await expect(reports.all()).rejects.toThrow('engine stopped');
});
