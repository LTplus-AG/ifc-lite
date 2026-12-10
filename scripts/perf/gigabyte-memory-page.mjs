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

/**
 * Async external-index-safe property & entity-count verifier.
 * Uses O(1) `findByGlobalIdAsync` / `findByGlobalId` / `getEntityAsync`
 * accessors when available, and restricts unindexed linear table fallbacks to
 * small in-memory stores (`<= 2M` rows) so huge stores never stall the page thread.
 */
export const VERIFY_PROPERTIES_ASYNC = async ({
  requestedGuids = [], requestedIds = [], propExpectedIds = null, selectedId = null,
  expectedEntities = null, allowNoPsets = false,
}) => {
  const st = globalThis.__ifc_lite_viewer_store__?.getState();
  const models = [...(st?.models?.values?.() ?? [])];
  const m = models[0];
  const ds = m?.ifcDataStore ?? st?.ifcDataStore;
  if (!ds) return { ok: false, reason: 'no ifcDataStore' };

  const t0 = performance.now();
  const entities = ds.entities;
  const count = ds.entityCount ?? entities?.count ?? 0;
  const limit = entities?.count ?? 0;
  const readOne = async (id) => {
    const ent = typeof ds.getEntityAsync === 'function' ? await ds.getEntityAsync(id) : ds.getEntity?.(id);
    const props = typeof ds.getPropertiesAsync === 'function'
      ? await ds.getPropertiesAsync(id)
      : (ds.getProperties?.(id) ?? []);
    const qtys = typeof ds.getQuantitiesAsync === 'function'
      ? await ds.getQuantitiesAsync(id)
      : (ds.getQuantities?.(id) ?? []);
    const rawType = ent?.type ?? entities?.getTypeName?.(id) ?? '';
    return {
      id,
      guid: ent?.globalId ?? ent?.guid ?? entities?.getGlobalId?.(id) ?? '',
      type: rawType && rawType !== 'Unknown' ? rawType : '',
      name: ent?.name ?? entities?.getName?.(id) ?? '',
      byteOffset: ent?.byteOffset ?? null,
      propertySets: props ?? [],
      quantitySets: qtys ?? [],
    };
  };

  const samples = [];
  const missingGuids = [];
  const missingIds = [];
  const seenById = new Map();

  for (const id of requestedIds) {
    if (seenById.has(id)) continue;
    const rec = await readOne(id);
    if (!rec.type && !rec.guid && rec.propertySets.length === 0) missingIds.push(id);
    else { samples.push(rec); seenById.set(id, rec); }
  }

  const uniqueGuids = [...new Set(requestedGuids)];
  const resolvedGuidIds = new Map();
  const needScan = [];
  for (const guid of uniqueGuids) {
    if (typeof ds.findByGlobalIdAsync === 'function') {
      const id = await ds.findByGlobalIdAsync(guid);
      if (id != null) resolvedGuidIds.set(guid, id);
    } else if (typeof ds.findByGlobalId === 'function') {
      const id = ds.findByGlobalId(guid);
      if (id != null) resolvedGuidIds.set(guid, id);
    } else {
      needScan.push(guid);
    }
  }
  if (needScan.length > 0 && limit > 0 && limit <= 2_000_000) {
    const wanted = new Set(needScan);
    for (let i = 0; i < limit && wanted.size > 0; i++) {
      const cand = entities.expressId[i];
      const g = entities.getGlobalId(cand);
      if (g && wanted.has(g)) { resolvedGuidIds.set(g, cand); wanted.delete(g); }
    }
  }
  for (const guid of uniqueGuids) {
    const id = resolvedGuidIds.get(guid) ?? null;
    if (id == null) {
      missingGuids.push(guid);
      continue;
    }
    let rec = seenById.get(id);
    if (!rec) {
      rec = await readOne(id);
      samples.push(rec);
      seenById.set(id, rec);
    }
    if (rec.guid !== guid) {
      missingGuids.push(guid);
    }
  }

  if (requestedGuids.length === 0 && requestedIds.length === 0 && limit > 0 && limit <= 2_000_000) {
    const ownPropMap = Object.getOwnPropertyDescriptor(ds, 'onDemandPropertyMap')?.value;
    for (let i = 0; i < limit && samples.length < 10; i++) {
      const id = entities.expressId[i];
      if (seenById.has(id)) continue;
      const guid = entities.getGlobalId(id);
      if (!guid) continue;
      const type = entities.getTypeName(id);
      if (!type || type.startsWith('IfcRel') || type.startsWith('IfcProperty')) continue;
      const hasProps = ownPropMap ? ownPropMap.has(id) : (ds.getProperties?.(id)?.length ?? 0) > 0;
      if (hasProps) {
        const rec = await readOne(id);
        samples.push(rec);
        seenById.set(id, rec);
      }
    }
  }

  const selected = selectedId != null ? await readOne(selectedId) : null;
  const selectedValid = selected !== null && Boolean(selected.type || selected.guid || selected.name);
  const hasPropsOrQty = (entry) => (entry?.propertySets?.length ?? 0) > 0 || (entry?.quantitySets?.length ?? 0) > 0;
  const propExpectedSet = Array.isArray(propExpectedIds) && propExpectedIds.length > 0 ? new Set(propExpectedIds) : null;
  const propTargets = propExpectedSet ? samples.filter((s) => propExpectedSet.has(s.id)) : samples;
  const propOk = allowNoPsets
    ? (samples.every((s) => Boolean(s.type)) && (selectedValid || samples.length > 0))
    : ((requestedGuids.length > 0 || requestedIds.length > 0)
      ? (samples.length > 0 && samples.every((s) => Boolean(s.type))
        && (propExpectedSet ? (propTargets.length === propExpectedSet.size && propTargets.every(hasPropsOrQty)) : samples.every(hasPropsOrQty)))
      : (samples.some(hasPropsOrQty) || hasPropsOrQty(selected)));
  const entityCountMatch = expectedEntities === null ? true : count === expectedEntities;

  return {
    ok: count > 0 && entityCountMatch && missingGuids.length === 0 && missingIds.length === 0 && selectedValid && propOk,
    entityCount: count,
    expectedEntities,
    entityCountMatch,
    entityTableRows: limit,
    sourceBytes: ds.source?.byteLength ?? ds.sourceByteLength ?? 0,
    lookupMs: +(performance.now() - t0).toFixed(2),
    missingGuids,
    missingIds,
    samples,
    selected,
  };
};

export function summarizeFramePacing(frames, minFrames = 2) {
  if (!Array.isArray(frames) || frames.length === 0) return { ok: false, reason: 'no frames returned' };
  if (frames.some((f) => typeof f?.ts !== 'number' || !Number.isFinite(f.ts))) {
    return { ok: false, reason: 'non-finite frame timestamp observed', frames: frames.length, fps: null };
  }
  const cbTimes = frames.map((f) => f.cbMs).filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (cbTimes.length !== frames.length) {
    return { ok: false, reason: 'non-finite or negative frame callback duration', frames: frames.length, fps: null };
  }
  const intervals = [];
  for (let i = 1; i < frames.length; i++) {
    const dt = frames[i].ts - frames[i - 1].ts;
    if (!Number.isFinite(dt) || dt <= 0) {
      return { ok: false, reason: 'non-positive frame interval observed', frames: frames.length, fps: null };
    }
    intervals.push(dt);
  }
  intervals.sort((a, b) => a - b);
  const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0;
  const medCb = pct(cbTimes, 0.5);
  const p95Cb = pct(cbTimes, 0.95);
  const p99Cb = pct(cbTimes, 0.99);
  const maxCb = cbTimes[cbTimes.length - 1];
  const medInterval = pct(intervals, 0.5);
  const fps = medInterval > 0 ? +(1000 / medInterval).toFixed(1) : null;
  const needsInterval = minFrames >= 2;
  const ok = frames.length >= minFrames && (!needsInterval || (intervals.length > 0 && fps !== null));
  const reason = !ok
    ? (frames.length < minFrames ? `only ${frames.length}/${minFrames} frames observed` : 'no positive frame interval observed')
    : undefined;
  return {
    ok, ...(reason ? { reason } : {}), frames: frames.length, medianCbMs: +medCb.toFixed(1), p95CbMs: +p95Cb.toFixed(1),
    p99CbMs: +p99Cb.toFixed(1), maxCbMs: +maxCb.toFixed(1),
    medianFrameMs: medInterval > 0 ? +medInterval.toFixed(1) : null, fps,
  };
}

export async function runInteractivityChecks(page, {
  orbitFrames = 12, zoomFrames = 0, guids = [], sampleIds = [], propExpectedIds = null,
  expectedEntities = null, allowNoPsets = false,
} = {}) {
  const checks = { orbit: null, pick: null, properties: null };
  // 1. Orbit check
  try {
    const frames = await withTimeout(page.evaluate(CAMERA_PATH, { kind: 'orbit', frames: orbitFrames }), 30_000, () => null);
    checks.orbit = summarizeFramePacing(frames, Math.min(2, orbitFrames));
  } catch (err) {
    checks.orbit = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
  if (zoomFrames > 0) {
    try {
      const frames = await withTimeout(page.evaluate(CAMERA_PATH, { kind: 'zoom', frames: zoomFrames }), 30_000, () => null);
      checks.zoom = summarizeFramePacing(frames, Math.min(2, zoomFrames));
    } catch (err) {
      checks.zoom = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
    }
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
  // 3. Properties check (choose sync vs async verifier on the Node side; page.evaluate callbacks must stay self-contained)
  try {
    const useAsyncVerifier = sampleIds.length > 0 || expectedEntities !== null || allowNoPsets
      || await page.evaluate(() => {
        const st = globalThis.__ifc_lite_viewer_store__?.getState();
        const ds = [...(st?.models?.values?.() ?? [])][0]?.ifcDataStore ?? st?.ifcDataStore;
        return Boolean(ds && (
          typeof ds.getEntityAsync === 'function'
          || typeof ds.getPropertiesAsync === 'function'
          || typeof ds.findByGlobalIdAsync === 'function'
          || typeof ds.findByGlobalId === 'function'
        ));
      }).catch(() => false);
    const evalPromise = useAsyncVerifier
      ? page.evaluate(VERIFY_PROPERTIES_ASYNC, {
        requestedGuids: guids, requestedIds: sampleIds, propExpectedIds,
        selectedId: checks.pick?.id ?? null, expectedEntities, allowNoPsets,
      })
      : page.evaluate(VERIFY_PROPERTIES, {
        requestedGuids: guids, selectedId: checks.pick?.id ?? null,
      });
    checks.properties = await withTimeout(evalPromise, 30_000, () => ({ ok: false, reason: 'timeout' }));
  } catch (err) {
    checks.properties = { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
  return checks;
}
