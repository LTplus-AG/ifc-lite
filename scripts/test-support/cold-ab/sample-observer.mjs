/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { appendFileSync } from 'node:fs';
import { runColdSample as productionSample } from '../../perf/browser-cold-sample.ts';

// Observe the executable's delegation without replacing the shared behavior.
export async function runColdSample(page, options) {
  appendFileSync(process.env.COLD_AB_CALLS, JSON.stringify({ fixture: options.fixturePath }) + '\n');
  globalThis.__COLD_AB_LOAD_STARTED__ = false;
  const loadUntilReady = page.loadUntilReady.bind(page);
  page.loadUntilReady = (...args) => {
    globalThis.__COLD_AB_LOAD_STARTED__ = true;
    return loadUntilReady(...args);
  };
  return productionSample(page, options);
}
