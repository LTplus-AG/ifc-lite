#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFileSync } from 'node:fs';
import { emittedModules, outputDirectory } from './lib/shipped-target.mjs';

let updates = 0;
for (const { file, source, urls, check } of emittedModules(outputDirectory())) {
  let output = source;
  // Work backwards so each span still addresses the original source.
  for (const { path, start, end } of urls.reverse()) {
    if (!path.endsWith('.ts')) continue;
    const sibling = path.slice(0, -3) + '.js';
    if (check(sibling)) {
      console.warn(file, 'has no emitted sibling for', path);
      continue;
    }
    const raw = source.slice(start, end);
    const replacement = raw.replace(/\.ts(?=[?#]|$)/, '.js');
    if (replacement === raw) continue;
    output = output.slice(0, start) + replacement + output.slice(end);
    updates++;
  }
  if (output !== source) writeFileSync(file, output);
}
console.log('Updated module-relative URLs:', updates);
