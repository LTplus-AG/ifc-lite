/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Defer synchronous `WEBGL_lose_context.loseContext()` GPU flushes while a model load is in flight. */
import { useViewerStore } from '@/store';

const SETTLE_DELAY_MS = 50;

export function runOrDeferWebglRelease(release: () => void): void {
  if (!useViewerStore.getState().loading) { release(); return; }
  let done = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    unsubscribe?.();
    release();
  };
  unsubscribe = useViewerStore.subscribe((state) => {
    if (state.loading) {
      if (settleTimer !== undefined) { clearTimeout(settleTimer); settleTimer = undefined; }
    } else if (settleTimer === undefined) {
      settleTimer = setTimeout(() => { settleTimer = undefined; if (!useViewerStore.getState().loading) finish(); }, SETTLE_DELAY_MS);
    }
  });
}
