#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { emittedModules, outputDirectory } from './lib/shipped-target.mjs';

const scriptsOnly = process.argv.includes('--scripts-only');
let inspected = 0;
for (const { file, urls, check } of emittedModules(outputDirectory())) {
  for (const { path, specifier } of urls) {
    if (scriptsOnly && !/\.[cm]?[jt]s$/.test(path)) continue;
    inspected++;
    const reason = check(path);
    if (reason) {
      console.error(file, specifier, reason);
      process.exitCode = 1;
    }
  }
}
console.log('Inspected module-relative URLs:', inspected);
