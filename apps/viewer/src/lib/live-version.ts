/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Is a different version of the viewer live than the one this tab runs?
 *
 * A missing file looks the same whether a deploy replaced it or the live
 * version simply lacks it, and only the first is fixed by a reload (#14702).
 * The answer comes from the site's own HTML: every build names its entry
 * module by content hash and, on the hosted site, by deployment directory
 * (scripts/lib/deployment-assets-dir.mjs). A live page that names another
 * entry is another version. Only a page that says it is the viewer counts: a
 * sign-in page answers with scripts of its own, and reloading would lead there.
 *
 * The request must reach the LIVE deployment. The root middleware pins this
 * browser to the deployment that served the page with a `__vdpl` cookie, and
 * the host answers any request carrying it from that old deployment. So no
 * cookies are sent, which also keeps the response from moving the pin, and no
 * cache is read. The offline service worker leaves this request alone: it only
 * answers navigations and assets.
 */

export type LiveVersion = 'newer' | 'same' | 'unknown';

const TIMEOUT_MS = 5000;

/** The module scripts a page starts from, as absolute URLs without extension-injected ones. */
function entryModules(page: Document, base: string): Set<string> {
  const urls = new Set<string>();
  for (const script of page.querySelectorAll('script[type="module"][src]')) {
    const url = new URL(script.getAttribute('src') ?? '', base);
    if (url.protocol === 'https:' || url.protocol === 'http:') urls.add(url.href);
  }
  return urls;
}

let checking: Promise<LiveVersion> | null = null;
let last: LiveVersion | null = null;

/** What the latest check found, or null before the first. */
export function lastLiveVersion(): LiveVersion | null {
  return last;
}

/** Never rejects. Offline, a failed request or a page that is not the viewer is `unknown`. Concurrent calls share one request. */
export function checkLiveVersion(): Promise<LiveVersion> {
  checking ??= readLiveVersion().then((live) => { checking = null; last = live; return live; });
  return checking;
}

async function readLiveVersion(): Promise<LiveVersion> {
  if (navigator.onLine === false) return 'unknown';
  try {
    const url = new URL(import.meta.env?.BASE_URL ?? '/', window.location.href).href;
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok || response.redirected) return 'unknown';
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (!page.querySelector('meta[name="ifclite-viewer"]')) return 'unknown';
    const live = entryModules(page, url);
    const own = entryModules(document, url);
    if (live.size === 0 || own.size === 0) return 'unknown';
    return [...live].every((entry) => own.has(entry)) ? 'same' : 'newer';
  } catch (err) {
    console.warn('[live-version] could not check for a newer version', err);
    return 'unknown';
  }
}
