/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Face, Source, StudyOptions, Surface } from './types';
import type { Snapshot, ContextSettings, ContextView } from './surroundings-types';
import type { TerrainData } from './terrain';

export interface Preview extends Pick<Face,'id'|'key'|'name'> {
  area: number;
  cells: number;
}
export type Start = { sources: Source[]; options: StudyOptions; snapshot: Snapshot };
/** Saved surroundings to rebuild as a check, without the model's roofs. */
export type Check = { check: Pick<Snapshot, 'osm'|'settings'|'latitude'|'longitude'> & { site: StudyOptions['site']; ground: TerrainData['near'] } };
export type Job = Start | { keys: string[] } | { settings: ContextSettings } | Check;
export type Update = { preview: Preview[]; view: ContextView } | { progress: number } | { error: string } | { results: Surface[] }
  /** Why the surroundings cannot be built, or null if they can. */
  | { refused: string | null };

/** A worker script that fails to load reports no message, and an empty error would show nothing. */
export const workerCrash = (event: { message?: string }) => new Error(event.message || 'The solar study worker could not be started.');
export const workerMessageError = () => new Error('The solar study worker sent an unreadable message.');
