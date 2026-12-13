#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hands `main`'s merge authority to the queue bot (cutover) or back to the
 * previous writer (rollback). Runbook:
 * docs/contributing/queue-cutover-rollback-rehearsal.md.
 *
 *   node scripts/queue/handback.mjs status   --repo OWNER/NAME --queue-app-id N --worker-url URL
 *   node scripts/queue/handback.mjs cutover  --repo OWNER/NAME --queue-app-id N --worker-url URL [--apply] [--mergify]
 *   node scripts/queue/handback.mjs rollback --repo OWNER/NAME --queue-app-id N --worker-url URL \
 *        (--restore-from <cutover snapshot.json> | --previous-actor Integration:<id>[:exempt|always] | --previous-actor none) \
 *        [--apply] [--mergify]
 *
 * Options:
 *   --apply              act; without it the run is a dry run (snapshot + plan only)
 *   --ruleset-id N       the main ruleset (default: the one active repository ruleset on the default branch)
 *   --queue-labels a,b   labels to inventory for handback (default queue,mergify-trial)
 *   --out-dir DIR        where snapshots and reports go (default ./handback-out)
 *   --tick-timeout S     how long to wait for a Worker tick that read the switch, 30-3600 (default 180)
 *   --deny-app ID[,ID]   App ids that may never be written as bypass actors
 *   --mergify            pause (cutover) / resume (rollback) Mergify through its API;
 *                        needs MERGIFY_TOKEN in the environment. Without it the run
 *                        prints the manual step instead.
 *
 * Environment (read, never printed): MERGIFY_TOKEN (with --mergify),
 * QUEUE_CONTROL_TOKEN (optional: POST /control {"command":"tick"} so the
 * Worker ticks now instead of on its next alarm). GitHub calls go through
 * `gh api`, which holds its own token.
 *
 * The Worker's /status must name --repo as its repository. A readable mismatch
 * at the snapshot stops the run before any write (a wrong --worker-url would
 * confirm the wrong Worker's tick). Cutover --apply also stops when /status is
 * unreadable at the snapshot. Rollback lets an unreadable /status pass so it
 * can still fence a dead Worker; a mismatch seen only by a later poll then stops
 * it after the writes made so far (read the report).
 *
 * Exit: 0 done, 1 refused or failed (see the report), 2 usage.
 */

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { DEFAULT_QUEUE_LABELS, HandbackError, TICK_TIMEOUT_BOUNDS_S, parseActor, previousFromSnapshot, runHandback } from './lib/handback.mjs';

const execFileP = promisify(execFile);

function usage(msg) {
  if (msg) console.error(`handback: ${msg}`);
  console.error('usage: handback.mjs <status|cutover|rollback> --repo OWNER/NAME --queue-app-id N --worker-url URL [--apply] (see the file header)');
  process.exit(2);
}

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: 'string' },
    'queue-app-id': { type: 'string' },
    'queue-bypass-mode': { type: 'string', default: 'always' },
    'worker-url': { type: 'string' },
    'ruleset-id': { type: 'string' },
    'restore-from': { type: 'string' },
    'previous-actor': { type: 'string' },
    'queue-labels': { type: 'string' },
    'out-dir': { type: 'string', default: 'handback-out' },
    'tick-timeout': { type: 'string', default: '180' },
    'deny-app': { type: 'string' },
    apply: { type: 'boolean', default: false },
    mergify: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});
if (o.help) usage();
const command = positionals[0];
if (!['status', 'cutover', 'rollback'].includes(command) || positionals.length !== 1) usage('one command: status, cutover or rollback');
if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo ?? '')) usage('--repo OWNER/NAME');
if (!/^\d+$/.test(o['queue-app-id'] ?? '')) usage('--queue-app-id <GitHub App id of the queue bot>');
if (!(o['worker-url'] ?? '').startsWith('https://')) usage('--worker-url https://...');
if (o.mergify && !process.env.MERGIFY_TOKEN) usage('--mergify needs MERGIFY_TOKEN in the environment');
const tickTimeoutS = Number(o['tick-timeout']);
if (!/^\d+$/.test(o['tick-timeout']) || tickTimeoutS < TICK_TIMEOUT_BOUNDS_S.min || tickTimeoutS > TICK_TIMEOUT_BOUNDS_S.max) {
  usage(`--tick-timeout <whole seconds, ${TICK_TIMEOUT_BOUNDS_S.min}-${TICK_TIMEOUT_BOUNDS_S.max}>`);
}
if (o['ruleset-id'] !== undefined && !(/^\d+$/.test(o['ruleset-id']) && Number.isSafeInteger(Number(o['ruleset-id'])) && Number(o['ruleset-id']) > 0)) {
  usage('--ruleset-id <positive integer ruleset id>');
}
if (command === 'rollback' && !o['restore-from'] && !o['previous-actor']) usage('rollback needs --restore-from or --previous-actor');

const workerUrl = o['worker-url'].replace(/\/+$/, '');
const queueActor = parseActor(`Integration:${o['queue-app-id']}:${o['queue-bypass-mode']}`);
let previous;
try {
  if (o['restore-from']) previous = previousFromSnapshot(JSON.parse(readFileSync(o['restore-from'], 'utf8')), queueActor, o.repo);
  else if (o['previous-actor']) previous = o['previous-actor'] === 'none' ? [] : [parseActor(o['previous-actor'], 'exempt')];
} catch (err) {
  usage(String(err.message ?? err));
}

const outDir = resolve(o['out-dir']);
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

async function gh(method, path, body) {
  const args = ['api', '-X', method, '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', path];
  if (body !== undefined) args.push('--input', '-');
  const child = execFileP('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  child.child.stdin.end(body === undefined ? '' : JSON.stringify(body));
  try {
    const { stdout } = await child;
    return stdout.trim() ? JSON.parse(stdout) : null;
  } catch (err) {
    // gh prints the API's message and the HTTP status on stderr; no token.
    const text = `${String(err.stderr ?? '').trim()} ${String(err.stdout ?? '').trim()}`.trim();
    throw new Error(`gh api ${method} ${path}: ${text.slice(0, 600)}`);
  }
}

/** Per-request deadline for Worker calls. */
const WORKER_TIMEOUT_MS = 15_000;

async function status() {
  // The deadline covers the body read too, so a silent Worker cannot stall the fence for minutes.
  const r = await fetch(`${workerUrl}/status?format=json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(WORKER_TIMEOUT_MS) });
  if (!r.ok) throw new Error(`GET /status answered ${r.status}`);
  return r.json();
}

const controlToken = process.env.QUEUE_CONTROL_TOKEN;
const poke = controlToken
  ? async () => {
      const r = await fetch(`${workerUrl}/control`, { method: 'POST', headers: { authorization: `Bearer ${controlToken}`, 'content-type': 'application/json' }, body: '{"command":"tick"}', signal: AbortSignal.timeout(WORKER_TIMEOUT_MS) });
      if (!r.ok) throw new Error(`POST /control tick answered ${r.status}`);
    }
  : undefined;

const mergifyToken = process.env.MERGIFY_TOKEN;
const mergify = o.mergify
  ? async (method, path, body) => {
      const r = await fetch(`https://api.mergify.com/v1/${path}`, {
        method,
        headers: { authorization: `Bearer ${mergifyToken}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(WORKER_TIMEOUT_MS),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`Mergify ${method} ${path} answered ${r.status}: ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : null;
    }
  : undefined;

const io = {
  gh,
  status,
  poke,
  mergify,
  log: (line) => console.log(line),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  writeJson: async (name, value) => {
    const file = join(outDir, `${stamp}-${name}.json`);
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    return file;
  },
};

try {
  await runHandback(io, {
    command,
    repo: o.repo,
    queueActor,
    previous,
    apply: o.apply,
    mergify: o.mergify,
    rulesetId: o['ruleset-id'] !== undefined ? Number(o['ruleset-id']) : undefined,
    queueLabels: o['queue-labels'] ? o['queue-labels'].split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_QUEUE_LABELS,
    tickTimeoutMs: tickTimeoutS * 1000,
    deniedAppIds: (o['deny-app'] ?? '').split(',').filter(Boolean).map(Number),
  });
} catch (err) {
  console.error(`handback: ${err instanceof HandbackError ? 'refused' : 'failed'}: ${err.message ?? err}`);
  process.exit(1);
}
