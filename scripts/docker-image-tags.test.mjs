/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which tags docker.yml publishes for each way it can start.
 *
 * `latest` is the tag the docs and `create-ifc-lite` recommend, so it may only
 * follow the newest server-bin release. The test runs the workflow's own shell
 * steps against a real git remote, then applies the `tags:` rules the way
 * docker/metadata-action v6 does (its `procMatch`, `procRaw`, `procSha` and
 * `procRefPr`), and compares the resulting tag set.
 *
 * Run: node --test scripts/docker-image-tags.test.mjs
 */

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = parse(readFileSync(join(ROOT, '.github/workflows/docker.yml'), 'utf8'));
const CONCURRENCY = WORKFLOW.concurrency;
const JOB = WORKFLOW.jobs.docker;
const stepIndex = (id) => JOB.steps.findIndex((step) => step.id === id);
const stepById = (id) => JOB.steps.find((step) => step.id === id);
const PUSH = JOB.steps.find((step) => step.with?.push !== undefined);

const TMP = mkdtempSync(join(tmpdir(), 'docker-image-tags-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

/** Evaluate the operators and functions docker.yml uses in a GitHub expression. */
function evaluate(body, context) {
  const code = body.replace(/\.([A-Za-z_][\w-]*)/g, '?.["$1"]').replace(/([^!=])==([^=])/g, '$1===$2').replace(/!=([^=])/g, '!==$1');
  const scope = {
    startsWith: (text, prefix) => String(text ?? '').startsWith(prefix),
    format: (text, ...values) => values.reduce((out, value, i) => out.replaceAll(`{${i}}`, String(value)), text),
    ...context,
  };
  return Function(...Object.keys(scope), `return (${code});`)(...Object.values(scope));
}

const render = (text, context) => String(text).replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body) => String(evaluate(body, context) ?? ''));
const holds = (condition, context) => condition === undefined || Boolean(evaluate(String(condition), context));

// ---------------------------------------------------------------- a real remote

const REMOTE = join(TMP, 'remote');
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: REMOTE, encoding: 'utf8' }).trim();
execFileSync('git', ['init', '-q', '-b', 'main', REMOTE]);
const COMMITS = {};
// 6.10.0 is newer than 6.9.0 only when versions are compared as numbers.
for (const tag of ['v1.22.1', 'server-v6.9.0', 'server-v6.10.0', 'server-v7.0.0-rc.1', 'v41.0.0', 'main']) {
  git('commit', '-q', '--allow-empty', '-m', tag);
  if (tag !== 'main') git('tag', tag);
  COMMITS[tag] = git('rev-parse', '--short=7', 'HEAD');
}

/** Run one of the workflow's shell steps in a checkout of `ref`; returns its outputs. */
function runStep(step, ref, context) {
  const checkout = mkdtempSync(join(TMP, 'checkout-'));
  execFileSync('git', ['clone', '-q', REMOTE, checkout]);
  execFileSync('git', ['-c', 'advice.detachedHead=false', 'checkout', '-q', ref], { cwd: checkout });
  const output = join(checkout, 'github-output');
  writeFileSync(output, '');
  const env = { ...process.env, GITHUB_OUTPUT: output };
  for (const [name, value] of Object.entries(step.env ?? {})) env[name] = render(value, context);
  const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], { cwd: checkout, env, encoding: 'utf8' });
  assert.equal(run.status, 0, `${step.id}: ${run.stdout}${run.stderr}`);
  return Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2)));
}

// ---------------------------------------------------------------- metadata-action

const inputLines = (text, context) => render(text, context).split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));

/** The tag set metadata-action v6 produces from the rendered `with:` block. */
function metadataTags(inputs, context) {
  const { github } = context;
  const flavor = Object.fromEntries(inputLines(inputs.flavor ?? '', context).map((line) => line.split('=')));
  const tags = new Set();
  let autoLatest;
  const produce = (tag, impliesLatest) => {
    tags.add(tag);
    autoLatest ??= impliesLatest;
  };
  for (const line of inputLines(inputs.tags, context)) {
    const attrs = Object.fromEntries(line.split(',').map((pair) => pair.split(/=(.*)/s).slice(0, 2)));
    const enable = (attrs.enable ?? 'true').replace('{{is_default_branch}}', String(github.ref === 'refs/heads/main'));
    if (enable !== 'true') continue;
    if (attrs.type === 'match') {
      const isTag = github.ref.startsWith('refs/tags/');
      const found = attrs.value || isTag ? new RegExp(attrs.pattern).exec(attrs.value || github.ref.slice('refs/tags/'.length)) : null;
      if (found) produce(found[Number(attrs.group)], true);
    } else if (attrs.type === 'raw') produce(attrs.value, false);
    else if (attrs.type === 'sha') produce(`${attrs.prefix ?? 'sha-'}${github.sha}`, false);
    else if (attrs.type === 'ref' && attrs.event === 'pr') {
      if (github.event_name === 'pull_request') produce(`pr-${github.event.number}`, false);
    } else assert.fail(`this test does not model the tag rule: ${line}`);
  }
  if (flavor.latest === 'true' || ((flavor.latest ?? 'auto') === 'auto' && autoLatest)) tags.add('latest');
  return [...tags].sort();
}

/** Everything one run of the job would publish. */
function workflowContext({ event, ref, releaseTag = '', payload = {}, commit }) {
  return {
    github: { workflow: WORKFLOW.name, event_name: event, ref, sha: commit, event: payload, repository: 'o/r', repository_owner: 'o', server_url: 'https://github.com' },
    inputs: { release_tag: releaseTag },
    env: { REGISTRY: 'ghcr.io', IMAGE_NAME: 'o/ifc-lite-server', CACHE_IMAGE: 'ghcr.io/o/ifc-lite-server' },
    steps: {},
  };
}

function concurrencyFor(options) {
  const context = workflowContext(options);
  return {
    group: render(CONCURRENCY.group, context),
    cancelInProgress: Boolean(evaluate(String(CONCURRENCY['cancel-in-progress']).replace(/^\$\{\{|\}\}$/g, ''), context)),
  };
}

function publish({ event, ref, releaseTag = '', payload = {}, commit, beforeReleaseCheck }) {
  const context = workflowContext({ event, ref, releaseTag, payload, commit });
  if (!holds(JOB.if, context)) return null;
  const checkout = releaseTag || ref.replace(/^refs\/(heads|tags)\//, '').replace(/^refs\/pull\/.*/, 'main');
  const sourceStep = stepById('source');
  context.steps.source = { outputs: sourceStep && holds(sourceStep.if, context) ? runStep(sourceStep, checkout, context) : {} };
  const tags = new Set(metadataTags(stepById('meta').with, context));
  const pushed = render(PUSH.with.push, context) === 'true';
  context.steps.build = { outputs: { digest: 'sha256:deadbeef' } };
  if (beforeReleaseCheck) beforeReleaseCheck();
  const releaseStep = stepById('release');
  context.steps.release = { outputs: releaseStep && holds(releaseStep.if, context) ? runStep(releaseStep, checkout, context) : {} };
  const promoteStep = stepById('tag-latest');
  if (pushed && promoteStep && holds(promoteStep.if, context)) tags.add('latest');
  return { tags: [...tags].sort(), pushed, cached: render(PUSH.with['cache-to'], context) !== '', platforms: render(PUSH.with.platforms, context) };
}

const release = (tag, beforeReleaseCheck) => publish({ event: 'release', ref: `refs/tags/${tag}`, payload: { release: { tag_name: tag } }, commit: COMMITS[tag], beforeReleaseCheck });
const dispatch = (releaseTag, ref = 'refs/heads/main') => publish({ event: 'workflow_dispatch', ref, releaseTag, commit: COMMITS.main });
const sorted = (...tags) => [...tags].sort();

// ---------------------------------------------------------------- the contract

test('a push to main moves `main` and the commit tag, never `latest`', () => {
  const run = publish({ event: 'push', ref: 'refs/heads/main', commit: COMMITS.main });
  assert.deepEqual(run.tags, sorted('main', COMMITS.main));
  assert.equal(run.pushed, true);
  assert.equal(run.platforms, 'linux/amd64');
});

test('the newest server-bin release moves `latest`, with both platforms', () => {
  const run = release('server-v6.10.0');
  assert.deepEqual(run.tags, sorted('6.10.0', 'latest', COMMITS['server-v6.10.0']));
  assert.equal(run.pushed, true);
  assert.equal(run.platforms, 'linux/amd64,linux/arm64');
});

test('a pre-release and a late release of an older version leave `latest` alone', () => {
  assert.deepEqual(release('server-v7.0.0-rc.1').tags, sorted('7.0.0-rc.1', COMMITS['server-v7.0.0-rc.1']));
  assert.deepEqual(release('server-v6.9.0').tags, sorted('6.9.0', COMMITS['server-v6.9.0']));
});

test('releases of other packages and the root release build no image', () => {
  assert.equal(release('v41.0.0'), null);
});

test('a manual run without a release tag publishes the build of its branch', () => {
  assert.deepEqual(dispatch('').tags, sorted('main', COMMITS.main));
  git('branch', '-f', 'topic', 'main');
  assert.deepEqual(dispatch('', 'refs/heads/topic').tags, [COMMITS.main]);
});

test('a manual rebuild of a release publishes that release and never `main`', () => {
  const newest = dispatch('server-v6.10.0');
  assert.deepEqual(newest.tags, sorted('6.10.0', 'latest', COMMITS['server-v6.10.0']));
  assert.equal(newest.platforms, 'linux/amd64,linux/arm64');
  assert.deepEqual(dispatch('server-v6.9.0').tags, sorted('6.9.0', COMMITS['server-v6.9.0']), 'an older release must not take `latest` back');
  assert.deepEqual(dispatch('v1.22.1').tags, sorted('1.22.1', COMMITS['v1.22.1']), 'nor a release from before the server-v tags');
});

test('a manual run given a branch instead of a release tag does not move `latest`', () => {
  assert.deepEqual(dispatch('main').tags, [COMMITS.main]);
});

test('a pull request builds the image and publishes neither tags nor cache', () => {
  const run = publish({ event: 'pull_request', ref: 'refs/pull/12/merge', payload: { number: 12 }, commit: COMMITS.main });
  assert.equal(run.pushed, false);
  assert.equal(run.cached, false);
  assert.ok(!run.tags.includes('latest') && !run.tags.includes('main'), run.tags.join(' '));
});

test('server release publishes share one non-cancelling concurrency group', () => {
  const serverOld = concurrencyFor({ event: 'release', ref: 'refs/tags/server-v6.9.0', payload: { release: { tag_name: 'server-v6.9.0' } }, commit: COMMITS['server-v6.9.0'] });
  const serverNew = concurrencyFor({ event: 'release', ref: 'refs/tags/server-v6.10.0', payload: { release: { tag_name: 'server-v6.10.0' } }, commit: COMMITS['server-v6.10.0'] });
  const manualTag = concurrencyFor({ event: 'workflow_dispatch', ref: 'refs/heads/main', releaseTag: 'server-v6.9.0', commit: COMMITS.main });
  assert.deepEqual(serverOld, { group: 'Docker Image-release', cancelInProgress: false });
  assert.deepEqual(serverNew, serverOld);
  assert.deepEqual(manualTag, serverOld);

  for (const other of [
    { event: 'release', ref: 'refs/tags/v41.0.0', payload: { release: { tag_name: 'v41.0.0' } }, commit: COMMITS['v41.0.0'] },
    { event: 'release', ref: 'refs/tags/@ifc-lite/parser@1.0.0', payload: { release: { tag_name: '@ifc-lite/parser@1.0.0' } }, commit: COMMITS.main },
    { event: 'push', ref: 'refs/heads/main', commit: COMMITS.main },
    { event: 'pull_request', ref: 'refs/pull/12/merge', payload: { number: 12 }, commit: COMMITS.main },
    { event: 'workflow_dispatch', ref: 'refs/heads/main', releaseTag: '', commit: COMMITS.main },
  ]) {
    const result = concurrencyFor(other);
    assert.notEqual(result.group, 'Docker Image-release', JSON.stringify(other));
    assert.equal(result.cancelInProgress, true, JSON.stringify(other));
  }
});

test('latest is re-checked after the build and skipped if a newer release arrived', () => {
  assert.ok(stepIndex('build') >= 0 && stepIndex('build') < stepIndex('release') && stepIndex('release') < stepIndex('tag-latest'));
  const promote = stepById('tag-latest');
  assert.match(promote.run, /docker buildx imagetools create --tag "\$\{CACHE_IMAGE\}:latest" "\$\{CACHE_IMAGE\}@\$\{IMAGE_DIGEST\}"/);

  const race = release('server-v6.9.0', () => {
    git('commit', '-q', '--allow-empty', '-m', 'server-v6.11.0');
    git('tag', 'server-v6.11.0');
  });
  assert.deepEqual(race.tags, sorted('6.9.0', COMMITS['server-v6.9.0']));
});
