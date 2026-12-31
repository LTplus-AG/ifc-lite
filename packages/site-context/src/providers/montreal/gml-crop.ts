/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { MONTREAL_CRS, MONTREAL_NATIVE_BOUNDS } from './catalog.js';
import {
  intersectsBounds,
  MontrealDatumError,
  SRS_NAME_ATTR,
  verifyMontrealSrsName,
} from './request.js';

const MAX_OUTPUT = 32 * 1024 * 1024;
const MAX_MEMBER = 2 * 1024 * 1024;
const MAX_OBJECTS = 3000;
const MIN_ELEVATION = -50;
const MAX_ELEVATION = 500;

export interface CroppedMember { id: string; xml: string }

/** Strip paired `<app:appearance ...>...</app:appearance>` and self-closing `<app:appearance .../>` blocks. */
function stripAppearances(xml: string): string {
  let out = '';
  let cursor = 0;
  const openTag = '<app:appearance';
  const closeTag = '</app:appearance>';
  for (let start = xml.indexOf(openTag); start >= 0; start = xml.indexOf(openTag, cursor)) {
    const tagEnd = xml.indexOf('>', start + openTag.length);
    if (tagEnd < 0) throw new Error('Montréal LoD2 member has an incomplete appearance tag');
    out += xml.slice(cursor, start);
    if (xml[tagEnd - 1] === '/') {
      cursor = tagEnd + 1;
      continue;
    }
    const end = xml.indexOf(closeTag, tagEnd + 1);
    if (end < 0) throw new Error('Montréal LoD2 member has an incomplete appearance block');
    cursor = end + closeTag.length;
  }
  return out + xml.slice(cursor);
}

/** Validate all single- or double-quoted `srsName` attributes and rewrite accepted variants to canonical `EPSG:2950`. */
function verifyAndCanonicalizeSrs(xml: string): string {
  return xml.replace(SRS_NAME_ATTR, (_whole, _quote: string, value: string) => {
    verifyMontrealSrsName(value, 'Montréal LoD2');
    return `srsName="${MONTREAL_CRS}"`;
  });
}

export function extractHeaderEnvelope(header: string): ContextBounds | null {
  const lower = /<gml:lowerCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  const upper = /<gml:upperCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  if (!lower || !upper) return null;
  const values = [Number(lower[1]), Number(lower[2]), Number(upper[1]), Number(upper[2])];
  return values.every(Number.isFinite) ? [values[0], values[1], values[2], values[3]] : null;
}

function ensureEnvelopeSrs(header: string): string {
  if (/\bsrsName\s*=/.test(header)) return header;
  if (/<gml:Envelope\b/.test(header)) {
    return header.replace(/<gml:Envelope\b/, `<gml:Envelope srsName="${MONTREAL_CRS}"`);
  }
  const modelMatch = /<(?:core:)?CityModel\b[^>]*>/.exec(header);
  if (!modelMatch) throw new Error('Unexpected Montréal LoD2 CityModel header');
  const openEnd = modelMatch.index + modelMatch[0].length;
  return `${header.slice(0, openEnd)}<gml:boundedBy><gml:Envelope srsName="${MONTREAL_CRS}" srsDimension="3"/></gml:boundedBy>${header.slice(openEnd)}`;
}

/**
 * Inspect only the CityModel header from a leading prefix probe so non-intersecting tiles can be
 * skipped after a small Range read. Throws `MontrealDatumError` if the header names a foreign CRS.
 */
export function probeMontrealHeaderEnvelope(text: string): { envelope: ContextBounds | null; completeHeader: boolean } {
  const memberMatch = /<(?:core:)?cityObjectMember\b/.exec(text);
  const closeMatch = /<\/(?:core:)?CityModel>/.exec(text);
  const endIdx = memberMatch ? memberMatch.index : (closeMatch ? closeMatch.index : -1);
  const headerSlice = endIdx >= 0 ? text.slice(0, endIdx) : text.slice(0, 16_384);
  if (/<!DOCTYPE/i.test(headerSlice)) throw new Error('Montréal LoD2 CityGML contains forbidden DTD');
  verifyAndCanonicalizeSrs(headerSlice);
  const envelope = extractHeaderEnvelope(headerSlice);
  return { envelope, completeHeader: endIdx >= 0 || envelope !== null };
}

type MemberOutcome =
  | { kind: 'keep'; member: CroppedMember }
  | { kind: 'outside' }
  | { kind: 'omitted' };

function selectMember(rawXml: string, bounds: ContextBounds): MemberOutcome {
  // Always validate CRS/datum first so foreign datums stay fatal rather than silently omitted.
  const canonicalXml = verifyAndCanonicalizeSrs(rawXml);
  try {
    // Strip appearance blocks before the 2 MiB size check so dense textures do not discard valid geometry.
    const building = stripAppearances(canonicalXml);
    if (building.length > MAX_MEMBER || /<!|<\?/.test(building)) return { kind: 'omitted' };
    const id = /<bldg:Building\b[^>]*\bgml:id\s*=\s*(["'])([\w.-]{1,128})\1/.exec(building)?.[2];
    if (!id) return { kind: 'omitted' };
    const extent: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
    const [minX, minY, maxX, maxY] = MONTREAL_NATIVE_BOUNDS;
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
    if (error instanceof MontrealDatumError) throw error;
    return { kind: 'omitted' };
  }
}

export interface CropMontrealResult {
  header: string;
  closeTag: string;
  members: CroppedMember[];
  omittedBuildings: number;
  reachedEnd: boolean;
  skippedByEnvelope: boolean;
}

export function cropMontrealGmlText(
  text: string,
  bounds: ContextBounds,
  checkTime: () => void,
): CropMontrealResult {
  const modelMatch = /<(core:)?CityModel\b/.exec(text);
  if (!modelMatch) throw new Error('Montréal LoD2 CityGML 2.0 root CityModel missing');
  const corePrefix = modelMatch[1] ?? '';
  const openTag = `<${corePrefix}cityObjectMember`;
  const closeTag = `</${corePrefix}cityObjectMember>`;
  const closeModel = `</${corePrefix}CityModel>`;
  const memberIdx = text.indexOf(openTag, modelMatch.index);
  const closeIdx = text.indexOf(closeModel, modelMatch.index);
  const startIdx = memberIdx >= 0 ? memberIdx : closeIdx;
  if (startIdx < 0) throw new Error('Montréal LoD2 CityGML stream lacks cityObjectMember framing');
  const rawHeader = text.slice(0, startIdx);
  if (rawHeader.length > 16_384 || /<!DOCTYPE/i.test(rawHeader)
    || !rawHeader.includes('http://www.opengis.net/citygml/2.0')) {
    throw new Error('Montréal LoD2 CityGML 2.0 header mismatch');
  }
  const canonicalHeader = verifyAndCanonicalizeSrs(rawHeader);
  const envelope = extractHeaderEnvelope(canonicalHeader);
  if (envelope && !intersectsBounds(envelope, bounds)) {
    return { header: '', closeTag: closeModel, members: [], omittedBuildings: 0, reachedEnd: true, skippedByEnvelope: true };
  }
  const header = ensureEnvelopeSrs(canonicalHeader);
  const members: CroppedMember[] = [];
  let omittedBuildings = 0;
  let cursor = startIdx;
  let chars = 0;
  let reachedEnd = false;
  for (;;) {
    checkTime();
    const start = text.indexOf(openTag, cursor);
    if (start < 0) {
      reachedEnd = text.indexOf(closeModel, cursor) >= 0;
      break;
    }
    const end = text.indexOf(closeTag, start + openTag.length);
    if (end < 0) break;
    const xml = text.slice(start, end + closeTag.length);
    const outcome = selectMember(xml, bounds);
    if (outcome.kind === 'omitted') {
      omittedBuildings += 1;
    } else if (outcome.kind === 'keep') {
      chars += outcome.member.xml.length;
      if (chars > MAX_OUTPUT || members.length >= MAX_OBJECTS) {
        throw new RangeError('Montréal LoD2 crop exceeds its object or output budget');
      }
      members.push(outcome.member);
    }
    cursor = end + closeTag.length;
  }
  if (!reachedEnd && text.indexOf(closeModel, cursor) >= 0) reachedEnd = true;
  return { header, closeTag: closeModel, members, omittedBuildings, reachedEnd, skippedByEnvelope: false };
}
