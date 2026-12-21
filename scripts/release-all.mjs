#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs both halves of a release — npm, then crates.io — and reports on both.
 *
 * This exists because the two were chained with `&&`:
 *
 *     pnpm release:npm && pnpm release:crates
 *
 * which makes the Rust half a hostage of the JavaScript half. On 2026-08-12
 * `changeset publish` exited non-zero on ONE package (`@ifc-lite/source-dalux`,
 * never published, so trusted publishing cannot create it — npm 404 on PUT).
 * Every other npm package published fine, and `release:crates` then never ran.
 * crates.io had been stranded at 4.3.0 since 2026-08-03 for that reason, while
 * npm advanced through 4.4.0 to 4.4.1 — nine days in which the Rust fixes those
 * npm changelogs advertised were not reachable from crates.io at all.
 *
 * Neither half is a precondition of the other: they publish to different
 * registries from the same already-built artifacts. So both always run, and
 * the exit code is non-zero if EITHER failed. A failure is never masked — the
 * summary names which half broke, and a half that succeeded is not re-run or
 * rolled back by the other's failure.
 *
 * The stable workflow invokes each half separately so it can finish npm
 * and run the Rust semver check before exchanging the crates.io token.
 */

import { spawn, spawnSync } from 'child_process';
import { writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { buildPublishResult } from './lib/npm-publish-result.mjs';
import { recoveryFence } from './lib/release-recovery-fence.mjs';
import { npmPublishArgs } from './release-param-runtime.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// A rejected continuation must stop both registries before either step runs.
const mode = process.argv[2];
if (mode === '--stable-crates' || mode === '--stable-npm') {
  const reason = recoveryFence(rootDir);
  if (reason) throw new Error(reason);
}
const npmArgs = mode === '--stable-crates'
  ? null
  : mode === '--stable-npm'
    ? ['exec', 'node', 'scripts/release-stable.mjs', 'publish']
    : npmPublishArgs({ root: rootDir, env: process.env });

/** The two halves, in the order their output reads best. npm first: it is the
 *  primary distribution channel and the one whose log the release action parses
 *  for the published-package list. */
const STEPS = [
  // `record`: tee this half's output and write what it published/failed to
  // $NPM_PUBLISH_RESULT_FILE, which release.yml hands to verify-npm-publish.js
  // so a failed publish fails the verifier at once (scripts/lib/npm-publish-result.mjs).
  { name: 'npm', script: npmArgs?.join(' '), record: process.env.NPM_PUBLISH_RESULT_FILE || null, parse: true },
  // `check:rust-semver` (issue #3216) is the crates.io half's precondition, not
  // the release's. The Cargo version is derived from the highest npm package
  // version, so a change that is additive in TypeScript and breaking in Rust
  // reaches crates.io under a minor or a patch. The gate refuses THAT publish.
  //
  // It deliberately does not gate npm: the npm bump is not the thing that is
  // wrong, and making npm a hostage of the Rust half is the exact defect this
  // file exists to remove — read the header. So a semver violation strands the
  // crates half on purpose, with a named reason, and npm goes out as versioned.
  //
  // `record` (no `parse`): the exit code, and whether it came from the
  // precondition or the publish, go to $CRATES_PUBLISH_RESULT_FILE for
  // verify-crates-publish.js, which then fails at once instead of polling.
  {
    name: 'crates.io',
    script: 'release:crates',
    precondition: 'check:rust-semver',
    record: process.env.CRATES_PUBLISH_RESULT_FILE || null,
  },
];

/** Write a half's record for its verifier; never fatal to the publish itself. */
function writeRecord(step, record, summary) {
  if (!step.record) return;
  try {
    writeFileSync(step.record, `${JSON.stringify(record)}\n`);
    console.log(`📝 release: ${step.name} result recorded — ${summary}`);
  } catch (error) {
    // The verifier then fails closed on a failed step with no record, and
    // verifies normally on a green one.
    console.error(`⚠️  release: could not write ${step.record}: ${error.message}`);
  }
}

/**
 * Run `pnpm <script>` with its output passed straight through AND kept, so the
 * release action still reads the same log while this script parses it. stdout
 * and stderr stay separate streams on our side too.
 */
function runTee(args) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn('pnpm', args, {
      cwd: rootDir,
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    child.stdout.on('data', (d) => {
      process.stdout.write(d);
      chunks.push(d);
    });
    child.stderr.on('data', (d) => {
      process.stderr.write(d);
      chunks.push(d);
    });
    child.on('error', (error) => resolve({ status: null, error, output: Buffer.concat(chunks).toString('utf8') }));
    child.on('close', (status) => resolve({ status, error: null, output: Buffer.concat(chunks).toString('utf8') }));
  });
}

const failed = [];

for (const step of STEPS) {
  if ((mode === '--stable-npm' && !step.parse) || (mode === '--stable-crates' && step.parse)) continue;
  if (step.precondition && mode !== '--stable-crates') {
    console.log(`\n🔎 release: ${step.name} precondition (pnpm ${step.precondition})`);
    const gate = spawnSync('pnpm', [step.precondition], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    const gateCode = gate.status ?? 1;
    if (gateCode !== 0) {
      failed.push({
        name: `${step.name} (precondition ${step.precondition})`,
        code: gateCode,
        error: gate.error,
      });
      console.error(
        `❌ release: ${step.name} SKIPPED — its precondition \`pnpm ${step.precondition}\` ` +
          `failed (exit ${gateCode}). Nothing was published to ${step.name}.`
      );
      writeRecord(step, { schema: 1, exitCode: gateCode, stage: 'precondition' }, `precondition exit ${gateCode}`);
      continue;
    }
  }
  console.log(`\n▶️  release: ${step.name} (pnpm ${step.script})`);
  const result = step.parse
    ? await runTee(npmArgs)
    : spawnSync('pnpm', [step.script], {
        cwd: rootDir,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
  // A signal-killed child reports status null; treat anything that is not a
  // clean 0 as a failure rather than letting `null !== 0` decide it silently.
  const code = result.status ?? (result.error ? 1 : 1);
  if (step.parse) {
    const record = buildPublishResult({ exitCode: code, output: result.output });
    writeRecord(step, record, `${record.published.length} published, ${record.failed.length} failed, exit ${code}`);
  } else {
    writeRecord(step, { schema: 1, exitCode: code, stage: 'publish' }, `exit ${code}`);
  }
  if (code === 0) {
    console.log(`✅ release: ${step.name} finished`);
    continue;
  }
  failed.push({ ...step, code, error: result.error });
  // Keep going: the other registry is independent, and stranding it is the
  // exact defect this script was written to remove.
  console.error(`❌ release: ${step.name} FAILED (exit ${code}) — continuing with the remaining registries`);
}

if (failed.length > 0) {
  console.error(
    `\n❌ release incomplete — failed: ${failed.map((f) => f.name).join(', ')}`,
  );
  for (const f of failed) {
    if (f.error) console.error(`   ${f.name}: ${f.error.message}`);
  }
  process.exit(1);
}

console.log('\n✅ release complete — npm and crates.io both published');
