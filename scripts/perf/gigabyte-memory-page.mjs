/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ARM_PICK, CAMERA_PATH, READ_PICK } from './huge-geometry-page.mjs';
import { withTimeout } from './oom-load-probe-lib.mjs';

/** Verify properties & entity count on the loaded store; returns deterministic sampled GUID property digests. */
export const VERIFY_PROPERTIES = ({ requestedGuids, selectedId }) => {
  const st = globalThis.__ifc_lite_viewer_store__?.getState();
  const models = [...(st?.models?.values?.() ?? [])];
  const m = models[0];
  const ds = m?.ifcDataStore ?? st?.ifcDataStore;
  if (!ds) return { ok: false, reason: 'no ifcDataStore' };
  const entities = ds.entities;
  const count = ds.entityCount ?? entities?.count ?? 0;
  const limit = entities?.count ?? 0;
  const requested = new Set(requestedGuids);
  const ids = new Map();
  let productCount = 0;
  // Read own data descriptors so inspecting diagnostics never forces lazy cache getters.
  const ownPropMap = Object.getOwnPropertyDescriptor(ds, 'onDemandPropertyMap')?.value;
  const ownQtyMap = Object.getOwnPropertyDescriptor(ds, 'onDemandQuantityMap')?.value;
  const ownMatMap = Object.getOwnPropertyDescriptor(ds, 'onDemandMaterialMap')?.value;
  const t0 = performance.now();
  for (let i = 0; i < limit; i++) {
    const id = entities.expressId[i];
    const guid = entities.getGlobalId(id);
    if (!guid) continue;
    const type = entities.getTypeName(id);
    if (!type || type.startsWith('IfcRel') || type.startsWith('IfcProperty')) continue;
    productCount++;
    if (requested.has(guid)) {
      ids.set(guid, id);
    } else if (requested.size === 0 && ids.size < 10) {
      const hasProps = ownPropMap ? ownPropMap.has(id) : (ds.getProperties(id)?.length ?? 0) > 0;
      if (hasProps) ids.set(guid, id);
    }
  }

  const read = (id) => ({
    id,
    guid: entities.getGlobalId(id),
    type: entities.getTypeName(id),
    name: entities.getName(id),
    propertySets: ds.getProperties(id),
    quantitySets: ds.getQuantities(id),
  });
  const samples = [...ids].map(([, id]) => read(id)).sort((a, b) => a.guid.localeCompare(b.guid));
  const selected = selectedId != null && ds.getEntity(selectedId) ? read(selectedId) : null;
  const missingGuids = [...requested].filter((guid) => !ids.has(guid));
  const meshes = m?.geometryResult?.meshes ?? st?.geometryResult?.meshes ?? [];
  let compactMeshes = 0;
  let f32Meshes = 0;
  const compactPayloads = new Set();
  for (let i = 0; i < meshes.length; i++) {
    const c = meshes[i]?.compact;
    if (c) { compactMeshes++; if (c.payload) compactPayloads.add(c.payload); }
    else f32Meshes++;
  }
  let compactPayloadBytes = 0;
  let lodNormalsBytes = 0;
  for (const p of compactPayloads) {
    compactPayloadBytes += (p.records?.byteLength ?? 0) + (p.indices?.byteLength ?? 0)
      + (p.table?.byteLength ?? 0) + (p.windows?.byteLength ?? 0)
      + (p.bounds?.byteLength ?? 0) + (p.cells?.byteLength ?? 0)
      + (p.lodNormals?.byteLength ?? 0) + (p.anchors?.byteLength ?? 0);
    lodNormalsBytes += p.lodNormals?.byteLength ?? 0;
  }
  const byType = ds.entityIndex?.byType;
  const diagnostics = {
    compactStats: globalThis.__ifc_lite_compact_stats__?.() ?? null,
    compactMeshes,
    f32Meshes,
    compactPayloadMiB: +(compactPayloadBytes / 1048576).toFixed(1),
    lodNormalsMiB: +(lodNormalsBytes / 1048576).toFixed(1),
    stringsCount: ds.strings?.count ?? 0,
    onDemandPropSize: ownPropMap?.size ?? 0,
    onDemandPropMaterialized: ownPropMap?.materializedCount ?? -1,
    onDemandQtySize: ownQtyMap?.size ?? 0,
    onDemandMatSize: ownMatMap?.size ?? 0,
    relFwdEdges: ds.relationships?.forward?.edgeTargets?.length ?? 0,
    byTypeKeys: byType?.size ?? 0,
    sourceContentHashSet: Boolean(m?.sourceContentHash),
  };
  const hasPropsOrQty = (entry) => (entry?.propertySets?.length ?? 0) > 0 || (entry?.quantitySets?.length ?? 0) > 0;
  const hasLoadedProperties = requested.size > 0
    ? (samples.length === requested.size && samples.every(hasPropsOrQty))
    : (samples.some(hasPropsOrQty) || hasPropsOrQty(selected));
  return {
    ok: count > 0 && missingGuids.length === 0 && selected !== null && hasLoadedProperties,
    entityCount: count,
    entityTableRows: limit,
    productCount,
    sourceBytes: ds.source?.byteLength ?? 0,
    lookupMs: +(performance.now() - t0).toFixed(2),
    missingGuids,
    samples,
    selected,
    diagnostics,
  };
};

export async function runInteractivityChecks(page, { orbitFrames = 12, guids = [] } = {}) {
  const checks = { orbit: null, pick: null, properties: null };
  // 1. Orbit check
  try {
    const frames = await withTimeout(page.evaluate(CAMERA_PATH, { kind: 'orbit', frames: orbitFrames }), 30_000, () => null);
    if (Array.isArray(frames) && frames.length > 0) {
      const cbTimes = frames.map((f) => f.cbMs).sort((a, b) => a - b);
      const med = cbTimes[Math.floor(cbTimes.length / 2)];
      const max = cbTimes[cbTimes.length - 1];
      checks.orbit = { ok: true, frames: frames.length, medianCbMs: +med.toFixed(1), maxCbMs: +max.toFixed(1) };
    } else {
      checks.orbit = { ok: false, reason: 'no frames returned' };
    }
  } catch (err) {
    checks.orbit = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
  // 2. Pick check (center + wider cross grid to hit multi-tile layouts)
  try {
    const box = await page.locator('canvas').first().boundingBox({ timeout: 5000 });
    if (box) {
      const pts = [[0.5, 0.5], [0.5, 0.35], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5], [0.45, 0.5], [0.55, 0.5], [0.5, 0.45], [0.5, 0.55], [0.4, 0.5], [0.6, 0.5]];
      for (const [fx, fy] of pts) {
        await page.evaluate(ARM_PICK);
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        await page.waitForTimeout(300);
        const res = await page.evaluate(READ_PICK);
        if (res.hit) {
          checks.pick = { ok: true, id: res.id, ms: res.ms !== null ? +res.ms.toFixed(1) : null };
          break;
        }
      }
      if (!checks.pick) checks.pick = { ok: false, reason: 'no canvas click hit an entity' };
    } else {
      checks.pick = { ok: false, reason: 'canvas not visible' };
    }
  } catch (err) {
    checks.pick = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
  // 3. Properties check
  try {
    checks.properties = await withTimeout(page.evaluate(VERIFY_PROPERTIES, { requestedGuids: guids, selectedId: checks.pick?.id ?? null }), 20_000, () => ({ ok: false, reason: 'timeout' }));
  } catch (err) {
    checks.properties = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
  return checks;
}
