/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshot } from './snapshot-types.js';
import { decodeContextSnapshotGlb } from './snapshot-glb.js';
import { SiteContextFormatError } from './glb-validation.js';
import { object, requireCondition as check } from './snapshot-validation-data.js';
import { assertFrozenContainer, assertManifestBudget, equalDeclarations, ownFrozenBytes, readFrozenManifest } from './frozen-validation.js';
import type { FrozenContextManifest } from './frozen-types.js';

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new SiteContextFormatError('frozen snapshots require WebCrypto SHA-256');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function manifestFor(snapshot: ContextSnapshot, digest: string, byteLength: number): FrozenContextManifest {
  const manifest: FrozenContextManifest = {
    format: 'ifc-lite-frozen-context', version: 1, contentId: `sha256:${digest}`,
    blob: { sha256: digest, byteLength, mediaType: 'model/gltf-binary' },
    decoder: { format: 'ifc-lite-site-context', version: 2, requiredCapabilities: [...snapshot.requiredCapabilities] },
    replay: { scope: 'rendered-snapshot', rawTransformationReproducible: false, imagesAndTextures: 'unsupported-not-packaged', packageComplete: true },
    frame: snapshot.frame, ...(snapshot.originHeight ? { originHeight: snapshot.originHeight } : {}),
    sources: snapshot.sources,
    layers: snapshot.layers.map(layer => ({
      kind: layer.kind, complete: layer.complete, featureCount: layer.features.length,
      coverage: layer.coverage, attribution: layer.attribution, issues: layer.issues,
      ...(layer.provenance ? { provenance: layer.provenance } : {}),
    })),
  };
  assertManifestBudget(manifest);
  return manifest;
}

/**
 * Freeze exact self-contained rendered GLB bytes; never fetch raw sources or grant rights.
 * The returned manifest describes replay of these bytes, not reproduction of upstream operations.
 */
export async function freezeContextSnapshot(bytes: Uint8Array): Promise<FrozenContextManifest> {
  const owned = ownFrozenBytes(bytes);
  assertFrozenContainer(owned);
  const snapshot = await decodeContextSnapshotGlb(owned);
  return manifestFor(snapshot, await sha256(owned), owned.byteLength);
}

/** Verify content integrity and every recorded declaration before returning an offline decoded snapshot. */
export async function verifyFrozenContextSnapshot(bytes: Uint8Array, manifestJson: string): Promise<ContextSnapshot> {
  const manifest = readFrozenManifest(manifestJson);
  check(manifest.format === 'ifc-lite-frozen-context' && manifest.version === 1, 'unsupported frozen context manifest version');
  const blob = object(manifest.blob, 'frozen blob');
  check(typeof blob.sha256 === 'string' && /^[a-f0-9]{64}$/.test(blob.sha256), 'invalid frozen SHA-256');
  const owned = ownFrozenBytes(bytes);
  check(blob.byteLength === owned.byteLength, 'frozen GLB byte length differs from manifest');
  const digest = await sha256(owned);
  check(blob.sha256 === digest && manifest.contentId === `sha256:${digest}`, 'frozen GLB SHA-256 differs from manifest');
  assertFrozenContainer(owned);
  const snapshot = await decodeContextSnapshotGlb(owned);
  const expected = manifestFor(snapshot, digest, owned.byteLength);
  check(equalDeclarations(manifest, expected), 'frozen manifest declarations differ from the hashed GLB or supported replay contract');
  return snapshot;
}
