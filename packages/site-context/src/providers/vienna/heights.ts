/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextDatasetDescriptor } from '../../catalog/types.js';
import type { ContextSnapshot, ContextSnapshotFeature } from '../../snapshot-types.js';
import { WIENER_NULL } from '../austria-heights.js';

/**
 * Wiener Null, as the city publishes its models, or Trieste heights. The two differ by a defined constant.
 * EVRF2000 Austria (EPSG:9274) is not offered: it needs the BEV's height grid.
 */
export type ViennaHeights = 'EPSG:8881' | 'EPSG:5778';

export const toTrieste = (height: number) => height + WIENER_NULL;
const NOTICE = `The City of Vienna publishes these heights above Wiener Null (EPSG:8881). They were converted to EPSG:5778 by adding ${WIENER_NULL} m, the defined height of Wiener Null.`;

/** The same model in Trieste heights. It credits the same product of the city. */
export function inTriesteHeights(dataset: ContextDatasetDescriptor): ContextDatasetDescriptor {
  return {
    ...dataset, datasetId: `${dataset.datasetId}-trieste`, adapterId: `${dataset.adapterId}-trieste`,
    frame: { ...dataset.frame, verticalCrs: 'EPSG:5778' },
    quality: { ...dataset.quality, geometry: `${dataset.quality.geometry}; heights converted from Wiener Null by the defined ${WIENER_NULL} m` },
  };
}

export function viennaHeights(value: ViennaHeights = 'EPSG:8881'): ViennaHeights {
  if (value !== 'EPSG:8881' && value !== 'EPSG:5778') throw new RangeError('Expected EPSG:8881 or EPSG:5778 heights');
  return value;
}

/**
 * Raises a snapshot in Wiener Null to Trieste heights, and says so in its source and its issues.
 * `attributes` returns those of a feature without any height that still counts from Wiener Null.
 */
export function toTriesteHeights(
  snapshot: ContextSnapshot, dataset: ContextDatasetDescriptor, attributes: (feature: ContextSnapshotFeature) => ContextSnapshotFeature['attributes'],
): ContextSnapshot {
  if (snapshot.frame.verticalCrs !== 'EPSG:8881') throw new Error('Only heights above Wiener Null can be raised to Trieste heights');
  const [east, north, up] = snapshot.frame.origin;
  return {
    ...snapshot,
    frame: { ...snapshot.frame, verticalCrs: 'EPSG:5778', origin: [east, north, toTrieste(up)] },
    sources: snapshot.sources.map(source => ({
      ...source, id: dataset.datasetId, datasetId: dataset.datasetId,
      operation: { kind: 'converted', description: NOTICE, accuracyMetres: 0 },
    })),
    layers: snapshot.layers.map(layer => ({
      ...layer,
      issues: [...layer.issues, { code: 'vienna-heights-converted', severity: 'info', message: NOTICE }],
      features: layer.features.map(feature => ({
        ...feature, sourceId: dataset.datasetId,
        origin: [feature.origin[0], feature.origin[1], toTrieste(feature.origin[2])],
        attributes: attributes(feature),
      })),
    })),
  };
}
