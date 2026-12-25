/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lifecycle invariants for `ExtensionHostService.init()` and `dispose()` (#15240):
 * - A quick restart (e.g. React StrictMode remount) while `dispose()` is still
 *   flushing keeps listeners subscribed after `dispose()` was called and runs
 *   a full `init()` once teardown completes.
 * - Concurrent `dispose()` calls share one teardown promise and run cleanup once.
 * - Debounced log entries from the last ~250 ms are flushed before teardown ends.
 * - A failed `init()` stays repeatable.
 */

import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createBimContext } from '@ifc-lite/sdk';
import { ExtensionHostService } from './host.js';
import { IdbFlavorStorage } from './idb-flavor-storage.js';
import { IdbLogStorage } from './idb-log-storage.js';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const liveHosts = new Set<ExtensionHostService>();

function createHost(): ExtensionHostService {
  const host = new ExtensionHostService({
    sdk: createBimContext({
      transport: {
        send: () => Promise.reject(new Error('SDK transport is not exercised by lifecycle tests')),
        subscribe: () => () => {},
        close: () => {},
      },
    }),
  });
  liveHosts.add(host);
  return host;
}

describe('ExtensionHostService lifecycle (#15240)', () => {
  beforeEach(async () => {
    await new IdbFlavorStorage().clear();
    const logs = new IdbLogStorage();
    await logs.clearActions();
    await logs.clearAudit();
  });

  afterEach(async () => {
    await Promise.all([...liveHosts].map((host) => host.dispose()));
    liveHosts.clear();
  });

  it('keeps listeners subscribed during dispose() and re-initializes the host on quick restart', async () => {
    const host = createHost();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      return realLoadAll();
    };

    const gate = deferred();
    const realDisposeAll = host.runtime.disposeAll.bind(host.runtime);
    host.runtime.disposeAll = async () => {
      await gate.promise;
      await realDisposeAll();
    };

    await host.init();
    assert.equal(loadAllCalls, 1);

    // Reproducer from #15240: call dispose() without awaiting, subscribe a new
    // listener, call init(), then await the dispose.
    const disposePromise = host.dispose();
    let changeEvents = 0;
    const unsubscribe = host.onChange(() => {
      changeEvents += 1;
    });
    const restartPromise = host.init();

    try {
      // While dispose() is still in flight, init() must wait rather than returning early.
      await Promise.resolve();
      assert.equal(loadAllCalls, 1);
    } finally {
      gate.resolve();
    }
    await restartPromise;
    await disposePromise;

    assert.equal(loadAllCalls, 2, 'restart must run loadAll() after dispose() completes');
    assert.equal(changeEvents, 1, 'new listener must receive the restarted init() notification');

    // Confirm the host is running (a follow-up init() is a no-op) and the new
    // listener is still registered after dispose() settled.
    await host.init();
    assert.equal(loadAllCalls, 2, 'host must stay initialized after restart');

    const activeFlavorId = await host.flavors.activeId();
    assert.ok(activeFlavorId, 'baseline flavor should be seeded by restarted init()');
    await host.switchFlavor(activeFlavorId);
    assert.equal(changeEvents, 2, 'new listener must survive dispose() and receive later changes');
    unsubscribe();
  });

  it('shares one teardown promise across concurrent dispose() calls', async () => {
    const host = createHost();
    await host.init();

    const gate = deferred();
    let disposeAllCalls = 0;
    const realDisposeAll = host.runtime.disposeAll.bind(host.runtime);
    host.runtime.disposeAll = async () => {
      disposeAllCalls += 1;
      await gate.promise;
      await realDisposeAll();
    };

    const d1 = host.dispose();
    const d2 = host.dispose();
    try {
      assert.strictEqual(d1, d2, 'concurrent dispose() calls must share the same promise');
    } finally {
      gate.resolve();
      await Promise.all([d1, d2]);
    }
    assert.equal(disposeAllCalls, 1, 'runtime.disposeAll() must only run once per teardown');

    // After settlement, a subsequent dispose() starts a fresh teardown.
    const d3 = host.dispose();
    assert.notStrictEqual(d3, d1, 'dispose() after settlement must not reuse the completed promise');
    await d3;
    assert.equal(disposeAllCalls, 2);
  });

  it('flushes debounced log entries from the last 250 ms before teardown finishes', async () => {
    const host = createHost();
    await host.init();

    host.emitAction('flavor.export', {});
    const disposePromise = host.dispose();
    const restartPromise = host.init();
    await Promise.all([disposePromise, restartPromise]);

    const persisted = await new IdbLogStorage().loadActions();
    assert.ok(
      persisted.some((entry) => entry.intent === 'flavor.export'),
      'debounced action logged right before dispose() must be written to IDB',
    );
  });

  it('keeps a failed init() repeatable', async () => {
    const host = createHost();
    let attempts = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient storage failure');
      return realLoadAll();
    };

    let changeEvents = 0;
    host.onChange(() => {
      changeEvents += 1;
    });

    await assert.rejects(() => host.init(), /transient storage failure/);
    assert.equal(changeEvents, 0);

    await host.init();
    assert.equal(attempts, 2);
    assert.equal(changeEvents, 1);

    await host.init();
    assert.equal(attempts, 2, 'subsequent init() after success must be a no-op');
  });

  it('cancels an in-flight init() on dispose() and re-wires miner suggestions on restart', async () => {
    const host = createHost();
    const firstLoadStarted = deferred();
    const firstLoadGate = deferred();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      if (loadAllCalls === 1) {
        firstLoadStarted.resolve();
        await firstLoadGate.promise;
      }
      return realLoadAll();
    };

    const firstInit = host.init();
    try {
      await firstLoadStarted.promise;
      const disposePromise = host.dispose();

      let changeEvents = 0;
      host.onChange(() => {
        changeEvents += 1;
      });
      let suggestionEvents = 0;
      host.onSuggestions(() => {
        suggestionEvents += 1;
      });

      const secondInit = host.init();
      firstLoadGate.resolve();
      await Promise.all([firstInit, disposePromise, secondInit]);

      assert.equal(loadAllCalls, 2);
      assert.equal(changeEvents, 1, 'superseded init() must not emit to the remounted listener');

      host.miner.fireNow();
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(suggestionEvents, 1, 'miner subscription must be restored after dispose() + init()');
    } finally {
      firstLoadGate.resolve();
    }
  });

  it('recovers lifecycle state and allows restart when a slot subscriber throws during dispose()', async () => {
    const host = createHost();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      return realLoadAll();
    };

    let throwOnClear = false;
    const offSlot = host.subscribeSlot('toolbar', (items) => {
      if (throwOnClear && items.length === 0) throw new Error('slot subscriber boom');
    });

    await host.init();
    assert.equal(loadAllCalls, 1);

    throwOnClear = true;
    const d1 = host.dispose();
    await assert.rejects(() => d1, /slot subscriber boom/);
    throwOnClear = false;
    offSlot();

    // Disposing state must be cleared unconditionally: a subsequent dispose()
    // starts a fresh teardown (not reusing the rejected promise) and init() restarts.
    const d2 = host.dispose();
    assert.notStrictEqual(d2, d1, 'a failed dispose() must not leave its rejected promise latched');
    await d2;

    await host.init();
    assert.equal(loadAllCalls, 2, 'host must re-initialize cleanly after a failed teardown');
  });

  it('cancels a queued init() when another dispose() arrives during teardown while preserving dispose dedup', async () => {
    const host = createHost();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      return realLoadAll();
    };

    await host.init();
    assert.equal(loadAllCalls, 1);

    const gate = deferred();
    const realDisposeAll = host.runtime.disposeAll.bind(host.runtime);
    host.runtime.disposeAll = async () => {
      await gate.promise;
      await realDisposeAll();
    };

    const d1 = host.dispose();
    let changeEvents = 0;
    host.onChange(() => {
      changeEvents += 1;
    });
    const queuedInit = host.init();
    const d2 = host.dispose();

    try {
      assert.strictEqual(d1, d2, 'dispose() during in-flight teardown still shares the same promise');
    } finally {
      gate.resolve();
      await Promise.all([d1, queuedInit, d2]);
    }

    assert.equal(loadAllCalls, 1, 'an init() superseded by a later dispose() must not start the host');
    assert.equal(changeEvents, 0, 'listeners added before the second dispose() must not be notified');

    // Confirm the host is stopped: a fresh init() afterwards runs loadAll().
    await host.init();
    assert.equal(loadAllCalls, 2);
  });

  it('drops stale in-flight suggestion filtering that finishes after dispose()', async () => {
    const host = createHost();
    await host.init();

    const listStarted = deferred();
    const listGate = deferred();
    const realList = host.storage.listExtensions.bind(host.storage);
    let interceptNext = true;
    host.storage.listExtensions = async () => {
      if (interceptNext) {
        interceptNext = false;
        listStarted.resolve();
        await listGate.promise;
        return [];
      }
      return realList();
    };

    try {
      host.miner.fireNow();
      await listStarted.promise;
      await host.dispose();

      let seenAfterDispose = 0;
      host.onSuggestions(() => {
        seenAfterDispose += 1;
      });

      listGate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(seenAfterDispose, 0, 'a mine started before dispose() must not notify post-dispose listeners');
      assert.equal(host.getSuggestions(), undefined, 'a stale mine must not repopulate cleared suggestions');
    } finally {
      listGate.resolve();
    }
  });

  it('detaches log persistence during and after dispose() and restores it on restart', async () => {
    const host = createHost();
    await host.init();

    const gate = deferred();
    const realDisposeAll = host.runtime.disposeAll.bind(host.runtime);
    host.runtime.disposeAll = async () => {
      await gate.promise;
      await realDisposeAll();
    };

    let minerPushes = 0;
    const realPush = host.miner.push.bind(host.miner);
    host.miner.push = (event) => {
      minerPushes += 1;
      realPush(event);
    };

    // Pre-dispose action must still be flushed before teardown finishes.
    host.emitAction('flavor.export', {});
    const disposePromise = host.dispose();

    try {
      minerPushes = 0;
      host.emitAction('flavor.activate', { id: 'late-during-dispose' });
      host.audit.append({ kind: 'enable', extensionId: 'late.ext' });
    } finally {
      gate.resolve();
      await disposePromise;
    }

    host.emitAction('flavor.import', {});
    assert.equal(minerPushes, 0, 'late actions during/after dispose() must not re-arm the miner');

    // Wait past the 250 ms IDB debounce window to prove no late write was queued.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const logs = new IdbLogStorage();
    const actionsAfterDispose = await logs.loadActions();
    const auditAfterDispose = await logs.loadAudit();
    assert.ok(actionsAfterDispose.some((e) => e.intent === 'flavor.export'), 'pre-dispose entry must be flushed');
    assert.ok(!actionsAfterDispose.some((e) => e.intent === 'flavor.activate'), 'action during dispose() must not persist');
    assert.ok(!actionsAfterDispose.some((e) => e.intent === 'flavor.import'), 'action after dispose() must not persist');
    assert.ok(!auditAfterDispose.some((e) => e.extensionId === 'late.ext'), 'audit during dispose() must not persist');

    // After restart, log persistence must be active again.
    await host.init();
    host.emitAction('flavor.import', {});
    await host.dispose();
    const actionsAfterRestart = await logs.loadActions();
    assert.ok(actionsAfterRestart.some((e) => e.intent === 'flavor.import'), 'restart must restore log persistence');
  });

  it('waits in dispose() for an already-started debounced IDB log write to commit', async () => {
    const host = createHost();
    await host.init();

    const txStarted = deferred();
    const txGate = deferred();
    const origTransaction = IDBDatabase.prototype.transaction;
    let intercepted = false;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      storeNames: string | Iterable<string>,
      mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ): IDBTransaction {
      const tx = origTransaction.call(this, storeNames, mode, options);
      if (!intercepted && storeNames === 'action-events' && mode === 'readwrite') {
        intercepted = true;
        txStarted.resolve();
        let wrappedOnComplete: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
        Object.defineProperty(tx, 'oncomplete', {
          configurable: true,
          get: () => wrappedOnComplete,
          set: (fn: ((this: IDBTransaction, ev: Event) => unknown) | null) => {
            wrappedOnComplete = fn
              ? function (this: IDBTransaction, ev: Event) {
                void txGate.promise.then(() => fn.call(this, ev));
              }
              : null;
          },
        });
      }
      return tx;
    };

    try {
      // Queue a debounced action and wait until the 250 ms timer has started its IDB write
      // (at which point actionPending is already empty while the transaction is still in flight).
      host.emitAction('flavor.export', {});
      await txStarted.promise;

      let disposeSettled = false;
      const disposePromise = host.dispose();
      void disposePromise.then(() => {
        disposeSettled = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(disposeSettled, false, 'dispose() must not resolve before an already-started log write commits');

      txGate.resolve();
      await disposePromise;
      assert.equal(disposeSettled, true);

      const persisted = await new IdbLogStorage().loadActions();
      assert.ok(persisted.some((e) => e.intent === 'flavor.export'), 'in-flight debounced action must be committed');
    } finally {
      txGate.resolve();
      IDBDatabase.prototype.transaction = origTransaction;
    }
  });

  it('surfaces the real error and clears initializing when init() throws synchronously before its first await', async () => {
    const host = createHost();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      return realLoadAll();
    };

    const realActionLog = host.actionLog;
    let failOnce = true;
    Object.defineProperty(host, 'actionLog', {
      configurable: true,
      get() {
        if (failOnce) {
          failOnce = false;
          throw new Error('sync init boom');
        }
        return realActionLog;
      },
    });

    try {
      await assert.rejects(() => host.init(), /sync init boom/);
      await host.init();
      assert.equal(loadAllCalls, 1, 'retry after a synchronous init() throw must run loadAll()');
    } finally {
      Object.defineProperty(host, 'actionLog', {
        configurable: true,
        writable: true,
        value: realActionLog,
      });
    }
  });

  it('surfaces the real error and clears disposing when dispose() throws synchronously before its first await', async () => {
    const host = createHost();
    let loadAllCalls = 0;
    const realLoadAll = host.loader.loadAll.bind(host.loader);
    host.loader.loadAll = async () => {
      loadAllCalls += 1;
      return realLoadAll();
    };

    await host.init();
    assert.equal(loadAllCalls, 1);

    const origFlush = IdbLogStorage.prototype.flush;
    let failOnce = true;
    IdbLogStorage.prototype.flush = function () {
      if (failOnce) {
        failOnce = false;
        throw new Error('sync flush boom');
      }
      return origFlush.call(this);
    };

    try {
      const d1 = host.dispose();
      await assert.rejects(() => d1, /sync flush boom/);

      const d2 = host.dispose();
      assert.notStrictEqual(d2, d1, 'a synchronously failing dispose() must clear disposing');
      await d2;

      await host.init();
      assert.equal(loadAllCalls, 2, 'host must restart after a synchronous dispose() throw');
    } finally {
      IdbLogStorage.prototype.flush = origFlush;
    }
  });
});
