/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * bim.bsdd — buildingSMART Data Dictionary (bSDD) integration
 *
 * Provides access to the bSDD REST API for discovering schema-defined
 * property sets, properties, and classifications for IFC entity types.
 *
 * The bSDD is the canonical source for IFC property definitions,
 * quantity sets, and related dictionaries (Uniclass, OmniClass, etc.).
 *
 * @see https://app.swaggerhub.com/apis/buildingSMART/Dictionaries/v1
 */

import {
  BsddHttpError,
  IFC_DICTIONARY_URI,
  fetchJson,
  getCached,
  mapClassResponse,
  mapProperty,
  mapSearchResult,
  setCache,
  type BsddCacheEntry,
  type BsddClassInfo,
  type BsddClassProperty,
  type BsddOptions,
  type BsddSearchResult,
} from './bsdd-client.js';

export { BsddHttpError };
export type {
  BsddClassProperty,
  BsddClassInfo,
  BsddSearchResult,
  BsddOptions,
};

// ============================================================================
// BsddNamespace
// ============================================================================

/**
 * bim.bsdd — buildingSMART Data Dictionary lookup
 *
 * Discover schema-defined properties, quantities, and classifications
 * for any IFC entity type from the bSDD REST API.
 *
 * ```ts
 * const info = await bim.bsdd.fetchClassInfo('IfcWall');
 * for (const prop of info.classProperties) {
 *   console.log(prop.propertySet, prop.name, prop.dataType);
 * }
 * ```
 */
export class BsddNamespace {
  private apiBase: string;
  private cache = new Map<string, BsddCacheEntry>();
  private cacheTtl: number;
  private maxCacheEntries: number;

  constructor(options?: BsddOptions) {
    this.apiBase = options?.apiBase ?? 'https://api.bsdd.buildingsmart.org';
    this.cacheTtl = options?.cacheTtlMs ?? 10 * 60 * 1000;
    // Clamp to a positive integer: 0/negative/NaN would break the bounded
    // eviction loop in setCache (and silently disable the LRU cap).
    const rawMax = options?.maxCacheEntries ?? 500;
    this.maxCacheEntries = Number.isFinite(rawMax) ? Math.max(1, Math.floor(rawMax)) : 500;
  }

  // --------------------------------------------------------------------------
  // URI helpers
  // --------------------------------------------------------------------------

  /** Build the bSDD class URI for an IFC entity type. */
  ifcClassUri(ifcType: string): string {
    return `${IFC_DICTIONARY_URI}/class/${ifcType}`;
  }

  /** Build the bSDD search URL for an IFC entity type (for browser links). */
  ifcClassUrl(ifcType: string): string {
    return `https://search.bsdd.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${ifcType}`;
  }

  // --------------------------------------------------------------------------
  // Class info
  // --------------------------------------------------------------------------

  /**
   * Fetch full class info (including properties) for an IFC entity type.
   *
   * Results are cached for 10 minutes (configurable).
   * Returns null if bSDD has no data for this type (HTTP 404). Other HTTP
   * failures — most importantly 429 rate-limits — are re-thrown as
   * `BsddHttpError` so callers can react instead of silently treating them
   * as "missing".
   */
  async fetchClassInfo(ifcType: string): Promise<BsddClassInfo | null> {
    const uri = this.ifcClassUri(ifcType);
    // Namespaced: shares `this.cache` with fetchClassByUri, which marks classes non-standard.
    const cacheKey = `std:${uri}`;
    const cached = getCached(this.cache, cacheKey, this.cacheTtl);
    if (cached) return cached;

    let raw: Record<string, unknown>;
    try {
      raw = await fetchJson<Record<string, unknown>>(
        `${this.apiBase}/api/Class/v1?Uri=${encodeURIComponent(uri)}&IncludeClassProperties=true&IncludeClassRelations=true`,
      );
    } catch (err) {
      if (err instanceof BsddHttpError && err.status === 404) return null;
      throw err;
    }

    let info = mapClassResponse(raw, true);

    // Fallback: empty inline classProperties tries the paginated endpoint (non-fatal on failure).
    if (info.classProperties.length === 0) {
      try {
        const propsRaw = await fetchJson<Record<string, unknown>>(
          `${this.apiBase}/api/Class/Properties/v1?ClassUri=${encodeURIComponent(uri)}`,
        );
        const propsList = propsRaw.classProperties as Array<Record<string, unknown>> | undefined;
        if (propsList && propsList.length > 0) {
          info = { ...info, classProperties: propsList.map((p) => mapProperty(p, true)) };
        }
      } catch (err) {
        // Non-fatal — the primary call already succeeded. Logged because the
        // partial (no classProperties) result gets cached until the entry expires.
        console.warn(`[bsdd] classProperties fallback failed for ${uri}; caching partial result:`, err);
      }
    }

    setCache(this.cache, cacheKey, info, this.maxCacheEntries);
    return info;
  }

  /**
   * Fetch class info by full bSDD URI (not just IFC type name).
   * Useful for non-IFC dictionaries (Uniclass, OmniClass, etc.).
   */
  async fetchClassByUri(classUri: string): Promise<BsddClassInfo | null> {
    const cacheKey = `any:${classUri}`; // see fetchClassInfo's cache-key note
    const cached = getCached(this.cache, cacheKey, this.cacheTtl);
    if (cached) return cached;

    try {
      const raw = await fetchJson<Record<string, unknown>>(
        `${this.apiBase}/api/Class/v1?Uri=${encodeURIComponent(classUri)}&IncludeClassProperties=true`,
      );
      const info = mapClassResponse(raw, false);
      setCache(this.cache, cacheKey, info, this.maxCacheEntries);
      return info;
    } catch (err) {
      if (err instanceof BsddHttpError && err.status === 404) return null;
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Search
  // --------------------------------------------------------------------------

  /**
   * Search bSDD for classes related to an IFC entity type across all dictionaries.
   *
   * Returns lightweight results. Use `fetchClassByUri()` on a specific result
   * to get full property details.
   */
  async searchRelatedClasses(ifcType: string): Promise<BsddSearchResult[]> {
    try {
      const raw = await fetchJson<{ classes?: Array<Record<string, unknown>> }>(
        `${this.apiBase}/api/Class/Search/v1?SearchText=${encodeURIComponent(ifcType)}&RelatedIfcEntities=${encodeURIComponent(ifcType)}`,
      );
      return (raw.classes ?? []).map(mapSearchResult);
    } catch (err) {
      if (err instanceof BsddHttpError && err.status === 404) return [];
      throw err;
    }
  }

  /**
   * Free-text search across all bSDD dictionaries.
   */
  async search(query: string): Promise<BsddSearchResult[]> {
    try {
      const raw = await fetchJson<{ classes?: Array<Record<string, unknown>> }>(
        `${this.apiBase}/api/Class/Search/v1?SearchText=${encodeURIComponent(query)}`,
      );
      return (raw.classes ?? []).map(mapSearchResult);
    } catch (err) {
      if (err instanceof BsddHttpError && err.status === 404) return [];
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Property helpers
  // --------------------------------------------------------------------------

  /**
   * Get only the property sets (Pset_*) for an IFC type.
   * Groups properties by their propertySet name.
   */
  async getPropertySets(ifcType: string): Promise<Map<string, BsddClassProperty[]>> {
    const info = await this.fetchClassInfo(ifcType);
    if (!info) return new Map();

    const result = new Map<string, BsddClassProperty[]>();
    for (const prop of info.classProperties) {
      const pset = prop.propertySet;
      if (!pset || pset.startsWith('Qto_')) continue;
      const list = result.get(pset);
      if (list) list.push(prop);
      else result.set(pset, [prop]);
    }
    return result;
  }

  /**
   * Get only the quantity sets (Qto_*) for an IFC type.
   * Groups quantities by their propertySet name.
   */
  async getQuantitySets(ifcType: string): Promise<Map<string, BsddClassProperty[]>> {
    const info = await this.fetchClassInfo(ifcType);
    if (!info) return new Map();

    const result = new Map<string, BsddClassProperty[]>();
    for (const prop of info.classProperties) {
      const pset = prop.propertySet;
      if (!pset || !pset.startsWith('Qto_')) continue;
      const list = result.get(pset);
      if (list) list.push(prop);
      else result.set(pset, [prop]);
    }
    return result;
  }

  /**
   * Get entity-level attributes (properties with no propertySet).
   */
  async getEntityAttributes(ifcType: string): Promise<BsddClassProperty[]> {
    const info = await this.fetchClassInfo(ifcType);
    if (!info) return [];
    return info.classProperties.filter((p) => p.propertySet === null);
  }

  // --------------------------------------------------------------------------
  // Data type helpers
  // --------------------------------------------------------------------------

  /** Map bSDD dataType string to a human-friendly label. */
  dataTypeLabel(dt: string | null): string {
    if (!dt) return 'String';
    const lower = dt.toLowerCase();
    if (lower === 'boolean') return 'Boolean';
    if (lower === 'real' || lower === 'number') return 'Real';
    if (lower === 'integer') return 'Integer';
    if (lower === 'string' || lower === 'character') return 'String';
    return dt;
  }

  // --------------------------------------------------------------------------
  // Cache management
  // --------------------------------------------------------------------------

  /** Clear the bSDD cache. */
  clearCache(): void {
    this.cache.clear();
  }

  /** Get cache statistics. */
  cacheStats(): { entries: number; oldestMs: number } {
    let oldest = Date.now();
    for (const entry of this.cache.values()) {
      if (entry.ts < oldest) oldest = entry.ts;
    }
    return { entries: this.cache.size, oldestMs: this.cache.size > 0 ? Date.now() - oldest : 0 };
  }
}
