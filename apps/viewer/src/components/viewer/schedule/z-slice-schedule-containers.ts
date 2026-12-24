/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type {
  GenerateModelContext,
  GenerateScheduleOptions,
  GroupEntry,
} from './generate-schedule.js';

/**
 * Collect groups by slicing the model's meshed elements into Z bands of
 * `options.heightTolerance` metres. Optionally subdivides each band by
 * element name / IFC class / type so schedules like "Floor 10 walls"
 * and "Floor 10 slabs" are separate tasks.
 *
 * Why this exists: real IFC models frequently misattribute elements to the
 * wrong storey in the spatial hierarchy (authoring tools pool everything
 * under the ground-floor container). This path ignores the hierarchy
 * entirely and partitions elements by their actual geometry — the only
 * 100 %-reliable source of truth for where something physically is.
 */
export function collectZSliceContainers(
  store: IfcDataStore,
  modelContext: GenerateModelContext,
  options: GenerateScheduleOptions,
): GroupEntry[] {
  if (modelContext.geometryUnavailableReason) return [];
  const meshes = modelContext.meshes;
  const storedElements = modelContext.storedElements ?? [];
  if (meshes.length === 0 && storedElements.length === 0) return [];

  const bandMetres = Math.max(0.1, options.heightTolerance);
  const idOffset = modelContext.idOffset || 0;

  // Scan every mesh once: compute min+max vertical, derive a centroid,
  // keep the ifcType in hand. O(total vertex count) but cache-friendly
  // because positions are a typed array.
  //
  // Vertical axis note: mesh positions are in WebGL Y-up space (the
  // parser runs `convertZUpToYUp` on every mesh during collection, so
  // IFC-native Z maps onto WebGL Y and what used to be IFC Y is now
  // negated into WebGL Z). Reading the Y component (index 1) gives us
  // the real "up" — reading Z here would bin by depth, not elevation,
  // which looks like random noise at schedule time.
  interface ElementRange {
    localId: number;
    minY: number;
    maxY: number;
    ifcType: string;
  }
  const byElement = new Map<number, ElementRange>();
  const addRange = (localId: number, minY: number, maxY: number, ifcType: string | undefined) => {
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return;
    const existing = byElement.get(localId);
    if (!existing) {
      byElement.set(localId, { localId, minY, maxY, ifcType: ifcType || 'IfcElement' });
      return;
    }
    if (minY < existing.minY) existing.minY = minY;
    if (maxY > existing.maxY) existing.maxY = maxY;
    if (existing.ifcType === 'IfcElement' && ifcType) existing.ifcType = ifcType;
  };
  for (const mesh of meshes) {
    if (!mesh.positions || mesh.positions.length < 3) continue;
    const oy = mesh.origin?.[1] ?? 0;
    let minY = Infinity;
    let maxY = -Infinity;
    // Vertical (Y in WebGL space) is every 3rd float starting at index 1.
    for (let i = 1; i < mesh.positions.length; i += 3) {
      const v = mesh.positions[i] + oy;
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
    }
    addRange(mesh.expressId - idOffset, minY, maxY, mesh.ifcType);
  }
  for (const el of storedElements) {
    addRange(el.localId, el.minY, el.maxY, el.ifcType);
  }
  if (byElement.size === 0) return [];

  interface MeshMeta {
    localId: number;
    centroidY: number;
    ifcType: string;
  }
  const meta: MeshMeta[] = [];
  for (const el of byElement.values()) {
    meta.push({
      localId: el.localId,
      centroidY: (el.minY + el.maxY) * 0.5,
      ifcType: el.ifcType,
    });
  }

  // Bin by vertical coordinate. Bin indices are integers so two elements
  // at identical height always land in the same bin regardless of
  // floating-point drift.
  const binOfY = (y: number) => Math.floor(y / bandMetres);

  // Primary bin + optional sub-key → list of mesh metas.
  // Bin key is "<bin>\u0000<subkey>" so we can sort lexicographically
  // after the bin portion is zero-padded to a fixed width.
  const BIN_WIDTH = 8; // enough for 10^8 bins × 0.1 m = 10^7 m of range
  const padBin = (b: number): string => {
    const sign = b < 0 ? '-' : '+';
    const abs = Math.abs(b).toString().padStart(BIN_WIDTH, '0');
    return `${sign}${abs}`;
  };

  const subgroupKeyFor = (m: MeshMeta): string => {
    switch (options.elementZSubgroup) {
      case 'class':
        return m.ifcType;
      case 'type': {
        const tn = store.entities?.getTypeName?.(m.localId) ?? '';
        return tn || m.ifcType;
      }
      case 'name':
        return store.entities?.getName?.(m.localId) ?? '';
      default:
        return '';
    }
  };

  const groups = new Map<string, { bin: number; subkey: string; metas: MeshMeta[] }>();
  for (const m of meta) {
    const bin = binOfY(m.centroidY);
    const subkey = subgroupKeyFor(m);
    const key = `${padBin(bin)}\u0000${subkey}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { bin, subkey, metas: [] };
      groups.set(key, bucket);
    }
    bucket.metas.push(m);
  }

  // Deterministic order: ascending bin, then lexicographic subkey. Reverse
  // for top-down.
  const sortedKeys = [...groups.keys()].sort();
  if (options.order === 'top-down') sortedKeys.reverse();

  const entries: GroupEntry[] = [];
  for (const key of sortedKeys) {
    const bucket = groups.get(key)!;
    if (options.skipEmptyGroups && bucket.metas.length === 0) continue;

    const localIds = bucket.metas.map(m => m.localId).sort((a, b) => a - b);
    const productGlobalIds = localIds.map(id => store.entities?.getGlobalId?.(id) ?? '');

    const zFrom = bucket.bin * bandMetres;
    const zTo = zFrom + bandMetres;
    const zLabel = `${formatZ(zFrom)} – ${formatZ(zTo)}`;
    const displayName = bucket.subkey
      ? `${bucket.subkey} · ${zLabel}`
      : `Elements ${zLabel}`;

    entries.push({
      name: displayName,
      identification: undefined,
      description: `Elements with geometry Z in ${zLabel} (${localIds.length} item${localIds.length === 1 ? '' : 's'})`,
      productExpressIds: localIds,
      productGlobalIds,
      // Seed for the deterministic task globalId — bin+subkey uniquely
      // identifies the bucket across runs of the same model.
      sourceGlobalId: `IfcElement#bin${padBin(bucket.bin)}|sub:${bucket.subkey}`,
    });
  }
  return entries;
}

function formatZ(z: number): string {
  // Two decimals is plenty for metre-scale bins; trims trailing zeros so
  // "+3.00 m" reads as "+3 m" but "+3.25 m" keeps its precision.
  const sign = z >= 0 ? '+' : '';
  const rounded = Math.round(z * 100) / 100;
  return `${sign}${rounded.toString()} m`; // NBSP to keep units together
}
