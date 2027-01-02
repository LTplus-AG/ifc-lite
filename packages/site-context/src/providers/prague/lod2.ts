/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { contextSnapshotFromCityModel, decoderIssues, type CityModelData, type CityModelSource } from '../../city-model.js';
import { FEATURE_METADATA_WORK_LIMIT, jsonObject, spend } from '../../snapshot-validation-data.js';
import { validateContextSnapshot } from '../../snapshot-validate.js';
import {
  parseIprMetadataCatalog,
  PRAGUE_CRS,
  PRAGUE_LOD2_CATALOG_URL,
  PRAGUE_LOD2_DATASET,
  PRAGUE_LOD2_METADATA_URL,
  PRAGUE_NATIVE_BOUNDS,
  PRAGUE_VERTICAL_CRS,
  pragueSource,
  sm5SheetsForBounds,
} from './catalog.js';
import { streamCropPragueGml, type MemberOmissions } from './gml-crop.js';
import {
  coverage,
  isDeadlineTimeout,
  PRAGUE_MAX_OBJECTS,
  PRAGUE_MAX_OUTPUT,
  pragueError,
  pragueRequest,
  type PragueAreaOptions,
} from './request.js';

const MAX_SHEETS = 4;
const HALO = 150;
const MAX_METADATA_BYTES = 1024 * 1024;
/** Sized for the largest verified IPR Praha CityGML 2.0 sheet (182.03 MB uncompressed XML). */
const MAX_SHEET_BYTES = 192 * 1024 * 1024;
const MAX_TRANSFER = 256 * 1024 * 1024;
const PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REMARKS = 1000;

export interface PragueLod2Result {
  pages: Uint8Array[];
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; sheets: number; buildings: number };
}

function haloBounds(bounds: ContextBounds): ContextBounds {
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
  return [
    Math.max(minX, w - HALO),
    Math.max(minY, s - HALO),
    Math.min(maxX, e + HALO),
    Math.min(maxY, n + HALO),
  ];
}

function appendOmissionReasons(reasons: string[], sheetName: string, omissions: MemberOmissions): void {
  if (omissions.nonBuilding > 0) {
    reasons.push(`Prague LoD2 skipped ${omissions.nonBuilding} non-building city object(s) in sheet ${sheetName}.`);
  }
  if (omissions.markup > 0) {
    reasons.push(`Prague LoD2 omitted ${omissions.markup} member(s) with comments or processing instructions in sheet ${sheetName}.`);
  }
  if (omissions.oversized > 0) {
    reasons.push(`Prague LoD2 omitted ${omissions.oversized} oversized member(s) (>2 MiB) in sheet ${sheetName}.`);
  }
  if (omissions.invalidGeometry > 0) {
    reasons.push(`Prague LoD2 omitted ${omissions.invalidGeometry} building(s) with invalid or out-of-range coordinates in sheet ${sheetName}.`);
  }
  for (const detail of omissions.unexpectedErrors) {
    reasons.push(`Prague LoD2 omitted a member in sheet ${sheetName}: ${detail}`);
  }
}

/**
 * Fetch and stream-crop IPR Praha CityGML 2.0 3D building sheets (`BD3_<SM5>`).
 * Resolves intersecting SM5 1:5000 sheets (including a 150 m halo matching Berlin) via the live
 * ISO-19139 `metadata.xml` catalog, scales deadline to declared bytes, preserves already-collected
 * pages on deadline timeout or output/object cap, and normalizes `ISO-8859-1` / `srsName="unknown"`
 * to canonical UTF-8 / `EPSG:5514`.
 */
export async function fetchPragueLod2(options: PragueAreaOptions): Promise<PragueLod2Result> {
  const {
    bounds,
    callerSignal,
    client,
    checkTime,
    scaleDeadlineForBytes,
    dispose,
  } = pragueRequest(options, 1 + MAX_SHEETS, MAX_TRANSFER, 'no-cache');
  const metadataUrl = options.metadataUrl ?? PRAGUE_LOD2_METADATA_URL;
  const coreSheets = sm5SheetsForBounds(bounds);
  const coreSheetSet = new Set(coreSheets);
  const haloSheets = sm5SheetsForBounds(haloBounds(bounds));
  const reasons: string[] = [];
  const pages: Uint8Array[] = [];
  const ids = new Set<string>();
  const usedSheets: string[] = [];
  let outputBytes = 0;
  const encode = new TextEncoder();

  try {
    let catalog: ReturnType<typeof parseIprMetadataCatalog>;
    try {
      const rawMeta = await client.getBytes(metadataUrl, MAX_METADATA_BYTES, 'metadata');
      catalog = parseIprMetadataCatalog(new TextDecoder('utf-8', { fatal: true }).decode(rawMeta), 'buildings');
    } catch (error) {
      callerSignal?.throwIfAborted();
      reasons.push(isDeadlineTimeout(error, callerSignal)
        ? 'Prague LoD2 catalogue timed out before sheet selection.'
        : `Prague LoD2 catalogue unavailable: ${pragueError(error)}`);
      return {
        pages,
        source: pragueSource(PRAGUE_LOD2_DATASET, 'CityGML', {
          catalogue: PRAGUE_LOD2_CATALOG_URL,
          sheets: usedSheets,
          verticalDatum: 'Bpv (EPSG:8357, statutory/portal-declared)',
          changes: 'AOI-filtered CityGML 2.0 building members.',
        }),
        coverage: coverage(bounds, reasons, null),
        usage: { requests: client.requests, bytes: client.bytes, sheets: 0, buildings: 0 },
      };
    }

    // Process core sheets before halo-only neighbors so a large halo sheet cannot starve the core AOI.
    const coreMatched = coreSheets
      .map(sheet => catalog.get(sheet))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
    const haloOnlyMatched = haloSheets
      .filter(sheet => !coreSheetSet.has(sheet))
      .map(sheet => catalog.get(sheet))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
    const matching = [...coreMatched, ...haloOnlyMatched];
    const candidates = matching.slice(0, MAX_SHEETS);

    if (!matching.length) {
      reasons.push('Prague LoD2 catalogue has no 3D building sheet covering this area.');
    } else {
      const missingCore = coreSheets.filter(sheet => !catalog.has(sheet));
      if (missingCore.length) {
        reasons.push(`Prague LoD2 catalogue omits sheet(s) ${missingCore.join(', ')}.`);
      }
      if (matching.length > MAX_SHEETS) {
        reasons.push(`Prague LoD2 selection capped at ${MAX_SHEETS} sheets; ${matching.length - MAX_SHEETS} additional sheet(s) omitted.`);
      }
    }

    const plannedBytes = candidates.reduce((sum, entry) => sum + (entry.declaredBytes ?? 0), 0);
    scaleDeadlineForBytes(plannedBytes);

    for (const sheet of candidates) {
      try {
        checkTime();
      } catch (error) {
        callerSignal?.throwIfAborted();
        if (isDeadlineTimeout(error, callerSignal)) {
          reasons.push(`Prague LoD2 timed out before fetching sheet ${sheet.name}; ${pages.length ? 'earlier pages retained' : 'sheet omitted'}.`);
          break;
        }
        throw error;
      }
      if (client.exhausted()) {
        reasons.push(`Prague LoD2 sheet ${sheet.name} omitted: transfer budget exhausted.`);
        continue;
      }
      if (sheet.declaredBytes !== null && (sheet.declaredBytes > MAX_SHEET_BYTES || sheet.declaredBytes > client.remainingBytes())) {
        reasons.push(`Prague LoD2 sheet ${sheet.name} omitted: declared size exceeds transfer budget.`);
        continue;
      }
      try {
        const stream = await client.openStream(sheet.url, MAX_SHEET_BYTES, 'data');
        const cropped = await streamCropPragueGml(stream, bounds, checkTime, {
          remainingOutputChars: Math.max(0, PRAGUE_MAX_OUTPUT - outputBytes),
          remainingObjects: Math.max(0, PRAGUE_MAX_OBJECTS - ids.size),
          callerSignal,
        });
        if (cropped.skippedByEnvelope) {
          if (coreSheetSet.has(sheet.sheet)) {
            reasons.push(`Prague LoD2 sheet ${sheet.name} skipped: declared CityModel envelope lies outside requested bounds.`);
          }
          continue;
        }
        appendOmissionReasons(reasons, sheet.name, cropped.omissions);
        let sheetTruncated = cropped.budgetTruncated;
        if (!cropped.reachedEnd && !sheetTruncated && !cropped.timedOut) {
          reasons.push(`Prague LoD2 sheet ${sheet.name} ended before CityModel close tag; partial sample retained.`);
        }
        let addedFromSheet = 0;
        if (cropped.members.length) {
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
            outputBytes += length;
            parts = [prefix];
            length = prefix.length + suffix.length;
          };
          for (const member of cropped.members) {
            if (ids.has(member.id)) continue;
            const encoded = encode.encode(member.xml);
            if (parts.length > 1 && length + encoded.length > PAGE_BYTES) flush();
            if (outputBytes + length + encoded.length > PRAGUE_MAX_OUTPUT || ids.size >= PRAGUE_MAX_OBJECTS) {
              sheetTruncated = true;
              break;
            }
            ids.add(member.id);
            addedFromSheet += 1;
            length += encoded.length;
            parts.push(encoded);
          }
          flush();
          if (addedFromSheet > 0) usedSheets.push(sheet.name);
        }
        if (cropped.timedOut) {
          reasons.push(addedFromSheet > 0
            ? `Prague LoD2 timed out mid-sheet ${sheet.name}; partial sample retained.`
            : `Prague LoD2 timed out while reading sheet ${sheet.name}; sheet omitted${pages.length ? '; earlier pages retained' : ''}.`);
          break;
        }
        if (sheetTruncated) {
          reasons.push(`Prague LoD2 sheet ${sheet.name} truncated at output or object budget; partial sample retained.`);
          break;
        }
      } catch (error) {
        callerSignal?.throwIfAborted();
        if (isDeadlineTimeout(error, callerSignal)) {
          reasons.push(`Prague LoD2 timed out while reading sheet ${sheet.name}; sheet omitted${pages.length ? '; earlier pages retained' : ''}.`);
          break;
        }
        reasons.push(`Prague LoD2 sheet ${sheet.name} omitted: ${pragueError(error)}`);
      }
    }

    callerSignal?.throwIfAborted();
    return {
      pages,
      source: pragueSource(PRAGUE_LOD2_DATASET, 'CityGML', {
        catalogue: PRAGUE_LOD2_CATALOG_URL,
        sheets: usedSheets,
        verticalDatum: 'Bpv (EPSG:8357, statutory/portal-declared)',
        changes: 'AOI-filtered CityGML 2.0 building members; ISO-8859-1 normalized to UTF-8 and envelope srsName canonicalized to EPSG:5514.',
      }),
      coverage: coverage(bounds, reasons, reasons.length ? null : bounds),
      usage: {
        requests: client.requests,
        bytes: client.bytes,
        sheets: usedSheets.length,
        buildings: ids.size,
      },
    };
  } finally {
    dispose();
  }
}

/**
 * Assemble a canonical ContextSnapshot from cropped IPR Praha CityGML 2.0 pages using the shared
 * Rust CityGML parser (call with preferred LoD `'3'` or unset so `lod3MultiSurface` roofs decode).
 * Verifies S-JTSK (`EPSG:5514`) and Baltic 1957 height / Bpv (`EPSG:8357`).
 */
export async function pragueLod2Snapshot(
  result: PragueLod2Result,
  parseCityGml: (bytes: Uint8Array) => CityModelData,
) {
  const { originalFrame } = result.source;
  if (originalFrame?.crs !== PRAGUE_CRS || originalFrame.verticalCrs !== PRAGUE_VERTICAL_CRS) {
    throw new Error('Prague LoD2 source frame mismatch: expected EPSG:5514 / EPSG:8357 (Bpv)');
  }
  const horizontalSource = { ...result.source, originalFrame: { ...originalFrame, verticalCrs: null } };
  const metadata = { referenceSystem: PRAGUE_CRS, verticalDatum: 'Bpv' };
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
      if (decoded.metadata.referenceSystem !== PRAGUE_CRS) {
        throw new Error(`decoded CRS mismatch: got ${String(decoded.metadata.referenceSystem)}`);
      }
      let pageScalars = 0;
      for (const feature of decoded.features) {
        if (decodedIds.has(feature.id)) throw new Error(`repeated CityGML feature ${feature.id}`);
        pageScalars += feature.mesh.positions.length + feature.mesh.normals.length
          + (feature.mesh.uvs?.length ?? 0) + feature.mesh.indices.length;
      }
      if (scalars + pageScalars > 8 * 1024 * 1024 || layer.features.length + decoded.features.length > 10_000) {
        reasons.push('Prague LoD2 decoded mesh budget reached.');
        break;
      }
      const imported = await contextSnapshotFromCityModel(
        { ...decoded, metadata, diagnostics: [] },
        horizontalSource,
      );
      const { features, issues } = imported.layers.find(entry => entry.kind === 'buildings') ?? { features: [], issues: [] };
      const budget = {
        remaining: metadataRemaining + FEATURE_METADATA_WORK_LIMIT * features.length,
        of: 'Prague building metadata (attributes and provenance)',
      };
      for (const [i, feature] of features.entries()) {
        feature.provenance = {
          format: 'CityGML',
          version: decoded.version,
          surfaceCount: decoded.features[i].mesh.parts.length,
        };
        spend(budget, 1);
        jsonObject(feature.attributes, 'Prague building attributes', budget);
        jsonObject(feature.provenance, 'Prague building provenance', budget);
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
        reasons.push(`Prague LoD2 decoder ${features.length ? 'omitted geometry' : 'read no building'} in page ${index + 1}.`);
      }
    } catch (error) {
      reasons.push(`Prague LoD2 page ${index + 1} omitted: ${pragueError(error)}`);
    }
  }

  const origin = layer.features.find(feature => feature.mesh)?.origin;
  if (origin) snapshot.frame.origin = [...origin];
  else if (result.coverage.requestedExtent) {
    const [w, s, e, n] = result.coverage.requestedExtent;
    snapshot.frame.origin = [(w + e) / 2, (s + n) / 2, 0];
  }
  layer.issues.push(...decoderIssues(diagnostics.flat(), MAX_REMARKS));
  layer.issues.push(...reasons.map(message => ({ code: 'prague-lod2-gap', severity: 'warning' as const, message })));
  layer.complete = reasons.length === 0 && result.coverage.status === 'complete';
  layer.coverage = reasons.length
    ? { ...result.coverage, status: 'partial', receivedExtent: null, reasons }
    : result.coverage;
  validateContextSnapshot(snapshot);
  return snapshot;
}
