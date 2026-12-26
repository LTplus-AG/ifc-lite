/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The caps of the cutting planes that are not the active one (#7545).
 *
 * The active plane's cap comes out of the Drawing panel's own drawing
 * (`useDrawingGeneration`: projection, hidden lines, symbols). Every other
 * enabled plane needs only its section polygons and cut lines, so each is cut
 * here with the plain cutter, from the same visible meshes, and parked in the
 * store (`sectionExtraCaps`) for `useRenderUpdates` to hand to the renderer.
 *
 * The section box's faces are cut here too (#8696), keyed by the renderer's
 * cap key for each face (`section-box-caps.ts`).
 *
 * Cuts run one at a time through the drawing request queue; a newer input
 * supersedes older ones. A plane is re-cut only when its signature (its geometry
 * and the model state it was cut from) changes, so dragging the active plane
 * never re-cuts the others.
 */

import { useEffect, useRef } from 'react';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { withCutGeometry } from '@/lib/geometry-backing/cut-readback';
import { useViewerStore } from '@/store';
import { capCutConfig, capSignature } from '@/lib/section/section-cut-config';
import { cuttingSectionBoxCapPlanes } from '@/lib/section/section-box-caps';
import { visibleCutMeshes } from '@/lib/drawing/cut-meshes';
import { readDrawingStoredMeshes, verifyDrawingStoredMeshes } from '@/lib/drawing/drawing-stored-meshes';
import { singleMaterialCutKey } from '@/lib/drawing/single-material-cut-key';
import { useRetypedClasses } from './useViewerSelectors.js';
import { useMaterialJoinMutationKey } from './useMaterialJoinMutationKey.js';
import { createDrawingRequestQueue } from './drawingRequestQueue.js';
import { isGeometryHeld } from '@/lib/pick-gating';
import { useReleasedGeometryRevision } from '@/lib/geometry-backing/use-released-geometry-revision';

export function useExtraSectionCaps(
  geometryResult: GeometryResult | null | undefined,
  computedIsolatedIds: ReadonlySet<number> | null | undefined,
): void {
  const planes = useViewerStore((s) => s.inactiveSectionPlanes);
  const sectionPlane = useViewerStore((s) => s.sectionPlane);
  const caps = useViewerStore((s) => s.sectionExtraCaps);
  const activeTool = useViewerStore((s) => s.activeTool);
  const show3DOverlay = useViewerStore((s) => s.drawing2DDisplayOptions.show3DOverlay);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const retypedClasses = useRetypedClasses();
  const materialMutationKey = useMaterialJoinMutationKey();
  const hiddenIds = useViewerStore((s) => s.hiddenEntities);
  const isolatedIds = useViewerStore((s) => s.isolatedEntities);
  const setCap = useViewerStore((s) => s.setSectionExtraCap);
  const prune = useViewerStore((s) => s.pruneSectionExtraCaps);
  const geometryHeld = useViewerStore((s) => isGeometryHeld(s));
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const geometryContentVersion = useViewerStore((s) => s.geometryContentVersion);
  // Released caps are cut from the backing: its availability or a content-version-only bump changes them in place.
  const releasedRevision = useReleasedGeometryRevision();

  const queueRef = useRef<ReturnType<typeof createDrawingRequestQueue> | null>(null);
  if (!queueRef.current) queueRef.current = createDrawingRequestQueue();
  // Bumped whenever what the cuts are made FROM changes, so every parked cap goes stale at once.
  const modelStateRef = useRef({ token: 0, inputs: [] as unknown[] });
  const inputs = [geometryResult, hiddenIds, isolatedIds, computedIsolatedIds, typeVisibility, structuralViewMode, retypedClasses, materialMutationKey, geometryHeld, releasedRevision, modelPlacement, geometryContentVersion];
  if (inputs.some((v, i) => v !== modelStateRef.current.inputs[i])) {
    modelStateRef.current = { token: modelStateRef.current.token + 1, inputs };
  }
  const modelToken = modelStateRef.current.token;

  const wanted = activeTool === 'section' && show3DOverlay && !!geometryResult
    ? [...planes.filter((p) => p.enabled && !p.box), ...cuttingSectionBoxCapPlanes(sectionPlane, planes)]
    : [];
  // Re-run when the set of wanted planes or their geometry changes, not on every store tick.
  const wantedKey = wanted.map((p) => `${p.id}:${capSignature(p)}`).join('|');

  useEffect(() => {
    const queue = queueRef.current!;
    // A cap whose plane or model state changed is dropped NOW, before any cut: a held, failed or
    // unavailable (released) read-back must never leave the old cap showing for the new cut.
    const stale = wanted.filter((p) => caps[p.id]?.signature !== `${modelToken}:${capSignature(p)}`);
    prune(wanted.filter((p) => !stale.includes(p)).map((p) => p.id));
    const cancel = () => queue.cancel();
    if (geometryHeld) return cancel;
    if (wanted.length === 0 || !geometryResult || stale.length === 0) return cancel;

    void queue.request(async (isCurrent, signal) => {
      const { Drawing2DGenerator } = await loadDrawing2DHeavy();
      if (!isCurrent()) return;
      const generator = new Drawing2DGenerator();
      await generator.initialize();
      if (!isCurrent()) return;
      let storedMeshes: Awaited<ReturnType<typeof readDrawingStoredMeshes>>;
      try {
        storedMeshes = await readDrawingStoredMeshes(geometryResult.meshes, isCurrent, signal);
      } catch (error) {
        if (!isCurrent()) return;
        throw error;
      }
      if (!isCurrent()) return;
      const sourceMeshes = storedMeshes ? storedMeshes.meshes : geometryResult.meshes;
      const meshes = visibleCutMeshes(sourceMeshes, {
        typeVisibility, structuralViewMode, retypedClasses, hiddenIds, isolatedIds, computedIsolatedIds,
      });
      const bounds = geometryResult.coordinateInfo.shiftedBounds;
      const liveState = useViewerStore.getState();
      const likeCuts = singleMaterialCutKey(liveState, liveState.ifcDataStore ?? null);
      for (const plane of stale) {
        const signature = `${modelToken}:${capSignature(plane)}`;
        const config = capCutConfig(plane, bounds);
        if (!config || meshes.length === 0) {
          if (isCurrent()) setCap(plane.id, { signature, cutPolygons: [], lines: [] });
          continue;
        }
        // Released geometry (#10264): only the chunks meeting the plane are read back.
        const result = await withCutGeometry(meshes, config.plane, 0, (cut) => generator.generate(cut as MeshData[], config, {
          includeHiddenLines: false,
          includeProjection: false,
          includeEdges: false,
          mergeLines: true,
          likeCuts,
        }));
        if (!isCurrent()) return;
        if (storedMeshes) verifyDrawingStoredMeshes(storedMeshes);
        setCap(plane.id, {
          signature,
          cutPolygons: result.cutPolygons,
          layerBaseCutPolygons: result.layerBaseCutPolygons,
          lines: result.lines,
        });
      }
    }).catch((error) => console.error('Cutting plane cap failed:', error));
    return cancel;
    // `caps` is read for staleness only; its own writes must not retrigger the cut.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, modelToken, geometryResult, geometryHeld]);
}
