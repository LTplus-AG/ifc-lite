/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level HTTP transport, LRU/TTL cache, and response mappers for the
 * buildingSMART Data Dictionary (bSDD) REST API.
 */

// ============================================================================
// Types
// ============================================================================

/** A property definition from the bSDD for a given IFC class */
export interface BsddClassProperty {
  /** Property name, e.g. "IsExternal" */
  name: string;
  /** URI of the property definition */
  uri: string;
  /** Human-readable description */
  description: string | null;
  /** bSDD data type, e.g. "Boolean", "Real", "String" */
  dataType: string | null;
  /** Name of the property set this property belongs to (null = entity attribute) */
  propertySet: string | null;
  /** Allowed values (enum constraints) */
  allowedValues: Array<{ uri?: string; value: string; description?: string }> | null;
  /** Units (e.g. ["m"], ["m²"]) */
  units: string[] | null;
  /** Whether this property is from the IFC standard dictionary */
  isIfcStandard: boolean;
}

/** Full class information from the bSDD */
export interface BsddClassInfo {
  /** Class URI */
  uri: string;
  /** IFC entity code, e.g. "IfcWall" */
  code: string;
  /** Human-readable name */
  name: string;
  /** Class description / definition */
  definition: string | null;
  /** Parent class URI */
  parentClassUri: string | null;
  /** Properties defined for this class */
  classProperties: BsddClassProperty[];
  /** Related IFC entity names */
  relatedIfcEntityNames: string[] | null;
}

/** Lightweight search result from bSDD */
export interface BsddSearchResult {
  uri: string;
  code: string;
  name: string;
  definition: string | null;
  dictionaryUri: string;
}

export interface BsddOptions {
  /**
   * Base URL for the bSDD API.
   * Default: 'https://api.bsdd.buildingsmart.org'
   *
   * Override this if you use a proxy (e.g. '/api/bsdd' for same-origin proxy).
   */
  apiBase?: string;
  /** Cache TTL in milliseconds. Default: 600000 (10 minutes) */
  cacheTtlMs?: number;
  /**
   * Maximum number of class entries to retain in the cache. When exceeded,
   * the least-recently-used entry is evicted. Default: 500.
   */
  maxCacheEntries?: number;
}

/** Timestamped entry stored in the bSDD response LRU cache. */
export interface BsddCacheEntry {
  data: BsddClassInfo;
  ts: number;
}

// ============================================================================
// Internal cache & HTTP helpers
// ============================================================================

export const IFC_DICTIONARY_URI =
  'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3';

// Cache helpers — operate on instance-scoped cache passed as argument

/** Retrieve a fresh entry from the LRU cache and mark it as most-recently-used. */
export function getCached(
  cache: Map<string, BsddCacheEntry>,
  key: string,
  ttl: number,
): BsddClassInfo | null {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.ts < ttl) {
    // Re-insert to mark as most-recently-used (Map preserves insertion order).
    cache.delete(key);
    cache.set(key, entry);
    return entry.data;
  }
  if (entry) cache.delete(key);
  return null;
}

/** Store a class entry in the bounded LRU cache, evicting oldest entries when full. */
export function setCache(
  cache: Map<string, BsddCacheEntry>,
  key: string,
  data: BsddClassInfo,
  maxEntries: number,
): void {
  // Re-insert moves an existing key to the most-recently-used position.
  cache.delete(key);
  // Evict the oldest (least-recently-used) entries until under the cap.
  while (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { data, ts: Date.now() });
}

/**
 * HTTP error thrown by the bSDD client. Carries the status code so callers
 * can distinguish "missing class" (404) from "rate-limited" (429) from
 * unexpected upstream failures.
 */
export class BsddHttpError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly retryAfterSeconds?: number;
  constructor(status: number, statusText: string, url: string, retryAfterSeconds?: number) {
    super(`bSDD API ${status}: ${statusText}`);
    this.name = 'BsddHttpError';
    this.status = status;
    this.statusText = statusText;
    this.url = url;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Parse numeric seconds or HTTP-date `Retry-After` values into non-negative seconds. */
export function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  // Clamp to a non-negative whole-second value. Malformed headers can
  // serve fractional or negative numbers; passing those upstream poisons
  // any retry-scheduling logic that expects a sane delay.
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds));
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) return Math.max(0, Math.round((dateMs - Date.now()) / 1000));
  return undefined;
}

/** Perform a JSON GET request against the bSDD REST API and throw `BsddHttpError` on failure. */
export async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new BsddHttpError(
      res.status,
      res.statusText,
      url,
      parseRetryAfter(res.headers.get('retry-after')),
    );
  }
  return res.json() as Promise<T>;
}

/** Normalize a raw bSDD property payload into a typed `BsddClassProperty`. */
export function mapProperty(p: Record<string, unknown>, isIfcStandard: boolean): BsddClassProperty {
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

/** Normalize a raw bSDD class response payload into a typed `BsddClassInfo`. */
export function mapClassResponse(raw: Record<string, unknown>, isIfcStandard: boolean): BsddClassInfo {
  const props = raw.classProperties as Array<Record<string, unknown>> | undefined;
  return {
    uri: String(raw.uri ?? ''),
    code: String(raw.code ?? raw.name ?? ''),
    name: String(raw.name ?? ''),
    definition: raw.definition ? String(raw.definition) : null,
    parentClassUri: raw.parentClassReference
      ? String((raw.parentClassReference as Record<string, unknown>).uri ?? '')
      : null,
    relatedIfcEntityNames: raw.relatedIfcEntityNames as string[] | null,
    classProperties: (props ?? []).map((p) => mapProperty(p, isIfcStandard)),
  };
}

/** Normalize a raw bSDD search hit payload into a `BsddSearchResult`. */
export function mapSearchResult(c: Record<string, unknown>): BsddSearchResult {
  return {
    uri: String(c.uri ?? ''),
    code: String(c.code ?? c.name ?? ''),
    name: String(c.name ?? ''),
    definition: c.definition ? String(c.definition) : null,
    dictionaryUri: String(c.dictionaryUri ?? ''),
  };
}
