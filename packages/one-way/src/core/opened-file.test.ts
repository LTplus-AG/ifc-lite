/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { houseFile, ID } from '../../contract/house.js';
import { open } from '../index.js';
import { fileOf } from '../model.js';
import type { FileData } from './opened-file.js';
import { Reports } from './reports.js';

const edited = (data: FileData, touched: ReadonlySet<number> | null = null) => ({ ...data, touched });
const opened = async () => fileOf(await open(houseFile(), { shapes: 'none' }));

it('each change makes a new state; one that fails leaves the state as it was', async () => {
  const file = await opened();
  const first = await file.now();
  const order: number[] = [];
  const second = file.change(async (before) => { await Promise.resolve(); order.push(before.revision); return edited(first); });
  const failed = file.change(async (before) => { order.push(before.revision); throw new Error('no'); });
  const third = file.change(async (before) => { order.push(before.revision); return edited(first); });
  await expect(failed).rejects.toThrow('no');
  expect([(await second).revision, (await third).revision, (await file.now()).revision]).toEqual([1, 2, 2]);
  expect(order).toEqual([0, 1, 1]);
  expect(first.revision).toBe(0);
});

it('going back gives the very same state again, and refuses after a later change', async () => {
  const file = await opened();
  const first = await file.now();
  const second = await file.change(async () => edited(first));
  const third = await file.change(async () => edited(first));
  expect(await file.goBack(second, first)).toBe(false);
  expect(await file.now()).toBe(third);
  expect(await file.goBack(third, second)).toBe(true);
  expect(await file.goBack(second, first)).toBe(true);
  expect(await file.now()).toBe(first);
});

it('problems of an older state are not those of the new one', async () => {
  const file = await opened();
  const first = await file.now();
  first.reports.add(problem('stair not drawn'));
  const second = await file.change(async () => edited(first));
  expect([first.reports.soFar().length, second.reports.soFar().length]).toEqual([1, 0]);
});

it('tells who listens about each edit and undo, with what was touched, and about nothing else', async () => {
  const file = await opened();
  const first = await file.now();
  const heard: [number, number[] | null][] = [];
  const stop = file.onChange((state, touched) => { heard.push([state.revision, touched && [...touched]]); });
  expect(file.untouched()).toBe(true);
  const change = file.change(async () => edited(first, new Set([7])));
  expect(file.untouched()).toBe(false);
  const second = await change;
  await expect(file.change(async () => { throw new Error('no'); })).rejects.toThrow('no');
  const third = await file.change(async () => edited(second));
  expect(await file.goBack(second, first)).toBe(false);
  await file.goBack(third, second);
  await file.goBack(second, first);
  await file.goBack(second, first);
  expect(heard).toEqual([[1, [7]], [2, null], [1, null], [0, [7]]]);
  stop();
  expect((await file.change(async () => edited(first))).revision).toBe(3);
  expect(heard).toHaveLength(4);
});

it('an edit that leaves all elements and their ids alone keeps the table of ids, and what was said about them', async () => {
  const file = await opened();
  const first = await file.now();
  const second = await file.change(async () => ({ ...edited(first), sameObjects: true }));
  const third = await file.change(async () => edited(first));
  expect(second.ids).toBe(first.ids);
  expect(third.ids).not.toBe(first.ids);
  expect(second.reports.soFar()).toEqual(first.reports.soFar());
});

it('old states go as soon as nobody can undo to them any more', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const file = await opened();
  const data = await file.now().then(({ store, scan, messages }) => ({ store, scan, messages }));
  const old: WeakRef<object>[] = [];
  for (let i = 0; i < 3; i++) {
    old.push(...await file.now().then((state) => [new WeakRef<object>(state), new WeakRef<object>(state.ids)]));
    await file.change(async () => edited(data));
  }
  await new Promise((done) => { setTimeout(done, 10); });
  collect();
  expect(old.map((ref) => ref.deref() === undefined)).toEqual([true, true, true, true, true, true]);
  expect((await file.now()).revision).toBe(3);
});

it('what the reader could not follow is named with its elements, in each state anew', async () => {
  const file = await opened();
  const first = await file.now();
  const message = 'A child is missing.';
  const second = await file.change(async () => ({ ...edited(first), notRead: [{ keys: [first.ids.key(ID.wall)!, 999_999], message }, { keys: [], message }] }));
  expect(second.reports.soFar().filter((p) => p.message === message).map(({ code, ids }) => [code, ids])).toEqual([['not-read', [ID.wall]], ['not-read', []]]);
  const third = await file.change(async () => edited(first));
  expect(third.reports.soFar().some((p) => p.message === message)).toBe(false);
});

it('a model that is closed during a change does not change any more', async () => {
  const file = await opened();
  const first = await file.now();
  const change = file.change(async () => { file.end(new Error('closed')); return edited(first); });
  await expect(change).rejects.toThrow('closed');
  expect(await file.now()).toBe(first);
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
