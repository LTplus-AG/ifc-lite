/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How the evaluator thread starts, stops and recovers. The stand-in evaluator
 * loads a real wasm module whose one export traps, and tools that loop, so the
 * failures are real ones rather than mocks.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { ParamWorker, type ParamModules } from './param-worker.js';

const dir = mkdtempSync(join(tmpdir(), 'param-worker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, content: string | Uint8Array) => {
  writeFileSync(join(dir, name), content);
  return pathToFileURL(join(dir, name)).href;
};
// (module (func (export "trap") unreachable))
const TRAP = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 8, 1, 4, 116, 114, 97, 112, 0, 0, 10, 5, 1, 3, 0, 0, 11]);
file('trap.wasm', TRAP);
const modules: ParamModules = {
  evaluator: file('evaluator.mjs', 'export let trap; export const initSync = (b) => { trap = new WebAssembly.Instance(new WebAssembly.Module(b)).exports.trap; };'),
  tools: file('tools.mjs', `
    import { parentPort } from 'node:worker_threads';
    export const MAX_DOCUMENT = 4_194_304;
    const instance = Math.random();
    let calls = 0;
    let made = 0;
    export const createTools = (evaluator, { bundle }) => (made += 1) && [
      { name: 'bundle', call: () => ({ ok: true, made, bundle: [...bundle] }) },
      { name: 'count', call: () => ({ ok: true, instance, calls: ++calls }) },
      { name: 'trap', call: () => evaluator.trap() },
      { name: 'leave', call: () => { setTimeout(() => process.exit(3), 20); return { ok: true }; } },
      { name: 'failLater', call: () => { setTimeout(() => { throw new Error('late'); }, 20); return { ok: true }; } },
      { name: 'failDuring', call: () => { parentPort.postMessage = () => {}; setTimeout(() => { throw new Error('secret of B'); }, 0); } },
      { name: 'spin', call: () => { for (;;); } },
    ];`),
  wasm: join(dir, 'trap.wasm'),
};

const ctx = (signal = new AbortController().signal) => ({ signal, progress: NOOP_PROGRESS, log: SILENT_LOGGER });

describe('ParamWorker', () => {
  it('loads nothing before the first call, and once for the calls after it', async () => {
    let loads = 0;
    const worker = new ParamWorker(() => { loads += 1; return modules; });
    expect(loads).toBe(0);
    const [a, b] = await Promise.all([worker.call('count', {}, ctx()), worker.call('count', {}, ctx())]);
    expect([a.result.calls, b.result.calls]).toEqual([1, 2]);
    expect(b.result.instance).toBe(a.result.instance);
    expect(loads).toBe(1);
  });

  it('gives a call its own documents, and reads those of the call before only once', async () => {
    const worker = new ParamWorker(() => modules);
    const a = '{"kind":"definition"}';
    const b = '{"kind":"package"}';
    const held = async (documents: string[], meshes: string[] = []) => (await worker.call('bundle', {}, ctx(), { documents, meshes })).result;
    expect(await held([])).toMatchObject({ made: 1, bundle: [] });
    expect(await held([a, b])).toMatchObject({ made: 2, bundle: [a, b] });
    expect(await held([a, b])).toMatchObject({ made: 2, bundle: [a, b] });
    // A tool that says it looks nothing up leaves them, so the next call need not read them again.
    await worker.call('count', {}, ctx(), 'unused');
    expect(await held([a, b])).toMatchObject({ made: 2 });
    expect(await held([a], [b])).toMatchObject({ made: 3, bundle: [a] });
    expect((await worker.call('bundle', {}, ctx())).result).toMatchObject({ made: 4, bundle: [] });
  });

  it('gives a new thread the documents again', async () => {
    const worker = new ParamWorker(() => modules);
    const file = { documents: ['{"kind":"definition"}'], meshes: [] };
    await worker.call('bundle', {}, ctx(), file);
    await expect(worker.call('trap', {}, ctx(), file)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect((await worker.call('bundle', {}, ctx(), file)).result).toMatchObject({ made: 1, bundle: file.documents });
  });

  it('answers a trap with an error and gives the next call a new instance', async () => {
    const worker = new ParamWorker(() => modules);
    const before = await worker.call('count', {}, ctx());
    const trapped = worker.call('trap', {}, ctx());
    const waiting = worker.call('count', {}, ctx());
    await expect(trapped).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const after = await waiting;
    expect(after.result.calls).toBe(1);
    expect(after.result.instance).not.toBe(before.result.instance);
  });

  it('leaves the event loop free while a call runs, and a cancel ends that call', async () => {
    const worker = new ParamWorker(() => modules);
    const controller = new AbortController();
    const spinning = worker.call('spin', {}, ctx(controller.signal));
    // Fires only if the endless loop is not on this thread.
    setTimeout(() => controller.abort(), 100);
    await expect(spinning).rejects.toMatchObject({ code: 'CANCELLED' });
    expect((await worker.call('count', {}, ctx())).result.calls).toBe(1);
  });

  it('cancels a waiting call without disturbing the one that runs', async () => {
    const worker = new ParamWorker(() => modules);
    const controller = new AbortController();
    const running = worker.call('count', {}, ctx());
    const waiting = worker.call('count', {}, ctx(controller.signal));
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'CANCELLED' });
    expect((await running).result.calls).toBe(1);
    expect((await worker.call('count', {}, ctx())).result.calls).toBe(2);
  });

  it('stops a call that passes the time limit', async () => {
    const worker = new ParamWorker(() => modules, 300);
    await expect(worker.call('spin', {}, ctx())).rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('waiting for earlier calls does not count') });
  });

  it('refuses calls past the waiting limit', async () => {
    const worker = new ParamWorker(() => modules);
    const controller = new AbortController();
    const held = Array.from({ length: 16 }, () => worker.call('spin', {}, ctx(controller.signal)));
    const outcomes = Promise.allSettled(held);
    await expect(worker.call('count', {}, ctx())).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    controller.abort();
    expect((await outcomes).every((o) => o.status === 'rejected')).toBe(true);
    expect((await worker.call('count', {}, ctx())).result.ok).toBe(true);
  });

  it('frees the place of a cancelled waiting call at once, and never runs it', async () => {
    const worker = new ParamWorker(() => modules);
    const first = new AbortController();
    const others = new AbortController();
    const running = worker.call('spin', {}, ctx(first.signal));
    const ended = expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    const waiting = Array.from({ length: 15 }, () => worker.call('spin', {}, ctx(others.signal)));
    others.abort();
    // `running` still loops: these settle without it.
    for (const call of waiting) await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    const order: string[] = [];
    const next = ['a', 'b'].map((id) => worker.call('count', {}, ctx()).then((r) => { order.push(id); return r.result.calls; }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Neither overtook the running call through the gap the cancelled ones left.
    expect(order).toEqual([]);
    first.abort();
    await ended;
    expect(await Promise.all(next)).toEqual([1, 2]);
    expect(order).toEqual(['a', 'b']);
  });

  it.each(['leave', 'failLater'])('starts a new thread when the idle one ended (%s)', async (how) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let starts = 0;
    // A short limit: a call given to the dead thread would time out.
    const worker = new ParamWorker(() => { starts += 1; return modules; }, 10_000);
    await worker.call(how, {}, ctx());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await worker.call('count', {}, ctx())).result.calls).toBe(1);
    expect(starts).toBe(2);
    expect(warn).toHaveBeenCalledTimes(how === 'failLater' ? 1 : 0);
    warn.mockRestore();
  }, 15_000);

  it('logs a failure to the session whose call it was, or to the process between calls', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const session = () => {
      const lines: string[] = [];
      return { lines, ctx: { ...ctx(), log: { log: (_level: string, message: string, data?: Record<string, unknown>) => { lines.push(`${message} ${JSON.stringify(data)}`); } } } };
    };
    const [a, b] = [session(), session()];
    const worker = new ParamWorker(() => modules);
    // A starts the thread; B's call then breaks it.
    await worker.call('count', {}, a.ctx);
    await expect(worker.call('failDuring', {}, b.ctx)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(a.lines).toEqual([]);
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]).toContain('secret of B');
    expect(warn).not.toHaveBeenCalled();
    // A starts the next thread, which fails after B's call was answered.
    await worker.call('count', {}, a.ctx);
    await worker.call('failLater', {}, b.ctx);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), 5_000);
    expect(warn.mock.calls[0][0]).toContain('late');
    expect([a.lines.length, b.lines.length]).toEqual([0, 1]);
    warn.mockRestore();
  }, 15_000);

  it('reports progress every 10 s until the call ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const reports: Array<[number, string | undefined]> = [];
      const progress = { report: (done: number, message?: string) => { reports.push([done, message]); } };
      const controller = new AbortController();
      const call = new ParamWorker(() => modules).call('spin', {}, { ...ctx(controller.signal), progress });
      const ended = expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
      vi.advanceTimersByTime(20_000);
      controller.abort();
      await ended;
      vi.advanceTimersByTime(20_000);
      expect(reports).toEqual([[10, 'spin: 10 s'], [20, 'spin: 20 s']]);
    } finally {
      vi.useRealTimers();
    }
  });
});
