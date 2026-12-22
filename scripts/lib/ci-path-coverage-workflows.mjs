/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { unionFilters } from './changes-filters.mjs';
import { gatingFilters, matchesAny, splitJobs, workflowPathRegExp } from './ci-path-coverage.mjs';
import { jobBlockers } from './workflow-job-condition.mjs';
import { parseWorkflowPrPaths } from './workflow-pr-paths.mjs';

// Check dedicated jobs in their enabled configuration. Ordinary jobs get no opt-in assumptions.
function optIn(site) {
  if (site === 'claude-review.yml:review') return "vars.CLAUDE_REVIEW_ENABLED == 'true'";
  if (site === 'test.yml:viewer-tests-selected') return "vars.CI_PR_VIEWER_SELECT == 'shadow'";
  if (site === 'test.yml:viewer-e2e-selected') return "vars.CI_PR_E2E_SELECT == 'shadow'";
  if (['benchmark.yml:benchmark', 'xmatch-fixture.yml:content-matching-fixture'].includes(site)) return "contains(github.event.pull_request.labels.*.name, 'ci:benchmark')";
  if (/^geometry-platform\.yml:(native-adapter|na-(native|emscripten|wasm|viewer|browser|cli-parity))$/.test(site)) return "contains(github.event.pull_request.labels.*.name, 'ci:native-adapter')";
}

export function discoverWorkflowGates({ root, workflowDir, filterWorkflow, filters }) {
  let workflowFiles;
  try {
    workflowFiles = readdirSync(join(root, workflowDir))
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .sort();
  } catch (err) {
    console.error(`❌ check-ci-path-coverage: cannot read ${workflowDir} -- ${err.message}`);
    process.exit(1);
  }
  if (workflowFiles.length === 0) {
    console.error(`❌ check-ci-path-coverage: no workflow files under ${workflowDir}.`);
    process.exit(1);
  }

  const gates = new Map();
  const exclusionEntries = [];
  const allFilters = new Map();
  const prTriggers = [];
  let jobCount = 0;

  const blockerPriority = (r) => (r.excluded?.length ? 3 : !r.names?.length || r.id !== r.site.split(':')[1] ? 2 : 1);

  function recordGate(gate, blocker, site, optional) {
    const prev = gates.get(gate);
    if (!prev || (prev.optional && !optional)) return gates.set(gate, { blocker, optional, sites: [site] });
    if (optional && !prev.optional) return;
    prev.sites.push(site);
    const prior = prev.blocker;
    prev.blocker = prior && blocker ? (path, extra, started) => {
      const first = prior(path, extra, started);
      if (!first) return null;
      const next = blocker(path, extra, started);
      if (!next) return null;
      return blockerPriority(next) > blockerPriority(first) ? next : first;
    } : null;
  }

  for (const file of workflowFiles) {
    const rel = `${workflowDir}/${file}`;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch (err) {
      console.error(`❌ check-ci-path-coverage: cannot read ${rel} -- ${err.message}`);
      process.exit(1);
    }

    let triggersOnPr, pathsIgnore, prPaths, jobs, matches;
    const invocations = [];
    let localExclusions;
    try {
      ({ triggersOnPr, paths: prPaths, pathsIgnore } = parseWorkflowPrPaths(text));
      if (!triggersOnPr) continue; // release/cron-only workflows gate nothing on a PR
      if (pathsIgnore !== null) throw new Error('on.pull_request.paths-ignore is not supported by this audit (paths: null would credit the ignored paths)');
      jobs = splitJobs(text).map(job => ({ ...job, optIn: optIn(`${file}:${job.id}`) }));
      for (const job of jobs) {
        // Only this literal printf/sort wrapper preserves its arguments as filenames (a shard runner picks a subset).
        const commands = job.text.replace(/\\\r?\n/g, ' ').replace(
          /\bnode[ \t]+(?:--test[ \t]+(?:--test-reporter[\w-]*=\S+[ \t]+)*|scripts\/ci-scripts-test-shards\.mjs[ \t]+(?:--(?:test-reporter(?:-destination)?|shard|of)=\S+[ \t]+)*)\$\([ \t]*printf[ \t]+'%s\\n'[ \t]+((?:scripts\/[\w./*-]+\.test\.mjs[ \t]+)+)\|[ \t]*(?:LC_ALL=C[ \t]+)?sort[ \t]+-u[ \t]*\)/g, (_, args) => `node --test ${args}`);
        const scripts = [];
        for (const m of commands.matchAll(/\bnode\s+(?:--test\s+(?:--test-reporter[\w-]*=\S+\s+)*)?((?:scripts\/[\w./-]+\.mjs\s*)+)/g)) {
          for (const script of m[1].trim().split(/\s+/)) scripts.push(script);
        }
        if (scripts.length > 0) invocations.push({ job, scripts });
      }
      if (invocations.length > 0) {
        const localFilters = rel === filterWorkflow
          ? filters
          : jobs.some(j => j.id === 'changes' && /dorny\/paths-filter@/i.test(j.text))
            ? unionFilters(text)
            : new Map();
        allFilters.set(rel, localFilters);
        const hits = new Map();
        matches = (path, name) => {
          const key = name + '\0' + path;
          if (!hits.has(key)) hits.set(key, matchesAny(path, localFilters.get(name)));
          return hits.get(key);
        };
        localExclusions = new Set();
        const blockers = jobBlockers(jobs, parse(text).jobs, localFilters, gatingFilters, localExclusions);
        for (const { job } of invocations) {
          const blocked = blockers(job.id);
          if (blocked) job.blocked = blocked;
        }
        for (const name of localExclusions) exclusionEntries.push({ workflow: rel, name, globs: localFilters.get(name) });
      }
    } catch (err) {
      console.error(`❌ check-ci-path-coverage: cannot read the triggers of ${rel} -- ${err.message}`);
      process.exit(1);
    }

    if (jobs.length === 0) {
      console.error(`❌ check-ci-path-coverage: ${rel} triggers on PRs but parsed to zero jobs.`);
      process.exit(1);
    }
    jobCount += jobs.length;

    const triggerId = prPaths === null ? null : prTriggers.push(prPaths) - 1;
    for (const { job, scripts } of invocations) {
      const site = `${rel}:${job.id}`;
      const blocker = prPaths === null && !job.blocked ? null : (path, extra, started) => {
        if (triggerId !== null && !matchesAny(path, prPaths, workflowPathRegExp) && !started.has(triggerId)) {
          return { site, id: job.id, names: ['on.pull_request.paths'] };
        }
        const reason = job.blocked?.(name => extra.has(`${rel}\0${name}`) || matches(path, name));
        if (!reason) return null;
        if (!extra.size && reason.id === job.id && reason.names?.length && reason.names.some(n => matches(path, n))) {
          const excluded = [...localExclusions].filter(n => matches(path, n));
          return excluded.length ? { site, ...reason, excluded } : { site, id: reason.id, names: null };
        }
        return { site, ...reason };
      };
      for (const script of scripts) recordGate(script, blocker, site, Boolean(job.optIn));
    }
  }

  if (jobCount === 0) {
    console.error('❌ check-ci-path-coverage: no PR-triggered jobs found in any workflow.');
    process.exit(1);
  }
  if (gates.size === 0) {
    console.error(
      '❌ check-ci-path-coverage: no `node scripts/*.mjs` gates found in any workflow. ' +
        'Either the workflows stopped running gate scripts, or the step-parsing regex no longer matches them.',
    );
    process.exit(1);
  }

  return { gates, exclusionEntries, allFilters, prTriggers, jobCount };
}
