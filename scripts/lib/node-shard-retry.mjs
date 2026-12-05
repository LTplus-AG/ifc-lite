/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pure half of `scripts/ci-node-shard-retry.mjs`: whether a failed
 * `Node tests (shard n/4)` attempt failed ONLY on vitest timeouts, which
 * packages a retry must run, and whether the retry passed. No process, no
 * filesystem.
 *
 * Fail closed, like scripts/lib/shard-retry.mjs: the answer is "timeouts
 * only" just when every failed turbo task is a vitest run whose every listed
 * failure is a `Test timed out in <n>ms` or `Hook timed out in <n>ms` error,
 * and the counts vitest printed agree with what was found. An assertion
 * failure, an unhandled error, a failed task with no vitest summary (a
 * node:test package, a crash, a build error), or a log this cannot read is a
 * NO, and the job fails as it did before.
 */

/**
 * More timeouts than this in one shard is a hang or a real slowdown, not a
 * loaded runner, and is not retried. The queue flakes this exists for were
 * one test each (9 of 11 in shard 4).
 */
export const MAX_RETRY_TIMEOUTS = 5;

// The CSI sequences turbo and vitest colour their output with.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** `⎯⎯⎯ Failed Tests 2 ⎯⎯⎯`, `⎯⎯⎯ Failed Suites 1 ⎯⎯⎯` */
const FAILED_BLOCK = /^\s*⎯+\s*Failed (Tests|Suites) (\d+)\s*⎯+\s*$/;
/** Any other titled vitest section (`Unhandled Errors`, `Mergify Test Engine`) ends a block. */
const TITLED_SECTION = /^\s*⎯+\s*\S.*⎯+\s*$/;
const FAIL_LINE = /^\s*FAIL\s+(.+?)\s*$/;
const VITEST_FAILED_SUMMARY = /^\s*Test Files\s+(\d+) failed\b/;
const SUMMARY_LINE = /^\s*Test Files\s/;
/**
 * The first line of a timeout's error, as vitest prints it: `TestTimeoutError:
 * Test timed out in 5000ms.` (vitest 5), `Error: Test timed out in 5000ms.`
 * (older), `Error: Hook timed out in 10000ms.` Matched at the START of the
 * error, so an assertion message that merely mentions a timeout is not one.
 */
const TIMEOUT_ERROR = /^\s*(?:[A-Za-z]*Error:\s*)?(Test|Hook) timed out in (\d+)ms\b/;
/** Vitest's own markers for errors outside any test; never a timeout-only run. */
const UNHANDLED = [
  /⎯+\s*Unhandled (?:Errors?|Rejections?)\b/i,
  /^\s*Errors\s+\d+ errors?\b/m,
  /Vitest caught \d+ unhandled errors?/i,
];
/** pnpm's script banner: `> @ifc-lite/queue-bot@0.1.0 test /path/to/apps/queue-bot` */
const PNPM_BANNER = /^> ((?:@[^/\s]+\/)?[^@\s]+)@\S+ test\b/;
/** turbo's closing `Failed:    @ifc-lite/queue-bot#test` (several are comma-separated). */
const TURBO_FAILED = /^\s*Failed:\s+(.+?)\s*$/;
const TASK_ID = /^((?:@[^/\s#]+\/)?[^\s#@]+)#test$/;

/** Strip colour and carriage returns, split into lines. */
export function logLines(text) {
  return String(text).replace(ANSI, '').replace(/\r/g, '').split('\n');
}

/**
 * The failed turbo `test` tasks, from turbo's closing `Failed:` line (the
 * last one whose every entry is a `<pkg>#test` id, so a test's own output
 * reading `Failed: 0` is not it). Null when there is none.
 * @param {string[]} lines
 * @returns {string[] | null} package names
 */
export function failedTasks(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = TURBO_FAILED.exec(lines[i]);
    if (!m) continue;
    const ids = m[1].split(/,\s*/);
    const pkgs = ids.map((id) => TASK_ID.exec(id)?.[1]);
    if (pkgs.every(Boolean)) return pkgs;
  }
  return null;
}

/**
 * Read a first attempt's log.
 *
 * @param {string} text the step's combined output
 * @returns {{ timeoutOnly: boolean, reason: string, packages: string[],
 *             timeouts: { pkg: string, file: string, title: string, error: string }[] }}
 *   `packages`: the failed tasks' packages; `timeouts`: every listed failure
 *   (filled even when the answer is no, so the summary can show them).
 */
export function classifyNodeShardLog(text) {
  const lines = logLines(text);
  const packages = failedTasks(lines) ?? [];
  const timeouts = [];
  const no = (reason) => ({ timeoutOnly: false, reason, packages, timeouts });

  for (const re of UNHANDLED) {
    if (lines.some((l) => re.test(l))) return no('vitest reported an unhandled error, which is not a timeout');
  }

  let pkg = '?';
  let declared = 0;
  let failedVitestRuns = 0;
  /** @type {{ fails: string[], error: string[] }[]} */
  const groups = [];
  let inBlock = false;
  for (const line of lines) {
    const banner = PNPM_BANNER.exec(line);
    if (banner) pkg = banner[1];
    if (VITEST_FAILED_SUMMARY.test(line)) failedVitestRuns += 1;
    const block = FAILED_BLOCK.exec(line);
    if (block) {
      inBlock = true;
      declared += Number(block[2]);
      continue;
    }
    if (!inBlock) continue;
    if (SUMMARY_LINE.test(line) || (TITLED_SECTION.test(line) && !/\[\d+\/\d+\]/.test(line))) {
      inBlock = false;
      continue;
    }
    const fail = FAIL_LINE.exec(line);
    if (fail) {
      const last = groups.at(-1);
      // Vitest lists tests that share one error as consecutive FAIL lines.
      if (last && last.error.length === 0) last.fails.push(fail[1]);
      else groups.push({ pkg, fails: [fail[1]], error: [] });
    } else if (groups.length > 0 && line.trim() !== '' && !/^\s*⎯+/.test(line)) {
      groups.at(-1).error.push(line);
    }
  }

  const refusals = [];
  for (const g of groups) {
    const m = TIMEOUT_ERROR.exec(g.error[0] ?? '');
    for (const f of g.fails) {
      const [file, ...rest] = f.split(' > ');
      timeouts.push({ pkg: g.pkg, file, title: rest.join(' > ') || file, error: (g.error[0] ?? '(no error printed)').trim() });
    }
    if (!m) refusals.push(`${g.pkg}: ${g.fails[0]} failed with ${JSON.stringify((g.error[0] ?? '(no error printed)').trim())}`);
  }

  if (packages.length === 0) return no('turbo named no failed test task (no `Failed: <pkg>#test` line), so the failure is not a test failure');
  if (refusals.length > 0) return no(`a failure is not a timeout: ${refusals.slice(0, 3).join('; ')}`);
  if (timeouts.length === 0) return no('the log lists no failed vitest test');
  if (declared !== timeouts.length) return no(`vitest declared ${declared} failure(s) but ${timeouts.length} were listed, so some cannot be classified`);
  if (failedVitestRuns !== packages.length) {
    return no(`${packages.length} task(s) failed but ${failedVitestRuns} vitest run(s) reported failed files, so a failure lies outside vitest`);
  }
  const outside = [...new Set(timeouts.map((t) => t.pkg))].filter((p) => !packages.includes(p));
  if (outside.length > 0) return no(`a listed failure belongs to ${outside.join(', ')}, which turbo did not report failed`);
  if (timeouts.length > MAX_RETRY_TIMEOUTS) return no(`${timeouts.length} tests timed out; more than ${MAX_RETRY_TIMEOUTS} is treated as a hang or a real slowdown, not a loaded runner`);
  return { timeoutOnly: true, reason: `every failure (${timeouts.length}) is a timeout`, packages, timeouts };
}

/**
 * The packages a turbo run summary (`--summarize`, `.turbo/runs/<id>.json`)
 * records as run and passed. Tasks turbo never started after the first
 * failure are absent from it, so they are not here and the retry runs them.
 * @param {unknown} summary
 * @returns {string[] | null} null when the summary is not one turbo wrote
 */
export function passedPackages(summary) {
  const tasks = summary && typeof summary === 'object' ? /** @type {{ tasks?: unknown }} */ (summary).tasks : undefined;
  if (!Array.isArray(tasks)) return null;
  return tasks
    .filter((t) => t && t.task === 'test' && typeof t.package === 'string' && t.execution?.exitCode === 0)
    .map((t) => t.package)
    .sort();
}

/**
 * The retry's turbo filters: the shard's own, minus every package that
 * already passed. A failed package stays in, and so does every package the
 * stopped first attempt never reached.
 * @param {string[]} shardFilters what scripts/ci-node-test-shards.mjs prints for the shard
 * @param {string[]} passed
 */
export function retryFilters(shardFilters, passed) {
  return [...shardFilters, ...passed.map((p) => `--filter=!${p}`)];
}

/**
 * The retry passed: turbo exited 0, and its own run summary shows every task
 * that failed the first time ran again and exited 0.
 * @param {{ exitCode: number | null, summary: unknown, failed: string[] }} input
 * @returns {{ passed: boolean, reason: string }}
 */
export function judgeNodeRetry({ exitCode, summary, failed }) {
  if (exitCode !== 0) return { passed: false, reason: exitCode === null ? 'the retry was killed (out of time?)' : `the retry exited ${exitCode}` };
  const ok = passedPackages(summary);
  if (ok === null) return { passed: false, reason: "the retry left no readable turbo run summary, so what it ran is unknown" };
  const missing = failed.filter((p) => !ok.includes(p));
  if (missing.length > 0) return { passed: false, reason: `the retry did not run and pass ${missing.join(', ')}` };
  return { passed: true, reason: `${failed.join(', ')} passed on retry (${ok.length} package(s) ran)` };
}

/**
 * The time a retry may take: what is left of the job (JOB_STARTED_AT,
 * JOB_TIMEOUT_MINUTES) minus `reserveMs` for the steps after it, at most
 * `capMs`. Null when the start or the limit is unknown.
 */
export function retryBudgetMs(env, { capMs, reserveMs }, now = Date.now()) {
  const started = Number(env.JOB_STARTED_AT) * 1000;
  const limit = Number(env.JOB_TIMEOUT_MINUTES) * 60_000;
  if (!(started > 0) || !(limit > 0)) return null;
  return Math.min(capMs, started + limit - reserveMs - now);
}
