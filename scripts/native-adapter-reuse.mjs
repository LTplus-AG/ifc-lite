#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reuse of an earlier queue candidate's passing native-adapter verdict
 * (#12012); the rules are in scripts/lib/native-adapter-reuse.mjs.
 *
 *   --hash      (changes job) hash HEAD's native inputs; write `hash=` to
 *               $GITHUB_OUTPUT and the manifest to $RUNNER_TEMP/native-adapter-inputs/.
 *   --decide    (native-adapter-reuse job, NATIVE_ADAPTER_REUSE=on) wait for and
 *               judge earlier candidates; `reuse=true` and `reused_run=` only on
 *               a proven passing verdict. Every error answers reuse=false.
 *   --shadow    (native-adapter-reuse-shadow job, NATIVE_ADAPTER_REUSE=shadow)
 *               the same judgement after this run's own adapter finished; logs a
 *               MATCH or MISMATCH line and never changes the verdict.
 *
 * Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, INPUTS_HASH (decide/shadow),
 * NATIVE_ADAPTER_RESULT (shadow: this run's own result), WAIT_MINUTES.
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventPaths } from './check-native-adapter-triggers.mjs';
import { gh } from './lib/gh.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { decideReuse, hashTree, INPUTS_ARTIFACT_PREFIX } from './lib/native-adapter-reuse.mjs';

const TAG = '[native-adapter-reuse]';

function emit(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  console.log(`  ${key}=${value}`);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function hashHead(root) {
  // The spec is read from HEAD's blobs, so the working tree must be HEAD.
  const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
  if (dirty) throw new Error(`the checkout differs from HEAD:\n${dirty}`);
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD', 'HEAD^{tree}'], { encoding: 'utf8' }).trim().split('\n');
  const { hash, selected, spec } = hashTree(root, 'HEAD', eventPaths);
  const dir = join(process.env.RUNNER_TEMP || root, 'native-adapter-inputs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'inputs.json'), `${JSON.stringify({ hash, head: head[0], tree: head[1], runId: process.env.GITHUB_RUN_ID ?? null, spec, files: selected.map((e) => `${e.mode} ${e.oid} ${e.path}`) }, null, 1)}\n`);
  console.log(`${TAG} ${selected.length} native input file(s) at ${head[0].slice(0, 12)} (tree ${head[1].slice(0, 12)}) hash to ${hash}; artifact ${INPUTS_ARTIFACT_PREFIX}${hash}`);
  emit('hash', hash);
}

async function judge(shadow) {
  const repo = process.env.GITHUB_REPOSITORY;
  const ownRunId = Number(process.env.GITHUB_RUN_ID);
  const hash = process.env.INPUTS_HASH;
  const waitMinutes = Number(process.env.WAIT_MINUTES ?? (shadow ? 10 : 80));
  const api = (path) => gh(['api', path, '--method', 'GET'], path);
  let d;
  try {
    d = await decideReuse({ hash, repo, ownRunId, api, waitMs: waitMinutes * 60_000, log: (m) => console.log(`${TAG} ${m}`) });
  } catch (err) {
    d = { reuse: false, reason: `cannot decide (${err.message.split('\n')[0]}); running` };
  }
  const url = d.reuse ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/actions/runs/${d.runId}` : '';
  if (shadow) {
    const own = process.env.NATIVE_ADAPTER_RESULT || 'unknown';
    const line = d.reuse
      ? `MATCH: inputs ${String(hash).slice(0, 12)} passed in run ${d.runId}; this run's own native adapter: ${own}${own === 'success' ? ' (agrees)' : ' (DISAGREES)'}`
      : `MISMATCH: ${d.reason}; this run's own native adapter: ${own}`;
    console.log(`${TAG} shadow ${line}`);
    summary(`**Native adapter reuse (shadow)** ${line}${url ? ` ([run](${url}))` : ''}`);
    return;
  }
  console.log(`${TAG} ${d.reuse ? 'REUSE' : 'RUN'}: ${d.reason}`);
  emit('reuse', d.reuse ? 'true' : 'false');
  if (d.reuse) {
    emit('reused_run', d.runId);
    summary(`**Native adapter verdict reused** from run [${d.runId}](${url}): its native inputs hash to \`${hash}\`, the same as this run's, and its "Native adapter verdict" job passed.`);
  } else {
    summary(`**Native adapter runs**: ${d.reason}.`);
  }
}

if (isMainEntry(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--hash')) hashHead(root);
  else if (process.argv.includes('--decide')) await judge(false);
  else if (process.argv.includes('--shadow')) await judge(true);
  else {
    console.error('usage: native-adapter-reuse.mjs --hash | --decide | --shadow');
    process.exit(2);
  }
}
