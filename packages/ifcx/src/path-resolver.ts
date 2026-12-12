/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Path Resolver for Federated IFCX
 *
 * Handles resolution of IFCX paths including:
 * - Direct UUID references: "93791d5d-5beb-437b-b8ec-2f1f0ba4bf3b"
 * - Hierarchical paths: "uuid/ChildName/GrandchildName"
 */

import type { ComposedNode, IfcxNode } from './types.js';
import type { IfcxLayer } from './layer-stack.js';

/**
 * Parsed path components.
 */
export interface ParsedPath {
  /** Root UUID or path segment */
  root: string;
  /** Child path segments (empty for direct UUID) */
  segments: string[];
  /** Whether root looks like a UUID */
  isUuid: boolean;
}

/**
 * Entry in the path index.
 */
export interface PathEntry {
  /** Canonical UUID for this path */
  uuid: string;
  /** Cached paths. Check getStats().hierarchicalTruncated before assuming completeness. */
  hierarchicalPaths: string[];
  /** Layer IDs where this path is defined */
  definedInLayers: string[];
  /** Strongest (lowest index) layer ID */
  primaryLayer: string;
}

/**
 * Index for fast path lookups across layers.
 */
export class PathIndex {
  /** Direct UUID lookup */
  private byUuid = new Map<string, PathEntry>();

  /** Hierarchical path string lookup */
  private byHierarchy = new Map<string, string>(); // hierarchical path -> uuid

  /** Parent UUID -> (child name -> child UUID) */
  private childNameIndex = new Map<string, Map<string, string>>();

  /**
   * Build index from layers.
   */
  buildIndex(layers: IfcxLayer[]): void {
    this.clear();

    // First pass: collect all direct path definitions
    for (const layer of layers) {
      for (const [path, nodes] of layer.nodesByPath) {
        // Skip non-UUID paths for now (they're hierarchical references)
        if (path.includes('/')) continue;

        let entry = this.byUuid.get(path);
        if (!entry) {
          entry = {
            uuid: path,
            hierarchicalPaths: [],
            definedInLayers: [],
            primaryLayer: layer.id,
          };
          this.byUuid.set(path, entry);
        }
        entry.definedInLayers.push(layer.id);

        // Collect children for building hierarchical index
        for (const node of nodes) {
          if (node.children) {
            let childMap = this.childNameIndex.get(path);
            if (!childMap) {
              childMap = new Map();
              this.childNameIndex.set(path, childMap);
            }
            for (const [childName, childPath] of Object.entries(node.children)) {
              if (childPath && typeof childPath === 'string') {
                childMap.set(childName, childPath);
              }
            }
          }
        }
      }
    }

    // Second pass: build hierarchical path index
    this.buildHierarchicalIndex();
  }

  private hierarchicalTruncated = false;

  // Cache aliases only as an optimization. Bound both edge attempts (including
  // cycles) and path storage across all roots. resolvePath can still walk
  // uncached names using the complete child map.
  private buildHierarchicalIndex(): void {
    let attempts = 65_536;
    let characters = 4_194_304;
    for (const root of this.byUuid.keys()) {
      const children = this.childNameIndex.get(root);
      if (!children) continue;
      const ancestors = new Set([root]);
      const stack = [{ uuid: root, path: root, edges: children.entries() }];
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const edge = frame.edges.next();
        if (edge.done) {
          ancestors.delete(frame.uuid);
          stack.pop();
          continue;
        }
        if (--attempts < 0) {
          this.hierarchicalTruncated = true;
          return;
        }
        const [name, uuid] = edge.value;
        if (ancestors.has(uuid)) continue;
        characters -= frame.path.length + 1 + name.length;
        if (characters < 0) {
          this.hierarchicalTruncated = true;
          return;
        }
        const path = frame.path + '/' + name;
        this.byHierarchy.set(path, uuid);
        this.byUuid.get(uuid)?.hierarchicalPaths.push(path);
        const next = this.childNameIndex.get(uuid);
        if (next) {
          ancestors.add(uuid);
          stack.push({ uuid, path, edges: next.entries() });
        }
      }
    }
  }

  /**
   * Resolve a path to its canonical UUID.
   * Accepts both direct UUIDs and hierarchical paths.
   */
  resolvePath(path: string): string | null {
    // Try direct UUID first
    if (this.byUuid.has(path)) {
      return path;
    }

    // Try hierarchical path
    const resolved = this.byHierarchy.get(path);
    if (resolved) {
      return resolved;
    }

    // Try parsing and walking
    return walkChildPath(path, (parent, name) => this.childNameIndex.get(parent)?.get(name));
  }

  /**
   * Get entry for a UUID.
   */
  getEntry(uuid: string): PathEntry | undefined {
    return this.byUuid.get(uuid);
  }

  /**
   * Get all UUIDs in the index.
   */
  getAllUuids(): string[] {
    return Array.from(this.byUuid.keys());
  }

  /**
   * Get children of a node.
   */
  getChildren(uuid: string): Map<string, string> | undefined {
    return this.childNameIndex.get(uuid);
  }

  /**
   * Check if a path exists.
   */
  hasPath(path: string): boolean {
    return this.resolvePath(path) !== null;
  }

  /**
   * Clear the index.
   */
  clear(): void {
    this.hierarchicalTruncated = false;
    this.byUuid.clear();
    this.byHierarchy.clear();
    this.childNameIndex.clear();
  }

  /**
   * Get index statistics.
   */
  getStats(): {
    uuidCount: number;
    hierarchicalCount: number;
    hierarchicalTruncated?: true;
    childRelationships: number;
  } {
    let childRelationships = 0;
    for (const children of this.childNameIndex.values()) {
      childRelationships += children.size;
    }

    return {
      uuidCount: this.byUuid.size,
      hierarchicalCount: this.byHierarchy.size,
      ...(this.hierarchicalTruncated ? { hierarchicalTruncated: true } : {}),
      childRelationships,
    };
  }
}

interface ChildSource {
  children: Record<string, string | null>;
  inherits: Record<string, string | null>;
}

// Resolve before composition mutates the merged nodes. A local child (including
// a null mask) wins, then the last-listed template with an opinion on the name.
export function resolveCompositionPaths(nodes: ReadonlyMap<string, ChildSource>) {
  const cache = new Map<string, string | null>();
  const roots = new Map<string, string | null>();
  const updates: Array<[Record<string, string | null>, string, string]> = [];
  for (const node of nodes.values()) {
    for (const links of [node.inherits, node.children]) {
      for (const [edge, target] of Object.entries(links)) {
        if (typeof target !== 'string' || !target.includes('/') || nodes.has(target)) continue;
        // A cyclic root result is reusable only as a root, never inside
        // another walk with different active ancestors.
        if (!cache.has(target) && !roots.has(target)) roots.set(target, compositionTarget(nodes, target, cache));
        const id = cache.has(target) ? cache.get(target) : roots.get(target);
        if (id) updates.push([links, edge, id]);
      }
    }
  }
  for (const [links, edge, id] of updates) links[edge] = id;
}

function compositionTarget(nodes: ReadonlyMap<string, ChildSource>, target: string, cache: Map<string, string | null>) {
  let remaining = 65_536;
  function charge() {
    if (--remaining < 0) throw new RangeError('IFCX path resolution work limit exceeded');
  }

  // Yield nested aliases to the explicit stack below. A failed template
  // candidate leaves weaker siblings eligible, but a local mask is final.
  function* resolve(path: string): Generator<string, string | null, string | null> {
    const { root, segments } = parsePath(path);
    if (!segments.length) return null;
    let parent = root;
    for (const name of segments) {
      const seen = new Set<string>();
      const candidates = [parent];
      let next: string | null = null;
      while (candidates.length) {
        // The first lookup is bounded by the authored segment count.
        // Additional candidates were charged when their edges were read.
        const current = yield candidates.pop()!;
        if (!current || seen.has(current)) continue;
        seen.add(current);
        const source = nodes.get(current);
        if (!source) continue;
        if (Object.hasOwn(source.children, name)) {
          const child = source.children[name];
          if (typeof child === 'string') next = yield child;
          break;
        }
        for (const ref of Object.values(source.inherits)) {
          charge();
          if (typeof ref === 'string') candidates.push(ref);
        }
      }
      if (!next) return null;
      parent = next;
    }
    return parent;
  }

  const active = new Set([target]);
  const frames = [{ path: target, walk: resolve(target) }];
  let result: string | null = null;
  let cyclic = false;
  while (frames.length) {
    const frame = frames[frames.length - 1];
    const step = frame.walk.next(result);
    if (step.done) {
      result = step.value;
      active.delete(frame.path);
      frames.pop();
      // A back edge can make the result depend on the active ancestors.
      if (!cyclic) cache.set(frame.path, result);
      continue;
    }
    const ref = step.value;
    if (nodes.has(ref) || !ref.includes('/')) result = ref;
    else if (active.has(ref)) {
      cyclic = true;
      result = null;
    } else if (cache.has(ref)) result = cache.get(ref)!;
    else {
      charge();
      active.add(ref);
      frames.push({ path: ref, walk: resolve(ref) });
    }
  }
  return result;
}

// Follow only the authored segments. This bounds the walk even for cyclic child graphs.
function walkChildPath(path: string, child: (parent: string, name: string) => string | null | undefined) {
  const { root, segments } = parsePath(path);
  if (!segments.length) return null;
  let current = root;
  for (const segment of segments) {
    const next = child(current, segment);
    if (!next) return null;
    current = next;
  }
  return current;
}

/**
 * Parse an IFCX path into components.
 *
 * Examples:
 *   "93791d5d-5beb-437b-b8ec-2f1f0ba4bf3b"
 *     -> { root: "93791d5d-...", segments: [], isUuid: true }
 *
 *   "93791d5d-5beb-437b-b8ec-2f1f0ba4bf3b/My_Wall/Window"
 *     -> { root: "93791d5d-...", segments: ["My_Wall", "Window"], isUuid: true }
 */
export function parsePath(path: string): ParsedPath {
  const parts = path.split('/');
  const root = parts[0];
  const segments = parts.slice(1).filter((s) => s.length > 0);

  // UUID pattern (simplified - 8-4-4-4-12 hex)
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(root);

  return {
    root,
    segments,
    isUuid,
  };
}

/**
 * Create a new path index.
 */
export function createPathIndex(): PathIndex {
  return new PathIndex();
}

// Keep layer provenance for each surviving UUID, but index its effective
// children only once. Raw layer edges miss inherited names and revive masks.
export function composedPathIndex(layers: IfcxLayer[], composed: ReadonlyMap<string, ComposedNode>): PathIndex {
  const index = new PathIndex();
  const indexed = new Set<string>();
  index.buildIndex(layers.map(layer => {
    const nodesByPath = new Map<string, IfcxNode[]>();
    for (const path of layer.nodesByPath.keys()) {
      const node = composed.get(path);
      if (!node) continue;
      if (!node.children.size || indexed.has(path)) {
        nodesByPath.set(path, []);
        continue;
      }
      indexed.add(path);
      const children = Object.fromEntries([...node.children].map(([name, child]) => [name, child.path]));
      nodesByPath.set(path, [{ path, children }]);
    }
    return { ...layer, nodesByPath };
  }));
  return index;
}
