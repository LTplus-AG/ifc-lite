/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { AXES_DESCRIPTION, EXTRAS_KEY, SITE_CONTEXT_FORMAT_VERSION, type GltfJson } from './glb-format.js';
import type { SiteContextDocument, SiteContextOriginHeight } from './types.js';
import { contextObject as record, finiteTriplet, SiteContextFormatError } from './glb-validation.js';
import { validateContextGraph } from './glb-graph.js';
export { finiteTriplet, SiteContextFormatError } from './glb-validation.js';

function originHeight(value: unknown): asserts value is SiteContextOriginHeight | undefined {
  if (value === undefined) return; // Early format 1 files have no height provenance.
  const height = record(value, 'originHeight');
  if (height.terrainHeight === null) {
    if (typeof height.reason !== 'string' || height.reason.trim().length === 0) {
      throw new SiteContextFormatError('originHeight with null terrainHeight requires a nonempty reason');
    }
  } else {
    if (typeof height.terrainHeight !== 'number' || !Number.isFinite(height.terrainHeight)) {
      throw new SiteContextFormatError('originHeight.terrainHeight must be finite or null');
    }
    if (height.reason !== undefined) throw new SiteContextFormatError('originHeight.reason is only valid with null terrainHeight');
  }
}

export function validateDocumentFrame(value: unknown): void {
  const frame = record(value, 'site-context frame');
  if (frame.crs !== 'EPSG:2056') throw new SiteContextFormatError('site-context crs must be EPSG:2056');
  if (frame.verticalCrs !== 'EPSG:5728') throw new SiteContextFormatError('site-context verticalCrs must be EPSG:5728');
  finiteTriplet(frame.origin, 'document origin');
  originHeight(frame.originHeight);
}

/** Validate frame claims while the parsed JSON still has no trusted Swiss types. */
export function readFrameJson(value: unknown): GltfJson {
  const json = record(value, 'glTF');
  const asset = record(json.asset, 'glTF asset');
  if (asset.version !== '2.0' || (asset.minVersion !== undefined && asset.minVersion !== '2.0')) {
    throw new SiteContextFormatError('unsupported glTF asset version or minVersion');
  }
  if (json.extensionsRequired !== undefined && (!Array.isArray(json.extensionsRequired) || json.extensionsRequired.length !== 0)) {
    throw new SiteContextFormatError('GLB requires glTF extensions this reader does not support');
  }
  const meta = record(record(asset.extras, 'asset extras')[EXTRAS_KEY], `asset.extras.${EXTRAS_KEY}`);
  if (meta.formatVersion !== SITE_CONTEXT_FORMAT_VERSION) {
    throw new SiteContextFormatError(`site-context format version ${String(meta.formatVersion)} is not supported (this reader: ${SITE_CONTEXT_FORMAT_VERSION})`);
  }
  validateDocumentFrame(meta);
  if (meta.axes !== AXES_DESCRIPTION) throw new SiteContextFormatError('unsupported site-context axes');
  if (!Array.isArray(meta.layers)) throw new SiteContextFormatError('site-context layers must be an array');
  finiteTriplet(meta.origin, 'document origin');
  validateContextGraph(json, meta.layers, meta.origin);
  // Geometry/accessor validation belongs to the existing reader. Frame claims above are checked
  // before this internal structural view can expose literal Swiss CRS types to that reader.
  return value as GltfJson;
}

export function validateEncodeFrame(doc: SiteContextDocument): void {
  validateDocumentFrame(doc);
  for (const layer of doc.layers) for (const feature of layer.features) {
    finiteTriplet(feature.origin, 'feature origin');
    finiteTriplet([
      feature.origin[0] - doc.origin[0], feature.origin[2] - doc.origin[2], -(feature.origin[1] - doc.origin[1]),
    ], 'feature translation');
  }
}
