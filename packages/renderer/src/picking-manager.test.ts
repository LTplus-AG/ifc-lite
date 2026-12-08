/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import { PickingManager, type PointPickProvider } from './picking-manager.js';
import { isEntityVisible } from './entity-visibility.js';
import type { PointPickNode } from './point-picker.js';

describe('PickingManager', () => {
  it('uses raycast when geometry data was released after finalize', async () => {
    let raycastCalls = 0;
    let pickerCalls = 0;
    let meshCreations = 0;

    const camera = {
      unprojectToRay: () => ({
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0, z: -1 },
      }),
    };

    const scene = {
      getMeshes: () => [],
      getBatchedMeshes: () => [{ expressIds: [101] }],
      isGeometryDataReleased: () => true,
      raycast: () => {
        raycastCalls += 1;
        return { expressId: 101, modelIndex: 0 };
      },
    };

    const picker = {
      pick: async () => {
        pickerCalls += 1;
        return null;
      },
    };

    const canvas = {
      width: 100,
      height: 100,
      getBoundingClientRect: () => ({ width: 100, height: 100 }),
    };

    const manager = new PickingManager(
      camera as never,
      scene as never,
      picker as never,
      canvas as HTMLCanvasElement,
      () => {
        meshCreations += 1;
        return { ok: true as const, value: undefined };
      },
    );

    const result = await manager.pick(50, 50);

    assert.deepStrictEqual(result, { expressId: 101, modelIndex: 0 });
    assert.equal(raycastCalls, 1);
    assert.equal(pickerCalls, 0);
    assert.equal(meshCreations, 0);
  });

  // Regression for #1358: a door/window colour-fused into a batch keyed by its
  // host wall/opening must stay pickable under isolation. The filler's id lives
  // only in the per-vertex entityIds (and thus in the scene's mesh-data id set),
  // not in batch.expressIds — picking must hydrate it from the former.
  it('hydrates and picks a colour-merged filler (door) isolated under a host batch', async () => {
    const WALL = 200;
    const DOOR = 201; // fused into the wall batch; absent from batch.expressIds

    const camera = {
      unprojectToRay: () => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }),
      getViewProjMatrix: () => ({ m: new Float32Array(16) }),
    };

    const createdMeshes: Array<{ expressId: number; modelIndex?: number }> = [];
    let pickerMeshes: Array<{ expressId: number }> = [];

    const scene = {
      getMeshes: () => createdMeshes,
      // Batch only carries the PRIMARY expressId (the wall) — the door is fused in.
      getBatchedMeshes: () => [{ expressIds: [WALL] }],
      isGeometryDataReleased: () => false,
      // Authoritative pickable-id set DOES include the fused door (Scene.addMeshData
      // registers a merged mesh under every per-vertex entityId).
      getAllMeshDataExpressIds: () => [WALL, DOOR],
      visibleMeshDataEntitiesExceed: (limit: number) => 2 > limit,
      getMeshDataPieces: (expressId: number) =>
        expressId === DOOR ? [{ expressId: DOOR }]
        : expressId === WALL ? [{ expressId: WALL }]
        : undefined,
      getInstancedTemplates: () => undefined,
      raycast: () => {
        throw new Error('should not fall back to CPU raycast for a single isolated filler');
      },
    };

    const picker = {
      pick: async (
        _x: number, _y: number, _w: number, _h: number,
        meshes: Array<{ expressId: number }>,
      ) => {
        pickerMeshes = meshes;
        const hit = meshes.find((m) => m.expressId === DOOR);
        return hit ? { expressId: DOOR, modelIndex: 0 } : null;
      },
    };

    const canvas = {
      width: 100,
      height: 100,
      getBoundingClientRect: () => ({ width: 100, height: 100 }),
    };

    const manager = new PickingManager(
      camera as never,
      scene as never,
      picker as never,
      canvas as HTMLCanvasElement,
      (piece) => {
        createdMeshes.push({ expressId: piece.expressId, modelIndex: piece.modelIndex });
        return { ok: true as const, value: undefined };
      },
    );

    const result = await manager.pick(50, 50, { isolatedIds: new Set([DOOR]) });

    // The door mesh was hydrated and passed to the GPU picker, which returned it.
    assert.deepStrictEqual(result, { expressId: DOOR, modelIndex: 0 });
    assert.ok(
      createdMeshes.some((m) => m.expressId === DOOR),
      'expected the isolated door piece to be hydrated for picking',
    );
    assert.ok(
      pickerMeshes.every((m) => m.expressId === DOOR),
      'expected only the isolated door to survive the isolation filter',
    );
  });

  // Review on #4978 (#4885): a hydration failure during prepareBatchedPick —
  // a lost device, or a mapped-createBuffer allocation failure — must not
  // report 'gpu' with an INCOMPLETE hydrated set. Before this, the loop
  // ignored createMeshFromDataFn's return value entirely, so a pick after the
  // device died still tried the GPU route and silently missed the
  // un-hydrated piece instead of falling back to the CPU raycast, which needs
  // no GPU resources at all.
  it('falls back to the CPU raycast when hydration fails partway (losable-device stub)', async () => {
    const WALL = 300;
    const DOOR = 301; // hydration for this piece "loses the device" mid-pick

    const camera = {
      unprojectToRay: () => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }),
      getViewProjMatrix: () => ({ m: new Float32Array(16) }),
    };

    let raycastCalls = 0;
    let pickerCalls = 0;
    const createdMeshes: Array<{ expressId: number }> = [];

    const scene = {
      getMeshes: () => createdMeshes,
      getBatchedMeshes: () => [{ expressIds: [WALL] }],
      isGeometryDataReleased: () => false,
      getAllMeshDataExpressIds: () => [WALL, DOOR],
      visibleMeshDataEntitiesExceed: (limit: number) => 2 > limit,
      getMeshDataPieces: (expressId: number) =>
        expressId === DOOR ? [{ expressId: DOOR }]
        : expressId === WALL ? [{ expressId: WALL }]
        : undefined,
      getInstancedTemplates: () => undefined,
      raycast: () => { raycastCalls++; return { expressId: DOOR, modelIndex: 0 }; },
    };

    const picker = { pick: async () => { pickerCalls++; return null; } };
    const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };

    // Stands in for a losable device (same shape as `renderer.isDeviceLost()`
    // latching mid-frame): the WALL piece hydrates fine, then the device dies
    // and DOOR's hydration reports it, exactly what `Renderer.createMeshFromData`
    // now returns instead of throwing (#4885).
    let deviceLost = false;
    const manager = new PickingManager(
      camera as never,
      scene as never,
      picker as never,
      canvas as HTMLCanvasElement,
      (piece) => {
        if (deviceLost) return { ok: false as const, reason: 'device-lost' as const };
        createdMeshes.push({ expressId: piece.expressId });
        if (piece.expressId === WALL) deviceLost = true; // "loses the device" before DOOR hydrates
        return { ok: true as const, value: undefined };
      },
    );

    const result = await manager.pick(50, 50);

    assert.deepStrictEqual(result, { expressId: DOOR, modelIndex: 0 }, 'the CPU raycast still answers the pick');
    assert.equal(raycastCalls, 1, 'a failed hydration must route through the CPU fallback');
    assert.equal(pickerCalls, 0, 'the GPU picker must not run against an incompletely hydrated mesh set');
  });

  // Regression for #1904. pickRect used to pass scene.getMeshes() straight to
  // the GPU picker. On a batched model that list is empty or partial — batched
  // geometry never reaches the pick pass — so rectangle select returned an
  // empty set however many elements the rect covered. Reproduced by the
  // maintainer at 8 meshes / 3 batches, so this is not a large-model-only bug.
  describe('pickRect on batched geometry (#1904)', () => {
    const WALL = 300;
    const SLAB = 301;
    const POINT_ASSET = 900;

    /** Stand-in for Scene.getInstancedTemplates(); identity is all the tests read. */
    const INSTANCED_TEMPLATES = [{ instanceCount: 2 }];

    /** A pickable point-cloud asset with no chunks — nothing here draws. */
    const pointNode = (expressId: number): PointPickNode => ({ expressId, chunks: [] });

    function harness(overrides: {
      released?: boolean;
      texturedOnly?: boolean;
      existingMeshes?: Array<{ expressId: number; hydrated?: boolean }>;
      pieces?: (id: number) => Array<{ expressId: number }> | undefined;
      pointNodes?: PointPickNode[] | null;
      /** When set, the picker rejects with this instead of returning hits. */
      pointPassError?: Error;
      /** Whether the picker can draw colour batches whole (#10264 S1); off by default. */
      lanes?: boolean;
      /** Scene state that keeps the batch route from answering. */
      pendingBatches?: boolean;
      evicted?: boolean;
      /** An edit lands while the marquee readback is in flight. */
      editDuringReadback?: boolean;
    } = {}) {
      let geometryRevision = 0;
      const createdMeshes: Array<{ expressId: number; hydrated?: boolean }> = [
        ...(overrides.existingMeshes ?? []),
      ];
      let pickerRectMeshes: Array<{ expressId: number }> | null = null;
      let pickerRectTemplates: unknown = 'not called';
      let pickerRectPointNodes: unknown = 'not called';
      let pickerRectLanes: { draws: readonly { anchor: number; layout: string }[] } | undefined;
      let selectRectCalls = 0;

      const camera = {
        getViewProjMatrix: () => ({ m: new Float32Array(16) }),
        getRelativeToEyeFrame: () => ({
          getViewProjection: () => ({ m: new Float32Array(16) }),
          getCameraWorld: () => [0, 0, 0] as [number, number, number],
          getRenderEpoch: () => 1,
          snapshot: () => ({ renderEpoch: 1 }),
        }),
        unprojectToRay: () => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }),
      };

      const scene = {
        getMeshes: () => createdMeshes,
        getBatchedMeshes: () => overrides.texturedOnly ? [] : [{
          expressIds: [WALL], vertexBuffer: {}, indexBuffer: {}, indexCount: 3,
          ...(overrides.evicted ? { gpuResident: false } : {}),
        }],
        hasPendingBatches: () => overrides.pendingBatches ?? false,
        getPickGeometryRevision: () => geometryRevision,
        isFinalizeInProgress: () => false,
        getTexturedMeshes: () => overrides.texturedOnly ? [{ expressId: WALL }, { expressId: SLAB }] : [],
        isGeometryDataReleased: () => overrides.released ?? false,
        getAllMeshDataExpressIds: () => [WALL, SLAB],
        visibleMeshDataEntitiesExceed: (limit: number) => 2 > limit,
        getMeshDataPieces:
          overrides.pieces ?? ((id: number) => [{ expressId: id }]),
        getInstancedTemplates: () => INSTANCED_TEMPLATES,
        selectRect: () => {
          selectRectCalls += 1;
          return new Set([WALL, SLAB]);
        },
      };

      const picker = {
        canPickLanes: () => overrides.lanes ?? false,
        pickRect: async (
          _x0: number, _y0: number, _x1: number, _y1: number,
          _w: number, _h: number,
          meshes: Array<{ expressId: number }>,
          _viewProj: Float32Array,
          pointNodes: Array<{ expressId: number }> | undefined,
          _pointSizing: unknown,
          instancedTemplates: unknown,
          _clip: unknown,
          _snapshot: unknown,
          lanes?: { draws: readonly { anchor: number; layout: string }[] },
        ) => {
          pickerRectMeshes = meshes;
          pickerRectPointNodes = pointNodes;
          pickerRectTemplates = instancedTemplates;
          pickerRectLanes = lanes;
          if (overrides.editDuringReadback) geometryRevision++;
          if (overrides.pointPassError) throw overrides.pointPassError;
          // Mirrors the real picker: mesh samples resolve through the mesh list,
          // lane samples carry their entity, point samples the asset's federated id.
          const ids = new Set(meshes.map((m) => m.expressId));
          for (const draw of lanes?.draws ?? []) ids.add(draw.anchor);
          for (const node of pointNodes ?? []) ids.add(node.expressId);
          return ids;
        },
      };

      const canvas = {
        width: 100,
        height: 100,
        getBoundingClientRect: () => ({ width: 100, height: 100 }),
      };

      const manager = new PickingManager(
        camera as never,
        scene as never,
        picker as never,
        canvas as HTMLCanvasElement,
        (piece) => { createdMeshes.push({ expressId: piece.expressId }); return { ok: true as const, value: undefined }; },
      );

      if (overrides.pointNodes !== undefined) {
        const nodes = overrides.pointNodes;
        const provider: PointPickProvider = nodes === null
          ? () => null
          : () => ({ nodes, sizing: { sizeMode: 0, worldRadius: 0.02, pointSizePx: 4 } });
        manager.setPointPickProvider(provider);
      }

      return {
        manager,
        createdMeshes,
        get pickerRectMeshes() { return pickerRectMeshes; },
        get pickerRectPointNodes() { return pickerRectPointNodes; },
        get pickerRectTemplates() { return pickerRectTemplates; },
        get pickerRectLanes() { return pickerRectLanes; },
        get selectRectCalls() { return selectRectCalls; },
      };
    }

    it('hydrates textured-only captured objects without a colour batch (#4228)', async () => {
      const h = harness({ texturedOnly: true, pieces: id => [{ expressId: id }, { expressId: id }] });
      const hits = await h.manager.pickRect(0, 0, 100, 100);
      assert.deepStrictEqual(h.createdMeshes.map(mesh => mesh.expressId), [WALL, WALL, SLAB, SLAB]);
      assert.deepStrictEqual(h.pickerRectMeshes, h.createdMeshes, 'all hydrated pieces must reach the GPU picker');
      assert.equal(h.selectRectCalls, 0, 'textured-only small models must avoid the CPU fallback');
      assert.deepStrictEqual(hits, new Set([WALL, SLAB]));
      // A second pick must reuse the hydrated pieces rather than duplicating them.
      await h.manager.pickRect(0, 0, 100, 100);
      assert.equal(h.createdMeshes.length, 4);
    });

    it('hydrates batched pieces so the rect pass can see them', async () => {
      const h = harness();

      const result = await h.manager.pickRect(0, 0, 100, 100);

      assert.deepStrictEqual(
        result,
        new Set([WALL, SLAB]),
        'rect select must return the batched entities, not an empty set',
      );
      assert.deepStrictEqual(
        h.createdMeshes.map((m) => m.expressId).sort(),
        [WALL, SLAB],
        'expected both batched pieces to be hydrated for the rect pass',
      );
      assert.equal(h.selectRectCalls, 0, 'small model should use the GPU path, not the CPU fallback');
    });

    // The `existingMeshes` harness knob above was declared but never exercised
    // by any test in this file, so the "assume existing pieces correspond to
    // the first N pieces in stable order" dedup (picking-manager.ts, the
    // `ordinal < baselineExisting` skip) had no coverage: a multi-piece entity
    // that was already partially hydrated (e.g. from an earlier pick()) would
    // silently re-create pieces it already had, duplicating GPU mesh buffers.
    it('does not re-hydrate a piece that already exists for a multi-piece entity', async () => {
      const wallPieces = [{ expressId: WALL }, { expressId: WALL }];
      const h = harness({
        existingMeshes: [{ expressId: WALL }],
        pieces: (id) => (id === WALL ? wallPieces : undefined),
      });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(
        h.createdMeshes.length, 2,
        'the already-existing piece must not be re-created; only the missing second piece should be hydrated',
      );
    });

    it('falls back to Scene.selectRect once geometry data is released and the batch pass is unavailable', async () => {
      const h = harness({ released: true });

      const result = await h.manager.pickRect(0, 0, 100, 100);

      assert.deepStrictEqual(result, new Set([WALL, SLAB]));
      assert.equal(h.selectRectCalls, 1, 'released geometry has no mesh data to hydrate');
      assert.equal(h.createdMeshes.length, 0, 'must not try to hydrate released geometry');
      assert.equal(h.pickerRectMeshes, null, 'GPU rect pass must be skipped entirely');
    });

    it('falls back to Scene.selectRect over the pick-mesh budget when the batch pass is unavailable', async () => {
      // 600 pieces for one entity blows MAX_PICK_MESH_CREATION (500), which is
      // the large-model case named in the issue title.
      const many = Array.from({ length: 600 }, () => ({ expressId: WALL }));
      const h = harness({ pieces: (id) => (id === WALL ? many : [{ expressId: id }]) });

      const result = await h.manager.pickRect(0, 0, 100, 100);

      assert.deepStrictEqual(result, new Set([WALL, SLAB]));
      assert.equal(h.selectRectCalls, 1, 'over-budget hydration must take the CPU path');
      assert.equal(h.createdMeshes.length, 0, 'must not hydrate when over budget');
    });

    // Pins the exact MAX_PICK_MESH_CREATION (500) boundary: `toCreate > 500`
    // must stay a strict inequality, not `>=`. A budget of exactly 500 pieces
    // is still affordable and must hydrate on the GPU path, not fall back.
    it('hydrates on the GPU path at exactly the pick-mesh budget (500)', async () => {
      const exactlyBudget = Array.from({ length: 500 }, () => ({ expressId: WALL }));
      // Only WALL needs pieces here; SLAB contributes nothing so toCreate === 500 exactly.
      const h = harness({ pieces: (id) => (id === WALL ? exactlyBudget : undefined) });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(h.selectRectCalls, 0, 'exactly-500 must stay under budget and use the GPU path');
      assert.equal(h.createdMeshes.length, 500, 'all 500 pieces must be hydrated');
    });

    it('leaves the hydration route one piece past the pick-mesh budget (501)', async () => {
      const overBudget = Array.from({ length: 501 }, () => ({ expressId: WALL }));
      const h = harness({ pieces: (id) => (id === WALL ? overBudget : undefined) });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(h.selectRectCalls, 1, '501 pieces must exceed the budget and take the CPU path');
      assert.equal(h.createdMeshes.length, 0, 'must not hydrate when one piece over budget');
    });

    // #10264 S1: over the budget the colour batches are drawn whole, so the
    // marquee stays pixel-exact instead of degrading to bounding boxes.
    it('draws the colour batches whole over the pick-mesh budget (#10264)', async () => {
      const many = Array.from({ length: 600 }, () => ({ expressId: WALL }));
      const h = harness({ lanes: true, pieces: (id) => (id === WALL ? many : [{ expressId: id }]) });

      const result = await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(h.selectRectCalls, 0, 'the batch route answers; no bounding-box fallback');
      assert.equal(h.createdMeshes.length, 0, 'no per-piece pick meshes are built');
      assert.deepStrictEqual(h.pickerRectLanes?.draws.map((d) => [d.layout, d.anchor]), [['flat', WALL]]);
      assert.deepStrictEqual(h.pickerRectTemplates, INSTANCED_TEMPLATES, 'instanced occurrences share the pass');
      assert.deepStrictEqual(result, new Set([WALL]));
    });

    it('draws the batches when CPU geometry is released (#10264)', async () => {
      const h = harness({ lanes: true, released: true });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(h.selectRectCalls, 0);
      assert.equal(h.createdMeshes.length, 0, 'released geometry has nothing to hydrate');
      assert.equal(h.pickerRectLanes?.draws.length, 1);
    });

    // Never a partial GPU answer: a batch the pass cannot draw would silently
    // drop its elements, so the whole pick takes the CPU route instead.
    for (const [name, state] of [
      ['a batch is evicted from the GPU', { evicted: true }],
      ['batches are pending a rebuild', { pendingBatches: true }],
    ] as const) {
      it(`takes the CPU route when ${name} (#10264)`, async () => {
        const h = harness({ lanes: true, released: true, ...state });

        const result = await h.manager.pickRect(0, 0, 100, 100);

        assert.equal(h.selectRectCalls, 1);
        assert.equal(h.pickerRectLanes, undefined);
        assert.deepStrictEqual(result, new Set([WALL, SLAB]));
      });
    }

    it('drops a batch marquee when an edit lands during its readback (#10264)', async () => {
      const h = harness({ lanes: true, released: true, editDuringReadback: true });

      assert.deepStrictEqual(await h.manager.pickRect(0, 0, 100, 100), new Set());
    });

    it('keeps hydrated pick copies out of the batch pass (#10264)', async () => {
      const h = harness({ lanes: true, released: true, existingMeshes: [{ expressId: SLAB, hydrated: true }] });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.deepStrictEqual(h.pickerRectMeshes, [], 'a hydrated copy duplicates batch geometry');
    });

    it('honours isolation when falling back to the CPU path', async () => {
      const h = harness({ released: true });

      await h.manager.pickRect(0, 0, 100, 100, { isolatedIds: new Set([SLAB]) });

      assert.equal(h.selectRectCalls, 1);
    });

    // Point splats render into the pick pass on their own — they never depend
    // on per-element mesh hydration — so a mixed scene (batched IFC + point
    // cloud) that misses the pick-mesh budget must still select points. The CPU
    // fallback returning only Scene.selectRect would drop them. (#1904)
    it('unions point-cloud hits into the CPU fallback result', async () => {
      const h = harness({ released: true, pointNodes: [pointNode(POINT_ASSET)] });

      const result = await h.manager.pickRect(0, 0, 100, 100);

      assert.equal(h.selectRectCalls, 1, 'released geometry must still take the CPU path');
      assert.equal(h.createdMeshes.length, 0, 'must not hydrate released geometry');
      assert.deepStrictEqual(
        result,
        new Set([WALL, SLAB, POINT_ASSET]),
        'rect select over a point cloud must return its points as well as the boxed entities',
      );
    });

    // Pins the two arguments the CPU-branch point pass deliberately withholds.
    // Instanced templates in particular: the instanced pick shader DOES discard
    // hidden/non-isolated occurrences (picker.ts checks instFlags bit 1, which
    // Scene sets for both), so passing them would be safe — it is withheld
    // because Scene.selectRect already returns every instanced occurrence that
    // has geometry, from its registered world AABB, so the draw adds no id while
    // sharing the pass's depth buffer, where it could occlude a splat and REMOVE
    // a point hit. (#1904)
    it('runs the CPU point pass with no meshes and no instanced templates', async () => {
      const h = harness({ released: true, pointNodes: [pointNode(POINT_ASSET)] });

      await h.manager.pickRect(0, 0, 100, 100);

      assert.deepStrictEqual(
        h.pickerRectMeshes, [],
        'the CPU branch runs because meshes are not hydrated; a partial list would only duplicate selectRect',
      );
      assert.equal(
        h.pickerRectTemplates, undefined,
        'instanced occurrences already come back from selectRect, so drawing them could only occlude points',
      );
      assert.deepStrictEqual(h.pickerRectPointNodes, [pointNode(POINT_ASSET)]);
    });

    // Point splats are deliberately NOT filtered by hiddenIds / isolatedIds, on
    // either branch. Per-asset point visibility is binary and handled upstream,
    // so the pick pass has never filtered point nodes by the entity-level sets —
    // pickRect passed the snapshot through unfiltered before this change too.
    // Pinning it here so the asymmetry with meshes reads as intent rather than
    // an oversight, and so making splats respect those sets becomes a deliberate
    // decision with a failing test rather than a silent behaviour change. (#1904)
    it('leaves point splats unfiltered by hidden/isolated, as the GPU rect pass always has (#1904)', async () => {
      const hidden = harness({ released: true, pointNodes: [pointNode(POINT_ASSET)] });
      const hiddenResult = await hidden.manager.pickRect(0, 0, 100, 100, {
        hiddenIds: new Set([POINT_ASSET]),
      });

      assert.ok(
        hiddenResult.has(POINT_ASSET),
        'hiding a point asset must not silently drop it from rect select; that is an upstream concern',
      );
      assert.deepStrictEqual(
        hidden.pickerRectPointNodes, [pointNode(POINT_ASSET)],
        'the point snapshot reaches the pass unfiltered',
      );

      const isolated = harness({ released: true, pointNodes: [pointNode(POINT_ASSET)] });
      const isolatedResult = await isolated.manager.pickRect(0, 0, 100, 100, {
        isolatedIds: new Set([WALL]),
      });

      assert.ok(
        isolatedResult.has(POINT_ASSET),
        'isolating a mesh must not filter point assets either — same rule, same reason',
      );
    });

    it('keeps the pure-CPU fast path when there are no splats to pick (#1904)', async () => {
      const noProvider = harness({ released: true });
      const nullSnapshot = harness({ released: true, pointNodes: null });
      const emptySnapshot = harness({ released: true, pointNodes: [] });

      for (const h of [noProvider, nullSnapshot, emptySnapshot]) {
        const result = await h.manager.pickRect(0, 0, 100, 100);
        assert.deepStrictEqual(result, new Set([WALL, SLAB]));
        assert.equal(h.pickerRectMeshes, null, 'no points to draw means no GPU pass at all');
      }
    });

    // Picker.pickRect rethrows any readback failure that is not a device-loss
    // abort. Adding the point pass put that throw in front of a result the CPU
    // branch had already computed, so a device fault would have turned a working
    // rectangle select into a rejected promise. Degrade to the box hits. (#1904)
    it('degrades to the bounding-box hits when the point pass throws', async () => {
      const h = harness({
        released: true,
        pointNodes: [pointNode(POINT_ASSET)],
        pointPassError: new Error('readback failed'),
      });

      const warnings: unknown[][] = [];
      const realWarn = console.warn;
      console.warn = (...args: unknown[]) => { warnings.push(args); };
      let result: Set<number>;
      try {
        result = await h.manager.pickRect(0, 0, 100, 100);
      } finally {
        console.warn = realWarn;
      }

      assert.deepStrictEqual(
        result, new Set([WALL, SLAB]),
        'a failed point pass must not discard the bounding-box hits already computed',
      );
      assert.equal(warnings.length, 1, 'the failure must be logged, not swallowed');
    });
  });

  // #5383: the drawing buffer is now the element's device-pixel size. The pick
  // pass must stay at CSS resolution: pointer input only resolves CSS pixels,
  // the single-pixel pick copies the whole depth image back, and the splat
  // picker's CSS-px point sizes must match the point draw's.
  describe('pick target on a HiDPI drawing buffer (#5383)', () => {
    function hidpiHarness() {
      const calls: Array<{ x: number; y: number; width: number; height: number }> = [];
      const rectCalls: Array<{ x0: number; y0: number; x1: number; y1: number; width: number; height: number }> = [];
      const picker = {
        pick: async (x: number, y: number, width: number, height: number) => {
          calls.push({ x, y, width, height });
          return null;
        },
        pickRect: async (x0: number, y0: number, x1: number, y1: number, width: number, height: number) => {
          rectCalls.push({ x0, y0, x1, y1, width, height });
          return new Set<number>();
        },
      };
      const scene = {
        getMeshes: () => [{ expressId: 1 }],
        getBatchedMeshes: () => [],
        getTexturedMeshes: () => [],
        getInstancedTemplates: () => undefined,
      };
      const camera = { getViewProjMatrix: () => ({ m: new Float32Array(16) }) };
      // DPR 2: an 800 x 600 CSS box with a 1600 x 1200 drawing buffer.
      const canvas = { width: 1600, height: 1200, getBoundingClientRect: () => ({ width: 800, height: 600 }) };
      const manager = new PickingManager(
        camera as never,
        scene as never,
        picker as never,
        canvas as HTMLCanvasElement,
        () => ({ ok: true as const, value: undefined }),
      );
      return { manager, calls, rectCalls };
    }

    it('picks at CSS resolution with CSS coordinates, not the device-pixel buffer', async () => {
      const h = hidpiHarness();
      await h.manager.pick(600, 150);
      assert.deepStrictEqual(h.calls, [{ x: 600, y: 150, width: 800, height: 600 }]);
    });

    it('rect-picks in the same CSS-resolution target', async () => {
      const h = hidpiHarness();
      await h.manager.pickRect(100, 50, 700, 550);
      assert.deepStrictEqual(h.rectCalls, [{ x0: 100, y0: 50, x1: 700, y1: 550, width: 800, height: 600 }]);
    });
  });

  // #5390 made hover pick up to 20x a second by default. On a large model every
  // pick walked each entity's pieces (and extracted colour-merged ones) only to
  // conclude 'cpu'; the verdict must now come from counting alone.
  describe('over-budget verdict without the per-entity walk', () => {
    function budgetHarness(flatIds: number[]) {
      const calls = { pieces: 0, raycast: 0, picker: 0 };
      const meshData = new Set(flatIds);
      const scene = {
        getMeshes: () => [],
        getBatchedMeshes: () => [{ expressIds: flatIds.slice(0, 1) }],
        isGeometryDataReleased: () => false,
        getAllMeshDataExpressIds: () => flatIds,
        visibleMeshDataEntitiesExceed: (
          limit: number,
          hiddenIds?: ReadonlySet<number> | null,
          isolatedIds?: ReadonlySet<number> | null,
        ) => flatIds.filter((id) => isEntityVisible(id, hiddenIds, isolatedIds)).length > limit,
        getMeshDataPieces: (id: number) => {
          calls.pieces += 1;
          return meshData.has(id) ? [{ expressId: id }] : undefined;
        },
        getInstancedTemplates: () => undefined,
        raycast: () => {
          calls.raycast += 1;
          return { expressId: flatIds[0], modelIndex: 0 };
        },
      };
      const picker = { pick: async () => { calls.picker += 1; return null; } };
      const camera = {
        unprojectToRay: () => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }),
        getViewProjMatrix: () => ({ m: new Float32Array(16) }),
      };
      const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };
      const manager = new PickingManager(
        camera as never,
        scene as never,
        picker as never,
        canvas as HTMLCanvasElement,
        () => ({ ok: true as const, value: undefined }),
      );
      return { manager, calls };
    }
    const ids = (n: number) => Array.from({ length: n }, (_, i) => 1 + i);

    it('takes the CPU route over budget without reading a single piece', async () => {
      const h = budgetHarness(ids(501));
      await h.manager.pick(50, 50);
      assert.equal(h.calls.raycast, 1);
      assert.equal(h.calls.pieces, 0, 'the verdict must not walk entity pieces');
    });

    it('stays on the exact path at the budget (500 entities)', async () => {
      const h = budgetHarness(ids(500));
      await h.manager.pick(50, 50);
      assert.equal(h.calls.raycast, 0, '500 pieces are affordable and hydrate for the GPU pick');
      assert.equal(h.calls.picker, 1);
    });

    it('counts only what isolation leaves visible', async () => {
      const h = budgetHarness(ids(900));
      await h.manager.pick(50, 50, { isolatedIds: new Set(ids(10)) });
      assert.equal(h.calls.raycast, 0, 'ten isolated entities fit the budget');
      assert.equal(h.calls.picker, 1);
    });
  });

  describe('picker readiness wait', () => {
    it('evaluates pickRoute only once per pick/pickRect when picker is already ready', async () => {
      let countChecks = 0;
      const scene = {
        getMeshes: () => [{ expressId: 1 }],
        getBatchedMeshes: () => [{ expressIds: [1] }],
        getTexturedMeshes: () => [],
        isGeometryDataReleased: () => false,
        getAllMeshDataExpressIds: () => [1],
        visibleMeshDataEntitiesExceed: () => { countChecks += 1; return false; },
        getMeshDataPieces: () => [{ expressId: 1 }],
        getInstancedTemplates: () => undefined,
        getPickGeometryRevision: () => 0,
      };
      const picker = {
        waitForReady: () => null,
        pick: async () => ({ expressId: 1, modelIndex: 0 }),
        pickRect: async () => new Set([1]),
      };
      const camera = { getViewProjMatrix: () => ({ m: new Float32Array(16) }) };
      const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };
      const manager = new PickingManager(camera as never, scene as never, picker as never, canvas as HTMLCanvasElement, () => ({ ok: true as const, value: undefined }));

      await manager.pick(10, 10);
      assert.equal(countChecks, 1, 'settled picker must plan hydration once on pick');
      await manager.pickRect(0, 0, 20, 20);
      assert.equal(countChecks, 2, 'settled picker must plan hydration once on pickRect');
    });

    it('rejects pick and pickRect when camera navigates during picker.waitForReady()', async () => {
      let renderEpoch = 1;
      let resolveReady!: () => void;
      const makeReady = () => new Promise<void>((r) => { resolveReady = r; });
      let gpuPicks = 0;
      let gpuRectPicks = 0;
      const scene = {
        getMeshes: () => [{ expressId: 7 }],
        getBatchedMeshes: () => [],
        getTexturedMeshes: () => [],
        isGeometryDataReleased: () => false,
        getInstancedTemplates: () => undefined,
        getPickGeometryRevision: () => 0,
      };
      const picker = {
        waitForReady: () => makeReady(),
        pick: async () => { gpuPicks += 1; return { expressId: 7, modelIndex: 0 }; },
        pickRect: async () => { gpuRectPicks += 1; return new Set([7]); },
      };
      const camera = {
        getViewProjMatrix: () => ({ m: new Float32Array(16) }),
        getRelativeToEyeFrame: () => ({
          isAvailable: () => true,
          getInvalidationEpoch: () => 0,
          getRenderEpoch: () => renderEpoch,
          snapshot: () => ({ renderEpoch }),
        }),
      };
      const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };
      const manager = new PickingManager(camera as never, scene as never, picker as never, canvas as HTMLCanvasElement, () => ({ ok: true as const, value: undefined }));

      const pickPromise = manager.pick(10, 10);
      renderEpoch = 2; // camera moved while picker validated
      resolveReady();
      assert.equal(await pickPromise, null);
      assert.equal(gpuPicks, 0);

      const rectPromise = manager.pickRect(0, 0, 20, 20);
      renderEpoch = 3; // camera moved while picker validated
      resolveReady();
      assert.equal((await rectPromise).size, 0);
      assert.equal(gpuRectPicks, 0);
    });

    it('rehydrates flat meshes retired while pick and pickRect wait for instanced readiness (#12962)', async () => {
      const wall = { expressId: 1, modelIndex: 0 };
      let meshes = [wall];
      let resolveReady!: () => void;
      let hydrations = 0;
      const scene = {
        getMeshes: () => meshes,
        getBatchedMeshes: () => [{ expressIds: [1] }],
        getTexturedMeshes: () => [],
        isGeometryDataReleased: () => false,
        getAllMeshDataExpressIds: () => [1],
        visibleMeshDataEntitiesExceed: () => false,
        getMeshDataPieces: () => [wall],
        getInstancedTemplates: () => [{}],
        getPickGeometryRevision: () => 0,
      };
      const picker = {
        waitForReady: () => new Promise<void>((resolve) => { resolveReady = resolve; }),
        pick: async (_x: number, _y: number, _w: number, _h: number, draws: typeof meshes) => draws.find((mesh) => mesh.expressId === 1) ?? null,
        pickRect: async (_x0: number, _y0: number, _x1: number, _y1: number, _w: number, _h: number, draws: typeof meshes) => new Set(draws.map((mesh) => mesh.expressId)),
      };
      const camera = { getViewProjMatrix: () => ({ m: new Float32Array(16) }) };
      const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };
      const manager = new PickingManager(camera as never, scene as never, picker as never, canvas as HTMLCanvasElement, () => {
        meshes.push(wall);
        hydrations += 1;
        return { ok: true as const, value: undefined };
      });

      const click = manager.pick(10, 10);
      meshes = [{ expressId: 2, modelIndex: 0 }]; // same length, different list
      resolveReady();
      assert.deepEqual(await click, wall);

      const marquee = manager.pickRect(0, 0, 20, 20);
      meshes.pop(); // same list, one fewer mesh
      resolveReady();
      assert.deepEqual(await marquee, new Set([1, 2]));
      assert.equal(hydrations, 2);
    });

    it('passes needLanes and needInstanced flags to picker.waitForReady() based on scene route', async () => {
      const calls: Array<[boolean, boolean]> = [];
      let released = false;
      let instanced: unknown[] = [];
      const scene = {
        getMeshes: () => [{ expressId: 1 }],
        getBatchedMeshes: () => (released ? [{ expressIds: [1] }] : []),
        getTexturedMeshes: () => [],
        isGeometryDataReleased: () => released,
        getInstancedTemplates: () => instanced,
        getPickGeometryRevision: () => 0,
        raycast: () => null,
      };
      const picker = {
        waitForReady: (needLanes: boolean, needInstanced: boolean) => { calls.push([needLanes, needInstanced]); return null; },
        canPickLanes: () => false,
        pick: async () => ({ expressId: 1, modelIndex: 0 }),
      };
      const camera = {
        getViewProjMatrix: () => ({ m: new Float32Array(16) }),
        unprojectToRay: () => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }),
      };
      const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) };
      const manager = new PickingManager(camera as never, scene as never, picker as never, canvas as HTMLCanvasElement, () => ({ ok: true as const, value: undefined }));

      await manager.pick(10, 10);
      instanced = [{}];
      await manager.pick(10, 10);
      released = true;
      await manager.pick(10, 10);
      assert.deepEqual(calls, [[false, false], [false, true], [true, true]]);
    });
  });
});
