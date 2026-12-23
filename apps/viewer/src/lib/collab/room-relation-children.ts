/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The place in the tree of an element added to a shared room (#14699).
 *
 * The owner's seed puts the file's own elements under their storey as IFCX `children`. An element added later arrives
 * with its `IfcRelContainedInSpatialStructure` or `IfcRelAggregates` record instead, which IFCX composition does not
 * read, so it belonged to no storey: missing from the tree, and left out of the default IFCX download without a word.
 * The same edges are read off those records here, before a recipient's model is built from the snapshot.
 */

import { composeIfcx, IFCLITE_ATTR, resolveNodePaths, type IfcxFile } from '@ifc-lite/ifcx';
import { roomReferencePaths } from './entity-reference-wire.js';

/** The attributes naming the parent and its children, by upper-case class: the room spells a class as it was sent. */
const TREE_RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
  IFCRELCONTAINEDINSPATIALSTRUCTURE: ['RelatingStructure', 'RelatedElements'],
  IFCRELAGGREGATES: ['RelatingObject', 'RelatedObjects'],
};

type Edges = Record<string, string | null>;
interface Relation { path: string; parent: string; children: string[]; contains: boolean }
interface Tree {
  /** In the snapshot, and neither deleted nor below something deleted. */
  isThere: (path: string) => boolean;
  /** In the composed model as it stands, without the edges to be added. */
  isComposed: (path: string) => boolean;
  /** The edges of an element by name, own and inherited, also of one that is not in the model as it stands. */
  childrenOf: (path: string) => ReadonlyMap<string, string>;
  parentsOf: Map<string, string[]>;
  /** The elements that inherit directly from each. */
  heirsOf: ReadonlyMap<string, readonly string[]>;
  /** Whether a name for an edge of `parent` is already in use there or, if others inherit from it, anywhere. */
  isTaken: (parent: string, name: string) => boolean;
  isPath: (name: string) => boolean;
}

/** What an element holds and whether it is deleted, inherited opinions included; `null` takes an inherited one away. */
interface Holdings { edges: Map<string, string | null>; deleted: unknown }

const NO_CHILDREN: ReadonlyMap<string, string> = new Map();

/**
 * The tree as composition reads it. Merging the edges of each holder is all that takes, except where an edge was
 * removed or is inherited: what leaves the model with it is composition's to say, which costs seconds in a large room.
 */
function treeOf(snapshot: IfcxFile): Tree {
  const paths = new Set<string>(), deleted = new Map<string, unknown>();
  const edges = new Map<string, Edges>(), templates = new Map<string, Edges>(), merged = new Set<Edges>();
  // An entity that lost a child has further nodes, whose edges replace or remove (`null`) those before (#14465).
  const merge = (into: Map<string, Edges>, path: string, next: Edges): void => {
    const before = into.get(path);
    if (!before) into.set(path, next);
    else if (merged.has(before)) Object.assign(before, next);
    else { const own = { ...before, ...next }; merged.add(own); into.set(path, own); }
  };
  let compose = false;
  for (const { path, children, inherits, attributes } of snapshot.data) {
    paths.add(path);
    const deletion = attributes?.[IFCLITE_ATTR.DELETED];
    if (deletion !== undefined) deleted.set(path, deletion);
    if (inherits) { compose = true; merge(templates, path, inherits); }
    if (!children) continue;
    merge(edges, path, children);
    if (!compose) for (const name in children) if (children[name] === null) { compose = true; break; }
  }
  const openNames = resolvePaths(paths, edges, templates);
  // As composition does: a later template over an earlier one and the element's own over both, what each takes away
  // (`null`) included. Each is read once, since templates can inherit many times over from the same one.
  const read = new Map<string, Holdings>();
  const holdings = (path: string): Holdings => {
    const before = read.get(path);
    if (before) return before;
    const own = edges.get(path), inherited = templates.get(path);
    const held: Holdings = { edges: new Map(), deleted: undefined };
    read.set(path, held); // A template that inherits from itself adds nothing.
    for (const from of Object.values(inherited ?? {})) {
      if (!from) continue;
      const template = holdings(from);
      for (const [name, child] of template.edges) held.edges.set(name, child);
      if (template.deleted !== undefined) held.deleted = template.deleted;
    }
    for (const name in own) held.edges.set(name, own[name]);
    if (deleted.has(path)) held.deleted = deleted.get(path);
    return held;
  };
  const known = new Map<string, ReadonlyMap<string, string>>();
  const childrenOf = (path: string): ReadonlyMap<string, string> => {
    if (!edges.has(path) && !templates.has(path)) return NO_CHILDREN;
    let children = known.get(path);
    if (!children) known.set(path, children = new Map([...holdings(path).edges].filter((edge): edge is [string, string] => !!edge[1])));
    return children;
  };
  const gone = new Set<string>();
  for (const path of [...deleted.keys(), ...templates.keys()]) if (holdings(path).deleted === true) gone.add(path);
  // What a deleted element holds is gone with it, whoever else holds it.
  for (const path of gone) for (const child of childrenOf(path).values()) gone.add(child);

  const composed = compose ? composeIfcx(snapshot) : null;
  const isThere = (path: string) => paths.has(path) && !gone.has(path);
  const parentsOf = new Map<string, string[]>();
  const hold = (holder: string, child: string): void => {
    const parents = parentsOf.get(child);
    if (parents) parents.push(holder);
    else parentsOf.set(child, [holder]);
  };
  if (composed) for (const [holder, { children }] of composed) for (const child of children.values()) hold(holder, child.path);
  else for (const [holder, held] of edges) if (!gone.has(holder)) for (const name in held) if (held[name]) hold(holder, held[name]);
  const heirsOf = new Map<string, string[]>();
  for (const [heir, inherited] of templates) for (const from of new Set(Object.values(inherited))) {
    if (!from || from === heir) continue;
    const heirs = heirsOf.get(from);
    if (heirs) heirs.push(heir);
    else heirsOf.set(from, [heir]);
  }
  // What inherits from the parent can hold a name of its own or of another template. All names of the snapshot are read
  // once, rather than those of every heir for each parent.
  let names: Set<string> | undefined;
  const isTaken = (parent: string, name: string): boolean => {
    if (openNames.has(name)) return true;
    if (!heirsOf.has(parent)) return childrenOf(parent).has(name);
    if (!names) { names = new Set(); for (const held of edges.values()) for (const own in held) names.add(own); }
    return names.has(name);
  };
  return { isThere, isComposed: composed ? (path) => composed.has(path) : isThere, childrenOf, parentsOf, heirsOf, isTaken, isPath: (name) => paths.has(name) };
}

/**
 * Edges can name an element by the way to it (`project/level`): the same function as in composition finds it. Returns
 * the names in ways that lead nowhere: a new edge of such a name could complete one, and give its holder the element.
 */
function resolvePaths(paths: ReadonlySet<string>, edges: Map<string, Edges>, templates: Map<string, Edges>): Set<string> {
  const openNames = new Set<string>();
  const isWay = (target: string | null): boolean => !!target?.includes('/') && !paths.has(target);
  if (![edges, templates].some((all) => [...all.values()].some((held) => Object.values(held).some(isWay)))) return openNames;
  const nodes = new Map([...paths].map((path) => [path, { children: { ...edges.get(path) }, inherits: { ...templates.get(path) } }]));
  resolveNodePaths(nodes);
  for (const path of edges.keys()) edges.set(path, nodes.get(path)!.children);
  for (const path of templates.keys()) templates.set(path, nodes.get(path)!.inherits);
  for (const { children, inherits } of nodes.values()) for (const target of [...Object.values(children), ...Object.values(inherits)]) {
    if (isWay(target)) for (const name of target!.split('/').slice(1)) openNames.add(name);
  }
  return openNames;
}

/**
 * Names for new edges: the child's path, as the seed writes it. Where that is taken, a counted one in the shape of a UUID,
 * which is never read as the name of the element. An element is placed once and the count goes on over all parents, so
 * no two new edges share a name.
 */
function edgeNames({ isTaken, isPath }: Tree): (parent: string, child: string) => string {
  let count = 0;
  return (parent, child) => {
    let name = child;
    while (isTaken(parent, name) || (name !== child && isPath(name))) name = `00000000-0000-4000-8000-${(++count).toString(16).padStart(12, '0')}`;
    return name;
  };
}

/** The containment and aggregation records of the snapshot, containment first, and its projects. */
function treeRelations(snapshot: IfcxFile): { relations: Relation[]; projects: Set<string> } {
  const contained: Relation[] = [], aggregated: Relation[] = [], projects = new Set<string>();
  for (const { path, attributes } of snapshot.data) {
    const code = (attributes?.['bsi::ifc::class'] as { code?: unknown } | undefined)?.code;
    const type = typeof code === 'string' ? code.toUpperCase() : '', slots = TREE_RELATIONS[type];
    if (type === 'IFCPROJECT') projects.add(path);
    if (!slots) continue;
    const [parent] = roomReferencePaths(attributes?.[`bsi::ifc::prop::${slots[0]}`]);
    const children = roomReferencePaths(attributes?.[`bsi::ifc::prop::${slots[1]}`]);
    const contains = type !== 'IFCRELAGGREGATES';
    if (parent) (contains ? contained : aggregated).push({ path, parent, children, contains });
  }
  return { relations: [...contained, ...aggregated], projects };
}

/**
 * Give each element that only a relationship record places its `children` edge.
 *
 * As the IFCX export reads them: containment decides over aggregation, and a parent that has a place over one that has
 * none, however long the chain of records that gives it one and in whatever order they come. The project is where
 * places begin, so it has one.
 */
export function addRelationChildren(snapshot: IfcxFile): IfcxFile {
  const { relations: listed, projects } = treeRelations(snapshot);
  if (listed.length === 0) return snapshot;
  const tree = treeOf(snapshot), nameFor = edgeNames(tree);
  const { isThere, isComposed, childrenOf, parentsOf, heirsOf } = tree;
  const relations = listed.filter(({ path, parent }) => isComposed(path) && isThere(parent));
  const byParent = new Map<string, Relation[]>(), contained = new Set<string>();
  for (const relation of relations) {
    const own = byParent.get(relation.parent);
    if (own) own.push(relation);
    else byParent.set(relation.parent, [relation]);
    if (relation.contains) for (const child of relation.children) if (child !== relation.parent) contained.add(child);
  }
  const added = new Map<string, Edges>();
  const addEdge = (holder: string, name: string, child: string | null): void => {
    const own = added.get(holder);
    if (own) own[name] = child;
    else added.set(holder, { [name]: child });
  };
  /** The element, and what comes back into the model with it: all it holds, if it is not in it now. */
  const comingBack = (path: string): Set<string> => {
    const back = new Set([path]);
    for (const at of back) if (!isComposed(at)) for (const child of childrenOf(at).values()) if (isThere(child)) back.add(child);
    return back;
  };
  /** Whether `path` is one of `ancestors` or below one. The room's own edges can already hold a loop. */
  const isWithin = (path: string, ancestors: ReadonlySet<string>): boolean => {
    const above = new Set([path]);
    for (const at of above) {
      if (ancestors.has(at)) return true;
      for (const parent of parentsOf.get(at) ?? []) above.add(parent);
    }
    return false;
  };
  /** Place what these records name, and then what is below it. */
  const placeAll = (start: readonly Relation[]): void => {
    const pending = [...start];
    for (const { parent, children, contains } of pending) {
      if (!isComposed(parent) && !parentsOf.has(parent)) continue;
      for (const child of children) {
        // One the seed placed keeps its place. Only an element that holds others can be above its new parent.
        if (child === parent || !isThere(child) || parentsOf.has(child) || (!contains && contained.has(child))) continue;
        const held = childrenOf(child), back = held.size > 0 ? comingBack(child) : new Set([child]);
        if ((held.size > 0 || added.has(child)) && isWithin(parent, back)) continue;
        parentsOf.set(child, [parent]);
        const name = nameFor(parent, child);
        addEdge(parent, name, child);
        // The relationship names this parent only. One that inherits from it would hold the element too, and take it
        // out of the model everywhere if it is deleted.
        for (const heir of heirsOf.get(parent) ?? []) addEdge(heir, name, null);
        for (const at of back) {
          if (!isComposed(at)) for (const below of childrenOf(at).values()) if (isThere(below) && !parentsOf.has(below)) parentsOf.set(below, [at]);
          for (const below of byParent.get(at) ?? []) pending.push(below);
        }
      }
    }
  };
  placeAll(relations.filter(({ parent }) => parentsOf.has(parent) || projects.has(parent)));
  placeAll(relations.filter(({ contains }) => contains));
  // A containment that could not be used, since it would close a loop, no longer stands in the way of an aggregation.
  contained.clear();
  for (const relation of relations) if (!relation.contains) placeAll([relation]);
  if (added.size === 0) return snapshot;
  // Last, so that no earlier node of the parent takes an edge away again.
  return { ...snapshot, data: [...snapshot.data, ...[...added].map(([path, children]) => ({ path, children }))] };
}
