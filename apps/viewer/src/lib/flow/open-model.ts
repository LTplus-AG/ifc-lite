/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlowHost.openModel` for the viewer (`model.openFromSource`, #5634): the
 * downloaded bytes become a `File` and go through `addModel` — the canonical
 * `loadFile` pipeline every dropped or cloud-source model takes — never a
 * second ingest path. The load waits its turn on the shared source-load
 * queue, because the WASM parser must not run two loads at once.
 */

import { downloadedModelFile } from '@/lib/downloaded-model';
import type { FlowHost } from '@ifc-lite/flow-nodes';
import { sanitizeModelFilename } from '@/lib/export/download';
import { enqueueSourceLoad } from '@/lib/sources/loadQueue';
import { flowError } from './flow-refusals';

export type AddModel = (file: File, options?: { readonly name?: string; readonly modelId?: string }) => Promise<string | null>;

export type OpenModel = NonNullable<FlowHost['openModel']>;

/** `addModel` resolves to the id exactly when the model registered, so its result is the success test. */
export function createViewerOpenModel(addModel: AddModel): OpenModel {
  return async (bytes, name) => {
    // `name` came from a remote server: sanitize it once, before it reaches a File or the model list.
    const safeName = sanitizeModelFilename(name);
    const file = downloadedModelFile(bytes.slice(), safeName);
    const modelId = await enqueueSourceLoad(() => addModel(file, { name: safeName }));
    if (modelId === null) throw flowError('modelNotOpened', { name: safeName });
    return { modelId };
  };
}
