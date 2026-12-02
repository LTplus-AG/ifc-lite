/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

const require = createRequire(import.meta.url);

/**
 * The favicon, touch icon and manifest icons, served from `@ifc-lite/brand`
 * at the fixed URLs `index.html` and `public/manifest.json` name, so the
 * viewer keeps no copy of the mark. Keys are the served paths; values the
 * files inside the package's `mark/` directory.
 */
const BRAND_MARK_FILES: Readonly<Record<string, string>> = {
  'favicon.ico': 'favicon.ico',
  'favicon.svg': 'mark-favicon.svg',
  'apple-touch-icon.png': 'mark-180.png',
  ...Object.fromEntries([16, 32, 48, 64, 96, 192, 512].map((size) => [`icons/mark-${size}.png`, `mark-${size}.png`])),
};

const MIME: Record<string, string> = { '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function brandMark(): Plugin {
  const markDir = path.join(path.dirname(require.resolve('@ifc-lite/brand/package.json')), 'mark');
  // Fail at config time, not with a 404 favicon in production.
  for (const file of Object.values(BRAND_MARK_FILES)) {
    if (!fs.existsSync(path.join(markDir, file))) throw new Error(`[brand-mark] missing ${file} in ${markDir}`);
  }
  return {
    name: 'ifc-lite:brand-mark',
    generateBundle() {
      for (const [fileName, file] of Object.entries(BRAND_MARK_FILES)) {
        this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(path.join(markDir, file)) });
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const served = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\//, '');
        const file = BRAND_MARK_FILES[served];
        if (!file) return next();
        res.setHeader('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
        res.end(fs.readFileSync(path.join(markDir, file)));
      });
    },
  };
}
