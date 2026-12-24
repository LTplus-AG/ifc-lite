/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The open models stay: the user kept their unexported edits, or the load was refused or failed before it replaced them (#14927). */
export class OpenModelsKept extends Error {}

let answer: Promise<boolean> = Promise.resolve(false);

/** The load that was just asked for waits for this answer: whether it has replaced the open models. */
export function noteReplaceAnswer(replaced: Promise<boolean>): void {
  answer = replaced;
}

/**
 * Ask the mounted file commands for a load that replaces the open models. Returns once they are gone, so a
 * caller can then wait for the store to settle; rejects with {@link OpenModelsKept} when they stay.
 */
export async function requestReplacingLoad(event: string, detail: File | File[]): Promise<void> {
  answer = Promise.resolve(false); // stays when the request is refused without a question
  window.dispatchEvent(new CustomEvent(event, { detail }));
  if (!await answer) throw new OpenModelsKept('The open models stay open');
}
