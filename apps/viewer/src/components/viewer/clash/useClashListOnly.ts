/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useState } from 'react';
import { safeStorageGet, safeStorageSet } from '@/utils/safeStorage';

/** localStorage key, namespaced like the other `ifc-lite:` panel preferences. */
export const CLASH_LIST_ONLY_KEY = 'ifc-lite:clash:list-only';

/**
 * "List only" mode of the clash panel: everything between the header and the
 * result list folds into one slim line. The choice is a per-user preference,
 * so it survives a reload and a re-run.
 */
export function useClashListOnly(): [boolean, (next: boolean) => void] {
  const [listOnly, setListOnly] = useState(() => safeStorageGet(CLASH_LIST_ONLY_KEY) === '1');
  const change = useCallback((next: boolean) => {
    setListOnly(next);
    safeStorageSet(CLASH_LIST_ONLY_KEY, next ? '1' : '0');
  }, []);
  return [listOnly, change];
}
