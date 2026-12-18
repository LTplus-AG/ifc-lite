/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Face, Source, StudyOptions, Surface } from './types';
import type { Snapshot, ContextSettings, ContextView } from './surroundings-types';

export interface Preview extends Pick<Face,'id'|'key'|'name'> {
  area: number;
  cells: number;
}
export type Start = { sources: Source[]; options: StudyOptions; snapshot: Snapshot };
export type Job = Start | { keys: string[] } | { settings: ContextSettings };
export type Update = { preview: Preview[]; view: ContextView } | { progress: number } | { error: string } | { results: Surface[] };
