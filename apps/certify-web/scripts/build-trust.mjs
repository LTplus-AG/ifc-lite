/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writes public/trust-data.json (`ifc-certify-trust/v1`) from a clean checkout
 * of rattle-ifc and its release directory. Every number is counted here.
 *
 * Usage: node scripts/build-trust.mjs <rattle-ifc checkout> [<release directory>]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [checkout, release = join(checkout ?? '', 'dist')] = process.argv.slice(2);
if (!checkout) throw new Error('Usage: node scripts/build-trust.mjs <rattle-ifc checkout> [<release directory>]');
const root = resolve(checkout);
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });

const verification = readFileSync(join(release, 'verification.txt'), 'utf8');
const commit = /^Final commit ([0-9a-f]{40})$/m.exec(verification)?.[1];
if (!commit) throw new Error('verification.txt names no commit');

// Read from the commit, so files that are not part of the release cannot change the counts.
const paths = git('ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean);
const read = path => git('show', `${commit}:${path}`);
const lines = text => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
const count = extension => {
  const selected = paths.filter(path => path.endsWith(extension));
  return { files: selected.length, lines: selected.reduce((sum, path) => sum + lines(read(path)), 0) };
};
const total = pattern => {
  const selected = paths.filter(path => pattern.test(path));
  return { count: selected.length, total: selected.filter(path => /^#!\[total\]/m.test(read(path))).length };
};
const builds = paths.filter(path => /(^|\/)BUILD\.bazel$/.test(path));
const axioms = builds.filter(path => /\baxioms\s*=/.test(read(path)));
const foreign = builds.filter(path => /\b(cc_deps|rust_deps)\s*=/.test(read(path)));

// The table of mutations.py is a Python literal, so Python reads it.
const controls = JSON.parse(execFileSync('python3', ['-I', '-c', `
import ast, json, sys
scope = {}
for node in ast.parse(sys.stdin.read()).body:
    if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") in ("MUTATIONS", "CONTROLS"):
        value = {k.value: scope["MUTATIONS"] if isinstance(v, ast.Name) else ast.literal_eval(v) for k, v in zip(node.value.keys, node.value.values)} if isinstance(node.value, ast.Dict) else ast.literal_eval(node.value)
        scope[node.targets[0].id] = value
print(json.dumps([dict(zip(("crate", "name", "function", "before", "after"), (crate, *row))) for crate, rows in scope["CONTROLS"].items() for row in rows]))
`], { input: read('tests/mutations.py'), encoding: 'utf8' }));
const rejected = /(\d+)\/(\d+) mutation controls/.exec(verification);
if (!rejected || rejected[1] !== rejected[2] || Number(rejected[1]) !== controls.length) throw new Error(`The build log does not cover the ${controls.length} controls`);

const manifest = readFileSync(join(release, 'SHA256SUMS'));
const artifacts = manifest.toString('utf8').trim().split('\n').map(line => {
  const [, sha256, name] = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
  if (createHash('sha256').update(readFileSync(join(release, name))).digest('hex') !== sha256) throw new Error(`${name} does not match SHA256SUMS`);
  return { name, sha256, kind: /^ifc-/.test(name) ? 'program' : /^ifc4/.test(name) ? 'rules' : 'evidence' };
});
const rules = ['ifc4', 'ifc4x3'].map(name => {
  const { schema, compiled, total: all } = JSON.parse(readFileSync(join(release, `${name}.where.json`), 'utf8'));
  return { schema, compiled, total: all };
});

const output = {
  format: 'ifc-certify-trust/v1', commit, rattleCommit: /^Rattle ([0-9a-f]{40})/m.exec(verification)[1],
  manifestSha256: createHash('sha256').update(manifest).digest('hex'),
  source: { programs: count('.rt'), proofs: count('.antt') },
  axioms: { targets: builds.length, declaring: axioms.length }, foreignCode: foreign.length,
  libraries: total(/^[^/]+\/src\/lib\.rt$/), entryPoints: total(/^[^/]+\/src\/main\.rt$/),
  rules, controls, artifacts, buildLog: verification,
};
writeFileSync(new URL('../public/trust-data.json', import.meta.url), `${JSON.stringify(output, null, 1)}\n`);
const { buildLog: _, controls: __, artifacts: ___, ...summary } = output;
console.log(JSON.stringify({ ...summary, controls: controls.length, artifacts: artifacts.length }, null, 1));
