/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { detectFormat, IfcInputError, parseModel } from '@ifc-lite/parser';
import { cancelled, whileOpen } from '../core/ending.js';
import { openedFile, type FileData } from '../core/opened-file.js';
import { IfcError, notBuilt } from '../errors.js';
import { makeModel } from '../model.js';
import type { Model, OpenOptions, Source } from '../types/model.js';
import { engineShapes, Zero } from '../shapes/engine-shapes.js';
import { readSource } from './source.js';

export async function prepareEngine(options?: { engine?: URL | ArrayBuffer }): Promise<void> {
  void options;
  notBuilt('prepare');
}

/** For now: one IFC or IFCZIP file, and it comes back when its data is read. Shapes are computed when somebody asks for them. */
export async function openModel(source: Source | readonly Source[], options: OpenOptions = {}): Promise<Model> {
  if (isList(source)) return notBuilt('open with several sources');
  if (options.alignTo) return notBuilt('open with alignTo');
  if (options.onProgress) return notBuilt('open with onProgress');
  const stop = new AbortController();
  const onCancel = () => stop.abort(cancelled(options.signal?.reason));
  if (options.signal?.aborted) onCancel();
  else options.signal?.addEventListener('abort', onCancel, { once: true });
  try {
    return await whileOpen(stop.signal, async () => {
      const { name, bytes } = await readSource(source, stop.signal);
      stop.signal.throwIfAborted();
      const data = await readData(bytes, name);
      const { store } = data;
      const zero = new Zero();
      const shapesOf = (now: FileData) => engineShapes(async () => now.store.source.materialize(), zero);
      const firstShapes = shapesOf(data);
      return makeModel(openedFile({
        name, schema: store.sourceHeader?.schemaIdentifiers[0] ?? store.schemaVersion, prepared: options.shapes ?? 'full',
        data: Promise.resolve(data), firstShapes, shapesOf, zero: (signal) => zero.find(firstShapes, signal), signal: options.signal,
      }));
    });
  } finally {
    options.signal?.removeEventListener('abort', onCancel);
  }
}

/** Copies the bytes, so the caller may change or hand on their own ones afterwards. */
export async function readData(bytes: Uint8Array, name: string): Promise<FileData> {
  const start = new Uint8Array(bytes.subarray(0, 4096));
  if (detectFormat(start.buffer) === 'ifcx') return notBuilt('open an IFCX file');
  const messages: string[] = [];
  try {
    const { store, report } = await parseModel(bytes, { label: name, onDiagnostic: (message) => { messages.push(message); } });
    if (store.entityCount === 0) throw new IfcError('damaged', `${name} has no records.`);
    return { store, scan: report, messages };
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    throw new IfcError(error.code === 'INVALID_STEP' ? 'wrong-file' : 'damaged', error.message, { cause: error });
  }
}

function isList(source: Source | readonly Source[]): source is readonly Source[] {
  return Array.isArray(source);
}
