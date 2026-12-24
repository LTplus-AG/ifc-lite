/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classifications in the Groups tab (#14504): `IfcClassification`, its
 * `IfcClassificationReference`s as the file nests them, then the elements.
 */

import { buildClassificationUsageTree, type ClassificationUsageNode, type IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { entityOwnership } from '@/utils/entity-ownership';
import { effectiveTreeEntityName } from './effectiveTypeEntities.js';
import { makeAssemblyGeometry, partsOrOwnIds, resolveTreeGlobalId } from './productTree.js';
import { effectiveRowType, overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import type { ExpansionLookup, TreeNode } from './types.js';

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface ClassificationTreeLabels {
  /** Root of references whose chain ends without an `IfcClassification`. */
  noSystem: string;
  /** Root of associations whose reference or chain cannot be read. */
  unavailable: string;
  noCode(source: string): string;
  /** Marks a row that stands for `count` editions of one classification. */
  editions(name: string, count: number): string;
  /** An `IfcClassification` that states neither `Source` nor `Edition`. */
  editionNotSpecified: string;
}

/** A classification or reference row, as opposed to an IfcGroup row. */
export function isClassificationRow(node: Pick<TreeNode, 'type' | 'ifcType'>): boolean {
  return node.type === 'group' && (node.ifcType === 'IfcClassification' || node.ifcType === 'IfcClassificationReference');
}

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

interface MemberRow { expressId: number; globalId: number; name: string; ifcType: string; parts?: number[]; noGeometry: boolean }
interface Row {
  usage: ClassificationUsageNode;
  label: Pick<TreeNode, 'name' | 'secondaryName'>;
  children: Row[];
  own: MemberRow[];
  /** Distinct members of the row and everything below it. */
  all: readonly MemberRow[];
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
  const nodes: TreeNode[] = [];

  const append = (store: IfcDataStore, modelId: string) => {
    const view = overlayViewFor(overlay, modelId);
    const usage = buildClassificationUsageTree(store, view ?? undefined);
    if (usage.length === 0) return;
    const geometryKnown = geometryReadyModelIds.has(modelId);
    const geometry = makeAssemblyGeometry(store, modelId, models, geometricIds, geometryKnown, view);
    const owns = entityOwnership(store, view);
    const members = new Map<number, MemberRow | null>();
    const memberOf = (expressId: number): MemberRow | null => {
      const known = members.get(expressId);
      if (known !== undefined) return known;
      const ifcType = owns(expressId) ? effectiveRowType(store, view, expressId) : null;
      let row: MemberRow | null = null;
      if (ifcType) {
        const globalId = resolveTreeGlobalId(modelId, expressId, models);
        const parts = geometry.parts(expressId, ifcType);
        row = { expressId, globalId, ifcType, parts,
          name: effectiveTreeEntityName(store, view, expressId, `${ifcType} #${expressId}`),
          noGeometry: geometryKnown && !geometricIds.has(globalId) && !parts?.length };
      }
      members.set(expressId, row);
      return row;
    };

    // Children before parents, without recursion: a file can nest references arbitrarily deep.
    const order: { usage: ClassificationUsageNode; systemName: string }[] = [];
    const stack = usage.map(node => ({ usage: node, systemName: node.Name ?? '' }));
    for (let entry = stack.pop(); entry; entry = stack.pop()) {
      order.push(entry);
      for (const child of entry.usage.children) stack.push({ usage: child, systemName: entry.systemName });
    }
    const rows = new Map<ClassificationUsageNode, Row>();
    for (const { usage: node, systemName } of order.reverse()) {
      const children = node.children.map(child => rows.get(child)!).filter(child => child.all.length > 0)
        .sort((a, b) => names.compare(a.label.name, b.label.name)
          || names.compare(a.label.secondaryName ?? '', b.label.secondaryName ?? ''));
      const own = node.elementIds.map(memberOf).filter(row => row !== null);
      const all = children.length === 0 ? own : own.length === 0 && children.length === 1 ? children[0].all
        : [...new Set([...children.flatMap(child => child.all), ...own])];
      rows.set(node, { usage: node, label: rowLabel(node, systemName, labels), children, own, all });
    }

    const rank = ({ usage: { kind } }: Row) => kind === 'system' ? 0 : kind === 'no-system' ? 1 : 2;
    const roots = usage.map(node => rows.get(node)!).filter(row => row.all.length > 0)
      .sort((a, b) => rank(a) - rank(b) || names.compare(a.label.name, b.label.name));
    const pending = roots.reverse().map(row => ({ row, depth: 0 }));
    for (let entry = pending.pop(); entry; entry = pending.pop()) {
      const { row, depth } = entry;
      const id = `classification-${modelId}-${row.usage.key}`;
      const isExpanded = expandedNodes.has(id);
      const targets = partsOrOwnIds(row.all.filter(member => !member.noGeometry));
      nodes.push({
        id, ...row.label, type: 'group', depth,
        ifcType: row.usage.kind === 'system' ? 'IfcClassification' : 'IfcClassificationReference',
        expressIds: row.usage.expressIds, entityExpressId: row.usage.expressIds[0],
        globalIds: targets, memberGlobalIds: row.all.map(member => member.globalId),
        modelIds: [modelId], modelId,
        hasChildren: true, isExpanded, isVisible: true, elementCount: row.all.length,
      });
      if (!isExpanded) continue;
      // Elements coded with this very reference first, then the finer references below it.
      // Only an open row needs its elements in order.
      const ordered = [...row.own].sort((a, b) => names.compare(a.name, b.name) || a.expressId - b.expressId);
      for (const member of ordered) nodes.push({
        id: `${id}-${member.expressId}`, type: 'group-member', depth: depth + 1,
        name: member.name, ifcType: member.ifcType,
        // The eye acts on globalIds: an assembly is drawn by its parts.
        expressIds: [member.expressId], globalIds: [member.globalId, ...(member.parts ?? [])],
        assemblyChildGlobalIds: member.parts, noGeometry: member.noGeometry,
        modelIds: [modelId], modelId, hasChildren: false, isExpanded: false, isVisible: true, followsSelection: true,
      });
      for (let i = row.children.length - 1; i >= 0; i--) pending.push({ row: row.children[i], depth: depth + 1 });
    }
  };

  if (models.size > 0) {
    // Composed IFCX layers share one store; list it once, as the group rows do.
    const processed = new Set<IfcDataStore>();
    for (const [modelId, { ifcDataStore }] of models) {
      if (!ifcDataStore || processed.has(ifcDataStore)) continue;
      processed.add(ifcDataStore);
      append(ifcDataStore, modelId);
    }
  } else if (legacyStore) append(legacyStore, 'legacy');
  return nodes;
}
