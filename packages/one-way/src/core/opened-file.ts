/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { OpenOptions, Part, Problem } from '../types/model.js';
import type { Ids } from './ids.js';
import type { MissingParts } from './missing-parts.js';

/** What `open` hands to every other call. Internal. */
export interface OpenedFile {
  readonly name: string;
  readonly schema: string;
  /** All data of the file. Rejects if it can't be read; never half a store. */
  readonly data: Promise<IfcDataStore>;
  readonly ids: Promise<Ids>;
  readonly prepared: NonNullable<OpenOptions['shapes']>;
  readonly shapes: ShapeSource;
  /** What opening itself noticed, for example an id that is there twice. */
  readonly notes: Promise<readonly Problem[]>;
  /** Aborted as soon as the model is closed or cancelled; `reason` is what every later call throws. */
  readonly ended: AbortSignal;
  end(reason: unknown): void;
}

/** Full-detail parts from the engine, by the number of the element's record. */
export interface ShapeSource {
  /** null = everything that stands in the building. An empty set gives nothing. */
  parts(records: ReadonlySet<number> | null, signal: AbortSignal): AsyncIterable<Part>;
  /** undefined = the engine doesn't say. That is "unknown", not "nothing is missing". */
  missing(): Promise<MissingParts | undefined>;
}
