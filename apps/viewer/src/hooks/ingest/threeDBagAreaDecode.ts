/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { contextSnapshotFromCityModel, fetchThreeDBagArea, type CityModelData, type ThreeDBagAreaOptions } from '@ifc-lite/site-context';
import { parseCityModelSource } from './cityModelDecode';

export async function decodeThreeDBagArea(
  bounds: ThreeDBagAreaOptions['bounds'],
  options?: Pick<ThreeDBagAreaOptions, 'requireAll'>,
) {
  const result = await fetchThreeDBagArea({ bounds, requireAll: options?.requireAll });
  if (!result.pages.length) {
    throw new Error(result.coverage.reasons.join(' ') || '3DBAG returned no buildings for the requested area.');
  }

  // Decode each page in its own declared quantized frame, then combine in RD New + NAP.
  const combined: CityModelData = { version: '2.0', metadata: {}, features: [], diagnostics: [], complete: true };
  let scalars = 0;
  for (const bytes of result.pages) {
    const page = await parseCityModelSource(bytes, '3DBAG');
    combined.metadata = page.metadata;
    for (const feature of page.features) {
      const mesh = feature.mesh;
      scalars += mesh.positions.length + mesh.normals.length + mesh.indices.length + (mesh.uvs?.length ?? 0);
      if (scalars > 32 * 1024 * 1024) throw new RangeError('3DBAG area decoded geometry budget exceeded');
      combined.features.push(feature);
    }
    for (const diagnostic of page.diagnostics) combined.diagnostics.push(diagnostic);
    combined.complete &&= page.complete;
  }
  combined.features.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const snapshot = await contextSnapshotFromCityModel(combined, result.source);
  const layer = snapshot.layers[0];
  if (!layer?.features.some(feature => feature.mesh)) {
    throw new Error('3DBAG returned buildings, but the decoder produced no drawable LoD2.2 geometry.');
  }
  const reasons = [...result.coverage.reasons];
  if (!combined.complete) {
    const refused = combined.diagnostics.filter(diagnostic => diagnostic.code === 'surface_refused').length;
    reasons.push(refused
      ? `The 3DBAG decoder refused ${refused} source surfaces. Some geometry is missing.`
      : 'The 3DBAG decoder reported incomplete geometry.');
  }
  layer.complete = reasons.length === 0;
  layer.coverage = layer.complete ? result.coverage : { ...result.coverage, status: 'partial', reasons };
  for (const message of reasons) layer.issues.push({ code: '3dbag-area-partial', message, severity: 'warning' });
  return snapshot;
}
