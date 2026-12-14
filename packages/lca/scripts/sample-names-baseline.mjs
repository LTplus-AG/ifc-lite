/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Rebuild test/fixtures/sample-names-main.json: what a ref's matcher (default
 * origin/main) assigns each name of test/sample-names.sweep.ts on
 * test/fixtures/synthetic-matcher.json. Run from packages/lca:
 *
 *   pnpm exec tsx scripts/sample-names-baseline.mjs [ref]
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ref = process.argv[2] ?? 'origin/main';
const root = new URL('..', import.meta.url);
// Inside the package, so the ref's src resolves its imports from this package's node_modules.
const dir = mkdtempSync(fileURLToPath(new URL('.baseline-src-', root)));
try {
  // From the repo root: in a subdirectory, git archive keeps only that directory's files.
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: fileURLToPath(root), encoding: 'utf8' }).trim();
  const archive = execFileSync('git', ['archive', `${ref}:packages/lca/src`], { cwd: top, maxBuffer: 1 << 28 });
  execFileSync('tar', ['-x', '-C', dir], { input: archive });
  const { matchMaterials, parseDataset } = await import(pathToFileURL(`${dir}/index.ts`).href);
  const { SWEEP_NAMES } = await import(new URL('test/sample-names.sweep.ts', root).href);
  const dataset = parseDataset(JSON.parse(readFileSync(new URL('test/fixtures/synthetic-matcher.json', root), 'utf8')));
  const { assignments } = await matchMaterials(SWEEP_NAMES.map((materialName, elementId) => ({ elementId, materialName, quantities: { kg: 1 } })), dataset);
  const lines = SWEEP_NAMES.map((name) => `${JSON.stringify(name)}:${JSON.stringify(assignments.get(name)?.code ?? null)}`);
  writeFileSync(new URL('test/fixtures/sample-names-main.json', root), `{\n${lines.join(',\n')}\n}\n`);
  console.log(`${SWEEP_NAMES.length} names from ${ref}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
