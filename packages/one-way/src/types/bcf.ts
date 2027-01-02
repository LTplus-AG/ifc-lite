/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Camera } from './viewer.js';
export interface Topic {
  /** For a new one: crypto.randomUUID(). */
  id: string; title: string; status: string | null; text: string | null;
  /** date: new Date().toISOString(). author null = unknown. */
  comments: { author: string | null; date: string | null; text: string }[];
  /** The first one is the main one; there can be none. Show one with viewer.go(view). ids: the elements to be marked. BCF knows only the GlobalId, not the file: if two models share one, name file and element in `text` too. The camera may be null. */
  views: View[];
  /** Everything else from the file. Keep it, and writeBcf puts it back. */
  other?: unknown;
}
export interface View { camera: Camera | null; ids: string[]; image: Blob | null; other?: unknown }
