/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * bSDD (buildingSMART Data Dictionary) API client.
 *
 * Fetches IFC class definitions, property sets, and properties from the
 * bSDD REST API via the viewer's `/api/bsdd` same-origin proxy, reusing
 * `@ifc-lite/sdk`'s `BsddNamespace` for URI/type/search helpers while
 * retaining silent error fallback and search-based class URI resolution.
 */

import {
  BsddNamespace,
  type BsddClassInfo,
  type BsddClassProperty,
  type BsddSearchResult,
} from '@ifc-lite/sdk';

export type { BsddClassInfo, BsddClassProperty, BsddSearchResult };

const BSDD_API = '/api/bsdd';
const IFC_DICTIONARY_URI = 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3';
const CACHE_TTL_MS = 10 * 60 * 1000;

const sdkClient = new BsddNamespace({ apiBase: BSDD_API });
const classCache = new Map<string, { data: BsddClassInfo; ts: number }>();

function getCached(key: string): BsddClassInfo | null {
  const entry = classCache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL_MS) return entry.data;
  if (entry) classCache.delete(key);
  return null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`bSDD API ${res.status}: ${res.statusText}`);
  return res.json() as Promise<T>;
}

interface BsddSearchApiResult {
  uri?: string;
  code?: string;
  referenceCode?: string;
  name?: string;
  dictionaryUri?: string;
}

function matchesIfcType(candidate: BsddSearchApiResult, ifcType: string): boolean {
  return candidate.code === ifcType || candidate.referenceCode === ifcType || candidate.name === ifcType;
}

async function resolveFallbackClassUri(ifcType: string): Promise<string | null> {
  try {
    const raw = await fetchJson<{ classes?: BsddSearchApiResult[] }>(
      `${BSDD_API}/api/Class/Search/v1?SearchText=${encodeURIComponent(ifcType)}&RelatedIfcEntities=${encodeURIComponent(ifcType)}`,
    );
    const classes = raw.classes ?? [];
    if (classes.length === 0) return null;
    const preferred = classes.find((entry) => entry.dictionaryUri === IFC_DICTIONARY_URI && matchesIfcType(entry, ifcType))
      ?? classes.find((entry) => matchesIfcType(entry, ifcType))
      ?? classes.find((entry) => entry.dictionaryUri === IFC_DICTIONARY_URI)
      ?? classes[0];
    return preferred?.uri ?? null;
  } catch {
    // swallow-ok: bSDD fallback search is optional; caller handles null
    return null;
  }
}

function mapProperty(p: Record<string, unknown>, isIfcStandard: boolean): BsddClassProperty {
  return {
    name: String(p.name ?? p.propertyCode ?? ''),
    uri: String(p.propertyUri ?? p.uri ?? ''),
    description: p.description ? String(p.description) : null,
    dataType: p.dataType ? String(p.dataType) : null,
    propertySet: p.propertySet ? String(p.propertySet) : null,
    allowedValues: Array.isArray(p.allowedValues)
      ? p.allowedValues.map((v: Record<string, unknown>) => ({
          uri: v.uri ? String(v.uri) : undefined,
          value: String(v.value ?? ''),
          description: v.description ? String(v.description) : undefined,
        }))
      : null,
    units: Array.isArray(p.units) ? (p.units as string[]) : null,
    isIfcStandard,
  };
}

/** Build the bSDD class URI for an IFC entity type. */
export function ifcClassUri(ifcType: string): string {
  return sdkClient.ifcClassUri(ifcType);
}

/** Fetch full class info (including properties) for an IFC entity type. */
export async function fetchClassInfo(ifcType: string): Promise<BsddClassInfo | null> {
  let uri = ifcClassUri(ifcType);
  const cached = getCached(uri);
  if (cached) return cached;

  try {
    const classUrl = (target: string) =>
      `${BSDD_API}/api/Class/v1?Uri=${encodeURIComponent(target)}&IncludeClassProperties=true&IncludeClassRelations=true`;
    let raw: Record<string, unknown>;
    try {
      raw = await fetchJson<Record<string, unknown>>(classUrl(uri));
    } catch {
      // swallow-ok: direct class lookup may 404; fall back to search-based URI resolution
      const fallbackUri = await resolveFallbackClassUri(ifcType);
      if (!fallbackUri || fallbackUri === uri) throw new Error('bSDD class lookup failed');
      uri = fallbackUri;
      const fallbackCached = getCached(uri);
      if (fallbackCached) return fallbackCached;
      raw = await fetchJson<Record<string, unknown>>(classUrl(uri));
    }

    const props = raw.classProperties as Array<Record<string, unknown>> | undefined;
    let info: BsddClassInfo = {
      uri: String(raw.uri ?? ''),
      code: String(raw.code ?? raw.name ?? ''),
      name: String(raw.name ?? ''),
      definition: raw.definition ? String(raw.definition) : null,
      parentClassUri: raw.parentClassReference
        ? String((raw.parentClassReference as Record<string, unknown>).uri ?? '')
        : null,
      relatedIfcEntityNames: raw.relatedIfcEntityNames as string[] | null,
      classProperties: (props ?? []).map((p) => mapProperty(p, true)),
    };

    if (info.classProperties.length === 0) {
      const propsRaw = await fetchJson<Record<string, unknown>>(
        `${BSDD_API}/api/Class/Properties/v1?ClassUri=${encodeURIComponent(uri)}`,
      ).catch((err) => {
        console.warn('[bsdd] Class properties lookup failed:', err);
        return null;
      });
      if (!propsRaw) return info; // Retry the missing properties on the next lookup.
      const propsList = propsRaw.classProperties as Array<Record<string, unknown>> | undefined;
      if (propsList && propsList.length > 0) {
        info = { ...info, classProperties: propsList.map((p) => mapProperty(p, true)) };
      }
    }

    classCache.set(uri, { data: info, ts: Date.now() });
    return info;
  } catch {
    // swallow-ok: bSDD is an optional online lookup; degrade silently when unreachable
    return null;
  }
}

/** Search bSDD for classes related to a given IFC entity type across all dictionaries. */
export async function searchRelatedClasses(ifcType: string): Promise<BsddSearchResult[]> {
  try {
    return await sdkClient.searchRelatedClasses(ifcType);
  } catch {
    // swallow-ok: bSDD search is an optional online lookup; return empty results offline
    return [];
  }
}

/** Map bSDD dataType string to a human-friendly label. */
export function bsddDataTypeLabel(dt: string | null): string {
  return sdkClient.dataTypeLabel(dt);
}
