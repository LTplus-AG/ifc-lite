/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { beforeEach } from 'node:test';

// happy-dom has no Web Locks. Run uncontended writes immediately, and let a
// second tab keep the lock across a turn to exercise real queued writes.
beforeEach(() => {
  const queues = new Map<string, Array<() => void>>();
  const locks: Pick<LockManager, 'request'> = {
    request(name, optionsOrCallback, callback?) {
      const run = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
      if (typeof run !== 'function') throw new Error('Expected a lock callback');
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      return new Promise((resolve, reject) => {
        const release = () => { queue.shift(); queue[0]?.(); };
        queue.push(() => {
          try {
            const result = run({ name, mode: 'exclusive' });
            if (result instanceof Promise) void result.then(resolve, reject).finally(release);
            else { resolve(result); release(); }
          } catch (error) { reject(error); release(); }
        });
        if (queue.length === 1) queue[0]();
      });
    },
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
});
