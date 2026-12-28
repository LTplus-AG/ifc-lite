/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { pageContent, preloadFont, stylesInPage } from './src/content/plugin.ts';
import { wholeFiles } from './src/content/whole-files.ts';
import { folders, WORKING_FILES, worldFolders } from './src/content/world-folders.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const world = join(here, 'public', 'world');

/** Lists what is published of public/world, so the page knows which files have a smaller variant without asking the network. */
function worldFiles(): Plugin {
  const id = '\0virtual:world-files';
  const list = (): string[] =>
    existsSync(world)
      ? readdirSync(world, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => relative(world, join(entry.parentPath, entry.name)).split(sep).join('/'))
          .filter((name) => !WORKING_FILES.includes(name))
          .sort()
      : [];
  return {
    name: 'world-files',
    resolveId: (source) => (source === 'virtual:world-files' ? id : undefined),
    load: (loaded) => (loaded === id ? `export default ${JSON.stringify(list())};\nexport const folders = ${JSON.stringify(folders())};` : undefined),
    configureServer(server) {
      const stale = (file: string): void => {
        if (!file.startsWith(world)) return;
        const module = server.moduleGraph.getModuleById(id);
        if (module) server.moduleGraph.invalidateModule(module);
      };
      server.watcher.on('add', stale).on('unlink', stale);
    },
  };
}

// Bundled up front, so the first page to import one does not make every open page reload.
const addons = [
  'geometries/RoundedBoxGeometry',
  'utils/BufferGeometryUtils',
  'environments/RoomEnvironment',
  'objects/Sky',
  'loaders/HDRLoader',
  'loaders/EXRLoader',
  'loaders/GLTFLoader',
  'libs/meshopt_decoder.module',
  'postprocessing/Pass',
  'postprocessing/SMAAPass',
  'lines/Line2',
  'lines/LineSegments2',
  'lines/LineSegmentsGeometry',
  'lines/LineGeometry',
  'lines/LineMaterial',
  'math/ImprovedNoise',
  'math/SimplexNoise',
  'math/MeshSurfaceSampler',
].map((name) => `three/addons/${name}.js`);

export default defineConfig({
  root: here,
  appType: 'mpa',
  plugins: [worldFiles(), wholeFiles(), pageContent(), preloadFont(), worldFolders(), stylesInPage()],
  // From source: the deploy builds this page before any package has a dist/.
  resolve: { alias: { '@ifc-lite/data/yield': fileURLToPath(new URL('../../packages/data/src/yield.ts', import.meta.url)) } },
  server: { port: 5181, strictPort: true, host: '127.0.0.1', hmr: false },
  optimizeDeps: { include: ['three', 'n8ao', ...addons], entries: ['level.html', 'index.html'] },
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
});
