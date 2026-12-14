/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two snapshots `scripts/check-changeset-bump.mjs` compares: find the last
 * release commit, and read `scripts/api-surface.json` at a git ref or from a
 * file. Each read returns `{ snapshot }` or `{ error }`; the gate decides how
 * to refuse.
 *
 * WHAT IT COMPARES, AND WHY NOT THE OBVIOUS THING
 *
 * The obvious reading of "compare the current surface against the recorded
 * baseline in scripts/api-surface.json" produces a gate that CANNOT FAIL.
 * `scripts/check-api-surface.mjs` extracts the live surface from the built
 * d.ts files and exits 1 unless it deep-equals the committed snapshot (see its
 * final `if (dirty)`), and CI runs it in the node-tests job. So on any tree
 * green enough to reach this gate, "current surface" and "the snapshot" are
 * THE SAME OBJECT, and diffing them is a measurement with a fixed point at
 * zero. Reusing that script's `extractSurface` would also drag in a full
 * `pnpm build`, since it reads each package's built `dist` declarations.
 *
 * So the two sides here are both snapshots, separated in TIME:
 *
 *   baseline = scripts/api-surface.json at the last `chore: version packages`
 *              commit — the release commit that DRAINED .changeset/ (the
 *              message is pinned in .github/workflows/release.yml:267).
 *   current  = scripts/api-surface.json in the working tree.
 *
 * That anchor is chosen because it makes the two populations line up exactly:
 * every changeset now sitting in .changeset/ was written after it, and every
 * byte of surface drift since it is unreleased. Anchoring on the merge base
 * with main instead would only ever see the CURRENT PR's own removal, which is
 * the wrong window for the #3175 failure — that was a BATCH of 90 pending
 * changesets accumulated from dozens of merged PRs, and the release was the
 * first moment anything looked at them together. Anchored at the release, this
 * gate is equally useful on a PR (your removal is in the accumulated drift) and
 * at release time (so is everyone else's).
 */

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

/** Commit subject the changesets action writes (.github/workflows/release.yml:267). */
export const RELEASE_SUBJECT = '^chore: version packages';

/**
 * The last release commit reachable from HEAD.
 *
 * Matched on BOTH the pinned subject and a touch of `.changeset/`, because
 * neither alone is safe: `git log --grep` is line-oriented over the whole
 * message, so a PR body quoting the release title matches it, and plenty of
 * ordinary commits delete a changeset (dc1c71632 removed one to unbreak the
 * Release workflow). The conjunction is what makes this an anchor.
 */
export function releaseAnchor(root) {
  const res = spawnSync(
    'git',
    [
      '-C',
      root,
      'log',
      '-1',
      '--extended-regexp',
      `--grep=${RELEASE_SUBJECT}`,
      '--format=%H',
      'HEAD',
      '--',
      '.changeset',
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) return { error: (res.stderr || '').trim() || `git exited ${res.status}` };
  const sha = res.stdout.trim();
  if (sha) return { sha };
  // Empty output with a ZERO exit is the dangerous one, and it is the case CI
  // hits by default: `actions/checkout` clones at fetch-depth 1, so HEAD has no
  // ancestors, `git log --grep` succeeds and matches nothing, and "no anchor"
  // is indistinguishable from "no drift" unless something asks. Ask.
  const shallow = spawnSync('git', ['-C', root, 'rev-parse', '--is-shallow-repository'], {
    encoding: 'utf8',
  });
  return {
    error: 'no commit in HEAD history matches the release anchor',
    shallow: shallow.status === 0 && shallow.stdout.trim() === 'true',
  };
}

export function readSnapshotAtRef(root, ref) {
  const res = spawnSync('git', ['-C', root, 'show', `${ref}:scripts/api-surface.json`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    return { error: (res.stderr || '').trim() || `git show exited ${res.status}` };
  }
  try {
    return { snapshot: JSON.parse(res.stdout) };
  } catch (err) {
    return { error: `${ref}:scripts/api-surface.json is not valid JSON: ${err.message}` };
  }
}

export function readSnapshotFile(path) {
  try {
    return { snapshot: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (err) {
    return { error: `${path}: ${err.message}` };
  }
}
