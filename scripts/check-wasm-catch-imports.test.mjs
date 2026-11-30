/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED, directCalls, functionImports, leakingImports } from './check-wasm-catch-imports.mjs';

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
const glue = caught('__wbg_leak_0123456789abcdef', 'host(arg0)')
  + caught('__wbg_flag_0123456789abcdef', 'arg0 > 0')
  + '        __wbg_plain_0123456789abcdef: function(arg0) {\n            const ret = arg0;\n            return ret;\n        },\n'
  + caught('__wbg_get_0123456789abcdef', 'Reflect.get(arg0, arg1)');

test('reads every function import with its result type', () => {
  assert.equal(new WebAssembly.Module(module).constructor, WebAssembly.Module, 'fixture is a valid module');
  assert.deepEqual(functionImports(module).map(({ name, returnsExternref }) => [name, returnsExternref]), [
    ['__wbg_leak_0123456789abcdef', true],
    ['__wbg_flag_0123456789abcdef', false],
    ['__wbg_plain_0123456789abcdef', true],
    ['__wbg_get_0123456789abcdef', true],
  ]);
});

test('flags caught externref imports, not primitives or uncaught ones', () => {
  assert.deepEqual(leakingImports(glue, module).map(({ name }) => name),
    ['__wbg_leak_0123456789abcdef', '__wbg_get_0123456789abcdef']);
});

test('an allowed js-sys import passes only with its exact statement', () => {
  assert.deepEqual(leakingImports(glue, module, ALLOWED['pkg-diff']).map(({ name }) => name),
    ['__wbg_leak_0123456789abcdef']);
  const other = glue.replace('Reflect.get(arg0, arg1)', 'Reflect.get(arg1, arg0)');
  assert.deepEqual(leakingImports(other, module, ALLOWED['pkg-diff']).map(({ name }) => name),
    ['__wbg_leak_0123456789abcdef', '__wbg_get_0123456789abcdef']);
});

test('finds direct js-sys catch calls in Rust source, not comments or lookalikes', () => {
  const source = [
    'let a = js_sys::Reflect::get(&o, &k)?;',
    'let b = Reflect::get_u32(&o, 1)?;',
    'on_event.call1(&JsValue::NULL, &event)?;',
    'let c = js_sys::JSON::parse(&text)?;',
    'if let Some(i) = js_sys::try_iter(&v)? {}',
    '// callback.call0(&JsValue::NULL) used to leak',
    'hygiene.apply(&mut mesh);',
    'let d = crate::js_catch::reflect_get(&o, &k)?;',
    'Reflect::set(&o, &k, &v)?;',
  ].join('\n');
  assert.deepEqual(directCalls(source).map(hit => hit.split(':')[0]), ['1', '2', '3', '4', '5']);
});
