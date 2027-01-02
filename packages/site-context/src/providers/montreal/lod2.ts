/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { contextSnapshotFromCityModel, decoderIssues, type CityModelData, type CityModelSource } from '../../city-model.js';
import { FEATURE_METADATA_WORK_LIMIT, jsonObject, spend } from '../../snapshot-validation-data.js';
import { validateContextSnapshot } from '../../snapshot-validate.js';
import {
  MONTREAL_CRS,
  MONTREAL_LOD2_ARCHIVES,
  MONTREAL_LOD2_CATALOG_URL,
  MONTREAL_LOD2_DATASET,
  MONTREAL_VERTICAL_CRS,
  montrealSource,
  type MontrealArchiveEntry,
} from './catalog.js';
import { cropMontrealGmlText, probeMontrealHeaderEnvelope } from './gml-crop.js';
import {
  coverage,
  intersectsBounds,
  MontrealDatumError,
  montrealError,
  montrealRequest,
  type MontrealAreaOptions,
} from './request.js';
import { inflateLocalEntryPrefix, parseZipCentralDirectory } from './zip.js';

const MAX_ARCHIVES = 3;
const MAX_INNER_TILES = 6;
const TAIL_BYTES = 64 * 1024;
const ENVELOPE_PROBE_BYTES = 64 * 1024;
const MAX_TILE_RANGE_BYTES = 4 * 1024 * 1024;
const MAX_TRANSFER = 32 * 1024 * 1024;
const MAX_INNER_ZIP_BYTES = 6 * 1024 * 1024;
const MAX_EXPANDED_GML = 32 * 1024 * 1024;
const MAX_OUTPUT = 32 * 1024 * 1024;
const PAGE_BYTES = 2 * 1024 * 1024;
const MAX_OBJECTS = 3000;
const MAX_REMARKS = 1000;

export interface MontrealLod2Result {
  pages: Uint8Array[];
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; archives: number; tiles: number; buildings: number };
}

async function unpackEntryGml(
  slice: Uint8Array,
  outerCompressedSize: number,
  maxInner: number,
  maxGml: number,
  signal: AbortSignal,
): Promise<{ gmlBytes: Uint8Array; tileName: string } | null> {
  const outer = await inflateLocalEntryPrefix(slice, maxInner, signal, outerCompressedSize);
  if (outer.name.toLowerCase().endsWith('.zip')) {
    const inner = await inflateLocalEntryPrefix(outer.data, maxGml, signal);
    if (!inner.name.toLowerCase().endsWith('.gml')) {
      throw new Error(`unexpected inner entry "${inner.name}" in ${outer.name}`);
    }
    return { gmlBytes: inner.data, tileName: inner.name };
  }
  if (outer.name.toLowerCase().endsWith('.gml')) {
    return { gmlBytes: outer.data, tileName: outer.name };
  }
  return null;
}

function compareNum(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Exact axis-aligned slab check confirming `bounds` lies within the union of `envelopes`. */
function boundsCoveredBy(bounds: ContextBounds, envelopes: readonly ContextBounds[]): boolean {
  const [bw, bs, be, bn] = bounds;
  const clipped: ContextBounds[] = [];
  const xs = [bw, be];
  for (const [w, s, e, n] of envelopes) {
    const cw = w > bw ? w : bw;
    const cs = s > bs ? s : bs;
    const ce = e < be ? e : be;
    const cn = n < bn ? n : bn;
    if (cw < ce && cs < cn) {
      clipped.push([cw, cs, ce, cn]);
      xs.push(cw, ce);
    }
  }
  if (!clipped.length) return false;
  xs.sort(compareNum);
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i], x1 = xs[i + 1];
    if (x1 <= x0) continue;
    const ys: Array<[number, number]> = [];
    for (const [cw, cs, ce, cn] of clipped) {
      if (cw <= x0 && ce >= x1) ys.push([cs, cn]);
    }
    if (!ys.length) return false;
    ys.sort((a, b) => compareNum(a[0], b[0]));
    let covered = bs;
    for (const [ys0, ye0] of ys) {
      if (ys0 > covered) return false;
      if (ye0 > covered) covered = ye0;
    }
    if (covered < bn) return false;
  }
  return true;
}

/**
 * Fetch and crop Montréal 2020 CityGML 2.0 LoD2 buildings via two-stage bounded HTTP Range requests:
 * a 64 KiB envelope probe skips non-intersecting inner tiles before downloading the full tile range.
 * Preserves pitched RoofSurface, WallSurface and GroundSurface polygons in EPSG:2950 / CGVD28 (EPSG:5713).
 */
export async function fetchMontrealLod2(options: MontrealAreaOptions): Promise<MontrealLod2Result> {
  const { bounds, signal, client, checkTime } = montrealRequest(
    options,
    MAX_ARCHIVES * (2 + MAX_INNER_TILES * 2),
    MAX_TRANSFER,
    'no-cache',
  );
  const matching: MontrealArchiveEntry[] = MONTREAL_LOD2_ARCHIVES.filter(entry => intersectsBounds(entry.bounds, bounds));
  const candidates = matching.slice(0, MAX_ARCHIVES);
  const reasons: string[] = [];
  if (!matching.length) {
    reasons.push('Montréal LoD2 catalogue has no 2020 GML archive covering this area.');
  } else if (matching.length > MAX_ARCHIVES) {
    reasons.push(`Montréal LoD2 selection capped at ${MAX_ARCHIVES} archives; ${matching.length - MAX_ARCHIVES} additional archive(s) omitted.`);
  }
  const pages: Uint8Array[] = [];
  const coveredEnvelopes: ContextBounds[] = [];
  const ids = new Set<string>();
  const usedArchives: string[] = [];
  const usedTiles: string[] = [];
  let outputBytes = 0;
  const encode = new TextEncoder();
  const decode = new TextDecoder('utf-8');

  for (const archive of candidates) {
    if (client.exhausted()) {
      reasons.push(`Montréal LoD2 archive ${archive.id} omitted: transfer budget exhausted.`);
      continue;
    }
    try {
      const tail = await client.getTail(archive.url, TAIL_BYTES);
      const entries = parseZipCentralDirectory(tail.bytes, tail.start);
      const matchingEntries = entries.filter(entry =>
        entry.name.toLowerCase().endsWith('.zip') || entry.name.toLowerCase().endsWith('.gml'));
      const targets = matchingEntries.slice(0, MAX_INNER_TILES);
      if (!targets.length) throw new Error('archive contains no GML or nested tile ZIP entry');
      if (matchingEntries.length > MAX_INNER_TILES) {
        reasons.push(`Montréal LoD2 archive ${archive.id} capped at ${MAX_INNER_TILES} tiles; ${matchingEntries.length - MAX_INNER_TILES} additional tile(s) omitted.`);
      }
      let archiveUsed = false;
      for (const entry of targets) {
        checkTime();
        if (client.exhausted()) {
          reasons.push(`Montréal LoD2 tile ${entry.name} omitted: transfer budget exhausted.`);
          break;
        }
        const entryEnd = entry.compressedSize > 0
          ? Math.min(tail.totalSize - 1, entry.localHeaderOffset + 30 + entry.name.length + 512 + entry.compressedSize)
          : tail.totalSize - 1;
        const maxRangeEnd = Math.min(entryEnd, entry.localHeaderOffset + MAX_TILE_RANGE_BYTES - 1);
        const probeEnd = Math.min(maxRangeEnd, entry.localHeaderOffset + ENVELOPE_PROBE_BYTES - 1);
        const isFullEntry = probeEnd >= maxRangeEnd;
        const { bytes: probeSlice } = await client.getRange(archive.url, entry.localHeaderOffset, probeEnd);

        let unpacked: { gmlBytes: Uint8Array; tileName: string } | null = null;
        let hasFullClose = false;
        let skipTile = false;
        try {
          unpacked = await unpackEntryGml(
            probeSlice,
            entry.compressedSize,
            isFullEntry ? MAX_INNER_ZIP_BYTES : 512 * 1024,
            isFullEntry ? MAX_EXPANDED_GML : 2 * 1024 * 1024,
            signal,
          );
          if (unpacked) {
            const probeText = decode.decode(unpacked.gmlBytes);
            const probe = probeMontrealHeaderEnvelope(probeText);
            if (probe.envelope && !intersectsBounds(probe.envelope, bounds)) skipTile = true;
            hasFullClose = /<\/(?:core:)?CityModel>/.test(probeText);
          }
        } catch (error) {
          if (error instanceof MontrealDatumError || isFullEntry) throw error;
          // 64 KiB probe was too short to unpack the inner header; fall through to the full bounded slice.
          unpacked = null;
        }
        if (skipTile) continue;

        let probeTruncated = false;
        if (!hasFullClose && !isFullEntry) {
          if (client.exhausted()) {
            if (unpacked) {
              reasons.push(`Montréal LoD2 tile ${unpacked.tileName} truncated at transfer budget; partial sample retained.`);
              probeTruncated = true;
            } else {
              reasons.push(`Montréal LoD2 tile ${entry.name} omitted: transfer budget exhausted.`);
            }
          } else {
            const { bytes: restSlice } = await client.getRange(archive.url, probeEnd + 1, maxRangeEnd);
            const fullSlice = new Uint8Array(probeSlice.length + restSlice.length);
            fullSlice.set(probeSlice, 0);
            fullSlice.set(restSlice, probeSlice.length);
            unpacked = await unpackEntryGml(fullSlice, entry.compressedSize, MAX_INNER_ZIP_BYTES, MAX_EXPANDED_GML, signal);
          }
        }
        if (!unpacked) continue;

        const cropped = cropMontrealGmlText(decode.decode(unpacked.gmlBytes), bounds, checkTime);
        if (cropped.skippedByEnvelope) continue;
        if (cropped.envelope) coveredEnvelopes.push(cropped.envelope);
        if (!cropped.reachedEnd && !probeTruncated) {
          reasons.push(`Montréal LoD2 tile ${unpacked.tileName} truncated at transfer budget; partial sample retained.`);
        }
        if (cropped.omittedBuildings > 0) {
          reasons.push(`Montréal LoD2 omitted ${cropped.omittedBuildings} invalid or out-of-range building(s) in tile ${unpacked.tileName}.`);
        }
        if (cropped.members.length) {
          let tileUsed = false;
          const prefix = encode.encode(cropped.header);
          const suffix = encode.encode(cropped.closeTag);
          let parts: Uint8Array[] = [prefix];
          let length = prefix.length + suffix.length;
          const flush = () => {
            if (parts.length === 1) return;
            const page = new Uint8Array(length);
            let offset = 0;
            for (const part of parts) {
              page.set(part, offset);
              offset += part.length;
            }
            page.set(suffix, offset);
            pages.push(page);
            if (!archiveUsed) {
              archiveUsed = true;
              usedArchives.push(archive.id);
            }
            if (!tileUsed) {
              tileUsed = true;
              usedTiles.push(unpacked.tileName);
            }
            outputBytes += length;
            parts = [prefix];
            length = prefix.length + suffix.length;
          };
          for (const member of cropped.members) {
            if (ids.has(member.id)) continue;
            const encoded = encode.encode(member.xml);
            if (length + encoded.length > PAGE_BYTES) flush();
            if (outputBytes + length + encoded.length > MAX_OUTPUT || ids.size >= MAX_OBJECTS) {
              flush();
              throw new RangeError('Montréal LoD2 output budget exhausted');
            }
            ids.add(member.id);
            length += encoded.length;
            parts.push(encoded);
          }
          flush();
        }
      }
    } catch (error) {
      checkTime();
      if (error instanceof MontrealDatumError) throw error;
      reasons.push(`Montréal LoD2 archive ${archive.id} omitted: ${montrealError(error)}`);
    }
  }

  checkTime();
  if (matching.length > 0 && !boundsCoveredBy(bounds, coveredEnvelopes)) {
    reasons.push('Montréal LoD2 tiles do not cover the full requested extent.');
  }
  return {
    pages,
    source: montrealSource(MONTREAL_LOD2_DATASET, 'CityGML', {
      catalogue: MONTREAL_LOD2_CATALOG_URL,
      archives: usedArchives,
      tiles: usedTiles,
      verticalDatum: 'CGVD28',
      changes: 'AOI-filtered CityGML 2.0 building members; appearance texture blocks omitted.',
    }),
    coverage: coverage(bounds, reasons, reasons.length ? null : bounds),
    usage: {
      requests: client.requests,
      bytes: client.bytes,
      archives: usedArchives.length,
      tiles: usedTiles.length,
      buildings: ids.size,
    },
  };
}

/**
 * Assemble a canonical ContextSnapshot from cropped Montréal LoD2 CityGML 2.0 pages using the
 * shared Rust CityGML parser. Verifies NAD83(CSRS) MTM 8 (EPSG:2950) and CGVD28 (EPSG:5713).
 */
export async function montrealLod2Snapshot(
  result: MontrealLod2Result,
  parseCityGml: (bytes: Uint8Array) => CityModelData,
) {
  const { originalFrame } = result.source;
  if (originalFrame?.crs !== MONTREAL_CRS || originalFrame.verticalCrs !== MONTREAL_VERTICAL_CRS) {
    throw new Error('Montréal LoD2 source frame mismatch: expected EPSG:2950 / EPSG:5713 (CGVD28)');
  }
  const horizontalSource = { ...result.source, originalFrame: { ...originalFrame, verticalCrs: null } };
  const metadata = { referenceSystem: MONTREAL_CRS, verticalDatum: 'CGVD28' };
  const snapshot = await contextSnapshotFromCityModel(
    { version: '2.0', metadata, complete: true, diagnostics: [], features: [] },
    horizontalSource,
  );
  snapshot.frame.verticalCrs = originalFrame.verticalCrs;
  snapshot.sources[0].frame = originalFrame;

  const layer: typeof snapshot.layers[number] = {
    kind: 'buildings',
    features: [],
    attribution: result.source.attribution ?? [],
    issues: [],
    complete: true,
    coverage: result.coverage,
  };
  snapshot.layers.push(layer);
  const reasons = [...result.coverage.reasons];
  const decodedIds = new Set<string>();
  const diagnostics: CityModelData['diagnostics'][] = [];
  let scalars = 0;
  let metadataRemaining = 1_750_000;

  for (const [index, page] of result.pages.entries()) {
    try {
      const decoded = parseCityGml(page);
      if (decoded.metadata.referenceSystem !== MONTREAL_CRS) {
        throw new Error(`decoded CRS mismatch: got ${String(decoded.metadata.referenceSystem)}`);
      }
      let pageScalars = 0;
      for (const feature of decoded.features) {
        if (decodedIds.has(feature.id)) throw new Error(`repeated CityGML feature ${feature.id}`);
        pageScalars += feature.mesh.positions.length + feature.mesh.normals.length
          + (feature.mesh.uvs?.length ?? 0) + feature.mesh.indices.length;
      }
      if (scalars + pageScalars > 8 * 1024 * 1024 || layer.features.length + decoded.features.length > 10_000) {
        reasons.push('Montréal LoD2 decoded mesh budget reached.');
        break;
      }
      const imported = await contextSnapshotFromCityModel(
        { ...decoded, metadata, diagnostics: [] },
        horizontalSource,
      );
      const { features, issues } = imported.layers.find(entry => entry.kind === 'buildings') ?? { features: [], issues: [] };
      const budget = {
        remaining: metadataRemaining + FEATURE_METADATA_WORK_LIMIT * features.length,
        of: 'Montréal building metadata (attributes and provenance)',
      };
      for (const [i, feature] of features.entries()) {
        feature.provenance = {
          format: 'CityGML',
          version: decoded.version,
          surfaceCount: decoded.features[i].mesh.parts.length,
        };
        spend(budget, 1);
        jsonObject(feature.attributes, 'Montréal building attributes', budget);
        jsonObject(feature.provenance, 'Montréal building provenance', budget);
      }
      metadataRemaining = budget.remaining;
      scalars += pageScalars;
      for (const feature of features) {
        decodedIds.add(feature.id);
        layer.features.push(feature);
      }
      layer.issues.push(...issues);
      diagnostics.push(decoded.diagnostics);
      if (!decoded.complete) {
        reasons.push(`Montréal LoD2 decoder ${features.length ? 'omitted geometry' : 'read no building'} in page ${index + 1}.`);
      }
    } catch (error) {
      reasons.push(`Montréal LoD2 page ${index + 1} omitted: ${montrealError(error)}`);
    }
  }

  const origin = layer.features.find(feature => feature.mesh)?.origin;
  if (origin) snapshot.frame.origin = [...origin];
  else if (result.coverage.requestedExtent) {
    const [w, s, e, n] = result.coverage.requestedExtent;
    snapshot.frame.origin = [(w + e) / 2, (s + n) / 2, 0];
  }
  layer.issues.push(...decoderIssues(diagnostics.flat(), MAX_REMARKS));
  layer.issues.push(...reasons.map(message => ({ code: 'montreal-lod2-gap', severity: 'warning' as const, message })));
  layer.complete = reasons.length === 0 && result.coverage.status === 'complete';
  layer.coverage = reasons.length
    ? { ...result.coverage, status: 'partial', receivedExtent: null, reasons }
    : result.coverage;
  validateContextSnapshot(snapshot);
  return snapshot;
}
