/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCloudRunArgs, runCloudCli } from './cloud-run.mjs';
import { buildDispatchRunMarker, matchInvocationRun } from './lib/cloud-run-correlate.mjs';
import { resolveDispatchWorkflowRef } from './lib/cloud-run-github.mjs';
import {
  buildLeaseArg,
  buildSupersedeRefspec,
  cloudRunBranchFor,
  cloudRunRefFor,
  computeConfigDigest,
  loadState,
  newInvocationId,
  parseGitHubRepoFromRemoteUrl,
  recordLaneRun,
  sanitizeLane,
} from './lib/cloud-run-state.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ifclite-cloud-run-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function captureIo() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      out: { write(s) { stdout += s; } },
      err: { write(s) { stderr += s; } },
    },
    get stdout() { return stdout; },
    get stderr() { return stderr; },
  };
}

async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const apiBase = `http://127.0.0.1:${port}`;
  try {
    return await fn(apiBase);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('lane sanitization, lease arg, and remote URL parsing work for HTTPS and SSH', () => {
  assert.equal(sanitizeLane('Track-B_1.0'), 'track-b_1.0');
  assert.equal(cloudRunBranchFor('Track-B'), 'cloud-run/track-b');
  assert.equal(cloudRunRefFor('Track-B'), 'refs/heads/cloud-run/track-b');
  assert.equal(cloudRunBranchFor('lane-1').startsWith('cloud-run/'), true);
  assert.equal(cloudRunBranchFor('lane-1').startsWith('cloud/'), false);

  for (const bad of ['', '  ', '../escape', 'cloud/lane', 'a/b', '-leading', '.hidden', 'foo.lock', 'bad space', 'bad$char']) {
    assert.throws(() => sanitizeLane(bad), `expected "${bad}" to be rejected`);
  }

  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(buildSupersedeRefspec(sha, 'Geometry-Fix'), `${sha}:refs/heads/cloud-run/geometry-fix`);
  assert.equal(buildLeaseArg('Geometry-Fix', sha), `--force-with-lease=refs/heads/cloud-run/geometry-fix:${sha}`);
  assert.equal(buildLeaseArg('Geometry-Fix', ''), '--force-with-lease=refs/heads/cloud-run/geometry-fix:');
  assert.throws(() => buildSupersedeRefspec('not-a-sha', 'lane-a'));
  assert.throws(() => buildLeaseArg('lane-a', 'short'));

  assert.equal(parseGitHubRepoFromRemoteUrl('https://github.com/LTplus-AG/ifc-lite.git'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('git@github.com:LTplus-AG/ifc-lite.git'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('ssh://git@github.com/LTplus-AG/ifc-lite'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('https://gitlab.example.com/a/b.git'), null);
});

test('CLI argument parser tracks explicit runtime overrides and validates options', () => {
  const parsed = parseCloudRunArgs([
    '--mode', 'dispatch',
    '--lane', 'lane-alpha',
    '--sha', 'deadbeef',
    '--preset', 'rust',
    '--crates', 'ifc-lite-geometry',
    '--base', '1234567',
    '--wait',
    '--dry-run',
  ]);
  assert.equal(parsed.command, 'run');
  assert.equal(parsed.mode, 'dispatch');
  assert.equal(parsed.lane, 'lane-alpha');
  assert.equal(parsed.explicitOptions.has('preset'), true);
  assert.equal(parsed.explicitOptions.has('crates'), true);
  assert.equal(parsed.explicitOptions.has('base'), true);
  assert.equal(parsed.explicitOptions.has('filter'), false);

  const pushMinimal = parseCloudRunArgs(['--lane', 'lane-beta']);
  assert.equal(pushMinimal.mode, 'push');
  assert.equal(pushMinimal.explicitOptions.size, 0);

  assert.throws(() => parseCloudRunArgs(['--preset', 'bogus']));
  assert.throws(() => parseCloudRunArgs(['--backend', 'hetzner']));
  assert.throws(() => parseCloudRunArgs(['unknown-cmd']));
});

test('push mode rejects unsupported runtime options and no-op pushes; dispatch rejects --cleanup', async () => {
  await withTempDir(async (dir) => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const stateFile = join(dir, 'state.json');
    let remoteSha = '';
    const fakeGit = (args) => {
      if (args[0] === 'rev-parse') return sha;
      if (args[0] === 'remote') return 'https://github.com/LTplus-AG/ifc-lite.git';
      if (args[0] === 'ls-remote') return remoteSha ? `${remoteSha}\trefs/heads/cloud-run/lane-x\n` : '';
      throw new Error(`Unexpected git call: ${args.join(' ')}`);
    };

    for (const flag of [['--preset', 'rust'], ['--crates', 'ifc-lite-core'], ['--filter', '@ifc-lite/parser'], ['--base', sha]]) {
      await assert.rejects(
        () => runCloudCli(['--lane', 'lane-x', ...flag, '--dry-run', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
        /--mode push does not accept runtime overrides/i,
      );
    }

    await assert.rejects(
      () => runCloudCli(['--mode', 'dispatch', '--lane', 'lane-x', '--wait', '--cleanup', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
      /--cleanup is only supported with --mode push/i,
    );

    await assert.rejects(
      () => runCloudCli(['--mode', 'push', '--lane', 'lane-x', '--cleanup', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
      /--cleanup on run requires --wait/i,
    );

    // workflow_dispatch MUST refuse main and any non-cloud-run/* ref to prevent main-cache poisoning.
    for (const badRef of ['main', 'refs/heads/main', 'production', 'feat/foo', 'cloud/carrier']) {
      assert.throws(() => resolveDispatchWorkflowRef(badRef, 'lane-x'), /must be a non-main cloud-run\/<lane>/i);
      await assert.rejects(
        () => runCloudCli(['--mode', 'dispatch', '--lane', 'lane-x', '--workflow-ref', badRef, '--dry-run', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
        /must be a non-main cloud-run\/<lane>/i,
      );
    }
    assert.equal(resolveDispatchWorkflowRef('', 'lane-x'), 'cloud-run/lane-x');
    assert.equal(resolveDispatchWorkflowRef('refs/heads/cloud-run/lane-x', 'lane-x'), 'cloud-run/lane-x');

    // No-op push of unchanged SHA is rejected because GitHub push won't trigger a new run.
    remoteSha = sha;
    await assert.rejects(
      () => runCloudCli(['--lane', 'lane-x', '--sha', sha, '--dry-run', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
      /already points to/i,
    );

    // Unowned remote branch at different SHA is rejected unless --takeover is supplied.
    remoteSha = '9999999999999999999999999999999999999999';
    await assert.rejects(
      () => runCloudCli(['--lane', 'lane-x', '--sha', sha, '--dry-run', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
      /unowned remote/i,
    );

    // With --takeover, dry-run produces an exact --force-with-lease command (never unconditional --force).
    const cap = captureIo();
    const code = await runCloudCli(['--lane', 'lane-x', '--sha', sha, '--takeover', '--dry-run', '--json', '--state-file', stateFile], { io: cap.io, git: fakeGit });
    assert.equal(code, 0, cap.stderr);
    const plan = JSON.parse(cap.stdout);
    assert.equal(plan.commands[0], `git push --force-with-lease=refs/heads/cloud-run/lane-x:${remoteSha} origin ${sha}:refs/heads/cloud-run/lane-x`);
    assert.equal(existsSync(stateFile), false);
  });
});

test('run correlation never falls back to unrelated runs[0] and ignores prior repeated-SHA runs', () => {
  const sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const otherSha = 'cccccccccccccccccccccccccccccccccccccccc';
  const id = newInvocationId({ preset: 'rust', crates: 'ifc-lite-core', filter: '', baseSha: '' });
  const marker = buildDispatchRunMarker({ lane: 'lane-a', preset: 'rust', sha, invocationId: id });

  // Push mode: SHA mismatch MUST return null, never runs[0].
  assert.equal(
    matchInvocationRun(
      [{ id: 10, event: 'push', head_branch: 'cloud-run/lane-a', head_sha: otherSha, created_at: '2026-12-25T11:00:00Z' }],
      { mode: 'push', lane: 'lane-a', sha, dispatchedAt: '2026-12-25T10:59:55Z', priorRunIds: [] },
    ),
    null,
  );

  // Push mode: repeated SHA from priorRunIds or older than dispatchedAt MUST be ignored.
  assert.equal(
    matchInvocationRun(
      [
        { id: 11, event: 'push', head_branch: 'cloud-run/lane-a', head_sha: sha, created_at: '2026-12-25T11:00:00Z' },
        { id: 12, event: 'push', head_branch: 'cloud-run/lane-a', head_sha: sha, created_at: '2026-12-25T10:00:00Z' },
      ],
      { mode: 'push', lane: 'lane-a', sha, dispatchedAt: '2026-12-25T10:59:55Z', priorRunIds: [11] },
    ),
    null,
  );

  // Dispatch mode: correlates strictly on display_title marker even when head_branch is main.
  const matched = matchInvocationRun(
    [
      { id: 20, event: 'workflow_dispatch', head_branch: 'main', head_sha: otherSha, display_title: 'Cloud Check [dispatch lane=lane-a preset=ts ref=other id=cr-00000000-00000000]' },
      { id: 21, event: 'workflow_dispatch', head_branch: 'main', head_sha: otherSha, display_title: `Cloud Check ${marker}` },
    ],
    { mode: 'dispatch', lane: 'lane-a', preset: 'rust', sha, invocationId: id, priorRunIds: [20] },
  );
  assert.equal(matched?.id, 21);
});

test('dispatch pins resolved 40-char SHA, verifies config digest, correlates on workflow_dispatch, and blocks cleanup', async () => {
  await withTempDir(async (dir) => {
    const targetSha = 'dddddddddddddddddddddddddddddddddddddddd';
    const baseSha = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const mainSha = '1111111111111111111111111111111111111111';
    const dispatchedBodies = [];
    const seenUrls = [];
    let polls = 0;

    const fakeGit = (args) => {
      if (args[0] === 'rev-parse' && args[2] === 'HEAD^{commit}') return targetSha;
      if (args[0] === 'rev-parse' && args[2] === 'origin/main^{commit}') return baseSha;
      if (args[0] === 'remote') return 'https://github.com/LTplus-AG/ifc-lite.git';
      throw new Error(`Unexpected git call in dispatch mode: ${args.join(' ')}`);
    };

    await withMockServer((req, res) => {
      seenUrls.push(`${req.method} ${req.url}`);
      if (req.method === 'POST' && req.url.endsWith('/dispatches')) {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          dispatchedBodies.push(JSON.parse(raw));
          res.writeHead(204);
          res.end();
        });
        return;
      }
      if (req.url.includes('/actions/workflows/cloud-check.yml/runs?event=workflow_dispatch')) {
        polls += 1;
        const body = dispatchedBodies[0];
        if (!body) {
          // Pre-dispatch snapshot: contains an older run for the same lane & SHA.
          res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"snap-1"' });
          res.end(JSON.stringify({
            workflow_runs: [{
              id: 500, event: 'workflow_dispatch', head_branch: 'main', head_sha: mainSha,
              display_title: `Cloud Check [dispatch lane=disp-lane preset=ts ref=${targetSha} id=cr-oldold00-00000000]`,
              status: 'completed', conclusion: 'success',
            }],
          }));
          return;
        }
        const marker = buildDispatchRunMarker({
          lane: 'disp-lane', preset: 'ts', sha: targetSha, invocationId: body.inputs.invocation_id,
        });
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"poll-${polls}"` });
        res.end(JSON.stringify({
          workflow_runs: [
            {
              id: 500, event: 'workflow_dispatch', head_branch: 'main', head_sha: mainSha,
              display_title: `Cloud Check [dispatch lane=disp-lane preset=ts ref=${targetSha} id=cr-oldold00-00000000]`,
              status: 'completed', conclusion: 'success',
            },
            {
              id: 501, event: 'workflow_dispatch', head_branch: 'main', head_sha: mainSha,
              display_title: `Cloud Check ${marker}`,
              status: 'in_progress', conclusion: null,
              html_url: 'https://github.com/LTplus-AG/ifc-lite/actions/runs/501',
            },
          ],
        }));
        return;
      }
      if (req.url.endsWith('/actions/runs/501')) {
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"run-501-done"' });
        res.end(JSON.stringify({
          id: 501, event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
          html_url: 'https://github.com/LTplus-AG/ifc-lite/actions/runs/501',
        }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    }, async (apiBase) => {
      const cap = captureIo();
      const stateFile = join(dir, 'state.json');
      const cacheDir = join(dir, 'cache');
      const code = await runCloudCli([
        '--mode', 'dispatch',
        '--lane', 'disp-lane',
        '--sha', 'HEAD',
        '--preset', 'ts',
        '--filter', '@ifc-lite/parser',
        '--base', 'origin/main',
        '--wait',
        '--poll-interval', '0.01',
        '--timeout', '5',
        '--state-file', stateFile,
        '--cache-dir', cacheDir,
        '--api-base', apiBase,
        '--json',
      ], { io: cap.io, git: fakeGit, noAuth: true, sleep: () => Promise.resolve() });

      assert.equal(code, 0, cap.stderr);
      assert.equal(dispatchedBodies.length, 1);
      assert.equal(dispatchedBodies[0].ref, 'cloud-run/disp-lane', 'dispatch must target non-main cloud-run/<lane> branch');
      const inputs = dispatchedBodies[0].inputs;
      assert.equal(inputs.ref, targetSha, 'dispatch must pin resolved 40-char target SHA');
      assert.equal(inputs.base_sha, baseSha, 'dispatch must pin resolved 40-char base SHA');
      const expectedDigest = computeConfigDigest({
        preset: 'ts', crates: 'ifc-lite-geometry ifc-lite-processing', filter: '@ifc-lite/parser', baseSha,
      });
      assert.equal(inputs.invocation_id.endsWith(`-${expectedDigest}`), true);

      const out = JSON.parse(cap.stdout);
      assert.equal(out.run.id, 501, 'must match new dispatch run 501, not prior run 500');
      assert.equal(seenUrls.some((u) => u.includes('branch=cloud-run')), false, 'dispatch must never poll branch=cloud-run/<lane>');

      // Cleanup on a dispatch-only lane MUST be refused (dispatch does not own any remote branch).
      await assert.rejects(
        () => runCloudCli(['cleanup', '--lane', 'disp-lane', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
        /has no owned push branch/i,
      );

      // Running dispatch on a lane that ALREADY owns a pushed branch preserves ownedBranch so cleanup still works.
      const pushedLaneState = join(dir, 'mixed-state.json');
      const pushedSha = '5555555555555555555555555555555555555555';
      recordLaneRun(pushedLaneState, {
        lane: 'mixed', backend: 'github', mode: 'push', ownsRemoteBranch: true,
        branch: 'cloud-run/mixed', sha: pushedSha, preset: 'auto', status: 'dispatched',
      });
      recordLaneRun(pushedLaneState, {
        lane: 'mixed', backend: 'github', mode: 'dispatch', ownsRemoteBranch: false,
        branch: 'cloud-run/mixed', sha: targetSha, preset: 'ts', status: 'dispatched',
      });
      const mixed = loadState(pushedLaneState).lanes.mixed;
      assert.equal(mixed.ownsRemoteBranch, true);
      assert.equal(mixed.ownedBranch?.sha, pushedSha);
    });
  });
});

test('push --wait --cleanup uses atomic lease, skips cleanup if superseded, and refuses drifted remote delete', async () => {
  await withTempDir(async (dir) => {
    const sha1 = '2222222222222222222222222222222222222222';
    const sha2 = '3333333333333333333333333333333333333333';
    let remoteSha = '';
    const pushCalls = [];
    const stateFile = join(dir, 'state.json');
    const cacheDir = join(dir, 'cache');

    const fakeGit = (args) => {
      if (args[0] === 'rev-parse') return sha1;
      if (args[0] === 'remote') return 'https://github.com/LTplus-AG/ifc-lite.git';
      if (args[0] === 'ls-remote') return remoteSha ? `${remoteSha}\trefs/heads/cloud-run/lease-lane\n` : '';
      if (args[0] === 'push') {
        pushCalls.push(args);
        if (args[3] === ':refs/heads/cloud-run/lease-lane') remoteSha = '';
        else remoteSha = sha1;
        return '';
      }
      throw new Error(`Unexpected git args: ${args.join(' ')}`);
    };

    let pollCount = 0;
    await withMockServer((req, res) => {
      pollCount += 1;
      if (req.url.includes('/actions/workflows/cloud-check.yml/runs?branch=cloud-run%2Flease-lane&event=push')) {
        if (pollCount === 1) {
          // Pre-push snapshot has an older completed run for the SAME sha1 (repeated SHA).
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            workflow_runs: [{ id: 800, event: 'push', head_branch: 'cloud-run/lease-lane', head_sha: sha1, status: 'completed', conclusion: 'success', created_at: new Date().toISOString() }],
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          workflow_runs: [
            { id: 800, event: 'push', head_branch: 'cloud-run/lease-lane', head_sha: sha1, status: 'completed', conclusion: 'success', created_at: new Date().toISOString() },
            { id: 801, event: 'push', head_branch: 'cloud-run/lease-lane', head_sha: sha1, status: 'completed', conclusion: 'success', created_at: new Date().toISOString() },
          ],
        }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    }, async (apiBase) => {
      // Case A: normal push + wait + lease cleanup (must skip prior run 800, match 801, lease-push and lease-delete).
      const capA = captureIo();
      const codeA = await runCloudCli([
        '--lane', 'lease-lane', '--sha', sha1, '--wait', '--cleanup',
        '--poll-interval', '0.01', '--timeout', '5',
        '--state-file', stateFile, '--cache-dir', cacheDir, '--api-base', apiBase, '--json',
      ], { io: capA.io, git: fakeGit, noAuth: true, sleep: () => Promise.resolve() });
      assert.equal(codeA, 0, capA.stderr);
      const outA = JSON.parse(capA.stdout);
      assert.equal(outA.run.id, 801, 'must ignore prior repeated-SHA run 800');
      assert.deepEqual(pushCalls, [
        ['push', '--force-with-lease=refs/heads/cloud-run/lease-lane:', 'origin', `${sha1}:refs/heads/cloud-run/lease-lane`],
        ['push', `--force-with-lease=refs/heads/cloud-run/lease-lane:${sha1}`, 'origin', ':refs/heads/cloud-run/lease-lane'],
      ]);
      assert.equal(loadState(stateFile).lanes['lease-lane'].ownsRemoteBranch, false);

      // Case B: if a newer generation supersedes the lane while waiting, cleanup MUST NOT delete the newer branch.
      pushCalls.length = 0;
      remoteSha = '';
      pollCount = 0;
      let supersededDuringWait = false;
      const capB = captureIo();
      const codeB = await runCloudCli([
        '--lane', 'lease-lane', '--sha', sha1, '--wait', '--cleanup',
        '--poll-interval', '0.01', '--timeout', '5',
        '--state-file', stateFile, '--cache-dir', cacheDir, '--api-base', apiBase, '--json',
      ], {
        io: capB.io,
        git: fakeGit,
        fetchImpl: async (url, init) => {
          if (pushCalls.length === 1 && !supersededDuringWait) {
            supersededDuringWait = true;
            recordLaneRun(stateFile, {
              lane: 'lease-lane', backend: 'github', mode: 'push', ownsRemoteBranch: true,
              sha: sha2, preset: 'auto', status: 'dispatched',
            });
            remoteSha = sha2;
          }
          return globalThis.fetch(url, init);
        },
        noAuth: true,
        sleep: () => Promise.resolve(),
      });
      assert.equal(codeB, 0, capB.stderr);
      const outB = JSON.parse(capB.stdout);
      assert.equal(outB.cleanup.skipped, true, 'must skip cleanup when superseded by newer generation');
      assert.equal(pushCalls.length, 1, 'must NOT issue a delete push after superseding');
      assert.equal(remoteSha, sha2, 'newer generation remote branch must remain intact');

      // Case C: explicit cleanup refuses if remote SHA drifted from owned state SHA.
      remoteSha = '4444444444444444444444444444444444444444';
      await assert.rejects(
        () => runCloudCli(['cleanup', '--lane', 'lease-lane', '--state-file', stateFile], { io: captureIo().io, git: fakeGit }),
        /does not match owned SHA/i,
      );

      // Case D: cancel refuses when no correlated run matches the tracked invocation (never cancels unrelated runs[0]).
      await assert.rejects(
        () => runCloudCli([
          'cancel', '--lane', 'lease-lane', '--state-file', stateFile,
          '--cache-dir', cacheDir, '--api-base', apiBase,
        ], { io: captureIo().io, git: fakeGit, noAuth: true }),
        /No correlated GitHub Actions run found/i,
      );
    });
  });
});

test('cloud-check.yml enforces cloud-run/* cache scope, strict lane validation, pinned checkout_sha, and root Turbo pnpm test --filter', () => {
  const wf = readFileSync(join(REPO_ROOT, '.github/workflows/cloud-check.yml'), 'utf8');
  assert.match(wf, /branches:\s*\n\s*-\s*'cloud-run\/\*\*'/);
  assert.doesNotMatch(wf, /branches:[\s\S]*'cloud\/\*'/);
  assert.match(wf, /Refusing to run cloud-check outside refs\/heads\/cloud-run\/<lane>/);
  assert.match(wf, /startsWith\(github\.ref, 'refs\/heads\/cloud-run\/'\) && needs\.plan\.outputs\.run_ts == 'true'/);
  assert.match(wf, /startsWith\(github\.ref, 'refs\/heads\/cloud-run\/'\) && needs\.plan\.outputs\.run_rust == 'true'/);
  assert.match(wf, /startsWith\(github\.ref, 'refs\/heads\/cloud-run\/'\) && needs\.plan\.outputs\.run_wasm == 'true'/);
  assert.match(wf, /Invalid lane value/);
  assert.match(wf, /Refusing multiline value in GITHUB_OUTPUT/);
  assert.match(wf, /format\('cloud-run\/\{0\}', inputs\.lane \|\| github\.ref_name\) \|\| github\.ref_name/);
  assert.match(wf, /fetch-depth:\s*\$\{\{\s*needs\.plan\.outputs\.base_sha != '' && '0' \|\| '1'\s*\}\}/);
  assert.match(wf, /checkout_sha:/);
  assert.doesNotMatch(wf, /needs\.plan\.outputs\.checkout_ref/);
  assert.match(wf, /pnpm test "\$\{filter_args\[@\]\}" --dry-run=json/);
  assert.match(wf, /pnpm test "\$\{filter_args\[@\]\}"/);
  assert.match(wf, /pnpm test --filter='!@ifc-lite\/viewer'/);
  assert.match(wf, /pnpm build --filter=@ifc-lite\/renderer/);
  assert.doesNotMatch(wf, /pnpm --filter "\$CHECK_FILTER" test/);
  assert.match(wf, /Turbo filter '.*' matched 0 test tasks/);
});

test('loadState rejects malformed array lanes instead of corrupting state', async () => {
  await withTempDir((dir) => {
    const stateFile = join(dir, 'state.json');
    writeFileSync(stateFile, JSON.stringify({ version: 1, lanes: [] }));
    assert.throws(() => loadState(stateFile), /plain object "lanes"/i);
  });
});
