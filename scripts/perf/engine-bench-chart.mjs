#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Self-contained HTML + inline SVG chart generator for cross-engine IFC
 * parse + geometry benchmark reports (`engine-bench.mjs`).
 *
 * Supports single-run reports and before-vs-after comparisons (`--before` +
 * `--after`). Uses theme CSS custom properties so the generated HTML renders
 * cleanly standalone and inside dark/light inline thread previews.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { geoMean, roundTo } from './engine-bench-metrics.mjs';

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms >= 10) return `${ms.toFixed(0)}ms`;
  return `${ms.toFixed(1)}ms`;
}

function pickEngineMs(row, engineKey, mode = 'warm') {
  const e = row?.engines?.[engineKey];
  if (!e || e.error) return null;
  const preferred = mode === 'cold' ? e.coldMs?.total : e.warmMs?.total;
  const fallback = mode === 'cold' ? e.warmMs?.total : e.coldMs?.total;
  return typeof preferred === 'number' ? preferred : (typeof fallback === 'number' ? fallback : null);
}

function pickSpeedup(row, engineKey, mode = 'warm') {
  const map = mode === 'cold' ? row?.summary?.speedupsCold : row?.summary?.speedupsWarm;
  const alt = mode === 'cold' ? row?.summary?.speedupsWarm : row?.summary?.speedupsCold;
  const v = map?.[engineKey] ?? alt?.[engineKey];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function buildRatioSvg(rows, options = {}) {
  const engineKey = options.engineKey ?? 'ifclite_native_mt';
  const beforeMap = options.beforeMap ?? null;
  const mode = options.mode ?? 'warm';
  const target = options.target ?? 5.0;
  const width = options.width ?? 712;

  const sorted = [...rows]
    .map((r) => ({
      row: r,
      ratio: pickSpeedup(r, engineKey, mode),
      beforeRatio: beforeMap ? pickSpeedup(beforeMap.get(r.rel), engineKey, mode) : null,
      cov: r.summary?.coverage?.[engineKey]?.counts ?? true,
    }))
    .filter((d) => d.ratio !== null)
    .sort((a, b) => a.ratio - b.ratio);

  const rowH = 22;
  const topPad = 48;
  const bottomPad = 28;
  const leftPad = 210;
  const rightPad = 68;
  const chartW = Math.max(180, width - leftPad - rightPad);
  const height = Math.max(120, topPad + sorted.length * rowH + bottomPad);

  const maxLog = Math.max(Math.log10(20), ...sorted.map((d) => Math.log10(Math.max(d.ratio, d.beforeRatio ?? 0.1, 1))));
  const minLog = Math.min(Math.log10(0.1), ...sorted.map((d) => Math.log10(Math.min(d.ratio, d.beforeRatio ?? 1, 1))));
  const xOf = (val) => {
    const lv = Math.log10(Math.max(val, 10 ** minLog));
    return leftPad + ((lv - minLog) / (maxLog - minLog)) * chartW;
  };

  const ticks = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].filter((t) => Math.log10(t) >= minLog - 0.01 && Math.log10(t) <= maxLog + 0.01);
  const gridLines = ticks.map((t) => {
    const x = xOf(t).toFixed(1);
    const isParity = t === 1;
    const isTarget = t === target;
    const stroke = isTarget ? 'var(--success, #22c55e)' : isParity ? 'var(--warning, #eab308)' : 'var(--border, #334155)';
    const dash = isTarget || isParity ? '4 3' : '2 3';
    const sw = isTarget || isParity ? '1.5' : '1';
    return `<line x1="${x}" y1="${topPad - 6}" x2="${x}" y2="${height - bottomPad}" stroke="${stroke}" stroke-width="${sw}" stroke-dasharray="${dash}"/>`
      + `<text x="${x}" y="${height - 10}" text-anchor="middle" font-size="10" fill="var(--muted-foreground, #94a3b8)">${t}x</text>`;
  }).join('');

  const bars = sorted.map((d, idx) => {
    const y = topPad + idx * rowH;
    const cy = y + rowH / 2;
    const label = d.row.rel.length > 30 ? `...${d.row.rel.slice(-27)}` : d.row.rel;
    const x1 = xOf(1);
    const xv = xOf(d.ratio);
    const color = !d.cov
      ? 'var(--warning, #f59e0b)'
      : d.ratio >= target
        ? 'var(--success, #22c55e)'
        : d.ratio >= 1
          ? 'var(--chart-1, #38bdf8)'
          : 'var(--destructive, #ef4444)';
    const bx = Math.min(x1, xv).toFixed(1);
    const bw = Math.max(2, Math.abs(xv - x1)).toFixed(1);
    const beforeDot = d.beforeRatio !== null
      ? `<circle cx="${xOf(d.beforeRatio).toFixed(1)}" cy="${cy.toFixed(1)}" r="3" fill="none" stroke="var(--muted-foreground, #94a3b8)" stroke-width="1.5"/>`
      : '';
    const covTag = d.cov ? '' : ' !';
    return `<g>`
      + `<text x="${leftPad - 8}" y="${(cy + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--foreground, #e2e8f0)">${escapeHtml(label)}</text>`
      + `<rect x="${bx}" y="${(y + 4).toFixed(1)}" width="${bw}" height="${rowH - 8}" rx="2" fill="${color}" opacity="0.85"/>`
      + beforeDot
      + `<text x="${(Math.max(xv, x1) + 5).toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" font-size="10" font-weight="600" fill="${color}">${d.ratio.toFixed(2)}x${covTag}</text>`
      + `</g>`;
  }).join('');

  const xTarget = xOf(target).toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;font-family:var(--font-mono, ui-monospace, monospace)">`
    + `<text x="${leftPad}" y="15" font-size="11.5" font-weight="600" fill="var(--foreground, #e2e8f0)">Speedup vs best competitor (${escapeHtml(engineKey)}, ${escapeHtml(mode)} median, log scale)</text>`
    + `<text x="${xTarget}" y="34" text-anchor="middle" font-size="10" font-weight="600" fill="var(--success, #22c55e)">${target}x goal</text>`
    + gridLines
    + bars
    + `</svg>`;
}

export function renderHtmlReport(report, options = {}) {
  const before = options.before ?? null;
  const engineKey = options.engineKey ?? 'ifclite_native_mt';
  const mode = options.mode ?? 'warm';
  const target = options.target ?? 5.0;
  const rows = report.results ?? [];
  const beforeMap = before ? new Map((before.results ?? []).map((r) => [r.rel, r])) : null;

  const ratios = rows
    .filter((r) => r.summary?.coverage?.[engineKey]?.counts ?? true)
    .map((r) => pickSpeedup(r, engineKey, mode))
    .filter((v) => v !== null);
  const gm = roundTo(geoMean(ratios), 2);
  const worst = ratios.length > 0 ? roundTo(Math.min(...ratios), 2) : null;
  const hitTarget = ratios.filter((v) => v >= target).length;
  const covOk = rows.filter((r) => r.summary?.coverage?.[engineKey]?.counts).length;
  const svg = buildRatioSvg(rows, { engineKey, beforeMap, mode, target });

  const tableRows = [...rows]
    .sort((a, b) => (pickSpeedup(a, engineKey, mode) ?? 999) - (pickSpeedup(b, engineKey, mode) ?? 999))
    .map((r) => {
      const ratio = pickSpeedup(r, engineKey, mode);
      const beforeRatio = beforeMap ? pickSpeedup(beforeMap.get(r.rel), engineKey, mode) : null;
      const cov = r.summary?.coverage?.[engineKey];
      const covTxt = cov?.counts ? 'OK' : escapeHtml(cov?.reason ?? 'GAP');
      const eNat = r.engines?.ifclite_native_mt;
      const eWmt = r.engines?.ifclite_wasm_mt;
      const eWst = r.engines?.ifclite_wasm_st;
      const eWeb = r.engines?.webifc;
      const eIos = r.engines?.ifcopenshell_mt;
      const best = mode === 'cold' ? r.summary?.bestCompetitorCold : r.summary?.bestCompetitorWarm;
      const ratioCell = beforeRatio !== null && ratio !== null
        ? `${beforeRatio.toFixed(2)}x -> <strong>${ratio.toFixed(2)}x</strong>`
        : (ratio !== null ? `<strong>${ratio.toFixed(2)}x</strong>` : '—');
      return `<tr>`
        + `<td class="file">${escapeHtml(r.rel)}</td>`
        + `<td class="num">${(r.sizeBytes / 1048576).toFixed(2)}</td>`
        + `<td class="num">${fmtMs(pickEngineMs(r, 'ifclite_native_mt', mode))}</td>`
        + `<td class="num">${fmtMs(pickEngineMs(r, 'ifclite_wasm_mt', mode))}</td>`
        + `<td class="num">${fmtMs(pickEngineMs(r, 'ifclite_wasm_st', mode))}</td>`
        + `<td class="num">${fmtMs(pickEngineMs(r, 'webifc', mode))}</td>`
        + `<td class="num">${fmtMs(pickEngineMs(r, 'ifcopenshell_mt', mode))}</td>`
        + `<td class="num">${best ? `${escapeHtml(best.engine.replace('ifcopenshell', 'ios'))} (${fmtMs(best.ms)})` : '—'}</td>`
        + `<td class="num">${ratioCell}</td>`
        + `<td class="num">${eNat?.products ?? '—'}/${eIos?.products ?? eWeb?.products ?? '—'}</td>`
        + `<td class="num">${eNat?.triangles ?? '—'}</td>`
        + `<td class="num">${typeof eNat?.volumeM3 === 'number' ? eNat.volumeM3.toFixed(1) : '—'}</td>`
        + `<td class="${cov?.counts ? 'ok' : 'gap'}">${covTxt}</td>`
        + `</tr>`;
    }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>IFC-Lite vs web-ifc &amp; IfcOpenShell Benchmark</title>
<style>
  :root { color-scheme: dark light; }
  body { margin: 0; font-family: var(--font-sans, system-ui, sans-serif); color: var(--foreground, #e2e8f0); font-size: 13px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .kpi { background: var(--card, rgba(148,163,184,0.1)); border: 1px solid var(--border, rgba(148,163,184,0.25)); border-radius: var(--radius, 8px); padding: 10px 12px; }
  .kpi .lbl { font-size: 11px; color: var(--muted-foreground, #94a3b8); }
  .kpi .val { font-size: 18px; font-weight: 700; margin-top: 2px; font-family: var(--font-mono, monospace); }
  .panel { background: var(--card, rgba(148,163,184,0.06)); border: 1px solid var(--border, rgba(148,163,184,0.22)); border-radius: var(--radius, 8px); padding: 14px; margin-bottom: 14px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5px; font-family: var(--font-mono, monospace); }
  th, td { padding: 4px 4px; border-bottom: 1px solid var(--border, rgba(148,163,184,0.18)); white-space: nowrap; }
  th { text-align: left; color: var(--muted-foreground, #94a3b8); font-weight: 600; }
  td.num, th.num { text-align: right; }
  td.file { max-width: 175px; overflow: hidden; text-overflow: ellipsis; }
  td.ok { color: var(--success, #22c55e); font-weight: 600; }
  td.gap { color: var(--warning, #f59e0b); font-weight: 600; }
  .meta { font-size: 11px; color: var(--muted-foreground, #94a3b8); margin-bottom: 10px; }
</style>
</head>
<body>
  <div class="meta">Commit ${escapeHtml(report.meta?.gitCommit ?? 'n/a')} · Threads: ${escapeHtml(report.meta?.threads ?? 'n/a')} · Load: ${escapeHtml((report.meta?.loadAvgStart ?? []).join(', '))} · Mode: ${escapeHtml(mode)} median · Engine focus: ${escapeHtml(engineKey)}</div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Geo-mean speedup</div><div class="val">${gm !== null ? `${gm}x` : '—'}</div></div>
    <div class="kpi"><div class="lbl">Worst-file ratio</div><div class="val">${worst !== null ? `${worst}x` : '—'}</div></div>
    <div class="kpi"><div class="lbl">Files &ge; ${target}x goal</div><div class="val">${hitTarget}/${ratios.length}</div></div>
    <div class="kpi"><div class="lbl">Geometry coverage OK</div><div class="val">${covOk}/${rows.length}</div></div>
  </div>
  <div class="panel">${svg}</div>
  <div class="panel">
    <table>
      <thead><tr><th>File</th><th class="num">MB</th><th class="num">Nat-MT</th><th class="num">WASM-MT</th><th class="num">WASM-ST</th><th class="num">web-ifc</th><th class="num">IOS-MT</th><th class="num">Best Comp</th><th class="num">Ratio</th><th class="num">Prods</th><th class="num">Tris</th><th class="num">Vol m&sup3;</th><th>Cov</th></tr></thead>
      <tbody>${tableRows}</tbody>
    </table>
  </div>
</body>
</html>`;
}

function main(argv = process.argv.slice(2)) {
  let input = null;
  let beforePath = null;
  let outHtml = null;
  let outSvg = null;
  let engineKey = 'ifclite_native_mt';
  let mode = 'warm';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--before') beforePath = resolve(argv[++i]);
    else if (a === '--out-html') outHtml = resolve(argv[++i]);
    else if (a === '--out-svg') outSvg = resolve(argv[++i]);
    else if (a === '--engine') engineKey = argv[++i];
    else if (a === '--mode') mode = argv[++i];
    else if (!a.startsWith('--')) input = resolve(a);
    else throw new Error(`unknown flag: ${a}`);
  }
  if (!input) throw new Error('usage: engine-bench-chart.mjs <report.json> [--before base.json] [--engine key] [--mode warm|cold] [--out-html out.html] [--out-svg out.svg]');
  const report = JSON.parse(readFileSync(input, 'utf8'));
  const before = beforePath ? JSON.parse(readFileSync(beforePath, 'utf8')) : null;
  const beforeMap = before ? new Map((before.results ?? []).map((r) => [r.rel, r])) : null;

  if (outSvg) {
    writeFileSync(outSvg, buildRatioSvg(report.results ?? [], { engineKey, beforeMap, mode }));
  }
  const html = renderHtmlReport(report, { before, engineKey, mode });
  if (outHtml) writeFileSync(outHtml, html);
  else if (!outSvg) process.stdout.write(html);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
