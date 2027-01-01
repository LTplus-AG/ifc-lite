/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { totalYupOffset, viewerToIfcAxes } from '@/lib/geo/coordinate-frame';
import type { IfcDataStore } from '@ifc-lite/parser';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import { absorbedEmbeddedMarkupFor } from '@/lib/drawing2d-markup/drawing-markup-absorbed';
import { useViewerStore, type ViewerState } from '@/store';
import { resolveElementTagLabel } from '@/lib/drawing/element-tags';
import { dimensionPaperScale } from '@/lib/drawing2d-markup/dimension-markup-save';
import { prepareDrawingAnnotations } from './drawing-annotations';

/** The model the drawing on screen belongs to. */
const drawingOwner = (state: ViewerState) => state.activeModelId ?? (state.models.size === 0 ? '__legacy__' : null);

/**
 * What `viewerDrawingAnnotations` writes into the files of `modelIds`, and which annotations of them it replaces, as it is
 * now. Another drawing gives another list (#16106).
 */
export function drawingEdits(state: ViewerState, modelIds: readonly string[]): readonly unknown[] {
  const owner = drawingOwner(state), { drawing2DPlane, activeStorey, measure2DResults, dimensions2D, tagAnnotations2D } = state;
  if (owner === null || !drawing2DPlane || !modelIds.includes(owner)) return [];
  const marks = [measure2DResults, dimensions2D, tagAnnotations2D], replaced = [...absorbedEmbeddedMarkupFor(owner)];
  const drawn = marks.some(({ length }) => length > 0) ? [...marks, JSON.stringify([drawing2DPlane, activeStorey, dimensionPaperScale(state)])] : [];
  return drawn.length > 0 || replaced.length > 0 ? [...drawn, JSON.stringify([owner, replaced])] : [];
}

/** Only the active drawing owns the flat markup arrays. Never copy it to a federation peer. */
export function viewerDrawingAnnotations(modelId: string, store: IfcDataStore, view: MutablePropertyView | undefined, toSourceId: (id: number) => number | undefined = id => id) {
  const state = useViewerStore.getState();
  if (modelId !== drawingOwner(state)) return prepareDrawingAnnotations(store, view, null);
  const plane = state.drawing2DPlane;
  if (!plane) return prepareDrawingAnnotations(store, view, null);
  let requestedStorey: number | undefined;
  if (state.activeStorey?.modelId === modelId) {
    try { requestedStorey = toSourceId(state.activeStorey.expressId); }
    catch (error) { console.warn('Cannot map active drawing storey; using source storey', error); }
  }
  const storeyId = requestedStorey ?? iterateEffectiveEntityIds(store, view, ['IFCBUILDINGSTOREY']).next().value?.expressId;
  if (!storeyId) return prepareDrawingAnnotations(store, view, null);
  const offset = viewerToIfcAxes(totalYupOffset(state.models.get(modelId)?.geometryResult?.coordinateInfo ?? state.geometryResult?.coordinateInfo));
  return prepareDrawingAnnotations(store, view, {
    absorbed: absorbedEmbeddedMarkupFor(modelId),
    ifcOffset: [offset.x, offset.y, offset.z],
    measures: state.measure2DResults, dimensions: state.dimensions2D,
    tags: state.tagAnnotations2D.filter(tag => tag.modelId === modelId).flatMap(tag => {
      const entityId = toSourceId(tag.entityId);
      if (entityId === undefined) return [];
      const label = resolveElementTagLabel(tag);
      return label === null ? [] : [{ tag: { ...tag, entityId }, label }];
    }),
    plane, storeyId, paperScale: dimensionPaperScale(state),
  });
}
