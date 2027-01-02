/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A click on a door picks the door, also where a dimension text or line is drawn over it.
 * The renderer answers drawn annotations first, so on such a hit it is asked again without
 * them. The annotation stays reachable: over open ground or nothing it is picked at once,
 * over a part with a second click.
 */

import type { PickOptions, PickResult, Renderer } from '@ifc-lite/renderer';
import { resolveEntityRef, useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';

type PickingRenderer = Pick<Renderer, 'pick' | 'getScene'>;

function typeOf(globalId: number): string {
  const { models, ifcDataStore } = useViewerStore.getState();
  const ref = resolveEntityRef(globalId);
  const store = models.get(ref.modelId)?.ifcDataStore ?? ifcDataStore;
  return store?.entities.getTypeName(ref.expressId)?.toUpperCase() ?? '';
}

/** An annotation drawn as lines or text; one with a body of its own is a part like any other. */
function isDrawnAnnotation(renderer: PickingRenderer, globalId: number): boolean {
  if (typeOf(globalId) !== 'IFCANNOTATION') return false;
  const scene = renderer.getScene();
  return !scene.hasMeshData(globalId) && !scene.isInstancedEntity(globalId);
}

function withoutAnnotations(hiddenIds: ReadonlySet<number> | undefined, hit: number): Set<number> {
  const { models } = useViewerStore.getState();
  const ids = new Set(hiddenIds).add(hit);
  for (const [modelId, model] of models) {
    // @raw-entity-enumeration-ok ids to leave out of one pick; a deleted or retyped one is not drawn as an annotation anyway
    for (const id of model.ifcDataStore?.entityIndex.byType.get('IFCANNOTATION') ?? []) ids.add(toGlobalIdFromModels(models, modelId, id));
  }
  return ids;
}

/**
 * `renderer.pick`, with parts before the annotations drawn over them. `keepAnnotation` says,
 * given both ids, when the annotation is meant after all.
 */
export async function pickSolidFirst(
  renderer: PickingRenderer, x: number, y: number, options: PickOptions,
  keepAnnotation: (solid: number, annotation: number) => boolean,
): Promise<PickResult | null> {
  const first = await renderer.pick(x, y, options);
  if (!first || !isDrawnAnnotation(renderer, first.expressId)) return first;
  const behind = await renderer.pick(x, y, { ...options, hiddenIds: withoutAnnotations(options.hiddenIds, first.expressId) });
  if (!behind || typeOf(behind.expressId) === 'IFCSITE' || keepAnnotation(behind.expressId, first.expressId)) return first;
  return behind;
}
