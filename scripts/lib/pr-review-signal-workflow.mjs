/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Workflow-file parsing for `scripts/check-pr-review-signal.mjs`, split out of
 * `pr-review-signal.mjs`: the check names a workflow's jobs publish, the
 * template a skipped matrix job publishes instead, and which base-branch filter
 * sits on its `pull_request` trigger. Lexical and Node-builtins only, for the
 * reasons given on `parseWorkflowJobs` and `pullRequestBranchFilterKeys`.
 */

import { ReviewSignalError } from './pr-review-signal-error.mjs';

/**
 * Top-level `jobs:` keys and their `name:` / `strategy.matrix:` from a workflow.
 *
 * Deliberately lexical, and deliberately NOT a YAML parse: adding a YAML
 * dependency to a gate whose whole purpose is to run when nothing else does is
 * a way for the gate to stop running. The shapes it must handle are the ones
 * `.github/workflows/test.yml` actually uses, and anything it cannot resolve is
 * an error rather than a silent omission (see `expandJobNames`).
 *
 * @param {string} text - the workflow file's contents.
 * @returns {Array<{ key: string, name: string | null, matrix: Record<string, string[]>, needs: string[] }>}
 */
export function parseWorkflowJobs(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new ReviewSignalError(
      'NO_WORKFLOW_TEXT',
      'The workflow file used to derive the required lane set was empty or unreadable. ' +
        'The gate cannot know what should have run, so it refuses to report a verdict.',
    );
  }

  const jobsAt = text.search(/^jobs:[ \t]*$/m);
  if (jobsAt === -1) {
    throw new ReviewSignalError(
      'NO_WORKFLOW_JOBS',
      'No top-level `jobs:` block found in the workflow file. The scan root has moved; ' +
        'fix this parser rather than letting it derive an empty required set.',
    );
  }

  const body = text.slice(jobsAt);
  const jobs = [];
  // Job keys sit at exactly two spaces of indent under `jobs:`; the lookahead
  // requires a deeper-indented line after them so a bare `key:` inside a
  // comment block or a string cannot be mistaken for a job.
  const jobRe = /\n {2}([A-Za-z0-9_-]+):[ \t]*(?:#[^\n]*)?\n(?= {4}\S)/g;
  const starts = [];
  for (let m = jobRe.exec(body); m !== null; m = jobRe.exec(body)) {
    starts.push({ key: m[1], at: m.index, end: m.index + m[0].length });
  }

  for (let i = 0; i < starts.length; i += 1) {
    const stop = i + 1 < starts.length ? starts[i + 1].at : body.length;
    const block = body.slice(starts[i].end, stop);
    const nameMatch = /^ {4}name:[ \t]*(.+?)[ \t]*$/m.exec(block);
    let name = nameMatch ? nameMatch[1] : null;
    if (name !== null) {
      const quoted = /^(['"])(.*)\1$/.exec(name);
      if (quoted) name = quoted[2];
    }
    jobs.push({ key: starts[i].key, name, matrix: parseMatrix(block), needs: parseNeeds(block) });
  }

  if (jobs.length === 0) {
    throw new ReviewSignalError(
      'NO_WORKFLOW_JOBS',
      'The `jobs:` block parsed to zero jobs. Refusing to derive an empty required lane set.',
    );
  }
  return jobs;
}

/**
 * A job's `needs:`, as job keys: one key or an inline list. Any other spelling
 * reads as no needs, which only makes the poll wait as if nobody had asked.
 *
 * @param {string} block - one job's body.
 * @returns {string[]}
 */
function parseNeeds(block) {
  const m = /^ {4}needs:[ \t]*(?:\[([^\]\n]*)\]|([A-Za-z0-9_-]+))[ \t]*(?:#.*)?$/m.exec(block);
  if (!m) return [];
  return (m[1] ?? m[2]).split(',').map((v) => v.trim()).filter((v) => v !== '');
}

/**
 * `strategy.matrix.<key>: [a, b, c]` inline lists only -- the one form
 * `test.yml` uses (`shard: [0, 1, 2, 3]`). A matrix key whose value is not an
 * inline list is simply not returned; `expandJobNames` then fails closed on the
 * unresolved `${{ matrix.<key> }}` rather than guessing.
 *
 * @param {string} block - one job's body.
 * @returns {Record<string, string[]>}
 */
function parseMatrix(block) {
  const out = {};
  const at = /^ {6}matrix:[ \t]*$/m.exec(block);
  if (!at) return out;
  const rest = block.slice(at.index + at[0].length);
  const lineRe = /^ {8}([A-Za-z0-9_-]+):[ \t]*\[(.*?)\][ \t]*$/gm;
  for (let m = lineRe.exec(rest); m !== null; m = lineRe.exec(rest)) {
    // Stop at the first line that leaves the matrix block.
    const before = rest.slice(0, m.index);
    if (/^ {0,7}\S/m.test(before)) break;
    out[m[1]] = m[2]
      .split(',')
      .map((v) => v.trim().replace(/^(['"])(.*)\1$/, '$2'))
      .filter((v) => v !== '');
  }
  return out;
}

/**
 * One job's check names, and the TEMPLATE they came from.
 *
 * Split out of `expandJobNames` so that `matrixSkipAliases` derives its mapping
 * from the very same expansion rather than from a second copy of the rules. Two
 * copies held together only by a comment drift, and drift here is silent: the
 * alias map would stop covering a lane and the gate would fail a PR that is fine.
 *
 * @param {{ key: string, name: string | null, matrix: Record<string, string[]> }} job
 * @returns {{ template: string, names: string[] }} `template` equals the single
 *   name for a non-matrix job, and carries `${{ matrix.* }}` verbatim otherwise.
 */
export function jobCheckNames(job) {
  const template = job.name ?? job.key;
  const keys = [...template.matchAll(/\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/g)].map(
    (m) => m[1],
  );

  if (keys.length === 0) {
    if (template.includes('${{')) {
      throw new ReviewSignalError(
        'UNRESOLVED_JOB_NAME',
        `Job \`${job.key}\` has name \`${template}\`, which contains a GitHub Actions ` +
          'expression this gate cannot resolve. Its check name is therefore unknown, and a ' +
          'lane whose expected name is unknown cannot be checked for presence. Either give ' +
          'the job a literal name or teach this function that expression.',
      );
    }
    return { template, names: [template] };
  }

  let combos = [template];
  for (const key of keys) {
    const values = job.matrix[key];
    if (!values || values.length === 0) {
      throw new ReviewSignalError(
        'UNRESOLVED_JOB_NAME',
        `Job \`${job.key}\` names \`matrix.${key}\` in its check name but no inline ` +
          `\`${key}: [...]\` list was found under \`strategy.matrix\`. The set of check ` +
          'names it publishes is unknown; refusing to guess.',
      );
    }
    combos = combos.flatMap((c) =>
      values.map((v) =>
        c.replaceAll(new RegExp(`\\$\\{\\{\\s*matrix\\.${key}\\s*\\}\\}`, 'g'), v),
      ),
    );
  }
  for (const c of combos) {
    if (c.includes('${{')) {
      throw new ReviewSignalError(
        'UNRESOLVED_JOB_NAME',
        `Job \`${job.key}\` still carries an unresolved expression after matrix expansion: ` +
          `\`${c}\`.`,
      );
    }
  }
  return { template, names: combos };
}

/**
 * The check-run names a fired run of this workflow is expected to publish.
 *
 * A job with no `name:` publishes under its key; a job with a matrix publishes
 * one check per combination. Path filters and `if:` conditions do NOT remove a
 * job from this set: GitHub publishes a skipped job as a check run with
 * conclusion `skipped`, so PRESENCE is exactly the "did the workflow fire"
 * question, independent of what any filter decided. Verified against PR #3305's
 * rollup, which carries `Docs checks (docs-only PRs)` at `SKIPPED`.
 *
 * THAT PREMISE HAS ONE EXCEPTION, AND THE EVIDENCE ABOVE COULD NOT SHOW IT.
 * `Docs checks (docs-only PRs)` is a PLAIN job, so its skipped check run carries
 * the same name a run one would. A job skipped by `if:` BEFORE its matrix
 * expands publishes ONE check run under the UNEXPANDED template, verbatim
 * braces and all. Measured on PR #3581, a `.coderabbit.yaml`-only change, whose
 * rollup carries:
 *
 *   Viewer tests (shard ${{ matrix.shard }})   COMPLETED/SKIPPED
 *
 * and no `Viewer tests (shard 0..3)` at all. So the four names this function
 * derives are unsatisfiable on any PR that touches neither `frontend` nor
 * `rust` paths, and the gate called that MISSING_LANES with a remedy -- "re-run
 * the workflow" -- that cannot work, because nothing failed to spawn.
 *
 * `matrixSkipAliases` below carries the mapping needed to close that, and
 * `missingLanes` accepts it. This function's own output is unchanged: the four
 * expansions are still what a job that DOES run must publish.
 *
 * THE HOLE THIS LEAVES, STATED. A wholesale skip is accepted without judging
 * WHY the job was skipped, because nothing in the rollup says why. `if:` is one
 * reason; an unsatisfied `needs:` is another, so a failed `build` also skips
 * `viewer-tests` before expansion and its four shards then read present.
 *
 * MEASURED, not assumed. With every lane present, `Build packages + WASM` at
 * `failure` and the viewer template at `skipped`, this gate exits 0 and prints
 * "All 16 required lane(s) ... are present": it does NOT read lane state for the
 * presence verdict, so a failed dependency is simply present. What keeps such a
 * PR red is BRANCH PROTECTION -- `Build + WASM + Rust + Node` is a required
 * check in main's ruleset -- and not anything this gate does. An earlier draft
 * of this paragraph credited that protection to the rollup reading here; it was
 * wrong, and reproducing it is what showed it. The skip is printed by name
 * either way, rather than absorbed into a tick.
 *
 * @param {string} text - workflow file contents.
 * @param {{ exclude?: Iterable<string> }} [opts] - job KEYS to leave out.
 * @returns {string[]} sorted check names.
 */
export function expandJobNames(text, opts = {}) {
  const exclude = new Set(opts.exclude ?? []);
  const names = new Set();

  for (const job of parseWorkflowJobs(text)) {
    if (exclude.has(job.key)) continue;
    for (const n of jobCheckNames(job).names) names.add(n);
  }

  if (names.size === 0) {
    throw new ReviewSignalError(
      'EMPTY_REQUIRED_SET',
      'The required lane set derived from the workflow is empty. A presence check against an ' +
        'empty set passes over every possible rollup, which is the vacuity this gate exists to ' +
        'reject.',
    );
  }
  return [...names].sort();
}

/**
 * Expanded check name -> the unexpanded template its job publishes when the
 * WHOLE job is skipped before the matrix expands.
 *
 * Only matrix jobs appear here. A plain job's skipped check run already carries
 * the name `expandJobNames` derives, so it needs no alias and gets none: adding
 * one would let a plain lane be satisfied by something other than itself.
 *
 * @param {string} text - workflow file contents.
 * @param {{ exclude?: Iterable<string> }} [opts] - job KEYS to leave out.
 * @returns {Map<string, string>}
 */
export function matrixSkipAliases(text, opts = {}) {
  const exclude = new Set(opts.exclude ?? []);
  const aliases = new Map();
  for (const job of parseWorkflowJobs(text)) {
    if (exclude.has(job.key)) continue;
    const { template, names } = jobCheckNames(job);
    if (names.length === 1 && names[0] === template) continue; // not a matrix job
    for (const n of names) aliases.set(n, template);
  }
  return aliases;
}

// -------------------------------------------------- workflow trigger parsing

/**
 * Which base-branch filter keys, if any, sit on a workflow's `pull_request`
 * trigger -- `branches`, `branches-ignore`, or neither. Located structurally,
 * by indentation depth, rather than matched against one hard-coded spelling
 * of the value.
 *
 * #3433 caught the previous version of this check reading `branches: [main]`
 * (a flow sequence on one line) but not the equivalent block form:
 *
 *   branches:
 *     - main
 *
 * GitHub Actions treats both identically, so a regex that only recognises one
 * spelling can be defeated just by reformatting. This function never inspects
 * the VALUE of `branches` / `branches-ignore` at all, so every spelling GitHub
 * Actions accepts for it -- flow sequence, block sequence, a single
 * unbracketed scalar, a quoted string, an alias -- is covered the same way:
 * by finding the KEY at the right nesting depth under `on.pull_request` and
 * not caring what comes after its colon.
 *
 * This is not a general YAML parser -- deliberately: the workflow that runs
 * this gate's own tests (`pr-review-signal.yml`) has NO `pnpm install` step,
 * on purpose, so that a gate whose job is to notice when other jobs did not
 * run depends on as little as possible. A `js-yaml` version of this function
 * shipped once and broke exactly that job (`ERR_MODULE_NOT_FOUND` -- no
 * install means no third-party import resolves). Node builtins only.
 *
 * @param {string} workflowYaml - a workflow file's full text.
 * @returns {string[]} - `[]`, `['branches']`, `['branches-ignore']`, or (an
 *   invalid but not this function's place to reject) both.
 */
export function pullRequestBranchFilterKeys(workflowYaml) {
  const lines = workflowYaml.split(/\r?\n/);
  const indentOf = (line) => /^[ ]*/.exec(line)[0].length;
  const isBlankOrComment = (line) => {
    const trimmed = line.trim();
    return trimmed === '' || trimmed.startsWith('#');
  };

  // The top-level `on:` key -- column 0, so no leading whitespace.
  const onIdx = lines.findIndex((line) => /^(?:on|'on'|"on"):/.test(line));
  if (onIdx === -1) return [];

  // Its block runs until the next column-0 key (a sibling of `on:`), or EOF.
  let onEnd = lines.length;
  for (let i = onIdx + 1; i < lines.length; i++) {
    if (isBlankOrComment(lines[i])) continue;
    if (indentOf(lines[i]) === 0) {
      onEnd = i;
      break;
    }
  }

  // `pull_request:` somewhere inside the `on:` block.
  let pullRequestIdx = -1;
  let pullRequestIndent = -1;
  for (let i = onIdx + 1; i < onEnd; i++) {
    if (isBlankOrComment(lines[i])) continue;
    const match = /^([ ]*)pull_request:/.exec(lines[i]);
    if (match) {
      pullRequestIdx = i;
      pullRequestIndent = match[1].length;
      break;
    }
  }
  if (pullRequestIdx === -1) return [];

  // Its body: every following line indented deeper than it, until one that
  // is not (a sibling of `pull_request:`, e.g. `push:`), or the end of the
  // `on:` block.
  let bodyEnd = onEnd;
  for (let i = pullRequestIdx + 1; i < onEnd; i++) {
    if (isBlankOrComment(lines[i])) continue;
    if (indentOf(lines[i]) <= pullRequestIndent) {
      bodyEnd = i;
      break;
    }
  }

  // Direct children of `pull_request:` all share ONE indentation depth --
  // the first body line's. Anything deeper belongs to a key's own value (a
  // block sequence item, a nested flow collection continued on its own
  // line, ...), not to a sibling key, so it is never mistaken for one.
  let childIndent = -1;
  const keys = [];
  for (let i = pullRequestIdx + 1; i < bodyEnd; i++) {
    if (isBlankOrComment(lines[i])) continue;
    const indent = indentOf(lines[i]);
    if (childIndent === -1) childIndent = indent;
    if (indent !== childIndent) continue;
    const match = /^[ ]*([A-Za-z0-9_-]+):/.exec(lines[i]);
    if (match) keys.push(match[1]);
  }

  return ['branches', 'branches-ignore'].filter((key) => keys.includes(key));
}
