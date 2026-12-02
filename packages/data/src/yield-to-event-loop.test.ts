/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { yieldForPaint, yieldToEventLoop, yieldToTask, yieldToTimer } from './yield-to-event-loop.js';

function countMessagePortHandles(): number {
  const handles = (
    process as unknown as { _getActiveHandles: () => unknown[] }
  )._getActiveHandles();
  return handles.filter(
    (h) => (h as { constructor?: { name?: string } })?.constructor?.name === 'MessagePort'
  ).length;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['yieldToEventLoop', yieldToEventLoop],
  ['yieldToTask', yieldToTask],
])('%s', (_name, yieldFn) => {
  it('does not leak MessagePort handles (CLI exit-hang regression, #1055)', async () => {
    // Each yield used to leave a MessageChannel with an attached
    // onmessage listener open. In Node an open MessagePort holds a
    // libuv handle, so a parse with hundreds of yields kept the process
    // alive forever — the CLI printed its results and then hung.
    const before = countMessagePortHandles();

    for (let i = 0; i < 50; i++) {
      await yieldFn();
    }

    // Ports close inside the message handler, but Node finalises the
    // underlying handle asynchronously — at most the last channel may
    // still be mid-teardown here. Pre-fix, all 50 stayed open.
    expect(countMessagePortHandles()).toBeLessThanOrEqual(before + 1);

    // After a timer tick the teardown must have drained completely.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(countMessagePortHandles()).toBeLessThanOrEqual(before);
  });
});

describe('yieldToTask', () => {
  it('resumes after a task queued before it, the way a pending React render is (#12214)', async () => {
    const order: string[] = [];
    const queued = new MessageChannel();
    queued.port1.onmessage = () => {
      order.push('queued task');
      queued.port1.close();
      queued.port2.close();
    };
    queued.port2.postMessage(null);

    await yieldToTask();
    order.push('after yield');

    expect(order).toEqual(['queued task', 'after yield']);
  });

  it('still yields a task where MessageChannel is missing', async () => {
    vi.stubGlobal('MessageChannel', undefined);
    let timerRan = false;
    setTimeout(() => { timerRan = true; }, 0);
    await yieldToTask();
    expect(timerRan).toBe(true);
  });
});

describe('yieldToEventLoop', () => {
  it('uses scheduler.yield() when the host provides it', async () => {
    const schedulerYield = vi.fn(() => Promise.resolve());
    vi.stubGlobal('scheduler', { yield: schedulerYield });
    await yieldToEventLoop();
    await yieldToEventLoop(yieldToTimer);
    expect(schedulerYield).toHaveBeenCalledTimes(2);
  });

  it('falls back to the given yield without scheduler.yield: a timer stays behind a queued timer (WebKit native drain, #12214)', async () => {
    vi.stubGlobal('scheduler', undefined);
    const order: string[] = [];
    setTimeout(() => { order.push('queued timer'); }, 0);
    await yieldToEventLoop(yieldToTimer);
    order.push('after yield');
    expect(order).toEqual(['queued timer', 'after yield']);
  });
});

describe('yieldToTimer', () => {
  it('waits behind a timer queued before it, even in a hidden tab', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const order: string[] = [];
    setTimeout(() => { order.push('queued timer'); }, 0);
    await yieldToTimer();
    order.push('after yield');
    expect(order).toEqual(['queued timer', 'after yield']);
  });
});

describe('yieldForPaint', () => {
  it('waits behind a queued timer while visible, so the browser gets its paint step', async () => {
    let timerRan = false;
    setTimeout(() => { timerRan = true; }, 0);
    await yieldForPaint();
    expect(timerRan).toBe(true);
  });

  it('uses a MessageChannel task in a hidden tab: no throttled timer, no scheduler.yield starving queued timers', async () => {
    const schedulerYield = vi.fn(() => Promise.resolve());
    vi.stubGlobal('scheduler', { yield: schedulerYield });
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const order: string[] = [];
    const queued = new MessageChannel();
    queued.port1.onmessage = () => {
      order.push('queued task');
      queued.port1.close();
      queued.port2.close();
    };
    queued.port2.postMessage(null);
    await yieldForPaint();
    order.push('after yield');
    expect(schedulerYield).not.toHaveBeenCalled();
    expect(order).toEqual(['queued task', 'after yield']);
  });
});
