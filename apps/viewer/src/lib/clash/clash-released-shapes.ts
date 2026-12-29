/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash runs whose shapes are released from memory while they are read (#14887).
 *
 * With `?perf.gpuOnly`, the viewer releases a model's shapes from memory once they are on the GPU and in the stored
 * copy. A worker run keeps the mesh objects, not their arrays, and reads them again for every chunk. A
 * release empties them in place, and an empty mesh looks like one without triangles. So every reader asks
 * {@link assertShapesHeld} first, and the run starts again; the next read takes the shapes from the stored copy.
 */

import { captureFederationIdentity, federationIsCurrent } from '@/lib/federation/federation-identity';
import { geometryOwnerNeedsReadback } from '@/lib/geometry-backing/geometry-owner-residency';
import { GeometryUnavailableError } from '@/lib/geometry-backing/geometry-readback';
import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore, type ViewerState } from '@/store';
import { withReleasedExportGeometry } from '@/utils/instancedExport';
import type { FlatPartRef } from './clash-catalog-geom';
import { gatherClashElements } from './gather-elements';
import { ClashRunInterruptedError } from './one-storey-height';

/**
 * How often one run reads the shapes before it gives up; each read is a full one. A read only fails on a release during it:
 * what was released before is read from the stored copy, into arrays of the run's own that no release empties.
 */
const MAX_READS = 5;

/** Shapes this run has yet to read were released. Never shown: {@link readAgainWhenReleased} answers it. */
export class ClashShapesReleasedError extends Error {
  /** `modelId`: the model whose shapes they were. */
  constructor(readonly modelId?: string) {
    super('Model shapes were released during the clash run');
    this.name = 'ClashShapesReleasedError';
  }
}

/** Refuse to take a released mesh for one without triangles. */
export function assertShapesHeld(parts: readonly Pick<FlatPartRef, 'mesh'>[]): void {
  for (const { mesh } of parts) {
    if (isReleasedMesh(mesh)) throw new ClashShapesReleasedError(useViewerStore.getState().resolveGlobalIdFromModels(mesh.expressId)?.modelId);
  }
}

export function needsReadback(state: ViewerState, modelId: string): boolean {
  return geometryOwnerNeedsReadback(
    state.models.get(modelId)?.geometryResult?.meshes ?? [], getGlobalRenderer()?.getScene(), modelIndices(state.models).get(modelId) ?? 0);
}

/** The models in scope with released CPU geometry (flat OR instanced-only). */
export function modelsToReadBack(modelIds?: ReadonlySet<string>): ReadonlySet<string> {
  const state = useViewerStore.getState();
  return new Set([...state.models.keys()].filter((id) => (!modelIds || modelIds.has(id)) && needsReadback(state, id)));
}

const withGeometry = (models: ViewerState['models']) => new Map([...models].filter(([, model]) => model.geometryResult));
const sameIds = (a: ViewerState['models'], b: ViewerState['models']) => a.size === b.size && [...a.keys()].every((id) => b.has(id));

/**
 * Run `read`, again when shapes were released during it. `read` must not publish. Once the shapes cannot be
 * read back, `unreadable` answers with the reason. Like a run whose storeys moved, a run that starts over ends
 * with a message when the models, their placement or their elements are no longer the ones it was started for,
 * also when they change while it reads again. So does a read that ended itself because of such a change.
 */
export async function readAgainWhenReleased<T>(
  signal: AbortSignal | undefined, read: () => Promise<T>, unreadable: (cause: unknown) => T,
): Promise<T> {
  const { models, mutationVersion, modelPlacement: { revision } } = useViewerStore.getState();
  const readable = withGeometry(models), identity = captureFederationIdentity(readable);
  const assertSameModels = () => {
    const now = useViewerStore.getState();
    if (now.mutationVersion !== mutationVersion || now.modelPlacement.revision !== revision
      || !federationIsCurrent(identity, now.models) || !sameIds(withGeometry(now.models), readable)) {
      throw new ClashRunInterruptedError('modelsChanged');
    }
  };
  for (let reads = 1; ; reads += 1) {
    try {
      const out = await read();
      if (reads > 1) assertSameModels();
      return out;
    } catch (err) {
      if (signal?.aborted) throw err;
      // Nobody cancelled it: the catalog found the placement or the models changed.
      if (err instanceof DOMException && err.name === 'AbortError') throw new ClashRunInterruptedError('modelsChanged');
      if (err instanceof GeometryUnavailableError) return unreadable(err);
      if (!(err instanceof ClashShapesReleasedError)) throw err;
      assertSameModels();
      if (reads === MAX_READS) return unreadable(err);
    }
  }
}

/** Say which model's shapes are gone. An error about no model in particular (shapes still loading on the GPU) stays as it is. */
export function refuseReleasedShapes(cause: unknown): never {
  if (cause instanceof GeometryUnavailableError && cause.modelId === undefined) throw cause;
  const state = useViewerStore.getState();
  const failed = cause instanceof GeometryUnavailableError || cause instanceof ClashShapesReleasedError ? cause.modelId : undefined;
  const id = failed !== undefined && state.models.has(failed) ? failed : [...state.models.keys()].find((model) => needsReadback(state, model));
  if (id === undefined) throw cause;
  throw new ModelShapesUnreadableError(state.models.get(id)!, cause);
}

/**
 * The elements of all models for a run without workers (#14902). Released shapes are read back first; if that fails, the
 * message names the model. `signal` ends the wait for a scene that was drawn after the run's own wait (#14752).
 */
export async function gatherReleasedElements(signal?: AbortSignal): ReturnType<typeof gatherClashElements> {
  try {
    const unread = storedSceneRead(signal);
    if (unread) await unread; // a drawn scene has no data yet, so its model would be left out (#14752)
    if (modelsToReadBack().size === 0) return await gatherClashElements();
    const begun = useViewerStore.getState();
    return await withReleasedExportGeometry((context) => gatherClashElements(undefined, context, begun), undefined, undefined, { stored: 'skip', once: true });
  } catch (err) {
    if (err instanceof GeometryUnavailableError) return refuseReleasedShapes(err);
    throw err;
  }
}
