#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A protected recovery holds main at one version: while it runs, no Version
// Packages PR may queue and no stable writer may publish. #13830 finished in
// Release run 50980517500, so nothing holds main now. To hold it again, return
// the reason here in a reviewed change.
import { appendFileSync } from 'node:fs';
import { isMainEntry } from './is-main-entry.mjs';

/** @returns {string|null} why main is held, or null when it is not. */
export function recoveryFence() {
  return null;
}

if (isMainEntry(import.meta.url)) {
  const reason = recoveryFence();
  if (reason) console.log(`::notice title=Release recovery fence::${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `fenced=${reason ? 'true' : 'false'}\n`);
}
