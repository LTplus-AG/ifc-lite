/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { PRAGUE_CRS, PRAGUE_NATIVE_BOUNDS } from './catalog.js';
import {
  createXmlTagScanner,
  intersectsBounds,
  isDeadlineTimeout,
  PRAGUE_MAX_ELEVATION,
  PRAGUE_MAX_OBJECTS,
  PRAGUE_MAX_OUTPUT,
  PRAGUE_MIN_ELEVATION,
  PragueDatumError,
  SRS_NAME_ATTR,
  verifyPragueSrsName,
} from './request.js';

const MAX_HEADER = 16_384;
const MAX_MEMBER = 2 * 1024 * 1024;
const MAX_RAW_MEMBER = 8 * 1024 * 1024;

export interface CroppedPragueMember { id: string; xml: string }

export interface MemberOmissions {
  nonBuilding: number;
  markup: number;
  oversized: number;
  invalidGeometry: number;
  unexpectedErrors: string[];
}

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
  | { kind: 'nonBuilding' }
  | { kind: 'markup' }
  | { kind: 'oversized' }
  | { kind: 'invalidGeometry' }
  | { kind: 'unexpected'; detail: string };

function selectMember(rawXml: string, bounds: ContextBounds): MemberOutcome {
  // Always validate CRS/datum first so foreign datums stay fatal rather than silently omitted.
  const canonicalXml = verifyAndCanonicalizeSrs(rawXml);
  try {
    const building = stripAppearances(canonicalXml);
    if (building.length > MAX_MEMBER) return { kind: 'oversized' };
    if (/<!|<\?/.test(building)) return { kind: 'markup' };
    const id = /<bldg:Building\b[^>]*\bgml:id\s*=\s*(["'])([\w.-]{1,128})\1/.exec(building)?.[2];
    if (!id) return { kind: 'nonBuilding' };
    const extent: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
    const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
    let hasPosList = false;
    for (const list of building.matchAll(/<gml:posList\b[^>]*>([^<]+)<\/gml:posList>/g)) {
      hasPosList = true;
      const values = list[1].trim().split(/\s+/).map(Number);
      if (!values.length || values.length % 3 !== 0 || !values.every(Number.isFinite)) {
        return { kind: 'invalidGeometry' };
      }
      for (let i = 0; i < values.length; i += 3) {
        const [x, y, z] = [values[i], values[i + 1], values[i + 2]];
        if (x < minX || x > maxX || y < minY || y > maxY || z < PRAGUE_MIN_ELEVATION || z > PRAGUE_MAX_ELEVATION) {
          return { kind: 'invalidGeometry' };
        }
        if (x < extent[0]) extent[0] = x;
        if (y < extent[1]) extent[1] = y;
        if (x > extent[2]) extent[2] = x;
        if (y > extent[3]) extent[3] = y;
      }
    }
    if (!hasPosList || !Number.isFinite(extent[0])) return { kind: 'invalidGeometry' };
    return intersectsBounds(extent, bounds) ? { kind: 'keep', member: { id, xml: building } } : { kind: 'outside' };
  } catch (error) {
    if (error instanceof PragueDatumError) throw error;
    return { kind: 'unexpected', detail: error instanceof Error ? error.message : String(error) };
  }
}

export interface CropPragueResult {
  header: string;
  closeTag: string;
  members: CroppedPragueMember[];
  omissions: MemberOmissions;
  reachedEnd: boolean;
  skippedByEnvelope: boolean;
  budgetTruncated: boolean;
  timedOut: boolean;
}

export interface CropPragueBudgets {
  remainingOutputChars?: number;
  remainingObjects?: number;
  callerSignal?: AbortSignal;
}

function detectDecoder(firstChunk: Uint8Array): TextDecoder {
  const probe = new TextDecoder('iso-8859-1').decode(firstChunk.subarray(0, 256));
  const enc = /encoding\s*=\s*["']([^"']+)["']/i.exec(probe)?.[1]?.toLowerCase();
  if (enc === 'iso-8859-1' || enc === 'latin1' || enc === 'windows-1252') {
    return new TextDecoder('iso-8859-1');
  }
  return new TextDecoder('utf-8', { fatal: true });
}

function recordOmission(omissions: MemberOmissions, outcome: Exclude<MemberOutcome, { kind: 'keep' } | { kind: 'outside' }>): void {
  if (outcome.kind === 'unexpected') {
    if (omissions.unexpectedErrors.length < 5) omissions.unexpectedErrors.push(outcome.detail);
    return;
  }
  omissions[outcome.kind] += 1;
}

/**
 * Stream-crop an IPR Praha CityGML 2.0 building sheet chunk by chunk so large sheets (up to 182 MB
 * uncompressed) keep peak JS memory bounded, scan complete XML opening tags across arbitrary chunk
 * boundaries, avoid quadratic rescanning on large members, and stop cleanly at output/object caps.
 */
export async function streamCropPragueGml(
  chunks: AsyncIterable<Uint8Array>,
  bounds: ContextBounds,
  checkTime: () => void,
  budgets: CropPragueBudgets = {},
): Promise<CropPragueResult> {
  const maxChars = budgets.remainingOutputChars ?? PRAGUE_MAX_OUTPUT;
  const maxObjects = budgets.remainingObjects ?? PRAGUE_MAX_OBJECTS;
  const tagScanner = createXmlTagScanner('Prague LoD2', true);
  let decoder: TextDecoder | null = null;
  let probeParts: Uint8Array[] = [];
  let probeLen = 0;
  let carry = '';
  let closeSearchFrom = 0;
  let headerParsed = false;
  let header = '';
  let openTag = '<cityObjectMember';
  let closeTag = '</cityObjectMember>';
  let closeModel = '</CityModel>';
  const members: CroppedPragueMember[] = [];
  const omissions: MemberOmissions = {
    nonBuilding: 0,
    markup: 0,
    oversized: 0,
    invalidGeometry: 0,
    unexpectedErrors: [],
  };
  let chars = 0;
  let reachedEnd = false;
  let skippedByEnvelope = false;
  let budgetTruncated = false;
  let timedOut = false;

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
      closeSearchFrom = 0;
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
        closeSearchFrom = 0;
        break;
      }
      const searchStart = Math.max(start + openTag.length, closeSearchFrom);
      const end = carry.indexOf(closeTag, searchStart);
      if (end < 0) {
        if (start > 0) carry = carry.slice(start);
        closeSearchFrom = Math.max(openTag.length, carry.length - closeTag.length);
        if (carry.length > MAX_RAW_MEMBER) {
          throw new RangeError('Prague LoD2 cityObjectMember exceeds raw framing budget');
        }
        break;
      }
      const xml = carry.slice(start, end + closeTag.length);
      const outcome = selectMember(xml, bounds);
      if (outcome.kind === 'keep') {
        if (chars + outcome.member.xml.length > maxChars || members.length >= maxObjects) {
          budgetTruncated = true;
          return true;
        }
        chars += outcome.member.xml.length;
        members.push(outcome.member);
      } else if (outcome.kind !== 'outside') {
        recordOmission(omissions, outcome);
      }
      cursor = end + closeTag.length;
      closeSearchFrom = 0;
    }
    return false;
  };

  const feedBytes = (activeDecoder: TextDecoder, bytes: Uint8Array): boolean => {
    const decoded = activeDecoder.decode(bytes, { stream: true });
    tagScanner.feed(decoded);
    carry += decoded;
    return processCarry(false);
  };

  try {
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

    if (!skippedByEnvelope && !budgetTruncated && !decoder && probeLen > 0) {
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

    if (!skippedByEnvelope && !budgetTruncated && decoder) {
      const tail = decoder.decode();
      if (tail) {
        tagScanner.feed(tail);
        carry += tail;
      }
      tagScanner.flush();
      processCarry(true);
    }
  } catch (error) {
    budgets.callerSignal?.throwIfAborted();
    if (isDeadlineTimeout(error, budgets.callerSignal) && headerParsed) {
      timedOut = true;
    } else {
      throw error;
    }
  }
  if (!headerParsed) throw new Error('Prague LoD2 CityGML 2.0 stream was empty');
  return { header, closeTag: closeModel, members, omissions, reachedEnd, skippedByEnvelope, budgetTruncated, timedOut };
}
