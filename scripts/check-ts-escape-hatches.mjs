#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript escape-hatch ratchet (#12211). AGENTS.md bans `as any`,
 * `@ts-ignore` and silent catches, and neither `tsc --strict` nor oxlint flags
 * them, so they were self-policed and the escape hatch moved to forms nothing
 * named. Scope: `.ts`/`.tsx`/`.mts`/`.cts` under apps/ and packages/ that git
 * tracks or would track, minus `.d.ts`, tests, fixtures, generated/, pkg/ and dist/ (see
 * scripts/lib/ts-escape-hatches.mjs). Tests are out of scope on purpose: they
 * cast partial mocks and assert type errors with `@ts-expect-error`.
 *
 * Hard bans, always 0 and not in the baseline:
 *   as-any      `x as any`, `<any>x`
 *   ts-ignore   a `@ts-ignore` directive or a leading `// @ts-nocheck`, as TS
 *               reads them (`@ts-expect-error` is allowed: it fails once the
 *               error it hides is gone)
 *
 * Totals that may only fall (scripts/ts-escape-hatch-baseline.json):
 *   any-type         any other written `any` (`: any`, `any[]`, `Record<string, any>`)
 *   as-unknown-as    `x as unknown as T`
 *   catch-swallow    `catch {}` whose block holds only comments, `;` or `{}`
 *   promise-swallow  `.catch(() => {})`, `.catch(() => undefined | null | void 0)`
 *
 * A swallow that is correct is marked with a `swallow-ok: <reason>` comment
 * inside the catch block or the `.catch(...)` parentheses, and is then not counted:
 *   } catch {
 *     // swallow-ok: storage is blocked in private mode; the value is optional
 *   }
 *   promise.catch(() => {
 *     // swallow-ok: the caller already reported it
 *   });
 *
 * NOT COUNTED: `any` inferred rather than written, `x as never as T`, `.catch(noop)` and other
 * named handlers, handlers returning another value (`() => false`), `.then(ok, () => {})`,
 * and catch blocks that run code but drop the error.
 *
 * Not a check-lint-ratchets.mjs row: it bans as well as ratchets, and oxlint has no rule for
 * `as unknown as` or swallowing `.catch` handlers.
 *
 * Report: pnpm ts-escape-hatches   Lock in a decrease: pnpm ts-escape-hatches:update
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compareToBaseline } from './lib/count-ratchet.mjs';
import { changedFiles, describeBase, readBlobAt } from './lib/module-size-git.mjs';
import { BANNED, RATCHETED, scanSource, scanTree } from './lib/ts-escape-hatches.mjs';

const FIX = {
  'as-any': 'narrow with a type guard, give the value its real type, or add a `.d.ts` for the untyped module',
  'ts-ignore': 'fix the type error or add a `.d.ts`; for a known upstream bug use `// @ts-expect-error <reason>`, which fails once the error is gone',
  'any-type': 'write the real type, or use `unknown` and narrow it with a type guard',
  'as-unknown-as': 'narrow with a type guard, or fix the source type (a `.d.ts` for an untyped module) instead of double-casting',
  'catch-swallow': 'log or rethrow the error; if dropping it is correct, put `// swallow-ok: <reason>` inside the catch block',
  'promise-swallow': 'log or rethrow in the handler; if dropping it is correct, put the reason inside the call: `.catch(() => { /* swallow-ok: <reason> */ })`',
};

function run() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    report: { type: 'boolean' },
    update: { type: 'boolean' }, 'allow-increase': { type: 'boolean' },
  } });
  if (values.update && values.report) throw new Error('--update cannot be combined with --report');
  if (values['allow-increase'] && !values.update) throw new Error('--allow-increase only applies with --update');
  const root = resolve(values.root);
  const { totals, files } = scanTree(root);
  const sitesOf = (category, inPath = () => true) => Object.entries(files).filter(([path]) => inPath(path))
    .flatMap(([path, { sites }]) => sites.filter((site) => site.category === category).map(({ line }) => `${path}:${line}`));
  const topFiles = (category, limit) => Object.entries(files)
    .map(([path, { counts }]) => ({ path, count: counts[category] }))
    .filter(({ count }) => count > 0).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)).slice(0, limit);

  if (values.report) {
    for (const [category, count] of Object.entries(totals)) console.log(`${category}: ${count}`);
    for (const category of RATCHETED) {
      console.log(`\n${category} (top 20 files):`);
      for (const { path, count } of topFiles(category, 20)) console.log(`  ${count}\t${path}`);
    }
    return 0;
  }

  let failed = false;
  for (const category of BANNED) {
    if (!totals[category]) continue;
    console.error(`${category} is banned (${totals[category]} found): ${FIX[category]}.`);
    for (const site of sitesOf(category)) console.error(`  ${site}`);
    failed = true;
  }

  const baselinePath = resolve(root, 'scripts/ts-escape-hatch-baseline.json');
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
  if (!baseline && !values.update) throw new Error('Missing scripts/ts-escape-hatch-baseline.json; generate it with --update');
  if (baseline && (baseline.version !== 1 || !baseline.totals || Object.values(baseline.totals)
    .some((count) => !Number.isSafeInteger(count) || count < 0))) throw new Error('Invalid TS escape-hatch baseline (expected version 1 and nonnegative integer totals)');
  const override = values['allow-increase'];
  // A category missing from the baseline is allowed 0; one only the baseline has reads as a fall.
  const ratcheted = Object.fromEntries(RATCHETED.map((category) => [category, totals[category]]));
  const { regressions, improvements } = compareToBaseline(ratcheted, baseline?.totals ?? {});
  let changed;
  const baseCounts = new Map();
  const countsAtBase = (path) => {
    if (!baseCounts.has(path)) {
      const before = readBlobAt(root, changed.base.sha, path);
      baseCounts.set(path, before === null ? null : scanSource(before, { path }).counts);
    }
    return baseCounts.get(path);
  };
  for (const { key: category, count, allowed } of baseline && !override ? regressions : []) {
    console.error(`${category}: baseline ${allowed}, current ${count} (+${count - allowed}). Fix: ${FIX[category]}.`);
    // Totals cannot say which site is new; a touched file whose count rose since the merge base can.
    if (changed === undefined) {
      changed = changedFiles(root);
      if (changed.base?.fellBack) {
        console.error(`  WARNING: no merge base with ${changed.base.wanted}; fell back to local ${describeBase(changed.base)}, which may be stale, so the sites below may include other changes.`);
      }
    }
    const rose = (path) => changed.changed.has(path) && files[path].counts[category] > (countsAtBase(path)?.[category] ?? 0);
    const touched = changed.error === undefined ? sitesOf(category, rose) : [];
    if (touched.length) {
      console.error(`  sites in files where it rose since ${describeBase(changed.base)}:`);
      for (const site of touched) console.error(`  ${site}`);
    } else {
      // No merge base, or the rise came from files this change did not touch (a merge from main).
      console.error(`  (${changed.error ?? 'no file this change touched rose'}) files with the most:`);
      for (const { path, count: n } of topFiles(category, 15)) console.error(`  ${n}\t${path}`);
    }
    failed = true;
  }
  if (!values.update) {
    for (const { key, count, allowed } of improvements) {
      console.log(`${key} went down by ${allowed - count}; lock it in with \`pnpm ts-escape-hatches:update\``);
    }
  }
  if (failed) return 1;
  if (values.update) {
    writeFileSync(baselinePath, `${JSON.stringify({ version: 1, totals: ratcheted }, null, 2)}\n`);
    console.log('Updated TS escape-hatch baseline.');
  } else console.log(`TS escape-hatch ratchet passed (${RATCHETED.map((c) => `${c} ${totals[c]}`).join(', ')}).`);
  return 0;
}

try {
  process.exitCode = run();
} catch (error) {
  console.error(`TS escape hatches: ${error.message}`);
  process.exitCode = 1;
}
