/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Notes that a saved heading is being applied to a reopened model (#14787). That takes memory, and a tab that runs out
 * of it is closed by the browser without a word. Without the note the next opening would do the same again, every time.
 */

import type { ModelPlacement } from './state.js';

const PREFIX = 'ifc-lite:placements:turning:';
/** Drawing the turned shapes takes memory too, in the moments after they were turned. */
const DRAWN_AFTER_MS = 5_000;
/** The attempts of this page: their notes do not come from a tab that was closed. */
const running = new Map<string, () => void>();

/** Another saved position is not the one that failed. The pivot is left out: it is told differently in another frame. */
const noteOf = ({ translation, rotation }: ModelPlacement): string => JSON.stringify([translation, rotation.angle]);

/** A note names its attempt too: another tab may have written its own over it. */
const SEPARATOR = '#';

/** Whether the page went away the last time `saved` was being applied to the model with this source. */
export function savedTurnWasCutShort(sourceContentHash: string, saved: ModelPlacement): boolean {
  if (running.has(sourceContentHash)) return false;
  try { return localStorage.getItem(PREFIX + sourceContentHash)?.split(SEPARATOR)[0] === noteOf(saved); }
  catch (error) {
    console.warn('[Reposition] The note on a saved heading was not read:', error);
    return false;
  }
}

/** Call before the shapes are read. The returned function takes the note back; with `turned` once the shapes had time to be drawn. */
export function noteSavedTurn(sourceContentHash: string, saved: ModelPlacement): (turned?: boolean) => void {
  running.get(sourceContentHash)?.();
  const note = `${noteOf(saved)}${SEPARATOR}${crypto.randomUUID()}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => {
    clearTimeout(timer);
    window.removeEventListener('pagehide', end);
    if (running.get(sourceContentHash) !== end) return;
    running.delete(sourceContentHash);
    try { if (localStorage.getItem(PREFIX + sourceContentHash) === note) localStorage.removeItem(PREFIX + sourceContentHash); }
    catch (error) { console.warn('[Reposition] The note on a saved heading was not removed:', error); }
  };
  running.set(sourceContentHash, end);
  window.addEventListener('pagehide', end); // closed or left by the user: a tab that ran out of memory gets no such event
  try { localStorage.setItem(PREFIX + sourceContentHash, note); }
  catch (error) { console.warn('[Reposition] No note was made of a saved heading:', error); }
  return (turned = false) => { if (turned) timer = setTimeout(end, DRAWN_AFTER_MS); else end(); };
}
