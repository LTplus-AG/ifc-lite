/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Puts the meshes of a parameter preview where the model of the occurrence is drawn, and keeps them there while the
 * model is moved to another frame. The meshes come as the IFCX parser makes them; a loaded model has since been given
 * its range of ids and, in a federation, a shared origin, an alignment and a rotation of its own.
 */

import { rebaseOriginByRtcDelta } from '@ifc-lite/geometry/rtc-rebase';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import type { MeshData } from '@ifc-lite/geometry';
import { convertIfcxMeshes } from '@/hooks/ingest/viewerModelIngest';
import type { ParametricScene } from '@ifc-lite/ifcx';
import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import { setMeshPreview, useMeshPreviews, type MeshPreview } from '@/lib/mesh-preview';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { captureRotationBaseline } from '@/lib/model-placement/rotation-baseline';
import { applyModelRotation } from '@/lib/model-placement/rotation-geometry';
import { placementFor } from '@/lib/model-placement/state';
import { sourceCoordinateInfo, toRenderFrame } from '@/lib/remesh/render-frame';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';

type LocalMeshes = Parameters<typeof convertIfcxMeshes>[0];
type State = ReturnType<typeof useViewerStore.getState>;

export interface OccurrencePreview {
  /** Told after the model moved: whether the view still draws the preview, there. */
  onRedraw?: (drawn: boolean) => void;
  /** Whether a preview is drawn. Null cancels placement and frame retries synchronously. */
  show(meshes: LocalMeshes | null, isCurrent?: () => boolean): Promise<boolean>;
  /** Draws the occurrence's own geometry again, for good. */
  dispose(): void;
}

/** What decides where the meshes of a model are drawn. */
function frameOf(state: State, modelId: string): readonly unknown[] {
  const model = state.models.get(modelId);
  return [
    model?.idOffset, model?.geometryResult?.coordinateInfo.wasmRtcOffset, model?.geometryResult?.coordinateInfo.originShift,
    model?.preAlignment?.coordinateInfo, model?.alignmentReference, model?.alignmentSource, model?.federationAlignmentStatus,
    placementFor(state.modelPlacement, modelId).rotation, state.georefMutations.get(modelId),
  ];
}

async function placed(meshes: LocalMeshes, modelId: string, state: State): Promise<MeshData[] | null> {
  const model = state.models.get(modelId);
  if (!model?.ifcDataStore) return null;
  // The steps below write into the vertices.
  const copies = convertIfcxMeshes(meshes).map((mesh) => ({
    ...mesh, positions: new Float32Array(mesh.positions), normals: new Float32Array(mesh.normals),
  }));
  // The parser knows no shared origin. `toRenderFrame` applies the model's own shift, so only the shared one is due.
  const shared = totalYupOffset({ ...sourceCoordinateInfo(model), originShift: undefined });
  for (const mesh of copies) mesh.origin = rebaseOriginByRtcDelta(mesh.origin, shared);
  const framed = await toRenderFrame(copies, model, model.ifcDataStore, state.georefMutations.get(modelId));
  if (!framed.ok || !model.geometryResult) return null;
  const geometry = { meshes: framed.meshes, coordinateInfo: structuredClone(model.geometryResult.coordinateInfo) };
  applyModelRotation(geometry, captureRotationBaseline(geometry), placementFor(state.modelPlacement, modelId).rotation);
  const modelIndex = modelIndices(state.models).get(modelId) ?? 0;
  for (const mesh of geometry.meshes) mesh.modelIndex = modelIndex;
  return geometry.meshes;
}

export function createOccurrencePreview(modelId: string, expressId: number, scene?: ParametricScene): OccurrencePreview {
  const owner = useViewerStore.getState().models.get(modelId)?.ifcDataStore as IfcxDataStore | undefined;
  let disposed = !owner || (scene !== undefined && owner.parametric !== scene);
  let shown: LocalMeshes | null = null;
  let requested: { meshes: LocalMeshes; isCurrent?: () => boolean } | null = null;
  let turn = 0;
  let drawn: { id: number; preview: MeshPreview } | undefined;
  let latest: Promise<boolean> = Promise.resolve(false);

  function clear(): void {
    // Another session may already own the same numeric id.
    if (drawn && useMeshPreviews.getState().previews.get(drawn.id) === drawn.preview) setMeshPreview(drawn.id, null);
    drawn = undefined;
  }

  async function draw(): Promise<boolean> {
    const mine = ++turn;
    const request = requested;
    if (!request) {
      shown = null;
      clear();
      return false;
    }
    const state = useViewerStore.getState();
    const id = toGlobalIdFromModels(state.models, modelId, expressId);
    const geometry = state.models.get(modelId)?.geometryResult;
    const own = [...geometry?.meshes ?? [], ...geometry?.displayOnlyMeshes ?? []].filter((mesh) => mesh.expressId === id);
    // Vertices freed after upload could not be drawn again when the preview ends.
    const meshes = own.some((mesh) => mesh.positions.length === 0) ? null : await placed(request.meshes, modelId, state);
    if (mine !== turn) return latest;
    // An edit during async placement must not publish a stale result. Keep the last valid preview.
    if (request.isCurrent && !request.isCurrent()) {
      requested = shown && { meshes: shown };
      return !!drawn;
    }
    shown = request.meshes;
    requested = { meshes: shown };
    if (!meshes || drawn?.id !== id) clear();
    if (!meshes) return false;
    const preview = { meshes, added: own.length === 0 };
    drawn = { id, preview };
    setMeshPreview(id, preview);
    return true;
  }

  async function follow(): Promise<void> {
    const pending = draw();
    latest = pending;
    let visible = false;
    try {
      visible = await pending;
    } catch (error) {
      if (latest !== pending) return;
      console.warn('[param-panel] The preview could not follow its model', error);
      clear();
    }
    if (latest === pending && requested) preview.onRedraw?.(visible);
  }

  const unsubscribe = useViewerStore.subscribe((state, before) => {
    if (disposed || state === before) return;
    // A recompose can reuse both ids before React unmounts the previous inspector.
    if (state.models.get(modelId)?.ifcDataStore !== owner) {
      preview.dispose();
      return;
    }
    if (!requested) return;
    const [now, then] = [frameOf(state, modelId), frameOf(before, modelId)];
    if (!now.every((value, index) => value === then[index])) void follow();
  });

  const preview: OccurrencePreview = {
    show(meshes, isCurrent) {
      if (disposed) return Promise.resolve(false);
      requested = meshes && { meshes, isCurrent };
      latest = draw();
      return latest;
    },
    dispose() {
      disposed = true;
      unsubscribe();
      requested = null;
      shown = null;
      turn++;
      latest = Promise.resolve(false);
      clear();
    },
  };
  return preview;
}
