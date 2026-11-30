/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What `changeset publish` actually did, and what the npm verifier should do
 * about it.
 *
 * WHY THIS EXISTS. "Verify npm publish" (release.yml) re-derived every
 * expected version from package.json and polled npm for each package in turn,
 * 12 tries x 20 s apiece. On 2026-11-29 (Release runs 46256234582,
 * 46261481714, 46307768159) `changeset publish` put out 11 of 35 packages,
 * three PUTs came back E404 (no trusted publisher configured yet) and the
 * other 21 were never attempted. The verifier then spent ~4 minutes on every
 * one of the 24 missing packages, hit its 60-minute timeout, and held the
 * `queue: max` concurrency group the whole time, so the next Release runs
 * queued behind a verdict the publish step had already given.
 *
 * So `scripts/release-all.mjs` now records the npm half's outcome (exit code,
 * the packages changesets reported as published, the ones it reported as
 * failed, with npm's reason) and the verifier reads it:
 *
 *   - a failed publish is never polled: each package is asked about once, so
 *     the report can say which went out, which failed and which were never
 *     attempted, and the verifier exits 1;
 *   - otherwise only the packages THIS run published are polled up front,
 *     since they are the only ones whose metadata can still be propagating;
 *   - everything else is asked once. It was either already on npm before this
 *     run (changesets skips those), or it is missing; a miss joins the same
 *     shared polling deadline, so one transient registry error cannot fail a
 *     healthy release.
 *
 * The #3181 recovery re-run still gets a full check: npm has nothing left to
 * publish by then, the result says so, and every package is asked once.
 */

/** Strip ANSI escape sequences (colours, cursor moves, the spinner's ESC[1G ESC[J). */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

// `@scope/name@1.2.3` or `name@1.2.3`, optionally with a prerelease/build tag.
const SPEC = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@(\d+\.\d+\.\d+(?:[-+][\w.+-]*)?)$/i;

/** `{ name, version }` for a bare package spec line, else null. */
export function parseSpec(line) {
  const m = SPEC.exec(line.trim());
  return m ? { name: m[1], version: m[2] } : null;
}

/**
 * Read `changeset publish` output into the packages it published and the ones
 * it failed to publish.
 *
 * Two layouts are understood, because the CLI changed its printer:
 *
 *   changesets v3 (clack):           changesets v2:
 *     ◇  Successfully published:       🦋  success packages published successfully:
 *     @ifc-lite/a@1.0.0                🦋  @ifc-lite/a@1.0.0
 *     Some packages failed to publish: 🦋  error packages failed to publish:
 *     @ifc-lite/b@1.0.0                🦋  @ifc-lite/b@1.0.0
 *     └ E404: Not Found - PUT …
 *
 * Only lines inside one of those two sections count. In particular the
 * "These packages will be published as they were not found in the registry"
 * list that precedes the publish is a PLAN, not a result, and is ignored.
 */
export function parseChangesetPublishOutput(text) {
  const published = [];
  const failed = [];
  let section = null;
  let lastFailed = null;
  for (const raw of stripAnsi(String(text ?? '')).split(/\r?\n/)) {
    const trimmed = raw.trim();
    // The v3 failure reason hangs off the package line with a box-drawing `└`.
    if (section === 'failed' && trimmed.startsWith('└')) {
      if (lastFailed && !lastFailed.reason) lastFailed.reason = trimmed.replace(/^└\s*/, '');
      continue;
    }
    // Drop the decorations both printers put in front: 🦋, spinner glyphs, bars.
    const line = trimmed.replace(/^[^\w@]+/u, '').trim();
    if (/successfully published:?$|packages published successfully:?$/i.test(line)) {
      section = 'published';
      continue;
    }
    if (/failed to publish:?$/i.test(line)) {
      section = 'failed';
      lastFailed = null;
      continue;
    }
    if (/^(creating git tags|created git tags|exited with code|ELIFECYCLE)/i.test(line)) {
      section = null;
      continue;
    }
    if (!section || line === '') continue;
    const spec = parseSpec(line);
    if (spec) {
      if (section === 'published') {
        published.push(spec);
      } else {
        lastFailed = { ...spec, reason: null };
        failed.push(lastFailed);
      }
      continue;
    }
    // Any other text ends a published list (v3 prints nothing between the
    // list and the next header but a cursor reset). A failed list carries
    // npm's multi-line explanation, so free text inside it is kept as noise.
    if (section === 'published') section = null;
  }
  return { published, failed };
}

/** The JSON release-all.mjs writes and the verifier reads. */
export function buildPublishResult({ exitCode, output }) {
  const { published, failed } = parseChangesetPublishOutput(output);
  return { schema: 1, exitCode, published, failed };
}

const fmt = (p) => `${p.name}@${p.version}`;

/**
 * Decide what the verifier does, before it asks npm anything.
 *
 * @param {object} input
 * @param {Array<{name:string,version:string}>} input.packages  publishable workspace packages
 * @param {string} [input.outcome]        `steps.changesets.outcome` from the Release job ('' when unknown)
 * @param {string} [input.releaseResult]  `needs.release.result` ('' when unknown)
 * @param {string} [input.resultJson]     the recorded publish result, as a JSON string ('' when absent)
 * @returns {{ fatal: string[], failedPackages: Array<object>, publishedNow: Array<object>, poll: Array<object>, checkOnce: Array<object>, notes: string[] }}
 *   A non-empty `fatal` means the release has already failed: nothing is
 *   polled, but every package is still asked about ONCE (`checkOnce` holds them
 *   all) so the report can say which went out, which failed and which were
 *   never attempted, and the verifier then exits 1.
 *   Otherwise `poll` is what this run published, and a `checkOnce` package
 *   that misses its single query joins the same shared polling deadline.
 */
export function planNpmVerification(input) {
  const plan = planInner(input);
  if (plan.fatal.length > 0) {
    plan.poll = [];
    plan.checkOnce = [...input.packages];
  }
  return plan;
}

function planInner({ packages, outcome = '', releaseResult = '', resultJson = '' }) {
  const plan = { fatal: [], failedPackages: [], publishedNow: [], poll: [], checkOnce: [], notes: [] };
  let result = null;
  if (resultJson && resultJson.trim() !== '') {
    try {
      result = JSON.parse(resultJson);
    } catch (error) {
      plan.fatal.push(`the recorded npm publish result is not valid JSON (${error.message}); refusing to guess what was published`);
      return plan;
    }
    if (!result || typeof result !== 'object' || !Array.isArray(result.published) || !Array.isArray(result.failed)) {
      plan.fatal.push('the recorded npm publish result has no published/failed lists; refusing to guess what was published');
      return plan;
    }
  }

  if (result) {
    plan.publishedNow = result.published;
    if (result.failed.length > 0) {
      plan.failedPackages = result.failed;
      plan.fatal.push(
        `npm publish failed for ${result.failed.length} package(s): ${result.failed.map(fmt).join(', ')}`,
      );
      return plan;
    }
    if (result.exitCode !== 0) {
      plan.fatal.push(
        `npm publish exited ${result.exitCode} without naming a failed package ` +
          `(published this run: ${result.published.length ? result.published.map(fmt).join(', ') : 'none'}); ` +
          'read the "Create Release Pull Request or Publish" step log of the Release job',
      );
      return plan;
    }
    const publishedNow = new Set(result.published.map(fmt));
    for (const pkg of packages) {
      (publishedNow.has(fmt(pkg)) ? plan.poll : plan.checkOnce).push(pkg);
    }
    const known = new Set(packages.map(fmt));
    const foreign = result.published.filter((p) => !known.has(fmt(p)));
    if (foreign.length > 0) {
      plan.notes.push(`published this run but not a publishable workspace package here: ${foreign.map(fmt).join(', ')}`);
    }
    return plan;
  }

  if (outcome === 'skipped') {
    plan.fatal.push(
      'the Release publish step did not run (outcome "skipped": an earlier step of the Release job failed, ' +
        'or this run was superseded), so nothing was published by this run',
    );
    return plan;
  }
  if (outcome && outcome !== 'success') {
    plan.fatal.push(
      `the Release publish step ended "${outcome}" and recorded no npm publish result, so npm publish never ` +
        'reported (it failed or was skipped before, or was killed during, `changeset publish`); nothing to poll for',
    );
    return plan;
  }
  if (!outcome && releaseResult && releaseResult !== 'success') {
    plan.fatal.push(
      `the Release job ended "${releaseResult}" without recording a publish outcome; nothing to poll for`,
    );
    return plan;
  }
  // No record at all: a local run, or a publish step that succeeded without
  // reaching npm. Poll everything, under the same overall deadline.
  plan.notes.push('no npm publish result recorded; polling every package');
  plan.poll = [...packages];
  return plan;
}
