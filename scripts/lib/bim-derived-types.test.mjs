/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BimDerivedTypeError, derivedTypeLines } from './bim-derived-types.mjs';

function withSources(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'bim-derived-types-'));
  try {
    for (const [rel, text] of Object.entries(files)) writeFileSync(join(root, rel), text);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const group = (sources, roots) => ({ title: 'Test types', namespace: 'BimTest', sources, roots });

test('emits the roots first, then their transitive dependencies, inside one namespace', () => {
  withSources({
    'a.ts': [
      'export interface Root { child: Child; list: Array<Leaf>; }',
      'export type Unused = { n: number };',
    ].join('\n'),
    'b.ts': 'export interface Child { leaf: Leaf; }\nexport interface Leaf { v: string; }',
  }, (root) => {
    const lines = derivedTypeLines(root, [group(['a.ts', 'b.ts'], ['Root'])]);
    const body = lines.join('\n');
    assert.ok(body.includes('declare namespace BimTest {'), body);
    assert.ok(body.trimEnd().endsWith('}'), body);
    const order = ['interface Root', 'interface Child', 'interface Leaf'].map((s) => body.indexOf(s));
    assert.ok(order.every((i) => i > 0), body);
    assert.deepEqual([...order].sort((x, y) => x - y), order, 'roots, then discovery order');
    assert.ok(!body.includes('Unused'), 'an unreferenced declaration is not emitted');
    assert.ok(!body.includes('interface Array'), 'ambient names are not resolved');
  });
});

test('keeps a declaration\'s JSDoc but not the licence header above it', () => {
  withSources({
    'a.ts': '/* MPL licence header */\n\n/** The root. */\nexport interface Root { n: number; }',
  }, (root) => {
    const body = derivedTypeLines(root, [group(['a.ts'], ['Root'])]).join('\n');
    assert.ok(body.includes('  /** The root. */\n  export interface Root'), body);
    assert.ok(!body.includes('licence'), body);
  });
});

test('leaves out an omitted member with its JSDoc, and does not chase its referenced types', () => {
  withSources({
    'a.ts': 'export interface Root {\n  n: number;\n  /** Told. */\n  on?: (x: number, detail: ExternalOnly) => void;\n  last?: string;\n}',
  }, (root) => {
    const body = derivedTypeLines(root, [{ ...group(['a.ts'], ['Root']), omit: { Root: ['on'] } }]).join('\n');
    assert.ok(body.includes('  export interface Root {\n    n: number;\n    last?: string;\n  }'), body);
    assert.ok(body.includes('// Left out, as a script cannot use it: Root.on'), body);
    assert.ok(!body.includes('ExternalOnly'), body);
    assert.throws(
      () => derivedTypeLines(root, [{ ...group(['a.ts'], ['Root']), omit: { Root: ['gone'] } }]),
      (err) => err instanceof BimDerivedTypeError && /has no member 'gone'/.test(err.message),
    );
  });
});

test('a type parameter is not chased as a type name', () => {
  withSources({ 'a.ts': 'export interface Box<T> { value: T; }' }, (root) => {
    const body = derivedTypeLines(root, [group(['a.ts'], ['Box'])]).join('\n');
    assert.ok(body.includes('interface Box<T>'), body);
  });
});

test('a const string tuple behind `typeof` is emitted as a readonly declaration', () => {
  withSources({
    'a.ts': "export const KINDS = ['a', 'b'] as const;\nexport type Kind = (typeof KINDS)[number];",
  }, (root) => {
    const body = derivedTypeLines(root, [group(['a.ts'], ['Kind'])]).join('\n');
    assert.ok(body.includes("const KINDS: readonly ['a', 'b'];"), body);
  });
});

test('groups are separated by one blank line', () => {
  withSources({ 'a.ts': 'export type A = number;', 'b.ts': 'export type B = string;' }, (root) => {
    const lines = derivedTypeLines(root, [group(['a.ts'], ['A']), group(['b.ts'], ['B'])]);
    const second = lines.findIndex((l, i) => i > 0 && l.startsWith('// ── Test types'));
    assert.equal(lines[second - 1], '');
    assert.equal(lines[second - 2], '}');
  });
});

test('an unresolvable name refuses, naming the sources searched', () => {
  withSources({ 'a.ts': 'export interface Root { m: Missing; }' }, (root) => {
    assert.throws(
      () => derivedTypeLines(root, [group(['a.ts'], ['Root'])]),
      (err) => err instanceof BimDerivedTypeError &&
        /Cannot extract type 'Missing'/.test(err.message) && /\n {5}a\.ts\n/.test(err.message),
    );
  });
});

test('a name declared in two sources refuses rather than picking one', () => {
  withSources({ 'a.ts': 'export type Root = number;', 'b.ts': 'export type Root = string;' }, (root) => {
    assert.throws(
      () => derivedTypeLines(root, [group(['a.ts', 'b.ts'], ['Root'])]),
      (err) => err instanceof BimDerivedTypeError &&
        /Type 'Root' is declared in both a\.ts and b\.ts/.test(err.message),
    );
  });
});
