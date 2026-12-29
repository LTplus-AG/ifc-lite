#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Decoupled GitHub Actions cloud job dispatcher CLI (`ifc-cloud`).
 *
 * Modes:
 *  - `push`: lease-pushes `<sha>` to `refs/heads/cloud-run/<lane>` (runs committed `.cloud-run.json`
 *    or commit trailers / diff inference; rejects runtime-only overrides).
 *  - `dispatch`: triggers `cloud-check.yml` with pinned 40-char commit SHA, verified config digest,
 *    and unique `invocation_id` for exact run correlation.
 */

import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { redactSecrets } from './gh-cache.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import {
  DEFAULT_CRATES,
  defaultStatePath,
  sanitizeLane,
  VALID_PRESETS,
} from './lib/cloud-run-state.mjs';
import {
  fetchLatestLaneRun,
  handleCancel,
  handleCleanup,
  handleGithubRun,
  handleStatus,
} from './lib/cloud-run-github.mjs';

export { fetchLatestLaneRun };

const SUBCOMMANDS = new Set(['run', 'status', 'cancel', 'cleanup']);
const TRACKED_RUNTIME_FLAGS = ['preset', 'crates', 'filter', 'base'];

function usage() {
  return [
    'Usage: node scripts/cloud-run.mjs [run|status|cancel|cleanup] [options]',
    '',
    'Options:',
    '  --backend <github>           Execution backend (default: github)',
    '  --lane <name>                Lane identifier (maps to cloud-run/<lane>)',
    '  --sha <commit>               Commit/ref to resolve and run (default: HEAD)',
    '  --mode <push|dispatch>       GitHub trigger mode (default: push)',
    '  --workflow-ref <cloud-run/*> Non-main cloud-run/<lane> branch hosting cloud-check.yml for dispatch (default: cloud-run/<lane>)',
    '  --preset <ts|rust|wasm|full> Check preset (--mode dispatch only; default: ts)',
    `  --crates <list>              Space-separated Rust crates (--mode dispatch only; default: "${DEFAULT_CRATES}")`,
    '  --filter <filter>            Optional Turbo --filter selector (--mode dispatch only)',
    '  --base <sha>                 Optional base SHA for pre-handoff (--mode dispatch only)',
    '  --takeover                   Allow lease-claiming an existing unowned remote cloud-run/<lane>',
    '  --wait                       Poll exact invocation via gh-cache.mjs',
    '  --cleanup                    Lease-delete owned cloud-run/<lane> after --mode push --wait',
    '  --dry-run                    Print exact plan without pushing or mutating remote',
    '  --state-file <path>          Override state file (default: ~/.t3/cloud-runs/state.json)',
    '  --cache-dir <path>           Override gh-cache directory',
    '  --repo <owner/repo>          Override GitHub owner/repo',
    '  --remote <name>              Git remote name (default: origin)',
    '  --json                       Emit machine-readable JSON output',
  ].join('\n');
}

function collectExplicitOptions(argv) {
  const explicit = new Set();
  for (const arg of argv) {
    if (arg === '--') break;
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).trim();
    if (TRACKED_RUNTIME_FLAGS.includes(name)) explicit.add(name);
  }
  return explicit;
}

/** Parse and validate CLI arguments. Exported for unit tests. */
export function parseCloudRunArgs(argv = process.argv.slice(2)) {
  const explicitOptions = collectExplicitOptions(argv);
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      backend: { type: 'string', default: 'github' },
      lane: { type: 'string' },
      sha: { type: 'string', default: 'HEAD' },
      preset: { type: 'string', default: 'ts' },
      crates: { type: 'string', default: DEFAULT_CRATES },
      filter: { type: 'string', default: '' },
      base: { type: 'string', default: '' },
      mode: { type: 'string', default: 'push' },
      'workflow-ref': { type: 'string', default: '' },
      remote: { type: 'string', default: 'origin' },
      repo: { type: 'string' },
      takeover: { type: 'boolean', default: false },
      wait: { type: 'boolean', default: false },
      cleanup: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      offline: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'poll-interval': { type: 'string', default: '15' },
      timeout: { type: 'string', default: '1800' },
      'state-file': { type: 'string' },
      'cache-dir': { type: 'string' },
      'api-base': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const first = positionals[0];
  let command = 'run';
  if (first && SUBCOMMANDS.has(first)) command = first;
  else if (first) throw new Error(`Unknown subcommand "${first}". Expected one of: run, status, cancel, cleanup`);

  const backend = values.backend.trim().toLowerCase();
  if (backend !== 'github') {
    throw new Error(`Invalid backend "${values.backend}". Expected "github"`);
  }
  const preset = values.preset.trim().toLowerCase();
  if (!VALID_PRESETS.has(preset)) {
    throw new Error(`Invalid preset "${values.preset}". Expected one of: ts, rust, wasm, full`);
  }
  const mode = values.mode.trim().toLowerCase();
  if (mode !== 'push' && mode !== 'dispatch') {
    throw new Error(`Invalid mode "${values.mode}". Expected "push" or "dispatch"`);
  }
  const pollIntervalSec = Number(values['poll-interval']);
  const timeoutSec = Number(values.timeout);
  if (!Number.isFinite(pollIntervalSec) || pollIntervalSec <= 0) {
    throw new Error(`Invalid --poll-interval "${values['poll-interval']}"`);
  }
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    throw new Error(`Invalid --timeout "${values.timeout}"`);
  }

  return {
    command,
    backend,
    lane: values.lane ? sanitizeLane(values.lane) : null,
    sha: values.sha.trim(),
    preset,
    crates: values.crates.trim(),
    filter: values.filter.trim(),
    baseSha: values.base.trim(),
    mode,
    workflowRef: values['workflow-ref'].trim(),
    remote: values.remote.trim(),
    repo: values.repo ? values.repo.trim() : null,
    takeover: values.takeover,
    wait: values.wait,
    cleanup: values.cleanup,
    dryRun: values['dry-run'],
    offline: values.offline,
    json: values.json,
    pollIntervalSec,
    timeoutSec,
    stateFile: values['state-file'] || defaultStatePath(),
    cacheDir: values['cache-dir'],
    apiBase: values['api-base'],
    explicitOptions,
    help: values.help,
  };
}

function defaultGit(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Main CLI entrypoint, injectable for unit tests. */
export async function runCloudCli(argv = process.argv.slice(2), injected = {}) {
  const io = injected.io || { out: process.stdout, err: process.stderr };
  const deps = {
    io,
    git: injected.git || defaultGit,
    execFileSync: injected.execFileSync || execFileSync,
    fetchImpl: injected.fetchImpl || globalThis.fetch,
    noAuth: injected.noAuth ?? false,
    allowUntrustedAuthOriginForTests: injected.allowUntrustedAuthOriginForTests ?? false,
    sleep: injected.sleep,
  };
  const opts = parseCloudRunArgs(argv);
  if (opts.help) {
    io.out.write(usage() + '\n');
    return 0;
  }
  if (opts.command === 'status') return handleStatus(opts, deps);
  if (opts.command === 'cancel') return handleCancel(opts, deps);
  if (opts.command === 'cleanup') return handleCleanup(opts, deps);
  return handleGithubRun(opts, deps);
}

if (isMainEntry(import.meta.url)) {
  runCloudCli().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    console.error(redactSecrets(err.message));
    process.exitCode = 1;
  });
}
