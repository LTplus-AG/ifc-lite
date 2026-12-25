/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCloudRunArgs, runCloudCli } from './cloud-run.mjs';
import {
  buildSupersedeRefspec,
  cloudRunBranchFor,
  cloudRunRefFor,
  loadState,
  parseGitHubRepoFromRemoteUrl,
  recordLaneRun,
  sanitizeLane,
} from './lib/cloud-run-state.mjs';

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

test('lane sanitization rejects unsafe refs and maps safely to refs/heads/cloud-run/<lane>', () => {
  assert.equal(sanitizeLane('Track-B_1.0'), 'track-b_1.0');
  assert.equal(cloudRunBranchFor('Track-B'), 'cloud-run/track-b');
  assert.equal(cloudRunRefFor('Track-B'), 'refs/heads/cloud-run/track-b');
  assert.equal(cloudRunBranchFor('lane-1').startsWith('cloud-run/'), true);
  assert.equal(cloudRunBranchFor('lane-1').startsWith('cloud/'), false);

  for (const bad of ['', '  ', '../escape', 'cloud/lane', 'a/b', '-leading', '.hidden', 'foo.lock', 'bad space', 'bad$char']) {
    assert.throws(() => sanitizeLane(bad), `expected "${bad}" to be rejected`);
  }
});

test('auto-supersede refspec and remote URL parsing work for HTTPS and SSH', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(
    buildSupersedeRefspec(sha, 'Geometry-Fix'),
    `${sha}:refs/heads/cloud-run/geometry-fix`,
  );
  assert.throws(() => buildSupersedeRefspec('not-a-sha', 'lane-a'));

  assert.equal(parseGitHubRepoFromRemoteUrl('https://github.com/LTplus-AG/ifc-lite.git'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('git@github.com:LTplus-AG/ifc-lite.git'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('ssh://git@github.com/LTplus-AG/ifc-lite'), 'LTplus-AG/ifc-lite');
  assert.equal(parseGitHubRepoFromRemoteUrl('https://gitlab.example.com/a/b.git'), null);
});

test('CLI argument parser validates presets, backends, subcommands, and defaults', () => {
  const parsed = parseCloudRunArgs([
    '--lane', 'lane-alpha',
    '--sha', 'deadbeef',
    '--preset', 'rust',
    '--crates', 'ifc-lite-geometry',
    '--base', '1234567',
    '--wait',
    '--cleanup',
    '--dry-run',
  ]);
  assert.equal(parsed.command, 'run');
  assert.equal(parsed.backend, 'github');
  assert.equal(parsed.lane, 'lane-alpha');
  assert.equal(parsed.preset, 'rust');
  assert.equal(parsed.crates, 'ifc-lite-geometry');
  assert.equal(parsed.baseSha, '1234567');
  assert.equal(parsed.wait, true);
  assert.equal(parsed.cleanup, true);
  assert.equal(parsed.dryRun, true);

  assert.equal(parseCloudRunArgs(['status', '--lane', 'lane-alpha']).command, 'status');
  assert.equal(parseCloudRunArgs(['cancel', '--lane', 'lane-alpha']).command, 'cancel');
  assert.equal(parseCloudRunArgs(['cleanup', '--lane', 'lane-alpha']).command, 'cleanup');

  assert.throws(() => parseCloudRunArgs(['--preset', 'bogus']));
  assert.throws(() => parseCloudRunArgs(['--backend', 'aws']));
  assert.throws(() => parseCloudRunArgs(['unknown-cmd']));
});

test('state tracking atomically records lane history when a lane is superseded', async () => {
  await withTempDir((dir) => {
    const statePath = join(dir, 'state.json');
    recordLaneRun(statePath, {
      lane: 'perf-lane',
      backend: 'github',
      sha: '1111111111111111111111111111111111111111',
      preset: 'ts',
      status: 'dispatched',
    });
    recordLaneRun(statePath, {
      lane: 'perf-lane',
      backend: 'github',
      sha: '2222222222222222222222222222222222222222',
      preset: 'rust',
      status: 'dispatched',
    });

    const state = loadState(statePath);
    assert.equal(state.lanes['perf-lane'].sha, '2222222222222222222222222222222222222222');
    assert.equal(state.lanes['perf-lane'].preset, 'rust');
    assert.equal(state.lanes['perf-lane'].history.length, 1);
    assert.equal(state.lanes['perf-lane'].history[0].sha, '1111111111111111111111111111111111111111');
  });
});

test('GitHub dry-run end-to-end execution produces valid JSON plan without mutating remote', async () => {
  await withTempDir(async (dir) => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const gitCalls = [];
    const fakeGit = (args) => {
      gitCalls.push(args);
      if (args[0] === 'rev-parse') return sha;
      if (args[0] === 'remote') return 'https://github.com/LTplus-AG/ifc-lite.git';
      throw new Error(`Unexpected mutating git call in dry-run: ${args.join(' ')}`);
    };

    const ghCap = captureIo();
    const ghCode = await runCloudCli([
      '--lane', 'dry-lane',
      '--sha', 'HEAD',
      '--preset', 'ts',
      '--dry-run',
      '--json',
      '--state-file', join(dir, 'state.json'),
    ], { io: ghCap.io, git: fakeGit });
    assert.equal(ghCode, 0, ghCap.stderr);
    const ghPlan = JSON.parse(ghCap.stdout);
    assert.equal(ghPlan.ref, 'refs/heads/cloud-run/dry-lane');
    assert.equal(ghPlan.commands[0], `git push --force origin ${sha}:refs/heads/cloud-run/dry-lane`);
    assert.equal(existsSync(join(dir, 'state.json')), false, 'dry-run must not write state');
  });
});

test('GitHub run --wait --cleanup polls via gh-cache ETag and cleans up remote branch', async () => {
  await withTempDir(async (dir) => {
    const sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const gitCalls = [];
    const fakeGit = (args) => {
      gitCalls.push(args);
      if (args[0] === 'rev-parse') return sha;
      if (args[0] === 'remote') return 'https://github.com/LTplus-AG/ifc-lite.git';
      if (args[0] === 'push') return '';
      throw new Error(`Unexpected git args: ${args.join(' ')}`);
    };

    let polls = 0;
    const server = http.createServer((req, res) => {
      polls += 1;
      const completed = polls >= 2;
      const body = JSON.stringify({
        workflow_runs: [{
          id: 98765,
          head_sha: sha,
          status: completed ? 'completed' : 'in_progress',
          conclusion: completed ? 'success' : null,
          html_url: 'https://github.com/LTplus-AG/ifc-lite/actions/runs/98765',
        }],
      });
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"poll-${polls}"` });
      res.end(body);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const apiBase = `http://127.0.0.1:${port}`;

    try {
      const cap = captureIo();
      const stateFile = join(dir, 'state.json');
      const cacheDir = join(dir, 'gh-cache');
      const code = await runCloudCli([
        '--lane', 'live-lane',
        '--sha', sha,
        '--preset', 'ts',
        '--wait',
        '--cleanup',
        '--poll-interval', '0.01',
        '--timeout', '5',
        '--state-file', stateFile,
        '--cache-dir', cacheDir,
        '--api-base', apiBase,
        '--json',
      ], {
        io: cap.io,
        git: fakeGit,
        noAuth: true,
        sleep: () => Promise.resolve(),
      });

      assert.equal(code, 0, cap.stderr);
      const out = JSON.parse(cap.stdout);
      assert.equal(out.run.id, 98765);
      assert.equal(out.run.conclusion, 'success');
      assert.deepEqual(
        gitCalls.filter((c) => c[0] === 'push'),
        [
          ['push', '--force', 'origin', `${sha}:refs/heads/cloud-run/live-lane`],
          ['push', 'origin', '--delete', 'cloud-run/live-lane'],
        ],
      );
      const saved = loadState(stateFile);
      assert.equal(saved.lanes['live-lane'].runId, 98765);
      assert.equal(saved.lanes['live-lane'].conclusion, 'success');
      assert.ok(saved.lanes['live-lane'].cleanedUpAt);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
