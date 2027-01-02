/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Rights-gated offline frozen package export for loaded context snapshots (W13 / P6).
 * Refuses explicitly when any source lacks explicit `offline: 'allow'`, `export: 'allow'`,
 * and `cache: 'allow'` (matching `assertFrozenContainer`).
 */

import type { FrozenContextManifest } from '@ifc-lite/site-context';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';

export function canFreezeContextModel(info: SiteContextModelInfo | undefined): boolean {
  const sources = info?.snapshot?.sources;
  if (!sources || sources.length === 0) return false;
  return sources.every((s) =>
    s.rights.offline === 'allow'
    && s.rights.export === 'allow'
    && s.rights.cache === 'allow',
  );
}

export async function createFrozenContextBundle(
  glbBytes: Uint8Array,
): Promise<{ manifest: FrozenContextManifest; manifestJson: string; glb: Uint8Array }> {
  const { freezeContextSnapshot } = await import('@ifc-lite/site-context');
  const manifest = await freezeContextSnapshot(glbBytes);
  return {
    manifest,
    manifestJson: JSON.stringify(manifest, null, 2),
    glb: glbBytes,
  };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => { URL.revokeObjectURL(url); }, 1000);
}

/** Freeze and download verified snapshot bytes + frozen manifest JSON. */
export async function downloadFrozenContextPackage(
  glbBytes: Uint8Array,
  baseName: string,
): Promise<FrozenContextManifest> {
  const { manifest, manifestJson, glb } = await createFrozenContextBundle(glbBytes);
  const safeName = baseName.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/\.glb$/i, '') || 'site-context';
  downloadBlob(new Blob([new Uint8Array(glb)], { type: 'model/gltf-binary' }), `${safeName}.frozen.glb`);
  await new Promise<void>((resolve) => { setTimeout(resolve, 150); });
  downloadBlob(new Blob([manifestJson], { type: 'application/json' }), `${safeName}.frozen.manifest.json`);
  return manifest;
}
