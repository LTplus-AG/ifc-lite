/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { NodeKind, PayloadForKind, ResolvedNode } from './node-hash.js';

/** A node whose hash is a literal function of its own payload — no DAG
 *  children. `geometry-mesh` and `property-set` payloads never reference
 *  other nodes, so they are always leaves in practice, but this is a runtime
 *  distinction (presence of `payload` vs `buildPayload`), not a type-level
 *  restriction to those two kinds. */
export interface LeafNodeSpec<K extends NodeKind = NodeKind> {
  id: string;
  kind: K;
  payload: PayloadForKind<K>;
}

/** A node whose payload is assembled from its children's CURRENT hashes.
 *  `buildPayload` is called with a map from child id to that child's
 *  currently-stored hash (already up to date, since children are always
 *  processed before parents — see `ProvenanceDag.build`). */
export interface CompositeNodeSpec<K extends NodeKind = NodeKind> {
  id: string;
  kind: K;
  /** DAG edges: every node id this node's payload references. Order does not
   *  matter to the engine (node-hash-v0's own composite encodings sort their
   *  child references before hashing, spec §3.2) but IS passed through
   *  verbatim to `buildPayload` via the map keys, so callers can iterate
   *  `children` in whatever order they authored it. */
  children: readonly string[];
  buildPayload: (childHashes: ReadonlyMap<string, string>) => PayloadForKind<K>;
}

export type NodeSpec<K extends NodeKind = NodeKind> = LeafNodeSpec<K> | CompositeNodeSpec<K>;

/** Distributive (per-kind) unions of the spec shapes. These are what
 *  `ProvenanceDag.addNode` accepts: unlike `NodeSpec<NodeKind>` — whose
 *  payload union is detached from `kind`, so a property-set payload labeled
 *  `geometry-mesh` type-checks — each member of these unions keeps the
 *  kind/payload pairing intact, making a mismatched registration a compile
 *  error. */
export type AnyLeafNodeSpec = { [K in NodeKind]: LeafNodeSpec<K> }[NodeKind];
export type AnyCompositeNodeSpec = { [K in NodeKind]: CompositeNodeSpec<K> }[NodeKind];
export type AnyNodeSpec = AnyLeafNodeSpec | AnyCompositeNodeSpec;

function isComposite<K extends NodeKind>(spec: NodeSpec<K>): spec is CompositeNodeSpec<K> {
  return 'buildPayload' in spec;
}

/** The stored, still-correlated content of a node: a discriminated
 *  {@link ResolvedNode} pair for leaves, or a builder producing one for
 *  composites. Built per kind in `ProvenanceDag.addNode` so the
 *  kind/payload relationship established by {@link AnyNodeSpec} survives
 *  internal storage and hashing dispatches without casts. */
type StoredContent =
  | { resolved: ResolvedNode; buildResolved?: undefined }
  | { resolved?: undefined; buildResolved: (childHashes: ReadonlyMap<string, string>) => ResolvedNode };

export function storeSpec(spec: AnyNodeSpec): StoredContent {
  switch (spec.kind) {
    case 'geometry-mesh':
      return isComposite(spec)
        ? { buildResolved: (ch) => ({ kind: 'geometry-mesh', payload: spec.buildPayload(ch) }) }
        : { resolved: { kind: 'geometry-mesh', payload: spec.payload } };
    case 'property-set':
      return isComposite(spec)
        ? { buildResolved: (ch) => ({ kind: 'property-set', payload: spec.buildPayload(ch) }) }
        : { resolved: { kind: 'property-set', payload: spec.payload } };
    case 'relationship':
      return isComposite(spec)
        ? { buildResolved: (ch) => ({ kind: 'relationship', payload: spec.buildPayload(ch) }) }
        : { resolved: { kind: 'relationship', payload: spec.payload } };
    case 'layer':
      return isComposite(spec)
        ? { buildResolved: (ch) => ({ kind: 'layer', payload: spec.buildPayload(ch) }) }
        : { resolved: { kind: 'layer', payload: spec.payload } };
    case 'element':
      return isComposite(spec)
        ? { buildResolved: (ch) => ({ kind: 'element', payload: spec.buildPayload(ch) }) }
        : { resolved: { kind: 'element', payload: spec.payload } };
    default: {
      const exhaustive: never = spec;
      throw new Error(`ProvenanceDag: unknown node kind: ${String((exhaustive as AnyNodeSpec).kind)}`);
    }
  }
}

export interface InternalNode {
  id: string;
  kind: NodeKind;
  children: readonly string[];
  /** Leaf: the discriminated (kind, payload) pair — see {@link StoredContent}. */
  resolved?: ResolvedNode;
  /** Composite: builds the discriminated pair from the child hashes. */
  buildResolved?: (childHashes: ReadonlyMap<string, string>) => ResolvedNode;
  hash?: string;
}

/** Telemetry for one `recompute()` call (spec-required shape:
 *  `{recomputed, cacheHits, hitRate}`, plus a few fields useful for
 *  debugging/scorecards that don't change the contract). */
export interface RecomputeTelemetry {
  /** Nodes whose hash was actually recomputed this call (the dirty set, in
   *  dependency order). */
  recomputed: number;
  /** `totalNodes - recomputed` — nodes whose hash was reused as-is. */
  cacheHits: number;
  /** `cacheHits / totalNodes` (1 when the DAG is empty). */
  hitRate: number;
  /** Total node count in the DAG at the time of this call. */
  totalNodes: number;
  /** The ids that were recomputed, in the order they were processed
   *  (children before parents). */
  recomputedNodeIds: readonly string[];
  /** Wall-clock time this `recompute()` call took, milliseconds. */
  elapsedMs: number;
}
