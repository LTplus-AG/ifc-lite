/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The bounds on one model's typing and definition relationships (#9192). The largest real models
 * in the fixture manifest need 92,432 rows (BWK) and 140,475 references (Holter); a first read
 * there takes about 0.1 s through the graph. A store the graph cannot vouch for reads every row
 * from source (about 45 us each on those models), so the row bound also caps that walk near 6 s.
 */
export const MAX_RELATIONSHIPS = 131_072;
export const MAX_RELATION_REFERENCES = 262_144;
/**
 * The row bound before #9192 raised it, kept for the store emitted before the definition edges
 * exist. The viewer makes that store active at spatial-ready time (`onSpatialReady`) while property
 * parsing goes on; its graph has typing edges but no definition edges, so every definition
 * relationship there is read from source. The Properties panel runs this walk synchronously in
 * render (useInheritedTypeQuantities), on the UI thread. Past this many rows that store refuses as
 * still loading, without reading a relationship, and the full store answers once it replaces it.
 * Measured there on a first selection: Holter 1.6-1.7 s and BWK 1.6 s to answer, against 1.3-1.4 s
 * and 1.1-1.2 s for the refusal at this bound before #9192. Below it the early store still answers.
 */
export const LOADING_ROW_LIMIT = 65_536;

export interface TypeAssignmentBounds {
  readonly maxRelationships: number;
  readonly maxReferences: number;
  readonly loadingRowLimit: number;
}

export const DEFAULT_TYPE_ASSIGNMENT_BOUNDS: TypeAssignmentBounds = {
  maxRelationships: MAX_RELATIONSHIPS,
  maxReferences: MAX_RELATION_REFERENCES,
  loadingRowLimit: LOADING_ROW_LIMIT,
};

export type CurrentQuantityRefusalKind = 'malformed' | 'resource-limit';

export class CurrentQuantityRefusal extends Error {
  readonly kind: CurrentQuantityRefusalKind;
  constructor(message: string, kind: CurrentQuantityRefusalKind = 'malformed') {
    super(message);
    this.kind = kind;
  }
}

export function isResourceLimitRefusalMessage(message: string): boolean {
  return message.includes('exceed the read limit')
    || message.includes('exceeds the read limit')
    || message.includes('still loading (more than ');
}

export function isResourceLimitRefusal(error: unknown): boolean {
  return error instanceof CurrentQuantityRefusal
    && (error.kind === 'resource-limit' || isResourceLimitRefusalMessage(error.message));
}

function ownDataProperty(target: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor && 'value' in descriptor ? { ok: true, value: descriptor.value } : { ok: false };
}

function typedWrapperTag(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object') {
    const literal = ownDataProperty(value, 'literal');
    if (literal.ok && typeof literal.value === 'string') return literal.value;
  }
  return null;
}

function wrappedTargetList(value: unknown): { list: readonly unknown[]; charge: number } | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length === 2) {
    const first = ownDataProperty(value, 0);
    const second = first.ok ? ownDataProperty(value, 1) : undefined;
    const tag = first.ok ? typedWrapperTag(first.value) : null;
    if (tag !== null && second?.ok && Array.isArray(second.value)) {
      return {
        list: second.value,
        charge: tag.toUpperCase() === 'IFCPROPERTYSETDEFINITIONSET'
          ? second.value.length
          : Math.max(value.length, second.value.length),
      };
    }
  }
  return undefined;
}

/** Bound inventory work independently of the effective edge count. Even a
 * malformed or discarded relationship can require a full member or target scan. */
export class RelationshipReadBudget {
  private remaining: number;
  private readonly limit: number;

  constructor(limit = MAX_RELATION_REFERENCES) {
    this.limit = limit;
    this.remaining = limit;
  }

  /** Refuse a row holding any aggregate besides its members and targets. */
  readonly chargeMembers = (attributes: readonly unknown[]) => {
    const isCharged = this.charge(attributes);
    return (array: readonly unknown[]): boolean => {
      if (!isCharged(array)) throw new CurrentQuantityRefusal('Unexpected aggregate in a type relationship');
      return true;
    };
  };

  /** Read a deeper aggregate as an empty list. Property recovery can then see
   * that a member is malformed without losing the row's readable members. */
  readonly chargeReadableMembers = (attributes: readonly unknown[]) => this.charge(attributes);

  private charge(attributes: readonly unknown[]): (array: readonly unknown[]) => boolean {
    const members = Array.isArray(attributes[4]) ? attributes[4].length : 0;
    const target = attributes[5];
    const wrapped = wrappedTargetList(target);
    const targets = wrapped?.charge ?? (Array.isArray(target) ? target.length : 0);
    const charge = Math.max(members, targets);
    if (charge > this.remaining) {
      throw new CurrentQuantityRefusal(`Native type relationship references exceed the read limit of ${this.limit} references`, 'resource-limit');
    }
    this.remaining -= charge;
    // Only these arrays were charged. Callers reject or skip deeper arrays before
    // allocating or scanning them, without a second pass through accessor-backed lists.
    return array => array === attributes[4] || array === target || array === wrapped?.list;
  }
}
