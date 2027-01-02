/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for `bim.decomposes(ref, { transitive: true })` (Step 1b):
 * multi-level breadth-first traversal across `IfcRelAggregates` and `IfcRelNests`,
 * deduplication, cycle termination, live unsaved edits, non-options guard,
 * single `entityData` read per element, and `createHeadlessReadBim` parity.
 */

import { describe, expect, it, vi } from 'vitest';
import { createBimContext } from '../context.js';
import type { BimBackend, EntityData, EntityRef, QueryBackendMethods } from '../types.js';
import { createHeadlessReadBim } from './read-context.js';
import { openModel } from './session.js';

const bytes = (step: string) => new TextEncoder().encode(step);

function threeLevelIfc(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('decomp.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));
#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));
#20=IFCCURTAINWALL('0000000000000000000020',$,'RootCW',$,$,$,$,$,.NOTDEFINED.);
#21=IFCMEMBER('0000000000000000000021',$,'L1-Agg',$,$,$,$,$,.MULLION.);
#22=IFCMEMBER('0000000000000000000022',$,'L1-Nest',$,$,$,$,$,.MULLION.);
#31=IFCMEMBER('0000000000000000000031',$,'L2-Under21',$,$,$,$,$,.MULLION.);
#32=IFCMEMBER('0000000000000000000032',$,'L2-Under22',$,$,$,$,$,.MULLION.);
#33=IFCMEMBER('0000000000000000000033',$,'L2-Shared',$,$,$,$,$,.MULLION.);
#41=IFCMEMBER('0000000000000000000041',$,'L3-Under31',$,$,$,$,$,.MULLION.);
#42=IFCMEMBER('0000000000000000000042',$,'L3-Under32',$,$,$,$,$,.MULLION.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000050',$,$,$,(#20),#4);
#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21));
#61=IFCRELNESTS('0000000000000000000061',$,$,$,#20,(#22));
#62=IFCRELAGGREGATES('0000000000000000000062',$,$,$,#21,(#31,#33));
#63=IFCRELNESTS('0000000000000000000063',$,$,$,#22,(#33,#32));
#64=IFCRELNESTS('0000000000000000000064',$,$,$,#31,(#41));
#65=IFCRELAGGREGATES('0000000000000000000065',$,$,$,#32,(#42));
ENDSEC;
END-ISO-10303-21;
`;
}

function makeGraphBim(
  edges: Record<number, { IfcRelAggregates?: number[]; IfcRelNests?: number[] }>,
) {
  const entityData = vi.fn((ref: EntityRef): EntityData => ({
    ref,
    globalId: `guid-${ref.expressId}`,
    name: `Part-${ref.expressId}`,
    type: 'IfcMember',
    description: '',
    objectType: '',
  }));
  const related = vi.fn((ref: EntityRef, relType: string, direction: 'forward' | 'inverse'): EntityRef[] => {
    if (direction !== 'forward') return [];
    const entry = edges[ref.expressId];
    if (!entry) return [];
    const ids = relType === 'IfcRelAggregates'
      ? entry.IfcRelAggregates
      : relType === 'IfcRelNests'
        ? entry.IfcRelNests
        : undefined;
    return (ids ?? []).map((expressId) => ({ modelId: ref.modelId, expressId }));
  });
  const query: Pick<QueryBackendMethods, 'entityData' | 'related'> = { entityData, related };
  const bim = createBimContext({
    backend: { query } as unknown as BimBackend,
  });
  return { bim, entityData, related };
}

describe('bim.decomposes transitive option (Step 1b)', () => {
  it('walks three levels mixing aggregates and nests, nearest level first, deduplicating shared parts without the root', async () => {
    const session = await openModel(bytes(threeLevelIfc()), { modelId: 'model' });
    try {
      const root: EntityRef = { modelId: 'model', expressId: 20 };

      const direct = session.bim.decomposes(root);
      expect(direct.map((e) => e.ref.expressId)).toEqual([21, 22]);
      expect(session.bim.decomposes(root, {})).toEqual(direct);
      expect(session.bim.decomposes(root, { transitive: false })).toEqual(direct);

      const transitive = session.bim.decomposes(root, { transitive: true });
      expect(transitive.map((e) => e.ref.expressId)).toEqual([21, 22, 31, 33, 32, 41, 42]);
      expect(transitive.some((e) => e.ref.expressId === root.expressId)).toBe(false);

      const readBim = createHeadlessReadBim(session.store, 'model');
      expect(readBim.decomposes(root).map((e) => e.ref.expressId)).toEqual([21, 22]);
      expect(readBim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
        21, 22, 31, 33, 32, 41, 42,
      ]);
    } finally {
      session.close();
    }
  });

  it('includes unsaved new parts and reflects unsaved removals in the current session', async () => {
    const session = await openModel(bytes(threeLevelIfc()), { modelId: 'model' });
    try {
      const root: EntityRef = { modelId: 'model', expressId: 20 };
      const created = session.bim.store.addEntity('model', {
        type: 'IfcMember',
        attributes: ['0000000000000000000091', null, 'L4-Unsaved', null, null, null, null, null, '.MULLION.'],
      });
      session.bim.store.addEntity('model', {
        type: 'IfcRelNests',
        attributes: ['0000000000000000000092', null, null, null, '#41', [`#${created.expressId}`]],
      });

      expect(session.bim.decomposes(root).map((e) => e.ref.expressId)).toEqual([21, 22]);
      expect(session.bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
        21, 22, 31, 33, 32, 41, 42, created.expressId,
      ]);

      expect(session.bim.store.removeEntity({ modelId: 'model', expressId: 42 })).toBe(true);
      expect(session.bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([
        21, 22, 31, 33, 32, 41, created.expressId,
      ]);
    } finally {
      session.close();
    }
  });

  it('ends cycles quietly with each descendant once, omits the root, and reads each element once', () => {
    const { bim, entityData } = makeGraphBim({
      1: { IfcRelAggregates: [1, 2, 3] },
      2: { IfcRelNests: [4, 5] },
      3: { IfcRelAggregates: [5] },
      4: { IfcRelAggregates: [1] },
      5: { IfcRelNests: [2, 5] },
    });

    const parts = bim.decomposes({ modelId: 'm', expressId: 1 }, { transitive: true });
    expect(parts.map((e) => e.ref.expressId)).toEqual([2, 3, 4, 5]);
    expect(entityData).toHaveBeenCalledTimes(4);
  });

  it('ignores non-options second arguments such as Array.prototype.map indices', async () => {
    const session = await openModel(bytes(threeLevelIfc()), { modelId: 'model' });
    try {
      const root: EntityRef = { modelId: 'model', expressId: 20 };
      const level1: EntityRef = { modelId: 'model', expressId: 21 };
      const refs = [root, level1];

      const expected = refs.map((r) => session.bim.decomposes(r));
      const mapped = refs.map((r, i) => session.bim.decomposes(r, i as never));
      expect(mapped).toEqual(expected);

      expect(session.bim.decomposes(root, null as never)).toEqual(expected[0]);
      expect(session.bim.decomposes(root, true as never)).toEqual(expected[0]);
      expect(session.bim.decomposes(root, 'true' as never)).toEqual(expected[0]);
      expect(session.bim.decomposes(root, [] as never)).toEqual(expected[0]);
      expect(session.bim.decomposes(root, { transitive: 1 as never })).toEqual(expected[0]);
      expect(Object.keys(mapped[0][0])).toEqual(Object.keys(expected[0][0]));
    } finally {
      session.close();
    }
  });

  it('handles several thousand parts breadth-first while reading each element once', () => {
    const edges: Record<number, { IfcRelAggregates?: number[]; IfcRelNests?: number[] }> = {};
    const level1 = Array.from({ length: 50 }, (_, i) => i + 2);
    edges[1] = { IfcRelAggregates: level1 };
    let nextId = 52;
    for (const parentId of level1) {
      const children = Array.from({ length: 49 }, () => nextId++);
      edges[parentId] = { IfcRelNests: children };
    }

    const { bim, entityData } = makeGraphBim(edges);
    const parts = bim.decomposes({ modelId: 'm', expressId: 1 }, { transitive: true });

    expect(parts).toHaveLength(2500);
    expect(parts.slice(0, 50).map((e) => e.ref.expressId)).toEqual(level1);
    expect(entityData).toHaveBeenCalledTimes(2500);
  });
});
