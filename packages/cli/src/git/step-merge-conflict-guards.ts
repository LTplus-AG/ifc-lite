/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ambiguous-input and lossy-retype conflict guards (`B6`, `B8`, `B9`) for
 * STEP three-way merge planning.
 */

import { snapshotOf, type MergeConflict, type MergeOp } from '@ifc-lite/merge';
import { cachedAttributeNames } from './step-graph.js';
import type { MergeModelContext } from './step-merge-state.js';
import { parseSetComponentKey } from './step-merge-state-relations.js';

/** Collect every canonical key that `entity` in `ctx` structurally depends on. */
export function referencedEntityKeys(key: string, ctx: MergeModelContext): string[] {
  const refs = new Set<string>();
  const entity = ctx.state.get(key);
  if (entity && !entity.deleted) {
    for (const target of entity.inherits.values()) {
      if (target && target !== key) refs.add(target);
    }
    const typeComp = entity.components.get('type-assignment');
    if (typeComp && typeof typeComp.typeKey === 'string' && typeComp.typeKey !== key) {
      refs.add(typeComp.typeKey);
    }
  }
  const meta = ctx.metaByKey.get(key);
  if (meta) {
    for (const rel of meta.spatialRels.values()) {
      if (rel.parentKey !== key) refs.add(rel.parentKey);
    }
    if (meta.hostRel && meta.hostRel.hostKey !== key) refs.add(meta.hostRel.hostKey);
    if (meta.fillsRel && meta.fillsRel.openingKey !== key) refs.add(meta.fillsRel.openingKey);
    if (meta.typeRel && meta.typeRel.typeKey !== key) refs.add(meta.typeRel.typeKey);
    if (meta.placementParentKey && meta.placementParentKey !== key) refs.add(meta.placementParentKey);
  }
  return [...refs];
}

function hasSurvivingHostInTheirs(key: string, oursCtx: MergeModelContext, theirsCtx: MergeModelContext): boolean {
  const hostKey = theirsCtx.metaByKey.get(key)?.hostRel?.hostKey;
  return hostKey !== undefined && oursCtx.state.get(hostKey)?.deleted !== true;
}

/** What `--resolve theirs` deletes for a `modify-vs-delete` conflict. */
export function entitiesDeletedWith(
  conflict: MergeConflict,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): Set<string> {
  const deleted = new Set<string>([conflict.path]);
  const goneInTheirs = (key: string): boolean => theirsCtx.state.get(key)?.deleted === true;
  const queue = [conflict.path, ...(conflict.subtree ?? []).filter(goneInTheirs)];
  while (queue.length > 0) {
    const key = queue.pop()!;
    deleted.add(key);
    for (const child of theirsCtx.state.get(key)?.children.values() ?? []) {
      if (!deleted.has(child) && goneInTheirs(child)) queue.push(child);
    }
  }
  for (let before = -1; before !== deleted.size;) {
    before = deleted.size;
    for (const [key, meta] of oursCtx.metaByKey) {
      if (deleted.has(key) || !meta.hostRel || !deleted.has(meta.hostRel.hostKey)) continue;
      if (!hasSurvivingHostInTheirs(key, oursCtx, theirsCtx)) deleted.add(key);
    }
  }
  return deleted;
}

/** Openings and projections of ours whose host is in `deleted` and that theirs has on another host. */
export function featuresRehostedByTheirs(
  deleted: ReadonlySet<string>,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): string[] {
  return [...oursCtx.metaByKey]
    .filter(([key, meta]) => meta.hostRel && deleted.has(meta.hostRel.hostKey) && !deleted.has(key) &&
      hasSurvivingHostInTheirs(key, oursCtx, theirsCtx))
    .map(([key]) => key);
}

/** Names what `--resolve theirs` deletes of ours along with `conflict.path`, and what it keeps. */
export function theirsDeletionWarning(
  conflict: MergeConflict,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): string | undefined {
  const deleted = entitiesDeletedWith(conflict, oursCtx, theirsCtx);
  const goneInTheirs = (key: string): boolean => theirsCtx.state.get(key)?.deleted === true;
  const lost = [...deleted].filter((key) => key !== conflict.path && !goneInTheirs(key)).sort();
  const kept = new Set((conflict.subtree ?? []).filter((key) => !deleted.has(key)));
  if (lost.length > 0) {
    for (const [key, entity] of oursCtx.state) {
      if (entity.deleted || deleted.has(key) || goneInTheirs(key)) continue;
      if (referencedEntityKeys(key, oursCtx).some((target) => lost.includes(target))) kept.add(key);
    }
  }
  if (lost.length === 0 && kept.size === 0) return undefined;
  const lostText = lost.length > 0 ? ` together with ${lost.join(', ')}, which cannot exist without a host` : '';
  const keptText = kept.size > 0 ? `; kept ${[...kept].sort().join(', ')}, which ours still linked to it` : '';
  return `deleted ${conflict.path} as in theirs${lostText}${keptText}.`;
}

/**
 * Escalate ops that would otherwise overwrite duplicate/unnamed sets (`B6`),
 * detach sibling material associations (`B8`), or silently drop attributes
 * incompatible with a class retype (`B9`).
 */
export function filterUnsafeAutoOps(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  autoOps: readonly MergeOp[],
  conflicts: MergeConflict[],
  manualComponentKeys: Set<string>,
): MergeOp[] {
  const keptOps: MergeOp[] = [];
  const escalated = new Set<string>();
  const escalateOp = (op: MergeOp, manual: boolean, note: string): void => {
    if (op.op !== 'set-component' && op.op !== 'tombstone-component') return;
    const dedup = `${op.path}\0${op.componentKey}`;
    if (escalated.has(dedup)) return;
    escalated.add(dedup);
    if (manual) manualComponentKeys.add(dedup);
    conflicts.push({
      kind: 'concurrent-edit',
      path: op.path,
      componentKey: op.componentKey,
      base: snapshotOf({ display: note }),
      ours: snapshotOf({ display: `${note} (ours)` }),
      theirs: snapshotOf({ display: `${note} (theirs)` }),
    });
  };

  for (const op of autoOps) {
    if (op.op === 'set-component' || op.op === 'tombstone-component') {
      const oursMeta = oursCtx.metaByKey.get(op.path);
      const theirsMeta = theirsCtx.metaByKey.get(op.path);
      const baseMeta = baseCtx.metaByKey.get(op.path);
      const isNewInTheirs = !oursMeta && !baseMeta && theirsMeta !== undefined;
      const parsedSet = parseSetComponentKey(op.componentKey);
      if (parsedSet) {
        const hdrKey = `${parsedSet.prefix.startsWith('qset') ? 'qset' : 'pset'}:${parsedSet.setName}`;
        if (oursMeta?.duplicateMemberSets.has(hdrKey) || theirsMeta?.duplicateMemberSets.has(hdrKey)) {
          const note = isNewInTheirs
            ? `duplicate member name in set ${parsedSet.setName}; set left out on added element`
            : `duplicate member name in set ${parsedSet.setName}`;
          escalateOp(op, true, note);
          continue;
        }
        if (!isNewInTheirs && (oursMeta?.ambiguousSets.has(hdrKey) || theirsMeta?.ambiguousSets.has(hdrKey))) {
          escalateOp(op, true, `duplicate/unnamed set ${parsedSet.setName}`);
          continue;
        }
      }
      if (
        !isNewInTheirs &&
        op.componentKey === 'material' &&
        ((oursMeta?.materialRels.length ?? 0) > 1 || (theirsMeta?.materialRels.length ?? 0) > 1)
      ) {
        escalateOp(op, true, 'multiple IfcRelAssociatesMaterial associations');
        continue;
      }
      if (op.componentKey === 'attr:IfcType' && oursMeta && theirsMeta && baseMeta) {
        const newSlots = new Set(cachedAttributeNames(theirsMeta.ifcType));
        const oursEditedDropped = [...oursMeta.scalarAttrs.entries()].some(([name, h]) =>
          !newSlots.has(name) && (baseMeta.scalarAttrs.get(name)?.rawToken ?? '$') !== h.rawToken,
        ) || [...oursMeta.refAttrs.entries()].some(([name, h]) =>
          !newSlots.has(name) && (baseMeta.refAttrs.get(name)?.rawToken ?? '$') !== h.rawToken,
        );
        if (oursEditedDropped) {
          escalateOp(op, false, `retype ${oursMeta.ifcType} -> ${theirsMeta.ifcType} drops ours attribute edit`);
          continue;
        }
      }
      if (
        (op.componentKey.startsWith('attr:') || op.componentKey.startsWith('ref:')) &&
        op.componentKey !== 'attr:IfcType' &&
        oursMeta && baseMeta && oursMeta.ifcType !== baseMeta.ifcType
      ) {
        const attrName = op.componentKey.slice(op.componentKey.indexOf(':') + 1);
        if (!/^Slot\d+$/.test(attrName) && !cachedAttributeNames(oursMeta.ifcType).includes(attrName)) {
          escalateOp(op, false, `attribute ${attrName} absent on retyped class ${oursMeta.ifcType}`);
          continue;
        }
      }
    }
    keptOps.push(op);
  }
  return keptOps;
}
