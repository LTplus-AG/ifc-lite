#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fails when a built wasm bundle has a caught (`handleError`) import whose wasm
 * signature returns an externref. Under wasm-bindgen's externref ABI such an
 * import leaks one table slot every time JS throws (wasm-bindgen#5493), so our
 * shims return nothing and park their value for a `take` import instead
 * (rust/wasm-bindings/src/js_catch.rs). Run after `bash scripts/build-wasm.sh`;
 * checks every bundle present under packages/wasm.
 *
 * The glue cannot tell our own call of an allowed js-sys import from js-sys's,
 * so it also fails on a direct call of a js-sys catch function in the Rust that
 * builds those bundles. That source scan is a lexical proxy: it misses
 * whitespace inside paths, macro-generated calls and alias chains. The glue
 * check and packages/wasm/test/catch-import-leaks.test.mjs are the guards.
 *
 *   node scripts/check-wasm-catch-imports.mjs [--bundles <dir>] [--sources <dir>]...
 * `--bundles` replaces packages/wasm as the directory holding the pkg* bundles;
 * each `--sources` replaces the default Rust source roots. Both are
 * repo-relative unless absolute.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainEntry } from './lib/is-main-entry.mjs';

const EXTERNREF = 0x6f;

// js-sys imports we cannot route through a take shim, per bundle (a prefix
// match, so the diff decode-test bundle shares pkg-diff's). An allowed import is
// matched by name and statement, so our own code calling the same js-sys
// function would pass unnoticed in these two bundles only.
const TRY_ITER = [
  // js_sys::try_iter, linked through serde-wasm-bindgen's generic deserializer.
  // No decoded type of ours reaches it: sequence fields use
  // rust/wasm-bindings/src/js_sequence.rs.
  ['get', 'Reflect.get(arg0, arg1)'],
  ['call', 'arg0.call(arg1)'],
  ['next', 'arg0.next()'],
];
const ALLOWED = Object.freeze({
  'pkg-retained': [
    ...TRY_ITER,
    // js_sys::futures::future_to_promise settles each async export's Promise
    // through its resolving functions, which never throw.
    ['call', 'arg0.call(arg1, arg2)'],
  ],
  'pkg-diff': TRY_ITER,
});
const allowedFor = dir => Object.entries(ALLOWED).find(([prefix]) => dir.startsWith(prefix))?.[1] ?? [];

function reader(bytes) {
  let at = 0;
  const u32 = () => {
    let value = 0, shift = 0, byte;
    do {
      byte = bytes[at++];
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return value;
  };
  const name = () => {
    const length = u32();
    const text = new TextDecoder().decode(bytes.subarray(at, at + length));
    at += length;
    return text;
  };
  const skipLimits = () => { const flags = u32(); u32(); if (flags & 1) u32(); };
  return { u32, name, skipLimits, byte: () => bytes[at++], get at() { return at; }, set at(next) { at = next; } };
}

/** `{ module, name, returnsExternref }` for every imported function. */
function functionImports(bytes) {
  const r = reader(bytes);
  r.at = 8; // magic + version
  const results = [];
  const imports = [];
  while (r.at < bytes.length) {
    const id = r.byte();
    const size = r.u32();
    const end = r.at + size;
    if (id === 1) {
      for (let count = r.u32(); count > 0; count--) {
        if (r.byte() !== 0x60) throw new Error('unsupported wasm type form');
        for (let params = r.u32(); params > 0; params--) r.byte();
        const types = [];
        for (let n = r.u32(); n > 0; n--) types.push(r.byte());
        results.push(types);
      }
    } else if (id === 2) {
      for (let count = r.u32(); count > 0; count--) {
        const module = r.name();
        const name = r.name();
        const kind = r.byte();
        if (kind === 0) {
          const type = r.u32();
          imports.push({ module, name, returnsExternref: results[type].includes(EXTERNREF) });
        } else if (kind === 1) { r.byte(); r.skipLimits(); }
        else if (kind === 2) r.skipLimits();
        else if (kind === 3) { r.byte(); r.byte(); }
        else if (kind === 4) { r.byte(); r.u32(); }
        else throw new Error(`unsupported wasm import kind ${kind}`);
      }
      return imports;
    }
    r.at = end;
  }
  return imports;
}

/** Caught imports in the glue, keyed by name, with the JS statement they run. */
function caughtImports(glue) {
  const caught = new Map();
  for (const match of glue.matchAll(/(__wbg_[A-Za-z0-9_]+): function\(\) \{ return handleError\(function \([^)]*\) \{\n\s*const ret = (.*);\n/g)) {
    caught.set(match[1], match[2]);
  }
  for (const match of glue.matchAll(/(__wbg_[A-Za-z0-9_]+): function\(\) \{ return handleError\(/g)) {
    if (!caught.has(match[1])) caught.set(match[1], '');
  }
  return caught;
}

/** Leaking imports of one bundle: caught, externref-returning and not allowed. */
function leakingImports(caught, wasm, allowed = []) {
  return functionImports(wasm).filter(({ name, returnsExternref }) => {
    if (!returnsExternref || !caught.has(name)) return false;
    const base = name.replace(/^__wbg_/, '').replace(/_[0-9a-f]{16}$/, '');
    return !allowed.some(([allowedBase, statement]) => allowedBase === base && statement === caught.get(name));
  }).map(({ name }) => ({ name, statement: caught.get(name) }));
}

// js-sys catch functions that return a value: any use of their path (a call,
// a `use ... as` of the function, a function pointer), any alias of their
// owner, any grouped or glob import out of it (call harmless members such as
// Reflect::set by path), and method-syntax calls. Test files, whose bundles
// never ship, and the two modules that wrap them are exempt.
const DIRECT = /\bReflect::(?:get\w*|apply|construct|\{|\*)|\bJSON::(?:parse|stringify\w*|\{|\*)|\btry_iter\b|\b(?:Reflect|JSON)\s+as\b|\.call[0-9]\(/;
const SOURCES = ['rust/wasm-bindings/src', 'rust/diff-wasm/src', 'rust/rhino-wasm/src', 'rust/geoparquet-wasm/src', 'rust/semantic-wasm/src', 'rust/render-optics-wasm/src', 'rust/solar/src', 'rust/geometry/src', 'rust/processing/src'];
const EXEMPT = /(?:^|\/)(?:js_catch|js_sequence)\.rs$|_tests?\.rs$|(?:^|\/)tests?\.rs$|(?:^|\/)tests?\//;

/** `line: text` of every direct js-sys catch call in one Rust source. */
function directCalls(source) {
  return source.split('\n').flatMap((line, index) =>
    DIRECT.test(line.replace(/\/\/.*$/, '')) ? [`${index + 1}: ${line.trim()}`] : []);
}

function rustFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? rustFiles(path) : entry.name.endsWith('.rs') ? [path] : [];
  });
}

function main(argv) {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { values } = parseArgs({ args: argv, options: {
    bundles: { type: 'string', default: join(repo, 'packages', 'wasm') },
    sources: { type: 'string', multiple: true, default: SOURCES },
  } });
  const roots = [...values.sources, values.bundles].map(dir => resolve(repo, dir));
  const missing = roots.filter(dir => !existsSync(dir));
  if (missing.length) {
    console.error(`check-wasm-catch-imports: no such directory: ${missing.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  let failed = false;
  for (const [source, path] of roots.slice(0, -1).flatMap(dir => rustFiles(dir).map(path => [dir, path]))) {
    // Exemptions match below the source root, so its own location never counts.
    if (EXEMPT.test(relative(source, path))) continue;
    const file = relative(repo, path);
    for (const hit of directCalls(readFileSync(path, 'utf8'))) {
      console.error(`::error file=${file}::direct js-sys catch call leaks a table slot when JS throws (${hit}); use rust/wasm-bindings/src/js_catch.rs or a take shim.`);
      failed = true;
    }
  }
  const root = roots.at(-1);
  const bundles = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('pkg')).map(entry => entry.name).flatMap(dir => {
    const wasm = readdirSync(join(root, dir)).find(file => file.endsWith('_bg.wasm'));
    const glue = wasm && join(root, dir, wasm.replace(/_bg\.wasm$/, '.js'));
    return wasm && existsSync(glue) ? [{ dir, glue, wasm: join(root, dir, wasm) }] : [];
  });
  if (!bundles.length) {
    console.error(`check-wasm-catch-imports: no built bundle under ${root}; run bash scripts/build-wasm.sh`);
    process.exitCode = 1;
    return;
  }
  for (const { dir, glue, wasm } of bundles) {
    const text = readFileSync(glue, 'utf8');
    const caught = caughtImports(text);
    // A glue layout this parser does not know would read as "nothing caught",
    // so count every handleError call except its definition, in any layout.
    const callSites = text.match(/(?<!function\s+)\bhandleError\s*\(/g)?.length ?? 0;
    if (caught.size !== callSites) {
      console.error(`::error::${dir}: parsed ${caught.size} of ${callSites} caught imports; update caughtImports for this wasm-bindgen output.`);
      failed = true;
      continue;
    }
    const leaks = leakingImports(caught, readFileSync(wasm), allowedFor(dir));
    for (const { name, statement } of leaks) {
      console.error(`::error::${dir}: caught import ${name} returns an externref and leaks a table slot when JS throws (${statement || 'see glue'}). Park the value for a take import (rust/wasm-bindings/src/js_catch.rs).`);
    }
    failed ||= leaks.length > 0;
    console.log(`${dir}: ${leaks.length ? `${leaks.length} leaking caught import(s)` : 'no leaking caught imports'}`);
  }
  if (failed) process.exitCode = 1;
}

if (isMainEntry(import.meta.url)) main(process.argv.slice(2));
