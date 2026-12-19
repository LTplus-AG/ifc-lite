#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830 fences main at the recovery train's root version. While the train
// file exists, release.yml's route refuses any other version, so a merged
// Version Packages PR would strand main with unpublished bumps. Nothing may
// request the queue for that PR until a reviewed change retires the fence and
// removes the file. Refreshing the PR stays allowed.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainEntry } from './is-main-entry.mjs';

export const RECOVERY_TRAIN = 'scripts/lib/param-recovery-train.json';

/** Why the release PR must not be queued, or null when no fence is active. */
export function recoveryFence(dir = process.cwd()) {
  let text;
  try {
    text = readFileSync(join(dir, RECOVERY_TRAIN), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  // An unreadable train still fences: release.yml would refuse the push too.
  let root = 'an unreadable root';
  try {
    root = JSON.parse(text).root ?? root;
  } catch {}
  return `the #13830 recovery fence holds main at ${root}; retire it before queueing a Version Packages PR`;
}

if (isMainEntry(import.meta.url)) {
  const reason = recoveryFence();
  if (reason) console.log(`::notice title=Release recovery fence::${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `fenced=${reason ? 'true' : 'false'}\n`);
}
