// SPDX-License-Identifier: MPL-2.0
import type { PreComposedNode } from './federated-types.js';
import { resolveCompositionPaths } from './composition-paths.js';

// A previously resolved template may already supply more children than a
// fresh depth-limited lookup can see. Check the authored aliases against
// each completed composition, including aliases that previously succeeded.
export function composeInheritance(
  nodes: Map<string, PreComposedNode>,
  maxDepth: number,
  restore: (path: string) => PreComposedNode,
) {
  const aliases: Array<{ path: string; edge: string; target: string }> = [];
  for (const [path, node] of nodes) {
    for (const [edge, target] of Object.entries(node.inherits)) {
      if (target?.includes('/')) aliases.push({ path, edge, target });
    }
  }
  if (aliases.length) resolveCompositionPaths(nodes, 'inherits', maxDepth + 1);
  // Aliases can change the children they depend on. Never return a graph
  // with inconsistent targets if a cycle oscillates or fails to settle.
  for (let pass = 0; pass < 16; pass++) {
    const visited = new Set<string>();
    let inheritanceResolutions = 0;
    let crossLayerReferences = 0;
    for (const [path, pre] of nodes) {
      const result = resolveInheritance(path, pre, nodes, visited, new Set(), maxDepth);
      inheritanceResolutions += result.resolutions;
      crossLayerReferences += result.crossLayer;
    }
    if (!aliases.length) return { inheritanceResolutions, crossLayerReferences };
    const previous = aliases.map(({ path, edge, target }) => {
      const links = nodes.get(path)!.inherits;
      const prior = links[edge];
      links[edge] = target;
      return prior;
    });
    resolveCompositionPaths(nodes, 'inherits', 0);
    if (aliases.every(({ path, edge }, i) => nodes.get(path)!.inherits[edge] === previous[i]))
      return { inheritanceResolutions, crossLayerReferences };

    // Rebuild all consumers of inherited data, including transitive consumers.
    // Keep the newly resolved references but no attributes from the old target.
    for (const [path, node] of nodes) {
      if (!Object.keys(node.inherits).length) continue;
      const fresh = restore(path);
      fresh.inherits = node.inherits;
      nodes.set(path, fresh);
    }
  }
  throw new RangeError('IFCX inheritance alias reconciliation limit exceeded');
}

/**
 * Resolve inheritance for a pre-composed node.
 */
function resolveInheritance(
  path: string,
  pre: PreComposedNode,
  allNodes: Map<string, PreComposedNode>,
  resolved: Set<string>,
  visiting: Set<string>,
  maxDepth: number,
  depth = 0
): { resolutions: number; crossLayer: number } {
  if (resolved.has(path)) {
    return { resolutions: 0, crossLayer: 0 };
  }

  if (visiting.has(path)) {
    // Circular inheritance - skip
    console.warn(`Circular inheritance detected at path: ${path}`);
    return { resolutions: 0, crossLayer: 0 };
  }

  if (depth > maxDepth) {
    console.warn(`Max inheritance depth exceeded at path: ${path}`);
    return { resolutions: 0, crossLayer: 0 };
  }

  visiting.add(path);

  let resolutions = 0;
  let crossLayer = 0;

  // Own (occurrence-level) attributes/children always outrank anything
  // inherited, regardless of inherit order. Snapshot the keys that were
  // present *before* any inherit is resolved so the loop below can tell
  // "own opinion" apart from "value left behind by an earlier inherit in
  // this same loop" -- see the last-listed-wins note below.
  const ownAttributeKeys = new Set(Object.keys(pre.attributes));
  const ownChildKeys = new Set(Object.keys(pre.children));

  // Resolve each inherit reference. Composition is USD-style: when a node
  // has multiple simultaneous `inherits` keys with a conflicting attribute,
  // the LAST-listed inherit wins (matches composition.ts's composeNode and
  // the buildingSMART reference composer, AddDataFromPreComposition in
  // IFC5-development/src/ifcx-core/composition/compose.ts, which applies
  // `Object.values(input.inherits).forEach(...)` with plain `Map.set`
  // overwrites). Own attributes/children (captured above) still always
  // beat any inherited value.
  for (const [, inheritPath] of Object.entries(pre.inherits)) {
    if (!inheritPath) continue;

    const inherited = allNodes.get(inheritPath);
    if (!inherited) continue;

    // Check if cross-layer reference
    const inheritedLayers = inherited.definedInLayers;
    const hasCommonLayer = [...pre.definedInLayers].some((l) =>
      inheritedLayers.has(l)
    );
    if (!hasCommonLayer) {
      crossLayer++;
    }

    // Recursively resolve inheritance of the inherited node first
    const subResult = resolveInheritance(
      inheritPath,
      inherited,
      allNodes,
      resolved,
      visiting,
      maxDepth,
      depth + 1
    );
    resolutions += subResult.resolutions;
    crossLayer += subResult.crossLayer;

    // Merge inherited data. Own opinions always win; among conflicting
    // inherits, later-listed overwrites earlier-listed (see comment above
    // the loop).
    for (const [key, value] of Object.entries(inherited.attributes)) {
      if (!ownAttributeKeys.has(key)) {
        pre.attributes[key] = value;
        // Track source from inherited node
        const inheritedSource = inherited.attributeSources.get(key);
        if (inheritedSource) {
          pre.attributeSources.set(key, inheritedSource);
        }
      }
    }

    for (const [key, value] of Object.entries(inherited.children)) {
      if (!ownChildKeys.has(key)) {
        pre.children[key] = value;
      }
    }

    resolutions++;
  }

  visiting.delete(path);
  resolved.add(path);

  return { resolutions, crossLayer };
}
