/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, renameSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = new URL('../.github/workflows/cache-cli-binaries.yml', import.meta.url);
const { jobs, permissions } = parse(readFileSync(workflow, 'utf8'));
const targets = jobs.build.strategy.matrix.include;

test('#13933 ships a native ARM64 musl archive alongside the existing six targets', () => {
  assert.deepEqual(targets.map(row => row.target).sort(), [
    'darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-arm64-musl',
    'linux-x64', 'linux-x64-musl', 'win32-x64',
  ]);
  const arm = targets.find(row => row.target === 'linux-arm64-musl');
  assert.equal(arm.os, 'ubuntu-24.04-arm');
  assert.equal(arm['rust-target'], 'aarch64-unknown-linux-musl');
});

test('#13933 only the owner can start builds and only a matching owner release can publish', () => {
  assert.equal((jobs.build.permissions ?? permissions).contents, 'read');
  assert.equal(jobs.publish.needs, 'build');
  const owner = "github.actor_id == '78563314' && github.actor == 'louistrue' && github.triggering_actor == 'louistrue'";
  const release = "github.event_name == 'release' && startsWith(github.event.release.tag_name, 'cache-cli-v')";
  assert.equal(jobs.publish.if, `${owner} && ${release} && github.event.release.author.id == 78563314`);
  assert.equal(jobs.build.if, `${owner} && ((github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (${release}))`);
});

test('#13933 rejects incomplete or mismatched archives before reading release assets', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cache-binaries-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'release-assets');
  mkdirSync(dir);
  const step = jobs.publish.steps.find(item => item.name === 'Verify Archives and Plan Missing Assets');
  const verify = () => spawnSync('bash', ['-eo', 'pipefail', '-c',
    `gh() { echo reached-release; return 42; }\n${step.run}`], { cwd, encoding: 'utf8' });
  const reject = () => {
    const result = verify();
    assert.equal(result.status, 1, result.stderr);
    assert.doesNotMatch(result.stdout, /reached-release/);
  };
  const arm = 'ifc-build-cache-linux-arm64-musl.tar.gz';
  function add(name) {
    writeFileSync(join(dir, name), name);
    const sum = spawnSync('sha256sum', [name], { cwd: dir });
    assert.equal(sum.status, 0);
    writeFileSync(join(dir, name + '.sha256'), sum.stdout);
  }
  for (const row of targets) {
    const archive = `ifc-build-cache-${row.target}.tar.gz`;
    if (archive !== arm) add(archive);
  }
  reject();
  add(arm);
  assert.equal(verify().status, 42);
  writeFileSync(join(dir, arm), 'corrupt');
  reject();
  add(arm);
  renameSync(join(dir, arm), join(dir, 'ifc-build-cache-other.tar.gz'));
  reject();
});

test('#13933 writes the checksum the publish job expects when sha256sum marks binary mode, as on Windows', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cache-checksum-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const release = join(cwd, 'target/x86_64-pc-windows-msvc/release');
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, 'ifc-build-cache'), 'binary');
  const step = jobs.build.steps.find(item => item.name === 'Create Tarball and Checksum');
  // Git Bash separates the hash and name with " *". RUNNER_ARCH skips the --help smoke run.
  const stubs = `git() { echo 1; }\nsha256sum() { command sha256sum "$1" | sed 's/  / */'; }\n`;
  const packed = spawnSync('bash', ['-eo', 'pipefail', '-c', stubs + step.run], {
    cwd, encoding: 'utf8',
    env: { ...process.env, RUST_TARGET: 'x86_64-pc-windows-msvc', ASSET_TARGET: 'win32-x64', RUNNER_ARCH: 'none', RUNNER_OS: 'Linux' },
  });
  assert.equal(packed.status, 0, packed.stderr);
  const archive = 'ifc-build-cache-win32-x64.tar.gz';
  const expected = spawnSync('sha256sum', [archive], { cwd, encoding: 'utf8' });
  assert.equal(expected.status, 0);
  assert.equal(readFileSync(join(cwd, archive + '.sha256'), 'utf8'), expected.stdout);
});
