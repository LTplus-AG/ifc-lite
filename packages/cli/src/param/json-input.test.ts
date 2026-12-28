/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { shown } from './finding.js';
import { InputError, parseJson, readBounded } from './json-input.js';

const dir = mkdtempSync(join(tmpdir(), 'param-input-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const parse = (text: string, depth?: number) => parseJson(new TextEncoder().encode(text), 'f.json', depth);

describe('JSON input of the param commands (LTplus-AG/ifcx-param#94)', () => {
  it('rejects a non-finite JSON number before canonicalization', () => {
    expect(() => parse('{"rows":{"A":{"width":1e999}}}')).toThrow(InputError);
    expect(parse('{"width":"1e999"}')).toEqual({ width: '1e999' });
  });

  it('reads what JSON.parse reads', () => {
    const text = '\ufeff {"a": [{"b": "x{\\"}[", "c\\\\": 1.5}, {"b": []}, [], {}], "": {"a": null}, "d": "\\\\"} ';
    expect(parse(text)).toEqual(JSON.parse(text.trim()));
  });

  it.each([
    ['a repeated member', '{"a": 1, "b": {"a": 1}, "a": 2}'],
    ['a repeated member written with an escape', '{"a": 1, "\\u0061": 2}'],
    ['a repeated member in a list', '[{"a": [1, 2], "a": 1}]'],
  ])('refuses %s, which JSON.parse accepts', (_, text) => {
    expect(() => JSON.parse(text)).not.toThrow();
    expect(() => parse(text)).toThrow(/"a" twice/);
  });

  it('counts nesting and not brackets in strings', () => {
    expect(() => parse('[[["[[[["]]]', 3)).not.toThrow();
    expect(() => parse('[[[[]]]]', 3)).toThrow(/deeper than 3/);
    expect(() => parse('['.repeat(2_000_000))).toThrow(InputError);
  });

  it('counts lists and objects', () => {
    expect(() => parse(`[${'[],'.repeat(4_000_000)}[]]`)).toThrow(/more than 4000000 lists/);
  });

  it('puts no control character of the file into a message', () => {
    expect(() => parse('{"\\u001b[2J": 1, "\\u001b[2J": 2}')).toThrow(/"\\u001b\[2J" twice/);
    expect(shown('a\u009b\u202e\u2028')).toBe('"a\\u009b\\u202e\\u2028"');
  });

  it.each(['', '{', '{"a', '{"a\\', '"\\', '{"\\x": 1}', '{"a": 1,}', '[1 2]', '}'])('refuses the broken text %j as input', (text) => {
    expect(() => parse(text)).toThrow(InputError);
  });

  it('refuses bytes that are not UTF-8', () => {
    expect(() => parseJson(Uint8Array.of(0x22, 0xff, 0x22), 'f.json')).toThrow(/UTF-8/);
  });

  it('reads a file up to its limit and nothing that is no file', () => {
    const path = join(dir, 'a.json');
    writeFileSync(path, '12345');
    expect(readBounded(path, 5)).toHaveLength(5);
    expect(() => readBounded(path, 4)).toThrow(/larger than 4 bytes/);
    expect(() => readBounded(dir, 4)).toThrow(InputError);
    expect(() => readBounded(join(dir, 'none.json'), 4)).toThrow(InputError);
  });
});
