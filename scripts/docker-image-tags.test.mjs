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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = parse(readFileSync(join(ROOT, '.github/workflows/docker.yml'), 'utf8'));
const CONCURRENCY = WORKFLOW.concurrency;
const BUILD_JOB = WORKFLOW.jobs.docker;
const PROMOTE_JOB = WORKFLOW.jobs['promote-latest'];
const stepById = (job, id) => job.steps.find((step) => step.id === id);
const stepIndex = (job, id) => job.steps.findIndex((step) => step.id === id);
const PUSH = BUILD_JOB.steps.find((step) => step.with?.push !== undefined);

const TMP = mkdtempSync(join(tmpdir(), 'docker-image-tags-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

// ---------------------------------------------------------------- GitHub Actions expression evaluator

function ghToNumber(value) {
  if (value === null || value === undefined || value === false) return 0;
  if (value === true) return 1;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? 0 : Number(trimmed);
  }
  return Number.NaN;
}

/** GitHub Actions loose equality (including `null == ''` -> true). */
function ghEq(left, right) {
  const a = left === undefined ? null : left;
  const b = right === undefined ? null : right;
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if (typeof a !== typeof b) return ghToNumber(a) === ghToNumber(b);
  return false;
}

function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i += 1;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '==' || two === '!=') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('!(),.'.includes(source[i])) {
      tokens.push({ type: source[i], value: source[i] });
      i += 1;
      continue;
    }
    if (source[i] === "'") {
      let text = '';
      i += 1;
      while (i < source.length) {
        if (source[i] === "'" && source[i + 1] === "'") {
          text += "'";
          i += 2;
        } else if (source[i] === "'") {
          i += 1;
          break;
        } else {
          text += source[i];
          i += 1;
        }
      }
      tokens.push({ type: 'string', value: text });
      continue;
    }
    if (/[0-9]/.test(source[i])) {
      let raw = '';
      while (i < source.length && /[0-9.]/.test(source[i])) {
        raw += source[i];
        i += 1;
      }
      tokens.push({ type: 'number', value: Number(raw) });
      continue;
    }
    if (/[A-Za-z_]/.test(source[i])) {
      let ident = '';
      while (i < source.length && /[\w-]/.test(source[i])) {
        ident += source[i];
        i += 1;
      }
      tokens.push({ type: 'ident', value: ident });
      continue;
    }
    assert.fail(`unexpected character in GitHub expression: ${source.slice(i)}`);
  }
  return tokens;
}

/** Evaluate the operators and functions docker.yml uses in a GitHub expression. */
function evaluate(body, context) {
  const tokens = tokenize(body);
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => {
    const token = tokens[pos];
    pos += 1;
    return token;
  };
  const functions = {
    startsWith: (text, prefix) => String(text ?? '').startsWith(String(prefix ?? '')),
    format: (text, ...values) => values.reduce((out, value, i) => out.replaceAll(`{${i}}`, String(value ?? '')), String(text ?? '')),
  };

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd() {
    let left = parseEq();
    while (peek()?.type === 'op' && peek().value === '&&') {
      consume();
      const right = parseEq();
      left = left && right;
    }
    return left;
  }

  function parseEq() {
    let left = parseUnary();
    while (peek()?.type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value;
      const right = parseUnary();
      left = op === '==' ? ghEq(left, right) : !ghEq(left, right);
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === '!') {
      consume();
      return !parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const token = consume();
    assert.ok(token, `unexpected end of GitHub expression: ${body}`);
    if (token.type === '(') {
      const value = parseOr();
      assert.equal(consume()?.type, ')', `missing closing ')' in expression: ${body}`);
      return value;
    }
    if (token.type === 'string' || token.type === 'number') return token.value;
    if (token.type === 'ident') {
      if (token.value === 'true') return true;
      if (token.value === 'false') return false;
      if (token.value === 'null') return null;
      if (peek()?.type === '(') {
        consume();
        const args = [];
        if (peek()?.type !== ')') {
          args.push(parseOr());
          while (peek()?.type === ',') {
            consume();
            args.push(parseOr());
          }
        }
        assert.equal(consume()?.type, ')', `missing ')' after ${token.value}()`);
        assert.ok(token.value in functions, `unsupported function in expression: ${token.value}`);
        return functions[token.value](...args);
      }
      let value = context[token.value];
      while (peek()?.type === '.') {
        consume();
        const prop = consume();
        assert.equal(prop?.type, 'ident', `expected property name in expression: ${body}`);
        value = value == null ? null : value[prop.value];
      }
      return value === undefined ? null : value;
    }
    assert.fail(`unexpected token in GitHub expression: ${JSON.stringify(token)}`);
  }

  const result = parseOr();
  assert.equal(pos, tokens.length, `unparsed trailing tokens in expression: ${body}`);
  return result;
}

const render = (text, context) => String(text).replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body) => String(evaluate(body, context) ?? ''));
const evalExpression = (expr, context) => {
  const trimmed = String(expr).trim();
  const match = /^\$\{\{([\s\S]*)\}\}$/.exec(trimmed);
  return evaluate(match ? match[1] : trimmed, context);
};
const holds = (condition, context) => condition === undefined || Boolean(evalExpression(condition, context));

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

/** Run one of the workflow's shell steps in a checkout of `ref`; returns status, stdio, and outputs. */
function runStepRaw(step, ref, context, extraEnv = {}) {
  const checkout = mkdtempSync(join(TMP, 'checkout-'));
  execFileSync('git', ['clone', '-q', REMOTE, checkout]);
  execFileSync('git', ['-c', 'advice.detachedHead=false', 'checkout', '-q', ref], { cwd: checkout });
  const output = join(checkout, 'github-output');
  writeFileSync(output, '');
  const env = { ...process.env, GITHUB_OUTPUT: output, ...extraEnv };
  for (const [name, value] of Object.entries(step.env ?? {})) env[name] = render(value, context);
  const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], { cwd: checkout, env, encoding: 'utf8' });
  const outputs = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2)));
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, outputs };
}

function runStep(step, ref, context, extraEnv = {}) {
  const result = runStepRaw(step, ref, context, extraEnv);
  assert.equal(result.status, 0, `${step.id}: ${result.stdout}${result.stderr}`);
  return result.outputs;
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

/**
 * GitHub supplies `inputs.release_tag` as `null` (absent) on non-workflow_dispatch
 * events, and as a string (possibly `''`) on `workflow_dispatch`.
 */
function workflowContext({ event, ref, releaseTag = event === 'workflow_dispatch' ? '' : null, payload = {}, commit, needs = {} }) {
  return {
    github: { workflow: WORKFLOW.name, event_name: event, ref, sha: commit, event: payload, repository: 'o/r', repository_owner: 'o', server_url: 'https://github.com' },
    inputs: releaseTag === null ? {} : { release_tag: releaseTag },
    env: { REGISTRY: 'ghcr.io', IMAGE_NAME: 'o/ifc-lite-server', CACHE_IMAGE: 'ghcr.io/o/ifc-lite-server' },
    steps: {},
    needs,
  };
}

function concurrencyFor(options) {
  const context = workflowContext(options);
  return {
    group: render(CONCURRENCY.group, context),
    cancelInProgress: Boolean(evalExpression(CONCURRENCY['cancel-in-progress'], context)),
  };
}

function publish({ event, ref, releaseTag = event === 'workflow_dispatch' ? '' : null, payload = {}, commit, beforePromote }) {
  const buildContext = workflowContext({ event, ref, releaseTag, payload, commit });
  if (!holds(BUILD_JOB.if, buildContext)) return null;
  const checkout = render(BUILD_JOB.steps[0].with.ref, buildContext).replace(/^refs\/(heads|tags)\//, '').replace(/^refs\/pull\/.*/, 'main');
  const sourceStep = stepById(BUILD_JOB, 'source');
  buildContext.steps.source = { outputs: sourceStep && holds(sourceStep.if, buildContext) ? runStep(sourceStep, checkout, buildContext) : {} };
  const tags = new Set(metadataTags(stepById(BUILD_JOB, 'meta').with, buildContext));
  const pushed = render(PUSH.with.push, buildContext) === 'true';
  buildContext.steps.build = { outputs: { digest: 'sha256:deadbeef' } };
  const buildOutputs = Object.fromEntries(
    Object.entries(BUILD_JOB.outputs ?? {}).map(([name, expr]) => [name, render(expr, buildContext)]),
  );

  if (beforePromote) beforePromote();

  const promoteContext = workflowContext({
    event,
    ref,
    releaseTag,
    payload,
    commit,
    needs: { docker: { outputs: buildOutputs } },
  });
  const promoteRan = holds(PROMOTE_JOB.if, promoteContext);
  let promotedLatest = false;
  if (promoteRan) {
    const promoteCheckout = render(PROMOTE_JOB.steps[0].with.ref, promoteContext).replace(/^refs\/(heads|tags)\//, '').replace(/^refs\/pull\/.*/, 'main');
    const releaseStep = stepById(PROMOTE_JOB, 'release');
    promoteContext.steps.release = { outputs: holds(releaseStep.if, promoteContext) ? runStep(releaseStep, promoteCheckout, promoteContext) : {} };
    const promoteStep = stepById(PROMOTE_JOB, 'tag-latest');
    if (pushed && holds(promoteStep.if, promoteContext)) {
      promotedLatest = true;
      tags.add('latest');
    }
  }
  return {
    tags: [...tags].sort(),
    pushed,
    cached: render(PUSH.with['cache-to'], buildContext) !== '',
    platforms: render(PUSH.with.platforms, buildContext),
    promoteRan,
    promotedLatest,
    digest: buildOutputs.digest,
  };
}

const release = (tag, beforePromote) => publish({ event: 'release', ref: `refs/tags/${tag}`, payload: { release: { tag_name: tag } }, commit: COMMITS[tag], beforePromote });
const dispatch = (releaseTag, ref = 'refs/heads/main') => publish({ event: 'workflow_dispatch', ref, releaseTag, commit: COMMITS.main });
const sorted = (...tags) => [...tags].sort();

// ---------------------------------------------------------------- the contract

test('a push to main moves `main` and the commit tag, never `latest`', () => {
  const run = publish({ event: 'push', ref: 'refs/heads/main', commit: COMMITS.main });
  assert.deepEqual(run.tags, sorted('main', COMMITS.main));
  assert.equal(run.pushed, true);
  assert.equal(run.platforms, 'linux/amd64');
  assert.equal(run.promoteRan, false);
});

test('the newest server-bin release moves `latest`, with both platforms', () => {
  const run = release('server-v6.10.0');
  assert.deepEqual(run.tags, sorted('6.10.0', 'latest', COMMITS['server-v6.10.0']));
  assert.equal(run.pushed, true);
  assert.equal(run.platforms, 'linux/amd64,linux/arm64');
  assert.equal(run.promoteRan, true);
  assert.equal(run.promotedLatest, true);
});

test('a pre-release and a late release of an older version leave `latest` alone', () => {
  assert.deepEqual(release('server-v7.0.0-rc.1').tags, sorted('7.0.0-rc.1', COMMITS['server-v7.0.0-rc.1']));
  const older = release('server-v6.9.0');
  assert.deepEqual(older.tags, sorted('6.9.0', COMMITS['server-v6.9.0']));
  assert.equal(older.promoteRan, true);
  assert.equal(older.promotedLatest, false);
});

test('releases of other packages and the root release build no image and skip promote-latest', () => {
  assert.equal(release('v41.0.0'), null);
  const nonServerContext = workflowContext({ event: 'release', ref: 'refs/tags/v41.0.0', payload: { release: { tag_name: 'v41.0.0' } }, commit: COMMITS['v41.0.0'] });
  assert.equal(holds(PROMOTE_JOB.if, nonServerContext), false);
});

test('a manual run without a release tag publishes the build of its branch', () => {
  const mainRun = dispatch('');
  assert.deepEqual(mainRun.tags, sorted('main', COMMITS.main));
  assert.equal(mainRun.promoteRan, false);
  git('branch', '-f', 'topic', 'main');
  const topicRun = dispatch('', 'refs/heads/topic');
  assert.deepEqual(topicRun.tags, [COMMITS.main]);
  assert.equal(topicRun.promoteRan, false);
});

test('a manual rebuild of a release publishes that release and never `main`', () => {
  const newest = dispatch('server-v6.10.0');
  assert.deepEqual(newest.tags, sorted('6.10.0', 'latest', COMMITS['server-v6.10.0']));
  assert.equal(newest.platforms, 'linux/amd64,linux/arm64');
  assert.equal(newest.promoteRan, true);
  assert.equal(newest.promotedLatest, true);
  assert.deepEqual(dispatch('server-v6.9.0').tags, sorted('6.9.0', COMMITS['server-v6.9.0']), 'an older release must not take `latest` back');
  assert.deepEqual(dispatch('v1.22.1').tags, sorted('1.22.1', COMMITS['v1.22.1']), 'nor a release from before the server-v tags');
});

test('a manual run given a branch instead of a release tag does not move `latest`', () => {
  const run = dispatch('main');
  assert.deepEqual(run.tags, [COMMITS.main]);
  assert.equal(run.promoteRan, true);
  assert.equal(run.promotedLatest, false);
});

test('a pull request builds the image and publishes neither tags nor cache', () => {
  const run = publish({ event: 'pull_request', ref: 'refs/pull/12/merge', payload: { number: 12 }, commit: COMMITS.main });
  assert.equal(run.pushed, false);
  assert.equal(run.cached, false);
  assert.equal(run.promoteRan, false);
  assert.ok(!run.tags.includes('latest') && !run.tags.includes('main'), run.tags.join(' '));
});

test('absent null inputs on non-dispatch events match empty-string semantics', () => {
  for (const eventCase of [
    { event: 'push', ref: 'refs/heads/main', commit: COMMITS.main },
    { event: 'pull_request', ref: 'refs/pull/12/merge', payload: { number: 12 }, commit: COMMITS.main },
    { event: 'release', ref: 'refs/tags/server-v6.10.0', payload: { release: { tag_name: 'server-v6.10.0' } }, commit: COMMITS['server-v6.10.0'] },
  ]) {
    const nullCtx = workflowContext({ ...eventCase, releaseTag: null });
    assert.equal(evaluate('inputs.release_tag', nullCtx), null);
    assert.equal(evaluate("inputs.release_tag == ''", nullCtx), true);
    assert.equal(evaluate("inputs.release_tag != ''", nullCtx), false);
    assert.deepEqual(concurrencyFor({ ...eventCase, releaseTag: null }), concurrencyFor({ ...eventCase, releaseTag: '' }));
  }
});

test('workflow concurrency gives each server release its own non-cancelling group', () => {
  const serverOld = concurrencyFor({ event: 'release', ref: 'refs/tags/server-v6.9.0', payload: { release: { tag_name: 'server-v6.9.0' } }, commit: COMMITS['server-v6.9.0'] });
  const serverNew = concurrencyFor({ event: 'release', ref: 'refs/tags/server-v6.10.0', payload: { release: { tag_name: 'server-v6.10.0' } }, commit: COMMITS['server-v6.10.0'] });
  const manualOld = concurrencyFor({ event: 'workflow_dispatch', ref: 'refs/heads/main', releaseTag: 'server-v6.9.0', commit: COMMITS.main });
  const manualNew = concurrencyFor({ event: 'workflow_dispatch', ref: 'refs/heads/main', releaseTag: 'server-v6.10.0', commit: COMMITS.main });

  assert.deepEqual(serverOld, { group: 'Docker Image-refs/tags/server-v6.9.0', cancelInProgress: false });
  assert.deepEqual(serverNew, { group: 'Docker Image-refs/tags/server-v6.10.0', cancelInProgress: false });
  assert.notEqual(serverOld.group, serverNew.group);
  assert.deepEqual(manualOld, { group: 'Docker Image-server-v6.9.0', cancelInProgress: false });
  assert.deepEqual(manualNew, { group: 'Docker Image-server-v6.10.0', cancelInProgress: false });
  assert.notEqual(manualOld.group, manualNew.group);

  for (const cancellable of [
    { event: 'push', ref: 'refs/heads/main', commit: COMMITS.main },
    { event: 'pull_request', ref: 'refs/pull/12/merge', payload: { number: 12 }, commit: COMMITS.main },
    { event: 'workflow_dispatch', ref: 'refs/heads/main', releaseTag: '', commit: COMMITS.main },
  ]) {
    const result = concurrencyFor(cancellable);
    assert.equal(result.group, `Docker Image-${cancellable.ref}`, JSON.stringify(cancellable));
    assert.equal(result.cancelInProgress, true, JSON.stringify(cancellable));
  }
});

test('promote-latest job wiring, serialization queue, and action pins', () => {
  assert.equal(render(BUILD_JOB.outputs?.digest ?? '', { steps: { build: { outputs: { digest: 'sha256:abc123' } } } }), 'sha256:abc123');
  assert.equal(stepById(BUILD_JOB, 'release'), undefined, 'build job must not check latest');
  assert.equal(stepById(BUILD_JOB, 'tag-latest'), undefined, 'build job must not promote latest');

  assert.equal(PROMOTE_JOB.needs, 'docker');
  assert.equal(PROMOTE_JOB['runs-on'], 'ubuntu-latest');
  assert.equal(PROMOTE_JOB['timeout-minutes'], 10);
  assert.deepEqual(PROMOTE_JOB.permissions, { contents: 'read', packages: 'write' });
  assert.equal(render(PROMOTE_JOB.concurrency.group, workflowContext({ event: 'release', ref: 'refs/tags/server-v6.10.0', commit: COMMITS['server-v6.10.0'] })), 'Docker Image-latest');
  assert.equal(PROMOTE_JOB.concurrency.queue, 'max');
  assert.equal(PROMOTE_JOB.concurrency['cancel-in-progress'], undefined, 'queue: max must not be paired with cancel-in-progress');

  assert.ok(PROMOTE_JOB.steps.some((step) => step.name === 'Compute lowercase cache ref'));
  assert.equal(
    render(stepById(PROMOTE_JOB, 'tag-latest').env?.IMAGE_DIGEST ?? '', { needs: { docker: { outputs: { digest: 'sha256:abc123' } } } }),
    'sha256:abc123',
  );
  assert.ok(stepIndex(PROMOTE_JOB, 'release') >= 0 && stepIndex(PROMOTE_JOB, 'release') < stepIndex(PROMOTE_JOB, 'tag-latest'));
  for (const actionPrefix of ['actions/checkout@', 'docker/setup-buildx-action@', 'docker/login-action@']) {
    const buildUse = BUILD_JOB.steps.find((step) => step.uses?.startsWith(actionPrefix))?.uses;
    const promoteUse = PROMOTE_JOB.steps.find((step) => step.uses?.startsWith(actionPrefix))?.uses;
    assert.ok(buildUse && promoteUse, `missing ${actionPrefix}`);
    assert.equal(promoteUse, buildUse, `pinned SHA mismatch for ${actionPrefix}`);
  }
});

test('promote-latest re-checks newest tag after build and skips if a newer release arrived', () => {
  const previousHead = git('rev-parse', 'HEAD');
  try {
    const race = release('server-v6.9.0', () => {
      git('commit', '-q', '--allow-empty', '-m', 'server-v6.11.0');
      git('tag', 'server-v6.11.0');
    });
    assert.deepEqual(race.tags, sorted('6.9.0', COMMITS['server-v6.9.0']));
    assert.equal(race.promoteRan, true);
    assert.equal(race.promotedLatest, false);
  } finally {
    git('tag', '-d', 'server-v6.11.0');
    git('reset', '-q', '--hard', previousHead);
  }
});

test('tag-latest fails loudly on an empty digest and invokes imagetools create with a valid digest', () => {
  const promoteStep = stepById(PROMOTE_JOB, 'tag-latest');
  const fakeBin = mkdtempSync(join(TMP, 'fake-bin-'));
  const logFile = join(fakeBin, 'docker-args.log');
  const fakeDocker = join(fakeBin, 'docker');
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(fakeDocker, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${logFile}"\n`);
  chmodSync(fakeDocker, 0o755);

  const envWithFakeDocker = {
    CACHE_IMAGE: 'ghcr.io/o/ifc-lite-server',
    PATH: `${fakeBin}:${process.env.PATH}`,
  };

  const emptyContext = workflowContext({
    event: 'release',
    ref: 'refs/tags/server-v6.10.0',
    payload: { release: { tag_name: 'server-v6.10.0' } },
    commit: COMMITS['server-v6.10.0'],
    needs: { docker: { outputs: { digest: '' } } },
  });
  const emptyRun = runStepRaw(promoteStep, 'server-v6.10.0', emptyContext, envWithFakeDocker);
  assert.notEqual(emptyRun.status, 0, 'empty digest must fail non-zero');
  assert.match(`${emptyRun.stdout}${emptyRun.stderr}`, /::error::missing image digest from build step/);
  assert.equal(existsSync(logFile), false, 'empty digest must not invoke docker');

  const validContext = workflowContext({
    event: 'release',
    ref: 'refs/tags/server-v6.10.0',
    payload: { release: { tag_name: 'server-v6.10.0' } },
    commit: COMMITS['server-v6.10.0'],
    needs: { docker: { outputs: { digest: 'sha256:deadbeef' } } },
  });
  const validRun = runStepRaw(promoteStep, 'server-v6.10.0', validContext, envWithFakeDocker);
  assert.equal(validRun.status, 0, `${validRun.stdout}${validRun.stderr}`);
  assert.equal(
    readFileSync(logFile, 'utf8').trim(),
    'buildx imagetools create --tag ghcr.io/o/ifc-lite-server:latest ghcr.io/o/ifc-lite-server@sha256:deadbeef',
  );
});
