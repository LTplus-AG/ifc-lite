/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * A stop is made of files that only fit each other: a mesh, the light baked for it, its still. So the build names
 * each folder in public/world after what is in it, `city-1a2b3c4d`. Browsers may then keep the files for good, and a
 * page that was open before a release finds nothing rather than half of the new stop.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type { Plugin } from 'vite';

/** In public/world for the tools that make and check the levels. No page loads them, so they are not published. */
export const WORKING_FILES = ['model/terrace.glb', 'model/terrace-rev02.ifc'];
/** Offered for download, and other pages may link to them, so these are there under their plain names as well. */
const DOWNLOADS = ['model/terrace.ifc'];

const names = new Map<string, string>();

/** The folder of a stop as published. Its plain name while developing. */
export const folder = (id: string): string => names.get(id) ?? id;
export const folders = (): Record<string, string> => Object.fromEntries(names);

function fingerprint(world: string, id: string): string {
  const path = join(world, id);
  const hash = createHash('sha256');
  const files = readdirSync(path, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  for (const file of files.map((entry) => join(entry.parentPath, entry.name)).sort()) {
    const name = relative(world, file).split(sep).join('/');
    if (!WORKING_FILES.includes(name)) hash.update(`${name}\0`).update(readFileSync(file)).update('\0');
  }
  return hash.digest('hex').slice(0, 8);
}

export function worldFolders(): Plugin {
  return {
    name: 'world-folders',
    apply: 'build',
    configResolved({ publicDir }) {
      const world = join(publicDir, 'world');
      for (const entry of readdirSync(world, { withFileTypes: true })) {
        if (entry.isDirectory()) names.set(entry.name, `${entry.name}-${fingerprint(world, entry.name)}`);
      }
    },
    writeBundle({ dir }) {
      if (!dir) throw new Error('The build has no output folder');
      const world = join(dir, 'world');
      for (const file of WORKING_FILES) rmSync(join(world, file), { force: true });
      for (const [id, name] of names) {
        // The page already asks for this name, so the copy has to hold what was read at the start.
        if (`${id}-${fingerprint(world, id)}` !== name) throw new Error(`public/world/${id} changed during the build. Build again.`);
        renameSync(join(world, id), join(world, name));
      }
      for (const file of DOWNLOADS) {
        const [id] = file.split('/');
        mkdirSync(dirname(join(world, file)), { recursive: true });
        copyFileSync(join(world, file.replace(id, names.get(id) ?? id)), join(world, file));
      }
    },
  };
}
