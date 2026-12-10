/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Buffered raw-fd tile emitter + streaming fallback for `tile-real-ifc.mjs`.
 */

import { closeSync, createWriteStream, openSync, writeSync } from 'node:fs';
import { finished } from 'node:stream/promises';
import { allocateUniqueGuid } from './tile-real-ifc-schema.mjs';
import { BijectiveGuidAllocator } from './tile-real-ifc-bijective.mjs';
import {
  attachRootPlacementParent,
  expandProjectAggregate,
  extractFirstArgGuid,
  forEachDataRecord,
  parseEntityHeader,
  rewriteStepRecord,
} from './tile-real-ifc-step.mjs';
import {
  OP_GUID,
  OP_LITERAL,
  OP_REF_PROJECT,
  OP_REF_SHIFT,
  OP_ROOT_PLACE_DOLLAR,
  OP_SAMPLE_END,
  OP_SAMPLE_MARK,
  OP_TILE0_EXPANDED_AGG,
  OP_TILE0_ONLY,
} from './tile-real-ifc-compile.mjs';

const OUT_BUF_BYTES = 8 * 1024 * 1024;
const DIGITS = Buffer.allocUnsafe(16);
export const SAMPLE_BYTE_MILESTONES = [
  0, 1 * 1024 ** 3, 4.5 * 1024 ** 3, 10 * 1024 ** 3,
  25 * 1024 ** 3, 50 * 1024 ** 3, 75 * 1024 ** 3, 95 * 1024 ** 3,
];

/** Select bounded early, milestone, and late-offset probe products (preferring hydrated ones per milestone). */
export function selectProbeMetaById(candidates, propCountByProduct) {
  const out = new Map();
  if (candidates.length === 0) return out;
  const isHydrated = (c) => (propCountByProduct.get(c.id) ?? 0) > 0;
  const add = (c) => {
    if (c && !out.has(c.id)) out.set(c.id, { type: c.type, propSetCount: propCountByProduct.get(c.id) ?? 0 });
  };
  const pickAt = (pred) => candidates.find((c) => !out.has(c.id) && isHydrated(c) && pred(c))
    ?? candidates.find((c) => !out.has(c.id) && pred(c));
  add(pickAt(() => true));
  for (let i = 0; i < SAMPLE_BYTE_MILESTONES.length; i++) {
    const lo = SAMPLE_BYTE_MILESTONES[i];
    if (lo <= 0) continue;
    const hi = SAMPLE_BYTE_MILESTONES[i + 1] ?? Infinity;
    add(pickAt((c) => c.approxOffset >= lo && c.approxOffset < hi));
  }
  const tail = candidates[candidates.length - 1];
  const lastHydrated = [...candidates].reverse().find((c) => !out.has(c.id) && isHydrated(c) && c.approxOffset >= tail.approxOffset * 0.5);
  if (lastHydrated) add(lastHydrated);
  add(tail);
  const hydrated = candidates.filter(isHydrated);
  const fillPool = hydrated.length > 0 ? hydrated : candidates;
  for (const c of fillPool) {
    if (out.size >= Math.min(3, fillPool.length)) break;
    add(c);
  }
  return out;
}

function writeAllSync(fd, buf, len) {
  let off = 0;
  while (off < len) off += writeSync(fd, buf, off, len - off);
}

function writeHashUint(outBuf, pos, val) {
  outBuf[pos++] = 0x23;
  if (val === 0) { outBuf[pos++] = 0x30; return pos; }
  let n = 0, v = val;
  while (v > 0) {
    const q = Math.floor(v / 10);
    DIGITS[n++] = 0x30 + (v - q * 10);
    v = q;
  }
  while (n > 0) outBuf[pos++] = DIGITS[--n];
  return pos;
}

export function emitTiledFromTemplate({
  tmpOutput, headerText, template, tiles, gridCols, tileSpacing, info,
  useBijectiveGuids, formatStepReal, onProgress,
}) {
  const outBuf = Buffer.allocUnsafe(OUT_BUF_BYTES);
  const fd = openSync(tmpOutput, 'w');
  let pos = 0, bytesWritten = 0;

  const flush = () => {
    if (pos === 0) return;
    writeAllSync(fd, outBuf, pos);
    bytesWritten += pos;
    pos = 0;
  };
  const appendBuf = (src, start = 0, end = src.length) => {
    const len = end - start;
    if (len <= 0) return;
    if (pos + len <= OUT_BUF_BYTES) { src.copy(outBuf, pos, start, end); pos += len; return; }
    flush();
    if (len >= OUT_BUF_BYTES) { writeAllSync(fd, src.subarray(start, end), len); bytesWritten += len; }
    else { src.copy(outBuf, 0, start, end); pos = len; }
  };

  let totalLines = 0, totalEntities = 0, nextMilestoneIdx = 0;
  const samples = [];

  try {
    const bijectiveAlloc = useBijectiveGuids ? new BijectiveGuidAllocator(info.guidTable) : null;
    const { rawBytes, tokens, expandedAggs, probeMetaList } = template;
    const { ops, a, b, len: tokLen } = tokens;
    const t0 = Date.now();
    appendBuf(Buffer.from(headerText, 'latin1'));
    for (let tile = 0; tile < tiles; tile++) {
      const tileStartByte = bytesWritten + pos;
      let captureSamples = tile === 0 || tile === tiles - 1;
      while (nextMilestoneIdx < SAMPLE_BYTE_MILESTONES.length && tileStartByte >= SAMPLE_BYTE_MILESTONES[nextMilestoneIdx]) {
        captureSamples = true;
        nextMilestoneIdx++;
      }
      const offset = tile * info.stride;
      const tileParentId = tile > 0 ? offset + info.maxId + 3 : 0;
      let attachedRoots = 0;
      if (tile > 0) {
        const dx = (tile % gridCols) * tileSpacing;
        const dy = Math.floor(tile / gridCols) * tileSpacing;
        const ptId = offset + info.maxId + 1, axisId = offset + info.maxId + 2;
        appendBuf(Buffer.from(
          `#${ptId}=IFCCARTESIANPOINT((${formatStepReal(dx)},${formatStepReal(dy)},0.));\n`
          + `#${axisId}=IFCAXIS2PLACEMENT3D(#${ptId},$,$);\n`
          + `#${tileParentId}=IFCLOCALPLACEMENT($,#${axisId});\n`,
          'latin1',
        ));
        totalLines += 3;
        totalEntities += 3;
      }
      totalLines += tile === 0 ? template.tile0Lines : template.tileNLines;
      totalEntities += tile === 0 ? template.tile0Entities : template.tileNEntities;

      let pendingSample = null;
      for (let i = 0; i < tokLen; i++) {
        const op = ops[i];
        if (op === OP_LITERAL) {
          appendBuf(rawBytes, a[i], b[i]);
        } else if (op === OP_REF_SHIFT) {
          if (pos + 24 > OUT_BUF_BYTES) flush();
          pos = writeHashUint(outBuf, pos, a[i] + offset);
        } else if (op === OP_REF_PROJECT) {
          if (pos + 24 > OUT_BUF_BYTES) flush();
          pos = writeHashUint(outBuf, pos, a[i]);
        } else if (op === OP_GUID) {
          if (pos + 24 > OUT_BUF_BYTES) flush();
          const guidPos = pos;
          if (tile === 0) rawBytes.copy(outBuf, pos, b[i], b[i] + 22);
          else if (bijectiveAlloc) bijectiveAlloc.allocateToBuffer(tile, a[i], outBuf, pos);
          else outBuf.write(allocateUniqueGuid(rawBytes.toString('ascii', b[i], b[i] + 22), tile, info.guidTable), pos, 22, 'ascii');
          pos += 22;
          if (pendingSample !== null) {
            pendingSample.guid = outBuf.toString('ascii', guidPos, guidPos + 22);
            samples.push(pendingSample);
            pendingSample = null;
          }
        } else if (op === OP_ROOT_PLACE_DOLLAR) {
          if (pos + 24 > OUT_BUF_BYTES) flush();
          if (tile === 0) outBuf[pos++] = 0x24;
          else { pos = writeHashUint(outBuf, pos, tileParentId); attachedRoots++; }
        } else if (op === OP_TILE0_ONLY) {
          if (tile === 0) appendBuf(rawBytes, a[i], b[i]);
        } else if (op === OP_TILE0_EXPANDED_AGG) {
          if (tile === 0) appendBuf(expandedAggs[a[i]]);
        } else if (op === OP_SAMPLE_MARK) {
          const curByte = bytesWritten + pos;
          let hitMilestone = false;
          while (nextMilestoneIdx < SAMPLE_BYTE_MILESTONES.length && curByte >= SAMPLE_BYTE_MILESTONES[nextMilestoneIdx]) {
            hitMilestone = true;
            nextMilestoneIdx++;
          }
          if (captureSamples || hitMilestone) {
            const meta = probeMetaList[b[i]];
            pendingSample = {
              tile, expressId: a[i] + offset, origId: a[i], type: meta.type,
              byteOffset: curByte, propSetCount: meta.propSetCount, guid: null,
            };
          }
        } else if (op === OP_SAMPLE_END && pendingSample !== null) {
          samples.push(pendingSample);
          pendingSample = null;
        }
      }
      if (pendingSample !== null) { samples.push(pendingSample); pendingSample = null; }
      if (tile > 0 && attachedRoots !== info.rootPlacementCount) {
        throw new Error(`Tile ${tile} attached ${attachedRoots}/${info.rootPlacementCount} root IFCLOCALPLACEMENT($, ...) records`);
      }
      if (onProgress && (tile === tiles - 1 || (tile + 1) % Math.max(1, Math.floor(tiles / 20)) === 0)) {
        const curBytes = bytesWritten + pos;
        const sec = Math.max(0.001, (Date.now() - t0) / 1000);
        onProgress({ tile: tile + 1, tiles, bytes: curBytes, mbPerSec: +(curBytes / 1048576 / sec).toFixed(1) });
      }
    }
    appendBuf(Buffer.from('ENDSEC;\nEND-ISO-10303-21;\n', 'latin1'));
    flush();
  } finally {
    closeSync(fd);
  }
  return { bytes: bytesWritten, totalLines, totalEntities, samples };
}

function createSafeWriter(stream) {
  let streamError = null, pendingAbort = null;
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
        const cleanup = () => { pendingAbort = null; stream.off('drain', onDrain); stream.off('close', onClose); };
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

export async function emitTiledStreamingFallback({
  input, tmpOutput, headerText, tiles, gridCols, tileSpacing, info, rootEntityTypes,
  useBijectiveGuids = false, formatStepReal, onProgress = null,
}) {
  const out = createWriteStream(tmpOutput, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 });
  const writer = createSafeWriter(out);
  const bijectiveAlloc = useBijectiveGuids ? new BijectiveGuidAllocator(info.guidTable) : null;
  let totalLines = 0, totalEntities = 0, bytesWritten = 0, nextMilestoneIdx = 0;
  const samples = [];
  const t0 = Date.now();
  const writeTracked = async (text) => {
    await writer.write(text);
    bytesWritten += text.length;
  };
  try {
    await writeTracked(headerText);
    for (let tile = 0; tile < tiles; tile++) {
      const tileStartByte = bytesWritten;
      let captureSamples = tile === 0 || tile === tiles - 1;
      while (nextMilestoneIdx < SAMPLE_BYTE_MILESTONES.length && tileStartByte >= SAMPLE_BYTE_MILESTONES[nextMilestoneIdx]) {
        captureSamples = true;
        nextMilestoneIdx++;
      }
      const offset = tile * info.stride;
      const dx = (tile % gridCols) * tileSpacing, dy = Math.floor(tile / gridCols) * tileSpacing;
      const tileParentId = tile > 0 ? offset + info.maxId + 3 : null;
      let attachedRoots = 0, buf = '';
      if (tile > 0) {
        const ptId = offset + info.maxId + 1, axisId = offset + info.maxId + 2;
        buf += `#${ptId}=IFCCARTESIANPOINT((${formatStepReal(dx)},${formatStepReal(dy)},0.));\n`;
        buf += `#${axisId}=IFCAXIS2PLACEMENT3D(#${ptId},$,$);\n`;
        buf += `#${tileParentId}=IFCLOCALPLACEMENT($,#${axisId});\n`;
        totalLines += 3; totalEntities += 3;
      }
      await forEachDataRecord(input, async (record, rawLineCount) => {
        const hdr = parseEntityHeader(record);
        const origId = hdr ? hdr.id : -1;
        if (tile > 0 && (origId === info.projectId || info.projectAggIds.has(origId))) return;
        let rewritten;
        if (tile === 0 && info.projectAggIds.has(origId)) rewritten = expandProjectAggregate(record, tiles, info.stride);
        else {
          rewritten = rewriteStepRecord(record, offset, tile, info.projectId, rootEntityTypes, info.guidTable, bijectiveAlloc);
          if (tile > 0 && hdr?.type === 'IFCLOCALPLACEMENT') {
            const attached = attachRootPlacementParent(rewritten, tileParentId);
            rewritten = attached.rewritten;
            if (attached.matched) attachedRoots++;
          }
        }
        if (origId >= 0 && info.probeMetaById?.has(origId)) {
          const curByte = bytesWritten + buf.length;
          let hitMilestone = false;
          while (nextMilestoneIdx < SAMPLE_BYTE_MILESTONES.length && curByte >= SAMPLE_BYTE_MILESTONES[nextMilestoneIdx]) {
            hitMilestone = true;
            nextMilestoneIdx++;
          }
          if (captureSamples || hitMilestone) {
            const meta = info.probeMetaById.get(origId);
            const openIdx = rewritten.indexOf('(');
            samples.push({
              tile, expressId: origId + offset, origId, type: meta.type,
              byteOffset: curByte, propSetCount: meta.propSetCount,
              guid: openIdx >= 0 ? extractFirstArgGuid(rewritten, openIdx) : null,
            });
          }
        }
        buf += `${rewritten}\n`;
        totalLines += rawLineCount;
        if (hdr) totalEntities++;
        if (buf.length >= 2 * 1024 * 1024) { const chunk = buf; buf = ''; await writeTracked(chunk); }
      });
      if (tile > 0 && attachedRoots !== info.rootPlacementCount) {
        throw new Error(`Tile ${tile} attached ${attachedRoots}/${info.rootPlacementCount} root IFCLOCALPLACEMENT($, ...) records`);
      }
      if (buf.length > 0) await writeTracked(buf);
      if (onProgress && (tile === tiles - 1 || (tile + 1) % Math.max(1, Math.floor(tiles / 20)) === 0)) {
        const sec = Math.max(0.001, (Date.now() - t0) / 1000);
        onProgress({ tile: tile + 1, tiles, bytes: bytesWritten, mbPerSec: +(bytesWritten / 1048576 / sec).toFixed(1) });
      }
    }
    await writeTracked('ENDSEC;\nEND-ISO-10303-21;\n');
    await writer.finish();
  } catch (err) {
    out.destroy();
    if (!out.closed) await new Promise((r) => out.once('close', r));
    throw err;
  }
  return { totalLines, totalEntities, samples };
}
