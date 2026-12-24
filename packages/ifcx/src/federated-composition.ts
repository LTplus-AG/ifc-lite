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

import { type IfcxLayer, LayerStack } from './layer-stack.js';
import { PathIndex, composedPathIndex } from './path-resolver.js';
import { resolveChildPaths } from './composition-paths.js';
import { composeInheritance } from './federated-inheritance.js';
import { applyTombstones } from './tombstones.js';
import { dropRemovedChildren, mergeChildren, mergeInherits, noLostEdges, noteLostAliases, type LostEdges } from './removed-children.js';
import { recordLayerOpinions } from './opinions.js';
import { rememberOwn, transferOwn } from './param/carrier.js';
import { inheritsField } from './definitions.js';
import { namedOverrides, possibleNames, reportNamedOverrides } from './named-overrides.js';
import type {
  ComposeOptions, ComposedNodeWithSources, FederatedCompositionResult, PreComposedNode,
} from './federated-types.js';

export type { ComposeOptions, ComposedNodeWithSources, FederatedCompositionResult } from './federated-types.js';

const NONE: ReadonlySet<string> = new Set();
/** Leaving entries out can change what others inherit, and so which names lead somewhere. One more pass settles all but contrived files. */
const MAX_NAME_PASSES = 8;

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
  const { onProgress, maxInheritDepth = 10, retainOpinions = false } = options;

  onProgress?.('indexing', 0);

  // Get enabled layers in strength order
  const layers = layerStack.getEnabledLayers();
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

  const allPaths = layerStack.getAllPaths();
  let merged = mergeAndInherit(allPaths, NONE, layers, retainOpinions, maxInheritDepth, onProgress);
  // An entry made of child names is no node. Which ones are shows once the children are
  // inherited, so merge again without them: they have no effect, not even on removals.
  const { candidates } = merged;
  let named: ReadonlySet<string> = NONE;
  for (let pass = 0; candidates.size && pass < MAX_NAME_PASSES; pass++) {
    const found = namedOverrides(merged.preComposed, candidates);
    if (found.size === named.size && [...found].every((path) => named.has(path))) break;
    named = found;
    merged = mergeAndInherit(allPaths, named, layers, retainOpinions, maxInheritDepth);
  }
  const { preComposed, lostEdges, inheritanceResolutions, crossLayerReferences } = merged;

  // Resolve child aliases from the actual merged fields, including masks.
  // Walking raw templates again would bypass maxInheritDepth.
  resolveChildPaths(preComposed, 0);
  onProgress?.('inheritance', 100);
  onProgress?.('tree', 0);

  // Phase 3: Build composed tree
  const composed = new Map<string, ComposedNodeWithSources>();
  reportNamedOverrides(composed, named);
  for (const [path] of preComposed) {
    if (!composed.has(path)) {
      composeNode(path, preComposed, composed, new Set(), layers);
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

/** Merge the nodes of every path but `without` over all layers, and give each what it inherits. */
function mergeAndInherit(
  allPaths: ReadonlySet<string>, without: ReadonlySet<string>, layers: IfcxLayer[], retainOpinions: boolean, maxInheritDepth: number,
  onProgress?: ComposeOptions['onProgress'],
) {
  // Phase 1: Collect and merge all nodes by path
  const preComposed = new Map<string, PreComposedNode>();
  const lostEdges = noLostEdges();
  let pathCount = 0;

  for (const path of allPaths) {
    if (without.has(path)) continue;
    const pre = mergeNodesForPath(path, layers, retainOpinions, lostEdges);
    rememberOwn(pre, pre);
    preComposed.set(path, pre);

    pathCount++;
    if (pathCount % 100 === 0) {
      onProgress?.('merging', Math.round((pathCount / allPaths.size) * 100));
    }
  }

  onProgress?.('merging', 100);
  onProgress?.('inheritance', 0);

  noteLostAliases(preComposed, lostEdges);

  // Phase 2: Resolve inheritance, retaining the authored carrier edges on rebuild.
  const candidates = without === NONE ? possibleNames(preComposed) : NONE;
  const { inheritanceResolutions, crossLayerReferences } = composeInheritance(
    preComposed, maxInheritDepth, path => {
      // The lost edges are noted already, and settled for aliases.
      const pre = mergeNodesForPath(path, layers, retainOpinions, noLostEdges());
      rememberOwn(pre, pre);
      return pre;
    },
  );
  return { preComposed, lostEdges, candidates, inheritanceResolutions, crossLayerReferences };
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
  layers: IfcxLayer[]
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
        const layer = layers.find((l) => l.id === sourceLayerId);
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
        const child = composeNode(childPath, preComposed, composed, visiting, layers);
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
