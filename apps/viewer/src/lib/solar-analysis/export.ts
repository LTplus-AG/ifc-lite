/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { buildExportFilename, downloadFile, prependUtf8Bom } from '../export/download.js';
import {
  assumptions, checkReportSize, comparisonNotes, makeScenario, metricKeys, metrics, reportText,
  staleWarning, type Scenario,
} from './report-data.js';
import type { Study } from './types.js';

function csvField(value: string | number | undefined): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (value === undefined) return '';
  // Spreadsheet evaluation can ignore whitespace and control characters before a formula.
  const safe = /^[\s\p{Cc}]*[=+\-@]|^[\t\r\n]/u.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function reportCsv(scenarios: Scenario[], stale: boolean, notes: string[], identifiers: boolean): Blob {
  const content: string[] = [];
  let chunk = '';
  let characters = 0;
  function row(...fields: (string | number | undefined)[]) {
    const line = fields.map(csvField).join(',') + ','.repeat(8 + metricKeys.length - fields.length) + '\r\n';
    characters += line.length;
    if (characters > 120_000_000) throw new RangeError('Solar CSV exceeds the export size limit.');
    chunk += line;
    if (chunk.length >= 65_536) {
      content.push(chunk);
      chunk = '';
    }
  }
  row('Scenario', 'Record', 'Roof', 'Name or field', 'Value', 'Column (0-based)', 'Row (0-based)', 'Area (m²)',
    ...metricKeys.map(key => metrics[key]));
  if (stale) row('', 'warning', undefined, 'Status', staleWarning);
  for (const note of notes) row('', 'comparison', undefined, 'Inputs', note);
  for (const assumption of assumptions) row('', 'assumption', undefined, 'Method', assumption);
  for (const { label, title, metadata, faces, warnings, study } of scenarios) {
    row(label, 'metadata', undefined, 'Name', title);
    for (const warning of warnings) row(label, 'warning', undefined, 'Surroundings', warning);
    for (const [key, value] of metadata) row(label, 'metadata', undefined, key, value);
    for (const { index, label: name, face, summary, panels } of faces) {
      row(label, 'roof mean', index, name, undefined, undefined, undefined, summary.area,
        ...metricKeys.map(key => {
          const sum = summary.sums.get(key);
          return sum?.area ? sum.weighted / sum.area : undefined;
        }));
      if (identifiers) {
        row(label, 'metadata', index, 'GlobalId', face.guid);
        row(label, 'metadata', index, 'Model', face.model);
        row(label, 'metadata', index, 'Face key', face.key);
      }
      row(label, 'metadata', index, 'Grid dimensions (columns × rows)', `${face.nx} × ${face.ny}`);
      row(label, 'metadata', index, 'Cell size (m)', face.cellSize ?? study.options.step);
      row(label, 'metadata', index, 'Covered cells', summary.cells);
      for (let i = 0; i < face.areas.length; i++) {
        if (!(face.areas[i] > 0)) continue;
        row(label, 'cell', index, undefined, undefined, i % face.nx, Math.floor(i / face.nx), face.areas[i],
          ...metricKeys.map(key => face.values[key]?.[i]));
      }
      row(label, 'metadata', index, 'Placed modules', panels.length);
    }
  }
  return prependUtf8Bom(new Blob([...content, chunk], { type: 'text/csv;charset=utf-8' }));
}

function jsonScenario({ study, label, title, faces, context, warnings }: Scenario, identifiers: boolean) {
  const roofIndices = new Map(faces.map(roof => [roof.face.key, roof.index]));
  const { site, year, month, step, minutes } = study.options;
  const { weather, spec } = study;
  function placement({ key, x, y, width, height, energy }: Study['placements'][number]) {
    return { roof: roofIndices.get(key), x, y, width, height, energy: weather ? energy : undefined };
  }
  return {
    label, title, created: reportText(study.created), metric: study.metric, context, warnings,
    options: { year, month, step, minutes, site: identifiers ? {
      assumed: site.assumed, projected: site.projected,
      latitude: site.latitude, longitude: site.longitude, zone: reportText(site.zone), east: site.east, north: site.north,
    } : undefined },
    weather: weather ? {
      distanceKm: weather.distanceKm, offset: weather.offset,
      ...(identifiers ? {
        station: weather.station, latitude: weather.latitude, longitude: weather.longitude,
        hash: weather.hash,
      } : {}),
    } : undefined,
    ...(identifiers ? { fingerprint: study.fingerprint, models: study.models } : {}),
    spec: { width: spec.width, height: spec.height, watts: spec.watts, count: spec.count, margin: spec.margin, gap: spec.gap },
    roofs: faces.map(({ index, label: name, face, summary }) => ({
      roof: index, name,
      ...(identifiers ? { key: face.key, id: face.id, GlobalId: face.guid, model: face.model,
        origin: face.origin, u: face.u, v: face.v } : {}),
      width: face.width, height: face.height, nx: face.nx, ny: face.ny, cellSize: face.cellSize ?? step,
      coveredArea: summary.area, coveredCells: summary.cells, areas: face.areas,
      values: Object.fromEntries(metricKeys.map(key => [key, face.values[key]])),
      summaries: Object.fromEntries([...summary.sums].filter(([, sum]) => sum.area).map(([key, sum]) => [
        key, { mean: sum.weighted / sum.area, min: sum.min, max: sum.max, area: sum.area },
      ])),
    })),
    totals: {
      area: faces.reduce((sum, roof) => sum + roof.summary.area, 0),
      modules: study.placements.length,
      capacityKWp: study.placements.length * spec.watts / 1000,
      energyKWh: weather ? study.placements.reduce((sum, panel) => sum + panel.energy, 0) : undefined,
    },
    placements: study.placements.map(placement),
    pinned: study.pinned.map(placement),
    excluded: study.excluded.map(key => roofIndices.get(key)).filter(index => index !== undefined),
  };
}

/** Download a local snapshot. Shared reports use scenario and roof numbers when identifiers are hidden. */
export async function exportStudy(
  study: Study, format: 'pdf' | 'html' | 'csv' | 'json', stale: boolean,
  includeIdentifiers: boolean, comparison?: Study,
): Promise<void> {
  const visual = format === 'html' || format === 'pdf';
  checkReportSize(study, visual);
  if (comparison) checkReportSize(comparison, visual);

  const scenarios = [makeScenario(study, 'Scenario A', includeIdentifiers)];
  if (comparison) scenarios.push(makeScenario(comparison, 'Scenario B', includeIdentifiers));
  const notes = comparison ? comparisonNotes(study, comparison) : [];
  const filename = buildExportFilename(includeIdentifiers ? reportText(study.name) || 'Solar study' : 'Solar study', format);
  if (format === 'csv') {
    downloadFile(reportCsv(scenarios, stale, notes, includeIdentifiers), filename);
  } else if (format === 'json') {
    const json = JSON.stringify({
      schema: 'ifc-lite.solar-study-report', version: 1, stale,
      warning: stale ? staleWarning : undefined, units: metrics, assumptions, comparison: notes,
      scenarios: scenarios.map(scenario => jsonScenario(scenario, includeIdentifiers)),
    });
    downloadFile(json, filename, 'application/json');
  } else {
    const { reportHtml, reportPdf } = await import('./report-visual.js');
    if (format === 'html') downloadFile(reportHtml(scenarios, stale, notes), filename, 'text/html;charset=utf-8');
    else downloadFile(await reportPdf(scenarios, stale, notes), filename);
  }
}
