/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Aggregation, speedup-ratio ranking, and terminal table formatting helpers
 * for `scripts/perf/engine-bench.mjs`.
 */

import { computeCoverageVerdict, median } from './engine-bench-metrics.mjs';

export function aggregateEngine(samples, error) {
  if (samples.length === 0) return { error: error || 'no-samples' };
  const cold = samples.filter((s) => s.mode === 'cold');
  const warm = samples.filter((s) => s.mode === 'warm');
  const last = samples[samples.length - 1];
  const withVol = samples.find((s) => typeof s.volumeM3 === 'number');
  return {
    version: last.version,
    threads: last.threads,
    products: last.products,
    productIds: withVol?.productIds ?? null,
    vertices: last.vertices,
    triangles: last.triangles,
    volumeM3: withVol ? withVol.volumeM3 : null,
    coldMs: {
      parse: median(cold.map((s) => s.tParseMs)),
      geom: median(cold.map((s) => s.tGeomMs)),
      total: median(cold.map((s) => s.tTotalMs)),
      n: cold.length,
    },
    warmMs: {
      parse: median(warm.map((s) => s.tParseMs)),
      geom: median(warm.map((s) => s.tGeomMs)),
      total: median(warm.map((s) => s.tTotalMs)),
      n: warm.length,
    },
    error: error || null,
  };
}

export function pickTime(entry, preferWarm = true) {
  if (!entry || entry.error) return null;
  return (preferWarm ? entry.warmMs?.total : entry.coldMs?.total) ?? null;
}

export function computeFileRatios(enginesMap) {
  const competitors = ['webifc', 'ifcopenshell_mt', 'ifcopenshell_1t'];
  const ours = ['ifclite_native_mt', 'ifclite_wasm_mt', 'ifclite_wasm_st', 'ifclite_native_1t'];

  const ref = (!enginesMap.ifcopenshell_mt?.error && enginesMap.ifcopenshell_mt)
    || (!enginesMap.ifcopenshell_1t?.error && enginesMap.ifcopenshell_1t)
    || (!enginesMap.webifc?.error && enginesMap.webifc)
    || null;
  const altRef = (ref && ref !== enginesMap.webifc && !enginesMap.webifc?.error && enginesMap.webifc) || null;
  const successfulReferences = competitors.map((engine) => enginesMap[engine]).filter((entry) => entry && !entry.error);
  const referenceIds = successfulReferences.length > 0 && successfulReferences.every((entry) => Array.isArray(entry.productIds))
    ? new Set(successfulReferences.flatMap((entry) => entry.productIds))
    : null;

  const bestFor = (preferWarm) => {
    let bestEngine = null;
    let bestMs = Infinity;
    for (const c of competitors) {
      const t = pickTime(enginesMap[c], preferWarm);
      if (t !== null && t > 0 && t < bestMs) {
        bestMs = t;
        bestEngine = c;
      }
    }
    return bestEngine ? { engine: bestEngine, ms: bestMs } : null;
  };

  const bestWarm = bestFor(true);
  const bestCold = bestFor(false);
  const speedupsWarm = {};
  const speedupsCold = {};
  const coverage = {};

  for (const eng of ours) {
    const e = enginesMap[eng];
    if (!e) continue;
    const verdict = computeCoverageVerdict(e, ref, { altReference: altRef });
    if (verdict.counts) {
      if (!referenceIds || !Array.isArray(e.productIds)) {
        verdict.counts = false;
        verdict.reason = 'missing product identity evidence';
      } else {
        const candidateIds = new Set(e.productIds);
        const missingIds = [...referenceIds].filter((id) => !candidateIds.has(id));
        if (missingIds.length > 0) {
          verdict.counts = false;
          verdict.reason = `missing ${missingIds.length} reference products (e.g. #${missingIds.slice(0, 5).join(', #')})`;
        }
      }
    }
    coverage[eng] = verdict;
    const tw = pickTime(e, true);
    const tc = pickTime(e, false);
    speedupsWarm[eng] = bestWarm && tw > 0 ? bestWarm.ms / tw : null;
    speedupsCold[eng] = bestCold && tc > 0 ? bestCold.ms / tc : null;
  }

  const referenceEngine = ref
    ? (enginesMap.ifcopenshell_mt === ref ? 'ifcopenshell_mt' : enginesMap.ifcopenshell_1t === ref ? 'ifcopenshell_1t' : 'webifc')
    : null;
  return { referenceEngine, bestCompetitorWarm: bestWarm, bestCompetitorCold: bestCold, speedupsWarm, speedupsCold, coverage };
}

export function printSummaryTable(results, primaryEngine = 'ifclite_native_mt') {
  const ranked = [...results].sort((a, b) => {
    const ra = a.summary.speedupsWarm[primaryEngine] ?? a.summary.speedupsCold[primaryEngine] ?? Infinity;
    const rb = b.summary.speedupsWarm[primaryEngine] ?? b.summary.speedupsCold[primaryEngine] ?? Infinity;
    return ra - rb;
  });
  process.stderr.write(`\n=== RANKED WORST-FIRST (${primaryEngine} vs best competitor, warm median ms) ===\n`);
  const hdr = `${'FILE'.padEnd(44)} ${'MB'.padStart(6)} ${'NAT-MT'.padStart(8)} ${'WASM-MT'.padStart(8)} ${'WASM-ST'.padStart(8)} ${'WEBIFC'.padStart(8)} ${'IOS-MT'.padStart(8)} ${'RATIO'.padStart(7)} ${'COV'.padStart(5)}\n`;
  process.stderr.write(hdr + '-'.repeat(hdr.length - 1) + '\n');
  for (const r of ranked) {
    const e = r.engines;
    const fmt = (k) => {
      const t = pickTime(e[k], true);
      return t === null ? 'FAIL' : t >= 1000 ? `${(t / 1000).toFixed(2)}s` : `${t.toFixed(0)}ms`;
    };
    const ratio = r.summary.speedupsWarm[primaryEngine] ?? r.summary.speedupsCold[primaryEngine];
    const cov = r.summary.coverage[primaryEngine]?.counts ? 'OK' : 'GAP';
    const name = r.rel.length > 43 ? `...${r.rel.slice(-40)}` : r.rel;
    process.stderr.write(
      `${name.padEnd(44)} ${(r.sizeBytes / 1048576).toFixed(2).padStart(6)} `
      + `${fmt('ifclite_native_mt').padStart(8)} ${fmt('ifclite_wasm_mt').padStart(8)} `
      + `${fmt('ifclite_wasm_st').padStart(8)} ${fmt('webifc').padStart(8)} ${fmt('ifcopenshell_mt').padStart(8)} `
      + `${(ratio !== null && ratio !== undefined ? `${ratio.toFixed(2)}x` : 'n/a').padStart(7)} ${cov.padStart(5)}\n`,
    );
  }
}
