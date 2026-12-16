/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextCatalog } from './types.js';

const MAX_BYTES = 256 * 1024;
function fail(message: string): never { throw new TypeError(`Invalid context catalog: ${message}`); }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) fail('expected plain object');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key)) || keys.some(key => !(key in record))) fail(`expected exactly ${keys.join(', ')}`);
  return record;
}
function str(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) fail('expected bounded nonempty string');
}
function nullable(value: unknown): void { if (value !== null) str(value); }
function one(value: unknown, allowed: readonly unknown[]): void { if (!allowed.includes(value)) fail(`expected ${allowed.join('|')}`); }
function list(value: unknown, max: number, check: (item: unknown) => void): void {
  if (!Array.isArray(value) || value.length > max) fail(`expected array of at most ${max}`);
  for (const item of value) check(item);
}
function isValidAxes(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 3) return false;
  return value[0] === 'east' && ((value[1] === 'north' && value[2] === 'up') || (value[1] === 'up' && value[2] === 'south'));
}
export function assertContextBounds(value: unknown): asserts value is ContextBounds {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(v => typeof v === 'number' && Number.isFinite(v))) fail('expected finite WGS84 bounds');
  const [w, s, e, n] = value;
  if (w < -180 || e > 180 || s < -90 || n > 90 || w >= e || s >= n) fail('invalid WGS84 bounds (split antimeridian extents)');
}
/** Strict, bounded JSON schema validation. No executable descriptor fields or adapter imports. */
export function parseContextCatalog(input: unknown): ContextCatalog {
  // String input is bounded before parsing. Object input is serialized only after structural checks.
  if (typeof input === 'string') {
    if (input.length > MAX_BYTES) fail('catalog exceeds byte budget');
    input = JSON.parse(input);
  }
  const catalog = object(input, ['schemaVersion', 'revision', 'datasets']);
  one(catalog.schemaVersion, [1]); str(catalog.revision);
  const identities = new Set<string>();
  list(catalog.datasets, 64, value => {
    const d = object(value, ['providerId', 'datasetId', 'adapterId', 'adapterRevision', 'sourceRevision', 'release', 'layers', 'coverage', 'status', 'health', 'requiredCapabilities', 'frame', 'attribution', 'policyId', 'rights', 'endpoint', 'quality', 'priority', 'expectedWork']);
    for (const key of ['providerId', 'datasetId', 'adapterRevision', 'sourceRevision', 'policyId']) str(d[key]);
    const identity = `${d.providerId}/${d.datasetId}`;
    if (identities.has(identity)) fail('duplicate dataset identity'); identities.add(identity);
    str(d.adapterId); nullable(d.release);
    list(d.layers, 4, v => one(v, ['terrain', 'parcel', 'buildings', 'vegetation']));
    if (!Array.isArray(d.layers) || !d.layers.length) fail('dataset needs a layer');
    const coverage = object(d.coverage, ['bounds', 'confidence']);
    list(coverage.bounds, 16, assertContextBounds); one(coverage.confidence, ['verified', 'hint', 'unknown', 'no-data']);
    one(d.status, ['supported', 'experimental', 'degraded', 'retired']); one(d.health, ['available', 'unknown', 'unavailable']);
    list(d.requiredCapabilities, 16, str);
    const frame = object(d.frame, ['crs', 'verticalCrs', 'horizontalUnitToMetres', 'verticalUnitToMetres', 'axes']);
    nullable(frame.crs); nullable(frame.verticalCrs);
    for (const key of ['horizontalUnitToMetres', 'verticalUnitToMetres']) {
      const v = frame[key]; if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) fail('invalid unit');
    }
    if (frame.axes !== null && !isValidAxes(frame.axes)) fail('invalid axes');
    list(d.attribution, 16, value => {
      const a = object(value, ['datasetId', 'text', 'licence', 'termsUrl', 'restrictions', 'termsVerifiedOn']);
      for (const key of ['datasetId', 'text', 'licence', 'termsUrl']) str(a[key]);
      list(a.restrictions, 16, str); nullable(a.termsVerifiedOn);
    });
    const rights = object(d.rights, ['display', 'analysis', 'export', 'offline', 'cache']);
    for (const permission of Object.values(rights)) one(permission, ['allow', 'deny', 'unknown']);
    const endpoint = object(d.endpoint, ['urls', 'hosts', 'credentialScope']);
    list(endpoint.hosts, 16, host => { str(host); if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(host)) fail('invalid exact host'); });
    list(endpoint.urls, 16, url => {
      str(url); const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password || !Array.isArray(endpoint.hosts) || !endpoint.hosts.includes(parsed.hostname)) fail('endpoint outside scoped hosts');
    });
    nullable(endpoint.credentialScope);
    const quality = object(d.quality, ['geometry', 'placement', 'acquiredOn']);
    str(quality.geometry); one(quality.placement, ['verified', 'declared', 'unknown']); nullable(quality.acquiredOn);
    for (const key of ['priority', 'expectedWork']) if (typeof d[key] !== 'number' || !Number.isFinite(d[key]) || (key === 'expectedWork' && d[key] < 0)) fail('invalid ranking number');
  });
  if (new TextEncoder().encode(JSON.stringify(catalog)).length > MAX_BYTES) fail('catalog exceeds byte budget');
  // Validation above establishes the complete schema; cloning prevents caller mutation of pinned plans.
  const cloned: unknown = structuredClone(catalog);
  return cloned as ContextCatalog;
}
