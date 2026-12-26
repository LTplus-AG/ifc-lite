/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoredSpace } from '@/lib/storage/in-use-lock';

export const loadStoredModels = () => import('@/lib/storage/stored-models');

/** null until the first answer. */
export type MeasuredSpace = StoredSpace | 'unreadable' | null;

/**
 * The space of the stored models for `useSyncExternalStore`. It is measured when
 * someone starts to look, on request, and whenever the tab is looked at again:
 * models may have been closed in another tab meanwhile.
 */
export function createStoredSpaceSource(read = async (): Promise<StoredSpace> => (await loadStoredModels()).measureStoredModels()) {
  let space: MeasuredSpace = null;
  let latest = 0;
  let left = new AbortController();
  const watchers = new Set<() => void>();

  const measure = async (): Promise<StoredSpace | null> => {
    const run = ++latest;
    const show = (now: StoredSpace | 'unreadable') => {
      if (run !== latest) return;
      space = now;
      for (const changed of watchers) changed();
    };
    try {
      const now = await read();
      show(now);
      return now;
    } catch (error) {
      console.warn('[StoredModels] space not measured:', error);
      show('unreadable');
      return null;
    }
  };

  const again = () => { if (!document.hidden) void measure(); };
  const subscribe = (changed: () => void) => {
    if (watchers.size === 0) {
      left = new AbortController();
      window.addEventListener('focus', again);
      document.addEventListener('visibilitychange', again);
      void measure();
    }
    watchers.add(changed);
    return () => {
      watchers.delete(changed);
      if (watchers.size > 0) return;
      left.abort();
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  };

  /** `untilLeft` ends when nobody looks any more. */
  return { measure, subscribe, current: () => space, untilLeft: () => left.signal };
}
