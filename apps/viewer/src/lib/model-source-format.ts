/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a loaded model is, for every place that names it. Each load registers
 * its model with schema IFC4 as a placeholder, and only `finalizeModel` writes
 * the format it was read from (`loadFormat`), so `schemaVersion` alone calls a
 * GLB, a .3dm or a point cloud an IFC4 model, and calls any model IFC4 while it
 * loads. LandXML carries its truthful schema in `sourceSchema`.
 */

import type { FederatedModel } from '@/store/types';

/** IFC loads (STEP, IFCX, a processed or server model before format detection) and records written before `loadFormat` existed. */
const IFC_LOAD_FORMATS = new Set<string | undefined>([undefined, 'ifc', 'ifcx', 'unknown']);
const LOADING = new Set<FederatedModel['loadState']>(['pending', 'streaming-geometry', 'hydrating-metadata']);

export type ModelSource =
  | { kind: 'ifc'; schema: string }
  /** Read from another format: `format` is its display name (GLB, 3DM, LAZ, a LandXML schema). */
  | { kind: 'source'; format: string }
  /** Format never recorded: still loading, or failed before it was. Neither IFC nor a schema can be claimed. */
  | { kind: 'unknown'; loading: boolean };

type SourceFields = { schemaVersion: string; sourceSchema?: string; loadFormat?: string; loadState?: FederatedModel['loadState']; gaussianSplat?: { format: string } };

export function modelSource(model: SourceFields): ModelSource {
  if (model.sourceSchema) return { kind: 'source', format: model.sourceSchema };
  // A capture is published with the loader's generic format ('unknown') and gets its own only after
  // its fingerprint is read: its record already says what it is.
  if (model.gaussianSplat) return { kind: 'source', format: model.gaussianSplat.format.toUpperCase() };
  if (!IFC_LOAD_FORMATS.has(model.loadFormat)) return { kind: 'source', format: model.loadFormat!.toUpperCase() };
  // No format yet, or only the loader's generic one ('unknown': a server or processed model before
  // detection): while it loads, or after it failed, its schema is still the IFC4 placeholder.
  if ((model.loadFormat === undefined || model.loadFormat === 'unknown') && (LOADING.has(model.loadState) || model.loadState === 'error')) {
    return { kind: 'unknown', loading: model.loadState !== 'error' };
  }
  return { kind: 'ifc', schema: model.schemaVersion };
}

/** The translation key naming what kind of model this is ("IFC Model", "Source Model", "Loading model", "Model"). */
export function modelKindLabelKey(source: ModelSource) {
  return source.kind === 'ifc' ? 'properties.modelMetadata.ifcModel' as const
    : source.kind === 'source' ? 'properties.modelMetadata.sourceModel' as const
      : source.loading ? 'properties.modelMetadata.loadingModel' as const : 'properties.modelMetadata.unknownModel' as const;
}

/** The short tag a model list shows after a name ("IFC2X3", "GLB"), or null when the format is unknown. */
export function modelSourceTag(model: SourceFields): string | null {
  const source = modelSource(model);
  return source.kind === 'ifc' ? source.schema : source.kind === 'source' ? source.format : null;
}
