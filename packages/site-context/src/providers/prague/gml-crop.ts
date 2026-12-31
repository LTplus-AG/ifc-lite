/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { PRAGUE_CRS, PRAGUE_NATIVE_BOUNDS } from './catalog.js';
import {
  intersectsBounds,
  PragueDatumError,
  SRS_NAME_ATTR,
  verifyPragueSrsName,
} from './request.js';

const MAX_HEADER = 16_384;
const MAX_OUTPUT = 32 * 1024 * 1024;
const MAX_MEMBER = 2 * 1024 * 1024;
const MAX_RAW_MEMBER = 8 * 1024 * 1024;
const MAX_OBJECTS = 3000;
const MIN_ELEVATION = 50;
const MAX_ELEVATION = 700;
const SCAN_OVERLAP = 128;

export interface CroppedPragueMember { id: string; xml: string }

/** Strip paired `<app:appearance ...>...</app:appearance>` and self-closing `<app:appearance .../>` blocks. */
function stripAppearances(xml: string): string {
  let out = '';
  let cursor = 0;
  const openTag = '<app:appearance';
  const closeTag = '</app:appearance>';
  for (let start = xml.indexOf(openTag); start >= 0; start = xml.indexOf(openTag, cursor)) {
    const tagEnd = xml.indexOf('>', start + openTag.length);
    if (tagEnd < 0) throw new Error('Prague LoD2 member has an incomplete appearance tag');
    out += xml.slice(cursor, start);
    if (xml[tagEnd - 1] === '/') {
      cursor = tagEnd + 1;
      continue;
    }
    const end = xml.indexOf(closeTag, tagEnd + 1);
    if (end < 0) throw new Error('Prague LoD2 member has an incomplete appearance block');
    cursor = end + closeTag.length;
  }
  return out + xml.slice(cursor);
}

/** Validate all single- or double-quoted `srsName` attributes and rewrite accepted variants (`EPSG:5514` / `unknown`) to `EPSG:5514`. */
function verifyAndCanonicalizeSrs(xml: string): string {
  return xml.replace(SRS_NAME_ATTR, (_whole, _quote: string, value: string) => {
    verifyPragueSrsName(value, 'Prague LoD2', true);
    return `srsName="${PRAGUE_CRS}"`;
  });
}

function scanChunkSecurity(text: string): void {
  if (/<!DOCTYPE/i.test(text)) throw new Error('Prague LoD2 CityGML contains forbidden DTD');
  for (const match of text.matchAll(SRS_NAME_ATTR)) {
    verifyPragueSrsName(match[2], 'Prague LoD2', true);
  }
}

function extractHeaderEnvelope(header: string): ContextBounds | null {
  const lower = /<gml:lowerCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  const upper = /<gml:upperCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  if (!lower || !upper) return null;
  const values = [Number(lower[1]), Number(lower[2]), Number(upper[1]), Number(upper[2])];
  return values.every(Number.isFinite) ? [values[0], values[1], values[2], values[3]] : null;
}

function normalizeHeader(rawHeader: string): string {
  if (rawHeader.length > MAX_HEADER || /<!DOCTYPE/i.test(rawHeader)
    || !rawHeader.includes('http://www.opengis.net/citygml/2.0')) {
    throw new Error('Prague LoD2 CityGML 2.0 header mismatch');
  }
  const utf8Header = rawHeader.replace(
    /(<\?xml\b[^>]*\bencoding\s*=\s*)(["'])[^"']+\2/i,
    '$1"UTF-8"',
  );
  const canonicalHeader = verifyAndCanonicalizeSrs(utf8Header);
  if (/\bsrsName\s*=/.test(canonicalHeader)) return canonicalHeader;
  if (/<gml:Envelope\b/.test(canonicalHeader)) {
    return canonicalHeader.replace(/<gml:Envelope\b/, `<gml:Envelope srsName="${PRAGUE_CRS}"`);
  }
  const modelMatch = /<(?:core:)?CityModel\b[^>]*>/.exec(canonicalHeader);
  if (!modelMatch) throw new Error('Unexpected Prague LoD2 CityModel header');
  const openEnd = modelMatch.index + modelMatch[0].length;
  return `${canonicalHeader.slice(0, openEnd)}<gml:boundedBy><gml:Envelope srsName="${PRAGUE_CRS}" srsDimension="3"/></gml:boundedBy>${canonicalHeader.slice(openEnd)}`;
}

type MemberOutcome =
  | { kind: 'keep'; member: CroppedPragueMember }
  | { kind: 'outside' }
  | { kind: 'omitted' };

function selectMember(rawXml: string, bounds: ContextBounds): MemberOutcome {
  // Always validate CRS/datum first so foreign datums stay fatal rather than silently omitted.
  const canonicalXml = verifyAndCanonicalizeSrs(rawXml);
  try {
    const building = stripAppearances(canonicalXml);
    if (building.length > MAX_MEMBER || /<!|<\?/.test(building)) return { kind: 'omitted' };
    const id = /<bldg:Building\b[^>]*\bgml:id\s*=\s*(["'])([\w.-]{1,128})\1/.exec(building)?.[2];
    if (!id) return { kind: 'omitted' };
    const extent: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
    const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
    let hasPosList = false;
    for (const list of building.matchAll(/<gml:posList\b[^>]*>([^<]+)<\/gml:posList>/g)) {
      hasPosList = true;
      const values = list[1].trim().split(/\s+/).map(Number);
      if (!values.length || values.length % 3 !== 0 || !values.every(Number.isFinite)) {
        return { kind: 'omitted' };
      }
      for (let i = 0; i < values.length; i += 3) {
        const [x, y, z] = [values[i], values[i + 1], values[i + 2]];
        if (x < minX || x > maxX || y < minY || y > maxY || z < MIN_ELEVATION || z > MAX_ELEVATION) {
          return { kind: 'omitted' };
        }
        if (x < extent[0]) extent[0] = x;
        if (y < extent[1]) extent[1] = y;
        if (x > extent[2]) extent[2] = x;
        if (y > extent[3]) extent[3] = y;
      }
    }
    if (!hasPosList || !Number.isFinite(extent[0])) return { kind: 'omitted' };
    return intersectsBounds(extent, bounds) ? { kind: 'keep', member: { id, xml: building } } : { kind: 'outside' };
  } catch (error) {
    if (error instanceof PragueDatumError) throw error;
    return { kind: 'omitted' };
  }
}

export interface CropPragueResult {
  header: string;
  closeTag: string;
  members: CroppedPragueMember[];
  omittedBuildings: number;
  reachedEnd: boolean;
  skippedByEnvelope: boolean;
}

function detectDecoder(firstChunk: Uint8Array): TextDecoder {
  const probe = new TextDecoder('iso-8859-1').decode(firstChunk.subarray(0, 256));
  const enc = /encoding\s*=\s*["']([^"']+)["']/i.exec(probe)?.[1]?.toLowerCase();
  if (enc === 'iso-8859-1' || enc === 'latin1' || enc === 'windows-1252') {
    return new TextDecoder('iso-8859-1');
  }
  return new TextDecoder('utf-8', { fatal: true });
}

/**
 * Stream-crop an IPR Praha CityGML 2.0 building sheet chunk by chunk so large sheets (up to 182 MB
 * uncompressed) keep peak JS memory bounded while still scanning the entire stream for forbidden
 * DTDs and foreign horizontal/vertical `srsName` declarations.
 */
export async function streamCropPragueGml(
  chunks: AsyncIterable<Uint8Array>,
  bounds: ContextBounds,
  checkTime: () => void,
): Promise<CropPragueResult> {
  let decoder: TextDecoder | null = null;
  let probeParts: Uint8Array[] = [];
  let probeLen = 0;
  let carry = '';
  let scanTail = '';
  let headerParsed = false;
  let header = '';
  let openTag = '<cityObjectMember';
  let closeTag = '</cityObjectMember>';
  let closeModel = '</CityModel>';
  const members: CroppedPragueMember[] = [];
  let omittedBuildings = 0;
  let chars = 0;
  let reachedEnd = false;
  let skippedByEnvelope = false;

  const feedBytes = (activeDecoder: TextDecoder, bytes: Uint8Array): boolean => {
    const decoded = activeDecoder.decode(bytes, { stream: true });
    const scanWindow = scanTail + decoded;
    scanChunkSecurity(scanWindow);
    scanTail = scanWindow.slice(Math.max(0, scanWindow.length - SCAN_OVERLAP));
    carry += decoded;
    return processCarry(false);
  };

  const processCarry = (final: boolean): boolean => {
    checkTime();
    if (!headerParsed) {
      const modelMatch = /<(core:)?CityModel\b/.exec(carry);
      if (!modelMatch) {
        if (carry.length > MAX_HEADER || final) {
          throw new Error('Prague LoD2 CityGML 2.0 root CityModel missing');
        }
        return false;
      }
      const corePrefix = modelMatch[1] ?? '';
      openTag = `<${corePrefix}cityObjectMember`;
      closeTag = `</${corePrefix}cityObjectMember>`;
      closeModel = `</${corePrefix}CityModel>`;
      const memberIdx = carry.indexOf(openTag, modelMatch.index);
      const closeIdx = carry.indexOf(closeModel, modelMatch.index);
      const startIdx = memberIdx >= 0 ? memberIdx : closeIdx;
      if (startIdx < 0) {
        if (carry.length > MAX_HEADER || final) {
          throw new Error('Prague LoD2 CityGML stream lacks cityObjectMember framing');
        }
        return false;
      }
      const rawHeader = carry.slice(0, startIdx);
      header = normalizeHeader(rawHeader);
      const envelope = extractHeaderEnvelope(header);
      headerParsed = true;
      carry = carry.slice(startIdx);
      if (envelope && !intersectsBounds(envelope, bounds)) {
        skippedByEnvelope = true;
        reachedEnd = true;
        return true;
      }
    }

    let cursor = 0;
    for (;;) {
      checkTime();
      const start = carry.indexOf(openTag, cursor);
      if (start < 0) {
        if (carry.indexOf(closeModel, cursor) >= 0) reachedEnd = true;
        carry = final ? '' : carry.slice(Math.max(cursor, carry.length - Math.max(openTag.length, closeModel.length)));
        break;
      }
      const end = carry.indexOf(closeTag, start + openTag.length);
      if (end < 0) {
        carry = carry.slice(start);
        if (carry.length > MAX_RAW_MEMBER) {
          throw new RangeError('Prague LoD2 cityObjectMember exceeds raw framing budget');
        }
        break;
      }
      const xml = carry.slice(start, end + closeTag.length);
      const outcome = selectMember(xml, bounds);
      if (outcome.kind === 'omitted') {
        omittedBuildings += 1;
      } else if (outcome.kind === 'keep') {
        chars += outcome.member.xml.length;
        if (chars > MAX_OUTPUT || members.length >= MAX_OBJECTS) {
          throw new RangeError('Prague LoD2 crop exceeds its object or output budget');
        }
        members.push(outcome.member);
      }
      cursor = end + closeTag.length;
    }
    return false;
  };

  for await (const chunk of chunks) {
    checkTime();
    if (!decoder) {
      probeParts.push(chunk);
      probeLen += chunk.byteLength;
      if (probeLen < 256) continue;
      const merged = new Uint8Array(probeLen);
      let off = 0;
      for (const part of probeParts) {
        merged.set(part, off);
        off += part.byteLength;
      }
      probeParts = [];
      decoder = detectDecoder(merged);
      if (feedBytes(decoder, merged)) break;
      continue;
    }
    if (feedBytes(decoder, chunk)) break;
  }

  if (!skippedByEnvelope && !decoder && probeLen > 0) {
    const merged = new Uint8Array(probeLen);
    let off = 0;
    for (const part of probeParts) {
      merged.set(part, off);
      off += part.byteLength;
    }
    probeParts = [];
    decoder = detectDecoder(merged);
    feedBytes(decoder, merged);
  }

  if (!skippedByEnvelope && decoder) {
    const tail = decoder.decode();
    if (tail) {
      scanChunkSecurity(scanTail + tail);
      carry += tail;
    }
    processCarry(true);
  }
  if (!headerParsed) throw new Error('Prague LoD2 CityGML 2.0 stream was empty');
  return { header, closeTag: closeModel, members, omittedBuildings, reachedEnd, skippedByEnvelope };
}
