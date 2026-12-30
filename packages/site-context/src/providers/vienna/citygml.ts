/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SaxesParser } from 'saxes';
import type { ContextBounds } from '../../catalog/types.js';
import { intersects } from './tiles.js';

const GML = 'http://www.opengis.net/gml';
const CORE = 'http://www.opengis.net/citygml/1.0';
const BUILDING = 'http://www.opengis.net/citygml/building/1.0';
const MAX_POLYGONS = 100_000;

interface Polygon {
  start: number;
  end: number;
  memberStart: number;
  inSolid: boolean;
}

/**
 * MA 41 supplies the same polygon in a LoD2 solid and again under its semantic
 * surface. CityGML requires a unique definition. Replace the redundant solid
 * member with a local XLink so the shared decoder retains the semantic surface,
 * including any interior rings, and tessellates the polygon once.
 */
export function* viennaCityGmlBatches(bytes: Uint8Array, requested: ContextBounds): Generator<Uint8Array> {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parser = new SaxesParser({ xmlns: true });
  const scopePolygons = new Map<string, Polygon>();
  const memberGmlIds = new Set<string>();
  let polygonsSeen = 0;
  const replacements: Array<{ start: number; end: number; id: string }> = [];
  const stack: Array<{ start: number; member: boolean; inSolid: boolean; coordinate: boolean; id?: string }> = [];
  const objects: Array<{ start: number; end: number; include: boolean; gmlIds: Set<string> }> = [];
  let object: { start: number; bounds: ContextBounds; hasCoordinates: boolean } | undefined;

  let start = 0;
  parser.on('doctype', () => { throw new Error('Vienna CityGML cannot contain a DOCTYPE'); });
  parser.on('opentagstart', () => { start = xml.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', tag => {
    if (stack.length >= 128) throw new Error('Vienna CityGML exceeds the XML depth budget');
    const inSolid = (stack.at(-1)?.inSolid ?? false) || (tag.uri === BUILDING && tag.local === 'lod2Solid');
    if (tag.uri === CORE && tag.local === 'cityObjectMember' && stack.length === 1) {
      scopePolygons.clear();
      memberGmlIds.clear();
      object = { start, bounds: [Infinity, Infinity, -Infinity, -Infinity], hasCoordinates: false };
    }
    const coordinate = tag.uri === GML && (tag.local === 'pos' || tag.local === 'posList');
    const member = tag.uri === GML && tag.local === 'surfaceMember';
    const gmlId = Object.values(tag.attributes).find(attribute => attribute.uri === GML && attribute.local === 'id')?.value;
    if (object && gmlId) memberGmlIds.add(gmlId);
    const id = tag.uri === GML && tag.local === 'Polygon' ? gmlId : undefined;
    stack.push({ start, member, inSolid, coordinate, id });
  });
  parser.on('text', value => {
    if (!object || !stack.at(-1)?.coordinate) return;
    const coordinates = value.trim().split(/\s+/).map(Number);
    if (coordinates.length % 3 || !coordinates.every(Number.isFinite)) {
      throw new Error('Vienna CityGML requires finite XYZ triples');
    }
    for (let i = 0; i < coordinates.length; i += 3) {
      const [x, y] = [coordinates[i], coordinates[i + 1]];
      const box = object.bounds;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      object.hasCoordinates = true;
    }
  });
  parser.on('closetag', () => {
    const element = stack.pop()!;
    if (object && object.start === element.start) {
      const include = !object.hasCoordinates || intersects(object.bounds, requested);
      objects.push({
        start: object.start,
        end: parser.position,
        include,
        gmlIds: include ? new Set(memberGmlIds) : new Set(),
      });
      scopePolygons.clear();
      memberGmlIds.clear();
      object = undefined;
    }
    const parent = stack.at(-1);
    if (!element.id || !parent?.member) return;
    const polygon = { start: element.start, end: parser.position, memberStart: parent.start, inSolid: element.inSolid };
    const previous = scopePolygons.get(element.id);
    if (!previous) {
      if (polygonsSeen >= MAX_POLYGONS) throw new Error('Vienna CityGML exceeds the polygon normalization budget');
      polygonsSeen++;
      scopePolygons.set(element.id, polygon);
      return;
    }
    if (previous.inSolid === polygon.inSolid || !/^[\w.-]+$/.test(element.id)) {
      throw new Error(`Ambiguous Vienna polygon ID ${element.id}`);
    }
    const solid = previous.inSolid ? previous : polygon;
    const semantic = previous.inSolid ? polygon : previous;
    const solidXml = xml.slice(solid.start, solid.end);
    const semanticXml = xml.slice(semantic.start, semantic.end);
    const suffix = /^\s*<\/gml:surfaceMember\s*>/.exec(xml.slice(solid.end, solid.end + 128));
    if (!suffix || !/^<gml:surfaceMember>\s*$/.test(xml.slice(solid.memberStart, solid.start))
      || (solidXml !== semanticXml && solidXml.replace(/\s+/g, ' ') !== semanticXml.replace(/\s+/g, ' '))) {
      throw new Error(`Conflicting Vienna polygon definitions for ${element.id}`);
    }
    replacements.push({ start: solid.memberStart, end: solid.end + suffix[0].length, id: element.id });
    scopePolygons.set(element.id, semantic);
  });
  parser.write(xml).close();
  scopePolygons.clear();
  if (!objects.length && !replacements.length) {
    yield bytes;
    return;
  }
  replacements.sort((a, b) => a.start - b.start);
  let replacementIndex = 0;
  const render = (start: number, end: number): string => {
    while (replacements[replacementIndex]?.end <= start) replacementIndex++;
    const chunks: string[] = [];
    let offset = start;
    while (replacements[replacementIndex]?.start < end) {
      const replacement = replacements[replacementIndex++];
      chunks.push(xml.slice(offset, replacement.start),
        `<gml:surfaceMember xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#${replacement.id}"/>`);
      offset = replacement.end;
    }
    chunks.push(xml.slice(offset, end));
    return chunks.join('');
  };
  const encoder = new TextEncoder();
  if (!objects.length) {
    yield encoder.encode(render(0, xml.length));
    return;
  }
  const header = xml.slice(0, objects[0].start);
  const footer = xml.slice(objects[objects.length - 1].end);
  let batch: string[] = [];
  let batchLength = 0;
  const batchGmlIds = new Set<string>();
  for (const entry of objects) {
    if (!entry.include) continue;
    const objectLength = entry.end - entry.start;
    let idCollision = false;
    if (batch.length) {
      for (const id of entry.gmlIds) {
        if (batchGmlIds.has(id)) {
          idCollision = true;
          break;
        }
      }
    }
    if (batch.length && (batch.length >= 16 || batchLength + objectLength > 2 * 1024 * 1024 || idCollision)) {
      yield encoder.encode(header + batch.join('') + footer);
      batch = [];
      batchLength = 0;
      batchGmlIds.clear();
    }
    batch.push(render(entry.start, entry.end));
    batchLength += objectLength;
    for (const id of entry.gmlIds) batchGmlIds.add(id);
  }
  if (batch.length) yield encoder.encode(header + batch.join('') + footer);
}
