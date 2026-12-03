/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loads the queue-bot core from its TypeScript source through tsx (the loader
 * the repo's scripts already use, e.g. scripts/browser-cold-inputs.test.mjs),
 * so the replay always runs the code in the checkout, not a stale `dist/`.
 */

import { readFileSync } from 'node:fs';
import { tsImport } from 'tsx/esm/api';

export const POLICY_URL = new URL('../../../.github/queue-bot.yml', import.meta.url);

export async function loadCore() {
  return tsImport('../../../apps/queue-bot/src/index.ts', import.meta.url);
}

/** The core plus the parsed `.github/queue-bot.yml`. */
export async function loadCoreAndPolicy(policyPath = POLICY_URL) {
  const core = await loadCore();
  const policy = core.parsePolicy(readFileSync(policyPath, 'utf8'));
  return { core, policy };
}

/** `classify(failedJobs)` → failure class, through the core's `classifyBatch`. */
export function classifierFor(core, policy) {
  return (failed) => {
    if (!failed.length) return 'unknown';
    const jobs = failed.map((f) => ({ name: f.name, status: 'completed', conclusion: f.conclusion, failedStep: f.failedStep ?? undefined }));
    return core.classifyBatch(jobs, policy).class;
  };
}
