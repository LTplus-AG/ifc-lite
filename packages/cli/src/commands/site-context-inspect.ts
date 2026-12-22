/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readBoundedContextFile } from './site-context-file.js';
import { decodeContextSnapshotGlb, type ContextSnapshot } from '@ifc-lite/site-context';
import { printJson } from '../output.js';

const MAX_INSPECTION_BYTES = 128 * 1024 * 1024;
export class SiteContextInspectionError extends Error {}

export async function inspectContextSnapshot(path: string, json: boolean): Promise<void> {
  let bytes: Uint8Array;
  try { bytes = await readBoundedContextFile(path, MAX_INSPECTION_BYTES, '--inspect'); }
  catch (error) { throw new SiteContextInspectionError(`cannot inspect ${path}: ${error instanceof Error ? error.message : String(error)}`); }
  const snapshot: ContextSnapshot = await decodeContextSnapshotGlb(bytes);
  // The decoder has validated the GLB and its schema before this metadata read.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const metadata: { asset: { extras: { ifcLiteSiteContext: { formatVersion: number } } } } = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)),
  );
  const formatVersion = metadata.asset.extras.ifcLiteSiteContext.formatVersion;
  const layers = snapshot.layers.map((layer) => ({
    kind: layer.kind,
    features: layer.features.length,
    vertices: layer.features.reduce((n, feature) => n + (feature.mesh?.positions.length ?? 0) / 3, 0),
    triangles: layer.features.reduce((n, feature) => n + (feature.mesh?.indices.length ?? 0) / 3, 0),
    complete: layer.complete,
    coverage: layer.coverage,
    issues: layer.issues,
    attribution: layer.attribution,
  }));
  const report = {
    file: path, bytes: bytes.byteLength, formatVersion,
    viewerSupported: true,
    frame: snapshot.frame,
    originHeight: snapshot.originHeight ?? null,
    requiredCapabilities: snapshot.requiredCapabilities,
    sources: snapshot.sources,
    layers,
    attribution: layers.flatMap((layer) => layer.attribution),
  };
  if (json) {
    printJson(report);
    return;
  }
  process.stdout.write([
    `site-context: inspected ${path} (${bytes.byteLength} bytes, schema ${formatVersion})`,
    `  viewer import: schema ${formatVersion} supported; source restrictions and placement are checked on import`,
    `  frame: ${JSON.stringify(snapshot.frame)}`,
    `  origin height: ${JSON.stringify(report.originHeight)}`,
    `  required capabilities: ${JSON.stringify(snapshot.requiredCapabilities)}`,
    ...snapshot.sources.map((source) => `  source: ${JSON.stringify(source)}`),
    ...layers.map((layer) => `  layer: ${JSON.stringify(layer)}`),
  ].join('\n') + '\n');
}
