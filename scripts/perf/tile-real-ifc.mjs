#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic, streaming real-IFC tiler for building 1 GB+ synthetic models
 * from a real authoring-tool IFC (e.g. O-S1-BWK or Holter Tower).
 *
 * Each tile `t` gets:
 *   - express IDs shifted by `t * stride` (outside string literals and inline
 *     comments; refs to `IfcProject` stay pointed at tile 0's `IfcProject`)
 *   - deterministic collision-free 22-char IFC Base64 GlobalIds for schema
 *     `IfcRoot` subtypes (tracked in a bounded 128-bit typed-array table)
 *   - a dedicated tile root `IFCLOCALPLACEMENT` at `(dx, dy, 0)` attached as
 *     `PlacementRelTo` of every root `IFCLOCALPLACEMENT($, ...)` in tile `t >= 1`
 *     (shared `(0,0,0)` points remain untouched so offsets never multiply)
 *   - every `RelatedObjects` entry in project-level `IFCRELAGGREGATES` expanded
 *     across all tiles so multi-site and sibling objects are never orphaned
 *   - `FILE_DESCRIPTION` explicitly marked as synthetic tiled output
 *
 * Streams with bounded memory, writes atomically via a sibling temp file,
 * and destroys every `ReadStream` cleanly on exit.
 */

import { existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { getIfcRootTypes, GuidTable, MAX_GUID_SLOTS, sizeGuidTable } from './tile-real-ifc-schema.mjs';
import {
  extractFileSchemas, extractFirstArgGuid, forEachDataRecord, injectSyntheticDescription,
  parseEntityHeader, parseRef, parseRefList, readHeaderSection, splitStepArgs,
} from './tile-real-ifc-step.mjs';
import { compileTileTemplate } from './tile-real-ifc-compile.mjs';
import { emitTiledFromTemplate, emitTiledStreamingFallback } from './tile-real-ifc-emit.mjs';

const U32_MAX = 0xFFFFFFFF;
const TEMPLATE_MAX_INPUT_BYTES = 512 * 1024 * 1024;
const PROBE_PRODUCT_RE = /^IFC(WALL|WALLSTANDARDCASE|SLAB|COLUMN|BEAM|DOOR|WINDOW|ROOF|STAIR|RAILING|PLATE|MEMBER|COVERING|FURNISHINGELEMENT|FURNITURE|BUILDINGELEMENTPROXY)$/;
// Full IFC EXPRESS IfcSIPrefix scale table (project length units per metre).
const SI_PREFIX_PER_METRE = {
  '.EXA.': 1e-18, '.PETA.': 1e-15, '.TERA.': 1e-12, '.GIGA.': 1e-9,
  '.MEGA.': 1e-6, '.KILO.': 1e-3, '.HECTO.': 1e-2, '.DECA.': 1e-1,
  '$': 1,
  '.DECI.': 1e1, '.CENTI.': 1e2, '.MILLI.': 1e3, '.MICRO.': 1e6,
  '.NANO.': 1e9, '.PICO.': 1e12, '.FEMTO.': 1e15, '.ATTO.': 1e18,
};
const CONVERSION_NAME_PER_METRE = { FOOT: 1 / 0.3048, FEET: 1 / 0.3048, INCH: 1 / 0.0254, INCHES: 1 / 0.0254 };

function parseMeasureNumeric(token) {
  const m = /(?:^|\()\s*([+-]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)/.exec(token ?? '');
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

function formatStepReal(value) {
  if (value === 0) return '0.0';
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e15) return value.toExponential(6).toUpperCase();
  const rounded = +value.toFixed(6);
  const s = String(Object.is(rounded, -0) ? 0 : rounded);
  return (s.includes('.') || s.includes('e') || s.includes('E')) ? s : `${s}.0`;
}

function parseStrictNum(raw) {
  if (raw === undefined || raw === null) return Number.NaN;
  const s = String(raw).trim();
  return s === '' ? Number.NaN : Number(s);
}

function sameFilePath(inputPath, outputPath) {
  const resIn = resolve(inputPath);
  const resOut = resolve(outputPath);
  if (resIn === resOut) return true;
  if (existsSync(resIn) && existsSync(resOut)) {
    try {
      if (realpathSync(resIn) === realpathSync(resOut)) return true;
    } catch {
      // swallow-ok: continue to device/inode comparison when realpath fails
    }
    try {
      const stIn = statSync(resIn, { bigint: true });
      const stOut = statSync(resOut, { bigint: true });
      if (stIn.ino !== 0n && stIn.dev === stOut.dev && stIn.ino === stOut.ino) return true;
    } catch {
      // swallow-ok: fallback to resolved path comparison when stat fails
    }
  }
  return false;
}

function resolveProjectUnitsPerMetre({
  unitsInContextId, unitAssignments, siLengthUnits, unknownSiPrefixes, conversionLengthUnits, measureWithUnits,
}) {
  const resolveUnit = (uid, visiting) => {
    if (siLengthUnits.has(uid)) return siLengthUnits.get(uid);
    if (unknownSiPrefixes.has(uid)) {
      throw new Error(`Unrecognised IfcSIPrefix ${unknownSiPrefixes.get(uid)} on length unit #${uid}; pass explicit --spacing`);
    }
    const conv = conversionLengthUnits.get(uid);
    if (!conv || visiting.has(uid)) return null;
    visiting.add(uid);
    try {
      const mwu = conv.factorId !== null ? measureWithUnits.get(conv.factorId) : null;
      if (mwu && mwu.value > 0) {
        const baseUnitsPerMetre = resolveUnit(mwu.baseUnitId, visiting);
        if (baseUnitsPerMetre !== null && baseUnitsPerMetre > 0) {
          const unitsPerMetre = baseUnitsPerMetre / mwu.value;
          if (Number.isFinite(unitsPerMetre) && unitsPerMetre > 0) return unitsPerMetre;
        }
      }
      return CONVERSION_NAME_PER_METRE[conv.name] ?? null;
    } finally {
      visiting.delete(uid);
    }
  };
  if (unitsInContextId !== null && unitAssignments.has(unitsInContextId)) {
    for (const uid of unitAssignments.get(unitsInContextId)) {
      const resolved = resolveUnit(uid, new Set());
      if (resolved !== null) return resolved;
    }
  }
  const firstSi = siLengthUnits.values().next();
  if (!firstSi.done) return firstSi.value;
  if (unknownSiPrefixes.size > 0) {
    const [uid, prefix] = unknownSiPrefixes.entries().next().value;
    throw new Error(`Unrecognised IfcSIPrefix ${prefix} on length unit #${uid}; pass explicit --spacing`);
  }
  return 1;
}

/**
 * First pass over source to collect max express ID, project, project aggregates,
 * root placement count, reserved source `IfcRoot` GlobalIds, and (only when
 * `--spacing` is omitted) project length units.
 */
async function inspectSource(sourcePath, explicitSpacing, rootEntityTypes, tiles, maxGuidSlots, tightStride = false) {
  const needUnits = explicitSpacing === null;
  let maxId = 0, projectId = null, unitsInContextId = null, rootPlacementCount = 0, guidRecords = 0, entityCount = 0;
  let sawAggregateBeforeProject = false;
  const projectAggIds = new Set();
  const guidTable = tiles > 1 ? new GuidTable(Math.min(1024, maxGuidSlots), maxGuidSlots) : null;
  const propCountByProduct = new Map();
  const productTypeById = new Map();
  const units = needUnits ? {
    assignments: new Map(), si: new Map(), unknownSi: new Map(), conv: new Map(), mwu: new Map(),
  } : null;

  await forEachDataRecord(sourcePath, (record) => {
    const hdr = parseEntityHeader(record);
    if (!hdr) return;
    entityCount++;
    if (hdr.id > maxId) maxId = hdr.id;
    if (guidTable && rootEntityTypes.has(hdr.type)) {
      const guid = extractFirstArgGuid(record, hdr.openIdx);
      if (guid !== null) { guidTable.add(guid); guidRecords++; }
    }
    if (productTypeById.size < 4096 && PROBE_PRODUCT_RE.test(hdr.type)) {
      productTypeById.set(hdr.id, hdr.type);
    }
    switch (hdr.type) {
      case 'IFCRELDEFINESBYPROPERTIES': {
        if (propCountByProduct.size < 8192) {
          const args = splitStepArgs(hdr.argsStr);
          for (const relId of parseRefList(args[4])) {
            if (propCountByProduct.has(relId) || propCountByProduct.size < 8192) {
              propCountByProduct.set(relId, (propCountByProduct.get(relId) ?? 0) + 1);
            }
          }
        }
        break;
      }
      case 'IFCPROJECT':
        if (projectId === null) {
          projectId = hdr.id;
          if (needUnits) unitsInContextId = parseRef(splitStepArgs(hdr.argsStr)[8]);
        }
        break;
      case 'IFCRELAGGREGATES': {
        if (projectId === null) { sawAggregateBeforeProject = true; break; }
        const args = splitStepArgs(hdr.argsStr);
        if (parseRef(args[4]) === projectId && parseRefList(args[5]).length > 0) projectAggIds.add(hdr.id);
        break;
      }
      case 'IFCLOCALPLACEMENT':
        if (splitStepArgs(hdr.argsStr)[0] === '$') rootPlacementCount++;
        break;
      case 'IFCUNITASSIGNMENT':
        if (units) units.assignments.set(hdr.id, parseRefList(splitStepArgs(hdr.argsStr)[0]));
        break;
      case 'IFCSIUNIT':
        if (units) {
          const args = splitStepArgs(hdr.argsStr);
          if (args[1]?.toUpperCase() === '.LENGTHUNIT.' && args[3]?.toUpperCase() === '.METRE.') {
            const prefix = args[2]?.toUpperCase() ?? '$';
            const perMetre = SI_PREFIX_PER_METRE[prefix];
            if (perMetre !== undefined) units.si.set(hdr.id, perMetre);
            else units.unknownSi.set(hdr.id, prefix);
          }
        }
        break;
      case 'IFCCONVERSIONBASEDUNIT':
      case 'IFCCONVERSIONBASEDUNITWITHOFFSET':
        if (units) {
          const args = splitStepArgs(hdr.argsStr);
          if (args[1]?.toUpperCase() === '.LENGTHUNIT.') {
            const name = (args[2] ?? '').replace(/^'|'$/g, '').trim().toUpperCase();
            units.conv.set(hdr.id, { name, factorId: parseRef(args[3]) });
          }
        }
        break;
      case 'IFCMEASUREWITHUNIT':
        if (units) {
          const args = splitStepArgs(hdr.argsStr);
          const value = parseMeasureNumeric(args[0]), baseUnitId = parseRef(args[1]);
          if (value !== null && baseUnitId !== null) units.mwu.set(hdr.id, { value, baseUnitId });
        }
        break;
      default:
        break;
    }
  });

  // Only rescan when an IFCRELAGGREGATES preceded IFCPROJECT, keeping pass 1 O(1) in non-project aggregates.
  if (sawAggregateBeforeProject && projectId !== null) {
    await forEachDataRecord(sourcePath, (record) => {
      const hdr = parseEntityHeader(record);
      if (hdr?.type !== 'IFCRELAGGREGATES') return;
      const args = splitStepArgs(hdr.argsStr);
      if (parseRef(args[4]) === projectId && parseRefList(args[5]).length > 0) projectAggIds.add(hdr.id);
    });
  }
  const lengthUnitsPerMetre = units
    ? resolveProjectUnitsPerMetre({
      unitsInContextId,
      unitAssignments: units.assignments,
      siLengthUnits: units.si,
      unknownSiPrefixes: units.unknownSi,
      conversionLengthUnits: units.conv,
      measureWithUnits: units.mwu,
    })
    : 1;
  const millionStride = Math.ceil((maxId + 1000) / 1_000_000) * 1_000_000;
  const tightCandidate = Math.ceil((maxId + 16) / 1000) * 1000;
  const standardFits = (tiles - 1) * millionStride + maxId + 3 <= U32_MAX;
  const stride = (tightStride || !standardFits) ? tightCandidate : millionStride;
  const probeMetaById = new Map();
  for (const [id, type] of productTypeById) {
    const propSetCount = propCountByProduct.get(id) ?? 0;
    if (propSetCount > 0) {
      probeMetaById.set(id, { type, propSetCount });
      if (probeMetaById.size >= 3) break;
    }
  }
  if (probeMetaById.size === 0) {
    for (const [id, type] of productTypeById) {
      probeMetaById.set(id, { type, propSetCount: 0 });
      if (probeMetaById.size >= 2) break;
    }
  }
  return {
    maxId, stride, projectId, projectAggIds, guidTable, guidRecords, entityCount,
    rootPlacementCount, lengthUnitsPerMetre, probeMetaById,
  };
}

export async function tileRealIfc({
  input, output, tiles = null, targetGb = null, spacing = null, gridCols = null,
  maxGuidSlots = null, tightStride = false, manifestPath = null, onProgress = null,
}) {
  const inputBytes = statSync(input).size;
  if (tiles === null && targetGb !== null) {
    if (!Number.isFinite(targetGb) || targetGb <= 0) throw new Error(`targetGb must be a positive finite number, got ${targetGb}`);
    // Longer express IDs add ~5-8% past 100M IDs; estimate conservative tile count to reach >= targetGb.
    const estBytesPerTile = inputBytes * (targetGb >= 4 ? 1.04 : 1.0);
    tiles = Math.max(1, Math.ceil((targetGb * 1024 ** 3) / estBytesPerTile));
  }
  if (!Number.isInteger(tiles) || tiles < 1) throw new Error(`tiles must be a positive integer, got ${tiles}`);
  const effectiveCols = gridCols ?? (tiles > 4 ? Math.ceil(Math.sqrt(tiles)) : 2);
  if (!Number.isInteger(effectiveCols) || effectiveCols < 1) throw new Error(`gridCols must be a positive integer, got ${effectiveCols}`);
  if (maxGuidSlots !== null && (!Number.isInteger(maxGuidSlots) || maxGuidSlots < 1 || maxGuidSlots > MAX_GUID_SLOTS || (maxGuidSlots & (maxGuidSlots - 1)) !== 0)) {
    throw new Error(`maxGuidSlots must be a positive power of 2 <= 2^30, got ${maxGuidSlots}`);
  }
  if (spacing !== null && (!Number.isFinite(spacing) || spacing <= 0)) {
    throw new Error(`spacing must be a positive finite number, got ${spacing}`);
  }
  if (sameFilePath(input, output)) {
    throw new Error(`Refusing to overwrite input file in place: ${resolve(input)}`);
  }

  const headerRaw = await readHeaderSection(input);
  const rootEntityTypes = getIfcRootTypes(extractFileSchemas(headerRaw));
  const useBijectiveGuids = maxGuidSlots === null && tiles > 1;
  const info = await inspectSource(input, spacing, rootEntityTypes, tiles, maxGuidSlots ?? MAX_GUID_SLOTS, tightStride);
  if (info.guidTable && !useBijectiveGuids) sizeGuidTable(info.guidTable, info.guidRecords, tiles, maxGuidSlots);
  if (info.projectId === null || info.projectAggIds.size === 0) {
    throw new Error(`Could not locate IFCPROJECT and project IFCRELAGGREGATES in ${input}`);
  }
  if (tiles > 1 && info.rootPlacementCount === 0) {
    throw new Error(`Could not locate any root IFCLOCALPLACEMENT($, ...) in ${input}`);
  }
  const maxEmittedId = (tiles - 1) * info.stride + info.maxId + 3;
  if (maxEmittedId > U32_MAX) {
    throw new Error(`Tiled express IDs (${maxEmittedId}) would exceed IFC u32::MAX (${U32_MAX})`);
  }
  const rawDefaultSpacing = 200 * info.lengthUnitsPerMetre;
  const tileSpacing = spacing ?? (rawDefaultSpacing >= 1e-3 ? +rawDefaultSpacing.toFixed(4) : rawDefaultSpacing);

  const tmpOutput = `${output}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const sourceName = basename(input);
  const rewrittenHeader = injectSyntheticDescription(headerRaw, tiles, sourceName, tileSpacing);
  let totalLines = 0;
  let totalEntities = 0;
  let samples = [];

  try {
    if (inputBytes <= TEMPLATE_MAX_INPUT_BYTES) {
      const template = await compileTileTemplate({
        sourcePath: input, info, tiles, rootEntityTypes, probeMetaById: info.probeMetaById,
      });
      const emitted = emitTiledFromTemplate({
        tmpOutput, headerText: rewrittenHeader, template, tiles, gridCols: effectiveCols,
        tileSpacing, info, useBijectiveGuids, formatStepReal, onProgress,
      });
      totalLines = emitted.totalLines;
      totalEntities = emitted.totalEntities;
      samples = emitted.samples;
    } else {
      const emitted = await emitTiledStreamingFallback({
        input, tmpOutput, headerText: rewrittenHeader, tiles, gridCols: effectiveCols,
        tileSpacing, info, rootEntityTypes, useBijectiveGuids, formatStepReal,
      });
      totalLines = emitted.totalLines;
      totalEntities = emitted.totalEntities;
      samples = emitted.samples;
    }
    renameSync(tmpOutput, output);
  } catch (err) {
    try { rmSync(tmpOutput, { force: true }); } catch {
      // swallow-ok: temp file may already be absent if open failed
    }
    throw err;
  }

  const bytes = statSync(output).size;
  const { guidTable: _guidTable, guidRecords: _guidRecords, probeMetaById: _probeMetaById, ...publicInfo } = info;
  const summary = {
    output, tiles, gridCols: effectiveCols, spacing: tileSpacing, bytes, totalLines, totalEntities,
    stride: info.stride, samples,
    info: { ...publicInfo, projectAggIds: [...info.projectAggIds] },
  };
  if (manifestPath) {
    writeFileSync(resolve(manifestPath), `${JSON.stringify(summary, null, 2)}\n`);
  }
  return summary;
}

function cli() {
  const { values: v } = parseArgs({
    options: {
      input: { type: 'string' }, output: { type: 'string' }, tiles: { type: 'string' },
      'target-gb': { type: 'string' }, spacing: { type: 'string' }, cols: { type: 'string' },
      'max-guid-slots': { type: 'string' }, 'tight-stride': { type: 'boolean' },
      manifest: { type: 'string' }, progress: { type: 'boolean' },
    },
  });
  if (!v.input || !v.output || (!v.tiles && !v['target-gb'])) {
    console.error('Usage: node scripts/perf/tile-real-ifc.mjs --input IN.ifc --output OUT.ifc (--tiles N | --target-gb GB) [--spacing UNITS] [--cols N] [--max-guid-slots POW2] [--tight-stride] [--manifest FILE.json] [--progress]');
    process.exit(2);
  }
  const tiles = v.tiles !== undefined ? parseStrictNum(v.tiles) : null;
  const targetGb = v['target-gb'] !== undefined ? parseStrictNum(v['target-gb']) : null;
  const spacing = v.spacing !== undefined ? parseStrictNum(v.spacing) : null;
  const gridCols = v.cols !== undefined ? parseStrictNum(v.cols) : null;
  const maxGuidSlots = v['max-guid-slots'] !== undefined ? parseStrictNum(v['max-guid-slots']) : null;
  const t0 = Date.now();
  tileRealIfc({
    input: resolve(v.input), output: resolve(v.output), tiles, targetGb, spacing, gridCols,
    maxGuidSlots, tightStride: Boolean(v['tight-stride']),
    manifestPath: v.manifest ?? null,
    onProgress: v.progress ? (p) => console.error(`[tile-real-ifc] tile ${p.tile}/${p.tiles} (${(p.bytes / 1024 ** 3).toFixed(2)} GiB, ${p.mbPerSec} MiB/s)`) : null,
  }).then((res) => {
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(JSON.stringify({ ...res, mib: +(res.bytes / 1048576).toFixed(1), gib: +(res.bytes / 1024 ** 3).toFixed(3), seconds: +secs }, null, 2));
  }, (err) => {
    console.error(err);
    process.exit(1);
  });
}

if (isMainEntry(import.meta.url)) cli();
