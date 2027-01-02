/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const script = fileURLToPath(new URL('./check-version-pr-refresh-needed.mjs', import.meta.url));
const manifest = version => JSON.stringify({ version }) + '\n';

// #14086: exercise the CLI with a local origin and real divergent histories.
// Simulate GitHub and registry reads without contacting a service.
function fixture(t, { pending = true, second = false } = {}) {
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
      else { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), contents); }
    }
    git('add', '.');
    git('commit', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  mkdirSync(join(cwd, '.changeset'));
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'packages/ifcx'), { recursive: true });
  mkdirSync(join(cwd, 'packages/param-runtime'));
  commit({ 'package.json': manifest('1.0.0'),
    'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: '7.0.0' }),
    'packages/param-runtime/package.json': JSON.stringify({ name: '@ifc-lite/param-runtime', version: '0.2.0' }),
    'Cargo.toml': '[workspace.package]\nversion = "40.2.0"\n', '.changeset/README.md': 'readme',
    ...(second ? { '.changeset/second.md': 'second' } : {}),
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
  const stub = join(dir, 'registry.mjs');
  writeFileSync(stub, `
    const { ifcx = '7.0.0', runtime = '0.2.0', rust = '40.2.0', taken, offline, bootstrap } = JSON.parse(process.env.REGISTRY);
    globalThis.fetch = async input => {
      if (offline) throw new Error('registry unavailable');
      const { origin, pathname } = new URL(input);
      const path = decodeURIComponent(pathname);
      if (origin === 'https://crates.io' && path.startsWith('/api/v1/crates/ifc-lite-')) {
        return Response.json({ crate: { max_stable_version: path.endsWith('/ifc-lite-core') ? rust : '40.2.0' } });
      }
      if (origin !== 'https://registry.npmjs.org') throw new Error('unexpected origin');
      if (path === '/-/package/@ifc-lite/param-runtime/dist-tags') return Response.json({ latest: runtime });
      if (path === '/-/package/@ifc-lite/ifcx/dist-tags') return Response.json(bootstrap ? { bootstrap: '0.0.0-bootstrap' } : { latest: ifcx });
      if (path === '/@ifc-lite/ifcx/0.0.0-bootstrap' && bootstrap) return Response.json({ name: '@ifc-lite/ifcx', version: bootstrap });
      if (path === '/@ifc-lite/ifcx/7.1.0') return taken ? Response.json({ version: '7.1.0' }) : new Response(null, { status: 404 });
      throw new Error('unexpected path ' + path);
    };
  `);
  function judge(sha, registry = {}) {
    const before = git('worktree', 'list', '--porcelain');
    const result = spawnSync(process.execPath, ['--import', stub, script, '--judge', sha], {
      cwd, encoding: 'utf8', env: { ...process.env, REGISTRY: JSON.stringify(registry) },
    });
    assert.equal(git('worktree', 'list', '--porcelain'), before);
    return result;
  }
  return { check, squash, judge, commit };
}

test('#14086 --judge rejects stale version inputs and accepts a clean squash', t => {
  for (const stale of [false, true]) {
    const { squash, judge } = fixture(t);
    const [pr] = JSON.parse(squash(stale ? { '.changeset/late.md': 'late' } : { 'other.txt': 'unrelated' }));
    const result = judge(pr.head.sha);
    assert.equal(result.status, stale ? 1 : 0, result.stderr);
  }
});

test('#15945 / #15951 admission checks the previous release, including unchanged packages', t => {
  const { check, squash, judge } = fixture(t);
  const response = squash({ 'main.txt': 'unrelated' }, {
    'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: '7.1.0' }),
    '.changeset/first.md': null,
  });
  const [{ head }] = JSON.parse(response);
  for (const [registry, remedy] of [
    [{ ifcx: '6.0.0' }, /Remedy: Finish or reconcile the predecessor release on main/],
    [{ runtime: '0.1.0' }, /Remedy: Finish or reconcile the predecessor release on main/],
    [{ rust: '40.1.0' }, /Remedy: Finish or reconcile the predecessor release on main/],
    [{ bootstrap: '0.0.1' }, /invalid npm bootstrap version for @ifc-lite\/ifcx: 0\.0\.1\. Remedy: Finish or reconcile the predecessor release on main/],
    [{ offline: true }, /Remedy: Restore npm\/crates\.io registry access and re-run Version Packages PR freshness on main without rewriting the branch\./],
    [{ taken: true }, /Remedy: Fix the Version Packages PR manifests and regenerate with valid, unused, advancing stable versions\./],
  ]) {
    const result = judge(head.sha, registry);
    assert.equal(result.status, 3, JSON.stringify(registry) + ': ' + result.stderr);
    // @source-text-assertion-ok asserts on the spawned CLI's runtime stderr warning, not source text
    assert.match(result.stderr, remedy, JSON.stringify(registry) + ': ' + result.stderr);
  }
  // A registry lag must not trigger regeneration or require a new commit to clear.
  check(response, false);
  const ready = judge(head.sha);
  assert.equal(ready.status, 0, ready.stderr);
});

test('#15945 / #15951 local manifest errors fail before registry calls with non-registry remedies', t => {
  for (const [prFiles, expected] of [
    [{ 'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: '7.1.0-beta.1' }) }, /invalid public package version in version PR squash for @ifc-lite\/ifcx: 7\.1\.0-beta\.1\. Remedy: Fix the Version Packages PR manifests and regenerate/],
    [{ 'packages/ifcx/package.json': JSON.stringify({ name: 'bad-name', version: '7.1.0' }) }, /invalid public package name in version PR squash: packages\/ifcx\/package\.json\. Remedy: Fix the Version Packages PR manifests and regenerate/],
    [{ 'packages/ifcx/package.json': JSON.stringify({ version: '7.1.0' }) }, /invalid public package name in version PR squash: packages\/ifcx\/package\.json\. Remedy: Fix the Version Packages PR manifests and regenerate/],
    [{ 'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: { toString: null } }) }, /invalid public package version in version PR squash for @ifc-lite\/ifcx: object\. Remedy: Fix the Version Packages PR manifests and regenerate/],
    [{ 'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: '7.1.0' }), 'examples/babylonjs-viewer/package.json': 'null' }, /invalid package manifest in version PR squash: examples\/babylonjs-viewer\/package\.json\. Remedy: Fix the Version Packages PR manifests and regenerate/],
  ]) {
    const { squash, judge } = fixture(t);
    const [{ head }] = JSON.parse(squash({ 'main.txt': 'unrelated' }, {
      ...prFiles, '.changeset/first.md': null,
    }));
    const result = judge(head.sha, { offline: true });
    assert.equal(result.status, 3, result.stderr);
    // @source-text-assertion-ok asserts on the spawned CLI's runtime stderr warning, not source text
    assert.match(result.stderr, expected, result.stderr);
  }
  const { squash, judge, commit } = fixture(t);
  commit({ 'Cargo.toml': '[workspace.package]\nversion = "40.2.0-rc.1"\n' });
  const [{ head }] = JSON.parse(squash({ 'main.txt': 'unrelated' }, {
    'packages/ifcx/package.json': JSON.stringify({ name: '@ifc-lite/ifcx', version: '7.1.0' }),
    '.changeset/first.md': null,
  }));
  const result = judge(head.sha, { offline: true });
  assert.equal(result.status, 3, result.stderr);
  // @source-text-assertion-ok asserts on the spawned CLI's runtime stderr warning, not source text
  assert.match(result.stderr, /invalid Cargo\.toml workspace version on main: 40\.2\.0-rc\.1\. Remedy: Fix the invalid workspace package\.json or Cargo\.toml manifest on main/, result.stderr);
});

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

for (const file of ['.changeset/first.md', '.changeset/config.json', 'scripts/sync-versions.js', 'rust-major-offset.json']) {
  test('#14086 regenerate after version input drift in ' + file, t => {
    const { check, squash } = fixture(t, { second: true });
    check(squash({ [file]: file.endsWith('.md') ? null : '{}' },
      { '.changeset/first.md': null, '.changeset/second.md': null, 'package.json': manifest('1.0.1') }), true);
  });
}

const workflow = parse(readFileSync(new URL('../.github/workflows/version-packages.yml', import.meta.url), 'utf8'));
const { prepare, refresh } = workflow.jobs;
test('#14086 a stale event cannot cancel the newest request or write from another commit', t => {
  assert.deepEqual(workflow.concurrency, { group: 'version-packages-main', queue: 'max' });
  const dir = mkdtempSync(join(tmpdir(), 'event-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [tool, key] of [['git', 'HEAD'], ['gh', 'TIP']]) {
    writeFileSync(join(dir, tool), '#!/bin/sh\necho "$' + key + '"\n', { mode: 0o755 });
  }
  const guard = refresh.steps[refresh.steps.findIndex(step => step.id === 'changesets') - 1];
  assert.deepEqual(prepare.steps[prepare.steps.findIndex(step => step.id === 'refresh') - 1], guard);
  for (const [HEAD, TIP, expected] of [['a', 'a', 0], ['a', 'b', 1], ['b', 'a', 1], ['b', 'b', 1]]) {
    const result = spawnSync('bash', ['-c', guard.run], { encoding: 'utf8',
      env: { PATH: dir + ':' + process.env.PATH, HEAD, TIP, GITHUB_REPOSITORY: 'a/b', GITHUB_SHA: 'a' } });
    assert.equal(result.status, expected, result.stderr);
    if (expected) assert.equal(result.stdout.trim(), `::error::Superseded version request. HEAD=${HEAD} event=a main=${TIP}`);
  }
});

test('#14086 a writer-only retry downloads the original generation attempt', () => {
  const upload = prepare.steps.find(step => step.id === 'upload');
  const download = refresh.steps.find(step => step.id === 'download');
  assert.ok(upload.with.name);
  assert.equal(prepare.outputs.artifact, upload.with.name);
  assert.equal(download.with.name, '$' + '{{ needs.prepare.outputs.artifact }}');
});

test('#14086 only the clean writer gets the PAT, generation and install use read-only permissions', () => {
  assert.equal(prepare.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(prepare.permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.deepEqual(refresh.needs, ['prepare', 'protect']);
  assert.deepEqual(refresh.permissions, { contents: 'read', 'pull-requests': 'write', issues: 'read', checks: 'read', statuses: 'read' });
  const pat = '$' + '{{ secrets.RELEASE_PAT }}';
  const holders = job => job.steps.filter(s => Object.values({ ...s.env, ...s.with }).some(value => value === pat));
  assert.deepEqual(holders(prepare), []);
  for (const job of [prepare, refresh]) {
    assert.equal(job.steps[0].with['persist-credentials'], false);
    assert.equal(job.steps[0].with.token, undefined);
  }
  const action = refresh.steps.find(s => s.id === 'changesets');
  const quota = refresh.steps.find(s => s.name === "Check the release credential's API quota");
  assert.deepEqual(holders(refresh), [quota, action]);
  assert.equal(action.with['github-token'], pat);
  assert.equal(action.with['version-script'], 'git apply $' + '{{ runner.temp }}/version/version.patch');
  assert.equal(action.with['pr-draft'], "$" + "{{ needs.prepare.outputs.fenced != 'false' && 'create' || '' }}");
  assert.deepEqual(holders(workflow.jobs.protect), []);
  assert.equal(refresh.steps.find(s => s.id === 'current').if, undefined);
});

test('#14086 an existing ready PR with a queue label becomes draft before regeneration', t => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
if [ "$2" = repos/a/b/commits/main ]; then echo abc; elif [ "$1" = api ]; then echo "42 $DRAFT abc"; else echo "$@"; fi
`, { mode: 0o755 });
  const [protect] = workflow.jobs.protect.steps;
  for (const DRAFT of ['true', 'false']) {
    const result = spawnSync('bash', ['-c', protect.run], { encoding: 'utf8',
      env: { PATH: dir + ':' + process.env.PATH, DRAFT, FENCED: 'true', GITHUB_SHA: 'abc', GITHUB_REPOSITORY: 'a/b', GITHUB_REPOSITORY_OWNER: 'a' } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), DRAFT === 'true' ? '' : 'pr ready 42 --repo a/b --undo');
  }
});

test('#14086 the workflow posts the fence verdict for the exact version head', () => {
  const config = parse(readFileSync(new URL('../.github/workflows/release-pr-freshness.yml', import.meta.url), 'utf8'));
  const judge = config.jobs.freshness.steps.find(step => step.env?.FENCED);
  const tools = `
    git() { echo 0123456789abcdef0123456789abcdef01234567; }
    node() { return 0; }
    gh() {
      case "$2" in
        */pulls[?]*) echo '{"number":1,"draft":false,"head":{"sha":"prsha"}}' ;;
        */commits/main) echo 0123456789abcdef0123456789abcdef01234567 ;;
        */pulls/1) echo prsha ;;
        */statuses/*) printf '%s\\n' "$@" >&2 ;;
        ready) return 0 ;;
        *) exit 99 ;;
      esac
    }
  `;
  for (const [FENCED, state] of [['true', 'failure'], ['', 'failure'], ['false', 'success']]) {
    const run = spawnSync('bash', ['-c', tools + judge.run], {
      encoding: 'utf8', env: { PATH: process.env.PATH, FENCED, REPO: 'org/repo', OWNER: 'org' },
    });
    assert.equal(run.status, 0, run.stderr);
    if (state === 'success') assert.equal(run.stderr.trim().split('\n').at(-1), 'description=Base 0123456789abcdef0123456789abcdef01234567');
    assert.deepEqual(run.stderr.trim().split('\n').slice(0, 6), [
      'api', 'repos/org/repo/statuses/prsha', '-f', 'state=' + state, '-f', 'context=Version Packages freshness v2',
    ]);
  }
});
