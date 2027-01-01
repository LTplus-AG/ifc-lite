/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Executable proof for `scripts/release-tag-commit.mjs` and for the two
 * `git tag` call sites in `.github/workflows/release.yml` that consume it.
 *
 * Every case drives a REAL throwaway git repository. The defect (#3209) is
 * "`git tag` with no object tags the checkout HEAD", so a test that stubbed
 * git away would prove nothing about the thing that broke: on v6.0.1 the tag
 * landed on `a5ba0d80` ("test(mcp): a 627-line tool surface with no test
 * file") because that was the HEAD of the run that happened to reach the
 * tagging step, fourteen minutes after the version commit `989da893`.
 *
 * The workflow-seam cases below RUN the two releasing steps of `release.yml`
 * rather than restating them, so editing the workflow back to the objectless
 * spelling reddens this file.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import { resolveVersionCommit, tagTarget } from './release-tag-commit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(here, 'release-tag-commit.mjs');
const releaseWorkflow = join(here, '..', '.github', 'workflows', 'release.yml');

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function newRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), 'ifclite-tag-commit-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'test']);
  return repo;
}

/**
 * Commit a manifest at `version`, optionally with extra fields so a commit can
 * touch the file without moving the version — the `1.16.7` shape, where 35
 * commits sit between where the tag points and where the version was set.
 */
function commitVersion(repo, rel, version, message, extra = {}) {
  const abs = join(repo, rel);
  mkdirSync(dirname(abs), { recursive: true });
  if (rel.endsWith('.toml')) {
    const extraLines = Object.entries(extra)
      .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
      .join('\n');
    writeFileSync(
      abs,
      `[package]\nname = "ifc-lite-python"\nversion = "${version}"\nrust-version = "1.80"\n${extraLines ? `${extraLines}\n` : ''}\n[dependencies]\npyo3 = { version = "0.29" }\n`,
    );
  } else {
    writeFileSync(abs, `${JSON.stringify({ name: 'pkg', version, ...extra }, null, 2)}\n`);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

function commitUnrelated(repo, message) {
  writeFileSync(join(repo, `${message.replace(/\W/g, '_')}.txt`), `${message}\n`);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

test('resolves the commit that BUMPED TO the version, not the newest commit reporting it', (t) => {
  // The live `v1.16.7` damage, in miniature: the version is SET once, then the
  // manifest is touched again without the version moving. The tag belongs on
  // the bump, not on the last commit that happened to touch the file, and
  // certainly not on HEAD.
  const repo = newRepo(t);
  commitVersion(repo, 'package.json', '1.16.6', 'earlier');
  const bump = commitVersion(repo, 'package.json', '1.16.7', 'chore: version packages');
  commitVersion(repo, 'package.json', '1.16.7', 'fix(release): publish clash before geometry', { sideEffects: false });
  commitUnrelated(repo, 'unrelated head');

  assert.equal(resolveVersionCommit(repo, 'package.json', '1.16.7'), bump);
  assert.notEqual(resolveVersionCommit(repo, 'package.json', '1.16.7'), git(repo, ['rev-parse', 'HEAD']));
});

test('the `git log -S` trap: the string-count spelling names the NEXT bump, this one does not', (t) => {
  // Named in #3209: `git log -S'"version": "6.0.0"'` returns the 6.0.1 bump,
  // because `-S` matches where the string COUNT changed — the commit that
  // REMOVED the 6.0.0 line qualifies exactly as much as the one that added it.
  // This case exists to keep that implementation from creeping back.
  const repo = newRepo(t);
  const v600 = commitVersion(repo, 'package.json', '6.0.0', 'chore: version packages (6.0.0)');
  const v601 = commitVersion(repo, 'package.json', '6.0.1', 'chore: version packages (6.0.1)');

  const dashS = git(repo, ['log', '--format=%H', '-S', '"version": "6.0.0"', '--', 'package.json'])
    .split('\n')
    .filter(Boolean);
  assert.ok(dashS.includes(v601), 'precondition: -S really does name the 6.0.1 bump for the 6.0.0 string');

  assert.equal(resolveVersionCommit(repo, 'package.json', '6.0.0'), v600);
  assert.equal(resolveVersionCommit(repo, 'package.json', '6.0.1'), v601);
});

test('a version set, abandoned, then set again resolves to the LATEST bump to it', (t) => {
  const repo = newRepo(t);
  commitVersion(repo, 'package.json', '2.0.0', 'first 2.0.0');
  commitVersion(repo, 'package.json', '1.9.0', 'reverted');
  const again = commitVersion(repo, 'package.json', '2.0.0', 'second 2.0.0');
  commitUnrelated(repo, 'later');
  assert.equal(resolveVersionCommit(repo, 'package.json', '2.0.0'), again);
});

test('a version that no commit ever carried is a hard failure, not a guess', (t) => {
  const repo = newRepo(t);
  commitVersion(repo, 'package.json', '1.0.0', 'only version');
  assert.throws(() => resolveVersionCommit(repo, 'package.json', '9.9.9'), /9\.9\.9/);
});

test('server-bin resolves independently of the root manifest', (t) => {
  // The two versions are usually different and therefore different commits;
  // `release.yml` resolves each from its own manifest.
  const repo = newRepo(t);
  commitVersion(repo, 'package.json', '6.0.0', 'root 6.0.0');
  const sb = commitVersion(repo, 'packages/server-bin/package.json', '1.16.7', 'server-bin 1.16.7');
  const root = commitVersion(repo, 'package.json', '6.0.1', 'root 6.0.1');
  assert.equal(resolveVersionCommit(repo, 'packages/server-bin/package.json', '1.16.7'), sb);
  assert.equal(resolveVersionCommit(repo, 'package.json', '6.0.1'), root);
});

test('tagTarget reads the commit a tag names, and null when there is no such tag', (t) => {
  const repo = newRepo(t);
  const c = commitVersion(repo, 'package.json', '1.0.0', 'v1');
  commitUnrelated(repo, 'head');
  git(repo, ['tag', 'v1.0.0', c]);
  assert.equal(tagTarget(repo, 'v1.0.0'), c);
  assert.equal(tagTarget(repo, 'v9.9.9'), null);
});

/** Run the CLI in `repo`; returns `{ status, stdout, stderr }`. */
function runCli(repo, args) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

test('the CLI prints the resolved commit and nothing else', (t) => {
  const repo = newRepo(t);
  const bump = commitVersion(repo, 'package.json', '1.0.0', 'bump');
  commitUnrelated(repo, 'head');
  const { status, stdout } = runCli(repo, ['package.json', '1.0.0', 'v1.0.0']);
  assert.equal(status, 0);
  assert.equal(stdout.trim(), bump);
});

test('an EXISTING tag on a different commit fails the run rather than being quietly reused', (t) => {
  // The second half of the maintainer's ask on #3209: the live `v1.16.7`
  // damage must surface as a red job the next time a run touches it, not be
  // silently corrected. A tag that is absent is a visible problem; a tag on
  // the wrong commit is a silent one, and everything downstream treats it as
  // authoritative.
  const repo = newRepo(t);
  const bump = commitVersion(repo, 'package.json', '1.16.7', 'bump');
  const wrong = commitUnrelated(repo, 'unrelated');
  git(repo, ['tag', 'v1.16.7', wrong]);
  const { status, stderr } = runCli(repo, ['package.json', '1.16.7', 'v1.16.7']);
  assert.notEqual(status, 0, 'a tag on the wrong commit must fail the step');
  assert.match(stderr, new RegExp(wrong));
  assert.match(stderr, new RegExp(bump));
});

test('an existing tag ALREADY on the right commit is idempotent, not an error', (t) => {
  const repo = newRepo(t);
  const bump = commitVersion(repo, 'package.json', '1.16.7', 'bump');
  commitUnrelated(repo, 'later');
  git(repo, ['tag', 'v1.16.7', bump]);
  const { status, stdout } = runCli(repo, ['package.json', '1.16.7', 'v1.16.7']);
  assert.equal(status, 0);
  assert.equal(stdout.trim(), bump);
});

/**
 * The YAML seam.
 *
 * These take the two releasing steps out of `release.yml` and run them whole
 * against a throwaway repository whose HEAD is deliberately NOT the version
 * commit — the production shape of #3209. `git` is real, down to the push;
 * only `gh` is a double, since it would create a GitHub release.
 */
function releaseStep(name) {
  const { jobs } = parse(readFileSync(releaseWorkflow, 'utf8'));
  const step = Object.values(jobs).flatMap((job) => job.steps ?? []).find((s) => s.name === name);
  assert.ok(step, `release.yml must have a step named "${name}"`);
  return step.run;
}

// Logs every call. `release view` fails, i.e. the release does not exist yet.
const FAKE_GH = `#!/bin/sh
echo "$1 $2 $3 $4" >> "$GH_LOG"
[ "$2" != view ]
`;

/** A repo carrying the script, a 6.0.1 bump, a LATER unrelated HEAD, and an origin. */
function seamRepo(t, { stepName, manifest, versionVar }) {
  const repo = newRepo(t);
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  copyFileSync(scriptPath, join(repo, 'scripts', 'release-tag-commit.mjs'));
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'scripts']);
  const bump = commitVersion(repo, manifest, '6.0.1', 'chore: version packages');
  const head = commitUnrelated(repo, 'test(mcp): a 627-line tool surface with no test file');
  assert.notEqual(bump, head, 'precondition: HEAD is a later, unrelated commit');
  // Untracked, so the step never sees it, and removed with the repo.
  const seam = join(repo, 'seam');
  mkdirSync(seam);
  const origin = join(seam, 'origin.git');
  git(repo, ['init', '-q', '--bare', origin]);
  git(repo, ['remote', 'add', 'origin', origin]);
  writeFileSync(join(seam, 'gh'), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(seam, 'step.sh'), releaseStep(stepName));
  const ghLog = join(seam, 'gh.log');
  const runStep = () =>
    execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', join(seam, 'step.sh')], {
      cwd: repo,
      env: { ...process.env, PATH: `${seam}${delimiter}${process.env.PATH}`, GH_LOG: ghLog, [versionVar]: '6.0.1' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  /** `[tag, commit]` for every tag in `where`. */
  const tags = (where) =>
    git(where, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/tags'])
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' '));
  return { repo, origin, bump, head, runStep, tags, ghLog };
}

for (const [label, stepName, manifest, versionVar, tag, expectsGh] of [
  ['root', 'Create GitHub Release', 'package.json', 'VERSION', 'v6.0.1', true],
  ['server-bin', 'Create server-bin binary release', 'packages/server-bin/package.json', 'SB_VERSION', 'server-v6.0.1', true],
  ['ifclite-geom', 'Tag ifclite-geom PyPI release', 'rust/python/Cargo.toml', 'PY_VERSION', 'ifclite-geom-v6.0.1', false],
]) {
  test(`release.yml's ${label} step tags and pushes the version commit, not the checkout HEAD`, (t) => {
    const { repo, origin, bump, runStep, tags, ghLog } = seamRepo(t, { stepName, manifest, versionVar });
    runStep();
    // Every tag the step made, so a second, objectless one cannot ride along.
    assert.deepEqual(tags(repo), [[tag, bump]], `the ${label} tag must name the commit the version was published from`);
    assert.deepEqual(tags(origin), [[tag, bump]], 'the pushed tag must be the same one');
    if (expectsGh) {
      assert.equal(readFileSync(ghLog, 'utf8'), `release view ${tag} \nrelease create ${tag} --verify-tag\n`);
    }
  });

  test(`release.yml's ${label} step fails loudly when the tag already names a different commit`, (t) => {
    const { repo, origin, head, runStep, tags } = seamRepo(t, { stepName, manifest, versionVar });
    git(repo, ['tag', tag, head]);
    // `-e` must kill the STEP here: the `$( )` substitution's non-zero status
    // is the step's status, and `|| true` on the `git tag` line must not
    // rescue it. A wrong tag surviving into `git push` is the defect itself.
    assert.throws(runStep);
    assert.deepEqual(tags(repo), [[tag, head]], 'the wrong tag is left alone, not rewritten');
    assert.deepEqual(tags(origin), [], 'and it is never pushed');
  });
}

test('release.yml ifclite-geom step skips idempotently when the tag already exists on origin', (t) => {
  const { repo, origin, bump, runStep, tags } = seamRepo(t, {
    stepName: 'Tag ifclite-geom PyPI release',
    manifest: 'rust/python/Cargo.toml',
    versionVar: 'PY_VERSION',
  });
  git(repo, ['tag', 'ifclite-geom-v6.0.1', bump]);
  git(repo, ['push', '-q', 'origin', 'ifclite-geom-v6.0.1']);
  runStep();
  assert.deepEqual(tags(origin), [['ifclite-geom-v6.0.1', bump]]);
});

test('neither `git tag` in release.yml is objectless', () => {
  // The ratchet for #3209 itself. `git tag <name>` with no commit-ish tags the
  // current checkout HEAD, which is the TRIGGERING commit of the run — not the
  // commit the version was published from.
  const lines = readFileSync(releaseWorkflow, 'utf8').split('\n');
  const objectless = lines
    .map((l, i) => [i + 1, l.trim()])
    // @source-text-assertion-ok lints `git tag` lines nobody has written yet; the two that exist are run above
    .filter(([, l]) => /^git tag\s/.test(l))
    .filter(([, l]) => {
      // `git tag <name> <commit-ish>` — two operands after the subcommand,
      // ignoring a trailing `|| true` and any comment.
      const operands = l
        .replace(/\s*(\|\||#).*$/, '')
        .trim()
        .split(/\s+/)
        .slice(2);
      return operands.length < 2;
    });
  assert.deepEqual(objectless, [], 'every `git tag` in release.yml must name the commit explicitly');
});
