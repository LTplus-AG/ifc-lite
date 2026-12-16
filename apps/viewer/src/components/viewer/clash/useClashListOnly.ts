/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';

/** Re-exported so callers and tests keep one spelling of the key; it lives with the store field it backs. */
export { CLASH_LIST_ONLY_KEY } from '@/store/slices/clashSlice';

/**
 * "List only" mode of the clash panel: everything between the header and the
 * result list folds into one slim line. The choice is a per-user preference in
 * the store (persisted by `setClashListOnly`), so it survives a reload and a
 * re-run, and a tour step can leave it to reach a folded anchor.
 */
export function useClashListOnly(): [boolean, (next: boolean) => void] {
  const listOnly = useViewerStore((s) => s.clashListOnly);
  const setListOnly = useViewerStore((s) => s.setClashListOnly);
  return [listOnly, setListOnly];
}
