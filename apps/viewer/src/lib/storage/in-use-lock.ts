/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Web Locks that show every tab which stored data is in use (#14767, #14851). Whoever uses it holds the lock shared.
 * Whoever removes it needs the lock alone, and never waits for it.
 */

/** A load waits this long for a lock or a removal. */
const WAIT_MS = 5_000;

/** Runs `work` with a signal that comes after `WAIT_MS`. */
export async function limited<T>(work: (late: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), WAIT_MS);
  try {
    return await work(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Hold the lock until the returned function is called, or the tab or worker ends. Null when it is not given in time. */
export async function holdShared(locks: LockManager, name: string): Promise<(() => void) | null> {
  try {
    return await limited(late => new Promise<() => void>((resolve, reject) => {
      late.addEventListener('abort', () => reject(late.reason));
      locks.request(name, { mode: 'shared', signal: late }, () => {
        if (late.aborted) return undefined;
        return new Promise<void>(release => { resolve(release); });
      }).catch(reject);
    }));
  } catch (error) {
    console.debug('[storage] no lock on stored data:', error);
    return null;
  }
}

/** Run `work` while nobody holds any of the locks `names`, or return null when somebody does. */
export async function whenUnused<T>(locks: LockManager, names: readonly string[], work: () => Promise<T>): Promise<T | null> {
  const [name, ...others] = names;
  if (name === undefined) return work();
  return await locks.request(name, { ifAvailable: true }, async lock => (lock ? whenUnused(locks, others, work) : null));
}

/** The names of all locks that somebody holds now. */
export async function heldLocks(locks: LockManager): Promise<Set<string | undefined>> {
  const { held = [] } = await locks.query();
  return new Set(held.map(lock => lock.name));
}

/** What one store holds. An entry is `unchecked` when it is not known whether somebody uses it. Those stay. */
export interface StoredSpace { used: number; free: number; inUse: number; unchecked: number }
export interface Cleared { freed: number; inUse: number; unchecked: number; failed: number }
