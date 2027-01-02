/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edit } from './change/edit.js';
import { check } from './check/check.js';
import { checkSchema } from './check/check-schema.js';
import { clash } from './compare/clash.js';
import { compare } from './compare/compare.js';
import { streamWhileOpen, whileOpen } from './core/ending.js';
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
  if (file.ended.aborted) throw file.ended.reason;
  return file;
}

/**
 * Puts the calls together. Each one is a function of its own and gets the opened file first. Whoever waits when the model
 * is closed or cancelled gets that reason, whatever the call is doing at that moment.
 */
export function makeModel(file: OpenedFile): Model {
  const run = <T>(call: () => Promise<T>) => whileOpen(file.ended, call);
  /** For calls with a second model: closing either of them ends the call. */
  const runWith = async <T>(other: Model | undefined, call: () => Promise<T>) => (
    whileOpen(other ? AbortSignal.any([file.ended, fileOf(other).ended]) : file.ended, call));
  const model: Model = {
    name: file.name,
    schema: file.schema,
    problems: () => run(() => problems(file)),
    list: (...args) => run(() => list(file, ...args)),
    read: (...args) => run(() => read(file, ...args)),
    storeys: () => run(() => storeys(file)),
    sum: (...args) => run(() => sum(file, ...args)),
    record: (...args) => run(() => record(file, ...args)),
    shapes: (what) => streamWhileOpen(file.ended, () => shapes(file, what)),
    measure: (...args) => run(() => measure(file, ...args)),
    mapPosition: () => run(() => mapPosition(file)),
    edit: async (...args) => {
      const done = await run(() => edit(file, ...args));
      return { ...done, undo: () => run(() => done.undo()) };
    },
    write: (...args) => run(() => write(file, ...args)),
    check: (...args) => run(() => check(file, ...args)),
    checkSchema: () => run(() => checkSchema(file)),
    compare: (older) => runWith(older, () => compare(file, older)),
    clash: (between, and, options) => runWith(options?.other, () => clash(file, between, and, options)),
    close: () => file.end(new IfcError('closed', `${file.name} is closed.`)),
  };
  opened.set(model, file);
  return model;
}
