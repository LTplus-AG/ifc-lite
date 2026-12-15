/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The convergence oracle (`canonicalStateBytes`) and the Merkle commitment
 * (`hashModelState`) must agree on whether two states are the same (#13756).
 * Each case pairs two states and checks both functions give the same verdict:
 * equal, different, or rejected.
 */

import { describe, expect, it } from 'vitest';
import { PayloadDomainError, type GeometryMeshPayload, type PropertyValue } from '../src/node-hash.js';
import { attemptBothOrders } from '../src/commutation-analysis.js';
import { AmbiguousSetKeyError } from '../src/composite-encoding.js';
import { canonicalStateBytes, hashModelState, type ModelState } from '../src/merge-model.js';

function mesh(positions: number[]): GeometryMeshPayload {
  return {
    expressId: 1,
    geometryClass: 0,
    positions,
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    origin: [0, 0, 0],
  };
}

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0];

function state(opts: {
  storeyIds?: string[];
  properties?: { name: string; value: PropertyValue }[];
  positions?: number[];
}): ModelState {
  return {
    storeyIds: opts.storeyIds ?? ['S0', 'S1'],
    entities: new Map([
      [
        'element:a',
        {
          key: 'GUID-a',
          ifcType: 'IfcWall',
          storeyId: 'S0',
          psets: new Map([['pset:a', { name: 'Pset_Common', properties: opts.properties ?? [] }]]),
          meshes: new Map([['mesh:a', mesh(opts.positions ?? POSITIONS)]]),
        },
      ],
    ]),
  };
}

type Verdict = 'same' | 'different' | 'rejected';

async function verdicts(a: ModelState, b: ModelState): Promise<{ bytes: Verdict; hash: Verdict }> {
  const outcome = async (f: (s: ModelState) => unknown): Promise<Verdict> => {
    try {
      return (await f(a)) === (await f(b)) ? 'same' : 'different';
    } catch (err) {
      // Only the hash's own rejections count; any other throw is a bug.
      if (err instanceof AmbiguousSetKeyError || err instanceof PayloadDomainError) return 'rejected';
      throw err;
    }
  };
  return { bytes: await outcome(canonicalStateBytes), hash: await outcome(hashModelState) };
}

// Built from code points so no formatter can renormalize the test into passing.
const NFC = `${String.fromCharCode(0x00c9)}paisseur`;
const NFD = `E${String.fromCharCode(0x0301)}paisseur`;

describe('canonicalStateBytes and hashModelState agree on convergence (#13756)', () => {
  it('property names that differ only in Unicode normalization', async () => {
    const v = await verdicts(
      state({ properties: [{ name: NFC, value: 1 }] }),
      state({ properties: [{ name: NFD, value: 1 }] }),
    );
    expect(v).toEqual({ bytes: 'same', hash: 'same' });
  });

  it('duplicated property names, in either order', async () => {
    const v = await verdicts(
      state({ properties: [{ name: 'A', value: 1 }, { name: 'A', value: 2 }] }),
      state({ properties: [{ name: 'A', value: 2 }, { name: 'A', value: 1 }] }),
    );
    expect(v).toEqual({ bytes: 'rejected', hash: 'rejected' });
  });

  it('attr-sets that spell one property name in NFC and NFD replace each other, so replay never hits a duplicate', () => {
    const base = state({ properties: [] });
    const write = (opId: string, property: string, value: PropertyValue) =>
      ({ opId, type: 'attr-set', psetNodeId: 'pset:a', property, value }) as const;
    expect(attemptBothOrders(base, [write('a', NFC, 1)], [write('b', NFD, 2)]).status).toBe('diverged');
    expect(attemptBothOrders(base, [write('a', NFC, 1)], [write('b', NFD, 1)]).status).toBe('converged');
  });

  it('replay reports a merged state the hash rejects as apply-failed instead of throwing', () => {
    const replace = (opId: string, positions: number[]) =>
      ({ opId, type: 'geometry-replace', meshNodeId: 'mesh:a', payload: mesh(positions) }) as const;
    const bad = [...POSITIONS];
    bad[0] = NaN;
    // The order whose LAST write is the bad mesh is the one that fails.
    expect(attemptBothOrders(state({}), [replace('a', POSITIONS)], [replace('b', bad)])).toMatchObject({
      status: 'apply-failed',
      order: 'ab',
    });
    expect(attemptBothOrders(state({}), [replace('a', bad)], [replace('b', POSITIONS)])).toMatchObject({
      status: 'apply-failed',
      order: 'ba',
    });
  });

  /** One entity holding two psets, or two meshes, whose node ids are NFC-equivalent. */
  function collidingIds(kind: 'psets' | 'meshes'): ModelState {
    const s = state({});
    const entity = s.entities.get('element:a')!;
    const ids = [`p${String.fromCharCode(0x00e9)}`, `pe${String.fromCharCode(0x0301)}`];
    if (kind === 'psets') {
      entity.psets = new Map(ids.map((id, i) => [id, { name: `P${i}`, properties: [] }]));
    } else {
      entity.meshes = new Map(ids.map((id) => [id, mesh(POSITIONS)]));
    }
    return s;
  }

  it.each(['psets', 'meshes'] as const)('NFC-equivalent %s ids on one entity', async (kind) => {
    const v = await verdicts(collidingIds(kind), state({}));
    expect(v).toEqual({ bytes: 'rejected', hash: 'rejected' });
  });

  it('replay over NFC-equivalent component ids reports apply-failed, never converged', () => {
    expect(attemptBothOrders(collidingIds('psets'), [], []).status).toBe('apply-failed');
  });

  it('storey order', async () => {
    const v = await verdicts(state({ storeyIds: ['S0', 'S1'] }), state({ storeyIds: ['S1', 'S0'] }));
    expect(v).toEqual({ bytes: 'same', hash: 'same' });
  });

  it('-0 vs 0 in mesh coordinates', async () => {
    const negZero = [...POSITIONS];
    negZero[0] = -0;
    const v = await verdicts(state({ positions: POSITIONS }), state({ positions: negZero }));
    expect(v).toEqual({ bytes: 'different', hash: 'different' });
  });

  it('stays stricter than the hash for mesh coordinates that differ only below f32 precision', async () => {
    const wide = [...POSITIONS];
    wide[3] = 0.1;
    const narrow = [...POSITIONS];
    narrow[3] = Math.fround(0.1);
    const v = await verdicts(state({ positions: wide }), state({ positions: narrow }));
    // Replicas with different f64 geometry have not converged, even though
    // the f32 hash cannot tell them apart.
    expect(v).toEqual({ bytes: 'different', hash: 'same' });
  });

  it('a mesh coordinate outside the hash domain', async () => {
    const bad = [...POSITIONS];
    bad[0] = NaN;
    const v = await verdicts(state({ positions: bad }), state({ positions: bad }));
    expect(v).toEqual({ bytes: 'rejected', hash: 'rejected' });
  });

  it.each([
    ['NaN vs null', NaN, null],
    ['Infinity vs null', Infinity, null],
    ['-Infinity vs null', -Infinity, null],
    ['NaN vs Infinity', NaN, Infinity],
  ])('%s as a property value', async (_label, x, y) => {
    const v = await verdicts(
      state({ properties: [{ name: 'A', value: x }] }),
      state({ properties: [{ name: 'A', value: y }] }),
    );
    expect(v).toEqual({ bytes: 'different', hash: 'different' });
  });

  it('-0 vs 0 as a property value stays the same in both', async () => {
    const v = await verdicts(
      state({ properties: [{ name: 'A', value: -0 }] }),
      state({ properties: [{ name: 'A', value: 0 }] }),
    );
    expect(v).toEqual({ bytes: 'same', hash: 'same' });
  });
});
