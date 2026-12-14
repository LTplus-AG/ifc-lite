/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The runner behind `scripts/check-generated.mjs`: runs each gate as a child
 * process, records pass/fail/skip/info, and prints the summary. The gate list,
 * which precondition guards each gate, and the fix strings live in
 * check-generated.mjs.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function hr() {
  console.log('─'.repeat(72));
}

export function which(bin) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false; // swallow-ok: a non-zero which/where exit means the binary is absent
  }
}

/**
 * True when EVERY published (non-private) packages/* has a dist/ (or committed
 * pkg/) directory.
 * A partial build (e.g. just @ifc-lite/sandbox, from the check:bim-globals gate)
 * still leaves check:api-surface unable to resolve most packages' entry
 * points — that's "not built yet", not "stale", and check-api-surface.mjs's
 * own "declaration entry is missing" branch is the authority on which
 * packages it needs; this is only a cheap pre-check to avoid printing that
 * whole wall of missing-entry names on an unbuilt tree.
 */
export function allDistBuilt(root) {
  const pkgDir = join(root, 'packages');
  if (!existsSync(pkgDir)) return false;
  return readdirSync(pkgDir).every((d) => {
    const pkgJson = join(pkgDir, d, 'package.json');
    if (!existsSync(pkgJson)) return true; // not a package dir
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
    } catch {
      return true; // swallow-ok: an unreadable manifest is not treated as a published package
    }
    if (pkg.private === true) return true;
    // @ifc-lite/wasm ships from a committed pkg/ dir, not a built dist/ —
    // its declarations are always "built" (see check-api-surface.mjs).
    return existsSync(join(pkgDir, d, 'dist')) || existsSync(join(pkgDir, d, 'pkg'));
  });
}

/**
 * True when the workspace has been installed at all. Gates that shell out
 * through `pnpm run` reach `turbo` via the root node_modules; without it they
 * fail with `Command "turbo" not found`, which is not a stale file (#2664
 * review).
 */
export function nodeModulesInstalled(root) {
  return existsSync(join(root, 'node_modules'));
}

/**
 * The results list, `record` and `runGate` to add to it, and `run` for a
 * command outside a gate (cwd is `root`). `onlyGate` (the
 * IFC_LITE_GENERATED_GATE env var) filters `runGate` only; a recorded skip or
 * info still prints.
 */
export function createGateRunner(root, onlyGate) {
  const results = [];

  function run(cmd, args, opts = {}) {
    return execFileSync(cmd, args, { cwd: root, stdio: 'pipe', encoding: 'utf8', ...opts });
  }

  function record(name, status, detail, fix) {
    results.push({ name, status, detail, fix });
    const icon = { pass: '✅', fail: '❌', skip: '⏭️ ', info: 'ℹ️ ' }[status];
    console.log(`${icon} ${name}: ${status.toUpperCase()}`);
    if (detail) console.log(detail.trim().replace(/^/gm, '   '));
    if (fix) console.log(`   fix: ${fix}`);
  }

  function runGate(name, cmd, args, fix, opts = {}) {
    if (onlyGate && name !== onlyGate) return;
    hr();
    console.log(`Running ${name}: ${[cmd, ...args].join(' ')}`);
    try {
      run(cmd, args, opts);
      record(name, 'pass', null, null);
    } catch (e) {
      const output = [e.stdout, e.stderr].filter(Boolean).join('\n');
      record(name, 'fail', output || e.message, fix);
    }
  }

  return { results, run, record, runGate };
}

/** Prints the summary; returns true when any gate failed. */
export function printSummary(results, full) {
  hr();
  const failed = results.filter((r) => r.status === 'fail');
  const skipped = results.filter((r) => r.status === 'skip');
  const info = results.filter((r) => r.status === 'info');
  const passed = results.filter((r) => r.status === 'pass');

  console.log(
    `Summary: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped, ${info.length} informational.`,
  );

  if (failed.length > 0) {
    console.log('\n❌ Stale generated file(s) — regenerate and commit before pushing:\n');
    for (const r of failed) {
      console.log(`  - ${r.name}`);
      if (r.fix) console.log(`      ${r.fix}`);
    }
    return true;
  }

  console.log('\n✅ Every gate that ran is clean.');
  if (skipped.length > 0 || (info.length > 0 && !full)) {
    console.log('   (some gates were skipped/informational only — see notes above)');
  }
  return false;
}
