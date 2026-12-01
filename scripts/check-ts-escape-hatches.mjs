#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript escape-hatch ratchet (#12211). AGENTS.md bans `as any`,
 * `@ts-ignore` and silent catches, and neither `tsc --strict` nor oxlint flags
 * them, so they were self-policed and the escape hatch moved to forms nothing
 * named. Scope: tracked `.ts`/`.tsx`/`.mts`/`.cts` under apps/ and packages/,
 * minus `.d.ts`, tests, fixtures, generated/, pkg/ and dist/ (see
 * scripts/lib/ts-escape-hatches.mjs). Tests are out of scope on purpose: they
 * cast partial mocks and assert type errors with `@ts-expect-error`.
 *
 * Hard bans, always 0 and not in the baseline:
 *   as-any      `x as any`, `<any>x`
 *   ts-ignore   `@ts-ignore`, `@ts-nocheck` (`@ts-expect-error` is allowed:
 *               it fails once the error it hides is gone)
 *
 * Totals that may only fall (scripts/ts-escape-hatch-baseline.json):
 *   any-type         any other written `any` (`: any`, `any[]`, `Record<string, any>`)
 *   as-unknown-as    `x as unknown as T`
 *   catch-swallow    `catch {}` whose block is empty or holds only comments
 *   promise-swallow  `.catch(() => {})`, `.catch(() => undefined | null | void 0)`
 *
 * A swallow that is correct is marked with a `swallow-ok: <reason>` comment
 * inside the catch block or the handler, and is then not counted:
 *   } catch {
 *     // swallow-ok: storage is blocked in private mode; the value is optional
 *   }
 *   promise.catch(() => {
 *     // swallow-ok: the caller already reported it
 *   });
 *
 * NOT COUNTED: `any` inferred rather than written, `.catch(noop)` and other
 * named handlers, `.then(ok, () => {})`, and catch blocks that run code but
 * drop the error.
 *
 * Report: pnpm ts-escape-hatches   Lock in a decrease: pnpm ts-escape-hatches:update
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedFiles, describeBase } from './lib/module-size-git.mjs';
import { BANNED, RATCHETED, scanTree } from './lib/ts-escape-hatches.mjs';

const FIX = {
  'as-any': 'narrow with a type guard, give the value its real type, or add a `.d.ts` for the untyped module',
  'ts-ignore': 'fix the type error or add a `.d.ts`; for a known upstream bug use `// @ts-expect-error <reason>`, which fails once the error is gone',
  'any-type': 'write the real type, or use `unknown` and narrow it with a type guard',
  'as-unknown-as': 'narrow with a type guard, or fix the source type (a `.d.ts` for an untyped module) instead of double-casting',
  'catch-swallow': 'log or rethrow the error; if dropping it is correct, put `// swallow-ok: <reason>` inside the catch block',
  'promise-swallow': 'log or rethrow in the handler; if dropping it is correct, put `/* swallow-ok: <reason> */` inside the handler',
};

function run() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    report: { type: 'boolean' }, json: { type: 'boolean' },
    update: { type: 'boolean' }, 'allow-increase': { type: 'boolean' },
  } });
  if (values.update && (values.report || values.json)) throw new Error('--update cannot be combined with --report or --json');
  const root = resolve(values.root);
  const { totals, files } = scanTree(root);
  const sitesOf = (category, inPath = () => true) => Object.entries(files).filter(([path]) => inPath(path))
    .flatMap(([path, { sites }]) => sites.filter((site) => site.category === category).map(({ line }) => `${path}:${line}`));
  const topFiles = (category, limit) => Object.entries(files)
    .map(([path, { counts }]) => ({ path, count: counts[category] }))
    .filter(({ count }) => count > 0).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)).slice(0, limit);

  if (values.json) {
    console.log(JSON.stringify({ totals, topFiles: Object.fromEntries(Object.keys(totals).map((c) => [c, topFiles(c, 20)])) }, null, 2));
    return 0;
  }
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
  const override = values.update && values['allow-increase'];
  const recorded = Object.keys(baseline?.totals ?? {});
  if (baseline && !override && (recorded.length !== RATCHETED.length || RATCHETED.some((c) => !recorded.includes(c)))) {
    console.error(`Baseline categories [${recorded.sort()}] differ from the scanner's [${RATCHETED}]. Only a change to scripts/lib/ts-escape-hatches.mjs causes this; regenerate with node scripts/check-ts-escape-hatches.mjs --update --allow-increase in that same change.`);
    failed = true;
  }
  let changed;
  for (const category of RATCHETED) {
    const previous = baseline?.totals[category];
    if (previous === undefined) continue;
    const current = totals[category];
    if (current > previous && !override) {
      console.error(`${category}: baseline ${previous}, current ${current} (+${current - previous}). Fix: ${FIX[category]}.`);
      // Totals cannot say which site is new; the files this change touched usually can.
      changed ??= changedFiles(root);
      if (changed.error === undefined) {
        console.error(`  sites in files changed since ${describeBase(changed.base)}:`);
        for (const site of sitesOf(category, (path) => changed.changed.has(path))) console.error(`  ${site}`);
      } else {
        console.error(`  (no merge base to narrow by: ${changed.error}) files with the most:`);
        for (const { path, count } of topFiles(category, 15)) console.error(`  ${count}\t${path}`);
      }
      failed = true;
    } else if (current < previous && !values.update) {
      console.log(`${category} went down by ${previous - current}; lock it in with \`pnpm ts-escape-hatches:update\``);
    }
  }
  if (failed) return 1;
  if (values.update) {
    const next = Object.fromEntries(RATCHETED.map((category) => [category, totals[category]]));
    writeFileSync(baselinePath, `${JSON.stringify({ version: 1, totals: next }, null, 2)}\n`);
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
