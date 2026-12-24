/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getToasts, toast } from '@/components/ui/toast-store';

/** Only the offer to retry and the outcome of a retry have this key, so nothing else can take the offer away. */
const RETRY_MESSAGE = 'refresh-retry';
let waiting: readonly string[] = [];

/** Say which models a refresh could not load again, and offer to load them under the ids they had. */
export function offerRefreshRetry(message: string, label: string, modelIds: readonly string[], retry: () => void): void {
  waiting = modelIds;
  // The message stays while the models are loaded, and the outcome replaces it.
  toast.error(message, RETRY_MESSAGE, { label, onClick: retry, dismiss: false });
}

/** Say that a retry loaded every model, in place of the offer. */
export function reportRefreshRetried(message: string): void {
  toast.success(message, undefined, RETRY_MESSAGE);
}

/** The models that can still come back with their unsaved work: as long as the message offers Retry (#14860). */
export function modelsAwaitingRefreshRetry(): readonly string[] {
  return getToasts().some(({ key, type }) => key === RETRY_MESSAGE && type === 'error') ? waiting : [];
}
