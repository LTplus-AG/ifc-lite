/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Writes tokens.css and tokens.json at the package root from src/tokens.ts. */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderTokensCss, renderTokensJson } from '../src/render.js';

const root = new URL('../', import.meta.url);
for (const [file, text] of [
  ['tokens.css', renderTokensCss()],
  ['tokens.json', renderTokensJson()],
] as const) {
  const target = fileURLToPath(new URL(file, root));
  writeFileSync(target, text);
  console.log(`wrote ${target}`);
}
