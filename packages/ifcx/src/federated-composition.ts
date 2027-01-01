/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Federated Composition Engine for IFCX
 *
 * Composes multiple IFCX files (layers) into a unified stage using
 * USD-inspired layer semantics:
 * - Higher layers (lower index) have stronger opinions
 * - Attributes merge with strongest layer winning
 * - Children accumulate across layers
 * - null values remove attributes/children; a removed child no edge holds
 *   any more leaves with its subtree (see removed-children.ts)
 * - Inheritance is resolved across layer boundaries
 */

import { type IfcxLayer, LayerStack, layerPaths } from './layer-stack.js';
import { PathIndex, composedPathIndex } from './path-resolver.js';
import { resolveChildPaths, warnMissingReferences } from './composition-paths.js';
import { composeInheritance } from './federated-inheritance.js';
import { applyTombstones } from './tombstones.js';
import { dropRemovedChildren, mergeChildren, mergeInherits, noLostEdges, noteLostAliases, type LostEdges } from './removed-children.js';
import { recordLayerOpinions } from './opinions.js';
import { rememberOwn, transferOwn } from './param/carrier.js';
import { inheritsField } from './definitions.js';
import { pathsLeftOut, reportLeftOut } from './child-names.js';
import type {
  ComposeOptions, ComposedNodeWithSources, FederatedCompositionResult, PreComposedNode,
} from './federated-types.js';

export type { ComposeOptions, ComposedNodeWithSources, FederatedCompositionResult } from './federated-types.js';

/**
 * Compose multiple IFCX layers into a unified stage.
 *
 * Algorithm:
 * 1. Select enabled layers in strength order
 * 2. Collect all unique paths
 * 3. For each path, merge nodes from all layers (strongest first)
 * 4. Resolve inheritance references (may cross layers)
 * 5. Build the tree, apply deletions and index the surviving edges
 */
export function composeFederated(
  layerStack: LayerStack,
  options: ComposeOptions = {}
): FederatedCompositionResult {
  return composeLayers(snapshotLayers(layerStack).layers, options);
}

/** Pin order, names and strength before calling user code. Parsed node indices
 * and buffers are shared, just as they are when adding an overlay (#15115). */
export function snapshotLayers(stack: LayerStack) {
  const layers: IfcxLayer[] = [];
  let totalSize = 0;
  for (const layer of stack.getLayers()) {
    totalSize += layer.buffer.byteLength;
    if (layer.enabled) layers.push({ ...layer });
  }
  return { layers, totalSize };
}

export function composeLayers(layers: IfcxLayer[], options: ComposeOptions): FederatedCompositionResult {
  const { onProgress, maxInheritDepth = 10, retainOpinions = false } = options;

  onProgress?.('indexing', 0);

  if (layers.length === 0) {
    return {
      composed: new Map(),
      pathIndex: new PathIndex(),
      roots: [],
      stats: {
        totalNodes: 0,
        layersUsed: 0,
        inheritanceResolutions: 0,
        crossLayerReferences: 0,
      },
    };
  }

  onProgress?.('indexing', 100);
  onProgress?.('merging', 0);

  // Phase 1: Collect and merge all nodes by path
  const preComposed = new Map<string, PreComposedNode>();
  const lostEdges = noLostEdges();
  const leftOut = pathsLeftOut(layers);
  const allPaths = layerPaths(layers);
  let pathCount = 0;
  const totalPaths = allPaths.size;

  for (const path of allPaths) {
    // An entry whose path is made of child names is a reference, not a node.
    if (leftOut.has(path)) continue;

    const pre = mergeNodesForPath(path, layers, retainOpinions, lostEdges);
    rememberOwn(pre, pre);
    preComposed.set(path, pre);

    pathCount++;
    if (pathCount % 100 === 0) {
      onProgress?.('merging', Math.round((pathCount / totalPaths) * 100));
    }
  }

  onProgress?.('merging', 100);
  onProgress?.('inheritance', 0);

  noteLostAliases(preComposed, lostEdges);

  // Phase 2: Resolve inheritance, retaining the authored carrier edges on rebuild.
  const { inheritanceResolutions, crossLayerReferences } = composeInheritance(
    preComposed, maxInheritDepth, path => {
      // The lost edges are noted already, and settled for aliases.
      const pre = mergeNodesForPath(path, layers, retainOpinions, noLostEdges());
      rememberOwn(pre, pre);
      return pre;
    },
  );

  // Resolve child aliases from the actual merged fields, including masks.
  // Walking raw templates again would bypass maxInheritDepth.
  resolveChildPaths(preComposed, 0);
  onProgress?.('inheritance', 100);
  onProgress?.('tree', 0);

  // Phase 3: Build composed tree
  const composed = new Map<string, ComposedNodeWithSources>();
  reportLeftOut(composed, leftOut);
  const layerById = new Map<string, IfcxLayer>();
  for (const layer of layers) {
    if (!layerById.has(layer.id)) layerById.set(layer.id, layer);
  }
  const visiting = new Set<string>();

  for (const path of preComposed.keys()) {
    if (!composed.has(path)) {
      composeNode(path, preComposed, composed, visiting, layerById);
    }
  }

  onProgress?.('tree', 100);

  // Phase 4: Apply deletion overlays. Attribute merging already resolved
  // the strongest `ifclite::deleted` opinion per path; here tombstoned
  // nodes and their subtrees are removed (stronger layers can resurrect
  // with `ifclite::deleted: false`).
  applyTombstones(composed);
  // A child that only `null` took from its parents goes too, and is no root (#14459).
  dropRemovedChildren(composed, lostEdges);
  warnMissingReferences(preComposed, composed);

  // Find roots
  const roots = findRoots(composed);

  return {
    composed,
    pathIndex: composedPathIndex(layers, composed),
    roots,
    stats: {
      totalNodes: composed.size,
      layersUsed: layers.length,
      inheritanceResolutions,
      crossLayerReferences,
    },
  };
}

/**
 * Merge all nodes for a path across layers.
 * Layers are processed in strength order (strongest first).
 */
function mergeNodesForPath(
  path: string, layers: IfcxLayer[], retainOpinions: boolean, lostEdges: LostEdges,
): PreComposedNode {
  const result: PreComposedNode = {
    path,
    children: Object.create(null), // `__proto__` is a name like any other
    inherits: {},
    attributes: {},
    attributeSources: new Map(),
    definedInLayers: new Set(),
  };
  if (retainOpinions) result.opinions = new Map();

  // Process layers in reverse order (weakest first) so stronger layers override
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    const nodes = layer.nodesByPath.get(path);
    if (!nodes) continue;

    result.definedInLayers.add(layer.id);
    // This layer's own values: the last node for the path wins within it.
    const layerValues = retainOpinions ? new Map<string, unknown>() : undefined;

    // Process all nodes for this path in this layer
    for (const node of nodes) {
      // Merge children. Null opinions are removal masks that must stay in
      // pre.children: resolveInheritance only copies inherited children for
      // ABSENT keys, so the mask shadows an inherited child of the same
      // name too (mirrors the attribute mask, #1031); composeNode drops
      // masks from the final output. A later non-null opinion overwrites
      // the mask (resurrect).
      if (node.children) {
        mergeChildren(result, node.children, lostEdges);
      }

      // Merge inherits
      if (node.inherits) {
        mergeInherits(result, node.inherits, lostEdges);
      }

      // Merge attributes. Null opinions are removal masks that must stay
      // in pre.attributes: resolveInheritance only copies inherited
      // values for ABSENT keys, so the mask shadows them; composeNode
      // drops masks from the final output (#1031). A later non-null
      // opinion overwrites the mask (resurrect).
      if (node.attributes) {
        for (const [key, value] of Object.entries(node.attributes)) {
          result.attributes[key] = value;
          result.attributeSources.set(key, layer.id);
          layerValues?.set(key, value);
        }
      }
    }
    if (layerValues && result.opinions) recordLayerOpinions(result.opinions, layer, layerValues);
  }

  return result;
}

/**
 * Compose a single node and its children.
 */
function composeNode(
  path: string,
  preComposed: Map<string, PreComposedNode>,
  composed: Map<string, ComposedNodeWithSources>,
  visiting: Set<string>,
  layerById: ReadonlyMap<string, IfcxLayer>
): ComposedNodeWithSources {
  // Already composed?
  const existing = composed.get(path);
  if (existing) return existing;

  // Cycle detection
  if (visiting.has(path)) {
    // Return a stub to break the cycle
    const stub: ComposedNodeWithSources = { path, attributes: new Map(), children: new Map(), attributeSources: new Map(), contributingLayers: new Set() };
    composed.set(path, stub);
    return stub;
  }

  visiting.add(path);

  const pre = preComposed.get(path);
  const node: ComposedNodeWithSources = {
    path,
    attributes: new Map(),
    children: new Map(),
    attributeSources: new Map(),
    contributingLayers: new Set(pre?.definedInLayers || []),
    ...(pre?.opinions ? { opinions: pre.opinions } : {}),
    ...inheritsField(pre?.inherits),
  };

  if (pre) {
    let removedAttributes: Set<string> | undefined;
    // Copy attributes (null removal masks resolved here — never emitted)
    for (const [key, value] of Object.entries(pre.attributes)) {
      if (value === null) {
        (removedAttributes ??= new Set()).add(key);
        continue;
      }
      node.attributes.set(key, value);

      // Track source
      const sourceLayerId = pre.attributeSources.get(key);
      if (sourceLayerId) {
        const layer = layerById.get(sourceLayerId);
        if (layer) {
          node.attributeSources.set(key, {
            layerId: layer.id,
            layerName: layer.name,
          });
        }
      }
    }

    transferOwn(pre, node, removedAttributes);

    // Resolve and add children
    for (const [name, childPath] of Object.entries(pre.children)) {
      if (!childPath) continue;

      if (preComposed.has(childPath)) {
        const child = composeNode(childPath, preComposed, composed, visiting, layerById);
        node.children.set(name, child);
      }
    }
  }

  visiting.delete(path);
  composed.set(path, node);

  return node;
}

/**
 * Find root nodes (nodes with no parent).
 */
function findRoots(composed: Map<string, ComposedNodeWithSources>): ComposedNodeWithSources[] {
  const childPaths = new Set<string>();

  // Collect all child paths
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      childPaths.add(child.path);
    }
  }

  // Roots are nodes not referenced as children
  const roots: ComposedNodeWithSources[] = [];
  for (const node of composed.values()) {
    if (!childPaths.has(node.path)) {
      roots.push(node);
    }
  }

  return roots;
}
