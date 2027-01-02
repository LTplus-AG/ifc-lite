/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createResourceLinkStrategy, resolveResource, type LiveEntity } from './resolver.js';
import { parseResults } from './results.js';

const gid = (n: number) => String(n).padStart(22, '0');
const link = (n: number, modelRevision = 'r') => ({ resourceId: 'item', modelRevision, GlobalId: gid(n) });
const entity = (n: number, expressId = n, modelId = 'a') => ({ GlobalId: gid(n), expressId, modelId });

describe('large identity and binding sets (#13918)', () => {
  it('scans unrelated entities once for many links and discards the index between calls', () => {
    const links = Array.from({ length: 128 }, (_, i) => link(10_000 - i));
    const strategy = createResourceLinkStrategy(links);
    links[0].GlobalId = gid(1);
    let reads = 0;
    const entities: LiveEntity[] = Array.from({ length: 10_000 }, (_, i) => entity(i + 1));
    entities[0] = { modelId: 'a', expressId: 1, get GlobalId() { reads++; return gid(1); } };
    const context = { entities, revisions: new Map([['r', 'a']]) };
    const record = { id: 'item' };
    expect(strategy.resolve(record, context)).toEqual({
      status: 'ambiguous',
      candidates: links.map((_, i) => ({ modelId: 'a', expressId: 10_000 - i })),
    });
    expect(reads).toBe(1);
    entities.splice(0, entities.length, entity(9999, 7));
    expect(strategy.resolve(record, context)).toEqual({ status: 'resolved', ref: { modelId: 'a', expressId: 7 } });
    context.revisions.clear();
    expect(strategy.resolve(record, context)).toEqual({ status: 'unscoped' });
  });

  it('preserves link order, duplicate address semantics, scoped misses and unscoped precedence', () => {
    const strategy = createResourceLinkStrategy([link(2), link(1), link(2), link(3, 'other')]);
    const record = { id: 'item' };
    const revisions = new Map([['r', 'a'], ['other', 'b']]);
    const entities = [entity(1, 9), entity(2, 7), entity(2, 3), entity(2, 7), entity(3, 4, 'b')];
    const indexed = new Map([[gid(1), [entities[0]]], [gid(2), entities.slice(1, 4)], [gid(3), [entities[4]]]]);
    for (const context of [{ entities, revisions }, { entities: [], entitiesByGlobalId: indexed, revisions }]) {
      expect(strategy.resolve(record, context)).toEqual({
        status: 'ambiguous',
        candidates: [{ modelId: 'a', expressId: 7 }, { modelId: 'a', expressId: 3 },
          { modelId: 'a', expressId: 9 }, { modelId: 'b', expressId: 4 }],
      });
      expect(strategy.resolve(record, { ...context, modelScope: 'c' })).toEqual({ status: 'unmatched' });
      expect(strategy.resolve(record, { ...context, revisions: new Map([['r', 'a']]) })).toEqual({ status: 'unscoped' });
    }
    expect(resolveResource({ GlobalId: gid(1) }, [entity(1, 0), entity(1, -0)], revisions))
      .toEqual({ status: 'resolved', ref: { modelId: 'a', expressId: -0 } });
    expect(resolveResource({ GlobalId: gid(1) }, [entity(1, NaN), entity(1, NaN)], revisions))
      .toEqual({ status: 'resolved', ref: { modelId: 'a', expressId: NaN } });
    expect(() => createResourceLinkStrategy([link(1), { ...link(2), GlobalId: 'bad' }]))
      .toThrow('Invalid portable resource identity link');
  });

  it('keeps wide SELECT column order and literal metadata, rejecting duplicate and undeclared names', () => {
    const vars = Array.from({ length: 256 }, (_, i) => `field${i}`);
    const row = Object.fromEntries(vars.map(value => [value, { type: 'literal', value, 'xml:lang': 'en' }]));
    const input = { head: { vars }, results: { bindings: Array.from({ length: 64 }, () => row) } };
    const parsed = parseResults(input);
    expect(parsed.columns).toEqual(vars);
    expect(parsed.rows[63].field255).toEqual({ type: 'literal', value: 'field255', 'xml:lang': 'en' });
    vars.push(vars[0]);
    expect(() => parseResults(input)).toThrow('Invalid SPARQL columns');
    vars.splice(-2);
    expect(() => parseResults(input)).toThrow('Invalid RDF binding: field255');
    expect(parsed.columns).toHaveLength(256);
  });
});
