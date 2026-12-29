/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SiteContextFormatError } from './glb-frame.js';

export function requireCondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new SiteContextFormatError(message);
}

export function object(value: unknown, name: string): Record<string, unknown> {
  requireCondition(typeof value === 'object' && value !== null && !Array.isArray(value), `${name} must be an object`);
  requireCondition(Reflect.ownKeys(value).length <= 100_000, `${name} has too many properties`);
  const prototype: unknown = Object.getPrototypeOf(value);
  requireCondition(prototype === Object.prototype || prototype === null, `${name} must be a plain object`);
  // Accessors are not JSON declarations and may change between validation and encoding.
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    requireCondition('value' in descriptor, `${name} must not contain accessors`);
  }
  return value as Record<string, unknown>;
}

export function array(value: unknown, name: string, cap = 100_000): unknown[] {
  requireCondition(Array.isArray(value) && value.length <= cap, `${name} must be an array with at most ${cap} entries`);
  requireCondition(Object.getPrototypeOf(value) === Array.prototype, `${name} must be a plain array`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const [key, descriptor] of Object.entries(descriptors)) {
    requireCondition('value' in descriptor && (key === 'length' || /^(0|[1-9]\d*)$/.test(key)), `${name} must contain only array elements`);
  }
  return value;
}

export function string(value: unknown, name: string, nonempty = true): asserts value is string {
  requireCondition(typeof value === 'string' && value.length <= 1_000_000 && (!nonempty || value.trim().length > 0), `${name} must be ${nonempty ? 'a nonempty' : 'a'} string`);
}

export function finite(value: unknown, name: string): asserts value is number {
  requireCondition(typeof value === 'number' && Number.isFinite(value), `${name} must be finite`);
}

export function epsg(value: unknown, name: string): void {
  if (value === null) return;
  string(value, name);
  requireCondition(/^EPSG:[1-9]\d{0,8}$/.test(value), `${name} must be a canonical numeric EPSG identifier or null`);
}

/** Shared validation budget bounds DAG expansion as well as individual JSON trees. */
export const SNAPSHOT_METADATA_WORK_LIMIT = 2_000_000;
/** What each feature adds to that limit. */
export const FEATURE_METADATA_WORK_LIMIT = 4_000;

export interface ValidationBudget { remaining: number; /** What is measured, for the message. */ readonly of?: string }
export function spend(budget: ValidationBudget, amount: number): void {
  budget.remaining -= amount;
  requireCondition(budget.remaining >= 0, `${budget.of ?? 'snapshot'} exceeds validation work budget`);
}

/** Every feature brings its own outline and source records, so a dense city earns a larger allowance. */
export function metadataBudget(layers: unknown): ValidationBudget {
  const features = (Array.isArray(layers) ? layers : [])
    .reduce((count: number, layer: { features?: unknown } | null) => count + (Array.isArray(layer?.features) ? layer.features.length : 0), 0);
  return { remaining: Math.min(64_000_000, SNAPSHOT_METADATA_WORK_LIMIT + FEATURE_METADATA_WORK_LIMIT * features), of: 'snapshot metadata (attributes and provenance)' };
}

/** The JSON of a GLB also holds names, ids and issues, which the snapshot validation does not charge: 16,000,000 on top. */
export function glbMetadataBudget(layers: unknown): ValidationBudget {
  return { remaining: metadataBudget(layers).remaining + 16_000_000, of: 'snapshot metadata (attributes, provenance, names and issues)' };
}

/** Iterative path-scoped cycle detection accepts shared JSON objects without recursion. */
export function jsonObject(value: unknown, name: string, budget: ValidationBudget): void {
  object(value, name);
  const ancestors = new Set<object>();
  const stack: { value: unknown; depth: number; leave?: boolean }[] = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const entry = stack.pop()!;
    if (entry.leave) { ancestors.delete(entry.value as object); continue; }
    spend(budget, 1);
    requireCondition(entry.depth <= 128, `${name} exceeds JSON depth limit`);
    const current = entry.value;
    if (current === null || typeof current === 'boolean') continue;
    if (typeof current === 'string') { string(current, name, false); spend(budget, current.length); continue; }
    if (typeof current === 'number') { finite(current, name); continue; }
    requireCondition(typeof current === 'object' && current !== null, `${name} must contain only JSON values`);
    requireCondition(!ancestors.has(current), `${name} contains a cycle`);
    const children = Array.isArray(current) ? array(current, name) : Object.entries(object(current, name)).map(([key, value]) => {
      spend(budget, key.length); return value;
    });
    spend(budget, children.length);
    ancestors.add(current);
    stack.push({ value: current, depth: entry.depth, leave: true });
    for (let i = children.length - 1; i >= 0; i--) stack.push({ value: children[i], depth: entry.depth + 1 });
  }
}
