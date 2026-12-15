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
 * `<select>` from being preserved), and it only shrinks: a cap above what its
 * file still has fails the gate, so the slack cannot be reused.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPreserved, PRESERVED_PATH, preservedCaps, scanTree, sum } from './lib/ui-drift.mjs';

function run() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    report: { type: 'boolean' }, json: { type: 'boolean' },
    update: { type: 'boolean' }, 'allow-increase': { type: 'boolean' },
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
  const stale = Object.entries(preservedCaps(preservedSnapshot)).flatMap(([path, caps]) => Object.entries(caps)
    .filter(([category, cap]) => (preserved.files[path]?.[category] ?? 0) < cap)
    .map(([category, cap]) => `${path} ${category}: cap ${cap}, preserved ${preserved.files[path]?.[category] ?? 0}`));
  if (stale.length) {
    console.error(`${PRESERVED_PATH} has caps its files no longer reach:\n  ${stale.join('\n  ')}`);
    console.error('Lower each cap to what the file has (drop a row at 0). If the site moved to another file, move its row too.\n'
      + 'If you did not touch the file, main changed under you (another PR already lowered it): rebase and re-measure with --report.\n'
      + 'If the sites are still there, the scanner stopped seeing them (an unclosed /* in JSX text masks the rest of the file).');
  }
  if (mismatched || increased || stale.length) return 1;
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
