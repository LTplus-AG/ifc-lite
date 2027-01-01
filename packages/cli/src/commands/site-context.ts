/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite site-context [model.ifc] --radius M --layers terrain,parcel,buildings --out context.glb
 *
 * Real terrain, the cadastral parcel and neighbouring buildings around a georeferenced Swiss model,
 * as one GLB in a local frame stated in EPSG:2056 / EPSG:5728, plus a JSON
 * summary. Network on by default (rate-limited, cached on disk).
 */

import { localModelPath, readModelInput } from '../model-input.js';
import { guardOutputs } from '../same-file.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSwissGeodata, type FetchLike } from '@ifc-lite/geodata-ch';
import {
  buildSwissContextFromPlan,
  planSwissContextAtSite,
  encodeSiteContextGlb,
  encodeContextSnapshotGlb,
  contextSnapshotFromSiteContext,
  SiteContextFormatError,
  SiteContextCoverageError,
  summarizeSiteContext,
  swisstopoOnlyFetch,
  type BuildingsReader,
  type MapPoint,
  type SiteContextGeodata,
  type SiteContextLayerKind,
} from '@ifc-lite/site-context';
import { extractGeoreferencingOnDemand, georeferenceLengthUnitScale } from '@ifc-lite/parser';
import { loadIfcBytes } from '../loader.js';
import { fatal, printJson } from '../output.js';
import { defaultCacheDir, diskCache, offlineFetch, offlineTilesFetch, tilesDiskCache } from './site-context-cache.js';
import { freezeContextFile, verifyFrozenContextFile } from './site-context-frozen.js';
import { importFootprints } from './site-context-footprints-import.js';
import { planCorridorCommand } from './site-context-corridor.js';
import {
  runCertifyControlsCommand,
  runEarthworksCommand,
  runSolarShadowCommand,
} from './site-context-analysis.js';
import { SITE_CONTEXT_HELP } from './site-context-help.js';
export { SITE_CONTEXT_HELP };
import { replayContextCamera } from './site-context-camera-trace.js';
import { materializeElevation } from './site-context-materialize.js';
import { importCityModel } from './site-context-import.js';
import { inspectContextSnapshot, SiteContextInspectionError } from './site-context-inspect.js';
import { modelFootprint, type ModelFootprint } from './site-context-footprint.js';
import { SiteContextModelError, siteCentreFromModel, type ModelCentre } from './site-context-model.js';

const DEFAULT_RADIUS = 150;
const VALUE_FLAGS = new Set(['--radius', '--layers', '--resolution', '--out', '--centre', '--egrid', '--cache-dir', '--rate', '--subject-egid', '--tile-requests', '--format', '--inspect', '--import-city-model', '--import-footprints', '--massing', '--plan-corridor', '--earthworks', '--out-landxml', '--solar-shadow', '--certify-controls', '--target-crs', '--freeze', '--verify-frozen', '--camera-trace', '--tileset-origin', '--materialize-elevation', '--elevation-service']);
const BOOL_FLAGS = new Set(['--json', '--offline']);

export class SiteContextUsageError extends Error {}

interface Parsed {
  positionals: string[];
  values: Map<string, string>;
  booleans: Set<string>;
}

function parseArgs(args: string[]): Parsed {
  const parsed: Parsed = { positionals: [], values: new Map(), booleans: new Set() };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE_FLAGS.has(a)) {
      const v = args[++i];
      if (v === undefined || v.startsWith('--')) throw new SiteContextUsageError(`${a} needs a value`);
      parsed.values.set(a, v);
    } else if (BOOL_FLAGS.has(a)) parsed.booleans.add(a);
    else if (a.startsWith('--')) throw new SiteContextUsageError(`unknown option ${a}; see \`ifc-lite site-context --help\``);
    else parsed.positionals.push(a);
  }
  return parsed;
}

function number(flag: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) throw new SiteContextUsageError(`${flag} must be a positive number, got "${raw}"`);
  return v;
}

function parseLayers(raw: string | undefined): SiteContextLayerKind[] {
  const layers = (raw ?? 'terrain,parcel').split(',').map((s) => s.trim()).filter(Boolean);
  for (const l of layers) {
    if (l !== 'terrain' && l !== 'parcel' && l !== 'buildings' && l !== 'vegetation') {
      throw new SiteContextUsageError(`unknown layer "${l}"; expected terrain, parcel, buildings or vegetation`);
    }
  }
  return layers as SiteContextLayerKind[];
}

function parseCentre(raw: string): { x: number; y: number } {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2 || !parts.every(Number.isFinite)) throw new SiteContextUsageError(`--centre takes E,N in EPSG:2056, got "${raw}"`);
  return { x: parts[0], y: parts[1] };
}

function assertExclusiveFlags(
  p: Parsed,
  allowedValues: readonly string[],
  usageMsg: string,
  requiredValues: readonly string[] = [],
): void {
  const missingRequired = requiredValues.some((flag) => !p.values.get(flag));
  const extraValue = [...p.values.keys()].some((flag) => !allowedValues.includes(flag));
  const extraBool = [...p.booleans].some((flag) => flag !== '--json');
  if (missingRequired || p.positionals.length > 0 || extraValue || extraBool) {
    throw new SiteContextUsageError(usageMsg);
  }
}

export interface SiteContextDeps {
  /** Injected for tests; default: the Swiss geodata client with the disk cache. */
  geodata?: SiteContextGeodata;
  /** Injected for tests; default: the swisstopo 3D Tiles reader with the disk cache. */
  buildingsReader?: BuildingsReader;
  /**
   * The network fetch underneath, injected for tests; default `globalThis.fetch`. It is
   * always wrapped in the swisstopo host allowlist (no other host, no redirects).
   */
  fetch?: FetchLike;
  /** The geodata client's retry backoff, injected for tests; default a real timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export async function siteContextCommand(args: string[], deps: SiteContextDeps = {}): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(SITE_CONTEXT_HELP + '\n');
    return;
  }
  try {
    await run(args, deps);
  } catch (err) {
    if (err instanceof SiteContextUsageError || err instanceof SiteContextModelError || err instanceof SiteContextCoverageError || err instanceof SiteContextFormatError || err instanceof SiteContextInspectionError) fatal(err.message);
    if (err instanceof RangeError) fatal(err.message);
    throw err;
  }
}

async function run(args: string[], deps: SiteContextDeps): Promise<void> {
  const p = parseArgs(args);
  const format = p.values.get('--format') ?? '1';
  if (format !== '1' && format !== '2') throw new SiteContextUsageError('--format must be 1 or 2');
  const frozen = p.values.get('--freeze');
  const verifyFrozen = p.values.get('--verify-frozen');
  if (frozen !== undefined || verifyFrozen !== undefined) {
    assertExclusiveFlags(
      p,
      frozen !== undefined ? ['--freeze', '--out'] : ['--verify-frozen'],
      '--freeze requires --out NEW_DIRECTORY; --verify-frozen accepts a directory; only --json may accompany either',
      frozen !== undefined ? ['--out'] : [],
    );
    if (frozen !== undefined) await freezeContextFile(frozen, p.values.get('--out')!, p.booleans.has('--json'));
    else await verifyFrozenContextFile(verifyFrozen!, p.booleans.has('--json'));
    return;
  }
  const materialize = p.values.get('--materialize-elevation');
  if (materialize !== undefined) {
    assertExclusiveFlags(
      p,
      ['--materialize-elevation', '--elevation-service', '--out'],
      '--materialize-elevation requires --out NEW_DIRECTORY; only --elevation-service and --json may accompany it',
      ['--out'],
    );
    await materializeElevation(materialize, p.values.get('--out')!, p.values.get('--elevation-service'), p.booleans.has('--json'));
    return;
  }
  if (p.values.has('--elevation-service')) throw new SiteContextUsageError('--elevation-service requires --materialize-elevation');
  const trace = p.values.get('--camera-trace');
  if (trace !== undefined) {
    assertExclusiveFlags(
      p,
      ['--camera-trace', '--tileset-origin', '--out'],
      '--camera-trace requires --tileset-origin ORIGIN and --out report.json; only --json may accompany it',
      ['--tileset-origin', '--out'],
    );
    await replayContextCamera(trace, p.values.get('--out')!, p.values.get('--tileset-origin')!, p.booleans.has('--json'), deps.fetch);
    return;
  }
  if (p.values.has('--tileset-origin')) throw new SiteContextUsageError('--tileset-origin requires --camera-trace');
  const corridor = p.values.get('--plan-corridor');
  if (corridor !== undefined) {
    assertExclusiveFlags(p, ['--plan-corridor', '--out'], '--plan-corridor requires --out plan.json; only --json may accompany it', ['--out']);
    await planCorridorCommand(corridor, p.values.get('--out')!, p.booleans.has('--json'));
    return;
  }
  const earthworks = p.values.get('--earthworks');
  if (earthworks !== undefined) {
    assertExclusiveFlags(p, ['--earthworks', '--out', '--out-landxml'], '--earthworks requires --out report.json; only --out-landxml and --json may accompany it', ['--out']);
    await runEarthworksCommand(earthworks, p.values.get('--out')!, p.values.get('--out-landxml'), p.booleans.has('--json'));
    return;
  }
  if (p.values.has('--out-landxml')) throw new SiteContextUsageError('--out-landxml requires --earthworks');
  const solarShadow = p.values.get('--solar-shadow');
  if (solarShadow !== undefined) {
    assertExclusiveFlags(p, ['--solar-shadow', '--out'], '--solar-shadow requires --out report.json; only --json may accompany it', ['--out']);
    await runSolarShadowCommand(solarShadow, p.values.get('--out')!, p.booleans.has('--json'));
    return;
  }
  const certifyControls = p.values.get('--certify-controls');
  if (certifyControls !== undefined) {
    assertExclusiveFlags(p, ['--certify-controls', '--out'], '--certify-controls requires --out receipt.json; only --json may accompany it', ['--out']);
    await runCertifyControlsCommand(certifyControls, p.values.get('--out')!, p.booleans.has('--json'));
    return;
  }
  const footprints = p.values.get('--import-footprints');
  if (footprints !== undefined) {
    const massing = p.values.get('--massing') ?? 'planar';
    if (massing !== 'planar' && massing !== 'source-heights' && massing !== 'estimated') throw new SiteContextUsageError('--massing must be planar, source-heights or estimated');
    assertExclusiveFlags(
      p,
      ['--import-footprints', '--target-crs', '--massing', '--out'],
      '--import-footprints requires --target-crs EPSG:N and --out context.glb; only --massing and --json may accompany it',
      ['--out', '--target-crs'],
    );
    await importFootprints(footprints, p.values.get('--target-crs')!, p.values.get('--out')!, p.booleans.has('--json'), massing);
    return;
  }
  if (p.values.has('--massing')) throw new SiteContextUsageError('--massing requires --import-footprints');
  if (p.values.has('--target-crs')) throw new SiteContextUsageError('--target-crs requires --import-footprints');
  const cityModel = p.values.get('--import-city-model');
  if (cityModel !== undefined) {
    assertExclusiveFlags(p, ['--import-city-model', '--out'], '--import-city-model requires a local source and --out context.glb; only --json may accompany it', ['--out']);
    await importCityModel(cityModel, p.values.get('--out')!, p.booleans.has('--json'));
    return;
  }
  const inspect = p.values.get('--inspect');
  if (inspect !== undefined) {
    assertExclusiveFlags(p, ['--inspect'], '--inspect accepts only a GLB path and optional --json; generation options and model files conflict');
    await inspectContextSnapshot(inspect, p.booleans.has('--json'));
    return;
  }
  const out = p.values.get('--out');
  if (!out) throw new SiteContextUsageError('site-context writes a GLB: pass --out context.glb');
  if (p.positionals.length > 1) throw new SiteContextUsageError('site-context takes at most one model file');
  const file = p.positionals[0];
  guardOutputs([localModelPath(file)], { '--out': out });
  const centreArg = p.values.get('--centre');
  const egrid = p.values.get('--egrid')?.trim().toUpperCase();
  if ([file, centreArg, egrid].filter(Boolean).length !== 1) {
    throw new SiteContextUsageError('give exactly one of: a model file, --centre E,N, or --egrid CH...');
  }
  const radius = number('--radius', p.values.get('--radius'), DEFAULT_RADIUS);
  const rawRes = p.values.get('--resolution');
  const resolution = rawRes === undefined || rawRes === 'auto' ? 'auto' : number('--resolution', rawRes, 0);
  const layers = parseLayers(p.values.get('--layers'));
  const offline = p.booleans.has('--offline');
  const cacheDir = p.values.get('--cache-dir') ?? defaultCacheDir();
  const cache = diskCache(cacheDir);
  // Every request goes through the swisstopo allowlist: no CLI argument names a URL, and a
  // URL from a response (a STAC asset, a tileset's content URI, a redirect) cannot leave it.
  const network = swisstopoOnlyFetch(deps.fetch);
  const geodata = deps.geodata ?? createSwissGeodata({
    cache,
    requestsPerSecond: number('--rate', p.values.get('--rate'), 5),
    ...(offline ? { fetch: offlineFetch, maxRetries: 0 } : { fetch: network }),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  const requestsBefore = geodata.requestCount ?? 0;
  const started = Date.now();
  const tilesCache = tilesDiskCache(join(cacheDir, 'tiles3d'));
  const subjectEgid = p.values.get('--subject-egid')?.trim();
  if (subjectEgid !== undefined && !/^\d+$/.test(subjectEgid)) throw new SiteContextUsageError(`--subject-egid takes a numeric EGID, got "${subjectEgid}"`);
  const tileRequests = p.values.has('--tile-requests') ? number('--tile-requests', p.values.get('--tile-requests'), 64) : undefined;

  let model: ModelCentre | null = null;
  let centre: { x: number; y: number };
  let centreSource: 'model' | '--centre' | '--egrid';
  let footprint: ModelFootprint | null = null;
  if (file) {
    const input = await readModelInput(file);
    const store = await loadIfcBytes(input.bytes, input.label);
    model = await siteCentreFromModel(store);
    centre = model.centre;
    centreSource = 'model';
    if (layers.includes('buildings')) {
      footprint = await modelFootprint(input.bytes, model, georeferenceLengthUnitScale(extractGeoreferencingOnDemand(store), store.lengthUnitScale ?? 1));
      if (!footprint) model.warnings.push('the model gives no footprint (no placed element, or a corner that could not be converted) to find its own building by');
      else model.warnings.push(...footprint.warnings);
    }
  } else if (centreArg) {
    centre = parseCentre(centreArg);
    centreSource = '--centre';
  } else {
    const parcel = await geodata.parcelById(egrid!);
    if (!parcel) throw new SiteContextUsageError(`no parcel with EGRID ${egrid}`);
    const ring = parcel.geometry.type === 'Polygon' ? parcel.geometry.coordinates[0] : parcel.geometry.coordinates[0][0];
    const xs = ring.map((q) => q[0]);
    const ys = ring.map((q) => q[1]);
    centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    centreSource = '--egrid';
  }

  const plan = await planSwissContextAtSite(centre, radius, layers);
  const doc = await buildSwissContextFromPlan(plan, {
    centre,
    radius,
    layers,
    resolution,
    subject: subjectOf(egrid, subjectEgid, footprint?.ring),
    geodata,
    buildings: {
      reader: deps.buildingsReader,
      cache: tilesCache,
      fetch: offline ? offlineTilesFetch : network,
      maxRequests: tileRequests,
    },
    onProgress: p.booleans.has('--json') ? undefined : (e) => process.stderr.write(`  ${e.message}\n`),
  });
  const glb = format === '1' ? encodeSiteContextGlb(doc) : await encodeContextSnapshotGlb(contextSnapshotFromSiteContext(doc));
  await writeFile(out, glb);
  const summary = summarizeSiteContext(doc);
  const terrainProv = doc.layers.find((l) => l.kind === 'terrain')?.features[0]?.provenance;
  const report = {
    ...(file ? { file } : {}),
    output: out,
    ...(format === '2' ? { formatVersion: 2, viewerSupported: true } : {}),
    bytes: glb.byteLength,
    centre: { ...centre, source: centreSource },
    radius,
    resolution: terrainProv?.resolution ?? resolution,
    ...(model ? { model: { crs: model.crs, mapUnitToMetres: model.mapUnitToMetres, mapUnitSource: model.mapUnitSource, verticalDatum: model.verticalDatum, rotationDegrees: model.rotationDegrees, rotationApplied: false } } : {}),
    crs: summary.crs,
    verticalCrs: summary.verticalCrs,
    origin: summary.origin,
    originHeight: summary.originHeight ?? null,
    requests: (geodata.requestCount ?? 0) - requestsBefore + (summary.buildings?.requests ?? 0),
    cache: { dir: cacheDir, hits: cache.hits + tilesCache.hits, writes: cache.writes + tilesCache.writes, offline },
    seconds: Math.round((Date.now() - started) / 100) / 10,
    layers: summary.layers.map(({ attribution, ...l }) => ({ ...l, attribution: attribution.map((a) => a.text) })),
    parcels: summary.parcels,
    ...(summary.buildings
      ? {
          buildings: {
            ...summary.buildings,
            subjectFootprint: footprint
              ? {
                  source: 'plan bounding rectangle of the model element placements (LOD0 boxes), map conversion applied',
                  elements: footprint.elements,
                  shapedElements: footprint.shapedElements,
                  ring: footprint.ring,
                }
              : null,
            issues: summary.layers.find((l) => l.kind === 'buildings')!.issues,
          },
        }
      : {}),
    attribution: [...new Set(summary.layers.flatMap((l) => l.attribution.map((a) => a.text)))],
    warnings: model?.warnings ?? [],
  };
  if (p.booleans.has('--json')) {
    printJson(report);
    return;
  }
  const lines = [
    `site-context: wrote ${out} (${glb.byteLength} bytes, ${report.requests} requests)`,
    ...(format === '2' ? ['  schema 2 snapshot; viewer import supports schema 1 only; migrated source rights remain unknown'] : []),
    `  origin ${doc.origin.join(', ')}  (EPSG:2056 / EPSG:5728, x east, y north, z up)`,
    ...(doc.originHeight?.terrainHeight === null ? [`  H0 is 0 as a frame offset, not a terrain height: ${doc.originHeight.reason ?? 'no terrain height'}`] : []),
    ...(model ? [`  centre from the model: ${model.crs.name} (${model.crs.matched}); its rotation is not applied`] : []),
    ...report.layers.map((l) => `  ${l.kind}: ${l.features} features, ${l.triangles} triangles${l.complete ? '' : ' (INCOMPLETE)'}`),
    ...summary.parcels.map((q) => `  parcel ${q.number ?? '?'} ${q.egrid}${q.oerebExtractUrl ? `  ÖREB ${q.oerebExtractUrl}` : ''}`),
    ...(summary.buildings
      ? [
          `  buildings: ${summary.buildings.count} (${summary.buildings.withEgid} with EGID), ${summary.buildings.requests ?? 0} tile requests, ${summary.buildings.bytes ?? 0} bytes` +
            `; subject ${summary.buildings.subject ? summary.buildings.subject.ids.join(', ') : 'not marked'}`,
        ]
      : []),
    ...report.warnings.map((w) => `  warning: ${w}`),
    ...summary.layers.flatMap((l) => l.issues.map((i) => `  ${l.kind} ${i.severity}: ${i.message}`)),
    `  attribution: ${report.attribution.join('; ')}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

function subjectOf(egrid: string | undefined, egid: string | undefined, ring: MapPoint[] | undefined) {
  if (!egrid && !egid && !ring) return undefined;
  return { ...(egrid ? { egrid } : {}), ...(egid ? { egid } : {}), ...(ring ? { footprint: [ring] } : {}) };
}
