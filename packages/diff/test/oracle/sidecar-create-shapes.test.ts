/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14048: the oracle side of `rust/diff/tests/sidecar_create_shapes.rs`. The
 * Rust JSON-text creator copies these projections of malformed input, so a
 * change here must change both.
 */

import { describe, expect, it } from 'vitest';
import { createIdentityMapSidecar } from './identity-sidecar.js';
import { createLineageSidecar } from './lineage-sidecar.js';

const models = { base: { hash: 'old' }, head: { hash: 'new' } };
const identity = (base: string, head: string) => ({ relation: 'identity', base: [base], head: [head], reason: 'r' });
// Malformed shapes are the point, so the typed init is bypassed on purpose.
const lineage = (init: object) => createLineageSidecar({ ...models, ...init } as never);
const identityMap = (entries: object[]) => createIdentityMapSidecar({ ...models, entries } as never);

describe('sidecar creation projects malformed input (#14048)', () => {
  it('keeps malformed identity claims apart from empty-string ones', () => {
    const first = { base: '', here: '', reason: 'first' };
    expect(identityMap([first, { ...first, reason: 'later' }]).entries).toEqual([first]);
    for (const bad of [{ ...first, base: 123 }, { ...first, here: null }, { base: '', reason: 'missing' }, { ...first, base: [''] }]) {
      expect(() => identityMap([first, bad])).toThrow(
        'Invalid identity-map sidecar: entries must be { base, here, reason } with string fields',
      );
    }
  });

  it('drops falsy shares before validation', () => {
    for (const shares of [null, false, 0, '', -0]) {
      expect(lineage({ entries: [{ ...identity('a', 'b'), shares }] }).entries[0]).not.toHaveProperty('shares');
    }
  });

  it('spreads deleted like an iterable', () => {
    const entries = [identity('a', 'b')];
    expect(lineage({ entries, deleted: 'zxz' }).deleted).toEqual(['x', 'z']);
    expect(lineage({ entries, deleted: null }).deleted).toEqual([]);
    expect(lineage({ entries }).deleted).toEqual([]);
    expect(() => lineage({ entries, deleted: 'a' })).toThrow('deleted key "a" also appears in a lineage entry');
    for (const deleted of [{}, 42, false, true]) expect(() => lineage({ entries, deleted })).toThrow();
  });

  it('spreads lineage key strings by code point', () => {
    const created = lineage({ entries: [{ relation: 'split', base: 'w', head: 'p\u{10000}', reason: 'r' }] });
    expect(created.entries[0].base).toEqual(['w']);
    expect(created.entries[0].head).toEqual(['p', '\u{10000}']);
    const lone = lineage({ entries: [{ relation: 'split', base: ['w'], head: 'a\ud800b', reason: 'r' }] });
    expect(lone.entries[0].head).toEqual(['a', '\ud800', 'b']);
  });
});
