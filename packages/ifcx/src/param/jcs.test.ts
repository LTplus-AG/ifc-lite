/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JCS_MAX_DEPTH, JcsError, jcsCanonicalBytes, jcsCanonicalString } from './jcs.js';

interface Vectors {
  cases: { name: string; input: string; expected: string; expectedUtf8Hex: string }[];
  errors: { name: string; input: string; code: string }[];
}

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../tests/vectors/jcs/rfc8785.json', import.meta.url)), 'utf8'),
) as Vectors;

describe('RFC 8785 shared vectors (tests/vectors/jcs/rfc8785.json)', () => {
  it('loads a non-trivial vector set', () => {
    assert.ok(vectors.cases.length > 50);
    assert.ok(vectors.errors.length > 0);
  });

  for (const v of vectors.cases) {
    it(`canonicalises: ${v.name}`, () => {
      const parsed: unknown = JSON.parse(v.input);
      assert.strictEqual(jcsCanonicalString(parsed), v.expected);
      assert.strictEqual(Buffer.from(jcsCanonicalBytes(parsed)).toString('hex'), v.expectedUtf8Hex);
    });
  }

  for (const v of vectors.errors) {
    it(`rejects: ${v.name}`, () => {
      assert.throws(
        () => jcsCanonicalString(JSON.parse(v.input)),
        (e: unknown) => e instanceof JcsError && e.code === v.code,
      );
    });
  }

  it('is idempotent: canonical output re-parses to the same canonical output', () => {
    for (const v of vectors.cases) {
      assert.strictEqual(jcsCanonicalString(JSON.parse(v.expected)), v.expected, v.name);
    }
  });
});

describe('jcs unsupported values', () => {
  const rejects = (value: unknown, code: string) =>
    assert.throws(
      () => jcsCanonicalString(value),
      (e: unknown) => e instanceof JcsError && e.code === code,
    );

  it('rejects NaN and both infinities', () => {
    rejects(Number.NaN, 'non-finite-number');
    rejects(Number.POSITIVE_INFINITY, 'non-finite-number');
    rejects(Number.NEGATIVE_INFINITY, 'non-finite-number');
    rejects({ a: [Number.NaN] }, 'non-finite-number');
  });

  it('rejects undefined, functions, symbols and bigint, at top level and nested', () => {
    for (const v of [undefined, () => 1, Symbol('x'), 10n]) {
      rejects(v, 'unsupported-type');
      rejects({ k: v }, 'unsupported-type');
      rejects([v], 'unsupported-type');
    }
  });

  it('rejects sparse array holes', () => {
    // The hole is the input under test.
    // eslint-disable-next-line no-sparse-arrays
    rejects([1, , 3], 'unsupported-type');
    // PR #12778: a hole and an extra key would cancel out in a key count.
    // eslint-disable-next-line no-sparse-arrays
    rejects(Object.assign([1, , 3], { extra: 9 }), 'unsupported-type');
  });

  it('rejects accessor properties, so no getter runs while serialising (PR #12778)', () => {
    const accessor = (value: unknown) =>
      assert.throws(
        () => jcsCanonicalString(value),
        (e: unknown) => e instanceof JcsError && e.code === 'unsupported-type' && /is an accessor/.test(e.message),
      );
    accessor(Object.defineProperty({}, 'a', { get: () => 1, enumerable: true }));
    // Each getter below would mutate the array mid-walk (remove an index, fill a hole that
    // hides an extra key from the count, shrink the length) if it were allowed to run.
    const removes = [0, 1, 2];
    // The hole is part of the input under test.
    // eslint-disable-next-line no-sparse-arrays
    const fills = Object.assign([0, , 2], { x: 9 });
    const shrinks = [0, 1, 2];
    const mutations: [unknown[], () => void][] = [
      [removes, () => delete removes[1]],
      [fills, () => (fills[1] = 1)],
      [shrinks, () => (shrinks.length = 1)],
    ];
    for (const [arr, mutate] of mutations) {
      Object.defineProperty(arr, 0, {
        get() {
          mutate();
          return 0;
        },
        enumerable: true,
        configurable: true,
      });
      accessor(arr);
    }
  });

  it('rejects symbol keys and extra array properties instead of dropping them', () => {
    rejects({ a: 1, [Symbol('x')]: 2 }, 'unsupported-type');
    rejects(Object.assign([1], { extra: 2 }), 'unsupported-type');
    rejects(Object.assign([1], { [Symbol('x')]: 2 }), 'unsupported-type');
    rejects(Object.defineProperty({ a: 1 }, 'h', { value: 2, enumerable: false }), 'unsupported-type');
    rejects(Object.defineProperty([1], 'h', { value: 2, enumerable: false }), 'unsupported-type');
    rejects(Object.setPrototypeOf([1, 2], null), 'non-plain-object');
    rejects(Object.setPrototypeOf([1, 2], Object.prototype), 'non-plain-object');
  });

  it('guards against runaway nesting above the loader limit', () => {
    const nest = (n: number) => {
      let v: unknown = 1;
      for (let i = 0; i < n; i++) v = [v];
      return v;
    };
    assert.strictEqual(jcsCanonicalString(nest(JCS_MAX_DEPTH)).length, 2 * JCS_MAX_DEPTH + 1);
    rejects(nest(JCS_MAX_DEPTH + 1), 'too-deep');
    rejects(nest(100000), 'too-deep');
  });

  it('rejects Array subclasses', () => {
    class A extends Array {}
    rejects(A.from([1]), 'non-plain-object');
  });

  it('rejects non-plain objects', () => {
    rejects(new Date(0), 'non-plain-object');
    rejects(new Map(), 'non-plain-object');
    rejects(new Set(), 'non-plain-object');
    rejects(new Uint8Array(2), 'non-plain-object');
    rejects(new (class Foo { a = 1; })(), 'non-plain-object');
    rejects(Object(1), 'non-plain-object');
    rejects(/x/, 'non-plain-object');
  });

  it('accepts null-prototype objects', () => {
    const o = Object.create(null) as Record<string, unknown>;
    o.b = 1;
    o.a = 2;
    assert.strictEqual(jcsCanonicalString(o), '{"a":2,"b":1}');
  });

  it('rejects circular structures but allows a shared, non-circular reference', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    rejects(a, 'circular');
    const shared = { x: 1 };
    assert.strictEqual(jcsCanonicalString({ p: shared, q: shared }), '{"p":{"x":1},"q":{"x":1}}');
  });
});
