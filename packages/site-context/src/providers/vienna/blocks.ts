/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds } from '../../catalog/types.js';
import type { ContextSnapshot, ContextSnapshotFeature } from '../../snapshot-types.js';
import { validateContextSnapshot } from '../../snapshot-validate.js';
import { footprintRings, prismMesh, type FootprintSource, type Prism } from '../footprint-prism.js';
import { VIENNA_BLOCKS_DATASET, VIENNA_BLOCKS_TRIESTE_DATASET, VIENNA_INDEX, VIENNA_NATIVE_BOUNDS, viennaSource } from './catalog.js';
import { toTrieste, toTriesteHeights, viennaHeights, type ViennaHeights } from './heights.js';

const intersects = (a: ContextBounds, b: ContextBounds) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const MAX_SIDE = 1500;
/** The densest square kilometre has about 6,000 parts of about 1 kB. */
const MAX_PARTS = 12_000;
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const CRS_NAME = 'urn:ogc:def:crs:EPSG::31256';
const FOOTPRINTS: FootprintSource = { label: 'Vienna block model', system: 'EPSG:31256', extent: [-30_000, 310_000, 40_000, 375_000] };
const BLOCK_NOTICE = "These buildings are blocks from the City of Vienna's block model. Each part has a flat top at the height of its eaves. Real roof shapes are not shown.";

export interface ViennaBlocksOptions {
  /** [west, south, east, north], EPSG:31256 metres, up to 1.5 km per side. */
  bounds: ContextBounds;
  /** Wiener Null as published (the default), or Trieste heights. */
  heights?: ViennaHeights;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Unexpected Vienna block model response');
  return value as Record<string, unknown>;
}

/** Metres above Wiener Null; the city lies between about -10 m and 390 m. */
function height(value: unknown): number | null {
  return typeof value === 'number' && value > -100 && value < 1000 ? value : null;
}

const id = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : null;

interface Block extends Prism { terrain: number | null }

/** Null for what is no building mass: gateways and telephone boxes come without heights. */
function block(props: Record<string, unknown>, geometry: unknown): Block | null {
  if (props.O_KOTE === null || props.O_KOTE === undefined) return null;
  const top = height(props.O_KOTE);
  const terrain = height(props.HOEHE_DGM);
  // Only a missing underside permits ground contact. Guessing one could fill a passage.
  const bottom = props.U_KOTE === null || props.U_KOTE === undefined
    ? height(props.T_KOTE) ?? terrain
    : height(props.U_KOTE);
  if (top === null || bottom === null || top <= bottom) throw new Error('Vienna block without a usable height');
  return { polygons: footprintRings(geometry, FOOTPRINTS), bottom, top, terrain };
}

function heightAttributes(blocks: Block[], raise = (height: number) => height): ContextSnapshotFeature['attributes'] {
  const terrain = blocks.flatMap(part => part.terrain ?? []);
  return { IfcLite_SiteContextBuilding: {
    HighestEaves: raise(Math.max(...blocks.map(part => part.top))),
    ...(terrain.length ? { TerrainPoint: raise(Math.min(...terrain)) } : {}),
  } };
}

function building(key: string, blocks: Block[]): ContextSnapshotFeature {
  const [x, y] = blocks[0].polygons[0][0][0];
  const base = Math.min(...blocks.map(part => part.bottom));
  return {
    id: `building:wien:${key}`, sourceId: VIENNA_BLOCKS_DATASET.datasetId, sourceObjectId: key, ifcType: 'IfcBuilding', name: key,
    origin: [x, y, base],
    mesh: prismMesh(blocks.map(part => ({ polygons: part.polygons, bottom: part.bottom - base, top: part.top - base })), [x, y], FOOTPRINTS.label),
    attributes: heightAttributes(blocks),
    provenance: { parts: blocks.length },
  };
}

async function getWithRetries(
  client: BudgetedFetcher, url: string, signal: AbortSignal, caller: AbortSignal | undefined, lastStatus: () => number,
): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.get(url);
    } catch (error) {
      caller?.throwIfAborted();
      const status = lastStatus();
      if (attempt < MAX_RETRIES && status >= 500 && status < 600 && !signal.aborted) continue;
      throw new Error("Vienna's block model is not available.", { cause: error });
    }
  }
}

/** The City of Vienna's building blocks, one feature per building. Throws when there are none, or no answer. */
export async function fetchViennaBlocks(options: ViennaBlocksOptions): Promise<ContextSnapshot> {
  const bounds: ContextBounds = [...options.bounds];
  const [w, s, e, n] = bounds;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || e <= w || n <= s || e - w > MAX_SIDE || n - s > MAX_SIDE
    || !intersects(bounds, VIENNA_NATIVE_BOUNDS)) {
    throw new RangeError('The Vienna block model requires an EPSG:31256 extent that meets the city, up to 1.5 km per side');
  }
  const heights = viennaHeights(options.heights);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let status = 0;
  const client = new BudgetedFetcher({
    signal, timeoutMs: TIMEOUT_MS, maxRequests: 1 + MAX_RETRIES, maxBytes: MAX_BYTES,
    fetch: async (url, init) => {
      status = 0;
      const response = await (options.fetch ?? globalThis.fetch)(url, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      status = response.status;
      if (response.ok && !response.body) throw new Error('The Vienna block model requires a streaming response');
      return response;
    },
  });
  const query = new URLSearchParams({
    service: 'WFS', version: '1.0.0', request: 'GetFeature', typeName: 'ogdwien:FMZKBKMOGD',
    outputFormat: 'application/json', srsName: 'EPSG:31256', maxFeatures: String(MAX_PARTS),
    bbox: [...bounds, 'EPSG:31256'].join(','),
    propertyName: 'SHAPE,FMZK_ID,BW_GEB_ID,O_KOTE,U_KOTE,HOEHE_DGM,T_KOTE',
  });
  const bytes = await getWithRetries(client, `${VIENNA_INDEX}?${query}`, signal, options.signal, () => status);
  const data = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) || data.features.length > MAX_PARTS) {
    throw new Error('Unexpected Vienna block model response');
  }
  // An area without buildings is answered without a CRS.
  if (!data.features.length) throw new Error("Vienna's block model has no buildings in this area.");
  if (record(record(data.crs).properties).name !== CRS_NAME) throw new Error('Unexpected Vienna block model CRS');

  const seen = new Set<string>();
  const buildings = new Map<string, Block[]>();
  let invalid = 0;
  for (const item of data.features) {
    try {
      const { properties, geometry } = record(item);
      const props = record(properties);
      const part = id(props.FMZK_ID);
      if (!part || seen.has(part)) throw new Error('Vienna block without an ID of its own');
      seen.add(part);
      const made = block(props, geometry);
      if (!made) continue;
      // Meshed alone first: one part that cannot be drawn must not take its building with it.
      prismMesh([made], made.polygons[0][0][0], FOOTPRINTS.label);
      const owner = id(props.BW_GEB_ID);
      const key = owner ? `building-${owner}` : `part-${part}`;
      const parts = buildings.get(key);
      if (parts) parts.push(made);
      else buildings.set(key, [made]);
    } catch {
      invalid++; // Reported below with its number.
    }
  }
  if (!buildings.size) throw new Error("Vienna's block model has no buildings in this area.");
  const reasons: string[] = [];
  if (data.numberMatched !== data.features.length) reasons.push('The city did not return every building part of the area, or did not confirm the count.');
  if (invalid === 1) reasons.push('1 building part could not be drawn and was left out.');
  else if (invalid) reasons.push(`${invalid} building parts could not be drawn and were left out.`);
  const source = viennaSource(VIENNA_BLOCKS_DATASET, {
    url: `${VIENNA_INDEX}?${query}`, geometry: 'Vertical blocks from the underside or the lowest ground at the edge up to the eaves.',
    changes: 'Parts of one building joined; parts without heights omitted.',
  });
  const snapshot: ContextSnapshot = {
    frame: { crs: 'EPSG:31256', verticalCrs: 'EPSG:8881', origin: [(w + e) / 2, (s + n) / 2, 0], axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: source.id, providerId: source.providerId, datasetId: source.datasetId, release: source.release,
      frame: source.originalFrame, rights: source.rights, provenance: source.provenance,
      operation: { kind: 'identity', description: 'MGI / Austria GK East metres and heights above Wiener Null as supplied.', accuracyMetres: null },
    }],
    layers: [{
      kind: 'buildings', features: [...buildings].map(([key, blocks]) => building(key, blocks)), attribution: source.attribution,
      complete: reasons.length === 0,
      issues: [
        { code: 'vienna-blocks', severity: 'info', message: BLOCK_NOTICE },
        ...reasons.map(message => ({ code: 'vienna-blocks-gap', severity: 'warning' as const, message })),
      ],
      coverage: { status: reasons.length ? 'partial' : 'complete', requestedExtent: bounds, receivedExtent: reasons.length ? null : bounds, reasons },
    }],
  };
  options.signal?.throwIfAborted();
  const result = heights === 'EPSG:5778' ? toTriesteHeights(snapshot, VIENNA_BLOCKS_TRIESTE_DATASET,
    feature => heightAttributes(buildings.get(feature.sourceObjectId) ?? [], toTrieste)) : snapshot;
  validateContextSnapshot(result);
  return result;
}
