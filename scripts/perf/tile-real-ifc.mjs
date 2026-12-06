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
 *   - deterministic unique 22-char IFC Base64 GlobalIds for `IfcRoot` entities
 *   - a dedicated tile root `IFCLOCALPLACEMENT` at `(dx, dy, 0)` attached as
 *     `PlacementRelTo` of every root `IFCLOCALPLACEMENT($, ...)` in tile `t >= 1`
 *     (shared `(0,0,0)` points remain untouched so offsets never multiply)
 *   - every `RelatedObjects` entry in project-level `IFCRELAGGREGATES` expanded
 *     across all tiles so multi-site and sibling objects are never orphaned
 *   - `FILE_DESCRIPTION` explicitly marked as synthetic tiled output
 *
 * Streams in constant memory and destroys every `ReadStream` cleanly on exit.
 */

import { createReadStream, createWriteStream, existsSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import {
  attachRootPlacementParent,
  expandProjectAggregate,
  forEachDataRecord,
  injectSyntheticDescription,
  parseEntityHeader,
  parseRef,
  parseRefList,
  rewriteStepRecord,
  splitStepArgs,
} from './tile-real-ifc-step.mjs';

const U32_MAX = 0xFFFFFFFF;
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
  return m ? Number(m[1]) : null;
}

function formatStepReal(value) {
  if (value === 0) return '0.0';
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e15) {
    return value.toExponential(6).toUpperCase();
  }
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
    try { return realpathSync(resIn) === realpathSync(resOut); } catch {
      // swallow-ok: fallback to resolved path comparison if realpath fails
      return false;
    }
  }
  return false;
}

function resolveProjectUnitsPerMetre({
  unitsInContextId, unitAssignments, siLengthUnits, unknownSiPrefixes, conversionLengthUnits, measureWithUnits,
}) {
  const resolveUnit = (uid) => {
    if (siLengthUnits.has(uid)) return siLengthUnits.get(uid);
    if (unknownSiPrefixes.has(uid)) {
      throw new Error(`Unrecognised IfcSIPrefix ${unknownSiPrefixes.get(uid)} on length unit #${uid}; pass explicit --spacing`);
    }
    const conv = conversionLengthUnits.get(uid);
    if (!conv) return null;
    const mwu = conv.factorId !== null ? measureWithUnits.get(conv.factorId) : null;
    if (mwu && mwu.value > 0) {
      if (unknownSiPrefixes.has(mwu.baseUnitId)) {
        throw new Error(`Unrecognised IfcSIPrefix ${unknownSiPrefixes.get(mwu.baseUnitId)} on base unit #${mwu.baseUnitId}; pass explicit --spacing`);
      }
      if (siLengthUnits.has(mwu.baseUnitId)) {
        const metresPerUnit = mwu.value / siLengthUnits.get(mwu.baseUnitId);
        if (metresPerUnit > 0) return 1 / metresPerUnit;
      }
    }
    return CONVERSION_NAME_PER_METRE[conv.name] ?? null;
  };
  if (unitsInContextId !== null && unitAssignments.has(unitsInContextId)) {
    for (const uid of unitAssignments.get(unitsInContextId)) {
      const resolved = resolveUnit(uid);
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

/** First pass over source to collect max express ID, project, project aggregates, owner histories, and length units. */
async function inspectSource(sourcePath, explicitSpacing) {
  let maxId = 0, projectId = null, unitsInContextId = null, rootPlacementCount = 0;
  let sawAggregateBeforeProject = false;
  const projectAggIds = new Set();
  const ownerHistoryIds = new Set();
  const unitAssignments = new Map();
  const siLengthUnits = new Map();
  const unknownSiPrefixes = new Map();
  const conversionLengthUnits = new Map();
  const measureWithUnits = new Map();

  await forEachDataRecord(sourcePath, (record) => {
    const hdr = parseEntityHeader(record);
    if (!hdr) return;
    if (hdr.id > maxId) maxId = hdr.id;
    switch (hdr.type) {
      case 'IFCPROJECT':
        if (projectId === null) {
          projectId = hdr.id;
          const args = splitStepArgs(hdr.argsStr);
          unitsInContextId = parseRef(args[8]);
        }
        break;
      case 'IFCOWNERHISTORY':
        ownerHistoryIds.add(hdr.id);
        break;
      case 'IFCRELAGGREGATES': {
        if (projectId === null) {
          sawAggregateBeforeProject = true;
          break;
        }
        const args = splitStepArgs(hdr.argsStr);
        if (parseRef(args[4]) === projectId && parseRefList(args[5]).length > 0) projectAggIds.add(hdr.id);
        break;
      }
      case 'IFCLOCALPLACEMENT': {
        const args = splitStepArgs(hdr.argsStr);
        if (args[0] === '$') rootPlacementCount++;
        break;
      }
      case 'IFCUNITASSIGNMENT': {
        const args = splitStepArgs(hdr.argsStr);
        unitAssignments.set(hdr.id, parseRefList(args[0]));
        break;
      }
      case 'IFCSIUNIT': {
        const args = splitStepArgs(hdr.argsStr);
        if (args[1]?.toUpperCase() === '.LENGTHUNIT.' && args[3]?.toUpperCase() === '.METRE.') {
          const prefix = args[2]?.toUpperCase() ?? '$';
          const perMetre = SI_PREFIX_PER_METRE[prefix];
          if (perMetre !== undefined) siLengthUnits.set(hdr.id, perMetre);
          else unknownSiPrefixes.set(hdr.id, prefix);
        }
        break;
      }
      case 'IFCCONVERSIONBASEDUNIT': {
        const args = splitStepArgs(hdr.argsStr);
        if (args[1]?.toUpperCase() === '.LENGTHUNIT.') {
          const name = (args[2] ?? '').replace(/^'|'$/g, '').trim().toUpperCase();
          conversionLengthUnits.set(hdr.id, { name, factorId: parseRef(args[3]) });
        }
        break;
      }
      case 'IFCMEASUREWITHUNIT': {
        const args = splitStepArgs(hdr.argsStr);
        const value = parseMeasureNumeric(args[0]);
        const baseUnitId = parseRef(args[1]);
        if (value !== null && baseUnitId !== null) measureWithUnits.set(hdr.id, { value, baseUnitId });
        break;
      }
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
  const lengthUnitsPerMetre = explicitSpacing !== null
    ? 1
    : resolveProjectUnitsPerMetre({
      unitsInContextId, unitAssignments, siLengthUnits, unknownSiPrefixes, conversionLengthUnits, measureWithUnits,
    });
  const stride = Math.ceil((maxId + 1000) / 1_000_000) * 1_000_000;
  return { maxId, stride, projectId, projectAggIds, ownerHistoryIds, rootPlacementCount, lengthUnitsPerMetre };
}

function createSafeWriter(stream) {
  let streamError = null;
  let pendingAbort = null;
  stream.on('error', (err) => {
    streamError = err;
    if (pendingAbort) { const fn = pendingAbort; pendingAbort = null; fn(err); }
  });
  return {
    async write(text) {
      if (streamError) throw streamError;
      if (stream.destroyed || stream.closed) throw new Error('Output stream is already closed');
      if (stream.write(text, 'latin1')) return;
      await new Promise((res, rej) => {
        if (streamError) { rej(streamError); return; }
        if (stream.destroyed || stream.closed) { rej(new Error('Output stream closed before drain')); return; }
        const cleanup = () => {
          pendingAbort = null;
          stream.off('drain', onDrain);
          stream.off('close', onClose);
        };
        const onDrain = () => { cleanup(); res(); };
        const onClose = () => { cleanup(); rej(streamError ?? new Error('Output stream closed before drain')); };
        pendingAbort = (err) => { cleanup(); rej(err); };
        stream.once('drain', onDrain);
        stream.once('close', onClose);
      });
    },
    async finish() {
      if (streamError) throw streamError;
      stream.end();
      await finished(stream);
      if (streamError) throw streamError;
    },
  };
}

export async function tileRealIfc({ input, output, tiles, spacing = null, gridCols = 2 }) {
  if (!Number.isInteger(tiles) || tiles < 1) throw new Error(`tiles must be a positive integer, got ${tiles}`);
  if (!Number.isInteger(gridCols) || gridCols < 1) throw new Error(`gridCols must be a positive integer, got ${gridCols}`);
  if (spacing !== null && (!Number.isFinite(spacing) || spacing <= 0)) {
    throw new Error(`spacing must be a positive finite number, got ${spacing}`);
  }
  if (sameFilePath(input, output)) {
    throw new Error(`Refusing to overwrite input file in place: ${resolve(input)}`);
  }

  const info = await inspectSource(input, spacing);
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

  const out = createWriteStream(output, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 });
  const writer = createSafeWriter(out);
  const sourceName = basename(input);
  let totalLines = 0;

  try {
    let inData = false;
    const headerLines = [];
    const headerRs = createReadStream(input, { encoding: 'latin1', highWaterMark: 256 * 1024 });
    const headerRl = createInterface({ input: headerRs, crlfDelay: Infinity });
    try {
      for await (const rawLine of headerRl) {
        headerLines.push(rawLine);
        if (rawLine.trim().toUpperCase() === 'DATA;') { inData = true; break; }
      }
    } finally {
      headerRl.close();
      headerRs.destroy();
    }
    if (!inData) throw new Error(`DATA; section not found in ${input}`);
    const rewrittenHeader = injectSyntheticDescription(`${headerLines.join('\n')}\n`, tiles, sourceName, tileSpacing);
    await writer.write(rewrittenHeader);

    for (let tile = 0; tile < tiles; tile++) {
      const offset = tile * info.stride;
      const dx = (tile % gridCols) * tileSpacing;
      const dy = Math.floor(tile / gridCols) * tileSpacing;
      const tileParentId = tile > 0 ? offset + info.maxId + 3 : null;
      let attachedRoots = 0;
      let buf = '';
      if (tile > 0) {
        const ptId = offset + info.maxId + 1, axisId = offset + info.maxId + 2;
        buf += `#${ptId}=IFCCARTESIANPOINT((${formatStepReal(dx)},${formatStepReal(dy)},0.));\n`;
        buf += `#${axisId}=IFCAXIS2PLACEMENT3D(#${ptId},$,$);\n`;
        buf += `#${tileParentId}=IFCLOCALPLACEMENT($,#${axisId});\n`;
        totalLines += 3;
      }
      await forEachDataRecord(input, async (record, rawLineCount) => {
        const hdr = parseEntityHeader(record);
        const origId = hdr ? hdr.id : -1;
        if (tile > 0 && (origId === info.projectId || info.projectAggIds.has(origId))) return;
        let rewritten;
        if (tile === 0 && info.projectAggIds.has(origId)) {
          rewritten = expandProjectAggregate(record, tiles, info.stride);
        } else {
          rewritten = rewriteStepRecord(record, offset, tile, info.projectId, info.ownerHistoryIds);
          if (tile > 0 && hdr?.type === 'IFCLOCALPLACEMENT') {
            const attached = attachRootPlacementParent(rewritten, tileParentId);
            rewritten = attached.rewritten;
            if (attached.matched) attachedRoots++;
          }
        }
        buf += `${rewritten}\n`;
        totalLines += rawLineCount;
        if (buf.length >= 2 * 1024 * 1024) {
          const chunk = buf;
          buf = '';
          await writer.write(chunk);
        }
      });
      if (tile > 0 && attachedRoots === 0) {
        throw new Error(`Tile ${tile} attached zero root IFCLOCALPLACEMENT($, ...) records`);
      }
      if (buf.length > 0) await writer.write(buf);
    }
    await writer.write('ENDSEC;\nEND-ISO-10303-21;\n');
    await writer.finish();
  } catch (err) {
    out.destroy();
    throw err;
  }

  const bytes = statSync(output).size;
  const { ownerHistoryIds: _ownerHistoryIds, ...publicInfo } = info;
  return {
    output, tiles, spacing: tileSpacing, bytes, totalLines, stride: info.stride,
    info: { ...publicInfo, projectAggIds: [...info.projectAggIds] },
  };
}

function cli() {
  const { values: v } = parseArgs({
    options: {
      input: { type: 'string' }, output: { type: 'string' }, tiles: { type: 'string' },
      spacing: { type: 'string' }, cols: { type: 'string' },
    },
  });
  if (!v.input || !v.output || !v.tiles) {
    console.error('Usage: node scripts/perf/tile-real-ifc.mjs --input IN.ifc --output OUT.ifc --tiles N [--spacing UNITS] [--cols 2]');
    process.exit(2);
  }
  const tiles = parseStrictNum(v.tiles);
  const spacing = v.spacing !== undefined ? parseStrictNum(v.spacing) : null;
  const gridCols = v.cols !== undefined ? parseStrictNum(v.cols) : 2;
  const t0 = Date.now();
  tileRealIfc({ input: resolve(v.input), output: resolve(v.output), tiles, spacing, gridCols }).then((res) => {
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(JSON.stringify({ ...res, mib: +(res.bytes / 1048576).toFixed(1), seconds: +secs }, null, 2));
  }, (err) => {
    console.error(err);
    process.exit(1);
  });
}

if (isMainEntry(import.meta.url)) cli();
