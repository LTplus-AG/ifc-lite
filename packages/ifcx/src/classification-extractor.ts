/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classification extractor for IFCX.
 * Reads `ifclite::classifications` attributes into structured per-entity records
 * and emits matching `AssociatesClassification` edges in the relationship graph.
 */

import { RelationshipType, type RelationshipGraphBuilder } from '@ifc-lite/data';
import { IFCLITE_ATTR, type ComposedNode } from './types.js';

export interface ExtractedClassification {
  system?: string;
  identification?: string;
  name?: string;
  location?: string;
  description?: string;
}

const IFCX_CLASSIFICATIONS_SYMBOL = Symbol.for('ifc-lite.ifcx.classifications');

/** Attach extracted IFCX classifications to a parse result via a non-enumerable symbol. */
export function attachIfcxClassifications(
  target: object,
  classifications: ReadonlyMap<number, readonly ExtractedClassification[]> | undefined,
): void {
  if (!classifications || classifications.size === 0) return;
  Object.defineProperty(target, IFCX_CLASSIFICATIONS_SYMBOL, {
    value: classifications,
    enumerable: false,
  });
}

/** Preserve the non-enumerable classifications carrier across object-spread assembly. */
export function copyIfcxClassifications(source: object, target: object): void {
  const existing: unknown = Reflect.get(source, IFCX_CLASSIFICATIONS_SYMBOL);
  if (existing instanceof Map && existing.size > 0) {
    Object.defineProperty(target, IFCX_CLASSIFICATIONS_SYMBOL, {
      value: existing,
      enumerable: false,
    });
  }
}

/**
 * Extract structured classifications from `ifclite::classifications` attributes
 * on composed IFCX nodes, keyed by each entity's expressId.
 */
export function extractClassifications(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
): Map<number, ExtractedClassification[]> | undefined {
  let byEntity: Map<number, ExtractedClassification[]> | undefined;

  for (const node of composed.values()) {
    const expressId = pathToId.get(node.path);
    if (expressId === undefined) continue;
    const raw = node.attributes.get(IFCLITE_ATTR.CLASSIFICATIONS);
    if (!Array.isArray(raw)) continue;

    const refs: ExtractedClassification[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const ref = item as { system?: unknown; code?: unknown; uri?: unknown; description?: unknown };
      const system = typeof ref.system === 'string' && ref.system ? ref.system : undefined;
      const code = typeof ref.code === 'string' && ref.code ? ref.code : undefined;
      if (!code && !system) continue;
      refs.push({
        ...(system ? { system } : {}),
        ...(code ? { identification: code } : {}),
        ...(typeof ref.uri === 'string' && ref.uri ? { location: ref.uri } : {}),
        ...(typeof ref.description === 'string' && ref.description ? { description: ref.description } : {}),
      });
    }

    if (refs.length > 0) {
      byEntity ??= new Map();
      byEntity.set(expressId, refs);
    }
  }

  return byEntity;
}

/**
 * Emit `AssociatesClassification` edges from synthetic classification-reference
 * target IDs (allocated strictly above all entity expressIds) to each classified
 * entity so graph-based classification lookups and IDS applicability indexing
 * see IFCX classification membership alongside `resolvedClassifications`.
 */
export function addClassificationEdges(
  builder: RelationshipGraphBuilder,
  pathToId: Map<string, number>,
  classifications: ReadonlyMap<number, readonly ExtractedClassification[]> | undefined,
  nextRelId: number,
): number {
  if (!classifications || classifications.size === 0) return nextRelId;
  let nextRefId = 1;
  for (const id of pathToId.values()) {
    if (id >= nextRefId) nextRefId = id + 1;
  }
  const refIds = new Map<string, number>();
  let relId = nextRelId;
  for (const [entityId, refs] of classifications) {
    for (const ref of refs) {
      const key = `${ref.system ?? ''}\0${ref.identification ?? ''}\0${ref.location ?? ''}`;
      let refTargetId = refIds.get(key);
      if (refTargetId === undefined) {
        refTargetId = nextRefId++;
        refIds.set(key, refTargetId);
      }
      builder.addEdge(refTargetId, entityId, RelationshipType.AssociatesClassification, relId++);
    }
  }
  return relId;
}
