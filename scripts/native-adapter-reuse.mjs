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
 *   --decide    (native-adapter-reuse with NATIVE_ADAPTER_REUSE=on, and the
 *               same code as native-adapter-reuse-dry with =shadow) wait for and
 *               judge earlier candidates, re-deriving a passing one's inputs
 *               from its own tree; `reuse=true` and `reused_run=` only on a
 *               proven passing verdict, plus `waited_seconds=` and `reason=`.
 *               Every error answers reuse=false.
 *   --shadow    (native-adapter-reuse-shadow) the dry decision against this
 *               run's own adapter result: one MATCH or MISMATCH line. Never
 *               changes the verdict.
 *
 * Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, INPUTS_HASH, WAIT_MINUTES
 * (decide); NATIVE_ADAPTER_RESULT, DRY_RESULT, DRY_REUSE, DRY_REUSED_RUN,
 * DRY_WAITED, DRY_REASON (shadow).
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventPaths } from './check-native-adapter-triggers.mjs';
import { gh } from './lib/gh.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { decideReuse, hashTree, INPUTS_ARTIFACT_PREFIX, shadowLine, sourceVerifier } from './lib/native-adapter-reuse.mjs';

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

async function decide(root) {
  const repo = process.env.GITHUB_REPOSITORY;
  const ownRunId = Number(process.env.GITHUB_RUN_ID);
  const hash = process.env.INPUTS_HASH;
  const waitMinutes = Number(process.env.WAIT_MINUTES ?? 80);
  const api = (path) => gh(['api', path, '--method', 'GET'], path);
  // Public repository: an anonymous fetch by sha needs no credentials in the checkout.
  const fetchCommit = (sha) => execFileSync('git', ['-C', root, 'fetch', '--no-tags', '--depth=1', 'origin', sha], { stdio: ['ignore', 'ignore', 'pipe'] });
  const verifySource = sourceVerifier({ root, repo, hash, api, eventPaths, fetchCommit });
  const started = Date.now();
  let d;
  try {
    d = await decideReuse({ hash, repo, ownRunId, api, verifySource, queueBotLogin: process.env.QUEUE_BOT_LOGIN, waitMs: waitMinutes * 60_000, log: (m) => console.log(`${TAG} ${m}`) });
  } catch (err) {
    d = { reuse: false, reason: `cannot decide (${err.message.split('\n')[0]}); running` };
  }
  const waited = Math.round((d.waitedMs ?? Date.now() - started) / 1000);
  for (const j of d.judged ?? []) console.log(`${TAG}   run ${j.runId}: ${j.state}${j.reason ? ` (${j.reason})` : ''}`);
  console.log(`${TAG} ${d.reuse ? 'REUSE' : 'RUN'} after ${waited} s: ${d.reason}`);
  // reused_run first: a crash between the two writes must never leave reuse=true without the run it reused.
  if (d.reuse) emit('reused_run', d.runId);
  emit('reuse', d.reuse ? 'true' : 'false');
  emit('waited_seconds', waited);
  emit('reason', d.reason.replace(/[\r\n]+/g, ' ').slice(0, 400));
  if (d.reuse) {
    const url = `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/actions/runs/${d.runId}`;
    summary(`**Native adapter verdict reusable** from run [${d.runId}](${url}) after ${waited} s: its own tree re-derives to this run's trigger-equivalent input hash \`${hash}\`, and its "Native adapter verdict" job passed.`);
  } else {
    summary(`**Native adapter runs** (decided after ${waited} s): ${d.reason}.`);
  }
}

function shadow() {
  const e = process.env;
  const line = shadowLine({ dryResult: e.DRY_RESULT, reuse: e.DRY_REUSE, reusedRun: e.DRY_REUSED_RUN, waited: e.DRY_WAITED, reason: e.DRY_REASON, own: e.NATIVE_ADAPTER_RESULT || 'unknown' });
  console.log(`${TAG} shadow ${line}`);
  if (line.includes('DISAGREES')) console.log(`::warning title=native-adapter reuse shadow::${line}`);
  summary(`**Native adapter reuse (shadow)** ${line}`);
}

if (isMainEntry(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--hash')) hashHead(root);
  else if (process.argv.includes('--decide')) await decide(root);
  else if (process.argv.includes('--shadow')) shadow();
  else {
    console.error('usage: native-adapter-reuse.mjs --hash | --decide | --shadow');
    process.exit(2);
  }
}
