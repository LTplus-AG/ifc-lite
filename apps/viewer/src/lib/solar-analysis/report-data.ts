/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseBinding } from './study-binding.js';
import type { Metric, Study, Surface } from './types.js';

function validGrid(values: unknown, size: number, minimum = -Infinity): boolean {
  if (!Array.isArray(values) || values.length !== size) return false;
  for (let i = 0; i < size; i++) {
    if (!Object.hasOwn(values, i) || !Number.isFinite(values[i]) || values[i] < minimum) return false;
  }
  return true;
}

export function validAreas(areas: unknown, size: number): boolean {
  return validGrid(areas, size, 0);
}

export const metrics = {
  hours: 'Direct sun (h)',
  shadow: 'Blocked direct sun (h)',
  direct: 'Direct irradiation (kWh/m²)',
  diffuse: 'Sky diffuse irradiation (kWh/m²)',
  total: 'Total irradiation (kWh/m²)',
  ac: 'Reference module AC (kWh/module)',
  ifcShadow: 'IFC shadow (h)',
  buildingShadow: 'Surrounding building shadow (h)',
  terrainShadow: 'Terrain shadow (h)',
  ifcAcLoss: 'IFC shading loss (kWh/module)',
  buildingAcLoss: 'Building shading loss (kWh/module)',
  terrainAcLoss: 'Terrain shading loss (kWh/module)',
} satisfies Record<Metric, string>;
const shadowSourceKeys = ['ifcShadow', 'buildingShadow', 'terrainShadow'] as const;
export const metricKeys: Metric[] = ['hours', 'shadow', 'direct', 'diffuse', 'total', 'ac', ...shadowSourceKeys, 'ifcAcLoss', 'buildingAcLoss', 'terrainAcLoss'];

const osmAttribution = '© OpenStreetMap contributors';
const osmCopyright = 'https://www.openstreetmap.org/copyright';

function summarizeContext(context: Study['context'], identifiers: boolean) {
  if (!context) return undefined;
  const { snapshot, count, estimated, duplicates, observerHeight } = context;
  const { settings, terrain } = snapshot;
  return {
    acquired: reportText(snapshot.acquired),
    hash: identifiers ? reportText(snapshot.hash) : undefined,
    site: identifiers ? { latitude: snapshot.latitude, longitude: snapshot.longitude } : undefined,
    count, estimated, duplicates, observerHeight, horizon: context.horizon,
    settings: {
      radius: settings.radius, terrainRadius: settings.terrainRadius, horizonRadius: settings.horizonRadius,
      origin: identifiers ? settings.origin : undefined,
      exclusions: new Set(settings.excluded).size, heightOverrides: Object.keys(settings.overrides).length,
    },
    terrain: {
      nearStep: terrain.near.step, farStep: terrain.far.step,
      attribution: reportText(terrain.attribution),
    },
    osm: { attribution: osmAttribution, copyright: osmCopyright },
  };
}

export const staleWarning = 'Stale snapshot. The source inputs may have changed since this study was calculated.';
export const assumptions = [
  'Estimates depend on model and obstruction coverage, spatial sampling and sun sampling. No uncertainty interval was calculated.',
  'Weather-based results use station data, isotropic sky diffuse and ground albedo 0.2. They do not predict actual production.',
  'Reference AC losses are allocated in proportion to the irradiance blocked by each source.',
  'Reference AC uses a 430 W module, 400 W AC clipping, a temperature coefficient of -0.35%/°C, and 0.90 and 0.96 loss factors. Layout energy scales reference AC by module power.',
];

export function checkReportSize(study: Study, visual: boolean): void {
  let cells = 0;
  if (study.faces.length > (visual ? 250 : 10_000) || study.models.length > 10_000 ||
      study.placements.length + study.pinned.length + study.excluded.length > 20_000 ||
      (visual && study.placements.length > 5_000)) {
    throw new RangeError('Solar study exceeds the size limit for this export format.');
  }
  if (!Number.isFinite(study.options.step) || study.options.step <= 0) {
    throw new RangeError('Solar study has invalid map dimensions.');
  }
  for (const panel of [...study.placements, ...study.pinned]) {
    if (!panel || ![panel.x, panel.y, panel.width, panel.height, panel.energy].every(Number.isFinite) ||
        panel.width <= 0 || panel.height <= 0) {
      throw new RangeError('Solar study has invalid panel dimensions or energy.');
    }
  }
  if (!Number.isFinite(study.placements.reduce((sum, panel) => sum + panel.energy, 0))) {
    throw new RangeError('Solar study has invalid panel energy total.');
  }
  for (const face of study.faces) {
    const size = face.nx * face.ny;
    cells += size;
    if ((face.cellSize !== undefined && (!Number.isFinite(face.cellSize) || face.cellSize <= 0)) ||
        !Number.isFinite(face.width) || face.width <= 0 ||
        !Number.isFinite(face.height) || face.height <= 0 || !Number.isSafeInteger(size) || !Number.isInteger(face.nx) || !Number.isInteger(face.ny) ||
        face.nx <= 0 || face.ny <= 0 || cells > 1_000_000 || !validAreas(face.areas, size) ||
        metricKeys.some(key => (key === 'hours' || key === 'shadow' || face.values[key] !== undefined) &&
          !validGrid(face.values[key], size))) {
      throw new RangeError('Solar study has an invalid grid or exceeds the export limit of 1,000,000 cells per scenario.');
    }
  }
}

export function reportText(value: string): string {
  return value.slice(0, 240);
}

function summarize(face: Surface) {
  let area = 0;
  let cells = 0;
  const sums = new Map<Metric, { weighted: number; area: number; min: number; max: number }>();
  for (const key of metricKeys) {
    if (face.values[key]) sums.set(key, { weighted: 0, area: 0, min: Infinity, max: -Infinity });
  }
  for (let i = 0; i < face.areas.length; i++) {
    const weight = face.areas[i];
    if (!(weight > 0)) continue;
    area += weight;
    cells++;
    for (const [key, sum] of sums) {
      const value = face.values[key]?.[i];
      if (value === undefined || !Number.isFinite(value)) continue;
      sum.area += weight;
      sum.weighted += value * weight;
      sum.min = Math.min(sum.min, value);
      sum.max = Math.max(sum.max, value);
    }
  }
  return { area, cells, sums };
}

export const numberText = (value: number) => Number(value.toFixed(2)).toString();

export function makeScenario(study: Study, label: string, identifiers: boolean) {
  // Without weather only time-based metrics have a measurement source.
  // Filter before summaries so all report formats see the same grids.
  if (!study.weather) {
    study = { ...study, faces: study.faces.map(face => {
      const { hours, shadow, ifcShadow, buildingShadow, terrainShadow } = face.values;
      return { ...face, values: { hours, shadow, ifcShadow, buildingShadow, terrainShadow } };
    }) };
  }
  const placements = new Map<string, Study['placements']>();
  for (const panel of study.placements) {
    const existing = placements.get(panel.key);
    if (existing) existing.push(panel);
    else placements.set(panel.key, [panel]);
  }
  const faces = study.faces.map((face, index) => ({
    face,
    label: identifiers && face.name ? face.name : `Roof ${index + 1}`,
    index: index + 1,
    cellSize: face.cellSize ?? study.options.step,
    summary: summarize(face),
    panels: placements.get(face.key) ?? [],
  }));
  const { options, weather, spec } = study;
  const area = faces.reduce((sum, roof) => sum + roof.summary.area, 0);
  const cells = faces.reduce((sum, roof) => sum + roof.summary.cells, 0);
  const covered = faces.reduce((sum, roof) => sum + (roof.summary.sums.get(study.metric)?.area ?? 0), 0);
  const weighted = faces.reduce((sum, roof) => sum + (roof.summary.sums.get(study.metric)?.weighted ?? 0), 0);
  const panelEnergy = study.placements.reduce((sum, panel) => sum + panel.energy, 0);
  const metadata: [string, string][] = [
    ['Created', reportText(study.created)],
    ['Period', options.month ? `${options.year}-${String(options.month).padStart(2, '0')}` : `${options.year} (annual)`],
    ['Sampling', `${[...new Set(faces.map(roof => roof.cellSize))].join(', ')} m grid, ${options.minutes} min sun samples`],
    ['Coverage', `${faces.length} roofs, ${cells} roof cells, ${numberText(covered)} / ${numberText(area)} m² with selected metric`],
    ['Area-weighted mean', covered ? `${numberText(weighted / covered)} · ${metrics[study.metric]}` : 'Unavailable'],
    ['Layout', `${study.placements.length} / ${spec.count} modules, ${numberText(study.placements.length * spec.watts / 1000)} kWp, ${weather ? `${numberText(panelEnergy)} kWh AC` : 'AC unavailable'}`],
    ['Module assumptions', `${spec.width} × ${spec.height} m, ${spec.watts} W, ${spec.margin} m margin, ${spec.gap} m gap, ${study.excluded.length} exclusions, ${study.pinned.length} pinned`],
    ['Weather', weather ? `${identifiers ? `${weather.station}, ` : ''}${numberText(weather.distanceKm)} km from site, UTC offset ${weather.offset} h` : 'No weather input'],
  ];
  if (identifiers) {
    metadata.push(['Site', `${options.site.latitude}, ${options.site.longitude} (${reportText(options.site.zone)})`],
      ['Site axes', `East [${options.site.east.join(', ')}], North [${options.site.north.join(', ')}]`],
      ['Input fingerprint', study.fingerprint]);
    if (weather) metadata.push(['Weather fingerprint', weather.hash]);
  }
  const context = summarizeContext(study.context, identifiers);
  const warnings: string[] = [];
  if (options.site.assumed) warnings.push('Study uses an assumed site.');
  if (options.site.projected) warnings.push('Study uses a projected site.');
  if (context) {
    const { settings, terrain } = context;
    metadata.push(
      ['Context acquired', context.acquired],
      ['Context coverage', `${context.count} buildings, ${context.estimated} with estimated heights, ${context.duplicates} IFC duplicates`],
      ['Context settings', `${settings.radius} m building radius, ${settings.terrainRadius} m terrain radius, ${settings.horizonRadius} m horizon radius, ${settings.exclusions} exclusions, ${settings.heightOverrides} height overrides`],
      ['Terrain', `${numberText(terrain.nearStep)} m near grid, ${numberText(terrain.farStep)} m far grid, ${numberText(context.observerHeight)} m horizon observer height`],
      ['Horizon', context.horizon.every(angle => angle === context.horizon[0])
        ? `${context.horizon[0]}° in all directions`
        : `Degrees at 0.5° intervals clockwise from north: ${context.horizon.join(', ')}`],
      ['Building attribution', `${context.osm.attribution} · ${context.osm.copyright}`],
      ['Terrain attribution', terrain.attribution],
    );
    if (context.hash) metadata.push(['Context hash', context.hash]);
    if (context.site) metadata.push(['Context site', `${context.site.latitude}, ${context.site.longitude}`]);
    if (settings.origin) metadata.push(['Context origin (viewer metres)', settings.origin.join(', ')]);
    if (study.faces.some(face => shadowSourceKeys.some(key => face.values[key] === undefined))) {
      warnings.push('Shadow hours by source are unavailable for some roofs.');
    }
  } else {
    warnings.push('No surroundings snapshot was included. Surrounding building and terrain coverage may be missing.');
  }
  return { study, label, title: identifiers ? `${label} — ${reportText(study.name)}` : label, faces, metadata, context, warnings };
}

export type Scenario = ReturnType<typeof makeScenario>;
export type Roof = Scenario['faces'][number];

function inputWarning(first: Study, second: Study): string | null {
  const a = parseBinding(first.fingerprint);
  const b = first.fingerprint === second.fingerprint ? a : parseBinding(second.fingerprint);
  if (!a || !b) return 'Input fingerprints cannot be verified.';
  const sigsA = [...a.participants].map(id => a.entries.get(id)!).sort();
  const sigsB = [...b.participants].map(id => b.entries.get(id)!).sort();
  const sameBindings = a.frame === b.frame && sigsA.length === sigsB.length &&
    sigsA.every((signature, i) => signature === sigsB[i]);
  const modelsA = [...first.models].sort();
  const modelsB = [...second.models].sort();
  const sameModels = modelsA.length === modelsB.length && modelsA.every((name, i) => name === modelsB[i]);
  return sameBindings && sameModels ? null : 'Input fingerprints differ.';
}

export function comparisonNotes(a: Study, b: Study): string[] {
  const notes = [];
  if (a.options.year !== b.options.year || a.options.month !== b.options.month) notes.push('Periods differ.');
  const firstSite = a.options.site;
  const secondSite = b.options.site;
  if (firstSite.latitude !== secondSite.latitude || firstSite.longitude !== secondSite.longitude) notes.push('Site coordinates differ.');
  if (firstSite.east.some((v,i) => v !== secondSite.east[i]) || firstSite.north.some((v,i) => v !== secondSite.north[i])) {
    notes.push('Site orientations differ.');
  }
  if (firstSite.zone !== secondSite.zone) notes.push('Site time zones differ.');
  if (a.metric !== b.metric) notes.push('Selected metrics differ.');
  const spacings = new Set(a.faces.map(face => face.cellSize ?? a.options.step));
  const otherSpacings = new Set(b.faces.map(face => face.cellSize ?? b.options.step));
  // Runtime face keys can change on reload. Preserve the association of
  // mixed resolutions with their receiver and plane across sessions.
  const sampling = (study: Study) => {
    const owners = parseBinding(study.fingerprint)?.entries;
    return study.faces.map(f => JSON.stringify([
      owners?.get(f.model) ?? f.model, f.guid || f.key, f.origin, f.u, f.v, f.width, f.height, f.triangles, f.cellSize ?? study.options.step,
    ])).sort();
  };
  const changedGrid = (spacings.size > 1 && JSON.stringify(sampling(a)) !== JSON.stringify(sampling(b)))
    || spacings.size !== otherSpacings.size || [...spacings].some(step => !otherSpacings.has(step));
  if (changedGrid || a.options.step !== b.options.step || a.options.minutes !== b.options.minutes) notes.push('Sampling differs.');
  if (a.weather?.hash !== b.weather?.hash || a.weather?.offset !== b.weather?.offset
    || a.weather?.station !== b.weather?.station || a.weather?.latitude !== b.weather?.latitude
    || a.weather?.longitude !== b.weather?.longitude || a.weather?.distanceKm !== b.weather?.distanceKm) notes.push('Weather inputs differ.');
  const warning = inputWarning(a, b);
  if (warning) notes.push(warning);
  if (!!a.context !== !!b.context) notes.push('Surroundings context is missing from one scenario.');
  if (a.context && b.context) {
    const first = a.context.snapshot;
    const second = b.context.snapshot;
    const horizon = b.context.horizon;
    if (a.context.horizon.length !== horizon.length || a.context.horizon.some((angle, i) => angle !== horizon[i]) ||
        first.hash !== second.hash || first.latitude !== second.latitude || first.longitude !== second.longitude ||
        first.terrain.elevation !== second.terrain.elevation ||
        (['near', 'far'] as const).some(key => {
          const aGrid = first.terrain[key];
          const bGrid = second.terrain[key];
          return aGrid.size !== bGrid.size || aGrid.heights.length !== bGrid.heights.length ||
            aGrid.heights.some((height, i) => height !== bGrid.heights[i]);
        }))
      notes.push('Surroundings inputs differ.');
    if (first.acquired !== second.acquired) notes.push('Surroundings acquisition dates differ.');
    if (first.terrain.near.step !== second.terrain.near.step || first.terrain.far.step !== second.terrain.far.step) {
      notes.push('Terrain grid resolutions differ.');
    }
    if (a.context.count !== b.context.count || a.context.estimated !== b.context.estimated ||
        a.context.duplicates !== b.context.duplicates || a.context.observerHeight !== b.context.observerHeight) {
      notes.push('Surroundings coverage differs.');
    }
    const x = first.settings;
    const y = second.settings;
    const excludedX = new Set(x.excluded);
    const excludedY = new Set(y.excluded);
    const overrides = Object.entries(x.overrides);
    if (x.radius !== y.radius || x.terrainRadius !== y.terrainRadius || x.horizonRadius !== y.horizonRadius ||
        x.origin.some((coordinate, i) => coordinate !== y.origin[i]) ||
        excludedX.size !== excludedY.size || x.excluded.some(key => !excludedY.has(key)) ||
        overrides.length !== Object.keys(y.overrides).length || overrides.some(([key, height]) => y.overrides[key] !== height)) {
      notes.push('Surroundings settings differ.');
    }
  }
  if (a.placements.length * a.spec.watts !== b.placements.length * b.spec.watts) notes.push('Installed capacities differ.');
  return notes;
}

export function roofSummary(roof: Roof, metric: Metric): string {
  const { area, cells, sums } = roof.summary;
  const values = sums.get(metric);
  const coverage = `${numberText(area)} m², ${cells} roof cells, ${roof.cellSize} m grid, ${roof.panels.length} modules`;
  const selected = values?.area
    ? `${coverage}. Mean ${numberText(values.weighted / values.area)}, range ${numberText(values.min)} to ${numberText(values.max)} · ${metrics[metric]}`
    : `${coverage}. Selected metric unavailable.`;
  const breakdown = shadowSourceKeys.filter(key => key !== metric).flatMap(key => {
    const value = sums.get(key);
    return value?.area ? [`${metrics[key]} mean ${numberText(value.weighted / value.area)}`] : [];
  });
  return [selected, ...breakdown].join('. ');
}

const palette = ['#172554', '#1e40af', '#08718b', '#16845e', '#76a939', '#efbf32'];

export function mapScale(scenarios: Scenario[], metric: Metric) {
  let min = Infinity;
  let max = -Infinity;
  for (const scenario of scenarios) {
    if (scenario.study.metric !== metric) continue;
    for (const { summary } of scenario.faces) {
      const values = summary.sums.get(metric);
      if (!values?.area) continue;
      min = Math.min(min, values.min);
      max = Math.max(max, values.max);
    }
  }
  return { min, max, palette };
}

export function roofMap(roof: Roof, metric: Metric, step: number, scale: ReturnType<typeof mapScale>) {
  const { face } = roof;
  const stride = Math.max(1, Math.ceil(Math.max(face.nx, face.ny) / 32));
  const columns = Math.ceil(face.nx / stride);
  const rows = Math.ceil(face.ny / stride);
  const weights = new Float64Array(columns * rows);
  const sums = new Float64Array(weights.length);
  const values = face.values[metric];
  for (let i = 0; i < face.areas.length; i++) {
    const value = values?.[i];
    if (!(face.areas[i] > 0) || value === undefined || !Number.isFinite(value)) continue;
    const index = Math.floor((i % face.nx) / stride) + columns * Math.floor(Math.floor(i / face.nx) / stride);
    weights[index] += face.areas[i];
    sums[index] += face.areas[i] * value;
  }
  const block = (face.cellSize ?? step) * stride;
  const tiles = [];
  for (let i = 0; i < weights.length; i++) {
    if (!weights[i]) continue;
    const x = (i % columns) * block;
    const y = Math.floor(i / columns) * block;
    const value = sums[i] / weights[i];
    const colorIndex = scale.max > scale.min
      ? Math.min(palette.length - 1, Math.floor(palette.length * (value - scale.min) / (scale.max - scale.min)))
      : Math.floor(palette.length / 2);
    tiles.push({
      x, y, width: Math.min(block, face.width - x), height: Math.min(block, face.height - y),
      color: palette[Math.max(0, colorIndex)],
    });
  }
  return { tiles, approximate: stride > 1 };
}

export function mapCaption(scale: ReturnType<typeof mapScale>, approximate: boolean): string {
  const sampling = approximate ? ' Display blocks average adjacent cells.' : '';
  return Number.isFinite(scale.min)
    ? `Scale: ${numberText(scale.min)} to ${numberText(scale.max)}. Roof-local axes in metres. White outlines show modules.${sampling}`
    : 'Selected metric unavailable. Outlines show modules.';
}
