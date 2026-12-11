/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export async function collectCorrectnessDigest(page, sampleGlobalIds = null) {
  return page.evaluate(async (targetGuids) => {
    const s = globalThis.__ifc_lite_viewer_store__.getState();
    const ds = s.ifcDataStore;
    if (!ds) throw new Error('Missing ifcDataStore for correctness check');
    if (typeof ds.getProperties !== 'function') throw new Error('Missing getProperties for correctness check');
    const hash = async value => {
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const count = ds.entities.count;
    const guidToId = new Map();
    for (let i = 0; i < count; i++) {
      const g = ds.strings.get(ds.entities.globalId[i]);
      if (g) guidToId.set(g, ds.entities.expressId[i]);
    }
    let guids = targetGuids;
    if (!guids) {
      guids = [];
      for (const [guid, eid] of guidToId) {
        const psets = ds.getProperties(eid);
        if (psets.length > 0) guids.push(guid);
        if (guids.length === 20) break;
      }
      if (guids.length === 0) guids = [...guidToId.keys()].slice(0, 20);
    }
    let queried = false;
    const propHashes = Object.fromEntries(await Promise.all(guids.map(async guid => {
      const id = guidToId.get(guid);
      if (id === undefined) return [guid, 'MISSING_ENTITY'];
      const sets = ds.getProperties(id);
      queried = true;
      const psets = sets.map(ps => JSON.stringify([
        ps.name, ps.globalId, ps.predefined, (ps.properties ?? []).map(p => JSON.stringify([
          p.name, p.type, p.dataType, p.dataTypeMixed, p.structure, p.value, p.values, p.unit, p.unitSiScale, p.unitSiOffset,
        ])).sort(),
      ])).sort();
      return [guid, await hash(psets)];
    })));
    if (!queried) throw new Error('No property query ran for the sampled GUIDs');
    const sh = ds.spatialHierarchy;
    const mapEntries = map => [...(map ?? [])].sort(([a], [b]) => a - b);
    const ids = values => [...values].sort((a, b) => a - b);
    const memberships = map => mapEntries(map).map(([id, elements]) => [id, ids(elements)]);
    const storeys = mapEntries(sh?.storeyElevations).map(([id, z]) => [id, Math.round(z * 1000) / 1000]);
    const nodes = [];
    const pending = sh?.project ? [[sh.project, null]] : [];
    while (pending.length) {
      const [node, parent] = pending.pop();
      nodes.push([node.expressId, parent, node.type, node.name, node.longName, ids(node.elements)]);
      for (const child of node.children) pending.push([child, node.expressId]);
    }
    nodes.sort(([a], [b]) => a - b);
    const spatialHash = sh?.project ? await hash([
      nodes, memberships(sh.byStorey), memberships(sh.byBuilding), memberships(sh.bySite), memberships(sh.bySpace),
      mapEntries(sh.elementToStorey), mapEntries(sh.elementToContainer),
    ]) : null;
    return {
      entityCount: count,
      meshCount: s.geometryResult?.meshes?.length ?? 0,
      spatialNodeCount: nodes.length,
      spatialHash,
      storeys,
      sampledGuids: guids,
      propHashes,
    };
  }, sampleGlobalIds);
}

export function compareCorrectness({
  coldDigest, reopenDigest, coldProjection, reopenProjection, coldPick, reopenPick, pixelCompare, reopenCrossOriginIsolated,
}) {
  const propMismatches = coldDigest.sampledGuids.filter((g) => coldDigest.propHashes[g] !== reopenDigest.propHashes[g]);
  const projValid = Array.isArray(coldProjection) && Array.isArray(reopenProjection) && coldProjection.length === 16 && reopenProjection.length === 16 && coldProjection.every(Number.isFinite) && reopenProjection.every(Number.isFinite);
  const projectionMaxAbsDiff = projValid ? Math.max(...coldProjection.map((v, i) => Math.abs(v - reopenProjection[i]))) : Infinity;
  return {
    entityCountMatch: coldDigest.entityCount > 0 && coldDigest.entityCount === reopenDigest.entityCount, spatialNodeCountMatch: coldDigest.spatialNodeCount === reopenDigest.spatialNodeCount,
    spatialHierarchyMatch: Boolean(coldDigest.spatialHash && coldDigest.spatialHash === reopenDigest.spatialHash),
    storeysMatch: JSON.stringify(coldDigest.storeys) === JSON.stringify(reopenDigest.storeys), sampledGuidsChecked: coldDigest.sampledGuids.length,
    propMismatches: propMismatches.length, pickMatch: coldPick === reopenPick,
    coldPickExpressId: coldPick, reopenPickExpressId: reopenPick, projectionMaxAbsDiff,
    pixelDiffCount: pixelCompare.diffPixels, pixelDiffPct: pixelCompare.diffPct, pixelMeanAbsDiff: pixelCompare.meanAbsDiff, reopenCrossOriginIsolated,
  };
}

export function sceneSnapshotsExpected(params) {
  const value = params.get('perf.sceneSnapshot')?.trim();
  // Match the viewer's global-backed flag reader and snapshotsEnabled.
  if (value === undefined || value === 'true' || Number(value) === 1) return true;
  if (!value.startsWith('{') && !value.startsWith('[')) return false;
  try {
    JSON.parse(value);
    return false;
  } catch {
    return true; // The viewer ignores malformed JSON overrides.
  }
}

export function evaluateSamplePass(sample, opts) {
  const c = sample.cold, w = sample.reopen, eq = sample.correctness;
  const params = new URLSearchParams(opts.query);
  const opfs = params.get('perf.opfsCache')?.trim().toLowerCase();
  const expectOpfsReopen = !['0', 'false', 'off'].includes(opfs) && sceneSnapshotsExpected(params);
  const pixelOk = opts.maxPixelDiffPct === 0
    ? (eq.pixelDiffCount === 0 && eq.pixelDiffPct === 0)
    : (eq.pixelDiffPct <= opts.maxPixelDiffPct && eq.pixelMeanAbsDiff <= 0.05);
  return Boolean(eq.entityCountMatch && eq.spatialNodeCountMatch && eq.spatialHierarchyMatch && eq.storeysMatch && eq.pickMatch
    && eq.sampledGuidsChecked > 0 && eq.propMismatches === 0 && pixelOk
    && Number.isFinite(eq.projectionMaxAbsDiff) && eq.projectionMaxAbsDiff <= 1e-6
    && (!expectOpfsReopen || (w.loadPath === 'cache' && w.cacheTier === 'opfs' && w.snapshotAdopted))
    && (!opts.offline || eq.reopenCrossOriginIsolated)
    && c.interactiveMs !== null && w.interactiveMs !== null);
}
