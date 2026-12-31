/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { MONTREAL_CRS, MONTREAL_NATIVE_BOUNDS } from './catalog.js';
import { intersectsBounds, verifyMontrealSrsName } from './request.js';

const MAX_OUTPUT = 32 * 1024 * 1024;
const MAX_MEMBER = 2 * 1024 * 1024;
const MAX_OBJECTS = 3000;
const MIN_ELEVATION = -50;
const MAX_ELEVATION = 500;
export const CITY_MODEL_CLOSE = '</CityModel>';

export interface CroppedMember { id: string; xml: string }

function stripAppearances(xml: string): string {
  let out = '';
  let cursor = 0;
  const openTag = '<app:appearance';
  const closeTag = '</app:appearance>';
  for (let start = xml.indexOf(openTag); start >= 0; start = xml.indexOf(openTag, cursor)) {
    const end = xml.indexOf(closeTag, start);
    if (end < 0) throw new Error('Montréal LoD2 member has an incomplete appearance block');
    out += xml.slice(cursor, start);
    cursor = end + closeTag.length;
  }
  return out + xml.slice(cursor);
}

function checkDeclaredSrs(xml: string): void {
  for (const match of xml.matchAll(/\bsrsName="([^"]+)"/g)) {
    verifyMontrealSrsName(match[1], 'Montréal LoD2');
  }
}

function extractHeaderEnvelope(header: string): ContextBounds | null {
  const lower = /<gml:lowerCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  const upper = /<gml:upperCorner>\s*([^\s<]+)\s+([^\s<]+)/.exec(header);
  if (!lower || !upper) return null;
  const values = [Number(lower[1]), Number(lower[2]), Number(upper[1]), Number(upper[2])];
  return values.every(Number.isFinite) ? [values[0], values[1], values[2], values[3]] : null;
}

function ensureEnvelopeSrs(header: string): string {
  if (/\bsrsName="/.test(header)) return header;
  if (/<gml:Envelope\b/.test(header)) {
    return header.replace(/<gml:Envelope\b/, `<gml:Envelope srsName="${MONTREAL_CRS}"`);
  }
  const openEnd = header.indexOf('>', header.indexOf('<CityModel'));
  if (openEnd < 0) throw new Error('Unexpected Montréal LoD2 CityModel header');
  return `${header.slice(0, openEnd + 1)}<gml:boundedBy><gml:Envelope srsName="${MONTREAL_CRS}" srsDimension="3"/></gml:boundedBy>${header.slice(openEnd + 1)}`;
}

function selectMember(rawXml: string, bounds: ContextBounds): CroppedMember | null {
  if (rawXml.length > MAX_MEMBER || /<!|<\?/.test(rawXml)) {
    throw new Error('Montréal LoD2 member exceeds its XML profile');
  }
  checkDeclaredSrs(rawXml);
  const id = /<bldg:Building\b[^>]*\bgml:id="([\w.-]{1,128})"/.exec(rawXml)?.[1];
  if (!id) return null;
  const building = stripAppearances(rawXml);
  const extent: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
  const [minX, minY, maxX, maxY] = MONTREAL_NATIVE_BOUNDS;
  for (const list of building.matchAll(/<gml:posList\b[^>]*>([^<]+)<\/gml:posList>/g)) {
    const values = list[1].trim().split(/\s+/).map(Number);
    if (!values.length || values.length % 3 !== 0 || !values.every(Number.isFinite)) {
      throw new Error('Invalid Montréal LoD2 vertex list');
    }
    for (let i = 0; i < values.length; i += 3) {
      const [x, y, z] = [values[i], values[i + 1], values[i + 2]];
      if (x < minX || x > maxX || y < minY || y > maxY || z < MIN_ELEVATION || z > MAX_ELEVATION) {
        throw new Error('Montréal LoD2 vertex falls outside NAD83(CSRS) MTM 8 / CGVD28 bounds');
      }
      if (x < extent[0]) extent[0] = x;
      if (y < extent[1]) extent[1] = y;
      if (x > extent[2]) extent[2] = x;
      if (y > extent[3]) extent[3] = y;
    }
  }
  if (!Number.isFinite(extent[0])) return null;
  return intersectsBounds(extent, bounds) ? { id, xml: building } : null;
}

export function cropMontrealGmlText(
  text: string,
  bounds: ContextBounds,
  checkTime: () => void,
): { header: string; members: CroppedMember[]; reachedEnd: boolean; skippedByEnvelope: boolean } {
  const memberMatch = /<(?:core:)?cityObjectMember\b/.exec(text);
  const openTag = memberMatch?.[0] ?? '<cityObjectMember';
  const closeTag = openTag.startsWith('<core:') ? '</core:cityObjectMember>' : '</cityObjectMember>';
  const closeModel = openTag.startsWith('<core:') ? '</core:CityModel>' : CITY_MODEL_CLOSE;
  const startIdx = memberMatch ? memberMatch.index : text.indexOf(closeModel);
  if (startIdx < 0) throw new Error('Montréal LoD2 CityGML stream lacks cityObjectMember framing');
  const rawHeader = text.slice(0, startIdx);
  if (rawHeader.length > 16_384 || /<!DOCTYPE/i.test(rawHeader)
    || !rawHeader.includes('http://www.opengis.net/citygml/2.0')) {
    throw new Error('Montréal LoD2 CityGML 2.0 header mismatch');
  }
  checkDeclaredSrs(rawHeader);
  const envelope = extractHeaderEnvelope(rawHeader);
  if (envelope && !intersectsBounds(envelope, bounds)) {
    return { header: '', members: [], reachedEnd: true, skippedByEnvelope: true };
  }
  const header = ensureEnvelopeSrs(rawHeader);
  const members: CroppedMember[] = [];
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
    const member = selectMember(xml, bounds);
    if (member) {
      chars += member.xml.length;
      if (chars > MAX_OUTPUT || members.length >= MAX_OBJECTS) {
        throw new RangeError('Montréal LoD2 crop exceeds its object or output budget');
      }
      members.push(member);
    }
    cursor = end + closeTag.length;
  }
  if (!reachedEnd && text.indexOf(closeModel, cursor) >= 0) reachedEnd = true;
  return { header, members, reachedEnd, skippedByEnvelope: false };
}
