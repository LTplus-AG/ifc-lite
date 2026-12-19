#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: one ifcx-param evaluator version for the whole repository.
 *
 * The npm package carries the version of the crate of the same name. Every
 * tracked Cargo.lock that holds the crate must hold one same version, and every
 * tracked package.json that names the npm package must ask for exactly that
 * version: a range, a tag or another version would let the MCP server, the
 * viewer and the Rust slice evaluate one definition differently.
 *
 * The locks are read, not the manifests: cargo writes them in one fixed form
 * with the resolved version. A manifest that disagrees with its lock is for
 * `cargo --locked` to refuse: CI runs that for the root lock, and
 * tools/product-edit/build.sh for its own.
 *
 * Fails closed: no lock holding the crate, or no manifest naming the package,
 * is an error rather than a pass.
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
const ALIAS = /^npm:ifcx-param(@|$)/;

/** The versions of the crate a Cargo.lock holds. */
export function lockedVersions(cargoLock) {
  return cargoLock.split(/\r?\n(?=\[\[package\]\])/)
    .filter((block) => /^name = "ifcx-param"\r?$/m.test(block))
    .map((block) => {
      const version = /^version = "([^"]+)"\r?$/m.exec(block)?.[1];
      if (!version) throw new Error(`a Cargo.lock entry of ${NAME} has no version`);
      return version;
    });
}

/**
 * Every specifier a manifest gives the npm package, with where it stands. Override
 * objects nest, and "." in one is the version of the package whose key holds it.
 */
export function specifiers(manifest) {
  const walk = (table, at, owner) => Object.entries(table ?? {}).flatMap(([key, spec]) => {
    const name = key === '.' ? owner : key;
    const here = `${at}["${key}"]`;
    if (spec !== null && typeof spec === 'object') return walk(spec, here, name);
    // An override key may carry a range or a parent: `ifcx-param@0`, `a>ifcx-param`.
    return /(^|>)ifcx-param(@|$)/.test(name) || ALIAS.test(String(spec)) ? [{ at: here, spec }] : [];
  });
  return [...FIELDS.map((field) => [field, manifest[field]]), ['pnpm.overrides', manifest.pnpm?.overrides]]
    .flatMap(([field, table]) => walk(table, field, ''));
}

const tracked = (root, name) => execFileSync('git', ['ls-files', '-z', '--', name, `*/${name}`], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

export function check(root) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const locked = tracked(root, 'Cargo.lock').flatMap((file) => lockedVersions(read(file)).map((version) => ({ file, version })));
  const versions = [...new Set(locked.map((l) => l.version))];
  if (versions.length !== 1) {
    throw new Error(`the tracked Cargo.lock files must hold one version of ${NAME}; found ${locked.map((l) => `${l.version} in ${l.file}`).join(', ') || 'none'}`);
  }
  const [want] = versions;
  const npm = tracked(root, 'package.json').flatMap((file) => specifiers(JSON.parse(read(file)))
    .map((s) => ({ file, ...s, right: ALIAS.test(String(s.spec)) ? `npm:${NAME}@${want}` : want })));
  if (!npm.length) throw new Error(`no package.json names ${NAME}: remove this check with the last dependency`);
  return { want, locked, npm, wrong: npm.filter((s) => s.spec !== s.right) };
}

if (isMainEntry(import.meta.url)) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? resolve(dirname(fileURLToPath(import.meta.url)), '..') : resolve(process.argv[at + 1]);
  try {
    const { want, locked, npm, wrong } = check(root);
    for (const s of wrong) console.error(`${s.file}: ${s.at} is "${s.spec}", but Cargo.lock holds ${NAME} ${want}. Write "${s.right}".`);
    if (wrong.length) process.exitCode = 1;
    else console.log(`OK: ${NAME} ${want} in ${locked.map((l) => l.file).join(', ')} and ${npm.map((s) => s.file).join(', ')}.`);
  } catch (err) {
    console.error(`check-ifcx-param-pin: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}
