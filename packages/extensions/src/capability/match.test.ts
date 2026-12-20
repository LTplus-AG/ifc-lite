/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { findGrant, hasCapability, matchCapability } from './match.js';
import { parseCapability } from './parse.js';

function parse(raw: string) {
  const r = parseCapability(raw);
  if (!r.ok) throw new Error(`parse failed: ${r.errors[0].message}`);
  return r.value;
}

describe('matchCapability — exact', () => {
  it('folds DNS case and allows digit-leading DNS labels only for network.fetch (#13715)', () => {
    const host = parse('network.fetch:API.3DBAG.NL');
    expect(host.target?.raw).toBe('API.3DBAG.NL');
    expect(parse('network.fetch:API.example.com').target?.raw).toBe('API.example.com');
    expect(host.raw).toBe('network.fetch:API.3DBAG.NL');
    expect(matchCapability(host, parse('network.fetch:api.3dbag.nl'))).toBe(true);
    expect(matchCapability(host, parse('network.fetch:api.3dbag.nl.other'))).toBe(false);
    for (const address of ['127.0.0.1', '0x7f000001', '0x7f.0x1', '1.2.3.0x4']) {
      expect(parseCapability(`network.fetch:${address}`).ok).toBe(false);
    }
    expect(parseCapability('model.read:3dbag').ok).toBe(false);
  });

  it('matches identical capabilities without targets', () => {
    expect(matchCapability(parse('model.read'), parse('model.read'))).toBe(true);
  });

  it('rejects mismatched scope', () => {
    expect(matchCapability(parse('model.read'), parse('viewer.read'))).toBe(false);
  });

  it('rejects mismatched action', () => {
    expect(matchCapability(parse('model.read'), parse('model.create'))).toBe(false);
  });

  it('matches identical targets', () => {
    expect(
      matchCapability(
        parse('network.fetch:example.com'),
        parse('network.fetch:example.com'),
      ),
    ).toBe(true);
  });

  it('rejects different specific targets', () => {
    expect(
      matchCapability(
        parse('network.fetch:example.com'),
        parse('network.fetch:other.com'),
      ),
    ).toBe(false);
  });
});

describe('matchCapability — wildcards', () => {
  it('universal target covers any target', () => {
    expect(
      matchCapability(parse('model.mutate:*'), parse('model.mutate:Pset_WallCommon.FireRating')),
    ).toBe(true);
  });

  it('universal target does NOT cover no-target request', () => {
    // model.mutate without target is a different shape than model.mutate:*
    expect(matchCapability(parse('model.mutate:*'), parse('model.read'))).toBe(false);
  });

  it('universal target does NOT cover a target-less request of the same scope+action', () => {
    // Regression: model.mutate:* must not bypass the required-target
    // check on a model.mutate (no target) request. The "*" is broad,
    // but it commits to "some target"; a target-less request is a
    // different shape entirely.
    expect(matchCapability(parse('model.mutate:*'), parse('model.mutate'))).toBe(false);
  });

  it('prefix glob within segment matches', () => {
    expect(
      matchCapability(parse('model.mutate:Pset_*'), parse('model.mutate:Pset_WallCommon')),
    ).toBe(true);
  });

  it('prefix glob does not match non-prefix value', () => {
    expect(
      matchCapability(parse('model.mutate:Pset_*'), parse('model.mutate:Qto_WallBase')),
    ).toBe(false);
  });

  it('prefix glob does not match a value that merely contains the prefix', () => {
    // Regression: the prefix check must be startsWith, not includes. A
    // grant of Pset_* must not match a value where "Pset_" appears
    // mid-string (e.g. behind an attacker-controlled prefix) — that would
    // turn a prefix glob into an over-permissive substring match.
    expect(
      matchCapability(
        parse('model.mutate:Pset_*'),
        parse('model.mutate:Custom_Pset_Secret'),
      ),
    ).toBe(false);
  });

  it('bare-* segment matches a single segment', () => {
    expect(
      matchCapability(parse('command.invoke:*.export'), parse('command.invoke:ext-foo.export')),
    ).toBe(true);
  });

  it('segment-count mismatch fails (no implicit recursion)', () => {
    expect(
      matchCapability(
        parse('command.invoke:*.export'),
        parse('command.invoke:ext-foo.bar.export'),
      ),
    ).toBe(false);
  });

  it('multi-segment glob target matches per-segment', () => {
    expect(
      matchCapability(
        parse('model.mutate:Pset_*.FireRating'),
        parse('model.mutate:Pset_WallCommon.FireRating'),
      ),
    ).toBe(true);
  });
});

describe('matchCapability — target requirements', () => {
  it('no-target grant matches a no-target request of the same scope+action', () => {
    expect(matchCapability(parse('model.create'), parse('model.create'))).toBe(true);
  });

  it('no-target grant does NOT cover a targeted request of the same scope+action', () => {
    // Regression: a grant of "model.create" (no target) must not be
    // treated as "covers everything" once the scope/action matches. The
    // grammar allows any scope.action to carry a target
    // (`model.create:foo` parses fine even though the doc calls
    // model.create untargeted by convention), so this is reachable, not
    // hypothetical. Mutating the no-target branch to `return true`
    // survived the full suite before this test existed.
    expect(matchCapability(parse('model.create'), parse('model.create:foo'))).toBe(false);
  });

  it('with-target grant does not cover no-target request', () => {
    expect(
      matchCapability(parse('model.mutate:Pset_*'), parse('model.mutate')),
    ).toBe(false);
  });
});

describe('hasCapability / findGrant', () => {
  const grants = [
    parse('model.read'),
    parse('model.mutate:Pset_*.*'),
    parse('network.fetch:bsdd.example.com'),
  ];

  it('finds a matching grant via two-segment pattern', () => {
    const req = parse('model.mutate:Pset_WallCommon.FireRating');
    expect(hasCapability(grants, req)).toBe(true);
    expect(findGrant(grants, req)?.raw).toBe('model.mutate:Pset_*.*');
  });

  it('does not match when segment counts differ', () => {
    // Single-segment grant should NOT cover a two-segment request.
    const narrowGrants = [parse('model.mutate:Pset_*')];
    expect(hasCapability(narrowGrants, parse('model.mutate:Pset_WallCommon.FireRating'))).toBe(false);
    expect(hasCapability(narrowGrants, parse('model.mutate:Pset_WallCommon'))).toBe(true);
  });

  it('returns false for unmatched', () => {
    expect(hasCapability(grants, parse('export.create:csv'))).toBe(false);
  });

  it('returns undefined when no grant matches', () => {
    expect(findGrant(grants, parse('storage.local'))).toBeUndefined();
  });
});
