#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic, streaming real-IFC tiler for building 1 GB+ synthetic models
 * from a real authoring-tool IFC (e.g. O-S1-BWK or Holter Tower).
 *
 * Each tile `t` gets:
 *   - express IDs shifted by `t * stride` (outside string literals)
 *   - deterministic unique 22-char IFC Base64 GlobalIds for `t >= 1`
 *   - `IfcSite` placement shifted by `(t * spacingMm, 0, 0)` (grid layout)
 *   - all `IfcSite`s aggregated under the single tile-0 `IfcProject`
 *   - `FILE_DESCRIPTION` explicitly marked as synthetic tiled output
 *
 * Streams line-by-line in constant memory so multi-GB files generate cleanly.
 */

import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';

const IFC_B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const IFC_B64_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < IFC_B64.length; i++) IFC_B64_REV[IFC_B64.charCodeAt(i)] = i;

/** Deterministically derive a valid 22-char IFC GlobalId from `(tile, original)`. */
export function remapGuid(orig, tile) {
  if (tile === 0 || orig.length !== 22) return orig;
  // FNV-1a 64-bit x2 mix seeded by tile + original GUID -> 128 bits -> 22 IFC base64 chars.
  let h1 = 0xcbf29ce484222325n ^ BigInt(tile * 0x9e3779b1);
  let h2 = 0x84222325cbf29ce4n ^ BigInt((tile + 1) * 0x517cc1b7);
  const prime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;
  for (let i = 0; i < orig.length; i++) {
    const c = BigInt(orig.charCodeAt(i));
    h1 = ((h1 ^ c) * prime) & mask64;
    h2 = ((h2 ^ (c + BigInt(i * 31))) * prime) & mask64;
  }
  const bits = (h1 << 64n) | h2;
  let out = IFC_B64[Number((bits >> 126n) & 3n)]; // first char in 0..3 (valid 128-bit UUID)
  for (let i = 1; i < 22; i++) {
    const shift = BigInt(126 - i * 6);
    out += IFC_B64[Number((bits >> shift) & 63n)];
  }
  return out;
}

/** Shift `#<digits>` references outside single-quoted STEP strings, and optionally remap the first 22-char GUID. */
export function rewriteStepLine(line, offset, tile) {
  if (offset === 0) return line;
  let out = '';
  let i = 0;
  const n = line.length;
  let inQuote = false;
  let guidChecked = false;
  let seenOpenParen = false;
  while (i < n) {
    const ch = line.charCodeAt(i);
    if (inQuote) {
      if (ch === 0x27) { // '
        if (i + 1 < n && line.charCodeAt(i + 1) === 0x27) {
          out += "''";
          i += 2;
          continue;
        }
        inQuote = false;
      }
      out += line[i++];
      continue;
    }
    if (ch === 0x27) { // opening quote
      if (seenOpenParen && !guidChecked) {
        guidChecked = true;
        // Check if this first quoted arg is a 22-char IFC GlobalId.
        const end = line.indexOf("'", i + 1);
        if (end === i + 23) {
          const cand = line.slice(i + 1, end);
          let ok = cand.charCodeAt(0) < 128 && IFC_B64_REV[cand.charCodeAt(0)] >= 0 && IFC_B64_REV[cand.charCodeAt(0)] <= 3;
          for (let k = 1; ok && k < 22; k++) {
            const code = cand.charCodeAt(k);
            if (code >= 128 || IFC_B64_REV[code] < 0) ok = false;
          }
          if (ok) {
            out += `'${remapGuid(cand, tile)}'`;
            i = end + 1;
            continue;
          }
        }
      }
      inQuote = true;
      out += "'";
      i++;
      continue;
    }
    if (ch === 0x28 && !seenOpenParen) { // (
      seenOpenParen = true;
      out += '(';
      i++;
      continue;
    }
    if (ch === 0x23 && i + 1 < n) { // #
      const next = line.charCodeAt(i + 1);
      if (next >= 0x30 && next <= 0x39) {
        let j = i + 1;
        let num = 0;
        while (j < n) {
          const d = line.charCodeAt(j);
          if (d < 0x30 || d > 0x39) break;
          num = num * 10 + (d - 0x30);
          j++;
        }
        out += `#${num + offset}`;
        i = j;
        continue;
      }
    }
    out += line[i++];
  }
  return out;
}

/** First pass over source to find max express ID, IfcProject, IfcSite, site placement point, and project->site RelAggregates. */
async function inspectSource(sourcePath) {
  let maxId = 0;
  let projectId = null;
  let siteId = null;
  let sitePlacementId = null;
  let siteAxisId = null;
  let sitePointId = null;
  let projectAggId = null;
  const placements = new Map(); // id -> axisId
  const axes = new Map(); // id -> pointId

  const rl = createInterface({ input: createReadStream(sourcePath, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.charCodeAt(0) !== 0x23) continue;
    const eq = line.indexOf('=');
    if (eq < 2) continue;
    const id = Number(line.slice(1, eq));
    if (id > maxId) maxId = id;
    const rest = line.slice(eq + 1).trimStart();
    if (projectId === null && rest.startsWith('IFCPROJECT(')) {
      projectId = id;
    } else if (siteId === null && rest.startsWith('IFCSITE(')) {
      siteId = id;
      // IfcSite(..., ObjectPlacement is arg index 5, 0-based)
      const m = /^IFCSITE\([^,]*,[^,]*,[^,]*,[^,]*,[^,]*,#(\d+)/.exec(rest);
      if (m) sitePlacementId = Number(m[1]);
    } else if (projectId !== null && siteId !== null && projectAggId === null && rest.startsWith('IFCRELAGGREGATES(')) {
      if (rest.includes(`,#${projectId},(#${siteId})`) || rest.includes(`,#${projectId},(#${siteId},`)) {
        projectAggId = id;
      }
    }
    if (sitePlacementId === null || id <= sitePlacementId + 100) {
      if (rest.startsWith('IFCLOCALPLACEMENT(')) {
        const m = /^IFCLOCALPLACEMENT\([^,]*,#(\d+)\)/.exec(rest);
        if (m) placements.set(id, Number(m[1]));
      } else if (rest.startsWith('IFCAXIS2PLACEMENT3D(')) {
        const m = /^IFCAXIS2PLACEMENT3D\(#(\d+)/.exec(rest);
        if (m) axes.set(id, Number(m[1]));
      }
    }
  }
  if (sitePlacementId !== null) {
    siteAxisId = placements.get(sitePlacementId) ?? null;
    if (siteAxisId !== null) sitePointId = axes.get(siteAxisId) ?? null;
  }
  const stride = Math.ceil((maxId + 1000) / 1_000_000) * 1_000_000;
  return { maxId, stride, projectId, siteId, sitePlacementId, siteAxisId, sitePointId, projectAggId };
}

function writeChunk(stream, text) {
  if (stream.write(text, 'latin1')) return null;
  return new Promise((resolve) => stream.once('drain', resolve));
}

/** Shift a 3D IFCCARTESIANPOINT by `(dx, dy, 0)`. */
function shiftCartesianPoint(line, dx, dy) {
  const m = /^(#\d+=\s*IFCCARTESIANPOINT\(\()([^,]+),([^,]+),([^)]+)(\)\);)$/.exec(line);
  if (!m) return line;
  const x = Number(m[2]) + dx;
  const y = Number(m[3]) + dy;
  return `${m[1]}${x.toFixed(1)},${y.toFixed(1)},${m[4]}${m[5]}`;
}

export async function tileRealIfc({ input, output, tiles, spacingMm = 200_000, gridCols = 2 }) {
  const info = await inspectSource(input);
  if (info.projectId === null || info.siteId === null || info.projectAggId === null) {
    throw new Error(`Could not locate IFCPROJECT/IFCSITE/IFCRELAGGREGATES in ${input}: ${JSON.stringify(info)}`);
  }
  const out = createWriteStream(output, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 });
  const siteIds = Array.from({ length: tiles }, (_, t) => `#${info.siteId + t * info.stride}`).join(',');

  // Write header from input, annotating synthetic tiling.
  let inData = false;
  const headerRl = createInterface({ input: createReadStream(input, { encoding: 'latin1', highWaterMark: 256 * 1024 }), crlfDelay: Infinity });
  for await (const rawLine of headerRl) {
    let line = rawLine;
    if (line.includes('FILE_DESCRIPTION((')) {
      line = line.replace('FILE_DESCRIPTION((', `FILE_DESCRIPTION(('SYNTHETIC_TILED_MODEL [tiles=${tiles}, source=${basename(input)}, spacingMm=${spacingMm}]',`);
    }
    const wait = writeChunk(out, `${line}\n`);
    if (wait) await wait;
    if (line.trim() === 'DATA;') {
      inData = true;
      break;
    }
  }
  headerRl.close();
  if (!inData) throw new Error(`DATA; section not found in ${input}`);

  let totalLines = 0;
  for (let tile = 0; tile < tiles; tile++) {
    const offset = tile * info.stride;
    const col = tile % gridCols;
    const row = Math.floor(tile / gridCols);
    const dx = col * spacingMm;
    const dy = row * spacingMm;
    let passedData = false;
    let buf = '';
    const rl = createInterface({ input: createReadStream(input, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!passedData) {
        if (line.trim() === 'DATA;') passedData = true;
        continue;
      }
      if (line.trim() === 'ENDSEC;' || line.trim() === 'END-ISO-10303-21;') break;
      if (line.length === 0) continue;
      if (line.charCodeAt(0) === 0x23) {
        const eq = line.indexOf('=');
        const origId = eq > 1 ? Number(line.slice(1, eq)) : -1;
        if (tile > 0 && (origId === info.projectId || origId === info.projectAggId)) continue;
        let rewritten;
        if (tile === 0 && origId === info.projectAggId) {
          rewritten = line.replace(`(#${info.siteId})`, `(${siteIds})`);
        } else {
          rewritten = rewriteStepLine(line, offset, tile);
          if (tile > 0 && origId === info.sitePointId) {
            rewritten = shiftCartesianPoint(rewritten, dx, dy);
          }
        }
        buf += `${rewritten}\n`;
        totalLines++;
      } else {
        buf += `${rewriteStepLine(line, offset, tile)}\n`;
      }
      if (buf.length >= 2 * 1024 * 1024) {
        const wait = writeChunk(out, buf);
        buf = '';
        if (wait) await wait;
      }
    }
    if (buf.length > 0) {
      const wait = writeChunk(out, buf);
      if (wait) await wait;
    }
  }
  const waitEnd = writeChunk(out, 'ENDSEC;\nEND-ISO-10303-21;\n');
  if (waitEnd) await waitEnd;
  await new Promise((res, rej) => { out.on('error', rej); out.end(res); });
  const bytes = statSync(output).size;
  return { output, tiles, bytes, totalLines, stride: info.stride, info };
}

function cli() {
  const { values: v } = parseArgs({
    options: {
      input: { type: 'string' },
      output: { type: 'string' },
      tiles: { type: 'string' },
      spacing: { type: 'string' },
      cols: { type: 'string' },
    },
  });
  if (!v.input || !v.output || !v.tiles) {
    console.error('Usage: node scripts/perf/tile-real-ifc.mjs --input IN.ifc --output OUT.ifc --tiles N [--spacing 200000] [--cols 2]');
    process.exit(2);
  }
  const tiles = Number(v.tiles);
  const t0 = Date.now();
  tileRealIfc({
    input: resolve(v.input),
    output: resolve(v.output),
    tiles,
    spacingMm: v.spacing ? Number(v.spacing) : 200_000,
    gridCols: v.cols ? Number(v.cols) : 2,
  }).then((res) => {
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(JSON.stringify({ ...res, mib: +(res.bytes / 1048576).toFixed(1), seconds: +secs }, null, 2));
  }, (err) => {
    console.error(err);
    process.exit(1);
  });
}

if (isMainEntry(import.meta.url)) cli();
