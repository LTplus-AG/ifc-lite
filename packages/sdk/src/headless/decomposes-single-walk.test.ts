/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-walk `QueryBackendMethods.decomposes` tests (#16138):
 * - parity with repeated `related()` calls on an edited model;
 * - one overlay resolution per call, and a fresh resolution on the next call;
 * - no stale state on in-place creation-attribute alias mutation (case 1),
 *   in-place store refresh (case 2), or synchronous subscriber read during
 *   clear/delete (case 3);
 * - real undo and journal-replay redo;
 * - linear traversal for one 3,000-child relation and 3,000 single-child relations;
 * - remote fallback/failure without returning only the first level.
 */

import { describe, expect, it, vi } from 'vitest';
import { undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import { BimHost } from '../host.js';
import type { BimBackend, EntityRef, SdkEvent, Transport } from '../types.js';
import { createQueryAdapter } from './backend-query.js';
import { HeadlessBackend } from './backend.js';
import { overlayFromView } from './overlay.js';

const bytes = (step: string) => new TextEncoder().encode(step);

function baseTreeIfc(extraMembers: readonly number[] = []): string {
  const extras = extraMembers.map(
    (id) => `#${id}=IFCMEMBER('${String(id).padStart(22, '0')}',$,'M-${id}',$,$,$,$,$,.MULLION.);`,
  );
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('single-walk.ifc','',(''),(''),'','','');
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
#21=IFCMEMBER('0000000000000000000021',$,'L1-A',$,$,$,$,$,.MULLION.);
#22=IFCMEMBER('0000000000000000000022',$,'L1-B',$,$,$,$,$,.MULLION.);
#23=IFCMEMBER('0000000000000000000023',$,'L1-C',$,$,$,$,$,.MULLION.);
#31=IFCMEMBER('0000000000000000000031',$,'L2-A',$,$,$,$,$,.MULLION.);
#32=IFCMEMBER('0000000000000000000032',$,'L2-B',$,$,$,$,$,.MULLION.);
#33=IFCMEMBER('0000000000000000000033',$,'L2-Shared',$,$,$,$,$,.MULLION.);
#41=IFCMEMBER('0000000000000000000041',$,'L3-A',$,$,$,$,$,.MULLION.);
#42=IFCMEMBER('0000000000000000000042',$,'L3-B',$,$,$,$,$,.MULLION.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000050',$,$,$,(#20),#4);
#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));
#61=IFCRELNESTS('0000000000000000000061',$,$,$,#21,(#31));
#62=IFCRELAGGREGATES('0000000000000000000062',$,$,$,#22,(#32));
#63=IFCRELNESTS('0000000000000000000063',$,$,$,#31,(#41));
${extras.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

async function openHeadless(step: string) {
  const buf = bytes(step);
  const store = await new IfcParser().parseColumnar(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    { disableWorkerScan: true },
  );
  const backend = new HeadlessBackend(store, 'single-walk.ifc', 'model');
  const bim = createBimContext({ backend });
  return { store, backend, bim };
}

describe('single-walk decomposes (#16138)', () => {
  it('matches repeated related() calls on an edited model, resolves once per call, and leaves direct calls on related()', async () => {
    const { backend, bim } = await openHeadless(baseTreeIfc());
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      // Replace source #60 (#21,#22 -> #21,#23), delete #63 and #31, add unsaved part + shared #33 + cycle back to #20.
      bim.mutate.setAttribute({ modelId: 'model', expressId: 60 }, 'RelatedObjects', '(#21,#23)');
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 63 })).toBe(true);
      expect(bim.store.removeEntity({ modelId: 'model', expressId: 31 })).toBe(true);
      const added = bim.store.addEntity('model', {
        type: 'IfcMember',
        attributes: ['0000000000000000000091', null, 'Added-Part', null, null, null, null, null, '.MULLION.'],
      });
      bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000092', null, null, null, '#21', ['#33']],
      });
      bim.store.addEntity('model', {
        type: 'IfcRelNests',
        attributes: ['0000000000000000000093', null, null, null, '#23', [`#${added.expressId}`, '#33']],
      });
      bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000094', null, null, null, '#33', ['#42', '#20']],
      });

      const view = backend.getMutationView()!;
      const resolutions = vi.spyOn(view, 'getEffectiveChanges');
      const originalDecomposes = backend.query.decomposes!;
      expect(typeof originalDecomposes).toBe('function');
      const decomposesSpy = vi.fn(originalDecomposes);
      backend.query.decomposes = decomposesSpy;

      // Direct call stays on related() and does not invoke backend.query.decomposes.
      expect(bim.decomposes(root).map((e) => e.ref.expressId)).toEqual([21, 23]);
      expect(decomposesSpy).not.toHaveBeenCalled();

      resolutions.mockClear();
      const first = bim.decomposes(root, { transitive: true });
      expect(resolutions).toHaveBeenCalledTimes(1);

      // Next call resolves fresh rather than retaining state across calls.
      const second = bim.decomposes(root, { transitive: true });
      expect(resolutions).toHaveBeenCalledTimes(2);
      expect(decomposesSpy).toHaveBeenCalledTimes(2);

      // Compare exact results and order against level-by-level related() fallback.
      const relatedOnlyBim = createBimContext({
        backend: {
          query: { ...backend.query, decomposes: undefined },
        } as unknown as BimBackend,
      });
      const viaRelated = relatedOnlyBim.decomposes(root, { transitive: true });

      expect(first.map((e) => e.ref.expressId)).toEqual([21, 23, 33, added.expressId, 42]);
      expect(first).toEqual(viaRelated);
      expect(second).toEqual(viaRelated);
    } finally {
      backend.dispose();
    }
  });

  it('sees two successive in-place mutations through a retained created-entity attribute array (review case 1)', async () => {
    const { backend, bim } = await openHeadless(
      baseTreeIfc().replace('#60=IFCRELAGGREGATES(\'0000000000000000000060\',$,$,$,#20,(#21,#22));\n', ''),
    );
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      const rel = bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: ['0000000000000000000095', null, null, null, '#20', ['#21']],
      });
      const view = backend.getMutationView()!;
      const retainedAttributes = view.getNewEntity(rel.expressId)!.attributes as unknown[];

      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 31, 41]);

      retainedAttributes[5] = ['#22'];
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([22, 32]);

      retainedAttributes[5] = ['#23'];
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([23]);
    } finally {
      backend.dispose();
    }
  });

  it('reflects an in-place store refresh for an edited source relationship (review case 2)', async () => {
    const initialStep = baseTreeIfc().replace(
      "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));",
      "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21));",
    );
    const refreshedStep = baseTreeIfc().replace(
      "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));",
      "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#22));",
    );
    const { store, backend, bim } = await openHeadless(initialStep);
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      bim.mutate.setAttribute({ modelId: 'model', expressId: 60 }, 'Name', 'RenamedRel');
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 31, 41]);

      const refreshedBuf = bytes(refreshedStep);
      const refreshedStore = await new IfcParser().parseColumnar(
        refreshedBuf.buffer.slice(refreshedBuf.byteOffset, refreshedBuf.byteOffset + refreshedBuf.byteLength),
        { disableWorkerScan: true },
      );
      Object.assign(store, refreshedStore);

      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([22, 32]);
    } finally {
      backend.dispose();
    }
  });

  it('is not poisoned by a synchronous subscriber reading during clear() or deleteEntity() (review case 3)', async () => {
    const { backend, bim } = await openHeadless(baseTreeIfc());
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      const addedA = bim.store.addEntity('model', {
        type: 'IfcMember',
        attributes: ['0000000000000000000091', null, 'Added-A', null, null, null, null, null, '.MULLION.'],
      });
      bim.store.addEntity('model', {
        type: 'IfcRelNests',
        attributes: ['0000000000000000000092', null, null, null, '#41', [`#${addedA.expressId}`]],
      });

      const view = backend.getMutationView()!;
      const unsubscribe = view.subscribeOverlayChanges(() => {
        bim.decomposes(root, { transitive: true });
      });

      try {
        view.clear();
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 22, 31, 32, 41]);

        const addedB = bim.store.addEntity('model', {
          type: 'IfcMember',
          attributes: ['0000000000000000000093', null, 'Added-B', null, null, null, null, null, '.MULLION.'],
        });
        bim.store.addEntity('model', {
          type: 'IfcRelNests',
          attributes: ['0000000000000000000094', null, null, null, '#41', [`#${addedB.expressId}`]],
        });
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toContain(addedB.expressId);

        view.deleteEntity(addedB.expressId);
        expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 22, 31, 32, 41]);
      } finally {
        unsubscribe();
      }
    } finally {
      backend.dispose();
    }
  });

  it('tracks real undo and journal-replay redo', async () => {
    const { backend, bim } = await openHeadless(baseTreeIfc());
    const root: EntityRef = { modelId: 'model', expressId: 20 };

    try {
      bim.mutate.setAttribute({ modelId: 'model', expressId: 60 }, 'RelatedObjects', '(#21)');
      const view = backend.getMutationView()!;
      const recorded = view.getMutations().at(-1)!;
      expect(recorded.type).toBe('UPDATE_ATTRIBUTE');

      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 31, 41]);

      undoRecordedMutationOperations(view, 1, (draft, mutation) => {
        if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
          draft.removeAttributeMutation(mutation.entityId, mutation.attributeName);
        }
      });
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 22, 31, 32, 41]);

      // Real redo via journal replay.
      view.applyMutations([recorded]);
      expect(bim.decomposes(root, { transitive: true }).map((e) => e.ref.expressId)).toEqual([21, 31, 41]);
    } finally {
      backend.dispose();
    }
  });

  it('reads an overlay that comes without a mutation view', async () => {
    const { backend, bim, store } = await openHeadless(baseTreeIfc());
    try {
      bim.store.removeEntity({ modelId: 'model', expressId: 21 });
      const pending = overlayFromView(backend.getMutationView(), store);
      const query = createQueryAdapter(store, 'model', () => pending, () => null);
      const root: EntityRef = { modelId: 'model', expressId: 20 };
      expect(query.entityData({ modelId: 'model', expressId: 21 })).toBeNull();
      expect(query.decomposes!(root, { transitive: true })).toEqual(
        bim.decomposes(root, { transitive: true }).map((e) => e.ref),
      );
    } finally {
      backend.dispose();
    }
  });

  it('resolves once and walks linearly for one 3,000-child relation and 3,000 single-child relations', async () => {
    const childIds = Array.from({ length: 3000 }, (_, i) => 100 + i);

    // 1. One edited relationship with 3,000 children.
    const wide = await openHeadless(
      baseTreeIfc(childIds).replace("#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));\n", ''),
    );
    try {
      wide.bim.store.addEntity('model', {
        type: 'IfcRelAggregates',
        attributes: [
          '0000000000000000000099',
          null,
          null,
          null,
          '#20',
          childIds.map((id) => `#${id}`),
        ],
      });
      const wideResolutions = vi.spyOn(wide.backend.getMutationView()!, 'getEffectiveChanges');
      const wideResult = wide.bim.decomposes({ modelId: 'model', expressId: 20 }, { transitive: true });
      expect(wideResult.map((e) => e.ref.expressId)).toEqual(childIds);
      expect(wideResolutions).toHaveBeenCalledTimes(1);
    } finally {
      wide.backend.dispose();
    }

    // Unrelated deletions: the tombstones aren't copied once per part.
    const deletions = await openHeadless(
      baseTreeIfc(childIds).replace("#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));\n", `#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(${childIds.slice(0, 2000).map((id) => `#${id}`).join(',')}));\n`),
    );
    try {
      for (const id of childIds.slice(2000)) deletions.bim.store.removeEntity({ modelId: 'model', expressId: id });
      const copies = vi.spyOn(deletions.backend.getMutationView()!, 'getTombstones');
      const kept = deletions.bim.decomposes({ modelId: 'model', expressId: 20 }, { transitive: true });
      expect(kept.map((e) => e.ref.expressId)).toEqual(childIds.slice(0, 2000));
      expect(copies.mock.calls.length).toBeLessThan(5);
    } finally {
      deletions.backend.dispose();
    }

    // 2. 3,000 edited relationships with one child each (a 3,000-level chain).
    const narrow = await openHeadless(
      baseTreeIfc(childIds).replace("#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));\n", ''),
    );
    try {
      let parentId = 20;
      for (const childId of childIds) {
        narrow.bim.store.addEntity('model', {
          type: 'IfcRelNests',
          attributes: [String(50000 + childId).padStart(22, '0'), null, null, null, `#${parentId}`, [`#${childId}`]],
        });
        parentId = childId;
      }
      const narrowResolutions = vi.spyOn(narrow.backend.getMutationView()!, 'getEffectiveChanges');
      const narrowResult = narrow.bim.decomposes({ modelId: 'model', expressId: 20 }, { transitive: true });
      expect(narrowResult.map((e) => e.ref.expressId)).toEqual(childIds);
      expect(narrowResolutions).toHaveBeenCalledTimes(1);
    } finally {
      narrow.backend.dispose();
    }
  });

  it('fails as related() on RemoteBackend and never returns only level 1 over BimHost', async () => {
    const transport: Transport = {
      send: vi.fn(async () => ({ id: 'x', result: null })),
      subscribe: (_handler: (e: SdkEvent) => void) => () => {},
      close: vi.fn(),
    };
    const root: EntityRef = { modelId: 'model', expressId: 20 };
    const remoteBim = createBimContext({ transport });
    expect(() => remoteBim.decomposes(root, { transitive: true })).toThrow(
      /Cannot call query\.related\(\) synchronously/,
    );

    const { backend } = await openHeadless(baseTreeIfc());
    try {
      const hostWith = new BimHost(backend);
      const ok = hostWith.dispatch({
        id: '1',
        namespace: 'query',
        method: 'decomposes',
        args: [root, { transitive: true }],
      });
      expect(ok.error).toBeUndefined();
      expect((ok.result as EntityRef[]).map((r) => r.expressId)).toEqual([21, 22, 31, 32, 41]);

      const queryWithout: Record<string, unknown> = { ...backend.query };
      delete queryWithout.decomposes;
      const hostWithout = new BimHost({
        query: queryWithout,
      } as unknown as BimBackend);
      const missing = hostWithout.dispatch({
        id: '2',
        namespace: 'query',
        method: 'decomposes',
        args: [root, { transitive: true }],
      });
      expect(missing.error?.message).toContain("Unknown method 'query.decomposes'");
    } finally {
      backend.dispose();
    }
  });
});
