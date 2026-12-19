/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const script = fileURLToPath(new URL('./check-version-pr-refresh-needed.mjs', import.meta.url));
const manifest = version => JSON.stringify({ version }) + '\n';

// #14086: exercise the CLI with a local origin and real divergent histories.
// Only the REST response is simulated.
function fixture(t, { pending = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'refresh-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@invalid');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', cwd);
  function commit(files) {
    for (const [path, contents] of Object.entries(files)) {
      if (contents === null) rmSync(join(cwd, path));
      else writeFileSync(join(cwd, path), contents);
    }
    git('add', '.');
    git('commit', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  mkdirSync(join(cwd, '.changeset'));
  commit({ 'package.json': manifest('1.0.0'), '.changeset/README.md': 'readme',
    ...(pending ? { '.changeset/first.md': 'first' } : {}) });

  const request = join(dir, 'request');
  const output = join(dir, 'output');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$@" > "$REQUEST"
[ -n "$RESPONSE" ] || exit 1
echo "$RESPONSE"
`, { mode: 0o755 });

  function check(response, needed, queried = true) {
    const before = git('worktree', 'list', '--porcelain');
    const env = { ...process.env, PATH: dir + ':' + process.env.PATH, REQUEST: request, RESPONSE: response,
      GITHUB_REPOSITORY: 'owner/project', GITHUB_OUTPUT: output };
    const result = spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, 'utf8'), `needed=${needed}\n`, result.stderr);
    if (queried) {
      assert.equal(readFileSync(request, 'utf8').trim(),
        'api repos/owner/project/pulls?state=open&base=main&head=owner:changeset-release/main');
    } else {
      assert.equal(existsSync(request), false);
    }
    assert.equal(git('worktree', 'list', '--porcelain'), before);
    assert.equal(git('status', '--porcelain'), '');
  }

  function squash(mainChanges, prChanges = { 'package.json': manifest('1.0.1'), '.changeset/first.md': null }) {
    git('switch', '-c', 'changeset-release/main');
    const sha = commit(prChanges);
    git('switch', 'main');
    commit(mainChanges);
    return JSON.stringify([{ head: { sha } }]);
  }
  return { check, squash };
}

test('#14086 no pending changesets skips even the API read', t => {
  fixture(t, { pending: false }).check('', false, false);
});

for (const [name, response] of [
  ['no open PR', '[]'],
  ['API failure', ''],
  ['invalid JSON', '{'],
  ['invalid head', '[{"head":{"sha":"HEAD"}}]'],
  ['unavailable commit', JSON.stringify([{ head: { sha: 'a'.repeat(40) } }])],
]) {
  test(`#14086 refresh on ${name}`, t => fixture(t).check(response, true));
}

test('#14086 a test-only main merge leaves the queued version PR untouched', t => {
  const { check, squash } = fixture(t);
  check(squash({ 'example.test.mjs': 'test' }), false);
});

test('#14086 a late changeset requires regeneration', t => {
  const { check, squash } = fixture(t);
  check(squash({ '.changeset/late.md': 'late' }), true);
});

test('#14086 no version bump passes the late gate but leaves pending changesets', t => {
  const { check, squash } = fixture(t);
  check(squash({ 'main.txt': 'test' }, { 'pr.txt': 'no bump' }), true);
});

test('#14086 a conflicting squash requires regeneration and is cleaned up', t => {
  const { check, squash } = fixture(t);
  check(squash({ 'package.json': manifest('2.0.0') }), true);
});

test('#14086 an unreadable squash requires regeneration even if all changesets disappeared', t => {
  const { check, squash } = fixture(t);
  check(squash({ 'main.txt': 'test' }, { 'package.json': '{', '.changeset/first.md': null }), true);
});

test('#14086 only the latest main refresh may version packages and it cannot publish', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/version-packages.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on, { push: { branches: ['main'] }, workflow_dispatch: null });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.concurrency, { group: 'version-packages-main', 'cancel-in-progress': true });
  const { refresh } = workflow.jobs;
  assert.equal(refresh.if, "github.ref == 'refs/heads/main'");
  assert.equal(refresh.environment, undefined);
  assert.deepEqual(refresh.permissions, { contents: 'write', 'pull-requests': 'write' });
  const { steps } = refresh;
  const probe = steps.find(s => s.id === 'refresh');
  assert.equal(probe.run, 'node scripts/check-version-pr-refresh-needed.mjs');
  const action = steps.find(s => s.id === 'changesets');
  const gated = "steps.refresh.outputs.needed == 'true'";
  const install = steps.find(s => s.run === 'pnpm install --frozen-lockfile');
  const quota = steps.find(s => s.run === 'node scripts/check-release-credential-quota.mjs');
  assert.deepEqual(steps.filter(s => s === probe || s === install || s === quota || s === action),
    [probe, install, quota, action]);
  for (const step of [install, quota, action]) assert.equal(step.if, gated);
  assert.equal(action.uses, 'changesets/action@ae32849d5ba541f9ae29e40e22a623bc13562f51');
  assert.equal(action.with['version-script'], 'pnpm run version');
  const pat = '$' + '{{ secrets.RELEASE_PAT }}';
  assert.equal(action.with['github-token'], pat);
  assert.equal(quota.env.GH_TOKEN, pat);
  assert.equal(steps[0].with.ref, 'main');
  assert.equal(steps[0].with.token, undefined);
  assert.equal(steps[0].with['persist-credentials'], false);
  assert.equal(action.with['publish-script'],
    `node -e "console.error('version-packages.yml must never publish'); process.exit(1)"`);
  const format = steps.find(s => s.name === 'Identify private version bumps in the release PR');
  assert.equal(format.if, "steps.changesets.outputs.pr-number != ''");
});
