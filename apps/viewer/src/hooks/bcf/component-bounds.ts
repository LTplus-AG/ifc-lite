/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { drawnPreviews, fileScene } from '@/lib/file-scene';
import type { OverlayBBox } from '@ifc-lite/bcf';
import type { Renderer } from '@ifc-lite/renderer';
import { createPlacedEntityBoundsLookup } from '@/lib/model-placement/selection-bounds';
import type { IdLookupResult } from '../bcfIdLookup';

/**
 * Where the element of a topic is drawn, for its marker and for the zoom to it. The scene has no box for an ordinary shape
 * of a model reopened from the browser's stored copy, so the copy's own table answers for that one (#14770).
 */
export function bcfComponentBounds(renderer: Pick<Renderer, 'getScene'>, element: IdLookupResult | null): OverlayBBox | null {
  // A preview without an original shape has no file bounds, even when the viewport draws it.
  if (element && drawnPreviews(renderer.getScene()).has(element.expressId)) {
    return fileScene(renderer.getScene()).getEntityBoundingBox(element.expressId);
  }
  if (!element) return null;
  const { expressId } = element, drawn = renderer.getScene().getEntityBoundingBox(expressId);
  if (drawn) return drawn;
  return createPlacedEntityBoundsLookup(null)(expressId);
}
