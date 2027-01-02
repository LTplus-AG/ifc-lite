#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The #4918 localization sweep's charter names its own ending condition:
 * "a grep-based gate that reports no hardcoded JSX text or
 * `aria-label`/`title` literals under `apps/viewer/src/components`, with an
 * explicit allowlist for IFC EXPRESS names and technical identifiers, wired
 * into CI as a ratchet." This is that gate — AST-BASED, not grep-based
 * (review on PR #4973 replaced the original regex detector once it proved
 * unfit: false positives on `a > b`, false negatives on `{'…'}`); "what
 * ends it" is a property of the CHARTER's outcome, not of this file's
 * implementation technique.
 *
 * Same ratchet SHAPE as `scripts/check-module-size.mjs` (a per-file budget,
 * frozen existing debt, no growth allowed) and `scripts/check-unused-locals.mjs`
 * (a committed JSON baseline, `--update` regenerates it): a per-file baseline
 * (`scripts/i18n-literals-baseline.json`) records TODAY's hardcoded-literal
 * count for every `.tsx` file under `apps/viewer/src/components`; the gate
 * fails when a file's count RISES above its row, and ALSO fails when a
 * file's count FALLS until `--update` re-records it (a ratchet in both
 * directions, like check-unused-locals): slack left in the baseline is
 * exactly what the next regression would spend unnoticed.
 *
 * The detector itself (a TypeScript-compiler-API AST walk — see that
 * module's docblock for why it replaced a regex) lives in
 * `scripts/lib/i18n-literals-scan.mjs`; `scripts/check-i18n-literals.test.mjs`
 * covers it directly with fixtures.
 *
 * The same baseline also counts fixed text outside JSX, across the whole viewer
 * source: toasts, and the refusal reasons a translated message quotes (#14708,
 * #14753; `scripts/lib/i18n-notice-scan.mjs`).
 *
 * Flags:
 *   --root <dir>       scan this tree instead of the repo
 *   --baseline <path>  read/write this baseline instead of the committed one
 *   --update           re-record every file's count
 *   --allow-raise      with --update, permit a file's count to increase
 */

import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countLiterals } from './lib/i18n-literals-scan.mjs';
import { findNoticeLiterals, mayHoldNotice } from './lib/i18n-notice-scan.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPTS_DIR, '..');
const SCAN_ROOT_REL = 'apps/viewer/src/components';
/** Toasts are raised from anywhere in the viewer, not only from components (#14753). */
const NOTICE_ROOT_REL = 'apps/viewer/src';
/** Where a refusal's reason ends up inside a translated message (#14708). Elsewhere a
 *  reason is often a code for the caller or text for an agent, not for the user. */
const REFUSAL_RE = new RegExp(`^apps/viewer/src/(${[
  'lib/terrain-imagery/', 'hooks/ingest/terrainImagery',
  // Element editing (#14777)
  'store/slices/mutation', 'lib/commands/modeling/', 'lib/scan-to-bim/create-elements', 'lib/storeys/', 'lib/model-placement/opfs-edit-admission',
  'components/viewer/model/storeys/', 'components/viewer/model-inspector/', 'components/viewer/properties/(raw-step-format|useInheritedTypeQuantities)',
  // Zones, federation setup and comparison (#14777)
  'lib/zones/', 'store/slices/zonesSlice', 'lib/federation/', 'lib/compare/', 'hooks/useZoneStoreyGeneration', 'hooks/useFederationSetup',
  // IDS and model checks (#14777); eligibility reasons in idsCorrection are never shown
  'lib/validation/', 'lib/check-authoring/(save|dry-run)', 'store/slices/(validationDraft|idsStudio)Slice', 'hooks/validation/', 'hooks/ids/(?!idsCorrection)', 'hooks/useIDS', 'lib/ids/',
  'lib/actions/(table-cells|table-changes|ids-changes)',
  // Gaussian captures (#14777); gaussianFailure.ts and gaussianGltfFailure.ts hold the English of the codes a worker reports
  'hooks/ingest/gaussian(?!(?:Gltf)?Failure\\.)',
  // Site context and maps (#14777)
  'lib/geo/(custom-|site-location-write)', 'lib/site-context/(shown-issue|site-context-fetch|terrain-replacement|cut-terrain-footprint|worldwide-context-load)',
  // BCF server queue and comparison (#14777)
  'lib/bcf-publication/outbox-', 'hooks/useCompare', 'components/viewer/compare/',
  // Charts, exports, extensions, error reports and start-up (#14777)
  'components/viewer/properties/LandXml(ModelSourceNavigation|SourceInspector)\\.',
  'lib/charts/(source-filter|card-aggregation)', 'lib/export/(landXmlIfc(Imagery|Download)|step-records)', 'components/extensions/', 'services/extensions/(host-installer|runtime-errors)',
  'services/error-reports/', 'components/error-report/', 'hooks/useWebGPU', 'components/viewer/Viewport\\.',
  // Schedule, lens and CSV import (#14777)
  'components/viewer/schedule/(import/|useScheduleFileImport)', 'components/viewer/(lens-import|data-connector-helpers|import-csv-draft|DataConnector\\.|useTableSuggestion)',
  // Saving in the browser (#14777)
  'lib/storage/(save-result|local-library-source)', 'lib/clash/(persistence|revision-baseline)', 'lib/(lens|lists|scripts)/persistence',
  'lib/scripts/import-script', 'lib/unbounded/unbounded-(coordinator|layer-binding|tile-demand)', 'store/slices/clashSlice',
].join('|')})`);
/** Code whose thrown errors and returned sentences the interface shows as they are. */
const THROWN_RE = new RegExp(`^apps/viewer/src/(${[
  'components/viewer/model-inspector/',
  // Workflow runs, document files, selector text, CSV imports and chart cards (#14911)
  // (of `lib/flow`, three files only write to the log or into a published layer)
  'lib/flow/(?!persistence\\.|startup-preference\\.|publish-provenance\\.)', 'components/viewer/flow/', 'lib/document/(document-file|build-report-document)\\.', 'lib/search/selector-',
  'components/viewer/(csv-import-refusal|import-csv-draft)\\.', 'components/viewer/charts/ChartCard\\.', 'lib/charts/source-filter\\.', 'lib/scripts/import-script',
  // Terrain replacement, zone emission, comparison and BCF review (#14777)
  'lib/site-context/terrain-replacement(-geometry)?\\.', 'lib/zones/emit-spatial-zones\\.', 'lib/compare/(gpu-mesh-evidence|savedComparisons)\\.', 'lib/bcf-publication/(review-candidate|flow-gateway)\\.',
  // Warnings of an export (#14777)
  'lib/export/(export-warnings|room-warnings|shown-warning)\\.', 'components/viewer/step-export-source\\.',
  // Opening files (#14777)
  'hooks/ingest/(unsupportedFormat|usePreparedModelFileRoute)\\.', 'lib/file-opening-text\\.', 'services/gltf-bundle\\.',
  // Gaussian captures, IDS BCF viewpoints, and edited-model information check (#14777)
  'hooks/ingest/gaussian(?!(?:Gltf)?Failure\\.)', 'hooks/ids/idsBcfViewpoints\\.', 'lib/validation/run-information-check\\.',
].join('|')})`);
/** Test support carries its own fixture strings, like the test files. */
const NOTICE_SKIP_RE = /^apps\/viewer\/src\/test\//;

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo', '.next', '.git']);
/** Test files carry their own hardcoded strings (fixtures, assertions) that
 *  are not UI copy; the oracle tests this sweep adds are the mechanism that
 *  guards the PRODUCTION files this gate scans. */
const TEST_RE = /\.(test|spec)\.tsx?$/;
const SOURCE_RE = /\.tsx$/;
const NOTICE_SOURCE_RE = /\.tsx?$/;

function fail(message) {
  console.error(`check-i18n-literals: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { root: REPO_ROOT, baseline: null, update: false, allowRaise: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--root' || flag === '--baseline') {
      if (value === undefined) fail(`${flag} needs a value. Pass a path after ${flag}.`);
      out[flag.slice(2)] = value;
      i += 1;
    } else if (flag === '--update') {
      out.update = true;
    } else if (flag === '--allow-raise') {
      out.allowRaise = true;
    } else {
      fail(`unknown argument: ${flag}. Supported: --root, --baseline, --update, --allow-raise.`);
    }
  }
  if (out.allowRaise && !out.update) fail('--allow-raise only means something with --update');
  if (out.baseline === null) out.baseline = join(out.root, 'scripts', 'i18n-literals-baseline.json');
  return out;
}

function safeIsDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Fail closed on an unreadable directory, same reasoning as
 * `lib/module-size-measure.mjs`'s `walk`: a gate that skips what it cannot read
 * reports success having looked at less than it claims.
 *
 * Directory SYMLINKS are deliberately NOT followed (review, #4973): a
 * self-referential link (`loop -> .`) recurses without bound and there is
 * no visited-set here to catch it, unlike a guarded entity-reference walk
 * (`check-refwalk-guards.mjs`). `entry.isDirectory()` is false for a
 * symlink regardless of what it points at, so this walk simply never
 * descends into one — a real symlinked source directory goes unscanned,
 * which is the safe direction for a ratchet (a miss lowers a count, it
 * never raises one).
 */
function walk(dir, found, source = SOURCE_RE) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    fail(`cannot read directory ${dir}: ${err.message}. Fix the permission or path, then re-run.`);
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found, source);
    else if (source.test(entry.name) && !TEST_RE.test(entry.name)) found.push(full);
  }
  return found;
}

const args = parseArgs(process.argv.slice(2));

const scanRoot = join(args.root, SCAN_ROOT_REL);
if (!safeIsDir(scanRoot)) fail(`scan root ${scanRoot} does not exist or is not a directory. Pass --root <repo-root> to point at a real checkout.`);

const paths = walk(scanRoot, []);
if (paths.length === 0) {
  fail(`no .tsx files found under ${scanRoot}. Exiting 0 here would certify a tree nobody looked at.`);
}

const counts = {};
for (const path of paths) {
  const rel = relative(args.root, path).split('\\').join('/');
  const n = countLiterals(readFileSync(path, 'utf8'), path);
  if (n > 0) counts[rel] = n;
}

const noticePaths = walk(join(args.root, NOTICE_ROOT_REL), [], NOTICE_SOURCE_RE);
const noticeLines = {};
for (const path of noticePaths) {
  const rel = relative(args.root, path).split('\\').join('/');
  if (NOTICE_SKIP_RE.test(rel)) continue;
  const source = readFileSync(path, 'utf8');
  const refusals = THROWN_RE.test(rel) ? 'thrown' : REFUSAL_RE.test(rel);
  if (!refusals && !mayHoldNotice(source)) continue;
  const notices = findNoticeLiterals(source, { fileName: path, refusals });
  if (notices.length === 0) continue;
  counts[rel] = (counts[rel] ?? 0) + notices.length;
  noticeLines[rel] = notices;
}

if (args.update) {
  let baseline = {};
  if (existsSync(args.baseline)) {
    try {
      baseline = JSON.parse(readFileSync(args.baseline, 'utf8'));
    } catch (err) {
      fail(`cannot parse existing baseline ${args.baseline}: ${err.message}. Fix the JSON by hand or delete the file and re-run --update.`);
    }
  }

  const raised = [];
  for (const [rel, n] of Object.entries(counts)) {
    const prior = baseline[rel] ?? 0;
    if (n > prior) raised.push(`${rel}: ${prior} -> ${n}`);
  }
  if (raised.length > 0 && !args.allowRaise) {
    fail(
      `refusing to raise the ratchet.\n\n` +
        `File(s) with MORE hardcoded literals than their baseline row:\n\n${raised.join('\n')}\n\n` +
        `Move the new copy into an i18n catalogue instead. If the increase is genuinely\n` +
        `intentional, re-run with --allow-raise.\n\nNothing was written.`,
    );
  }

  writeFileSync(args.baseline, `${JSON.stringify(counts, null, 2)}\n`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(
    `check-i18n-literals: wrote ${Object.keys(counts).length} row(s) to ${relative(REPO_ROOT, args.baseline)} ` +
      `(${total} literal(s) total).`,
  );
  process.exit(0);
}

if (!existsSync(args.baseline)) {
  fail(`no baseline at ${args.baseline}. Run: node scripts/check-i18n-literals.mjs --update`);
}
let baseline;
try {
  baseline = JSON.parse(readFileSync(args.baseline, 'utf8'));
} catch (err) {
  fail(`cannot parse baseline ${args.baseline}: ${err.message}. Fix the JSON by hand or regenerate it with --update.`);
}

const regressions = [];
for (const [rel, n] of Object.entries(counts)) {
  const allowed = baseline[rel] ?? 0;
  if (n > allowed) regressions.push({ rel, n, allowed });
}
const improvements = Object.entries(baseline).filter(([rel, allowed]) => (counts[rel] ?? 0) < allowed);
const vanished = Object.keys(baseline).filter((rel) => !(rel in counts));

if (regressions.length > 0) {
  console.error('check-i18n-literals: hardcoded-literal count increased:\n');
  for (const { rel, n, allowed } of regressions) {
    console.error(`  ${rel}: ${n} (baseline ${allowed}, +${n - allowed})`);
    for (const { line, text } of noticeLines[rel] ?? []) console.error(`    line ${line}: "${text}"`);
  }
  console.error(
    '\nMove new UI copy into an i18n catalogue (apps/viewer/src/i18n/catalogues/<feature>.en.ts),\n' +
      'a labelKey on the data row, and t() at render (resolve() from i18n/registry in a toast\n' +
      'or a refusal reason) — see apps/viewer/src/i18n/README.md.\n' +
      'If the increase is genuinely intentional: node scripts/check-i18n-literals.mjs --update --allow-raise',
  );
  process.exit(1);
}

for (const [rel, allowed] of improvements) {
  console.log(`note: ${rel}: ${counts[rel] ?? 0} literal(s), baseline ${allowed}; lower the baseline to the measured count`);
}
for (const rel of vanished) {
  console.log(`note: ${rel}: no longer has any hardcoded literals (baseline ${baseline[rel]}); delete its row`);
}
if (improvements.length > 0 || vanished.length > 0) {
  fail('baseline carries slack; run `node scripts/check-i18n-literals.mjs --update` and commit to tighten the ratchet.');
}

const totalNow = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`check-i18n-literals: OK (${paths.length} component(s) and ${noticePaths.length} file(s) for notices scanned, ${Object.keys(counts).length} with hardcoded literals, ${totalNow} total)`);
