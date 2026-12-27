/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { BimContext } from '@ifc-lite/sdk';
import { acquireQuickJSModule } from './quickjs-module.js';
import { createSandbox } from './sandbox.js';

function stubSdk(onExport?: () => void): { sdk: BimContext; received: unknown[] } {
  const received: unknown[] = [];
  const sdk = {
    export: { csv: (refs: unknown, options: unknown) => { received.push([refs, options]); onExport?.(); return ''; } },
  } as unknown as BimContext;
  return { sdk, received };
}

describe('bounded sandbox decoding (#11600)', () => {
  // Load shared dependencies once. Each case still creates and disposes its own runtime.
  beforeAll(async () => {
    await Promise.all([acquireQuickJSModule(), import('./bridge.js')]);
  });

  it('reads a property once at each boundary and preserves ordinary values', async () => {
    const { sdk, received } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 3 } });
    try {
      const result = await sandbox.eval(`
        let reads = 0;
        const options = { get columns() { reads++; return ['Name']; } };
        const entity = { get expressId() { reads++; return 7; }, modelId: 'm' };
        bim.export.csv([entity], options);
        console.log(options);
        ({ toJSON() { reads++; return { reads, options }; } });
      `, { typescript: false });
      expect(received).toEqual([[[{ modelId: 'm', expressId: 7 }], { columns: ['Name'], onWarnings: expect.any(Function) }]]);
      expect(result.logs[0]?.args).toEqual([{ columns: ['Name'] }]);
      expect(result.value).toEqual({ reads: 4, options: { columns: ['Name'] } });
      expect((await sandbox.eval('reads', { typescript: false })).value).toBe(5);
    } finally {
      sandbox.dispose();
    }
  });

  it('reads an enumerable non-callable toJSON getter once per crossing', async () => {
    const { sdk, received } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 2 } });
    try {
      const result = await sandbox.eval(`
        let reads = 0;
        const value = { columns: [], get toJSON() { return ++reads; } };
        bim.export.csv([], value);
        console.log(value);
        value;
      `, { typescript: false });
      expect(received).toEqual([[[], { columns: [], toJSON: 1, onWarnings: expect.any(Function) }]]);
      expect(result.logs[0]?.args).toEqual([{ columns: [], toJSON: 2 }]);
      expect(result.value).toEqual({ columns: [], toJSON: 3 });
      expect((await sandbox.eval('reads', { typescript: false })).value).toBe(3);
    } finally {
      sandbox.dispose();
    }
  });

  it('calls the toJSON hook once with its original receiver and property key', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 2 } });
    try {
      const result = await sandbox.eval(`
        let reads = 0;
        let calls = 0;
        const child = { name: 'wall', get toJSON() {
          reads++;
          return function (key) { calls++; return this.name + ':' + key; };
        }};
        ({ child });
      `, { typescript: false });
      expect(result.value).toEqual({ child: 'wall:child' });
      expect((await sandbox.eval('[reads, calls]', { typescript: false })).value).toEqual([1, 1]);
    } finally {
      sandbox.dispose();
    }
  });

  it('keeps ordinary boxed JSON values as primitives', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 1 } });
    try {
      const result = await sandbox.eval('({ count: new Number(3), label: new String("wall"), active: new Boolean(false) })', {
        typescript: false,
      });
      expect(result.value).toEqual({ count: 3, label: 'wall', active: false });
    } finally {
      sandbox.dispose();
    }
  });

  it('decodes boxed booleans and proxy records without inspecting prototypes (#11600)', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk);
    try {
      const result = await sandbox.eval(`
        let reads = 0;
        const record = new Proxy({ x: 1 }, {
          getPrototypeOf() { reads++; return Object.prototype; },
        });
        ({ record, active: Object.setPrototypeOf(new Boolean(false), null), get reads() { return reads; } });
      `, { typescript: false });
      expect(result.value).toEqual({ record: { x: 1 }, active: false, reads: 0 });
    } finally {
      sandbox.dispose();
    }
  });

  it('keeps the shallow cyclic console fallback and continues the script', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 1 } });
    try {
      const result = await sandbox.eval(`
        const value = {};
        value.self = value;
        console.log('before', value, 'after');
        console.log('continued');
        42;
      `, { typescript: false });
      expect(result.value).toBe(42);
      expect(result.logs.map(entry => entry.args)).toEqual([
        ['before', '[object Object]', 'after'], ['continued'],
      ]);
      await expect(sandbox.eval('console.log({ child: value })', { typescript: false }))
        .rejects.toThrow(/depth limit 1/);
    } finally {
      sandbox.dispose();
    }
  });

  it('keeps logging nested BigInt values without relaxing the decoder', async () => {
    const { sdk, received } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 2 } });
    try {
      const result = await sandbox.eval('console.log({ count: 1n, label: "wall" }); 42;', { typescript: false });
      expect(result.value).toBe(42);
      expect(result.logs[0]?.args).toEqual([{ count: '[BigInt]', label: 'wall' }]);
      await expect(sandbox.eval('console.log({ count: 1n, child: { leaf: { value: 1 } } })', {
        typescript: false,
      })).rejects.toThrow(/depth limit 2/);
      await expect(sandbox.eval('bim.export.csv([], { count: 1n })', { typescript: false }))
        .rejects.toThrow(/could not be decoded/);
      expect(received).toEqual([]);
    } finally {
      sandbox.dispose();
    }
  });

  it.each([false, true])('includes decoding in elapsed time when a getter throws = %s', async (throws) => {
    let now = 1_000;
    const { sdk } = stubSdk(() => { now += 25; });
    const sandbox = await createSandbox(sdk);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const result = sandbox.eval(`({ get leaf() {
        bim.export.csv([], { columns: [] });
        ${throws ? 'throw new Error("example");' : 'return 1;'}
      } })`, { typescript: false });
      if (throws) {
        await expect(result).rejects.toMatchObject({ durationMs: 25 });
      } else {
        await expect(result).resolves.toMatchObject({ value: { leaf: 1 }, durationMs: 25 });
      }
    } finally {
      clock.mockRestore();
      sandbox.dispose();
    }
  });

  it.each([
    ['argument', 'bim.export.csv([], value)'],
    ['entity refs', 'bim.export.csv([value])'],
    ['console', 'console.log(value)'],
    ['result', 'value'],
    ['fulfilled result', 'Promise.resolve(value)'],
    ['toJSON result', '({ toJSON() { return value; } })'],
  ])('refuses a small value past the configured limit at the %s boundary', async (_boundary, expression) => {
    const { sdk, received } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 2 } });
    try {
      await expect(sandbox.eval(`const value = { a: { b: { c: 1 } } }; ${expression};`, {
        typescript: false,
      })).rejects.toThrow(/depth limit 2/);
      expect(received).toEqual([]);
      expect((await sandbox.eval('({ a: { b: 1 } })', { typescript: false })).value)
        .toEqual({ a: { b: 1 } });
    } finally {
      sandbox.dispose();
    }
  });

  it('uses the same depth budget for shared objects and captured intrinsics', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 2 } });
    try {
      const result = await sandbox.eval(`
        const shared = { name: 'wall' };
        JSON.stringify = () => '"changed"';
        ({ first: shared, second: shared });
      `, { typescript: false });
      expect(result.value).toEqual({ first: { name: 'wall' }, second: { name: 'wall' } });
      await expect(sandbox.eval('({ first: shared, nested: { second: shared } })', {
        typescript: false,
      })).rejects.toThrow(/depth limit 2/);
    } finally {
      sandbox.dispose();
    }
  });

  it('retains standard Error diagnostics with ordinary console arguments', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 1 } });
    try {
      const result = await sandbox.eval(
        'console.error(Object.assign(new TypeError("example"), { detail: 7 }));',
        { typescript: false },
      );
      expect(result.logs[0]?.args).toEqual([{
        name: 'TypeError', message: 'example', stack: expect.any(String), detail: 7,
      }]);
    } finally {
      sandbox.dispose();
    }
  });

  it('allows an empty root and a pending promise at depth zero', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 0 } });
    try {
      expect((await sandbox.eval('({})', { typescript: false })).value).toEqual({});
      expect((await sandbox.eval('new Promise(() => {})', { typescript: false })).value)
        .toEqual({ type: 'pending' });
      await expect(sandbox.eval('Promise.resolve({})', { typescript: false }))
        .rejects.toThrow(/depth limit 0/);
      await expect(sandbox.eval('Promise.resolve(1)', { typescript: false }))
        .rejects.toThrow(/depth limit 0/);
      await expect(sandbox.eval(`
        let reads = 0;
        Promise.reject({ get message() { reads++; return 'example'; } });
      `, { typescript: false })).rejects.toThrow(/depth limit 0/);
      expect((await sandbox.eval('reads', { typescript: false })).value).toBe(0);
    } finally {
      sandbox.dispose();
    }
  });

  it('counts the fulfilled wrapper and keeps the regular result shape', async () => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 1 } });
    try {
      expect((await sandbox.eval('Promise.resolve({})', { typescript: false })).value)
        .toEqual({ type: 'fulfilled', value: {} });
      expect((await sandbox.eval('({ leaf: 1 })', { typescript: false })).value)
        .toEqual({ leaf: 1 });
      await expect(sandbox.eval('Promise.resolve({ leaf: 1 })', { typescript: false }))
        .rejects.toThrow(/depth limit 1/);
    } finally {
      sandbox.dispose();
    }
  });

  it.each(['throw reason', 'Promise.reject(reason)'])('reads a thrown message once via %s', async (expression) => {
    const { sdk } = stubSdk();
    const sandbox = await createSandbox(sdk, { limits: { maxDumpDepth: 1 } });
    try {
      await expect(sandbox.eval(`
        let reads = 0;
        const reason = { get message() { reads++; return 'example'; } };
        ${expression};
      `, { typescript: false })).rejects.toThrow('example');
      expect((await sandbox.eval('reads', { typescript: false })).value).toBe(1);
    } finally {
      sandbox.dispose();
    }
  });
});
