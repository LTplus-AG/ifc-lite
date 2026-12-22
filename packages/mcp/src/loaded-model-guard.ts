/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rules for the files that loaded models came from:
 *
 *   - no tool overwrites one, not even inside an explicitly allowed directory;
 *   - no tool reads one for a token that may read none of the models from it.
 *
 * A file is compared by its real path and its identity on disk, so a link or
 * another spelling of the path makes no difference. A refusal never spells the
 * path of a model, and mentions a model only when the token may read it.
 */

import { resolve } from 'node:path';
import { modelAllowed, type AuthScope } from './auth/scope.js';
import { canonicalise, statIfPresent } from './canonical-path.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { getLoadedSource } from './loaded-source.js';
import type { PathContext } from './safe-path.js';

type ListedModel = ReturnType<PathContext['registry']['list']>[number];
interface FileIdentity { readonly dev: bigint; readonly ino: bigint }

/** The caller's token as it is now. */
export const tokenOf = (ctx: PathContext): AuthScope | undefined => ctx.currentScope?.() ?? ctx.scope;

/** Whether the caller's token may read `model`. */
export function mayRead(ctx: PathContext, model: { id?: string }): boolean {
  const scope = tokenOf(ctx);
  return !scope || modelAllowed(scope, model.id ?? '');
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EACCES' || code === 'EPERM';
}

/** Whether `target` is the file `model` was loaded from: by its path, or only by its identity on disk. */
async function compareWithSource(
  target: string,
  targetStat: FileIdentity | undefined,
  model: ListedModel,
): Promise<'path' | 'identity' | 'other' | 'unknown'> {
  const captured = getLoadedSource(model);
  let source: string;
  let sourceStat: FileIdentity | undefined;
  try {
    source = captured?.path ?? await canonicalise(resolve(model.filePath!), 'write');
    sourceStat = captured ?? (targetStat ? await statIfPresent(source) : undefined);
  } catch (error) {
    if (isPermissionError(error)) throw error;
    return 'unknown'; // The error spells the path of the model, so it goes no further.
  }
  if (target === source) return 'path';
  if (targetStat && sourceStat && targetStat.dev === sourceStat.dev && targetStat.ino === sourceStat.ino) return 'identity';
  // Custom registries can supply a model without load-time provenance. If
  // its source is missing, we cannot rule out a surviving hard link.
  return targetStat && !sourceStat ? 'unknown' : 'other';
}

/** Refuse to write to the file of a loaded model. The refusal calls the target `output`. */
export async function rejectLoadedModel(target: string, ctx: PathContext, output: string): Promise<void> {
  const targetStat = await statIfPresent(target);
  const models = ctx.registry.list().filter((m) => m.filePath);
  // Readable models first: when one of them is a reason to refuse, it is the one given.
  for (const model of [...models.filter((m) => mayRead(ctx, m)), ...models.filter((m) => !mayRead(ctx, m))]) {
    const match = await compareWithSource(target, targetStat, model);
    if (match === 'other') continue;
    let message = `Refusing to write to ${output}. Choose a different output file.`;
    if (mayRead(ctx, model)) {
      const name = model.id ? `loaded model '${model.id}'` : 'loaded model';
      message = match === 'unknown'
        ? `Cannot verify ${name}: its source file is not where it was loaded from. Refusing to overwrite ${output}; restore the file, unload the model, or choose a new output path.`
        : `Refusing to overwrite loaded model: ${output} is its source file. Choose a different output file.`;
    }
    throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message });
  }
}

/**
 * Refuse to read the file of a loaded model when the token may read none of
 * the models loaded from it. A path that a hidden model was loaded from needs a
 * readable one from the same path, since a file system can give the identity of
 * a deleted file to a new one. The refusal calls the target `shown`. `opened`
 * is the identity of a file that was opened already.
 */
export async function rejectHiddenSource(target: string, ctx: PathContext, shown: string, opened?: FileIdentity): Promise<void> {
  const models = ctx.registry.list().filter((m) => m.filePath);
  if (models.every((m) => mayRead(ctx, m))) return;
  const targetStat = opened ?? await statIfPresent(target);
  const matches: Array<{ model: ListedModel; byPath: boolean }> = [];
  for (const model of models) {
    // A source that cannot be checked refuses nothing here, or no file could be
    // read any more. A model from `loadIfcModel` can always be checked.
    const match = await compareWithSource(target, targetStat, model).catch((error: unknown) => {
      if (isPermissionError(error)) return 'unknown';
      throw error;
    });
    if (match === 'path' || match === 'identity') matches.push({ model, byPath: match === 'path' });
  }
  // The token can change while the files are compared, so it is asked once, at the end.
  const hidden = matches.filter(({ model }) => !mayRead(ctx, model));
  const readable = matches.filter(({ model }) => mayRead(ctx, model));
  const pathNeeded = hidden.some(({ byPath }) => byPath);
  if (hidden.length > 0 && !readable.some(({ byPath }) => byPath || !pathNeeded)) {
    throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message: `Access to ${shown} is not permitted for this token.` });
  }
}

/** The same for the file `loaded` was read from, once it is parsed: the token or the file may have changed since the path was checked. */
export async function rejectHiddenLoad(loaded: ListedModel, ctx: PathContext, shown: string): Promise<void> {
  const source = getLoadedSource(loaded);
  if (source) await rejectHiddenSource(source.path, ctx, shown, source);
}
