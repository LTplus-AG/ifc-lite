#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * UI drift ratchet (#8802): an objective hill-climb score for the viewer overhaul,
 * relative to the existing index.css @theme token system. Counts palette-class,
 * bw-class, hex-literal, arbitrary-value and native-control occurrences.
 * components/ui/ is excluded on purpose: primitives may own raw design values.
 * The baseline stores totals only so parallel migration PRs avoid per-file conflicts.
 *
 * #13381's two exceptions (existing native <select> elements, 2D drafting
 * paper/ink hex) are snapshotted in scripts/ui-drift-preserved.json. Their
 * sites are reported as `preserved` beside the drift but never counted toward
 * it or the ratchet: raw = preserved + counted, per category. Unlike the
 * baseline, that snapshot is per file on purpose (a cap is what stops a new
 * `<select>` from being preserved), and it only shrinks. Enforced here:
 *   - a cap above what its file still has fails, so the slack cannot be reused;
 *   - against the merge base with main, a new row or a raised cap fails, for
 *     selects and drafting alike (only an exact rename keeps its row);
 *   - drafting rows may not exceed DRAFTING_CEILING in lib/ui-drift.mjs.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonicalMainRefIn } from './lib/canonical-remote.mjs';
import { underCi } from './lib/module-size-git.mjs';
import { loadPreserved, PRESERVED_PATH, scanTree, snapshotGrowth, sum } from './lib/ui-drift.mjs';

const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });

/**
 * The merge base the snapshot is compared with. The default is the canonical
 * remote's main, fully qualified (`refs/remotes/origin/main`): an abbreviated
 * `origin/main` loses to a tag or branch of that name. Under CI there is no
 * fallback, so a missing remote base fails; locally a stale `refs/heads/main`
 * is tried with a warning. `--base` is taken as given.
 */
function snapshotBase(root, ref) {
  const remote = `refs/remotes/${canonicalMainRefIn(root)}`;
  const candidates = ref !== null ? [ref] : underCi() ? [remote] : [remote, 'refs/heads/main'];
  for (const candidate of candidates) {
    const merged = git(root, 'merge-base', candidate, 'HEAD');
    if (merged.status === 0 && merged.stdout.trim()) {
      return { ref: candidate, sha: merged.stdout.trim(), fellBack: candidate !== candidates[0], wanted: candidates[0] };
    }
  }
  return { error: `no merge base with ${candidates.join(' or ')}` };
}

/** `snapshotGrowth` against the merge base's snapshot, or [] when there is none to compare with. */
function growthSinceBase(root, snapshot, ref) {
  const base = snapshotBase(root, ref);
  if (base.error !== undefined) {
    if (underCi()) throw new Error(`${base.error}, so the ${PRESERVED_PATH} growth check cannot run; fetch main or pass --base`);
    console.warn(`UI drift: ${base.error}; the ${PRESERVED_PATH} growth check is SKIPPED (pass --base <ref>)`);
    return [];
  }
  if (base.fellBack) {
    console.warn(`UI drift: no merge base with ${base.wanted}; the ${PRESERVED_PATH} growth check uses local '${base.ref}', which may be stale`);
  }
  // Only "not in the base tree" means the snapshot is new on this branch; any other git failure fails closed.
  const listed = git(root, 'ls-tree', '--name-only', base.sha, '--', PRESERVED_PATH);
  if (listed.status !== 0) throw new Error(`git ls-tree at ${base.sha} failed: ${listed.stderr.trim()}`);
  if (listed.stdout.trim() === '') return [];
  const shown = git(root, 'show', `${base.sha}:${PRESERVED_PATH}`);
  if (shown.status !== 0) throw new Error(`cannot read ${PRESERVED_PATH} at ${base.sha}: ${shown.stderr.trim()}`);
  const diff = git(root, 'diff', '--name-status', '-z', '-M', base.sha, '--', 'apps/viewer/src/');
  if (diff.status !== 0) throw new Error(`git diff against ${base.sha} failed: ${diff.stderr.trim()}`);
  // -z: a status, then one path (two for a rename or copy), NUL-separated and unquoted.
  // Only an exact rename (R100) carries a row; a rename with edits is a new file.
  const renamedFrom = new Map();
  for (let fields = diff.stdout.split('\0'), i = 0; i < fields.length - 1;) {
    const status = fields[i];
    if (/^[RC]/.test(status)) {
      if (status === 'R100') renamedFrom.set(fields[i + 2], fields[i + 1]);
      i += 3;
    } else i += 2;
  }
  return snapshotGrowth(JSON.parse(shown.stdout), snapshot, renamedFrom)
    .map((row) => `${row} (vs ${base.ref} ${base.sha.slice(0, 9)})`);
}

function run() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    report: { type: 'boolean' }, json: { type: 'boolean' },
    update: { type: 'boolean' }, 'allow-increase': { type: 'boolean' }, base: { type: 'string' },
  } });
  if (values.update && (values.report || values.json)) throw new Error('--update cannot be combined with --report or --json');
  const root = resolve(values.root);
  const preservedSnapshot = loadPreserved(root);
  const { totals, files, preserved } = scanTree(root, { preserved: preservedSnapshot });
  const topFiles = Object.fromEntries(Object.keys(totals).map((category) => [category,
    Object.entries(files).map(([path, counts]) => ({ path, count: counts[category] }))
      .filter(({ count }) => count > 0).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)).slice(0, 20),
  ]));
  const grandTotal = sum(totals);
  const printFiles = (category, limit) => {
    for (const { path, count } of topFiles[category].slice(0, limit)) console.log(`  ${count}\t${path}`);
  };
  const preservedTotal = sum(preserved.totals);
  if (values.json) {
    console.log(JSON.stringify({ totals, grandTotal, preserved: { totals: preserved.totals, total: preservedTotal }, topFiles }, null, 2));
    return 0;
  }
  if (values.report) {
    console.log('category: raw = preserved + counted');
    for (const [category, count] of Object.entries(totals)) {
      console.log(`${category}: ${count + preserved.totals[category]} = ${preserved.totals[category]} + ${count}`);
    }
    console.log(`Grand total: ${grandTotal + preservedTotal} = ${preservedTotal} + ${grandTotal}`);
    for (const category of Object.keys(totals)) {
      console.log(`\n${category} — top 20 files:`);
      printFiles(category, 20);
    }
    return 0;
  }
  const baselinePath = resolve(root, 'scripts/ui-drift-baseline.json');
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
  if (!baseline && !values.update) throw new Error('Missing UI drift baseline; generate it with --update');
  if (baseline && (baseline.version !== 1 || !baseline.totals || Object.values(baseline.totals)
    .some((count) => !Number.isSafeInteger(count) || count < 0))) throw new Error('Invalid UI drift baseline (expected version 1 and nonnegative integer totals)');
  const categories = new Set([...Object.keys(totals), ...Object.keys(baseline?.totals ?? {})]);
  const override = values.update && values['allow-increase'];
  let increased = false;
  let mismatched = false;
  for (const category of categories) {
    const previous = baseline?.totals[category];
    const current = totals[category];
    if (baseline && (previous === undefined || current === undefined)) {
      // Only a scanner change adds or drops a category; rewriting the baseline is then deliberate.
      if (override) continue;
      console.error(`Category mismatch: ${category} missing from ${previous === undefined ? 'baseline' : 'tree'}`);
      mismatched = true;
    } else if (previous !== undefined && current > previous && !(values.update && values['allow-increase'])) {
      console.error(`${category}: baseline ${previous}, current ${current}, delta +${current - previous}`);
      printFiles(category, 15);
      increased = true;
    } else if (!values.update && current < previous) {
      console.log(`drift went down by ${previous - current} in ${category}; lock it in with \`pnpm ui-drift:update\``);
    }
  }
  if (mismatched) {
    console.error('The scanner\'s categories and the baseline\'s differ, which only a change to scripts/lib/ui-drift.mjs causes. Regenerate the baseline with node scripts/check-ui-drift.mjs --update --allow-increase in that same change.');
  }
  if (increased) {
    console.error('Use design tokens/primitives (apps/viewer/src/index.css @theme tokens, components/ui/*), or for a justified increase run node scripts/check-ui-drift.mjs --update --allow-increase and explain in the PR.');
  }
  // A snapshot cap above what its file still has is slack a new site could use.
  const selects = (path) => preserved.files[path]?.['native-control'] ?? 0;
  const hex = (path, value) => preserved.draftingHex[path]?.[value] ?? 0;
  const stale = [
    ...Object.entries(preservedSnapshot.selects).filter(([path, cap]) => selects(path) < cap)
      .map(([path, cap]) => `${path} native-control: cap ${cap}, preserved ${selects(path)}`),
    ...Object.entries(preservedSnapshot.draftingHex).flatMap(([path, caps]) => Object.entries(caps)
      .filter(([value, cap]) => hex(path, value) < cap)
      .map(([value, cap]) => `${path} hex-literal ${value}: cap ${cap}, preserved ${hex(path, value)}`)),
  ];
  if (stale.length) {
    console.error(`${PRESERVED_PATH} has caps its files no longer reach:\n  ${stale.join('\n  ')}`);
    console.error('Lower each cap to what the file has (drop a row at 0). If the site moved to another file, move its row too.\n'
      + 'If you did not touch the file, main changed under you (another PR already lowered it): rebase and re-measure with --report.\n'
      + 'If the sites are still there, the scanner stopped seeing them (an unclosed /* in JSX text masks the rest of the file).');
  }
  const grown = growthSinceBase(root, preservedSnapshot, values.base ?? null);
  if (grown.length) {
    console.error(`${PRESERVED_PATH} grew; it only shrinks:\n  ${grown.join('\n  ')}`);
    console.error('A new or extra native <select> or drafting literal is drift: use the Select primitive '
      + '(components/ui/select.tsx) or a token, or let it count against the drift baseline. Only an exact, staged rename '
      + '(git mv; R100 against the merge base) keeps its row. A file moved and edited on the same branch is new: drop its '
      + 'row so its sites count as drift, or land the exact rename on main first.');
  }
  if (mismatched || increased || stale.length || grown.length) return 1;
  if (values.update) {
    writeFileSync(baselinePath, `${JSON.stringify({ version: 1, totals }, null, 2)}\n`);
    console.log('Updated UI drift baseline.');
  } else console.log('UI style drift ratchet passed.');
  return 0;
}

try {
  process.exitCode = run();
} catch (error) {
  console.error(`UI drift: ${error.message}`);
  process.exitCode = 1;
}
