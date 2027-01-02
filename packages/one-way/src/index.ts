/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One way per job. Private and not published; every name here is a working name.
 *
 * SI units in and out. A class includes its subclasses. An element's own value counts first, otherwise its type's.
 * Nothing usable: it throws. Partly usable: you get that part, and `problems` of the same result says what is missing.
 * Ids are the GlobalId. Twice in one file: the second gets `~2`. Without one: `#` and the number of the record. problems() names both.
 */
import { createModel } from './change/create.js';
import { openModel, prepareEngine } from './open/open.js';
import type { Model, OpenOptions, Source } from './types/model.js';

/** Optional. Starts the engine before a file is chosen, or hands in the engine file yourself (offline, strict hosts). */
export function prepare(options?: { engine?: URL | ArrayBuffer }): Promise<void> {
  return prepareEngine(options);
}

/** IFC, IFCZIP or IFCX, in the browser and in Node. Several sources: IFCX layers, base first.
 *  Comes back as soon as format, units and place are known; the rest goes on while you work. */
export function open(source: Source | readonly Source[], options?: OpenOptions): Promise<Model> {
  return openModel(source, options);
}

/** A new, empty model with project, site and building, in metres. Saved as IFC4. */
export function create(name: string): Promise<Model> {
  return createModel(name);
}

export { IfcError } from './errors.js';
export type {
  Body,
  Change,
  CheckResult,
  Clash,
  Details,
  Difference,
  Element,
  Format,
  MapPosition,
  Measures,
  Model,
  OpenOptions,
  Part,
  Point,
  Problem,
  RawRecord,
  Source,
  Storey,
  Value,
  Verdict,
} from './types/model.js';
