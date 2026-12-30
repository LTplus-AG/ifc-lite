/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GUID_PATTERN } from './types.js';
export { GUID_PATTERN } from './types.js';
export interface EntityAddress { modelId: string; expressId: number }
export interface LiveEntity extends EntityAddress { GlobalId: string }
export type Resolution = { status: 'resolved'; ref: EntityAddress } | { status: 'ambiguous'; candidates: EntityAddress[] }
  | { status: 'unmatched' | 'unscoped' | 'external' | 'invalid' };
export interface IdentityRecord { GlobalId?: unknown; modelRevision?: unknown; [key: string]: unknown }
export interface ResolverContext {
  /** Optional index of the same immutable entity snapshot, rebuilt when entities change. */
  entitiesByGlobalId?: ReadonlyMap<string, readonly LiveEntity[]>;
  entities: readonly LiveEntity[]; revisions: ReadonlyMap<string, string>; modelScope?: string;
}
export interface IdentityStrategy { id: string; resolve(record: IdentityRecord, context: ResolverContext): Resolution }
function isRevisionIdentifier(value: unknown): value is string { return typeof value === 'string' && Boolean(value.trim()); }
/** Generic revision identifiers are non-empty opaque strings; profiles may constrain them further. */
export function assertRevisionIdentifier(value: unknown): asserts value is string {
  if (!isRevisionIdentifier(value)) throw new Error('Revision identifier must be a non-empty string');
}

const globalIdPattern = new RegExp(GUID_PATTERN);

function resolveGlobalId(
  record: IdentityRecord,
  { entities, entitiesByGlobalId, revisions, modelScope }: ResolverContext,
  indexLinks: (() => ReadonlyMap<string, readonly LiveEntity[]>) | undefined = undefined,
): Resolution {
  if (record.GlobalId === undefined) return { status: 'external' };
  if (typeof record.GlobalId !== 'string' || !globalIdPattern.test(record.GlobalId)
    || (record.modelRevision !== undefined && !isRevisionIdentifier(record.modelRevision))) return { status: 'invalid' };
  const revisionModel = record.modelRevision ? revisions.get(String(record.modelRevision)) : undefined;
  if (record.modelRevision && !revisionModel) return { status: 'unscoped' };
  if (revisionModel && modelScope && revisionModel !== modelScope) return { status: 'unmatched' };
  const scope = revisionModel ?? modelScope;
  const index = entitiesByGlobalId ?? indexLinks?.();
  let first: EntityAddress | undefined;
  let unique: Map<string, EntityAddress> | undefined;
  for (const entity of (index ? index.get(record.GlobalId) ?? [] : entities)) {
    if (entity.GlobalId !== record.GlobalId || (scope && scope !== entity.modelId)) continue;
    const ref = { modelId: entity.modelId, expressId: entity.expressId };
    if (!first) {
      first = ref;
      continue;
    }
    unique ??= new Map([[`${first.modelId}:${first.expressId}`, first]]);
    unique.set(`${ref.modelId}:${ref.expressId}`, ref);
  }
  if (!unique) return first ? { status: 'resolved', ref: first } : { status: 'unmatched' };
  const candidates = [...unique.values()];
  return candidates.length === 1 ? { status: 'resolved', ref: candidates[0] } : { status: 'ambiguous', candidates };
}

export const IFC_GLOBAL_ID_STRATEGY: IdentityStrategy = {
  id: 'ifc-global-id', resolve: resolveGlobalId,
};
/** Strategies are explicit: never try increasingly permissive fallbacks after a failed match. */
export class ResolverRegistry {
  private readonly strategies = new Map<string, IdentityStrategy>();
  constructor(strategies: readonly IdentityStrategy[] = [IFC_GLOBAL_ID_STRATEGY]) { strategies.forEach(strategy => this.register(strategy)); }
  register(strategy: IdentityStrategy): void {
    if (!strategy.id || this.strategies.has(strategy.id)) throw new Error('Resolver strategy id must be unique');
    this.strategies.set(strategy.id, strategy);
  }
  resolve(strategyId: string, record: IdentityRecord, context: ResolverContext): Resolution {
    const strategy = this.strategies.get(strategyId);
    if (!strategy) throw new Error(`Unknown resolver strategy: ${strategyId}`);
    return strategy.resolve(record, context);
  }
  ids(): string[] { return [...this.strategies.keys()]; }
}
export function resolveResource(record: IdentityRecord, entities: readonly LiveEntity[], revisions: ReadonlyMap<string, string>, modelScope?: string): Resolution {
  return IFC_GLOBAL_ID_STRATEGY.resolve(record, { entities, revisions, modelScope });
}
/** Portable association references semantic revision and IFC GlobalId, never express ids. */
export interface ResourceIdentityLink { resourceId: string; modelRevision: string; GlobalId: string }
export function createResourceLinkStrategy(links: readonly ResourceIdentityLink[], id = 'resource-links'): IdentityStrategy {
  const byResource = new Map<string, ResourceIdentityLink[]>();
  for (const link of links) {
    assertRevisionIdentifier(link.modelRevision);
    if (!link.resourceId || !link.modelRevision || !globalIdPattern.test(link.GlobalId)) throw new Error('Invalid portable resource identity link');
    const bucket = byResource.get(link.resourceId);
    if (bucket) bucket.push({ ...link });
    else byResource.set(link.resourceId, [{ ...link }]);
  }
  return { id, resolve(record, context) {
    if (typeof record.id !== 'string') return { status: 'invalid' };
    const linked = byResource.get(record.id);
    if (!linked) return { status: 'external' };
    if (linked.length === 1) {
      const { GlobalId, modelRevision } = linked[0];
      const result = IFC_GLOBAL_ID_STRATEGY.resolve({ GlobalId, modelRevision }, context);
      if (result.status === 'invalid') return { status: 'unscoped' };
      if (result.status === 'external') return { status: 'unmatched' };
      return result;
    }
    // Several declared identities are alternatives, not permission to choose the first.
    // Only scan on the first in-scope lookup, and only retain requested ids.
    // A later resolve may see a different model even with the same context.
    let buckets: Map<string, LiveEntity[]> | undefined;
    const indexLinks = () => {
      if (!buckets) {
        buckets = new Map();
        for (const link of linked) buckets.set(link.GlobalId, []);
        for (const entity of context.entities) buckets.get(entity.GlobalId)?.push(entity);
      }
      return buckets;
    };
    let unscoped = false;
    const candidates = new Map<string, EntityAddress>();
    const add = (ref: EntityAddress) => candidates.set(`${ref.modelId}:${ref.expressId}`, ref);
    for (const link of linked) {
      const identity = { GlobalId: link.GlobalId, modelRevision: link.modelRevision };
      const result = IFC_GLOBAL_ID_STRATEGY.resolve === resolveGlobalId
        ? resolveGlobalId(identity, context, indexLinks)
        : IFC_GLOBAL_ID_STRATEGY.resolve(identity, context);
      if (result.status === 'invalid' || result.status === 'unscoped') unscoped = true;
      else if (result.status === 'resolved') add(result.ref);
      else if (result.status === 'ambiguous') result.candidates.forEach(add);
    }
    if (unscoped) return { status: 'unscoped' };
    const refs = [...candidates.values()];
    return refs.length === 1 ? { status: 'resolved', ref: refs[0] } : refs.length ? { status: 'ambiguous', candidates: refs } : { status: 'unmatched' };
  } };
}
/** Map named domain identity fields explicitly, retaining the same safe IFC strategy. */
export function createProfileMappingStrategy(id: string, fields: { GlobalId: string; modelRevision?: string }): IdentityStrategy {
  if (!id || !fields.GlobalId) throw new Error('Profile identity mapping needs a strategy id and GlobalId field');
  return { id, resolve(record, context) {
    return IFC_GLOBAL_ID_STRATEGY.resolve({ GlobalId: record[fields.GlobalId], modelRevision: fields.modelRevision ? record[fields.modelRevision] : undefined }, context);
  } };
}
