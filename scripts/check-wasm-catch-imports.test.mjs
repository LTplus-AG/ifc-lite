/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Drives the CLI only, as CI runs it, so the test needs nothing from the
// script's module surface.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const script = join(dirname(fileURLToPath(import.meta.url)), 'check-wasm-catch-imports.mjs');
const work = mkdtempSync(join(tmpdir(), 'catch-imports-'));
after(() => rmSync(work, { recursive: true, force: true }));

const bytes = text => [...new TextEncoder().encode(text)];
const name = text => [bytes(text).length, ...bytes(text)];
const leb = value => (value < 0x80 ? [value] : [(value & 0x7f) | 0x80, ...leb(value >> 7)]);
const section = (id, body) => [id, ...leb(body.length), ...body];
const funcImport = (field, type) => [...name('./x_bg.js'), ...name(field), 0x00, type];

// Types: 0 = () -> externref, 1 = (externref) -> i32. Imports also carry a
// table and a memory, so the reader must skip non-function kinds.
const module = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ...section(1, [2, 0x60, 0, 1, 0x6f, 0x60, 1, 0x6f, 1, 0x7f]),
  ...section(2, [6,
    ...funcImport('__wbg_leak_0123456789abcdef', 0),
    ...funcImport('__wbg_flag_0123456789abcdef', 1),
    ...funcImport('__wbg_plain_0123456789abcdef', 0),
    ...funcImport('__wbg_get_0123456789abcdef', 0),
    ...name('./x_bg.js'), ...name('table'), 0x01, 0x6f, 0x00, 0x01,
    ...name('./x_bg.js'), ...name('memory'), 0x02, 0x00, 0x11,
  ]),
]);

const caught = (field, statement) =>
  `        ${field}: function() { return handleError(function (arg0, arg1) {\n            const ret = ${statement};\n            return ret;\n        }, arguments); },\n`;
const uncaught = field => `        ${field}: function(arg0) {\n            const ret = arg0;\n            return ret;\n        },\n`;
const glue = ({ caughtLeak = true, get = 'Reflect.get(arg0, arg1)' } = {}) =>
  (caughtLeak ? caught('__wbg_leak_0123456789abcdef', 'host(arg0)') : uncaught('__wbg_leak_0123456789abcdef'))
  + caught('__wbg_flag_0123456789abcdef', 'arg0 > 0')
  + uncaught('__wbg_plain_0123456789abcdef') + caught('__wbg_get_0123456789abcdef', get);

/** One bundle directory `<dir>` holding x_bg.wasm and x.js, plus a Rust source root. */
function check(dir, js, rust = {}) {
  const root = mkdtempSync(join(work, 'case-'));
  mkdirSync(join(root, 'bundles', dir), { recursive: true });
  writeFileSync(join(root, 'bundles', dir, 'x_bg.wasm'), module);
  writeFileSync(join(root, 'bundles', dir, 'x.js'), js);
  mkdirSync(join(root, 'src'));
  for (const [file, text] of Object.entries(rust)) {
    mkdirSync(dirname(join(root, 'src', file)), { recursive: true });
    writeFileSync(join(root, 'src', file), text);
  }
  const run = spawnSync(process.execPath, [script, '--bundles', join(root, 'bundles'), '--sources', join(root, 'src')],
    { encoding: 'utf8' });
  const errors = run.stderr.split('\n').filter(line => line.startsWith('::error'));
  return { stdout: run.stdout.trim(), status: run.status, errors };
}

test('flags caught externref imports, not primitive-returning or uncaught ones', () => {
  assert.ok(new WebAssembly.Module(module) instanceof WebAssembly.Module, 'the fixture is a valid module');
  const run = check('pkg', glue());
  assert.equal(run.stdout, 'pkg: 2 leaking caught import(s)');
  assert.equal(run.status, 1);
  assert.deepEqual(run.errors.map(line => line.match(/__wbg_\w+/)[0]),
    ['__wbg_leak_0123456789abcdef', '__wbg_get_0123456789abcdef']);
});

test('a bundle allowlist passes a js-sys import only with its exact statement', () => {
  for (const [dir, get, expected] of [
    ['pkg-diff', 'Reflect.get(arg0, arg1)', 1],
    ['pkg-diff-decode-test', 'Reflect.get(arg0, arg1)', 1],
    ['pkg-diff', 'Reflect.get(arg1, arg0)', 2],
    ['pkg-retained', 'Reflect.get(arg0, arg1)', 1],
    ['pkg-rhino', 'Reflect.get(arg0, arg1)', 2],
  ]) {
    const run = check(dir, glue({ get }));
    assert.equal(run.stdout, `${dir}: ${expected} leaking caught import(s)`, `${dir} ${get}`);
    assert.equal(run.status, 1, `${dir} ${get}`);
  }
});

test('a bundle without caught externref imports passes', () => {
  const run = check('pkg-diff', glue({ caughtLeak: false }));
  assert.equal(run.stdout, 'pkg-diff: no leaking caught imports');
  assert.equal(run.status, 0);
});

test('fails closed on a glue layout it cannot parse', () => {
  const run = check('pkg', 'function handleError(f, args) { try { return f.apply(this, args); } catch (e) {} }\n'
    + 'export function __wbg_leak_0123456789abcdef() { return handleError(function (arg0) { return host(arg0); }, arguments); }\n');
  assert.equal(run.stdout, '');
  assert.equal(run.status, 1);
  assert.match(run.errors.join('\n'), /parsed 0 of 1 caught imports/);
  const spaced = check('pkg', 'function handleError(f, args) { try { return f.apply(this, args); } catch (e) {} }\n'
    + caught('__wbg_leak_0123456789abcdef', 'host(arg0)').replace('handleError(', 'handleError ('));
  assert.equal(spaced.status, 1);
  assert.match(spaced.errors.join('\n'), /parsed 0 of 1 caught imports/);
});

test('fails on direct js-sys catch calls in Rust source, not comments, lookalikes or exempt files', () => {
  const direct = [
    'let a = js_sys::Reflect::get(&o, &k)?;',
    'let b = Reflect::get_u32(&o, 1)?;',
    'on_event.call1(&JsValue::NULL, &event)?;',
    'let c = js_sys::JSON::parse(&text)?;',
    'if let Some(i) = js_sys::try_iter(&v)? {}',
    '// callback.call0(&JsValue::NULL) used to leak',
    'hygiene.apply(&mut mesh);',
    'let d = crate::js_catch::reflect_get(&o, &k)?;',
    'Reflect::set(&o, &k, &v)?;',
    'use js_sys::{Array, Reflect as HostReflect};',
    'use js_sys::Reflect::get as host_get;',
    'let parse = js_sys::JSON::parse;',
    'use js_sys::Reflect::{get as host_get};',
    'use js_sys::JSON::*;',
  ].join('\n');
  const run = check('pkg-diff', glue({ caughtLeak: false }),
    { 'host.rs': direct, 'js_catch.rs': direct, 'host_tests.rs': direct, 'tests/case.rs': direct, 'nested/tests/case.rs': direct });
  assert.equal(run.stdout, 'pkg-diff: no leaking caught imports');
  assert.equal(run.status, 1);
  assert.deepEqual(run.errors.map(line => line.match(/\((\d+): /)[1]), ['1', '2', '3', '4', '5', '10', '11', '12', '13', '14']);
  assert.ok(run.errors.every(line => line.includes('host.rs')), 'only the non-exempt file is reported');
});
