/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getToasts, toast } from '@/components/ui/toast-store';

/** One message about the outcome: a later refresh or retry replaces what the last one said about its failures. */
export const REFRESH_OUTCOME = 'refresh-outcome';
let waiting: ReadonlySet<string> = new Set();

/** Say which models a refresh could not load again, and offer to load them under the ids they had. */
export function offerRefreshRetry(message: string, label: string, modelIds: readonly string[], retry: () => void): void {
  waiting = new Set(modelIds);
  // The message stays while the models are loaded, and the outcome replaces it.
  toast.error(message, REFRESH_OUTCOME, { label, onClick: retry, dismiss: false });
}

/** Whether this model can still come back with its unsaved work: as long as the message offers Retry (#14860). */
export function awaitsRefreshRetry(modelId: string | null): boolean {
  return modelId !== null && waiting.has(modelId) && getToasts().some(({ key, type }) => key === REFRESH_OUTCOME && type === 'error');
}
