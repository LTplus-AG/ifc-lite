/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcProject` the products of a re-mesh subgraph belong to (#14634).
 *
 * A merged file can hold several projects, each in its own units, and the
 * mesher finds an element's units by following the relations down from every
 * project. A subgraph leaves the storeys and buildings between them out, so
 * without help each element would be read in the units of the first project.
 * Here each product it holds is put directly under its project instead: the
 * relation the project already hands its structure down with is written with
 * those products as its related objects. No id is made up, and nothing else of
 * the spatial structure is pulled in.
 *
 * The owner is the one a load gives: an element reached from two projects
 * belongs to the earlier one in the file, and a project is never climbed
 * through (`ProjectScopes` in `rust/core/src/project_scopes.rs`).
 */

import { getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { RelationshipType } from '@ifc-lite/data';
import type { EffectiveEntityIndex } from './effective-index.js';
import { stepReferenceReader } from './grid-reference-context.js';
import { replaceStepArgument } from './step-argument-parser.js';
import type { IfcSchemaVersion } from './schema-converter.js';

/** The relations that hand a project down, and their two sides. */
const PLACING_RELATIONS: ReadonlyMap<string, { relating: string; related: string }> = new Map([
  ['IFCRELAGGREGATES', { relating: 'RelatingObject', related: 'RelatedObjects' }],
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', { relating: 'RelatingStructure', related: 'RelatedElements' }],
  ['IFCRELNESTS', { relating: 'RelatingObject', related: 'RelatedObjects' }],
  ['IFCRELVOIDSELEMENT', { relating: 'RelatingBuildingElement', related: 'RelatedOpeningElement' }],
  ['IFCRELFILLSELEMENT', { relating: 'RelatingOpeningElement', related: 'RelatedBuildingElement' }],
  ['IFCRELDECLARES', { relating: 'RelatingContext', related: 'RelatedDefinitions' }],
]);

/** The same relations in the parsed graph, which files IfcRelNests under Aggregates too. */
const PLACING_EDGES = [
  RelationshipType.ContainsElements,
  RelationshipType.Aggregates,
  RelationshipType.VoidsElement,
  RelationshipType.FillsElement,
  RelationshipType.Declares,
] as const;

/** One relation that places something, read from its effective record. */
interface Placing {
  rel: number;
  parent: number;
  children: ReadonlySet<number>;
  /** Whether its related side is a list, so it can name several products. */
  list: boolean;
}

export interface OwnershipRequest {
  store: IfcDataStore;
  view: MutablePropertyView | null;
  index: EffectiveEntityIndex;
  /** Effective STEP text of a record, without reporting an unreadable one. */
  line: (id: number) => string | null;
  schema: IfcSchemaVersion;
  /** The subgraph's projects, from {@link projectsInFileOrder}. */
  projects: readonly number[];
  /** The products to place. */
  held: ReadonlySet<number>;
}

/** Projects in the order a saved file has them: source records first, then created ones. */
export function projectsInFileOrder(index: EffectiveEntityIndex, projects: Iterable<number>): number[] {
  const place = (id: number) => (index.isOverlayCreated(id) ? Infinity : index.get(id)?.byteOffset ?? Infinity);
  const placed = Array.from(projects, (id) => ({ id, at: place(id) }));
  return placed.sort((a, b) => (a.at === b.at ? a.id - b.id : a.at - b.at)).map(({ id }) => id);
}

/**
 * One relation per project that owns a held product: its id and its line, with
 * the held products of that project as its related objects. A product no
 * project reaches is left out, and reads in the first project's units as it
 * does on load.
 */
export function projectOwnershipLines(request: OwnershipRequest): Map<number, string> {
  const { index, line, schema, projects, held } = request;
  const placings = placingsOf(request);
  const rankOf = new Map(projects.map((id, rank) => [id, rank]));
  /** Per project rank: the lowest relation id that names it, and what it owns. */
  const relations = new Map<number, number>();
  const owned = new Map<number, number[]>();

  for (const product of held) {
    if (!index.has(product) || rankOf.has(product)) continue;
    let owner = Infinity;
    const climbed = new Set([product]);
    // Set iteration visits parents as they are added; each once, so a cycle ends.
    for (const child of climbed) {
      for (const { rel, parent, list } of placings(child)) {
        const rank = rankOf.get(parent);
        if (rank === undefined) {
          climbed.add(parent);
          continue;
        }
        owner = Math.min(owner, rank);
        if (list) relations.set(rank, Math.min(relations.get(rank) ?? rel, rel));
      }
    }
    if (owner === Infinity) continue;
    const products = owned.get(owner);
    if (products) products.push(product);
    else owned.set(owner, [product]);
  }

  const lines = new Map<number, string>();
  for (const [rank, products] of owned) {
    const rel = relations.get(rank);
    const type = rel === undefined ? undefined : index.typeOf(rel);
    const text = rel === undefined ? null : line(rel);
    const sides = type === undefined ? undefined : PLACING_RELATIONS.get(type);
    if (rel === undefined || type === undefined || text === null || !sides) continue;
    const slot = getAttributeNamesForSchema(type, schema).indexOf(sides.related);
    const placed = replaceStepArgument(text, slot, `(${products.map((id) => `#${id}`).join(',')})`);
    if (placed !== null) lines.set(rel, placed);
  }
  return lines;
}

/** The live relations that place an id, each record read once. Candidates come
 *  from the parsed graph and the overlay's reference buckets; the effective
 *  record decides, so a relation edited this session counts as it will be saved. */
function placingsOf({ store, view, index, line, schema }: OwnershipRequest): (child: number) => Placing[] {
  const ref = stepReferenceReader(index, line, schema);
  const read = new Map<number, Placing | null>();
  const placing = (rel: number): Placing | null => {
    const known = read.get(rel);
    if (known !== undefined) return known;
    const type = index.has(rel) ? index.typeOf(rel) : undefined;
    const sides = type === undefined ? undefined : PLACING_RELATIONS.get(type);
    let found: Placing | null = null;
    if (type !== undefined && sides) {
      const parent = ref(rel, type, sides.relating);
      const related = ref(rel, type, sides.related);
      if (typeof parent === 'number' && related !== undefined) {
        found = { rel, parent, children: new Set([related].flat()), list: Array.isArray(related) };
      }
    }
    read.set(rel, found);
    return found;
  };

  // A view without reference buckets offers every creation.
  let created: number[] | undefined;
  const createdNaming = (id: number): number[] => (view?.getNewEntitiesReferencing
    ? Array.from(view.getNewEntitiesReferencing(id), (row) => row.expressId)
    : created ??= Array.from(view?.readNewEntities?.() ?? view?.getNewEntities() ?? [], (row) => row.expressId));

  return (child) => {
    const candidates = new Set<number>();
    for (const type of PLACING_EDGES) {
      for (const edge of store.relationships.inverse.getEdges(child, type)) {
        for (const rel of [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])]) candidates.add(rel);
      }
    }
    for (const rel of createdNaming(child)) candidates.add(rel);
    for (const rel of view?.getAttributeOverrideReferenceCandidates?.(child) ?? []) candidates.add(rel);
    const found: Placing[] = [];
    for (const rel of candidates) {
      const placed = placing(rel);
      if (placed?.children.has(child) && index.has(placed.parent)) found.push(placed);
    }
    return found;
  };
}
