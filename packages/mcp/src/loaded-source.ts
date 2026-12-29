/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LoadedModel } from './context.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { readRegularFile, regularFileIdentity } from './open-file.js';

/** Process-local provenance, retained only while the loaded model is alive. */
interface SourceFileIdentity {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

// Keep native filesystem metadata out of the public/browser model surface.
const sources = new WeakMap<object, SourceFileIdentity>();

export function rememberLoadedSource(model: object, source: SourceFileIdentity): void {
  sources.set(model, Object.freeze({ ...source }));
}

export function getLoadedSource(model: object): SourceFileIdentity | undefined {
  return sources.get(model);
}

/** A custom registry can supply a model without provenance. Bind it at viewer
 * startup in that case, refusing a final link just as the disk fallback does. */
export async function viewerSource(model: LoadedModel, path: string): Promise<SourceFileIdentity> {
  const source = getLoadedSource(model);
  if (source) return source;
  try {
    return { path, ...await regularFileIdentity(path) };
  } catch {
    // Do not expose the filesystem error to the caller.
    throw sourceUnavailable();
  }
}

function sourceUnavailable(): ToolExecutionError {
  return new ToolExecutionError({
    code: ToolErrorCode.PERMISSION_DENIED,
    message: 'Cannot re-read the model. Its source is unavailable, has changed, or is not a regular file.',
  });
}

/** Use the original resolved path even when the name used to load it was a
 * link. Without provenance we can check file type but cannot compare identity. */
export async function rereadModelSource(model: LoadedModel, purpose: 'export' | 'meshing'): Promise<Buffer> {
  if (!model.filePath) {
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: `Model has no in-memory source bytes and no file path to re-read for ${purpose}.`,
    });
  }
  try {
    const source = getLoadedSource(model);
    const { bytes } = await readRegularFile(source?.path ?? model.filePath, model.filePath, source);
    return bytes;
  } catch {
    // Do not expose the source path or operating system error to the caller.
    throw sourceUnavailable();
  }
}
