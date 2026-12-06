/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '../../store/index.js';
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
  const refresh = () => {
    void refreshLoadedContentLibraries();
  };
  subscribeContentChanges(kind => {
    void refreshLoadedContentLibraries(kind);
  });
  window.addEventListener('focus', refresh);
  window.addEventListener('storage', event => {
    if (!event.key || event.newValue === null || !event.key.startsWith('ifc-lite-')) return;
    const { key, newValue } = event;
    void Promise.all([
      import('./content-backup.js'),
      import('./content-registry.js'),
      import('./content-boot-hosts.js'),
    ]).then(async ([{ preserveLegacyChange }, { contentKindForLegacyKey }, { contentHosts }]) => {
      await preserveLegacyChange(key, newValue);
      // Hydrate the controller's status too, so a later save keeps the notice.
      const kind = contentKindForLegacyKey(key);
      if (kind) return contentHosts()[kind].refresh();
    }).catch(error => console.warn('[User content] Could not preserve an older tab change; legacy key retained', error));
  });
}
