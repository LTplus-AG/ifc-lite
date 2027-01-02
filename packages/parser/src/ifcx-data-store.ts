/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFCX_LENGTH_UNIT_SCALE, type IfcxParseResult } from '@ifc-lite/ifcx';
import type { ClassificationInfo } from './classification-resolver.js';
import type { IfcDataStore } from './columnar-parser.js';
import { markIfcxClassificationsStore } from './ifcx-classification-marker.js';
import { buildTabularDataStore } from './tabular-data-store.js';

/**
 * The slice of an IFCX parse result the data store is built from. `spatialHierarchy`
 * is only carried into the store (never read here), so it is optional — which keeps
 * the regression test from having to fabricate a full hierarchy.
 */
type IfcxParse = IfcxParseResult;
type IfcxLayerBuffer = { buffer: ArrayBuffer; name: string; enabled?: boolean };
type IfcxStoreInput = Pick<
  IfcxParse,
  'fileSize' | 'parseTime' | 'strings' | 'entities' | 'properties' | 'quantities' | 'relationships' | 'georeferencing' | 'georeferencePaths'
> & {
  spatialHierarchy?: IfcxParse['spatialHierarchy'];
  derivedEntities?: IfcxParse['derivedEntities'];
  classifications?: IfcxParse['classifications'];
  /** Federated parse: strongest layer first, as `LayerStack.getEnabledLayers()` / `getLayers()` return them. */
  layerStack?: {
    getEnabledLayers?(): readonly IfcxLayerBuffer[];
    getLayers?(): readonly IfcxLayerBuffer[];
  };
};

const COMPOSED_LAYERS_SYMBOL = Symbol.for('ifc-lite.ifcx.composedLayers');

/**
 * Build the `IfcDataStore` from the tables produced by the IFCX parser.
 *
 * The store itself is `buildTabularDataStore`'s; this names what IFCX states
 * about its file. For federated inputs, toggling a `LayerStack` requires
 * recomposing before building a new store; results from `parseFederatedIfcx`
 * and `addIfcxOverlay` carry a snapshot of the enabled layers that produced
 * their tables so the store cannot drift from them.
 */
export function buildIfcxDataStore(ifcxResult: IfcxStoreInput, buffer: ArrayBuffer): IfcDataStore {
  const georef = ifcxResult.georeferencing;
  const resolvedClassifications = ifcxResult.classifications
    ? new Map<number, ClassificationInfo[]>(
        Array.from(ifcxResult.classifications, ([id, list]) => [id, list.map((c) => ({ ...c }))])
      )
    : undefined;
  const store = buildTabularDataStore(
    resolvedClassifications ? { ...ifcxResult, resolvedClassifications } : ifcxResult,
    {
    schemaVersion: 'IFC5',
    source: buffer,
    fileSize: ifcxResult.fileSize,
    parseTime: ifcxResult.parseTime,
    // IFCX has no IfcUnitAssignment to read: the format's unit, assumed (nothing in the file declares it).
    lengthUnitScale: IFCX_LENGTH_UNIT_SCALE,
    lengthUnitSource: 'default',
    georeferencing: georef ? {
      hasGeoreference: true, source: 'mapConversion',
      projectedCRS: { id: 0, name: georef.IfcProjectedCRS.Name, mapUnit: 'METRE', mapUnitScale: 1 },
      mapConversion: { id: 0, sourceCRS: 0, targetCRS: 0,
        eastings: georef.IfcMapConversion.Eastings,
        northings: georef.IfcMapConversion.Northings,
        orthogonalHeight: georef.IfcMapConversion.OrthogonalHeight,
        xAxisAbscissa: georef.IfcMapConversion.XAxisAbscissa,
        xAxisOrdinate: georef.IfcMapConversion.XAxisOrdinate,
        scale: georef.IfcMapConversion.Scale,
      },
      ...(ifcxResult.georeferencePaths ? { ifcxPaths: ifcxResult.georeferencePaths } : {}),
    } : undefined,
  });
  if (resolvedClassifications) {
    markIfcxClassificationsStore(store);
  }
  // Prefer the exact enabled-layer snapshot captured when `ifcxResult` was
  // composed; otherwise fall back to `layerStack.getEnabledLayers()` (strongest
  // first -> reversed to weakest first for composition).
  const snapshot = Reflect.get(ifcxResult, COMPOSED_LAYERS_SYMBOL);
  if (Array.isArray(snapshot)) {
    Object.assign(store, {
      _federatedBuffers: snapshot.map(({ buffer: layer, name }: IfcxLayerBuffer) => ({ buffer: layer, name })),
    });
  } else if (ifcxResult.layerStack) {
    const stack = ifcxResult.layerStack;
    const layers = stack.getEnabledLayers
      ? stack.getEnabledLayers()
      : (stack.getLayers?.().filter((layer) => layer.enabled !== false) ?? []);
    Object.assign(store, {
      _federatedBuffers: [...layers].reverse().map(({ buffer: layer, name }) => ({ buffer: layer, name })),
    });
  }
  return store;
}
