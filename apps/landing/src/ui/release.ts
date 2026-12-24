/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * For pages that were open while a new release went out. The files of a release have its content in their names, so
 * what such a page has not loaded yet is gone from the server. Loading the page again brings the new ones.
 */

/** Releases this tab has reloaded to get away from, each at most once. */
const KEY = 'ifclite-reloaded';

interface Page {
  /** Address of the script this page runs. Its name changes with every release. */
  script: string;
  /** The page as it is on the server now. */
  fetchPage(): Promise<string>;
  reload(): void;
  storage(): Pick<Storage, 'getItem' | 'setItem'>;
}

const thisPage = (): Page => ({
  script: document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? '',
  async fetchPage() {
    const answer = await fetch(location.pathname, { cache: 'no-store' });
    if (!answer.ok) throw new Error(`${location.pathname}: ${answer.status}`);
    return answer.text();
  },
  reload: () => location.reload(),
  // Reading the property already throws where storage is blocked.
  storage: () => sessionStorage,
});

export class Release {
  constructor(private readonly page: Page = thisPage()) {}

  /** Whether the server has another release than this page. No answer, or a strange one, counts as no. */
  async replaced(): Promise<boolean> {
    const { script, fetchPage } = this.page;
    if (!script) return false;
    try {
      const now = await fetchPage();
      // A sign-in page of some network is not a release.
      return now.includes('data-stop="0"') && !now.includes(`"${script}"`);
    } catch (error) {
      console.warn('[page] could not ask for a new release', error);
      return false;
    }
  }

  /** Loads the page again, once for each release. Returns false when that has been tried or cannot be remembered. */
  renew(): boolean {
    const { script, storage, reload } = this.page;
    try {
      const left = (storage().getItem(KEY) ?? '').split(' ').filter(Boolean);
      if (left.includes(script)) return false;
      storage().setItem(KEY, [...left, script].join(' '));
    } catch (error) {
      console.warn('[page] not reloading, because this tab could not remember it', error);
      return false;
    }
    reload();
    return true;
  }
}
