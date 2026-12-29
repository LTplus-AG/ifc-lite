/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files a tool reads for its result. The token of a session can change while a
 * tool works, so every file is checked when it is opened and again, all
 * together, with the token as it is at the end.
 */

import { readRegularFile } from './open-file.js';
import { recheckReadFiles, resolveSafePath, type PathContext, type ReadFile } from './safe-path.js';

export type ReadText = (raw: string) => Promise<string>;

/** What a tool keeps of its result: `store` keeps it, `drop` gives it up. Neither may wait. */
export interface Kept { store(): void; drop(): void }

export interface SafeReads {
  /** The real path of the file at the path the caller gave. */
  path(raw: unknown): Promise<string>;
  /** What is in the file at a path that `path` returned. */
  bytes(path: string): Promise<Buffer>;
  /** The text of the file at the path the caller gave. */
  text: ReadText;
  /** For a tool that keeps its result: `store` runs only after the last check, `drop` when the tool or that check fails. */
  keep(kept: Kept): void;
}

/**
 * A tool handler whose files are checked again before it returns. A refusal then replaces its result, or its error,
 * which can quote a file. Not for a tool that writes: the refusal would hide what it has done.
 */
export function withSafeReads<Input, Context extends PathContext, Result>(
  handler: (input: Input, ctx: Context, read: SafeReads) => Promise<Result>,
): (input: Input, ctx: Context) => Promise<Result> {
  return async (input, ctx) => {
    let files: ReadFile[] = [];
    const kept: Kept[] = [];
    const read: SafeReads = {
      async path(raw) {
        const path = await resolveSafePath(raw, ctx, 'read');
        files.push({ path, source: String(raw) });
        return path;
      },
      async bytes(path) {
        const checked = files.find((file) => file.path === path);
        if (!checked) throw new Error('A tool opened a file it did not check.');
        const { bytes, opened } = await readRegularFile(path, checked.source);
        // The files opened at this path count from here on, each of them, and no longer what is there now.
        files = [...files.filter((file) => file.path !== path || file.opened), { ...checked, opened }];
        return bytes;
      },
      text: async (raw) => (await read.bytes(await read.path(raw))).toString('utf-8'),
      keep: (more) => { kept.push(more); },
    };
    try {
      let result: Result;
      let unchanged: () => boolean;
      try {
        result = await handler(input, ctx, read);
      } finally {
        do unchanged = await recheckReadFiles(files, ctx); while (!unchanged());
      }
      // Nothing waits between the last check and this.
      for (const { store } of kept) store();
      return result;
    } catch (error) {
      for (const { drop } of kept) drop();
      throw error;
    }
  };
}

/** Reads one text file, and checks it again right after that. For a tool that writes. */
export const readSafeText: (raw: string, ctx: PathContext) => Promise<string> = withSafeReads((raw: string, _ctx: PathContext, read) => read.text(raw));
