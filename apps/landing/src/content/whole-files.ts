/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * Other tools write into public/ while the site is built. A file copied half written looks fine and shows nothing,
 * so the build compares every copy with its source and stops if one is empty or has changed.
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';

type Listing = Map<string, { size: number; changed: number }>;

function list(folder: string): Listing {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(files.map((entry) => {
    const path = join(entry.parentPath, entry.name);
    const { size, mtimeMs } = statSync(path);
    return [relative(folder, path), { size, changed: mtimeMs }];
  }));
}

export function wholeFiles(): Plugin {
  let source = '';
  let before: Listing = new Map();
  const stop = (problems: string[]): void => {
    if (!problems.length) return;
    throw new Error(`Not every file in public/ is whole. Something may still be writing it: build again when it is done.\n  ${problems.join('\n  ')}`);
  };
  return {
    name: 'whole-files',
    apply: 'build',
    configResolved(config) {
      source = config.publicDir;
    },
    buildStart() {
      before = list(source);
      stop([...before].filter(([, { size }]) => size === 0).map(([name]) => `${name} is empty`));
    },
    writeBundle({ dir }) {
      if (!dir) throw new Error('The build has no output folder');
      const now = list(source);
      const copies = list(dir);
      stop([...new Set([...before.keys(), ...now.keys()])].flatMap((name) => {
        const [first, last, copy] = [before.get(name), now.get(name), copies.get(name)];
        if (!last) return [`${name} was deleted during the build`];
        if (last.size === 0) return [`${name} is empty`];
        if (!first || first.size !== last.size || first.changed !== last.changed) return [`${name} was written during the build`];
        return copy?.size === last.size ? [] : [`${name} has ${last.size} bytes, its copy ${copy?.size ?? 0}`];
      }));
    },
  };
}
