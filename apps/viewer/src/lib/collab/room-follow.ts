/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';

const LIVE_DEBOUNCE_MS = 800;

interface RoomDocEvents { on(event: 'update', run: () => void): void; off(event: 'update', run: () => void): void }

/** Build the room's model again whenever the document changes, and say so when that fails. */
export function createRoomFollower({ doc, reconstruct, live, hasModel, notify }: {
  doc: RoomDocEvents;
  /** False when a build that already runs took this over. */
  reconstruct: () => Promise<boolean>;
  live: () => boolean;
  /** False while nothing of the room is on screen yet. */
  hasModel: () => boolean;
  notify: (message: string) => void;
}): { refresh: () => Promise<void>; attach: () => void; detach: () => void } {
  // What is on screen stays when a change cannot be read. Told once, until one can be again.
  let unread = false;
  const refresh = async (): Promise<void> => {
    try {
      if (await reconstruct()) unread = false;
    } catch (error) {
      console.error('[collab] room rebuild failed:', error);
      if (!unread && live()) {
        notify(translate(hasModel() ? 'notices.collab.changesNotShown' : 'notices.collab.modelNotShown',
          { reason: error instanceof Error ? error.message : String(error) }));
      }
      unread = true;
    }
  };

  let debounce: ReturnType<typeof setTimeout> | null = null;
  const onUpdate = (): void => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => { void refresh(); }, LIVE_DEBOUNCE_MS);
  };
  return {
    refresh,
    attach: () => doc.on('update', onUpdate),
    detach: () => {
      if (debounce) clearTimeout(debounce);
      try {
        doc.off('update', onUpdate);
      } catch {
        /* swallow-ok: listener teardown during room leave is safe to ignore */
      }
    },
  };
}
