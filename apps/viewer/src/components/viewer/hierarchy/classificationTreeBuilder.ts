/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classifications in the hierarchy and Groups (#14504, #15849): `IfcClassification`, its
 * `IfcClassificationReference`s as the file nests them, then the elements.
 */

import { buildClassificationUsageTree, type ClassificationUsageNode, type IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { expandTypeNamesToDescendants, IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { effectiveTreeEntityName } from './effectiveTypeEntities.js';
import { makeAssemblyGeometry, partsOrOwnIds } from './productTree.js';
import { overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import type { ExpansionLookup, TreeNode } from './types.js';

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface ClassificationTreeLabels {
  /** Root of references whose chain ends without an `IfcClassification`. */
  noSystem: string;
  /** Root of associations whose reference or chain cannot be read. */
  unavailable: string;
  unclassified: string;
  noCode(source: string): string;
  /** Marks a row that stands for `count` editions of one classification. */
  editions(name: string, count: number): string;
  /** An `IfcClassification` that states neither `Source` nor `Edition`. */
  editionNotSpecified: string;
}

export { isClassificationRow } from './isClassificationRow.js';

function rowLabel(node: ClassificationUsageNode, systemName: string, labels: ClassificationTreeLabels): Pick<TreeNode, 'name' | 'secondaryName'> {
  if (node.kind === 'no-system') return { name: labels.noSystem };
  if (node.kind === 'unresolved') return { name: labels.unavailable };
  if (node.kind === 'system') {
    const name = node.Name ?? node.editions[0]?.Source ?? `IfcClassification ${node.key}`;
    const edition = ({ Source, Edition }: { Source?: string; Edition?: string }) =>
      [Source === name ? undefined : Source, Edition].filter(Boolean).join(' · ');
    if (node.editions.length < 2) return { name, secondaryName: node.editions.map(edition)[0] || undefined };
    // One name is one classification, as in Lists (#14403), but the row must say that it joins several editions.
    return { name: labels.editions(name, node.editions.length),
      secondaryName: node.editions.map(e => edition(e) || labels.editionNotSpecified).join('; ') };
  }
  const name = node.Identification ?? node.Name ?? node.Location ?? labels.noCode(systemName);
  return { name, secondaryName: node.Name !== name ? node.Name : undefined };
}

interface MemberRow {
  modelId: string;
  expressId: number;
  globalId: number;
  name: string;
  ifcType: string;
  parts?: number[];
  noGeometry: boolean;
}

interface Row {
  id: string;
  usage: ClassificationUsageNode;
  label: Pick<TreeNode, 'name' | 'secondaryName'>;
  children: Map<string, Row>;
  own: Set<MemberRow>;
  all: ReadonlySet<MemberRow>;
  owners: Set<string>;
  missing?: Row;
}

// Mirror the parser's Name (falling back to Source) and sibling identity.
// Anonymous systems have only a file-local id. Never join those across files.
function identity(node: ClassificationUsageNode, modelId: string): string {
  if (node.kind === 'system') {
    const name = node.Name ?? node.editions[0]?.Source;
    return name ? `name:${name.toLowerCase()}` : JSON.stringify([modelId, node.key]);
  }
  if (node.kind !== 'reference') return node.kind;
  const { Identification, Name, Location } = node;
  return JSON.stringify(Identification || Name ? [Identification, Name] : ['', '', Location]);
}

function mergeRow(siblings: Map<string, Row>, node: ClassificationUsageNode, modelId: string): Row {
  const key = identity(node, modelId);
  let row = siblings.get(key);
  if (!row) {
    // Copy the parser's memoised data before collecting other files' editions.
    const usage = { ...node, expressIds: [], editions: [], children: [], elementIds: [] };
    const id = node.kind === 'reference' ? JSON.stringify([modelId, node.key]) : key;
    row = { id: `classification-${node.kind}-${id}`, usage, label: { name: '' },
      children: new Map(), own: new Set(), all: new Set(), owners: new Set() };
    siblings.set(key, row);
  }
  row.owners.add(modelId);
  for (const id of node.expressIds) row.usage.expressIds.push(id);
  for (const edition of node.editions) {
    if (!row.usage.editions.some(e => e.Source === edition.Source && e.Edition === edition.Edition)) {
      row.usage.editions.push(edition);
    }
  }
  return row;
}

export function buildClassificationTree(
  models: Map<string, FederatedModel>,
  legacyStore: IfcDataStore | null | undefined,
  expandedNodes: ExpansionLookup,
  geometricIds: ReadonlySet<number>,
  geometryReadyModelIds: ReadonlySet<string>,
  labels: ClassificationTreeLabels,
  overlay?: TreeOverlay,
): TreeNode[] {
  // Composed IFCX layers share one store. A model without any associations
  // still contributes to every other model's Unclassified bucket.
  const stores = new Map<IfcDataStore, string>();
  for (const [modelId, { ifcDataStore }] of models) {
    if (ifcDataStore && !stores.has(ifcDataStore)) stores.set(ifcDataStore, modelId);
  }
  if (!models.size && legacyStore) stores.set(legacyStore, 'legacy');
  const sources = Array.from(stores, ([store, modelId]) => {
    const view = overlayViewFor(overlay, modelId);
    return { store, modelId, view, usage: buildClassificationUsageTree(store, view ?? undefined, 'direct') };
  });
  if (!sources.some(source => source.usage.length)) return [];

  const roots = new Map<string, Row>();
  const members = new Map<number, MemberRow>();
  const unresolved = new Set<MemberRow>();
  const coded = new Map<Row, Set<MemberRow>>();
  for (const { store, modelId, view, usage } of sources) {
    const geometryKnown = geometryReadyModelIds.has(modelId);
    const geometry = makeAssemblyGeometry(store, modelId, models, geometricIds, geometryKnown, view);
    const types = expandTypeNamesToDescendants(['IfcElement'], store.schemaVersion);
    const toGlobal = (id: number) => toGlobalIdFromModels(models, modelId, id);
    for (const { expressId, type } of iterateEffectiveEntityIds(store, view, types)) {
      const ifcType = IFC_ENTITY_NAMES[type] ?? type;
      const globalId = toGlobal(expressId);
      const parts = geometry.parts(expressId, ifcType);
      members.set(globalId, { modelId, expressId, globalId, ifcType, parts,
        name: effectiveTreeEntityName(store, view, expressId, `${ifcType} #${expressId}`),
        noGeometry: geometryKnown && !geometricIds.has(globalId) && !parts?.length });
    }

    for (const system of usage) {
      const root = mergeRow(roots, system, modelId);
      let assigned = coded.get(root);
      if (!assigned) {
        assigned = new Set<MemberRow>();
        coded.set(root, assigned);
      }
      const stack = [{ node: system, row: root }];
      for (let entry = stack.pop(); entry; entry = stack.pop()) {
        const { node, row } = entry;
        for (const id of node.elementIds) {
          const member = members.get(toGlobal(id));
          if (!member) continue;
          if (system.kind === 'unresolved') unresolved.add(member);
          if (node.Identification) assigned.add(member);
          // A link to the system itself supplies no code and falls into
          // Unclassified unless this element also has a coded reference.
          if (node.kind !== 'system') row.own.add(member);
        }
        for (const child of node.children) {
          stack.push({ node: child, row: mergeRow(row.children, child, modelId) });
        }
      }
    }
  }

  // Resolve descendants before their parents without recursing on file data.
  for (const root of roots.values()) {
    const order = [root];
    for (const row of order) {
      row.label = rowLabel(row.usage, root.usage.Name ?? '', labels);
      for (const child of row.children.values()) order.push(child);
    }
    for (const row of order.reverse()) {
      const children = [...row.children.values()].filter(child => child.all.size);
      if (!row.own.size && children.length === 1) row.all = children[0].all;
      else {
        const all = new Set(row.own);
        for (const child of children) for (const member of child.all) all.add(member);
        row.all = all;
      }
    }
    if (root.usage.kind !== 'system') continue;
    const assigned = coded.get(root)!;
    const missing = new Set<MemberRow>();
    for (const member of members.values()) {
      if (!assigned.has(member) && !unresolved.has(member)) missing.add(member);
    }
    if (missing.size) {
      const all = new Set(root.all);
      for (const member of missing) all.add(member);
      root.all = all;
      root.missing = { id: `unclassified-${root.id}`, label: { name: labels.unclassified },
        usage: { kind: 'reference', key: 'unclassified', editions: [], expressIds: [], elementIds: [], children: [] },
        children: new Map(), own: missing, all: missing, owners: new Set() };
    }
  }

  const nodes: TreeNode[] = [];
  const rank = ({ usage: { kind } }: Row) => kind === 'system' ? 0 : kind === 'no-system' ? 1 : 2;
  const compare = (a: Row, b: Row) => names.compare(a.label.name, b.label.name)
    || names.compare(a.label.secondaryName ?? '', b.label.secondaryName ?? '');
  const pending = [...roots.values()].filter(row => row.all.size)
    .sort((a, b) => rank(a) - rank(b) || compare(a, b)).reverse().map(row => ({ row, depth: 0 }));
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { row, depth } = entry;
    const { id } = row;
    const isExpanded = expandedNodes.has(id);
    const all = [...row.all];
    const modelIds = [...new Set(all.map(member => member.modelId))];
    const modelId = modelIds.length === 1 ? modelIds[0] : undefined;
    const expressIds = modelId && row.owners.size === 1 && row.owners.has(modelId) ? row.usage.expressIds : [];
    nodes.push({
      id, ...row.label, type: 'group', depth,
      ifcType: row.usage.kind === 'system' ? 'IfcClassification' : 'IfcClassificationReference',
      expressIds, entityExpressId: expressIds[0],
      globalIds: partsOrOwnIds(all.filter(member => !member.noGeometry)),
      memberGlobalIds: all.map(member => member.globalId), modelIds, modelId,
      hasChildren: true, isExpanded, isVisible: true, elementCount: all.length,
    });
    if (!isExpanded) continue;
    const ordered = [...row.own].sort((a, b) => names.compare(a.name, b.name) || a.globalId - b.globalId);
    for (const member of ordered) nodes.push({
      id: `member-${member.globalId}-${id}`, type: 'group-member', depth: depth + 1,
      name: member.name, ifcType: member.ifcType,
      expressIds: [member.expressId], globalIds: [member.globalId, ...(member.parts ?? [])],
      assemblyChildGlobalIds: member.parts, noGeometry: member.noGeometry,
      modelIds: [member.modelId], modelId: member.modelId, hasChildren: false, isExpanded: false, isVisible: true, followsSelection: true,
    });
    if (row.missing) pending.push({ row: row.missing, depth: depth + 1 });
    const children = [...row.children.values()].filter(child => child.all.size).sort(compare);
    for (let i = children.length - 1; i >= 0; i--) pending.push({ row: children[i], depth: depth + 1 });
  }
  return nodes;
}
