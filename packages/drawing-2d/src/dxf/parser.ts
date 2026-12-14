/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ASCII DXF parser (issue #1782).
 *
 * DXF is a stream of (group code, value) line pairs organised into sections.
 * This parser reads the sections that matter for a 2D reference underlay:
 * HEADER ($INSUNITS), TABLES (LAYER records), BLOCKS, and ENTITIES. It is
 * deliberately lenient: unknown group codes are ignored, unknown entity
 * types are counted in `skipped`, and truncated sections parse as far as
 * they go. Only structurally broken files (odd pairing, binary DXF) throw.
 */

import { int, num, parseCommon } from './parser-util.js';
import { parseMtext, parseText } from './parser-text.js';
import type {
  DxfBlockInfo,
  DxfDocument,
  DxfEntity,
  DxfLayerInfo,
  DxfLineEntity,
  DxfPair,
  DxfPolylineEntity,
  DxfVertex,
} from './types.js';
import {
  parseArc,
  parseCircle,
  parseDimension,
  parseEllipse,
  parseHatch,
  parseInsert,
  parseSolid,
  parseSpline,
} from './parser-entities.js';

export { decodeDxfText, stripMtextFormatting } from './parser-text.js';

const BINARY_DXF_SENTINEL = 'AutoCAD Binary DXF';

/** Cap on parsed entities (top level + per block) against hostile inputs. */
const MAX_ENTITIES = 500_000;

// ═══════════════════════════════════════════════════════════════════════════
// GROUP-CODE READER
// ═══════════════════════════════════════════════════════════════════════════

const GROUP_CODE_RE = /^-?\d+$/;

/** Split an ASCII DXF file into (code, value) pairs. */
export function readDxfPairs(text: string): DxfPair[] {
  if (text.startsWith(BINARY_DXF_SENTINEL)) {
    throw new Error('Binary DXF files are not supported; re-save as ASCII DXF.');
  }
  const lines = text.split(/\r\n|\r|\n/);
  // Trailing newlines produce empty final lines; tolerate them.
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === '') end--;
  const pairs: DxfPair[] = [];
  for (let i = 0; i < end; i += 2) {
    const codeStr = lines[i].trim();
    if (!GROUP_CODE_RE.test(codeStr)) {
      throw new Error(`Malformed DXF: expected a group code at line ${i + 1}, got "${codeStr.slice(0, 32)}"`);
    }
    if (i + 1 >= end) {
      throw new Error(`Malformed DXF: group code ${codeStr} at line ${i + 1} has no value line`);
    }
    pairs.push({ code: Number.parseInt(codeStr, 10), value: lines[i + 1] });
  }
  return pairs;
}

// ═══════════════════════════════════════════════════════════════════════════
// PARSER
// ═══════════════════════════════════════════════════════════════════════════

/** Index of the next pair with code 0 at or after `start` (or `end`). */
function nextEntityStart(pairs: DxfPair[], start: number, end: number): number {
  let i = start;
  while (i < end && pairs[i].code !== 0) i++;
  return i;
}

function findEndSec(pairs: DxfPair[], start: number): number {
  for (let i = start; i < pairs.length; i++) {
    if (pairs[i].code === 0 && pairs[i].value.trim() === 'ENDSEC') return i;
  }
  return pairs.length;
}

export function parseDxf(text: string): DxfDocument {
  const pairs = readDxfPairs(text);
  const doc: DxfDocument = {
    insunits: 0,
    layers: new Map(),
    blocks: new Map(),
    entities: [],
    skipped: {},
    warnings: [],
  };

  let i = 0;
  while (i < pairs.length) {
    const p = pairs[i];
    if (p.code === 0 && p.value.trim() === 'EOF') break;
    if (p.code === 0 && p.value.trim() === 'SECTION') {
      const namePair = pairs[i + 1];
      const name = namePair && namePair.code === 2 ? namePair.value.trim() : '';
      const bodyStart = i + 2;
      const end = findEndSec(pairs, bodyStart);
      switch (name) {
        case 'HEADER':
          parseHeader(pairs, bodyStart, end, doc);
          break;
        case 'TABLES':
          parseTables(pairs, bodyStart, end, doc);
          break;
        case 'BLOCKS':
          parseBlocks(pairs, bodyStart, end, doc);
          break;
        case 'ENTITIES':
          doc.entities = parseEntityList(pairs, bodyStart, end, doc);
          break;
        default:
          break; // CLASSES, OBJECTS, THUMBNAILIMAGE — irrelevant here
      }
      i = end + 1;
      continue;
    }
    i++;
  }
  return doc;
}

function parseHeader(pairs: DxfPair[], start: number, end: number, doc: DxfDocument): void {
  for (let i = start; i < end; i++) {
    if (pairs[i].code === 9 && pairs[i].value.trim() === '$INSUNITS') {
      const next = pairs[i + 1];
      if (next && next.code === 70) doc.insunits = int(next.value);
      return;
    }
  }
}

function parseTables(pairs: DxfPair[], start: number, end: number, doc: DxfDocument): void {
  let i = start;
  while (i < end) {
    const p = pairs[i];
    if (p.code === 0 && p.value.trim() === 'LAYER') {
      const bodyEnd = nextEntityStart(pairs, i + 1, end);
      const layer: DxfLayerInfo = { name: '', colorNumber: 7, visible: true };
      for (let j = i + 1; j < bodyEnd; j++) {
        const { code, value } = pairs[j];
        switch (code) {
          case 2:
            layer.name = value.trim();
            break;
          case 62: {
            const c = int(value);
            if (c < 0) layer.visible = false; // layer is off
            layer.colorNumber = Math.abs(c) || 7;
            break;
          }
          case 70:
            if ((int(value) & 1) !== 0) layer.visible = false; // frozen
            break;
          case 6:
            layer.linetype = value.trim();
            break;
          case 420:
            layer.trueColor = int(value) & 0xffffff;
            break;
          case 370: {
            const lw = int(value);
            if (lw > 0) layer.lineweightMm = lw / 100;
            break;
          }
        }
      }
      if (layer.name) doc.layers.set(layer.name, layer);
      i = bodyEnd;
      continue;
    }
    i++;
  }
}

function parseBlocks(pairs: DxfPair[], start: number, end: number, doc: DxfDocument): void {
  let i = start;
  while (i < end) {
    const p = pairs[i];
    if (p.code === 0 && p.value.trim() === 'BLOCK') {
      const headerEnd = nextEntityStart(pairs, i + 1, end);
      const block: DxfBlockInfo = { name: '', baseX: 0, baseY: 0, entities: [] };
      for (let j = i + 1; j < headerEnd; j++) {
        const { code, value } = pairs[j];
        if (code === 2 && !block.name) block.name = value.trim();
        else if (code === 10) block.baseX = num(value);
        else if (code === 20) block.baseY = num(value);
      }
      // Entities run until the matching ENDBLK.
      let blockEnd = headerEnd;
      while (blockEnd < end && !(pairs[blockEnd].code === 0 && pairs[blockEnd].value.trim() === 'ENDBLK')) {
        blockEnd = nextEntityStart(pairs, blockEnd + 1, end);
      }
      block.entities = parseEntityList(pairs, headerEnd, blockEnd, doc);
      if (block.name) doc.blocks.set(block.name, block);
      i = blockEnd + 1;
      continue;
    }
    i++;
  }
}

/** Parse a run of entities between `start` and `end` (exclusive). */
function parseEntityList(pairs: DxfPair[], start: number, end: number, doc: DxfDocument): DxfEntity[] {
  const entities: DxfEntity[] = [];
  let i = nextEntityStart(pairs, start, end);

  while (i < end) {
    const type = pairs[i].value.trim();
    if (type === 'ENDSEC' || type === 'ENDBLK' || type === 'EOF') break;
    const bodyStart = i + 1;
    const bodyEnd = nextEntityStart(pairs, bodyStart, end);
    const body = pairs.slice(bodyStart, bodyEnd);

    if (entities.length >= MAX_ENTITIES) {
      doc.warnings.push(`Entity limit (${MAX_ENTITIES}) reached; remaining entities ignored.`);
      break;
    }

    switch (type) {
      case 'LINE':
        entities.push(parseLine(body));
        break;
      case 'LWPOLYLINE':
        entities.push(parseLwPolyline(body));
        break;
      case 'POLYLINE': {
        const { entity, next } = parsePolyline(pairs, body, bodyEnd, end);
        entities.push(entity);
        i = next;
        continue;
      }
      case 'CIRCLE':
        entities.push(parseCircle(body));
        break;
      case 'ARC':
        entities.push(parseArc(body));
        break;
      case 'ELLIPSE':
        entities.push(parseEllipse(body));
        break;
      case 'TEXT':
        entities.push(parseText(body));
        break;
      case 'MTEXT':
        entities.push(parseMtext(body));
        break;
      case 'SPLINE':
        entities.push(parseSpline(body, doc));
        break;
      case 'SOLID':
      case 'TRACE':
        entities.push(parseSolid(body));
        break;
      case 'INSERT':
        entities.push(parseInsert(body));
        break;
      case 'DIMENSION':
        entities.push(parseDimension(body));
        break;
      case 'HATCH':
        entities.push(parseHatch(body, doc));
        break;
      case 'VERTEX':
      case 'SEQEND':
        // Only meaningful inside a POLYLINE chain (handled there); stray
        // occurrences are ignored.
        break;
      case 'ATTRIB':
      case 'ATTDEF':
        // Block attribute definitions/values; not part of the graphic underlay.
        break;
      default:
        doc.skipped[type] = (doc.skipped[type] ?? 0) + 1;
        break;
    }
    i = bodyEnd;
  }
  return entities;
}

function parseLine(body: DxfPair[]): DxfLineEntity {
  const e: DxfLineEntity = { ...parseCommon(body), kind: 'line', x1: 0, y1: 0, x2: 0, y2: 0 };
  for (const { code, value } of body) {
    if (code === 10) e.x1 = num(value);
    else if (code === 20) e.y1 = num(value);
    else if (code === 11) e.x2 = num(value);
    else if (code === 21) e.y2 = num(value);
  }
  return e;
}

function parseLwPolyline(body: DxfPair[]): DxfPolylineEntity {
  const e: DxfPolylineEntity = { ...parseCommon(body), kind: 'polyline', vertices: [], closed: false };
  let current: DxfVertex | null = null;
  for (const { code, value } of body) {
    switch (code) {
      case 10:
        current = { x: num(value), y: 0, bulge: 0 };
        e.vertices.push(current);
        break;
      case 20:
        if (current) current.y = num(value);
        break;
      case 42:
        if (current) current.bulge = num(value);
        break;
      case 70:
        e.closed = (int(value) & 1) !== 0;
        break;
    }
  }
  return e;
}

/** Classic POLYLINE: consume the following VERTEX chain up to SEQEND. */
function parsePolyline(
  pairs: DxfPair[],
  headerBody: DxfPair[],
  chainStart: number,
  end: number,
): { entity: DxfPolylineEntity; next: number } {
  const entity: DxfPolylineEntity = {
    ...parseCommon(headerBody),
    kind: 'polyline',
    vertices: [],
    closed: false,
  };
  for (const { code, value } of headerBody) {
    if (code === 70) entity.closed = (int(value) & 1) !== 0;
  }

  let i = chainStart;
  while (i < end && pairs[i].code === 0) {
    const type = pairs[i].value.trim();
    const bodyEnd = nextEntityStart(pairs, i + 1, end);
    if (type === 'VERTEX') {
      const v: DxfVertex = { x: 0, y: 0, bulge: 0 };
      let flags = 0;
      for (let j = i + 1; j < bodyEnd; j++) {
        const { code, value } = pairs[j];
        if (code === 10) v.x = num(value);
        else if (code === 20) v.y = num(value);
        else if (code === 42) v.bulge = num(value);
        else if (code === 70) flags = int(value);
      }
      // Skip spline-frame control points (bit 4 set, bit 8 clear).
      if ((flags & 16) === 0 || (flags & 8) !== 0) entity.vertices.push(v);
      i = bodyEnd;
      continue;
    }
    if (type === 'SEQEND') {
      i = bodyEnd;
      break;
    }
    break; // unexpected entity: leave it for the main loop
  }
  return { entity, next: i };
}
