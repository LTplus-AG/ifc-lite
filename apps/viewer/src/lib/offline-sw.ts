/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Registers the build-generated offline app-shell Service Worker (`/sw.js`)
 * when the document and foreground geometry load have settled.
 *
 * Kill switches:
 * - `?sw=0`: skips registration and unregisters any existing worker.
 * - Dev builds skip by default unless `?sw=1` is passed.
 */

import { afterSceneSettled, isSceneSettled } from './scene-settled.js';

const SW_URL = '/sw.js';

function isServiceWorkerEligible(): { eligible: boolean; forceUnregister: boolean } {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { eligible: false, forceUnregister: false };
  }
  if (!('serviceWorker' in navigator)) return { eligible: false, forceUnregister: false };
  const proto = window.location?.protocol;
  if (proto !== 'https:' && proto !== 'http:') return { eligible: false, forceUnregister: false };
  const params = new URLSearchParams(window.location.search);
  if (params.get('sw') === '0') return { eligible: false, forceUnregister: true };
  if (import.meta.env?.DEV && params.get('sw') !== '1') {
    return { eligible: false, forceUnregister: false };
  }
  return { eligible: true, forceUnregister: false };
}

/** Prepare the offline shell during idle time, after the foreground load. */
export function registerOfflineServiceWorker(): void {
  const { eligible, forceUnregister } = isServiceWorkerEligible();
  if (forceUnregister) {
    const expectedUrl = new URL(SW_URL, window.location.origin).href;
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) {
        const scriptUrl = reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL;
        if (scriptUrl === expectedUrl) void reg.unregister();
      }
    }).catch((err: unknown) => {
      console.warn('[offline-sw] unregister failed:', err);
    });
    return;
  }
  if (!eligible) return;

  const start = () => {
    if (!isSceneSettled()) {
      // A timed-out wait still needs another idle turn to recheck the live scene.
      afterSceneSettled(schedule);
      return;
    }
    void navigator.serviceWorker.register(SW_URL, { scope: '/' }).catch((err: unknown) => {
      console.warn('[offline-sw] registration unavailable:', err);
    });
  };
  const schedule = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(start);
    else setTimeout(start, 0);
  };
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
}
