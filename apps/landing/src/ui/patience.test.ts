/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Patience } from './patience.ts';

class Tab extends EventTarget {
  hidden = false;
  show(on: boolean): void {
    this.hidden = !on;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

function wait(tab = new Tab()) {
  const state = { progress: 0, plain: 0 };
  const patience = new Patience(15_000, () => state.progress, () => { state.plain += 1; }, tab);
  return { tab, state, patience };
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
});

test('ends in the plain document when nothing comes, once', () => {
  const { state } = wait();
  mock.timers.tick(14_999);
  assert.equal(state.plain, 0);
  mock.timers.tick(60_000);
  assert.equal(state.plain, 1);
});

test('waits on as long as something new comes', () => {
  const { state } = wait();
  for (const progress of [0.2, 0.4, 0.6]) {
    state.progress = progress;
    mock.timers.tick(15_000);
  }
  assert.equal(state.plain, 0);
  mock.timers.tick(15_000);
  assert.equal(state.plain, 1);
});

test('a link opened in a background tab still gets its picture an hour later', () => {
  const tab = new Tab();
  tab.hidden = true;
  const { state } = wait(tab);
  mock.timers.tick(3_600_000);
  assert.equal(state.plain, 0);
  tab.show(true);
  mock.timers.tick(14_999);
  assert.equal(state.plain, 0);
  mock.timers.tick(1);
  assert.equal(state.plain, 1);
});

test('a tab that is left while it loads gets the full time when it is back', () => {
  const { tab, state } = wait();
  mock.timers.tick(14_000);
  tab.show(false);
  mock.timers.tick(600_000);
  tab.show(true);
  mock.timers.tick(14_000);
  assert.equal(state.plain, 0);
});

test('reading the index takes as long as it takes, also when the tab is left in between', () => {
  const { tab, state, patience } = wait();
  patience.hold('index', true);
  mock.timers.tick(600_000);
  tab.show(false);
  tab.show(true);
  mock.timers.tick(600_000);
  assert.equal(state.plain, 0);
  patience.hold('index', false);
  mock.timers.tick(15_000);
  assert.equal(state.plain, 1);
});

test('news that is no progress of the picture gives the full time again', () => {
  const { state, patience } = wait();
  mock.timers.tick(14_000);
  patience.renew();
  mock.timers.tick(14_000);
  assert.equal(state.plain, 0);
});

test('is over once the picture is there', () => {
  const { tab, state, patience } = wait();
  patience.end();
  tab.show(false);
  tab.show(true);
  patience.hold('index', false);
  mock.timers.tick(600_000);
  assert.equal(state.plain, 0);
});
