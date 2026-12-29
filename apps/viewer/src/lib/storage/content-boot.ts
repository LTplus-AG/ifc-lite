/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '../../store/index.js';
import { refreshColdBcfOutboxRunningCount } from '../bcf-publication/outbox-running-count.js';
import { subscribeContentChanges } from './content-events.js';
import { activateContentLibraries, refreshLoadedContentLibraries } from './content-library.js';

let installed = false;
export function initializeUserContent(): void {
  if (installed) return;
  installed = true;
  const { initializeBcfAutosave, flushBcfAutosave } = useViewerStore.getState();
  void initializeBcfAutosave();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushBcfAutosave();
  });
  void activateContentLibraries();
  void refreshColdBcfOutboxRunningCount();
  const refresh = () => {
    void refreshLoadedContentLibraries();
    void refreshColdBcfOutboxRunningCount();
  };
  subscribeContentChanges(kind => {
    void refreshLoadedContentLibraries(kind);
    if (kind === 'bcfOutbox') void refreshColdBcfOutboxRunningCount();
  });
  window.addEventListener('focus', refresh);
  window.addEventListener('storage', event => {
    if (!event.key || event.newValue === null || !event.key.startsWith('ifc-lite-')) return;
    const { key, newValue } = event;
    void (async () => {
      const { contentKindForLegacyKey } = await import('./content-registry.js');
      const kind = contentKindForLegacyKey(key);
      if (!kind) return;
      const { preserveLegacyChange } = await import('./content-backup.js');
      await preserveLegacyChange(key, newValue);
      // Load hosts only after the recovery row is committed so initialize/refresh sees it.
      const { contentHosts } = await import('./content-boot-hosts.js');
      const host = contentHosts()[kind];
      await host.initialize();
      await host.refresh();
    })().catch(error => console.warn('[User content] Could not preserve an older tab change; legacy key retained', error));
  });
}
