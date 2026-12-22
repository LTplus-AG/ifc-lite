/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { AXES_DESCRIPTION, EXTRAS_KEY, type GltfContainerJson } from './glb-format.js';
import { contextObject as object, finiteTriplet, SiteContextFormatError } from './glb-validation.js';
import { validateContextGraph } from './glb-graph.js';
import { validateMeshBudget } from './glb-mesh-budget.js';
import { validateEncodeFrame } from './glb-frame.js';
import { encodeContextGlb } from './glb-encode.js';
import { decodeSiteContextGlb, readContextFeature, readContextGlb } from './glb-decode.js';
import { validateContextSnapshot, validateSnapshotProjection } from './snapshot-validate.js';
import { glbMetadataBudget, jsonObject } from './snapshot-validation-data.js';
import type { ContextSnapshot } from './snapshot-types.js';
import type { SiteContextDocument } from './types.js';

const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const MAX_DECODED_SCALARS = 32 * 1024 * 1024;

/** Preserve legacy declarations without inventing upstream frames, rights or query coverage. */
export function contextSnapshotFromSiteContext(doc: SiteContextDocument): ContextSnapshot {
  validateEncodeFrame(doc);
  const snapshot: ContextSnapshot = {
    frame: { crs: doc.crs, verticalCrs: doc.verticalCrs, origin: [...doc.origin], axes: 'east-north-up', unit: 'metre' },
    ...(doc.originHeight ? { originHeight: { ...doc.originHeight } } : {}),
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: 'legacy-document', providerId: 'legacy-site-context', datasetId: 'legacy-document', release: null,
      frame: { crs: doc.crs, verticalCrs: doc.verticalCrs, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      operation: { kind: 'identity', description: 'The imported format-1 document already uses this site frame; upstream provider operations were not recorded.', accuracyMetres: null },
      rights: { display: 'unknown', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
      provenance: { format: 'site-context-v1', upstreamSourceFrames: 'not-recorded' },
    }],
    layers: doc.layers.map((layer) => ({
      ...layer,
      features: layer.features.map((feature) => ({ ...feature, origin: [...feature.origin], mesh: feature.mesh?.indices.length ? feature.mesh : null, sourceId: 'legacy-document', sourceObjectId: feature.id })),
      coverage: {
        status: 'unknown', requestedExtent: null, receivedExtent: null,
        reasons: [layer.complete ? 'Format 1 does not declare the requested or received query extents.' : 'The legacy layer reports an incomplete result.'],
      },
    })),
  };
  validateContextSnapshot(snapshot);
  return snapshot;
}

/** Serialize declarations; hosts must check source permissions for their intended use. */
export async function encodeContextSnapshotGlb(snapshot: ContextSnapshot): Promise<Uint8Array> {
  validateContextSnapshot(snapshot);
  const crs = snapshot.frame.crs;
  await validateSnapshotProjection(snapshot);
  if (snapshot.frame.crs !== crs) throw new SiteContextFormatError('snapshot frame changed during projection validation');
  validateContextSnapshot(snapshot);
  jsonObject({ ...snapshot, layers: snapshot.layers.map((layer) => ({
    ...layer, features: layer.features.map((feature) => ({ ...feature, mesh: null })),
  })) }, 'snapshot metadata', glbMetadataBudget(snapshot.layers));
  const bytes = encodeContextGlb(snapshot.frame.origin, snapshot.layers, {
    formatVersion: 2, axes: AXES_DESCRIPTION, frame: snapshot.frame,
    sources: snapshot.sources, requiredCapabilities: snapshot.requiredCapabilities,
    ...(snapshot.originHeight ? { originHeight: snapshot.originHeight } : {}),
  }, MAX_SNAPSHOT_BYTES);
  if (bytes.byteLength > MAX_SNAPSHOT_BYTES) throw new SiteContextFormatError('snapshot exceeds the 128 MiB encoded limit');
  return bytes;
}

function container(value: unknown): GltfContainerJson {
  const json = object(value, 'glTF');
  const asset = object(json.asset, 'glTF asset');
  if (asset.version !== '2.0' || (asset.minVersion !== undefined && asset.minVersion !== '2.0')) throw new SiteContextFormatError('unsupported glTF asset version');
  if (json.extensionsRequired !== undefined && (!Array.isArray(json.extensionsRequired) || json.extensionsRequired.length !== 0)) throw new SiteContextFormatError('unsupported required glTF capabilities');
  return value as GltfContainerJson;
}

function readSnapshotMetadata(json: GltfContainerJson): unknown {
  const meta = object(json.asset.extras?.[EXTRAS_KEY], 'snapshot metadata');
  if (meta.formatVersion !== 2) throw new SiteContextFormatError(`unsupported snapshot format version ${String(meta.formatVersion)}`);
  const frame = object(meta.frame, 'snapshot frame');
  finiteTriplet(frame.origin, 'snapshot origin');
  if (meta.axes !== AXES_DESCRIPTION) throw new SiteContextFormatError('unsupported snapshot axes');
  validateContextGraph(json, meta.layers, frame.origin);
  const nodes = json.nodes!;
  const layers = (meta.layers as unknown[]).map((value) => {
    const layer = object(value, 'layer');
    const group = nodes[layer.node as number];
    const features = (group.children ?? []).map((index) => {
      const extras = object(nodes[index].extras?.[EXTRAS_KEY], 'feature extras');
      return {
        id: extras.id, ifcType: extras.ifcType, name: extras.name, origin: extras.origin,
        attributes: extras.attributes, provenance: extras.provenance, mesh: null,
        sourceId: extras.sourceId, sourceObjectId: extras.sourceObjectId,
        ...(extras.parentSourceObjectIds === undefined ? {} : { parentSourceObjectIds: extras.parentSourceObjectIds }),
        ...(extras.subject === undefined ? {} : { subject: extras.subject }),
      };
    });
    return { kind: layer.kind, features, attribution: layer.attribution, issues: layer.issues,
      complete: layer.complete, coverage: layer.coverage,
      ...(layer.provenance === undefined ? {} : { provenance: layer.provenance }) };
  });
  return { frame, sources: meta.sources, requiredCapabilities: meta.requiredCapabilities, layers,
    ...(meta.originHeight === undefined ? {} : { originHeight: meta.originHeight }) };
}

/** Read v2, or conservatively normalize v1; never relabel a foreign frame as Swiss. */
export async function decodeContextSnapshotGlb(bytes: Uint8Array): Promise<ContextSnapshot> {
  if (bytes.byteLength > MAX_SNAPSHOT_BYTES) throw new SiteContextFormatError('snapshot exceeds the 128 MiB encoded limit');
  try {
    const { json, bin } = readContextGlb(bytes, container);
    const meta = object(json.asset.extras?.[EXTRAS_KEY], 'snapshot metadata');
    if (meta.formatVersion === 1) {
      validateMeshBudget(json, MAX_DECODED_SCALARS);
      const snapshot = contextSnapshotFromSiteContext(decodeSiteContextGlb(bytes));
      await validateSnapshotProjection(snapshot);
      return snapshot;
    }
    const snapshot = readSnapshotMetadata(json);
    validateContextSnapshot(snapshot);
    validateMeshBudget(json, MAX_DECODED_SCALARS);
    const layers = meta.layers as Array<{ node: number }>;
    snapshot.layers.forEach((layer, layerIndex) => {
      const children = json.nodes![layers[layerIndex].node].children ?? [];
      layer.features.forEach((feature, index) => {
        feature.mesh = readContextFeature(json, bin, json.nodes![children[index]], snapshot.frame.origin).mesh;
      });
    });
    validateContextSnapshot(snapshot);
    // Copy all payloads before the first await: callers may reuse input buffers.
    await validateSnapshotProjection(snapshot);
    return snapshot;
  } catch (error) {
    if (error instanceof SiteContextFormatError) throw error;
    throw new SiteContextFormatError(`invalid context snapshot: ${error instanceof Error ? error.message : String(error)}`);
  }
}
