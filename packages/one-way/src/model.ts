/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edit } from './change/edit.js';
import { check } from './check/check.js';
import { checkSchema } from './check/check-schema.js';
import { clash } from './compare/clash.js';
import { compare } from './compare/compare.js';
import type { OpenedFile } from './core/opened-file.js';
import { IfcError } from './errors.js';
import { measure } from './measure/measure.js';
import { problems } from './problems/problems.js';
import { list } from './read/list.js';
import { mapPosition } from './read/map-position.js';
import { read } from './read/read.js';
import { record } from './read/record.js';
import { storeys } from './read/storeys.js';
import { sum } from './read/sum.js';
import { shapes } from './shapes/shapes.js';
import type { Model } from './types/model.js';
import { write } from './write/write.js';

const opened = new WeakMap<Model, OpenedFile>();

/** The file behind a model, for the calls that take a whole model: compare, clash, the viewer, a drawing. */
export function fileOf(model: Model): OpenedFile {
  const file = opened.get(model);
  if (!file) throw new IfcError('not-possible', "This model doesn't come from open() or create().");
  return file;
}

/** Puts the calls together. Each one is a function of its own and gets the opened file first. */
export function makeModel(file: OpenedFile): Model {
  function ready(): OpenedFile {
    if (file.ended.aborted) throw file.ended.reason;
    return file;
  }
  const model: Model = {
    name: file.name,
    schema: file.schema,
    problems: async () => problems(ready()),
    list: async (...args) => list(ready(), ...args),
    read: async (...args) => read(ready(), ...args),
    storeys: async () => storeys(ready()),
    sum: async (...args) => sum(ready(), ...args),
    record: async (...args) => record(ready(), ...args),
    shapes: (what) => shapes(ready(), what),
    measure: async (...args) => measure(ready(), ...args),
    mapPosition: async () => mapPosition(ready()),
    edit: async (...args) => edit(ready(), ...args),
    write: async (...args) => write(ready(), ...args),
    check: async (...args) => check(ready(), ...args),
    checkSchema: async () => checkSchema(ready()),
    compare: async (...args) => compare(ready(), ...args),
    clash: async (...args) => clash(ready(), ...args),
    close: () => file.end(new IfcError('closed', `${file.name} is closed.`)),
  };
  opened.set(model, file);
  return model;
}
