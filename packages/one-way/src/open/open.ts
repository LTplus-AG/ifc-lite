/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcInputError, IfcParser, validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { readIds } from '../core/ids.js';
import type { OpenedFile, ShapeSource } from '../core/opened-file.js';
import { IfcError, notBuilt } from '../errors.js';
import { makeModel } from '../model.js';
import type { Model, OpenOptions, Source } from '../types/model.js';
import { readSource } from './source.js';

/** Until the engine is connected: asking for shapes is an error, never an empty answer. */
const noShapesYet: ShapeSource = {
  parts: () => notBuilt('shapes'),
  missing: async () => undefined,
};

export async function prepareEngine(options?: { engine?: URL | ArrayBuffer }): Promise<void> {
  void options;
  notBuilt('prepare');
}

/** For now: one IFC or IFCZIP file, its data only, and it comes back when everything is read. */
export async function openModel(source: Source | readonly Source[], options: OpenOptions = {}): Promise<Model> {
  options.signal?.throwIfAborted();
  if (isList(source)) return notBuilt('open with several sources');
  if (options.alignTo) return notBuilt('open with alignTo');
  if (options.onProgress) return notBuilt('open with onProgress');
  const { name, bytes } = await readSource(source, options.signal);
  options.signal?.throwIfAborted();
  const store = await readData(bytes, name);
  options.signal?.throwIfAborted();
  return makeModel(openedFile(name, store, { prepared: options.shapes ?? 'full', signal: options.signal }));
}

/** Also for tests that bring their own shapes. */
export function openedFile(
  name: string, store: IfcDataStore,
  { prepared, signal, shapes = noShapesYet }: { prepared: OpenedFile['prepared']; signal?: AbortSignal; shapes?: ShapeSource },
): OpenedFile {
  const ending = new AbortController();
  const { ids, notes } = readIds(store.entities);
  const onCancel = () => ending.abort(signal?.reason);
  if (signal?.aborted) onCancel();
  else signal?.addEventListener('abort', onCancel, { once: true });
  return {
    name, schema: store.sourceHeader?.schemaIdentifiers[0] ?? store.schemaVersion, prepared, shapes,
    data: Promise.resolve(store), ids: Promise.resolve(ids), notes: Promise.resolve(notes),
    ended: ending.signal,
    end(reason) {
      signal?.removeEventListener('abort', onCancel);
      ending.abort(reason);
    },
  };
}

export async function readData(bytes: Uint8Array, name: string): Promise<IfcDataStore> {
  try {
    const step = await validateStepInput(bytes, name);
    return await new IfcParser().parseColumnar(exactBuffer(step));
  } catch (error) {
    if (error instanceof IfcInputError) throw new IfcError('damaged', error.message, { cause: error });
    throw error;
  }
}

function isList(source: Source | readonly Source[]): source is readonly Source[] {
  return Array.isArray(source);
}

function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes.buffer;
  return new Uint8Array(bytes).buffer;
}
