/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files a tool reads for its result. The token of a session can change while a
 * tool works, so every file is checked when it is opened and again, all
 * together, with the token as it is at the end.
 */

import { readFile } from 'node:fs/promises';
import { recheckReadFiles, resolveSafePath, type PathContext, type ReadFile } from './safe-path.js';

export type ReadText = (raw: string) => Promise<string>;

export interface SafeReads {
  /** The real path of the file at the path the caller gave, for code that opens it itself. */
  path(raw: unknown): Promise<string>;
  /** The text of that file. */
  text: ReadText;
  /** Checks every file so far again. Only for a tool that keeps its result before it returns. */
  recheck(): Promise<void>;
}

/**
 * A tool handler whose files are checked again before it returns. A refusal then replaces its result, or its error,
 * which can quote a file. Not for a tool that writes: the refusal would hide what it has done.
 */
export function withSafeReads<Input, Context extends PathContext, Result>(
  use: (input: Input, ctx: Context, read: SafeReads) => Promise<Result>,
): (input: Input, ctx: Context) => Promise<Result> {
  return async (input, ctx) => {
    const files: ReadFile[] = [];
    const read: SafeReads = {
      async path(raw) {
        const path = await resolveSafePath(raw, ctx, 'read');
        files.push({ path, source: String(raw) });
        return path;
      },
      text: async (raw) => readFile(await read.path(raw), 'utf-8'),
      recheck: () => recheckReadFiles(files, ctx),
    };
    try {
      return await use(input, ctx, read);
    } finally {
      await read.recheck();
    }
  };
}

/** Reads one text file, and checks it again right after that. For a tool that writes. */
export const readSafeText: (raw: string, ctx: PathContext) => Promise<string> = withSafeReads((raw: string, _ctx: PathContext, read) => read.text(raw));
