/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dismiss, getToasts, toast } from '@/components/ui/toast-store';

/** Only the offer to retry and the outcome of a retry have this key, so nothing else can take the offer away. */
const RETRY_MESSAGE = 'refresh-retry';
/** The offer on screen, with the models whose unsaved work waits for it. */
let offer: { modelIds: readonly string[] } | null = null;
let session = {};
const NONE: readonly string[] = [];

/** The session the open models belong to. A model must not be loaded into a later one. */
export function refreshSession(): object {
  return session;
}

/** Everything is being replaced: the work that waited is gone, and so is the offer to bring it back. */
export function endRefreshSession(): void {
  session = {};
  if (!offer) return;
  offer = null;
  for (const { id, key } of getToasts()) if (key === RETRY_MESSAGE) dismiss(id);
}

/** Say which models a refresh could not load again, and offer to load them under the ids they had. Closing the message is giving up. */
export function offerRefreshRetry(message: string, label: string, modelIds: readonly string[], retry: () => void, giveUp: () => void): void {
  const made = { modelIds };
  offer = made;
  const onGivenUp = () => {
    if (offer !== made) return;
    offer = null;
    giveUp();
  };
  // The message stays while the models are loaded, and the outcome replaces it.
  toast.error(message, RETRY_MESSAGE, { label, onClick: retry, dismiss: false, onGivenUp });
}

/** Say that a retry loaded every model, in place of the offer. */
export function reportRefreshRetried(message: string): void {
  offer = null;
  toast.success(message, undefined, RETRY_MESSAGE);
}

/** The models that can still come back with their unsaved work: as long as the message offers Retry (#14860). Changes with the toasts. */
export function modelsAwaitingRefreshRetry(): readonly string[] {
  return offer?.modelIds ?? NONE;
}
