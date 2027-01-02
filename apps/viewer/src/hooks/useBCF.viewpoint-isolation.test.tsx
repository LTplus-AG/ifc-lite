/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `useBCF`'s `applyViewpoint` isolation arm (#3338 / #3389).
 *
 * Two properties, and they pull in opposite directions:
 *
 *  - a viewpoint's `visibleGuids` name whatever the AUTHORING tool recorded,
 *    which is not guaranteed geometry-bearing in this renderer, so a
 *    geometry-less `IfcElementAssembly` must be expanded to its parts before
 *    it reaches `setIsolatedEntities` (#3338);
 *  - applying a viewpoint is a "put the view into exactly this state"
 *    operation, so the assignment must happen on EVERY apply. Skipping it
 *    when the resolver answers `[]` ("resolved, nothing renders") leaves the
 *    PREVIOUS viewpoint's isolation on screen while the BCF panel reports the
 *    new viewpoint as applied -- one viewpoint's content mislabelled as
 *    another's, which is worse than the blank view main produced.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BCFViewpoint } from '@ifc-lite/bcf';
import type { Renderer } from '@ifc-lite/renderer';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel } from '@/store';
import { toast } from '@/components/ui/toast';
import { useBCF } from './useBCF.js';

/** Express ids behind the three GUIDs the viewpoints below reference. */
const WALL_A = 11;
const SPACE_B = 22;
const ASSEMBLY_C = 33;
const ASSEMBLY_C_PART = 34;

const GUID_TO_EXPRESS_ID: Record<string, number> = {
  'WALL-A00000000000000000': WALL_A,
  'SPACE-B0000000000000000': SPACE_B,
  'ASSEMBLY-C00000000000000': ASSEMBLY_C,
};

/** Legacy single-model lookup path: `models` empty, `ifcDataStore.entities`
 *  answers `getExpressIdByGlobalId`, so express ids pass through unoffset. */
const dataStore = {
  entities: {
    getExpressIdByGlobalId: (guid: string): number | undefined => GUID_TO_EXPRESS_ID[guid],
  },
} as unknown as IfcDataStore;

/** Only `getCamera().getDistance()` is reached: the viewpoints below carry no
 *  camera and no clipping plane, so `applyCameraState` never runs. */
const renderer = {
  getCamera: () => ({ getDistance: () => 10 }),
} as unknown as Renderer;

function isolationViewpoint(guid: string, visibleGuid: string): BCFViewpoint {
  return {
    guid,
    components: {
      visibility: { defaultVisibility: false, exceptions: [{ ifcGuid: visibleGuid }] },
    },
  } as BCFViewpoint;
}

let api: ReturnType<typeof useBCF> | null = null;
let root: Root | null = null;

function Probe(): null {
  api = useBCF({ rendererRef: { current: renderer } });
  return null;
}

/** `resolveHighlightIds`: WALL_A renders as itself, ASSEMBLY_C expands to its
 *  part, and anything else genuinely resolves to nothing renderable. */
function resolver(ids: number[]): number[] {
  const out: number[] = [];
  for (const id of ids) {
    if (id === WALL_A) out.push(WALL_A);
    if (id === ASSEMBLY_C) out.push(ASSEMBLY_C_PART);
  }
  return out;
}

beforeEach(async () => {
  useViewerStore.setState({
    models: new Map(),
    ifcDataStore: dataStore,
    isolatedEntities: null,
    ghostExceptEntities: null,
    hiddenEntities: new Set(),
    cameraCallbacks: { resolveHighlightIds: resolver },
  });
  const container = globalThis.document.createElement('div');
  globalThis.document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Probe />);
  });
  assert.ok(api, 'the probe must be mounted');
});

afterEach(async () => {
  const current = root;
  root = null;
  api = null;
  if (current) await act(async () => current.unmount());
});

describe('useBCF — applyViewpoint isolation', () => {
  it('expands a geometry-less assembly guid to its geometry-bearing part (#3338)', () => {
    act(() => {
      api!.applyViewpoint(isolationViewpoint('vp-c', 'ASSEMBLY-C00000000000000'), false);
    });
    assert.deepEqual(
      useViewerStore.getState().isolatedEntities,
      new Set([ASSEMBLY_C_PART, ASSEMBLY_C]),
      'the assembly\'s renderable part must be unioned in, or the viewport goes blank',
    );
  });

  it('replaces the previous viewpoint\'s isolation even when the new one resolves to nothing renderable (#3389)', () => {
    act(() => {
      api!.applyViewpoint(isolationViewpoint('vp-a', 'WALL-A00000000000000000'), false);
    });
    assert.deepEqual(
      useViewerStore.getState().isolatedEntities,
      new Set([WALL_A]),
      'sanity: the first viewpoint installs its own isolation',
    );

    act(() => {
      api!.applyViewpoint(isolationViewpoint('vp-b', 'SPACE-B0000000000000000'), false);
    });
    const after = useViewerStore.getState().isolatedEntities;
    assert.equal(
      after?.has(WALL_A),
      false,
      'BUG: applying the second viewpoint left the FIRST viewpoint\'s isolation on screen',
    );
    assert.deepEqual(
      after,
      new Set([SPACE_B]),
      'a viewpoint apply must install its own isolation on every apply',
    );
  });

  // The read-side mirror of the write-side fix in `createViewpoint`'s
  // `hasVisible` (packages/bcf/src/viewpoint.ts): a viewpoint captured (by
  // this app or any other BCF tool) with `DefaultVisibility="false"` and no
  // `<Exceptions>` records an ACTIVE isolation that matches nothing -- an
  // empty viewport, not an unfiltered one. `extractViewpointState` returns
  // `visibleGuids: []` (not `null`) for that shape; applying it must install
  // an EMPTY isolation Set, not fall through to the `hiddenGuids` branch or
  // clear isolation back to `null`.
  it('applies an active-but-empty isolation as an empty Set, not null (#4509)', () => {
    // First install a real isolation, so a regression to the "no isolation
    // channel" branch is visible as `null` rather than coinciding with the
    // hook's own initial state.
    act(() => {
      api!.applyViewpoint(isolationViewpoint('vp-a', 'WALL-A00000000000000000'), false);
    });
    assert.deepEqual(useViewerStore.getState().isolatedEntities, new Set([WALL_A]), 'sanity: isolation installed');

    act(() => {
      api!.applyViewpoint(
        { guid: 'vp-empty', components: { visibility: { defaultVisibility: false, exceptions: [] } } } as BCFViewpoint,
        false,
      );
    });

    const isolated = useViewerStore.getState().isolatedEntities;
    assert.notEqual(isolated, null, 'BUG: an active-but-empty isolate was read as no isolation at all');
    assert.deepEqual(isolated, new Set(), 'isolation is active and matches nothing');
  });

  // The THIRD state, distinct from both of the above (#4509 review). A BCF
  // file is normally authored against one model and opened against another,
  // so a viewpoint's `visibleGuids` can be NON-empty and yet name nothing
  // that exists in the currently loaded model: every `globalIdToExpressId`
  // answers null. That is not "isolation matched nothing" -- the isolation
  // could not be evaluated here at all -- and collapsing it to an empty Set
  // hides every element of a model the viewpoint never spoke about, which
  // reads to the user as a broken viewer with no way back. Treat it as an
  // inapplicable visibility channel: leave isolation off, and say so.
  it("does not blank the view when a viewpoint's visibleGuids name nothing in this model (#4509)", () => {
    const seen: string[] = [];
    const originalInfo = toast.info;
    toast.info = (message: string) => { seen.push(message); };
    try {
      act(() => {
        api!.applyViewpoint(isolationViewpoint('vp-foreign', 'FOREIGN-MODEL-GUID-0001'), false);
      });

      const isolated = useViewerStore.getState().isolatedEntities;
      assert.notDeepEqual(
        isolated,
        new Set(),
        'BUG: an unresolvable isolation became an empty isolate Set, hiding the whole loaded model',
      );
      assert.equal(isolated, null, 'an inapplicable visibility channel leaves isolation off');
      assert.equal(seen.length, 1, "the user is told the viewpoint's visibility could not be applied");
      assert.match(seen[0], /visib/i);
    } finally {
      toast.info = originalInfo;
    }
  });

  // Guard the OTHER direction of the same rule: a PARTIALLY resolvable
  // viewpoint IS applicable, so it must still isolate the guids that did
  // resolve rather than falling into the "cannot apply" arm above.
  it('isolates the resolvable subset when only some guids are foreign (#4509)', () => {
    act(() => {
      api!.applyViewpoint(
        {
          guid: 'vp-partial',
          components: {
            visibility: {
              defaultVisibility: false,
              exceptions: [{ ifcGuid: 'WALL-A00000000000000000' }, { ifcGuid: 'FOREIGN-MODEL-GUID-0001' }],
            },
          },
        } as BCFViewpoint,
        false,
      );
    });
    assert.deepEqual(
      useViewerStore.getState().isolatedEntities,
      new Set([WALL_A]),
      'a partially-resolvable viewpoint still applies the part that resolved',
    );
  });

  it('#15588 expands a geometry-less assembly hide exception to its rendered parts (single-model)', () => {
    act(() => {
      api!.applyViewpoint(
        {
          guid: 'vp-hide-assembly',
          components: {
            visibility: {
              defaultVisibility: true,
              exceptions: [{ ifcGuid: 'ASSEMBLY-C00000000000000' }],
            },
          },
        } as BCFViewpoint,
        false,
      );
    });
    assert.deepEqual(
      useViewerStore.getState().hiddenEntities,
      new Set([ASSEMBLY_C_PART, ASSEMBLY_C]),
      'hiding an assembly must also hide its rendered part meshes',
    );
  });

  it('#15588 expands a geometry-less assembly hide exception in a federated model with non-zero offset', () => {
    const offset = 1000;
    const fedAssembly = offset + ASSEMBLY_C;
    const fedPart = offset + ASSEMBLY_C_PART;
    const fedModel = {
      id: 'fed',
      name: 'fed',
      visible: true,
      idOffset: offset,
      maxExpressId: 50,
      ifcDataStore: dataStore,
    } as unknown as FederatedModel;

    act(() => {
      useViewerStore.setState({
        models: new Map([['fed', fedModel]]),
        ifcDataStore: null,
        hiddenEntities: new Set(),
        isolatedEntities: null,
        cameraCallbacks: {
          resolveHighlightIds: (ids: number[]) => ids.flatMap((id) => (id === fedAssembly ? [fedPart] : [id])),
        },
      });
    });

    act(() => {
      api!.applyViewpoint(
        {
          guid: 'vp-hide-fed-assembly',
          components: {
            visibility: {
              defaultVisibility: true,
              exceptions: [{ ifcGuid: 'ASSEMBLY-C00000000000000' }],
            },
          },
        } as BCFViewpoint,
        false,
      );
    });
    assert.deepEqual(
      useViewerStore.getState().hiddenEntities,
      new Set([fedPart, fedAssembly]),
      'federated assembly hide exception must include both parent and rendered part at model offset',
    );
  });

  it('#15586 clears stale selection and visibility when selection and hide guids match nothing', () => {
    act(() => {
      const store = useViewerStore.getState();
      store.setSelectedEntityId(WALL_A);
      store.setSelectedEntityIds([WALL_A]);
      store.setSelectedEntity({ modelId: 'legacy', expressId: WALL_A });
      store.addEntitiesToSelection([{ modelId: 'legacy', expressId: WALL_A }]);
      store.setIsolatedEntities(new Set([WALL_A]));
    });

    act(() => {
      api!.applyViewpoint(
        {
          guid: 'vp-unresolvable-selection-hide',
          components: {
            selection: [{ ifcGuid: 'FOREIGN-MODEL-GUID-0001' }],
            visibility: {
              defaultVisibility: true,
              exceptions: [{ ifcGuid: 'FOREIGN-MODEL-GUID-0002' }],
            },
          },
        } as BCFViewpoint,
        false,
      );
    });

    const after = useViewerStore.getState();
    assert.equal(after.selectedEntityId, null, 'previous primary selection must be cleared on zero matches');
    assert.equal(after.selectedEntityIds.size, 0, 'previous multi-selection ids must be cleared on zero matches');
    assert.equal(after.selectedEntitiesSet.size, 0, 'previous entity ref selection must be cleared on zero matches');
    assert.equal(after.isolatedEntities, null, 'previous isolation must be cleared when normal-mode hide has zero matches');
    assert.equal(after.hiddenEntities.size, 0);
  });
});
