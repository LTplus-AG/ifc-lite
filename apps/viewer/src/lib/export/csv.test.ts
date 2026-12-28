/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15259: a CSV export of a large model runs in a worker, so the page keeps
 * responding. `csv-job` is imported on use only: main does not have it.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, it } from 'node:test';
import { clashWorkerWasmBuilt, installClashWorker } from '@/test/clash-worker-fixture';
import { exportCsvFromBytes, type CsvMode, type CsvProcessor } from './csv';

const LARGE = 1_200_000;
const MODES: CsvMode[] = ['entities', 'properties', 'quantities', 'spatial'];
const encode = (text: string) => new TextEncoder().encode(text);
const savedWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
const setWorker = (value: unknown) => Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value });

afterEach(() => {
  if (savedWorker) Object.defineProperty(globalThis, 'Worker', savedWorker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

/** An engine that counts its exports and frees, and answers with `run`. */
function engine(run: (bytes: Uint8Array, mode: string, delimiter: string, props: boolean) => Uint8Array | null, init = async () => {}) {
  const calls = { created: 0, exported: 0, disposed: 0 };
  const create = (): CsvProcessor => {
    calls.created++;
    return {
      init,
      exportCsv: (bytes, mode = 'entities', delimiter = ',', props = false) => { calls.exported++; return run(bytes, mode, delimiter, props); },
      dispose: () => { calls.disposed++; },
    };
  };
  return { calls, create };
}
const page = () => engine(() => encode('page'));

class QuietWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;
  terminated = 0;
  posted: Array<{ message: { bytes: Uint8Array }; transfer?: Transferable[] }> = [];
  constructor() { spawned.push(this); }
  postMessage(message: { bytes: Uint8Array }, transfer?: Transferable[]): void { this.posted.push({ message, transfer }); }
  terminate(): void { this.terminated++; }
}
let spawned: QuietWorker[] = [];

/** The real worker body with a stand-in engine. Messages are cloned and buffers moved as between threads. */
function installWorkerBody(create: () => CsvProcessor, refuse?: (reply: unknown) => boolean): void {
  spawned = [];
  setWorker(class extends QuietWorker {
    override postMessage(message: { bytes: Uint8Array }, transfer?: Transferable[]): void {
      super.postMessage(message, transfer);
      const data = structuredClone(message, { transfer });
      void import('./csv-job').then(({ installCsvWorker }) => {
        const scope: Parameters<typeof installCsvWorker>[0] = {
          onmessage: null, onmessageerror: null,
          postMessage: (reply, moved) => {
            if (refuse?.(reply)) throw new DOMException('too long', 'DataCloneError');
            this.onmessage?.({ data: structuredClone(reply, { transfer: moved }) });
          },
        };
        installCsvWorker(scope, create);
        scope.onmessage?.({ data } as MessageEvent);
      });
    }
  });
}

describe('CSV export of a large model (#15259)', () => {
  it('does not run on the calling thread', async () => {
    const [main, worker] = [page(), engine((bytes, ...rest) => encode(`${bytes.length} ${rest.join(' ')} Größe`))];
    installWorkerBody(worker.create);
    const csv = await exportCsvFromBytes(new Uint8Array(LARGE), 'quantities', { delimiter: ';', includeProperties: true }, main.create);
    assert.equal(main.calls.created, 0);
    assert.equal(csv, `${LARGE} quantities ; true Größe`);
    assert.deepEqual(worker.calls, { created: 1, exported: 1, disposed: 1 });
    assert.equal(spawned[0].terminated, 1);
  });

  it('a file under a megabyte starts no worker', async () => {
    spawned = [];
    setWorker(QuietWorker);
    const main = page();
    assert.equal(await exportCsvFromBytes(new Uint8Array(999_999), 'entities', {}, main.create), 'page');
    assert.equal(spawned.length, 0);
    assert.deepEqual(main.calls, { created: 1, exported: 1, disposed: 1 });
  });

  it('the model keeps its bytes, and a view sends only its own part', async () => {
    const worker = engine((bytes) => encode(`${bytes.byteLength}/${bytes.buffer.byteLength} ${bytes[0]} ${bytes.at(-1)}`));
    installWorkerBody(worker.create);
    const file = new Uint8Array(LARGE + 100).fill(7);
    const view = file.subarray(50, 50 + LARGE);
    view[0] = 1; view[LARGE - 1] = 2;
    assert.equal(await exportCsvFromBytes(view, 'entities'), `${LARGE}/${LARGE} 1 2`);
    assert.equal(file.byteLength, LARGE + 100);
    assert.deepEqual([view[0], view[1], view[LARGE - 1]], [1, 7, 2]);
    const [{ message, transfer }] = spawned[0].posted;
    assert.deepEqual(transfer, [message.bytes.buffer], 'the one copy moves, it is not copied again');
  });

  it('a shared source is handed over without a copy', async () => {
    const worker = engine((bytes) => encode(`${bytes.byteLength} ${bytes[3]}`));
    installWorkerBody(worker.create);
    const shared = new Uint8Array(new SharedArrayBuffer(LARGE));
    shared[3] = 9;
    assert.equal(await exportCsvFromBytes(shared, 'entities'), `${LARGE} 9`);
    assert.equal(spawned[0].posted[0].message.bytes.buffer, shared.buffer);
  });

  it('a leading byte-order mark is dropped, as the decoder on the page did', async () => {
    installWorkerBody(engine(() => new Uint8Array([0xef, 0xbb, 0xbf, 0x61])).create);
    assert.equal(await exportCsvFromBytes(new Uint8Array(LARGE), 'entities'), 'a');
  });

  it('exports running at once each get their own answer and worker', async () => {
    let first = true;
    const late = async () => { if (first) { first = false; await new Promise((done) => { setTimeout(done, 20); }); } };
    installWorkerBody(engine((_bytes, mode) => encode(mode), late).create);
    const bytes = new Uint8Array(LARGE);
    assert.deepEqual(await Promise.all(MODES.map((mode) => exportCsvFromBytes(bytes, mode))), MODES);
    assert.deepEqual(spawned.map((worker) => worker.terminated), [1, 1, 1, 1]);
  });
});

describe('CSV export without a working worker (#15259)', () => {
  /** Exactly one run on this thread, the worker ended, the site not asked for a newer version. */
  async function fallsBack(t: import('node:test').TestContext, act?: (worker: QuietWorker) => void, shared = false): Promise<void> {
    const warn = t.mock.method(console, 'warn', () => {});
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const main = page();
    const bytes = shared ? new Uint8Array(new SharedArrayBuffer(LARGE)) : new Uint8Array(LARGE);
    const run = exportCsvFromBytes(bytes, 'entities', {}, main.create);
    act?.(spawned[0]);
    assert.equal(await run, 'page');
    assert.deepEqual(main.calls, { created: 1, exported: 1, disposed: 1 });
    assert.ok(spawned.length <= 1 && spawned.every((worker) => worker.terminated === 1));
    assert.equal(site.mock.callCount(), 0);
    assert.equal(warn.mock.callCount(), 1);
  }
  const quiet = () => { spawned = []; setWorker(QuietWorker); };

  it('there is no Worker', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    setWorker(undefined);
    const main = page();
    assert.equal(await exportCsvFromBytes(new Uint8Array(LARGE), 'entities', {}, main.create), 'page');
    assert.equal(main.calls.exported, 1);
    assert.equal(warn.mock.callCount(), 0);
  });
  it('a content policy forbids it', async (t) => {
    spawned = [];
    setWorker(class { constructor() { throw new DOMException('blocked', 'SecurityError'); } });
    await fallsBack(t);
  });
  it('its script is missing', async (t) => { quiet(); await fallsBack(t, (worker) => worker.onerror?.(new Event('error'))); });
  it('it crashes', async (t) => {
    quiet();
    await fallsBack(t, (worker) => worker.onerror?.(Object.assign(new Event('error'), { message: 'out of memory' })));
  });
  it('its answer cannot be read', async (t) => { quiet(); await fallsBack(t, (worker) => worker.onmessageerror?.(new Event('messageerror'))); });
  it('it is killed without an event', async (t) => {
    quiet();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await fallsBack(t, () => t.mock.timers.tick(60_000 + LARGE / 1_000));
  });
  it('the bytes cannot be sent', async (t) => {
    spawned = [];
    setWorker(class extends QuietWorker { override postMessage(): void { throw new DOMException('no shared memory', 'DataCloneError'); } });
    await fallsBack(t, undefined, true);
  });
  for (const [name, create] of [
    ['its engine cannot be loaded', engine(() => null, async () => { throw new Error('404'); }).create],
    ['its engine traps, as Rust does when memory runs out', engine(() => { throw new WebAssembly.RuntimeError('unreachable'); }).create],
    ['it cannot allocate the model', engine(() => { throw new RangeError('Array buffer allocation failed'); }).create],
  ] as const) {
    it(name, async (t) => { installWorkerBody(create); await fallsBack(t); });
  }

  it('its text cannot be sent', async (t) => {
    installWorkerBody(engine(() => encode('worker')).create, (reply) => (reply as { type: string }).type === 'complete');
    await fallsBack(t);
  });

  it('an error of the export reaches the user with its text and is not tried again', async () => {
    for (const [create, message] of [
      [engine(() => null).create, 'CSV export returned no data'],
      [engine(() => { throw new Error('refused'); }).create, 'refused'],
    ] as const) {
      installWorkerBody(create);
      const main = page();
      await assert.rejects(exportCsvFromBytes(new Uint8Array(LARGE), 'entities', {}, main.create), { name: 'Error', message });
      assert.equal(main.calls.created, 0);
      assert.equal(spawned[0].terminated, 1);
    }
  });

  it('when both fail, the user reads the error of this thread', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const trap = () => { throw new WebAssembly.RuntimeError('unreachable'); };
    installWorkerBody(engine(trap).create);
    const main = engine(trap);
    await assert.rejects(exportCsvFromBytes(new Uint8Array(LARGE), 'entities', {}, main.create), { name: 'RuntimeError', message: 'unreachable' });
    assert.deepEqual(main.calls, { created: 1, exported: 1, disposed: 1 });
  });
});

describe('a cancelled CSV export (#15259)', () => {
  const start = (main: ReturnType<typeof engine>, bytes = new Uint8Array(LARGE)) => {
    const cancel = new AbortController();
    return { cancel, run: exportCsvFromBytes(bytes, 'entities', { signal: cancel.signal }, main.create) };
  };
  const reason = new DOMException('stopped', 'AbortError');

  it('ends its worker at once, and nothing starts later', async (t) => {
    spawned = [];
    setWorker(QuietWorker);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const main = page(), { cancel, run } = start(main);
    const worker = spawned[0], { onerror } = worker;
    cancel.abort(reason);
    assert.equal(worker.terminated, 1);
    onerror?.(new Event('error'));
    t.mock.timers.tick(10 * 60_000);
    await assert.rejects(run, reason);
    assert.equal(worker.terminated, 1);
    assert.equal(main.calls.created, 0);
  });

  it('does not run on this thread when the worker failed just before', async (t) => {
    spawned = [];
    setWorker(QuietWorker);
    const warn = t.mock.method(console, 'warn', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const main = page(), { cancel, run } = start(main);
    t.mock.timers.tick(60_000 + LARGE / 1_000);
    cancel.abort(reason);
    await assert.rejects(run, reason);
    assert.deepEqual([main.calls.created, spawned[0].terminated, warn.mock.callCount()], [0, 1, 0]);
  });

  it('starts neither a worker nor an engine when it was cancelled before', async () => {
    spawned = [];
    setWorker(QuietWorker);
    for (const size of [LARGE, 10]) {
      const main = page();
      await assert.rejects(exportCsvFromBytes(new Uint8Array(size), 'entities', { signal: AbortSignal.abort(reason) }, main.create), reason);
      assert.deepEqual([main.calls.created, spawned.length], [0, 0]);
    }
  });

  it('stops before the export when it is cancelled while the engine of this thread starts', async () => {
    let cancelNow = () => {};
    const main = engine(() => encode('page'), async () => cancelNow());
    const cancel = new AbortController();
    cancelNow = () => cancel.abort(reason);
    await assert.rejects(exportCsvFromBytes(new Uint8Array(10), 'entities', { signal: cancel.signal }, main.create), reason);
    assert.deepEqual(main.calls, { created: 1, exported: 0, disposed: 1 });
  });
});

it('the worker script writes the text of the engine, for every table (#15259)', async (t) => {
  if (!clashWorkerWasmBuilt()) { t.skip('wasm not built: run `pnpm build:wasm:fetch`'); return; }
  const file = await readFile(new URL('../../../public/samples/infra-bridge.ifc', import.meta.url));
  const plain = new Uint8Array(file);
  const shared = new Uint8Array(new SharedArrayBuffer(file.length));
  shared.set(file);
  const { GeometryProcessor } = await import('@ifc-lite/geometry');
  const jobs = MODES.flatMap((mode) => [false, true].map((props) => ({ mode, props })));
  // Straight from the engine, without any code of the export helper.
  const gp = new GeometryProcessor();
  let expected: string[];
  try {
    await gp.init();
    expected = jobs.map(({ mode, props }) => new TextDecoder().decode(gp.exportCsv(plain, mode, ',', props)!));
  } finally { gp.dispose(); }
  assert.ok(expected.every((csv) => csv.length > 20));

  const sent: string[] = [];
  const restore = installClashWorker((type) => { sent.push(type); });
  try {
    const never = (): CsvProcessor => { throw new Error('ran on the calling thread'); };
    const got = await Promise.all(jobs.map(({ mode, props }, i) => exportCsvFromBytes(i % 2 ? shared : plain, mode, { includeProperties: props }, never)));
    assert.equal(sent.length, jobs.length);
    got.forEach((csv, i) => assert.ok(csv === expected[i], `${jobs[i].mode}, properties ${jobs[i].props}`));
  } finally { restore(); }
});
