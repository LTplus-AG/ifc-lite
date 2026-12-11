/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export async function collectCorrectnessDigest(page, sampleEntities = null) {
  return page.evaluate(async (targetEntities) => {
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
    const guidById = new Map();
    for (let i = 0; i < count; i++) {
      const guid = ds.strings.get(ds.entities.globalId[i]);
      if (guid) guidById.set(ds.entities.expressId[i], guid);
    }
    let entities = targetEntities;
    if (!entities) {
      entities = [];
      for (const [id, guid] of guidById) {
        if (ds.getProperties(id).length > 0) entities.push([id, guid]);
        if (entities.length === 20) break;
      }
      if (entities.length === 0) entities = [...guidById].slice(0, 20);
    }
    let queried = false;
    const propHashes = await Promise.all(entities.map(async ([id, guid]) => {
      if (guidById.get(id) !== guid) return 'MISSING_ENTITY';
      const sets = ds.getProperties(id);
      queried = true;
      const psets = sets.map(ps => JSON.stringify([
        ps.name, ps.globalId, ps.predefined, (ps.properties ?? []).map(p => JSON.stringify([
          p.name, p.type, p.dataType, p.dataTypeMixed, p.structure, p.value, p.values, p.unit, p.unitSiScale, p.unitSiOffset,
        ])).sort(),
      ])).sort();
      return hash(psets);
    }));
    if (!queried) throw new Error('No property query ran for the sampled entities');
    const sh = ds.spatialHierarchy;
    const mapEntries = map => [...(map ?? [])].sort(([a], [b]) => a - b);
    const ids = values => [...values].sort((a, b) => a - b);
    const memberships = map => mapEntries(map).map(([id, elements]) => [id, ids(elements)]);
    const storeys = mapEntries(sh?.storeyElevations);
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
      sampledEntities: entities,
      propHashes,
    };
  }, sampleEntities);
}

export function compareCorrectness({
  coldDigest, reopenDigest, coldProjection, reopenProjection, coldPick, reopenPick, pixelCompare, reopenCrossOriginIsolated,
}) {
  const propMismatches = coldDigest.propHashes.filter((hash, i) => hash !== reopenDigest.propHashes[i]);
  const projValid = Array.isArray(coldProjection) && Array.isArray(reopenProjection) && coldProjection.length === 16 && reopenProjection.length === 16 && coldProjection.every(Number.isFinite) && reopenProjection.every(Number.isFinite);
  const projectionMaxAbsDiff = projValid ? Math.max(...coldProjection.map((v, i) => Math.abs(v - reopenProjection[i]))) : Infinity;
  const storeysMatch = coldDigest.storeys.length === reopenDigest.storeys.length
    && coldDigest.storeys.every(([id, elevation], i) => {
      const [reopenId, reopenElevation] = reopenDigest.storeys[i];
      return id === reopenId && Number.isFinite(elevation) && elevation === reopenElevation;
    });
  return {
    entityCountMatch: coldDigest.entityCount > 0 && coldDigest.entityCount === reopenDigest.entityCount, spatialNodeCountMatch: coldDigest.spatialNodeCount === reopenDigest.spatialNodeCount,
    spatialHierarchyMatch: Boolean(coldDigest.spatialHash && coldDigest.spatialHash === reopenDigest.spatialHash),
    storeysMatch, sampledEntitiesChecked: coldDigest.sampledEntities.length,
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

export function opfsReopenExpected(query, side) {
  const params = new URLSearchParams(query);
  const opfs = params.get('perf.opfsCache')?.trim().toLowerCase();
  // A can predate OPFS. Keep the same timing and output checks for both sides.
  return side !== 'A' && !['0', 'false', 'off'].includes(opfs) && sceneSnapshotsExpected(params);
}

export function evaluateSamplePass(sample, opts, side = 'single') {
  const c = sample.cold, w = sample.reopen, eq = sample.correctness;
  const expectOpfsReopen = opfsReopenExpected(opts.query, side);
  const pixelOk = opts.maxPixelDiffPct === 0
    ? (eq.pixelDiffCount === 0 && eq.pixelDiffPct === 0)
    : (eq.pixelDiffPct <= opts.maxPixelDiffPct && eq.pixelMeanAbsDiff <= 0.05);
  return Boolean(eq.entityCountMatch && eq.spatialNodeCountMatch && eq.spatialHierarchyMatch && eq.storeysMatch && eq.pickMatch
    && eq.sampledEntitiesChecked > 0 && eq.propMismatches === 0 && pixelOk
    && Number.isFinite(eq.projectionMaxAbsDiff) && eq.projectionMaxAbsDiff <= 1e-6
    && (!expectOpfsReopen || (w.loadPath === 'cache' && w.cacheTier === 'opfs' && w.snapshotAdopted))
    && (!opts.offline || eq.reopenCrossOriginIsolated)
    && c.interactiveMs !== null && w.interactiveMs !== null);
}
