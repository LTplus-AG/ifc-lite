#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: one ifcx-param evaluator version for the whole repository.
 *
 * The root Cargo.toml pins the crate exactly (`ifcx-param = "=0.4.0"`), and
 * the npm package of the same name carries the same version. Every other
 * tracked Cargo.toml that gives the crate a version (tools/product-edit is its
 * own workspace) must give the same exact pin, and every tracked
 * package.json that names the npm package must ask for exactly that version:
 * a range, a tag or another version would let the MCP server, the viewer and
 * the Rust slice evaluate one definition differently.
 *
 * Fails closed: no exact crate pin, or no manifest naming the package, is an
 * error rather than a pass.
 *
 * `--root <dir>` points the reads at another git tree, for the test.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const NAME = 'ifcx-param';
const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions'];

/** The version requirements a Cargo.toml gives the crate; none for `workspace = true` or a Git source. */
export function crateRequirements(cargoToml) {
  return [...cargoToml.matchAll(/^ifcx-param\s*=\s*(?:"([^"]*)"|\{[^}\n]*?\bversion\s*=\s*"([^"]*)")/gm)].map((m) => m[1] ?? m[2]);
}

/** The exact version the root crate pin names. Throws when there is none. */
export function cratePin(cargoToml) {
  const pins = crateRequirements(cargoToml);
  const exact = pins.length === 1 && /^=\s*(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)$/.exec(pins[0]);
  if (!exact) throw new Error(`Cargo.toml must pin ${NAME} once, as "=x.y.z"; found ${JSON.stringify(pins)}`);
  return exact[1];
}

/** Every specifier a manifest gives the npm package, with the field it is in. */
export function specifiers(manifest) {
  const tables = FIELDS.map((field) => [field, manifest[field]]);
  tables.push(['pnpm.overrides', manifest.pnpm?.overrides]);
  return tables.flatMap(([field, table]) => Object.entries(table ?? {})
    // An override key may carry a range or a parent: `ifcx-param@0`, `a>ifcx-param`.
    .filter(([key, spec]) => /(^|>)ifcx-param(@|$)/.test(key) || /^npm:ifcx-param(@|$)/.test(String(spec)))
    .map(([key, spec]) => ({ field, key, spec })));
}

const tracked = (root, name) => execFileSync('git', ['ls-files', '-z', '--', name, `*/${name}`], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

export function check(root) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const want = cratePin(read('Cargo.toml'));
  const crates = tracked(root, 'Cargo.toml').flatMap((file) => crateRequirements(read(file)).map((spec) => ({ file, at: NAME, spec, expect: `=${want}` })));
  const npm = tracked(root, 'package.json').flatMap((file) => specifiers(JSON.parse(read(file)))
    .map(({ field, key, spec }) => ({ file, at: `${field}["${key}"]`, spec, expect: want })));
  if (!npm.length) throw new Error(`no package.json names ${NAME}: remove this check with the last dependency`);
  const found = [...crates, ...npm];
  return { want, found, wrong: found.filter((s) => s.spec !== s.expect && s.spec !== `npm:${NAME}@${want}`) };
}

if (isMainEntry(import.meta.url)) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? resolve(dirname(fileURLToPath(import.meta.url)), '..') : resolve(process.argv[at + 1]);
  try {
    const { want, found, wrong } = check(root);
    for (const s of wrong) console.error(`${s.file}: ${s.at} is "${s.spec}", but the root Cargo.toml pins ${NAME} ${want}. Write "${s.expect}".`);
    if (wrong.length) process.exitCode = 1;
    else console.log(`OK: ${found.length} manifest entr${found.length === 1 ? 'y pins' : 'ies pin'} ${NAME} ${want}, as the root Cargo.toml does.`);
  } catch (err) {
    console.error(`check-ifcx-param-pin: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}
