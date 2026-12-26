/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Requests that rooms opening at the same time share, beyond one for each room. */
const SHARED_LOAD_REQUESTS = 16;

/**
 * Requests that all rooms opening at the same time may have open together. The
 * AWS SDK's default pool has 50 connections, so live saves keep some of them.
 */
const MAX_LOAD_REQUESTS = 40;

interface Waiter {
  load: object;
  grant: (release: () => void) => void;
}

/**
 * The requests that the `load()` calls of one `S3Persistence` may have open.
 * A load with none open gets the next free place, so a large room cannot hold
 * up a small one. The others take turns. Each load waits for one place at a time.
 */
export class LoadSlots {
  private open = 0;
  private readonly openOf = new Map<object, number>();
  private waiting: Waiter[] = [];

  /** Resolves with the function that gives the place back. */
  take(load: object): Promise<() => void> {
    return new Promise((grant) => {
      this.waiting.push({ load, grant });
      this.grantFree();
    });
  }

  private grantFree(): void {
    while (this.waiting.length > 0) {
      let next = this.open < MAX_LOAD_REQUESTS ? this.waiting.findIndex((w) => !this.openOf.has(w.load)) : -1;
      if (next < 0 && this.open < SHARED_LOAD_REQUESTS) next = 0;
      if (next < 0) return;
      const [{ load, grant }] = this.waiting.splice(next, 1);
      this.open++;
      this.openOf.set(load, (this.openOf.get(load) ?? 0) + 1);
      grant(() => {
        this.open--;
        const left = this.openOf.get(load)! - 1;
        if (left > 0) this.openOf.set(load, left);
        else this.openOf.delete(load);
        this.grantFree();
      });
    }
  }
}

/**
 * Fetch every key and return the results in the order of `keys`. The first
 * error rejects at once: it aborts the requests that are still open, and no
 * other one starts. An open request keeps its place until it has ended.
 */
export async function fetchAll<T>(
  keys: readonly string[],
  slots: LoadSlots,
  load: object,
  fetchOne: (key: string, signal: AbortSignal) => Promise<T>,
): Promise<T[]> {
  const results = new Array<T>(keys.length);
  const running = new Set<AbortController>();
  return new Promise<T[]>((resolve, reject) => {
    let left = keys.length;
    let failed = false;
    const fail = (err: unknown) => {
      failed = true;
      reject(err);
      for (const request of running) request.abort();
    };
    const startAll = async () => {
      for (let i = 0; i < keys.length; i++) {
        const release = await slots.take(load);
        if (failed) return release();
        const request = new AbortController();
        running.add(request);
        fetchOne(keys[i], request.signal).then((result) => {
          results[i] = result;
          if (--left === 0) resolve(results);
        }, fail).finally(() => {
          running.delete(request);
          release();
        });
      }
    };
    if (left === 0) resolve(results);
    else startAll().catch(fail);
  });
}
