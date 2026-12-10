#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic, streaming real-IFC tiler for building 1 GB+ synthetic models
 * from a real authoring-tool IFC (e.g. O-S1-BWK or Holter Tower).
 */

import { existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { getIfcRootTypes, GuidTable, MAX_GUID_SLOTS, sizeGuidTable } from './tile-real-ifc-schema.mjs';
import {
  extractFileSchemas, extractFirstArgGuid, forEachDataRecord, injectSyntheticDescription,
  parseEntityHeader, parseRef, parseRefList, readHeaderSection, splitStepArgs,
} from './tile-real-ifc-step.mjs';
import {
  compileTileTemplate, formatStepReal, parseMeasureNumeric, resolveProjectUnitsPerMetre, siPrefixPerMetre,
} from './tile-real-ifc-compile.mjs';
import { emitTiledFromTemplate, emitTiledStreamingFallback, selectProbeMetaById } from './tile-real-ifc-emit.mjs';

const U32_MAX = 0xFFFFFFFF;
const TEMPLATE_MAX_INPUT_BYTES = 512 * 1024 * 1024;
const TRAILER_BYTES = 'ENDSEC;\nEND-ISO-10303-21;\n'.length;
const PROBE_PRODUCT_RE = /^IFC(WALL|WALLSTANDARDCASE|SLAB|COLUMN|BEAM|DOOR|WINDOW|ROOF|STAIR|RAILING|PLATE|MEMBER|COVERING|FURNISHINGELEMENT|FURNITURE|BUILDINGELEMENTPROXY)$/;

function parseStrictNum(raw) {
  if (raw === undefined || raw === null) return Number.NaN;
  const s = String(raw).trim();
  return s === '' ? Number.NaN : Number(s);
}

function canonicalPath(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch { /* swallow-ok: path may not exist yet */ }
  try { return join(realpathSync(dirname(abs)), basename(abs)); } catch { /* swallow-ok: parent may not exist */ }
  return abs;
}

function sameFilePath(a, b) {
  const resA = resolve(a), resB = resolve(b);
  if (resA === resB || canonicalPath(resA) === canonicalPath(resB)) return true;
  if (existsSync(resA) && existsSync(resB)) {
    try {
      const stA = statSync(resA, { bigint: true }), stB = statSync(resB, { bigint: true });
      if (stA.ino !== 0n && stA.dev === stB.dev && stA.ino === stB.ino) return true;
    } catch { /* swallow-ok: fallback to resolved path comparison */ }
  }
  return false;
}

function computeStride(maxId, tiles, tightStride) {
  const millionStride = Math.ceil((maxId + 1000) / 1_000_000) * 1_000_000;
  const tightCandidate = Math.ceil((maxId + 16) / 1000) * 1000;
  const standardFits = (tiles - 1) * millionStride + maxId + 3 <= U32_MAX;
  return (tightStride || !standardFits) ? tightCandidate : millionStride;
}

/**
 * First pass over source to collect max express ID, project, project aggregates,
 * emitted record byte totals, root placement count, reserved source GlobalIds,
 * stratified probe candidates (early + per-512MiB + tail), and length units.
 */
async function inspectSource(sourcePath, explicitSpacing, rootEntityTypes, collectGuids, maxGuidSlots) {
  const needUnits = explicitSpacing === null;
  let maxId = 0, projectId = null, unitsInContextId = null, rootPlacementCount = 0;
  let guidRecords = 0, entityCount = 0, tile0RecordBytes = 0, nonRepeatBytes = 0;
  let sawAggregateBeforeProject = false, sawPropRel = false, sawCandidateAfterPropRel = false;
  const projectAggIds = new Set();
  const guidTable = collectGuids ? new GuidTable(Math.min(1024, maxGuidSlots), maxGuidSlots) : null;
  const earlyCandidates = [], bucketCandidates = new Map(), tailCandidates = [];
  const candidateIds = new Set();
  const propCountByProduct = new Map();
  const units = needUnits ? {
    assignments: new Map(), si: new Map(), unknownSi: new Map(), conv: new Map(), mwu: new Map(),
  } : null;

  await forEachDataRecord(sourcePath, (record) => {
    const recBytes = record.length + 1;
    const approxOffset = tile0RecordBytes;
    tile0RecordBytes += recBytes;
    const hdr = parseEntityHeader(record);
    if (!hdr) return;
    entityCount++;
    if (hdr.id > maxId) maxId = hdr.id;
    if (guidTable && rootEntityTypes.has(hdr.type)) {
      const guid = extractFirstArgGuid(record, hdr.openIdx);
      if (guid !== null) { guidTable.add(guid); guidRecords++; }
    }
    if (PROBE_PRODUCT_RE.test(hdr.type)) {
      const entry = { id: hdr.id, type: hdr.type, approxOffset };
      if (earlyCandidates.length < 512) {
        earlyCandidates.push(entry); candidateIds.add(hdr.id);
        if (sawPropRel) sawCandidateAfterPropRel = true;
      } else {
        const bucket = Math.floor(approxOffset / (512 * 1024 ** 2));
        const list = bucketCandidates.get(bucket) ?? [];
        if (list.length < 16 && bucketCandidates.size < 256) {
          list.push(entry); bucketCandidates.set(bucket, list); candidateIds.add(hdr.id);
          if (sawPropRel) sawCandidateAfterPropRel = true;
        }
        if (tailCandidates.length >= 256) tailCandidates.shift();
        tailCandidates.push(entry);
        if (sawPropRel) sawCandidateAfterPropRel = true;
      }
    }
    switch (hdr.type) {
      case 'IFCRELDEFINESBYPROPERTIES': {
        sawPropRel = true;
        const args = splitStepArgs(hdr.argsStr);
        for (const relId of parseRefList(args[4])) {
          if (candidateIds.has(relId)) propCountByProduct.set(relId, (propCountByProduct.get(relId) ?? 0) + 1);
        }
        break;
      }
      case 'IFCPROJECT':
        if (projectId === null) {
          projectId = hdr.id; nonRepeatBytes += recBytes;
          if (needUnits) unitsInContextId = parseRef(splitStepArgs(hdr.argsStr)[8]);
        }
        break;
      case 'IFCRELAGGREGATES': {
        if (projectId === null) { sawAggregateBeforeProject = true; break; }
        const args = splitStepArgs(hdr.argsStr);
        if (parseRef(args[4]) === projectId && parseRefList(args[5]).length > 0) {
          projectAggIds.add(hdr.id); nonRepeatBytes += recBytes;
        }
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
            const perMetre = siPrefixPerMetre(prefix);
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

  const mergedById = new Map();
  for (const c of earlyCandidates) mergedById.set(c.id, c);
  for (const list of bucketCandidates.values()) for (const c of list) mergedById.set(c.id, c);
  for (const c of tailCandidates) mergedById.set(c.id, c);
  const candidates = [...mergedById.values()].sort((a, b) => a.approxOffset - b.approxOffset);
  const needTailPropScan = tailCandidates.some((c) => !candidateIds.has(c.id));
  for (const c of tailCandidates) candidateIds.add(c.id);

  if ((sawAggregateBeforeProject && projectId !== null) || sawCandidateAfterPropRel || needTailPropScan) {
    if (sawCandidateAfterPropRel || needTailPropScan) propCountByProduct.clear();
    await forEachDataRecord(sourcePath, (record) => {
      const hdr = parseEntityHeader(record);
      if (!hdr) return;
      if (sawAggregateBeforeProject && hdr.type === 'IFCRELAGGREGATES' && projectId !== null) {
        const args = splitStepArgs(hdr.argsStr);
        if (parseRef(args[4]) === projectId && parseRefList(args[5]).length > 0 && !projectAggIds.has(hdr.id)) {
          projectAggIds.add(hdr.id); nonRepeatBytes += record.length + 1;
        }
      } else if ((sawCandidateAfterPropRel || needTailPropScan) && hdr.type === 'IFCRELDEFINESBYPROPERTIES') {
        const args = splitStepArgs(hdr.argsStr);
        for (const relId of parseRefList(args[4])) {
          if (candidateIds.has(relId)) propCountByProduct.set(relId, (propCountByProduct.get(relId) ?? 0) + 1);
        }
      }
    });
  }
  const lengthUnitsPerMetre = units
    ? resolveProjectUnitsPerMetre({
      unitsInContextId, unitAssignments: units.assignments, siLengthUnits: units.si,
      unknownSiPrefixes: units.unknownSi, conversionLengthUnits: units.conv, measureWithUnits: units.mwu,
    })
    : 1;
  const tileNRecordBytes = Math.max(0, tile0RecordBytes - nonRepeatBytes);
  const probeMetaById = selectProbeMetaById(candidates, propCountByProduct);
  return {
    maxId, projectId, projectAggIds, guidTable, guidRecords, entityCount,
    rootPlacementCount, lengthUnitsPerMetre, probeMetaById, tile0RecordBytes, tileNRecordBytes,
  };
}

export async function tileRealIfc({
  input, output, tiles = null, targetGb = null, spacing = null, gridCols = null,
  maxGuidSlots = null, tightStride = false, manifestPath = null, onProgress = null,
}) {
  if (tiles !== null && targetGb !== null) {
    throw new Error('Specify either tiles or targetGb, not both');
  }
  if (tiles === null && targetGb === null) {
    throw new Error('Must specify either tiles or targetGb');
  }
  if (targetGb !== null && (!Number.isFinite(targetGb) || targetGb <= 0)) {
    throw new Error(`targetGb must be a positive finite number, got ${targetGb}`);
  }
  if (tiles !== null && (!Number.isInteger(tiles) || tiles < 1)) {
    throw new Error(`tiles must be a positive integer, got ${tiles}`);
  }
  if (gridCols !== null && (!Number.isInteger(gridCols) || gridCols < 1)) {
    throw new Error(`gridCols must be a positive integer, got ${gridCols}`);
  }
  if (maxGuidSlots !== null && (!Number.isInteger(maxGuidSlots) || maxGuidSlots < 1 || maxGuidSlots > MAX_GUID_SLOTS || (maxGuidSlots & (maxGuidSlots - 1)) !== 0)) {
    throw new Error(`maxGuidSlots must be a positive power of 2 <= 2^30, got ${maxGuidSlots}`);
  }
  if (spacing !== null && (!Number.isFinite(spacing) || spacing <= 0)) {
    throw new Error(`spacing must be a positive finite number, got ${spacing}`);
  }
  if (sameFilePath(input, output)) {
    throw new Error(`Refusing to overwrite input file in place: ${resolve(input)}`);
  }
  if (manifestPath && (sameFilePath(manifestPath, input) || sameFilePath(manifestPath, output))) {
    throw new Error(`Refusing to write manifest over input or output IFC: ${resolve(manifestPath)}`);
  }

  const inputBytes = statSync(input).size;
  const headerRaw = await readHeaderSection(input);
  const rootEntityTypes = getIfcRootTypes(extractFileSchemas(headerRaw));
  const collectGuids = tiles === null || tiles > 1;
  const info = await inspectSource(input, spacing, rootEntityTypes, collectGuids, maxGuidSlots ?? MAX_GUID_SLOTS);
  if (info.projectId === null || info.projectAggIds.size === 0) {
    throw new Error(`Could not locate IFCPROJECT and project IFCRELAGGREGATES in ${input}`);
  }
  const rawDefaultSpacing = 200 * info.lengthUnitsPerMetre;
  const tileSpacing = spacing ?? (rawDefaultSpacing >= 1e-3 ? +rawDefaultSpacing.toFixed(4) : rawDefaultSpacing);
  const sourceName = basename(input);
  const targetBytes = targetGb !== null ? Math.ceil(targetGb * 1024 ** 3) : null;
  if (tiles === null) {
    const estHeader = injectSyntheticDescription(headerRaw, 2, sourceName, tileSpacing).length + TRAILER_BYTES;
    if (targetBytes <= estHeader + info.tile0RecordBytes) tiles = 1;
    else tiles = 1 + Math.ceil((targetBytes - estHeader - info.tile0RecordBytes) / Math.max(1, info.tileNRecordBytes));
  }

  const tmpOutput = `${output}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const sourceGuidTable = targetBytes !== null && info.guidTable ? info.guidTable.clone() : null;
  let totalLines = 0, totalEntities = 0, samples = [], effectiveCols = 2;

  const emitForTileCount = async (tileCount) => {
    if (sourceGuidTable) info.guidTable = sourceGuidTable.clone();
    effectiveCols = gridCols ?? (tileCount > 4 ? Math.ceil(Math.sqrt(tileCount)) : 2);
    const useBijectiveGuids = maxGuidSlots === null && tileCount > 1;
    info.stride = computeStride(info.maxId, tileCount, tightStride);
    if (info.guidTable && !useBijectiveGuids) sizeGuidTable(info.guidTable, info.guidRecords, tileCount, maxGuidSlots);
    if (tileCount > 1 && info.rootPlacementCount === 0) {
      throw new Error(`Could not locate any root IFCLOCALPLACEMENT($, ...) in ${input}`);
    }
    const maxEmittedId = (tileCount - 1) * info.stride + info.maxId + 3;
    if (maxEmittedId > U32_MAX) {
      throw new Error(`Tiled express IDs (${maxEmittedId}) would exceed IFC u32::MAX (${U32_MAX})`);
    }
    const rewrittenHeader = injectSyntheticDescription(headerRaw, tileCount, sourceName, tileSpacing);
    if (inputBytes <= TEMPLATE_MAX_INPUT_BYTES) {
      const template = await compileTileTemplate({
        sourcePath: input, info, tiles: tileCount, rootEntityTypes, probeMetaById: info.probeMetaById,
      });
      return emitTiledFromTemplate({
        tmpOutput, headerText: rewrittenHeader, template, tiles: tileCount, gridCols: effectiveCols,
        tileSpacing, info, useBijectiveGuids, formatStepReal, onProgress,
      });
    }
    return emitTiledStreamingFallback({
      input, tmpOutput, headerText: rewrittenHeader, tiles: tileCount, gridCols: effectiveCols,
      tileSpacing, info, rootEntityTypes, useBijectiveGuids, formatStepReal, onProgress,
    });
  };

  try {
    let emitted = await emitForTileCount(tiles);
    if (targetBytes !== null) {
      let actualBytes = statSync(tmpOutput).size;
      if (actualBytes < targetBytes) {
        const perTile = Math.max(1, info.tileNRecordBytes);
        tiles += Math.max(1, Math.ceil((targetBytes - actualBytes) / perTile));
        emitted = await emitForTileCount(tiles);
        actualBytes = statSync(tmpOutput).size;
        if (actualBytes < targetBytes) {
          throw new Error(`Emitted IFC (${actualBytes} B) remained below requested target (${targetBytes} B)`);
        }
      }
    }
    totalLines = emitted.totalLines;
    totalEntities = emitted.totalEntities;
    samples = emitted.samples;
    renameSync(tmpOutput, output);
  } catch (err) {
    try { rmSync(tmpOutput, { force: true }); } catch { /* swallow-ok: temp file may already be absent */ }
    throw err;
  }

  const bytes = statSync(output).size;
  const {
    guidTable: _guidTable, guidRecords: _guidRecords, probeMetaById: _probeMetaById,
    tile0RecordBytes: _t0, tileNRecordBytes: _tN, ...publicInfo
  } = info;
  const summary = {
    output, tiles, gridCols: effectiveCols, spacing: tileSpacing, bytes, totalLines, totalEntities,
    stride: info.stride, samples,
    info: { ...publicInfo, projectAggIds: [...info.projectAggIds] },
  };
  if (manifestPath) writeFileSync(resolve(manifestPath), `${JSON.stringify(summary, null, 2)}\n`);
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
  const hasTiles = v.tiles !== undefined, hasTarget = v['target-gb'] !== undefined;
  if (!v.input || !v.output || hasTiles === hasTarget) {
    console.error('Usage: node scripts/perf/tile-real-ifc.mjs --input IN.ifc --output OUT.ifc (--tiles N | --target-gb GB) [--spacing UNITS] [--cols N] [--max-guid-slots POW2] [--tight-stride] [--manifest FILE.json] [--progress]');
    process.exit(2);
  }
  const tiles = hasTiles ? parseStrictNum(v.tiles) : null;
  const targetGb = hasTarget ? parseStrictNum(v['target-gb']) : null;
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
