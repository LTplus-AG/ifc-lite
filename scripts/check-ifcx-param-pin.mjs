#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: one ifcx-param evaluator version for the whole repository.
 *
 * The root Cargo.toml pins the crate exactly (`ifcx-param = "=0.4.0"`), and
 * the npm package of the same name carries the same version. Every tracked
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

/** The exact version the crate pin names. Throws when there is none. */
export function cratePin(cargoToml) {
  const pins = [...cargoToml.matchAll(/^ifcx-param\s*=\s*(?:"([^"]*)"|\{[^}\n]*?\bversion\s*=\s*"([^"]*)")/gm)].map((m) => m[1] ?? m[2]);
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

export function check(root) {
  const want = cratePin(readFileSync(join(root, 'Cargo.toml'), 'utf8'));
  const files = execFileSync('git', ['ls-files', '-z', '--', 'package.json', '*/package.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const found = files.flatMap((file) => specifiers(JSON.parse(readFileSync(join(root, file), 'utf8'))).map((s) => ({ file, ...s })));
  if (!found.length) throw new Error(`no package.json names ${NAME}: remove this check with the last dependency`);
  return { want, found, wrong: found.filter((s) => s.spec !== want && s.spec !== `npm:${NAME}@${want}`) };
}

if (isMainEntry(import.meta.url)) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? resolve(dirname(fileURLToPath(import.meta.url)), '..') : resolve(process.argv[at + 1]);
  try {
    const { want, found, wrong } = check(root);
    for (const s of wrong) console.error(`${s.file}: ${s.field}["${s.key}"] is "${s.spec}", but Cargo.toml pins ${NAME} ${want}. Write "${want}".`);
    if (wrong.length) process.exitCode = 1;
    else console.log(`OK: ${found.length} manifest entr${found.length === 1 ? 'y pins' : 'ies pin'} ${NAME} ${want}, as Cargo.toml does.`);
  } catch (err) {
    console.error(`check-ifcx-param-pin: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}
