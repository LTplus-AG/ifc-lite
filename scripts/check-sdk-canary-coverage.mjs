#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ratchet: the path filters that gate test.yml's `sdk-canary` lane must cover
 * every workspace package that lane runs.
 *
 * THE DEFECT (#3452). The canary runs the CLI and the extensions SDK, built
 * with the FULL transitive workspace-dependency closure of both (turbo's
 * `build` depends on `^build`). The trigger once named only
 * `packages/extensions/**` and `packages/cli/**`: two of about thirty packages
 * the canaries actually run. A PR touching any other package in the closure
 * (`parser`, `sdk`, `wasm`, ...) triggered no run at all: not a failure, no row,
 * indistinguishable from a pass to anyone reading the check list.
 *
 * `scripts/check-ci-path-coverage.mjs` cannot see this class: it follows path
 * literals in gate scripts, and this lane's input is a package graph, not a
 * path. This gate exists to cover exactly that blind spot.
 *
 * WHAT THIS DOES. Takes the packages the lane runs (`SDK_CANARY_PACKAGES` in
 * ci-run-sdk-canaries.mjs), walks the REAL `dependencies` + `devDependencies`
 * workspace graph (both -- turbo's package graph does not distinguish them) to
 * the full transitive closure, and checks every package's directory against the
 * filters the lane's `if:` names. Anything uncovered is a NAMED violation.
 * The workflow's own `on.pull_request` trigger is checked first: a `paths:`
 * that misses a closure package, or a `paths-ignore:` that matches one, means
 * Test never starts for that PR, whatever the job filter says.
 * While the lane is gated on `frontend` (which carries `packages/**`) this
 * always passes; it fires again if the lane gets a narrower filter.
 *
 * FAILS CLOSED. A missing workflow or lane, an unparseable filter block, a
 * filter the lane names that does not exist, a closure package with no
 * `packages/<dir>` on disk, or a dependency name the workspace scan never saw --
 * each is a NAMED failure, never a silent pass.
 *
 * Run via `node scripts/check-sdk-canary-coverage.mjs` (CI Node tests job).
 * `--root <dir>` points it at a mutated copy of the tree and `--targets a,b`
 * replaces the package list; that is how `check-sdk-canary-coverage.test.mjs`
 * proves it fires.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parse } from 'yaml';
import { checkedCondition, PathConditionError, referencedFilters, globToRegExp, splitJobs, workflowPathRegExp } from './lib/ci-path-coverage.mjs';
import { changesFilters } from './lib/changes-filters.mjs';
import { parseWorkflowPrPaths } from './lib/workflow-pr-paths.mjs';
import { jobCondition, ordinaryPrControl, prOutput, splitOperator, ungroup } from './lib/workflow-job-condition.mjs';
import { listWorkspacePackages } from './lib/list-workspace-packages.mjs';
import { SDK_CANARY_PACKAGES } from './ci-run-sdk-canaries.mjs';

// Strict: a flag with no value or an unknown flag throws instead of falling back.
const { values: args } = parseArgs({ options: { root: { type: 'string' }, targets: { type: 'string' } } });
const ROOT = args.root || join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = args.targets?.split(',').filter(Boolean) ?? SDK_CANARY_PACKAGES;

const WORKFLOW = '.github/workflows/test.yml';
const JOB = 'sdk-canary';
const abs = (p) => join(ROOT, p);

/**
 * Can an ignore glob match any file under `<rel>/`? Compared on the glob's
 * literal prefix (up to the first wildcard), so `packages/cli/src/**` counts
 * for `packages/cli`, and so does a wildcard that starts above it (a bare `*.md`
 * reaches every directory).
 * Over-reporting is the safe side: a src-only PR that never starts Test is a hole.
 */
function ignoreReaches(glob, rel) {
  // Quantified segments can match a differently spelled package directory.
  if (/[?+]/.test(glob)) {
    const segments = glob.split('/');
    for (const part of rel.split('/')) {
      const segment = segments.shift();
      if (!segment) return false;
      if (segment.includes('**')) return true;
      if (!workflowPathRegExp(segment).test(part)) return false;
    }
    return segments.length > 0;
  }
  const literal = glob.split(/[*?[{]/)[0];
  return literal.startsWith(`${rel}/`) || `${rel}/`.startsWith(literal);
}

// A suffix of whole wildcard segments covers either one file depth or every
// depth from a minimum onward. Prove the finite gap before the recursive tail
// is covered too, without probing synthetic filenames (#13321).
function globDepths(rel, glob, compile = globToRegExp) {
  const workflow = compile === workflowPathRegExp;
  // A lane ? consumes one character. With a star it covers any nonempty name.
  const wholeName = (segment) => segment === '*' || (!workflow && (segment === '?*' || segment === '*?'));
  const parts = rel.split('/');
  // Only GitHub lets a globstar attached to a name absorb the following slash.
  // Matching the directory boundary proves that every suffix can be appended.
  if (workflow && glob.endsWith('**') && !glob.endsWith('/**') && compile(glob).test(`${rel}/`)) {
    return { depths: new Set(), recursiveFrom: 1 };
  }
  const segments = glob.split('/');
  const recursive = segments.at(-1) === '**';
  // A trailing /** needs a descendant file. In **/* the final * is the file.
  let required = recursive ? 1 : 0;
  let unbounded = false;
  while (wholeName(segments.at(-1)) || segments.at(-1) === '**') {
    if (segments.pop() === '**') unbounded = true;
    else required++;
  }
  const depths = new Set();
  let recursiveFrom = Infinity;
  if (!required) return { depths, recursiveFrom };
  const prefix = segments.length ? compile(segments.join('/')) : null;
  for (let i = 0; i <= parts.length; i++) {
    if (prefix ? !prefix.test(parts.slice(0, i).join('/')) : i !== 0) continue;
    const depth = required - (parts.length - i);
    if (unbounded) recursiveFrom = Math.min(recursiveFrom, Math.max(1, depth));
    else if (depth > 0) depths.add(depth);
  }
  return { depths, recursiveFrom };
}

function intersectDepths(rel, globs, compile = globToRegExp) {
  if (globs.length === 0) return { depths: new Set(), recursiveFrom: Infinity };
  const sets = globs.map((glob) => globDepths(rel, glob, compile));
  const recursiveFrom = Math.max(...sets.map((s) => s.recursiveFrom));
  const covers = (s, d) => d >= s.recursiveFrom || s.depths.has(d);
  const candidates = Number.isFinite(recursiveFrom)
    ? Array.from({ length: Math.max(0, recursiveFrom - 1) }, (_, idx) => idx + 1)
    : [...sets.find((s) => !Number.isFinite(s.recursiveFrom)).depths];
  return { depths: new Set(candidates.filter((d) => sets.every((s) => covers(s, d)))), recursiveFrom };
}

function unionCoversAll(sets) {
  const recursiveFrom = Math.min(...sets.map((s) => s.recursiveFrom));
  if (!Number.isFinite(recursiveFrom)) return false;
  for (let depth = 1; depth < recursiveFrom; depth++) {
    if (!sets.some((s) => depth >= s.recursiveFrom || s.depths.has(depth))) return false;
  }
  return true;
}

function coversSubtree(rel, globs, compile = globToRegExp) {
  return unionCoversAll(globs.map((glob) => globDepths(rel, glob, compile)));
}

function workflowPatternRemedy(pattern, error) {
  const group = pattern.match(/\[[^\]]+\]/)?.[0];
  const reason = group ? `Unsupported character class ${group}.` : error.message;
  // Only a singleton literal can lose its brackets without changing the match.
  if (/^[\w./*-]*\[[A-Za-z0-9]\][+?]?[\w./*-]*$/.test(pattern)) {
    const equivalent = pattern.replace(group, group[1]);
    return `${reason} Use ${JSON.stringify(equivalent)} to match the same paths.`;
  }
  return `${reason} Rewrite with supported patterns that match exactly the same paths.`;
}

function lanePaths(name, jobs, filters) {
  const paths = prOutput(jobs.changes.outputs[name]) === 'true' ? ['**'] : filters.get(name);

  // Even a file-specific exclusion can remove a required input under every.
  for (const path of paths) {
    try {
      globToRegExp(path);
    } catch (err) {
      fail(`${WORKFLOW} filter ${name} cannot check ${JSON.stringify(path)}. ${err.message} Use supported positive patterns covering the entire package.`);
    }
  }
  return paths;
}

// Dependencies must run on the same package edits, even when the canary
// never reads their result. Each AND clause must cover every package; a
// parenthesized OR of positive path filters may cover them together.
function checkPrerequisites(jobs, filters, members, every) {
  const seen = new Set();
  const pending = [{ id: JOB, from: null }];
  while (pending.length) {
    const { id, from } = pending.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const job = jobs[id];
    if (!job) {
      fail(from
        ? `${from}'s needs references missing job ${id}. Correct ${from}'s needs entry or restore job ${id}.`
        : `${WORKFLOW} has no ${id} job. Restore job ${id} or update check-sdk-canary-coverage.mjs.`);
    }
    pending.push(...[job.needs ?? []].flat().map((dep) => ({ id: dep, from: id })));
    if (job.if === undefined) continue;
    const expression = String(job.if).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim();
    if (/^(?:false|0|null|''|!\s*true)$/i.test(expression)) fail(`Job ${id} is disabled. Remove its if or enable it on pull requests.`);

    const cond = checkedCondition(expression, id, filters, jobs);
    const unsupported = () => fail(
      `Cannot prove path coverage of prerequisite ${id}: ${cond}. ` +
      "Use positive comparisons like needs.changes.outputs.<filter> == 'true', join clauses with && and group || alternatives in parentheses.",
    );
    for (const clause of splitOperator(ungroup(cond), '&&').map(ungroup)) {
      const filtered = referencedFilters(clause, filters).length > 0;
      if (id === JOB && filtered) continue; // Checked by the stricter canary rule below.
      if (!filtered) {
        const guaranteed = splitOperator(clause, '||').some(part => {
          const term = ungroup(part);
          if (term === 'true' || term === 'success()' || term === 'always()') return true;
          if (id === JOB && term === "github.event.pull_request.head.ref != 'changeset-release/main'") return true;
          const literal = term.match(/^needs\.changes\.outputs\.([\w-]+)\s*(?:==|!=)\s*'[^']*'$/);
          // checkedCondition already verified the polarity of literal outputs.
          if (literal && prOutput(jobs.changes.outputs[literal[1]]) !== undefined) return true;
          const event = term.match(/^github\.event_name\s*(==|!=)\s*'([^']+)'$/);
          if (event) return (event[1] === '==') === (event[2].toLowerCase() === 'pull_request');
          const control = term.match(/^needs\.changes\.outputs\.([\w-]+)\s*!=\s*'true'$/);
          if (control) return ordinaryPrControl(control[1], jobs.changes.outputs[control[1]], jobs.changes.steps);
          return /^needs\.[\w-]+\.result\s*==\s*'success'$/.test(term);
        });
        if (!guaranteed) unsupported();
        continue;
      }
      const alternatives = splitOperator(clause, '||').map(term => {
        const name = term.trim().match(/^needs\.changes\.outputs\.([\w-]+)\s*==\s*'true'$/)?.[1];
        if (!filters.has(name)) unsupported();
        return lanePaths(name, jobs, filters);
      });
      for (const { rel, name } of members) {
        const covered = every
          ? unionCoversAll(alternatives.map((paths) => intersectDepths(rel, paths)))
          : coversSubtree(rel, alternatives.flat());
        if (!covered) {
          fail(`${JOB} prerequisite ${id} can skip changes to ${name} (${rel}/**). ` +
            `Widen the ${id} job's path filter to cover ${rel}/** or relax its if condition.`);
        }
      }
    }
  }
}

class CheckFailure extends Error {}
function fail(message) {
  throw new CheckFailure(message);
}

function main() {
  let text;
  try {
    text = readFileSync(abs(WORKFLOW), 'utf8');
  } catch (err) {
    fail(`cannot read ${WORKFLOW}: ${err.code || err.message}.`);
  }
  if (TARGETS.length === 0) fail('no canary packages to check. Refusing to check coverage of an empty target set as if it were correct.');

  // The real workspace dependency graph: every packages/* package, keyed
  //    by its package.json `name`, with the union of its `dependencies` and
  //    `devDependencies` that use the `workspace:` protocol.
  const { packages } = listWorkspacePackages(ROOT, fail, ['packages']);
  const byName = new Map();
  for (const pkg of packages) {
    const name = pkg.pkgJson?.name;
    if (typeof name !== 'string' || name === '') {
      fail(`${pkg.dir}/package.json has no string "name" -- cannot key the dependency graph.`);
    }
    const deps = { ...pkg.pkgJson.dependencies, ...pkg.pkgJson.devDependencies };
    const workspaceDeps = Object.entries(deps)
      .filter(([, spec]) => typeof spec === 'string' && spec.startsWith('workspace:'))
      .map(([dep]) => dep);
    byName.set(name, { rel: pkg.rel, workspaceDeps });
  }

  // BFS the transitive closure from every build target.
  const closure = new Set();
  const queue = [...TARGETS];
  while (queue.length > 0) {
    const name = queue.pop();
    if (closure.has(name)) continue;
    closure.add(name);
    const info = byName.get(name);
    if (!info) {
      fail(
        `${WORKFLOW}:${JOB} runs "${name}", which is not a package name found under packages/*. ` +
          'Either the workspace moved it or this gate\'s package scan is stale -- either way ' +
          'the closure below would be short, not empty, so refusing rather than proceeding.',
      );
    }
    for (const dep of info.workspaceDeps) queue.push(dep);
  }

  // Every closure package with its directory, sorted, for both checks below.
  const members = [...closure].sort().map((name) => ({ name, rel: byName.get(name).rel }));

  // The workflow trigger: if Test never starts for a PR, no lane runs.
  let trigger;
  try {
    trigger = parseWorkflowPrPaths(text);
  } catch (err) {
    fail(`cannot read the pull_request trigger of ${WORKFLOW}: ${err.message}`);
  }
  if (!trigger.triggersOnPr) fail(`${WORKFLOW} has no pull_request trigger, so the \`${JOB}\` lane never runs on a PR.`);
  for (const [field, patterns] of [['paths', trigger.paths], ['paths-ignore', trigger.pathsIgnore]]) {
    for (const pattern of patterns ?? []) {
      try {
        workflowPathRegExp(pattern);
      } catch (err) {
        fail(`${WORKFLOW} on.pull_request.${field} cannot check ${JSON.stringify(pattern)}. ${workflowPatternRemedy(pattern, err)}`);
      }
    }
  }
  const blocked = members.filter(
    ({ rel }) => (trigger.paths && !coversSubtree(rel, trigger.paths, workflowPathRegExp)) || trigger.pathsIgnore?.some((glob) => ignoreReaches(glob, rel)),
  );
  if (blocked.length > 0) {
    fail(
      `${WORKFLOW}'s on.pull_request paths/paths-ignore keep Test from starting for ` +
        `${blocked.map((m) => `${m.name} (${m.rel}/**)`).join(', ')}, ` +
        `which the \`${JOB}\` lane runs. Widen the trigger or drop the ignore.`,
    );
  }

  // The lane: the union of the `changes` filters the lane's `if:` names.
  //    A lane with no filter in its `if:` runs on every path, so nothing can be
  //    uncovered -- the same convention check-ci-path-coverage uses.
  const job = splitJobs(text).find((j) => j.id === JOB);
  if (!job) fail(`${WORKFLOW} has no \`${JOB}\` job. This gate reads that job by name; if it moved, move it here too.`);
  let filters, every;
  try {
    ({ filters, every } = changesFilters(text));
  } catch (err) {
    fail(`cannot read the path filters of ${WORKFLOW}: ${err.message}`);
  }
  // The lane's if: must be a flat `&&` chain of `<context> ==|!= '<literal>'`
  // comparisons with exactly one filter term, `needs.changes.outputs.<f> == 'true'`.
  // Allowlisted by construction: a negation, `||`, parens, fromJSON(...), a
  // second filter or a negated filter all fail, rather than one regex each.
  const jobs = parse(text).jobs;
  const cond = checkedCondition(jobCondition(job.text, JOB) ?? '', JOB, filters, jobs, false);
  checkPrerequisites(jobs, filters, members, every);
  const mentioned = referencedFilters(cond, filters);
  if (mentioned.length === 0) {
    console.log(`✅ check-sdk-canary-coverage: ${WORKFLOW}:${JOB} is not path-filtered -- every path reaches it.`);
    return;
  }
  const atoms = splitOperator(cond, '&&').map((c) => c.trim().match(/^([A-Za-z_][\w.-]*)\s*(==|!=)\s*'([^']*)'$/));
  const filterAtoms = atoms.filter((a) => a && a[1].startsWith('needs.changes.outputs.') && filters.has(a[1].slice('needs.changes.outputs.'.length)));
  const gate = filterAtoms[0];
  if (atoms.some((a) => !a) || filterAtoms.length !== 1 || filterAtoms.length !== mentioned.length || gate[2] !== '==' || gate[3] !== 'true') {
    fail(`${WORKFLOW}:${JOB}'s if: must be a flat && chain of simple comparisons with exactly one filter term, \`needs.changes.outputs.<filter> == 'true'\`; got: ${cond}`);
  }
  const gating = [gate[1].slice('needs.changes.outputs.'.length)];
  const paths = lanePaths(gating[0], jobs, filters);
  const violations = members.filter(({ rel }) => every
    ? !paths.every((path) => coversSubtree(rel, [path]))
    : !coversSubtree(rel, paths));

  if (violations.length > 0) {
    console.error(
      `\n❌ check-sdk-canary-coverage: ${WORKFLOW}:${JOB} runs ${closure.size} package(s) ` +
        `(transitively, from ${TARGETS.join(', ')}) but its filters (${gating.join(', ')}) cover only ` +
        `${closure.size - violations.length} of them.\n`,
    );
    for (const v of violations) {
      console.error(`  • ${v.name} (${v.rel}/**) can break the canary without triggering it.`);
    }
    if (every) console.error('With predicate-quantifier: every, each pattern must cover every listed package. Widen each restrictive pattern.');
    else console.error(`\nAdd each missing directory to a filter that gates ${WORKFLOW}:${JOB}.\n`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `✅ check-sdk-canary-coverage: ${WORKFLOW}:${JOB}'s filters (${gating.join(', ')}) cover all ` +
      `${closure.size} package(s) transitively built from ${TARGETS.join(', ')}.`,
  );
}

try {
  main();
} catch (err) {
  if (err instanceof CheckFailure || err instanceof PathConditionError) {
    console.error(`❌ check-sdk-canary-coverage: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
