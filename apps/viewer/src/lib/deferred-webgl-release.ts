/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Defer synchronous `WEBGL_lose_context.loseContext()` GPU flushes while a model load is in flight. */
import { useViewerStore } from '@/store';

const FALLBACK_RELEASE_MS = 3_000;

export function runOrDeferWebglRelease(release: () => void): void {
  if (!useViewerStore.getState().loading) { release(); return; }
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe?.();
    release();
  };
  unsubscribe = useViewerStore.subscribe((state) => {
    if (!state.loading) {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { if (!useViewerStore.getState().loading) finish(); }, 50);
    }
  });
  timer = setTimeout(finish, FALLBACK_RELEASE_MS);
}
