/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The revert oracle's session: how it talks to git, how every exit path emits
 * exactly one result record, and the guarantee that a reverted working tree is
 * put back byte-identical before the process ends, however it ends.
 *
 * revert-oracle-select.mjs decides what to revert, check-test-revert-oracle.mjs
 * runs and judges it, and this module owns the tree while that happens.
 */

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { normalizeRestoredPaths } from './revert-oracle-cargo-lock.mjs';
import {
  createResultEmitter,
  ORACLE_CHANNEL,
  PULL_REQUEST_CHANNEL,
  resultRecord,
  EXIT_NOTHING_CHECKED,
  EXIT_INCONCLUSIVE,
  EXIT_REVERT_FAILED,
  EXIT_RESTORE_FAILED,
} from './revert-oracle-result.mjs';

export function createOracleSession({ root, json }) {
  // Restoration state; `die()` consults it on every exit.
  let restoration = 'not-required', patchPath = null, restorationPaths = [], headSha = null;
  let restoreHooks = [];
  let resultContext = { base: null, head: null, production: [], tests: [] };
  const resultEmitter = createResultEmitter(json);
  const invocationId = randomUUID();
  const startedAt = new Date().toISOString();
  let cleaningUp = false;

  function emitResult(channel, verdict, code, reason, details = {}) {
    resultEmitter.emit(resultRecord({
      ...details,
      ...resultContext,
      channel,
      verdict,
      exitCode: code,
      reason,
      invocationId,
      startedAt,
      finishedAt: new Date().toISOString(),
      restoration,
    }));
  }

  function die(code, message, extra = [], details = {}) {
    // `process.exit` skips the `finally` block, so every abort path restores the
    // tree itself. `restore` is a no-op until the revert has actually landed.
    const restored = restore('abort');
    let channel = details.channel ?? ORACLE_CHANNEL;
    let outcome = details.verdict ?? 'ERROR';
    if (!restored) {
      code = EXIT_RESTORE_FAILED;
      message = `the oracle could not restore the working tree after: ${message}`;
      channel = ORACLE_CHANNEL;
      outcome = 'RESTORE-FAILED';
    }
    console.error(`\n[revert-oracle] ABORT: ${message}`);
    for (const line of extra) console.error(`  ${line}`);
    console.error('');
    if (!resultEmitter.emitted) {
      emitResult(channel, outcome, code, message, details);
    }
    process.exit(code);
  }

  function emergency(signal) {
    if (cleaningUp) return;
    cleaningUp = true;
    console.error(`\n[revert-oracle] interrupted by ${signal} — restoring the tree before exiting`);
    const ok = restore(signal);
    emitResult(ORACLE_CHANNEL, ok ? 'INTERRUPTED' : 'RESTORE-FAILED', ok ? EXIT_INCONCLUSIVE : EXIT_RESTORE_FAILED, `the oracle was interrupted by ${signal}`);
    process.exit(ok ? EXIT_INCONCLUSIVE : EXIT_RESTORE_FAILED);
  }

  function installProcessHandlers() {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => emergency(sig));
    process.on('uncaughtException', (error) => {
      console.error(error?.stack ?? String(error));
      die(EXIT_NOTHING_CHECKED, `the oracle crashed: ${error?.message ?? String(error)}`, [], {
        error: { name: error?.name ?? 'Error' },
      });
    });
  }

  function notApplicable(message) {
    console.log(`  NOT APPLICABLE: ${message}`);
    emitResult(PULL_REQUEST_CHANNEL, 'NOT-APPLICABLE', 0, message);
    process.exit(0);
  }

  function rawGit(args, opts = {}) {
    return spawnSync(process.env.IFC_LITE_ORACLE_GIT_BIN ?? 'git', [...(process.env.IFC_LITE_ORACLE_GIT_PREFIX ? [process.env.IFC_LITE_ORACLE_GIT_PREFIX] : []), ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  }

  function git(args, opts = {}) {
    const r = rawGit(args, opts);
    if (r.error) die(EXIT_NOTHING_CHECKED, `git ${args.join(' ')} could not run: ${r.error.message}`);
    return r;
  }

  function gitOrDie(args) {
    const r = git(args);
    if (r.status !== 0) {
      die(EXIT_NOTHING_CHECKED, `git ${args.join(' ')} failed`, (r.stderr || '').trim().split('\n'));
    }
    return r.stdout;
  }

  /** Reverse-applies the armed patch; restoration is owed from here on. */
  function revert(prodPaths) {
    const applyR = git(['-c', 'core.autocrlf=false', 'apply', '-R', '--verbose', patchPath]);
    if (applyR.status !== 0) {
      die(EXIT_REVERT_FAILED, 'the production patch would not reverse-apply — nothing was checked.', [
        ...(applyR.stderr || '').trim().split('\n'),
        'The tree is untouched (git apply is all-or-nothing).',
      ]);
    }
    restoration = 'required';
    for (const p of prodPaths) console.log(`  reverted: ${p}`);
  }

  function runRestoreHooks(context) {
    const hooks = restoreHooks;
    restoreHooks = [];
    let ok = true;
    for (const hook of hooks) {
      try {
        if (hook() === false) {
          ok = false;
          console.error(`\n[revert-oracle] !!! RESTORE HOOK FAILED (${context}) !!!`);
        }
      } catch (err) {
        ok = false;
        console.error(`\n[revert-oracle] !!! RESTORE HOOK THREW (${context}) !!!\n${err?.message ?? err}`);
      }
    }
    return ok;
  }

  function restore(context) {
    if (restoration === 'not-required' || restoration === 'verified') {
      return restoreHooks.length === 0 ? true : runRestoreHooks(context);
    }
    if (restoration === 'failed' || !patchPath) {
      runRestoreHooks(context);
      return false;
    }
    const r = rawGit(['-c', 'core.autocrlf=false', 'apply', patchPath]);
    if (r.error || r.status !== 0) {
      runRestoreHooks(context);
      restoration = 'failed';
      console.error(`\n[revert-oracle] !!! RESTORE FAILED (${context}) !!!`);
      console.error(r.error?.message ?? (r.stderr || '').trim());
      console.error(`The reverse patch is still on disk: ${patchPath}`);
      console.error(`Re-apply it by hand:  git apply ${patchPath}`);
      return false;
    }
    const checkoutError = normalizeRestoredPaths(rawGit, headSha, restorationPaths);
    if (checkoutError) {
      runRestoreHooks(context);
      restoration = 'failed';
      console.error(`\n[revert-oracle] !!! RESTORE NORMALISATION FAILED (${context}) !!!\n${checkoutError}\nPreserve the post-test edit by committing or stashing it, then rerun from a clean working tree.`);
      return false;
    }
    if (!runRestoreHooks(context)) {
      restoration = 'failed';
      return false;
    }
    const statusRun = rawGit(['status', '--porcelain']);
    if (statusRun.error || statusRun.status !== 0) {
      restoration = 'failed';
      console.error(`\n[revert-oracle] !!! RESTORE VERIFICATION FAILED (${context}) !!!`);
      console.error(statusRun.error?.message ?? (statusRun.stderr || '').trim());
      return false;
    }
    const status = statusRun.stdout.trim();
    if (status !== '') {
      restoration = 'failed';
      console.error(`\n[revert-oracle] !!! TREE NOT BYTE-IDENTICAL AFTER RESTORE (${context}) !!!`);
      console.error(status);
      console.error(`Patch kept at: ${patchPath}`);
      return false;
    }
    restoration = 'verified';
    console.log(`  restored: forward re-applied the patch; \`git status --porcelain\` is empty`);
    return true;
  }

  /** The normal-exit restore, run from the caller's `finally`. Exits 5 if the tree cannot be put back. */
  function finish() {
    if (cleaningUp) return;
    const ok = restore('normal exit');
    if (!ok) {
      console.error('[revert-oracle] the working tree was NOT restored. Do not push. Fix the tree first.');
      emitResult(ORACLE_CHANNEL, 'RESTORE-FAILED', EXIT_RESTORE_FAILED, 'the oracle could not restore the working tree after measurement');
      process.exit(EXIT_RESTORE_FAILED);
    }
  }

  /** Refuses to report a verdict while a revert is still owed. */
  function assertRestored() {
    if (restoration === 'required' || restoration === 'failed') {
      die(EXIT_RESTORE_FAILED, 'restoration was never verified.');
    }
  }

  return {
    emitResult,
    die,
    notApplicable,
    installProcessHandlers,
    gitOrDie,
    revert,
    restore,
    finish,
    assertRestored,
    /** Merges into the base/head/production/tests every result record carries. */
    setContext(patch) { resultContext = { ...resultContext, ...patch }; },
    /** Names the patch file `revert` and `restore` apply, and what restore re-checks out. */
    armPatch(path, { head, paths }) { patchPath = path; headSha = head; restorationPaths = paths; },
    /** Registers a cleanup/restore callback (e.g. built `dist/` backups) run during `restore()`. */
    onRestore(fn) { restoreHooks.push(fn); },
  };
}
