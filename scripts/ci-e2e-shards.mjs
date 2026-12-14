#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which spec files each `Viewer E2E smoke (n/SHARD_COUNT)` job runs.
 *
 *   node scripts/ci-e2e-shards.mjs --shard <n>/<SHARD_COUNT>
 *
 * prints one Playwright file filter per line (an anchored, regex-escaped path:
 * Playwright treats positional arguments as regular expressions over the file
 * path), for `pnpm test:e2e:ci "${files[@]}"`.
 *
 * WHY NOT `--shard`. Playwright's `--shard` splits the file list into
 * contiguous blocks of equal test COUNT. The specs here differ a hundredfold
 * in duration, and the alphabetical block holding copc-*, deviation-*,
 * document-text, document-chart-source-6629, entity-context-menu,
 * gaussian-browser-journey ... summed to ~13.8 min against a 13-minute cap
 * (merge-queue run 44788022622, shard 2: 27 passed, 0 failed, killed). The
 * other shards took 3-5 minutes. The cap stays; the split moves.
 *
 * HOW. FILES are the unit (a spec's tests share setup, and the project runs
 * one worker with fullyParallel off, so a file is never split across jobs).
 * They are packed longest-first onto the currently lightest shard (LPT) from
 * the measured durations in TIMINGS_S. A selected file with no timing is NOT
 * dropped: it is placed after the measured ones, each on whichever shard is
 * then lightest, at UNMEASURED_S, so a new spec runs somewhere and the table
 * is re-measured at leisure. A TIMINGS_S entry that no longer matches a
 * selected file makes the CLI refuse (as ci-node-test-shards.mjs does for a
 * stale pin): the file was renamed or dropped from testMatch, and the table
 * is no longer describing the suite. The reverse also refuses: a name in the
 * testMatch alternation that selects no file is a spec deleted or renamed
 * while its name stayed in playwright.config.ts.
 *
 * The planned set is what the `viewer-e2e-ci` `testMatch` regex, read from
 * playwright.config.ts, selects among the files under tests/e2e. Only that
 * directory is walked: the gate's trigger filters cover it, and
 * check-ci-path-coverage rejects a gate script reading inputs outside them
 * (the config's testDir is the wider ./tests). So a spec matching testMatch
 * anywhere else under tests/ would be in no shard, and every shard passes
 * explicit filters. What guarantees the plan equals Playwright's own
 * selection is `--check-list <file>`, which the viewer-e2e job runs on every
 * shard before the tests, on the output of
 * `playwright test --project=viewer-e2e-ci --list`: it exits 1 naming any
 * spec file Playwright selects that the plan lacks, or the plan holds that
 * Playwright does not select.
 *
 * Retry: scripts/ci-shard-retry.mjs reruns `--last-failed` with the same
 * filters, so the failed test ids resolve exactly as they did the first time.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

/**
 * Twelve since #13316's follow-up: at eight, queue batches b-0745..b-0747 ran
 * shards at 9-14 min of job time against the 13-minute test cap, because the
 * suite runs ~30% slower than this table on a busy runner (b-0747 shard 8:
 * 729s of tests where the table says 557s). Twelve plans ~373s a shard.
 */
export const SHARD_COUNT = 12;
export const PROJECT = 'viewer-e2e-ci';
/** Where the project's specs live. Walked alone (not all of tests/): the viewer-e2e job's triggers cover this directory, and ci-path-coverage rejects a gate input outside them. */
const E2E_DIR = 'tests/e2e';

/**
 * Seconds a file's tests take, as the rounded MEDIAN over four successful
 * `Viewer E2E smoke` queue runs of the sum of its list-reporter passing
 * durations (`✓ n [viewer-e2e-ci] › file:line:col › title (12.3s)`). Source
 * runs (all 8 shards each, every job `success`): 48793154658 (b-0726, 4596.6s),
 * 48792468048 (b-0722, 4269.3s), 48791588244 (b-0721, 3849.8s), 48785996287
 * (b-0720, 3082.3s), plus the 3 post-#12980 `cold-load-scene-snapshot.e2e.spec.ts`
 * observations (48792468048 `290.8s`, b-0724 job `150022864541` `358.0s`,
 * b-0730 job `150052840013` `370.4s`, median `358s`); sum of rounded medians
 * across all 88 selected specs is 4445s. `reporter-6729` skips under
 * `E2E_GPU_STRICT=0` (0s). Setup around the tests (fixtures, server) is
 * the same on every shard and is not in these numbers.
 */
export const TIMINGS_S = Object.freeze(Object.fromEntries([
  ["tests/e2e/viewport-hud.e2e.spec.ts", 380],
  ["tests/e2e/cold-load-scene-snapshot.e2e.spec.ts", 358],
  ["tests/e2e/document-text.e2e.spec.ts", 334],
  ["tests/e2e/validation-colors.e2e.spec.ts", 258],
  ["tests/e2e/ortho-depth-nudge.e2e.spec.ts", 208],
  ["tests/e2e/viewer-smoke.e2e.spec.ts", 173],
  ["tests/e2e/command-palette-access.e2e.spec.ts", 162],
  ["tests/e2e/camera-orbit-zoom.e2e.spec.ts", 127],
  ["tests/e2e/rhino-import.e2e.spec.ts", 127],
  ["tests/e2e/saved-clash-reports-6947.e2e.spec.ts", 102],
  ["tests/e2e/ribbon-band-overflow.e2e.spec.ts", 94],
  ["tests/e2e/assistant-check-authoring.e2e.spec.ts", 87],
  ["tests/e2e/compare-impact-6921.e2e.spec.ts", 84],
  ["tests/e2e/semantic-assist.e2e.spec.ts", 84],
  ["tests/e2e/entity-context-menu.e2e.spec.ts", 80],
  ["tests/e2e/command-palette-ux.e2e.spec.ts", 71],
  ["tests/e2e/model-reposition.e2e.spec.ts", 70],
  ["tests/e2e/flow-ai-review.e2e.spec.ts", 68],
  ["tests/e2e/landxml-units-smoke.e2e.spec.ts", 67],
  ["tests/e2e/ortho-axis-views-9501.e2e.spec.ts", 55],
  ["tests/e2e/command-palette-access-extension.e2e.spec.ts", 54],
  ["tests/e2e/gaussian-browser-journey.e2e.spec.ts", 54],
  ["tests/e2e/assistant-report-claims.e2e.spec.ts", 52],
  ["tests/e2e/assistant-context.e2e.spec.ts", 51],
  ["tests/e2e/lists-value-rules.e2e.spec.ts", 51],
  ["tests/e2e/flow-assistant-context.e2e.spec.ts", 50],
  ["tests/e2e/semantic-linked-records.e2e.spec.ts", 49],
  ["tests/e2e/assistant-artifacts.e2e.spec.ts", 47],
  ["tests/e2e/ids-bcf-export.e2e.spec.ts", 47],
  ["tests/e2e/small-file-fast-path.e2e.spec.ts", 47],
  ["tests/e2e/content-storage.e2e.spec.ts", 45],
  ["tests/e2e/retained-browser-never-fetch.e2e.spec.ts", 43],
  ["tests/e2e/rhino-export.e2e.spec.ts", 41],
  ["tests/e2e/visibility-scenarios.e2e.spec.ts", 41],
  ["tests/e2e/review-workspace.e2e.spec.ts", 40],
  ["tests/e2e/ribbon-reachability-5874.e2e.spec.ts", 35],
  ["tests/e2e/document-chart-source-6629.e2e.spec.ts", 34],
  ["tests/e2e/reopen-held-pick.e2e.spec.ts", 34],
  ["tests/e2e/mobile-form-factor.e2e.spec.ts", 33],
  ["tests/e2e/target-size-focus-5826.e2e.spec.ts", 33],
  ["tests/e2e/hierarchy-row-selection.e2e.spec.ts", 32],
  ["tests/e2e/section-measure-lasting-5893.e2e.spec.ts", 31],
  ["tests/e2e/camera-adaptive-pan.e2e.spec.ts", 28],
  ["tests/e2e/mobile-journey.e2e.spec.ts", 28],
  ["tests/e2e/update-edited-quantities.e2e.spec.ts", 25],
  ["tests/e2e/swept-disk-centreline.e2e.spec.ts", 24],
  ["tests/e2e/swept-disk-inspection.e2e.spec.ts", 24],
  ["tests/e2e/visibility-chips.e2e.spec.ts", 22],
  ["tests/e2e/hierarchy-names.e2e.spec.ts", 21],
  ["tests/e2e/deviation-attribution.e2e.spec.ts", 20],
  ["tests/e2e/keyboard-dispatcher.e2e.spec.ts", 20],
  ["tests/e2e/selective-clipping.e2e.spec.ts", 20],
  ["tests/e2e/section-extra-planes.e2e.spec.ts", 18],
  ["tests/e2e/wheel-zoom-easing.e2e.spec.ts", 18],
  ["tests/e2e/selection-mask-depth.e2e.spec.ts", 17],
  ["tests/e2e/swept-disk-source-snap.e2e.spec.ts", 16],
  ["tests/e2e/symbolic-parse-outcomes.e2e.spec.ts", 16],
  ["tests/e2e/visibility-empty-result.e2e.spec.ts", 15],
  ["tests/e2e/bulk-filter-groups.e2e.spec.ts", 14],
  ["tests/e2e/copc-deviation.e2e.spec.ts", 14],
  ["tests/e2e/panel-groups-5873.e2e.spec.ts", 14],
  ["tests/e2e/federation-control-triplet.e2e.spec.ts", 13],
  ["tests/e2e/bulk-target-sources.e2e.spec.ts", 12],
  ["tests/e2e/edge-line-continuity.e2e.spec.ts", 10],
  ["tests/e2e/omitted-type-records-8341.e2e.spec.ts", 9],
  ["tests/e2e/projection-texture.e2e.spec.ts", 9],
  ["tests/e2e/navigation-presets.e2e.spec.ts", 8],
  ["tests/e2e/unbounded-pick-section-exempt.e2e.spec.ts", 8],
  ["tests/e2e/dialog-notices.e2e.spec.ts", 7],
  ["tests/e2e/sticky-overrides.e2e.spec.ts", 7],
  ["tests/e2e/command-palette-entry.e2e.spec.ts", 6],
  ["tests/e2e/document-block-jump-8227.e2e.spec.ts", 6],
  ["tests/e2e/lens-filter-groups.e2e.spec.ts", 6],
  ["tests/e2e/ribbon-entity-actions.e2e.spec.ts", 6],
  ["tests/e2e/ribbon-labels.e2e.spec.ts", 6],
  ["tests/e2e/copc-lod.e2e.spec.ts", 4],
  ["tests/e2e/mobile-long-press.e2e.spec.ts", 4],
  ["tests/e2e/mobile-panels.e2e.spec.ts", 4],
  ["tests/e2e/geometry-backing-idb.e2e.spec.ts", 3],
  ["tests/e2e/mobile-page-zoom.e2e.spec.ts", 2],
  // raster-diffuse-ibl: one observation, b-0747 shard 8 (job 150249494021).
  ["tests/e2e/raster-diffuse-ibl.e2e.spec.ts", 3],
  ["tests/e2e/raster-resolve-reference.e2e.spec.ts", 2],
  ["tests/e2e/raster-taa-stationary-hide.e2e.spec.ts", 2],
  ["tests/e2e/ribbon-classic-migration.e2e.spec.ts", 2],
  ["tests/e2e/usd-export.e2e.spec.ts", 2],
  ["tests/e2e/laz-wasm.e2e.spec.ts", 0],
  ["tests/e2e/perspective-distance-depth.e2e.spec.ts", 0],
  ["tests/e2e/projection-depth.e2e.spec.ts", 0],
  ["tests/e2e/reporter-6729.e2e.spec.ts", 0],
]));

/** Weight given to a selected file the table has not measured yet. */
export const UNMEASURED_S = 30;

export class ShardError extends Error {}

function fail(message) {
  throw new ShardError(message);
}

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The `testMatch` of the `viewer-e2e-ci` project, as a RegExp, read from the
 * config source (the config is TypeScript and imports the Playwright runtime,
 * so it is not imported here).
 */
export function projectTestMatch(configSource) {
  const m = configSource.match(new RegExp(`name: '${PROJECT}',\\s*testMatch: /(.+)/[a-z]*,`));
  if (!m) fail(`playwright.config.ts has no '${PROJECT}' project with a regex testMatch; update scripts/ci-e2e-shards.mjs with it.`);
  return new RegExp(m[1]);
}

/**
 * The config's top-level `testDir`, repo-relative with no leading `./` ('' when
 * absent: Playwright then uses the config's own directory). `--list` prints spec
 * paths relative to it, so the check prefixes it to compare with the plan.
 */
export function configTestDir(configSource) {
  const m = configSource.match(/^\s*testDir:\s*['"]([^'"]+)['"]/m);
  return m ? posix.normalize(m[1]).replace(/^\.\/?$/, '').replace(/\/$/, '') : '';
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path.split('\\').join('/')); // testMatch is written with `/` separators
  }
  return out;
}

/**
 * The names in a `/prefix(a|b|c)suffix/` testMatch that select none of `files`.
 * A spec deleted or renamed without its name leaving testMatch stays there
 * silently (three did after the #12921 purge), because Playwright treats an
 * alternative that matches nothing as nothing to run.
 *
 * Only the plain shape is read (word-and-`-` names, literal prefix and
 * suffix), which selects exactly the paths containing prefix + name + suffix,
 * so this is a substring test. Any other shape returns [].
 * @param {RegExp} re
 * @param {string[]} files
 * @returns {string[]}
 */
function staleTestMatchNames(re, files) {
  const literal = String.raw`(?:[\w-]|\\[./])*`;
  const m = new RegExp(String.raw`^(${literal})\(([\w-]+(?:\|[\w-]+)*)\)(${literal})$`).exec(re.source);
  if (!m) return [];
  const unescape = (text) => text.replace(/\\(.)/g, '$1');
  const [prefix, suffix] = [unescape(m[1]), unescape(m[3])];
  return m[2].split('|').filter((name) => !files.some((f) => f.includes(`${prefix}${name}${suffix}`)));
}

const TEST_FILE_EXTENSION = /^\.[cm]?[jt]sx?$/;

/**
 * Repo-relative paths of the files the project selects, sorted. It applies
 * Playwright 1.65's `collectFilesForProject` extension filter (no JS/TS
 * extension, as in `foo.e2e.spec.ts-snapshots/snap.png`, is no test), then the
 * regex to each absolute path. Refuses when a testMatch name selects no file.
 */
export function selectedFiles(root = REPO_ROOT) {
  const re = projectTestMatch(readFileSync(join(root, 'playwright.config.ts'), 'utf8'));
  const selected = walk(join(root, E2E_DIR), []).filter((p) => TEST_FILE_EXTENSION.test(extname(p)) && re.test(p));
  const stale = staleTestMatchNames(re, selected);
  if (stale.length > 0) {
    fail(
      `no file under ${E2E_DIR} matches the ${PROJECT} testMatch name(s) ${stale.map((n) => `\`${n}\``).join(', ')}. ` +
        'If the spec was deleted or renamed, drop or fix the name in playwright.config.ts (the viewer-e2e and ' +
        `viewer-e2e-ci lists); if it moved, move it back under ${E2E_DIR}, where the shard plan looks.`,
    );
  }
  return selected.map((p) => relative(root, p).split('\\').join('/')).sort();
}

/**
 * Pack `files` into `count` shards.
 * @param {string[]} files selected files
 * @param {number} count
 * @param {Record<string, number>} timings seconds per file
 * @returns {{ shards: string[][], loads: number[] }} files per shard (sorted), seconds per shard
 */
export function packShards(files, count = SHARD_COUNT, timings = TIMINGS_S) {
  const unique = new Set(files);
  if (unique.size !== files.length) fail('the file list contains duplicates');
  const stale = Object.keys(timings).filter((f) => !unique.has(f));
  if (stale.length > 0) {
    fail(
      `TIMINGS_S names ${stale.join(', ')}, which the ${PROJECT} project no longer selects. ` +
        'Fix TIMINGS_S in scripts/ci-e2e-shards.mjs; a stale entry means the table no longer describes the suite.',
    );
  }
  const measured = files.filter((f) => f in timings).sort((a, b) => timings[b] - timings[a] || a.localeCompare(b));
  const unmeasured = files.filter((f) => !(f in timings)).sort();
  const shards = Array.from({ length: count }, () => []);
  const loads = new Array(count).fill(0);
  for (const f of [...measured, ...unmeasured]) {
    let lightest = 0;
    for (let i = 1; i < count; i++) if (loads[i] < loads[lightest]) lightest = i;
    shards[lightest].push(f);
    loads[lightest] += timings[f] ?? UNMEASURED_S;
  }
  for (const s of shards) s.sort();
  return { shards, loads };
}

/**
 * A Playwright positional filter that selects exactly this file: the path,
 * escaped for a regex and anchored at the end (`rhino-export` must not also
 * select a longer name).
 */
export function fileFilter(file) {
  return `${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

/**
 * @param {string} spec `n/SHARD_COUNT`
 * @returns {number} the 1-based shard
 */
export function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(spec ?? '');
  if (!m) fail(`expected --shard <n>/${SHARD_COUNT}, got ${JSON.stringify(spec)}`);
  const [shard, total] = [Number(m[1]), Number(m[2])];
  if (total !== SHARD_COUNT) fail(`the matrix runs ${total} shard(s) but this file packs for ${SHARD_COUNT}; change both together`);
  if (shard < 1 || shard > SHARD_COUNT) fail(`shard ${shard} is not between 1 and ${SHARD_COUNT}`);
  return shard;
}

/**
 * The Playwright filters for one shard of `n/SHARD_COUNT`.
 * @param {string} spec
 * @param {string} [root]
 * @param {Record<string, number>} [timings]
 * @returns {string[]}
 */
export function shardFilters(spec, root = REPO_ROOT, timings = TIMINGS_S) {
  const shard = parseShard(spec);
  const { shards } = packShards(selectedFiles(root), SHARD_COUNT, timings);
  const mine = shards[shard - 1];
  if (mine.length === 0) fail(`shard ${shard}/${SHARD_COUNT} would run no spec file`);
  return mine.map(fileFilter);
}

/**
 * The distinct spec files named by `playwright test --list` output
 * (`  [viewer-e2e-ci] › e2e/x.e2e.spec.ts:36:1 › title`). Playwright prints
 * them relative to testDir; they are returned repo-relative.
 * @param {string} text
 * @param {string} [testDir] repo-relative testDir ('' for the repo root)
 * @returns {string[]}
 */
export function listedFiles(text, testDir = '') {
  const files = new Set();
  for (const line of text.split('\n')) {
    const m = /›\s+(\S+\.[cm]?[jt]sx?):\d+:\d+\s+›/.exec(line);
    if (m) files.add(posix.join(testDir || '.', m[1].split('\\').join('/')));
  }
  return [...files].sort();
}

/**
 * Refuse unless Playwright's listed files are exactly the plan's.
 * @param {string} listOutput
 * @param {string[]} planned the union of the SHARD_COUNT shards
 * @param {string} [testDir] repo-relative testDir the --list paths are relative to
 */
export function assertListMatchesPlan(listOutput, planned, testDir = '') {
  const listed = listedFiles(listOutput, testDir);
  if (listed.length === 0) fail('the --list output names no spec file; it is empty or in a format this check cannot read.');
  const missing = listed.filter((f) => !planned.includes(f));
  const extra = planned.filter((f) => !listed.includes(f));
  if (missing.length > 0 || extra.length > 0) {
    fail(
      `the shard plan differs from \`playwright test --project=${PROJECT} --list\`. ` +
        (missing.length > 0 ? `Selected by Playwright but in no shard (it would run nowhere): ${missing.join(', ')}. ` : '') +
        (extra.length > 0 ? `In the plan but not selected by Playwright: ${extra.join(', ')}. ` : '') +
        'Move the spec under tests/e2e, or fix the walk in scripts/ci-e2e-shards.mjs.',
    );
  }
}

/**
 * `--check-list <file>` compares Playwright's --list output with the plan.
 * `--shard n/SHARD_COUNT` prints that shard's filters. `--plan` prints every shard's
 * files and predicted seconds as JSON. `--root <dir>` and `--timings <json
 * file>` point either at another tree or table: the tests drive the CLI with
 * fixtures, so they observe it the way the workflow does.
 */
function main(argv) {
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const root = opt('--root') ?? REPO_ROOT;
  try {
    const timings = opt('--timings') ? JSON.parse(readFileSync(opt('--timings'), 'utf8')) : TIMINGS_S;
    if (argv.includes('--check-list')) {
      const { shards } = packShards(selectedFiles(root), SHARD_COUNT, timings);
      const testDir = configTestDir(readFileSync(join(root, 'playwright.config.ts'), 'utf8'));
      assertListMatchesPlan(readFileSync(opt('--check-list'), 'utf8'), shards.flat(), testDir);
      console.log(`ci-e2e-shards: the ${SHARD_COUNT} shards cover exactly the files Playwright lists`);
      return;
    }
    if (argv.includes('--plan')) {
      const { shards, loads } = packShards(selectedFiles(root), SHARD_COUNT, timings);
      console.log(JSON.stringify(shards.map((files, i) => ({ files, seconds: loads[i] })), null, 2));
      return;
    }
    for (const f of shardFilters(opt('--shard'), root, timings)) console.log(f);
  } catch (err) {
    if (!(err instanceof ShardError)) throw err;
    console.error(`::error::ci-e2e-shards: ${err.message}`);
    process.exit(1);
  }
}

if (isMainEntry(import.meta.url)) main(process.argv.slice(2));
