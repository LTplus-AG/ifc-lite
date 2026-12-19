/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cleanPath, encloses, joinRings, toRing, type NodePoint } from './osm-rings';
import { fetchTerrain } from './terrain';
import type { ContextSettings, Snapshot } from './surroundings-types';
import type { Site } from './types';

const limit = 16 * 1024 * 1024;
type Element = NodePoint & {
  type:string; id:number; tags?: Record<string,string>; nodes?:number[]; geometry?:NodePoint[];
  members?: {type:string;ref:number;role:string;geometry?:NodePoint[]}[];
};

const building = (el: Element) => [el.tags?.building, el.tags?.['building:part']].some(value => value && value !== 'no');

// Local OSM API extracts reference nodes, whereas Overpass out geom
// includes inline coordinates. Resolve direct ways and simple nested multipolygon rings.
export function normaliseOsm(text:string) {
  const data: {elements: Element[]; remark?:string} = JSON.parse(text);
  if (!Array.isArray(data?.elements) || data.remark || data.elements.length > 300_000) {
    throw new Error(data?.remark || 'Invalid or oversized OSM response');
  }
  const relations = new Map<number, Element>();
  const nodes = new Map<number, NodePoint>();
  const ways = new Map<number,Element>();
  for (const el of data.elements) {
    if (el.type === 'relation') relations.set(el.id, el);
    if (el.type === 'node') nodes.set(el.id,{lat:el.lat,lon:el.lon});
    if (el.type === 'way') ways.set(el.id,el);
  }
  let remaining = 300_000;
  function geometry(way?:Element) {
    const size = way?.geometry?.length ?? way?.nodes?.length ?? 0;
    if (!way || size<2 || (remaining-=size)<0) throw new Error('Incomplete or oversized building geometry. Export OSM with out geom.');
    const points = way.geometry ?? way.nodes?.map(id=>nodes.get(id));
    if (!points || points.some(p=>!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon))) {
      throw new Error('OSM way is missing coordinates');
    }
    return points;
  }
  // Flatten one level only. A courtyard with islands needs polygon nesting
  // that the flat ring format cannot represent without changing the footprint.
  let memberBudget = 300_000;
  function rings(member: NonNullable<Element['members']>[number]) {
    if (--memberBudget < 0) throw new Error('Oversized OSM relation');
    if (member.type === 'way') return [member];
    if (member.type !== 'relation' || !['', 'outer', 'inner'].includes(member.role)) return [];
    const child = relations.get(member.ref);
    if (!child?.members?.length || child.tags?.type !== 'multipolygon' ||
        (memberBudget -= child.members.length) < 0 ||
        child.members.some(m => m.type !== 'way' || (m.role !== 'outer' && m.role !== ''))) {
      throw new Error('Incomplete or unsupported nested OSM building ring');
    }
    return child.members.map(m => ({ ...m, role: member.role }));
  }
  const elements = [];
  for (const el of data.elements) {
    if (!building(el)) continue;
    if (![el, ...(el.members?.map(m => ({ type: m.type, id: m.ref })) ?? [])].every(item =>
      typeof item.type === 'string' && Number.isSafeInteger(item.id) && item.id >= 0) ||
      !Object.values(el.tags ?? {}).every(value => typeof value === 'string')) {
      throw new Error('OSM building has an invalid identity or tag');
    }
    if (el.type === 'way') elements.push({...el,geometry:geometry(el)});
    if (el.type === 'relation') {
      const members = el.members?.flatMap(rings).map(m=>{
        const way = ways.get(m.ref);
        // Rust resolves references and compares vertical spans before consuming
        // an outer. Keep the tagged way for its dimensions and any separate storey.
        if (way && building(way) && (!m.geometry || (
          m.geometry.length === way.geometry?.length &&
          m.geometry.every((p,i)=>p && p.lat===way.geometry?.[i]?.lat && p.lon===way.geometry[i].lon)
        ))) {
          return {type:m.type,ref:m.ref,role:m.role};
        }
        return {...m,geometry:geometry(m.geometry ? {...el,geometry:m.geometry} : way)};
      });
      if (!members?.length) throw new Error('OSM building relation has no geometry');
      elements.push({...el,members});
    }
  }
  const result = JSON.stringify({elements});
  if (new Blob([result]).size>limit) throw new Error('OSM > 16 MiB');
  return result;
}

const identity = (type: unknown, id: unknown) => typeof type === 'string' && Number.isSafeInteger(id) && Number(id) >= 0;
/** The worker's own limits: rust/solar/src/buildings.rs. */
const MAX_ELEMENTS = 60_000;

/**
 * Whether the worker can build this stored extract as it is. Checks what the worker reads rather
 * than normalising again: a member way may be stored inline or as a reference to its own element.
 */
export function isNormalisedOsm(text: string, { latitude, longitude }: Pick<Site, 'latitude' | 'longitude'>): boolean {
  const site = { lat: latitude, lon: longitude };
  try {
    const data: unknown = JSON.parse(text);
    // Canonical text has no repeated key or 1.0 identity, and escapes only lone surrogates.
    if (!data || typeof data !== 'object' || Object.keys(data).join() !== 'elements' || !('elements' in data) || !Array.isArray(data.elements) ||
        data.elements.length > MAX_ELEMENTS || JSON.stringify(data) !== text || /(?<!\\)(?:\\\\)*\\ud[89a-f]/.test(text)) return false;
    const elements: Element[] = data.elements;
    const readable = (value: unknown) => value === undefined || (Array.isArray(value) &&
      value.every((point: NodePoint | null) => point === null || (Number.isFinite(point?.lat) && Number.isFinite(point.lon))));
    if (!elements.every(el => identity(el?.type, el?.id) && (el.type === 'way' || el.type === 'relation') &&
        el.tags && typeof el.tags === 'object' && !Array.isArray(el.tags) &&
        Object.values(el.tags).every(value => typeof value === 'string') && building(el) && readable(el.geometry) &&
        (el.members === undefined || (Array.isArray(el.members) && el.members.every(member =>
          identity(member?.type, member?.ref) && member.type === 'way' && readable(member.geometry) &&
          (member.role === undefined || typeof member.role === 'string')))))) return false;
    const ways = new Map(elements.filter(el => el.type === 'way').map(el => [el.id, cleanPath(el.geometry)]));
    const members = new Set<number>();
    for (const el of elements) {
      if (el.type !== 'relation') continue;
      const outers = joinRings(el.members ?? [], ways, false, site), holes = joinRings(el.members ?? [], ways, true, site);
      if (!outers?.length || !holes?.every(hole => outers.some(outer => encloses(outer, hole, site)))) return false;
      for (const { ref, role = '' } of el.members ?? []) if (['', 'outer', 'inner'].includes(role)) members.add(ref);
    }
    // An open way is only a segment of a relation; on its own it must be a closed outline.
    return [...ways].every(([id, path]) => toRing(path, site) !== null || members.has(id));
  } catch {
    return false;
  }
}

async function download({latitude,longitude}:Site, radius:number, signal:AbortSignal) {
  const area = '(around:'+radius+','+latitude+','+longitude+')';
  const query = '[out:json][timeout:30];(way["building"]'+area+';way["building:part"]'+area+
    ';relation["building"]'+area+';relation["building:part"]'+area+';);(._;rel(r););out geom;';
  const url = new URL('https://overpass-api.de/api/interpreter');
  url.searchParams.set('data',query);
  const response = await fetch(url,{signal,referrerPolicy:'no-referrer',credentials:'omit'});
  if (!response.ok || !response.body) throw new Error('Overpass HTTP '+response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes=0, text='';
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    if ((bytes+=value.length)>limit) {
      await reader.cancel();
      throw new Error('OSM > 16 MiB');
    }
    text+=decoder.decode(value,{stream:true});
  }
  return text+decoder.decode();
}

export async function acquire(site:Site, requested:ContextSettings, file:File|null, signal:AbortSignal):Promise<Snapshot> {
  const settings = structuredClone(requested);
  if (file && file.size>limit) throw new Error('OSM > 16 MiB');
  const {latitude,longitude}=site;
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(90_000)]);
  const osm = normaliseOsm(await (file ? file.text() : download(site,settings.radius,bounded)));
  const terrain=await fetchTerrain(latitude,longitude,settings.terrainRadius,settings.horizonRadius,bounded);
  const bytes=new TextEncoder().encode(JSON.stringify({latitude,longitude,osm,terrain}));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  return {latitude,longitude,osm,terrain,hash,settings,acquired:new Date().toISOString()};
}

export function sameLocation(site:Site, snapshot:Snapshot) {
  return site.latitude===snapshot.latitude && site.longitude===snapshot.longitude;
}
