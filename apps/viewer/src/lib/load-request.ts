/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The user kept the open models, because opening others would have discarded their unexported edits (#14927). */
export class OpenModelsKept extends Error {}

let answer: Promise<boolean> = Promise.resolve(true);

/** The load that was just asked for waits for this answer: whether the open models may be replaced. */
export function noteReplaceAnswer(agreed: Promise<boolean>): void {
  answer = agreed;
}

/**
 * Ask the mounted file commands for a load that replaces the open models. Returns once it was started, so a
 * caller can then wait for the store to settle; rejects with {@link OpenModelsKept} when the user declined.
 */
export async function requestReplacingLoad(event: string, detail: File | File[]): Promise<void> {
  answer = Promise.resolve(true);
  window.dispatchEvent(new CustomEvent(event, { detail }));
  if (!await answer) throw new OpenModelsKept('The open models stay open');
}
