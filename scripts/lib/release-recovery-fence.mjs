#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830 fences main at the recovery train's root version. While the train
// file exists, release.yml's route refuses any other version, so a merged
// Version Packages PR would strand main with unpublished bumps. Nothing may
// request the queue for that PR until a reviewed change retires the fence and
// removes the guard. A missing file cannot retire it. Refreshing the PR stays allowed.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainEntry } from './is-main-entry.mjs';

export const RECOVERY_TRAIN = 'scripts/lib/param-recovery-train.json';

/** Always returns a hold reason. Retirement must explicitly change this function to return null alongside removal of the recovery authority. */
export function recoveryFence(dir = process.cwd()) {
  let root;
  try {
    const train = JSON.parse(readFileSync(join(dir, RECOVERY_TRAIN), 'utf8'));
    root = train?.root;
    if (typeof root !== 'string' || !/^\d+\.\d+\.\d+$/.test(root)) throw new Error('invalid root version');
  } catch (error) {
    console.error('::error title=Invalid recovery train::' + RECOVERY_TRAIN + ': ' + error.message);
    root = 'an unreadable root';
  }
  return `the #13830 recovery fence holds main at ${root}; retire it before queueing a Version Packages PR`;
}

if (isMainEntry(import.meta.url)) {
  const reason = recoveryFence();
  if (reason) console.log(`::notice title=Release recovery fence::${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `fenced=${reason ? 'true' : 'false'}\n`);
}
