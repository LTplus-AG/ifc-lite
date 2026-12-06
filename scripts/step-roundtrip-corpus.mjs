// SPDX-License-Identifier: MPL-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compareStep } from './step-roundtrip/compare.mjs';

const repo = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    workspace: { type: 'string', default: repo },
    models: { type: 'string', default: join(repo, 'tests/models') },
    file: { type: 'string', multiple: true },
    compare: { type: 'boolean' },
  },
});

if (values.compare) {
  if (positionals.length !== 2) throw new Error('Usage: --compare before.ifc after.ifc');
  const result = compareStep(...positionals.map((path) => readFileSync(path)));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'pass' ? 0 : 1);
}
if (positionals.length) throw new Error('Use --file PATH to select fixture paths from the manifest');

const workspace = resolve(values.workspace);
const models = resolve(values.models);
const manifest = JSON.parse(readFileSync(join(repo, 'tests/models/manifest.json'), 'utf8'));
const fixtures = manifest.files.filter(({ path }) => /\.ifc$/i.test(path) || /^ifc5\/.*\.ifcx$/i.test(path));
for (const path of values.file ?? []) {
  if (!fixtures.some((fixture) => fixture.path === path)) throw new Error(`Unknown round-trip fixture: ${path}`);
}
const selected = values.file ? fixtures.filter(({ path }) => values.file.includes(path)) : fixtures;
for (const name of ['encoding', 'parser', 'export', 'mutations', 'data', 'ifcx']) {
  if (!existsSync(join(workspace, 'packages', name, 'dist/index.js'))) {
    throw new Error(`Missing ${name} build under ${workspace}. Run pnpm build --filter=@ifc-lite/export.`);
  }
}
const topLevel = spawnSync('git', ['-C', workspace, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
const headRev = topLevel.status === 0 && realpathSync(topLevel.stdout.trim()) === realpathSync(workspace)
  ? spawnSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  : null;
const revision = headRev?.status === 0 ? headRev.stdout.trim() : 'unknown';
const probe = join(import.meta.dirname, 'step-roundtrip/probe.mjs');
const results = [];
for (const entry of selected) {
  const child = spawnSync(process.execPath, ['--max-old-space-size=8192', probe, workspace, models, JSON.stringify(entry)], {
    encoding: 'utf8',
    timeout: 240_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const input = child.status === 0 && child.stdout
    ? JSON.parse(child.stdout)
    : { input: { status: 'blocked', cause: 'probe process failed', detail: child.error?.message ?? child.signal ?? child.stderr.slice(-500) } };
  console.error(`${results.length + 1}/${selected.length} ${entry.path}: ${[input.save?.status, input.property?.status, input.ifc4ViaIfcx?.status ?? input.ifcxViaIfc4?.status, input.input?.cause].filter(Boolean).join(' / ')}`);
  results.push({ path: entry.path, ...input });
}

function score(entries, key) {
  const causes = {};
  const notApplicable = [];
  let passed = 0;
  for (const result of entries) {
    const outcome = result[key] ?? result.input;
    if (outcome.status === 'pass') passed++;
    else if (outcome.status === 'n/a') notApplicable.push(result.path);
    else (causes[outcome.cause] ??= []).push(result.path);
  }
  const applicable = entries.length - notApplicable.length;
  return {
    passed,
    applicable,
    total: entries.length,
    percent: applicable ? Math.round(10000 * passed / applicable) / 100 : null,
    causes,
    notApplicable,
  };
}

const step = results.filter(({ path }) => /\.ifc$/i.test(path));
const ifc4 = step.filter(({ schema }) => schema === 'IFC4');
const ifcx = results.filter(({ path }) => /\.ifcx$/i.test(path));
const summary = {
  save: score(step, 'save'),
  headerEqualIgnoringTimestamp: step.filter(({ save }) => save?.headerEqual).length,
  originalBytesIdentical: step.filter(({ save }) => save?.originalBytesIdentical).length,
  property: score(step, 'property'),
  ifc4ViaIfcx: score(ifc4, 'ifc4ViaIfcx'),
  undecidedIfc4Scope: step.filter(({ schema }) => schema === undefined).map(({ path }) => path),
  ifcxViaIfc4: score(ifcx, 'ifcxViaIfc4'),
};
console.log(JSON.stringify({ revision, summary, results }, null, 2));
