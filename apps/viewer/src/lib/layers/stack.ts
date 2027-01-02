/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Layer-stack helpers for the Layers panel (#1717 V1): provenance summary
 * extraction from parsed IFCX layers, and the per-layer contribution diff.
 * All layer data here is PATH-keyed; translate to expressIds only at the
 * selection boundary (`layerEntityId`).
 */

import { readProvenance } from '@ifc-lite/ifcx';
import type { IfcxFile } from '@ifc-lite/ifcx';
import type { StackDiff } from '@ifc-lite/merge';
import type { LayerStackEntry } from '@/store/slices/layerStackSlice';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { ViewerState } from '@/store';
import { yieldForPaint } from '@ifc-lite/data';

type StackIdentity = Pick<ViewerState, 'models' | 'layerStackModelId' | 'layerStackPathToId'>;

const viewerWideId = ({ models, layerStackModelId }: StackIdentity, id: number): number => (
  layerStackModelId === null ? id : toGlobalIdFromModels(models, layerStackModelId, id)
);

/**
 * The viewer-wide id of the composed entity at `path`, for selection and ghosting. `layerStackPathToId` holds the
 * composition's own ids, which differ from it once the stack was loaded beside other models (#14633).
 */
export function layerEntityId(state: StackIdentity, path: string): number | undefined {
  const id = state.layerStackPathToId?.get(path);
  return id === undefined ? undefined : viewerWideId(state, id);
}

/** The path of the composed entity with the viewer-wide `entityId`: {@link layerEntityId} read backwards. */
export function layerEntityPath(state: StackIdentity, entityId: number): string | null {
  for (const [path, id] of state.layerStackPathToId ?? []) if (viewerWideId(state, id) === entityId) return path;
  return null;
}

/** Federation-parser layer shape we consume (subset of `IfcxLayer`). */
export interface FederationLayerLike {
  id: string;
  name: string;
  file: IfcxFile;
  buffer: ArrayBuffer;
}

/**
 * Display rule for stored provenance text, shared by the layer row and the
 * provenance panel: a blank value names nothing, so it shows as missing (as
 * `ifc-lite layer log` does for a principal). Display only; merge gates read
 * the stored value.
 */
export function nonBlank(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

/**
 * Build a panel entry from a federation layer: provenance summary when the
 * layer carries a manifest, content address when blake3-addressed.
 */
export function layerStackEntry(layer: FederationLayerLike): LayerStackEntry {
  const entry: LayerStackEntry = {
    id: layer.id,
    name: layer.name,
    file: layer.file,
    nodeCount: Array.isArray(layer.file.data) ? layer.file.data.length : 0,
    byteLength: layer.buffer.byteLength,
  };
  const headerId = layer.file.header?.id;
  if (typeof headerId === 'string' && headerId.startsWith('blake3:')) {
    entry.contentId = headerId;
  }
  // This runs INSIDE the federated load; `readProvenance` reads the raw
  // foreign manifest without throwing and leaves out what it cannot read.
  const manifest = readProvenance(layer.file);
  if (manifest) {
    const { kind } = manifest.author;
    const principal = nonBlank(manifest.author.principal);
    const intent = nonBlank(manifest.intent);
    const created = nonBlank(manifest.created);
    if (kind !== undefined) entry.authorKind = kind;
    if (principal !== undefined) entry.authorPrincipal = principal;
    if (intent !== undefined) entry.intent = intent;
    if (created !== undefined) entry.created = created;
    if (manifest.merge) entry.isMerge = true;
    if (manifest.checks.length > 0) {
      entry.checksTotal = manifest.checks.length;
      entry.checksPassed = manifest.checks.filter((c) => c.result === 'pass').length;
    }
  }
  return entry;
}

/**
 * What did this layer change on top of everything below it? Diffs the stack
 * prefix without the layer against the prefix including it. Runs on the
 * main thread after a macrotask yield, mirroring the compare engine.
 */
export async function computeLayerContribution(
  stack: readonly LayerStackEntry[],
  layerId: string,
): Promise<StackDiff | null> {
  const index = stack.findIndex((entry) => entry.id === layerId);
  if (index < 0) return null;
  // Yield so the busy state paints before the synchronous fold.
  await yieldForPaint();
  const files = stack.map((entry) => entry.file);
  // Keep the merge and diff engines off the startup path when just building stack summaries.
  const [{ diffLayerStacks }] = await Promise.all([
    import('@ifc-lite/merge'),
    import('@ifc-lite/diff').then(({ initDiff }) => initDiff()),
  ]);
  return diffLayerStacks(files.slice(0, index), files.slice(0, index + 1));
}

/** Short display form of a blake3 content address. */
export function shortContentId(contentId: string): string {
  const hex = contentId.startsWith('blake3:') ? contentId.slice('blake3:'.length) : contentId;
  return hex.slice(0, 8);
}

/** Last path segment, for row labels; the full path stays in the tooltip. */
export function pathTail(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}
