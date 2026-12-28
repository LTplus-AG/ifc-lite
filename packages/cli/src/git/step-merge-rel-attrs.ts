/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Three-way planning and application for `Name` / `Description` (slots 2 & 3)
 * on indexed `IfcRel*` relationship records whose endpoints are managed at
 * per-entity granularity. Guarantees edits to those relationship attributes
 * are carried over when unambiguous or reported as conflicts, never dropped.
 */

import { snapshotOf, type MergeConflict } from '@ifc-lite/merge';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import {
  canonicalSubgraphHash,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  stripSlotTrivia,
  type MutableStepRecord,
} from './step-graph.js';
import type { MergeModelContext } from './step-merge-state.js';

export interface IndexedRelAttrUpdate {
  readonly relType: string;
  readonly oursRelId: number | null;
  readonly endpointKey: string;
  readonly nameToken: string;
  readonly descToken: string;
}

export interface IndexedRelAttrsPlan {
  readonly take: readonly IndexedRelAttrUpdate[];
  readonly conflicted: readonly IndexedRelAttrUpdate[];
  readonly manualKeys: ReadonlySet<string>;
  readonly conflicts: readonly MergeConflict[];
}

interface IndexedRelAttrEntry {
  readonly relId: number;
  readonly endpointKey: string;
  readonly nameNorm: string;
  readonly descNorm: string;
  readonly nameRaw: string;
  readonly descRaw: string;
}

/** Extract `Name` & `Description` raw tokens (slots 2 & 3) from a STEP relation record in `ctx`. */
export function readRelMetaAttrs(
  ctx: MergeModelContext,
  relId: number | undefined,
): { readonly nameToken: string; readonly descToken: string } | undefined {
  if (relId === undefined) return undefined;
  const rec = ctx.model.parsed.instances.get(relId);
  if (!rec) return undefined;
  const slots = parseStepRecordSlots(rec);
  if (slots.length < 4) return undefined;
  return { nameToken: stripSlotTrivia(slots[2] ?? '$'), descToken: stripSlotTrivia(slots[3] ?? '$') };
}

function indexedRelEndpointKey(record: StepRecord, ctx: MergeModelContext): string {
  const slots = parseStepRecordSlots(record);
  const parts = slots.slice(4).map((slot) => {
    const refs = refsInStepText(slot);
    if (refs.length === 0) return normalizeStepToken(slot);
    const refHashes = refs.map((id) => {
      const anchor = ctx.anchors.get(id);
      return anchor !== undefined ? `@anchor:${anchor}` : canonicalSubgraphHash([id], ctx.model.parsed, ctx.anchors, ctx.attachments);
    });
    const trimmed = normalizeStepToken(slot);
    return trimmed.startsWith('(') && trimmed.endsWith(')') ? `SET(${[...refHashes].sort().join(',')})` : refHashes.join(',');
  });
  return `${record.type}(${parts.join('|')})`;
}

function indexedRelIdentityKey(record: StepRecord, slots: readonly string[], ctx: MergeModelContext): string {
  const guidNorm = normalizeStepToken(slots[0] ?? '$');
  if (guidNorm.startsWith("'") && guidNorm.length > 2) return `guid:${guidNorm}`;
  return `ep:${indexedRelEndpointKey(record, ctx)}`;
}

function indexIndexedRelAttrs(ctx: MergeModelContext, relType: string): Map<string, IndexedRelAttrEntry[]> {
  const byKey = new Map<string, IndexedRelAttrEntry[]>();
  for (const record of ctx.model.parsed.instances.values()) {
    if (record.type !== relType) continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;
    const endpointKey = indexedRelEndpointKey(record, ctx);
    const key = indexedRelIdentityKey(record, slots, ctx);
    const entry: IndexedRelAttrEntry = {
      relId: record.id,
      endpointKey,
      nameNorm: normalizeStepToken(slots[2] ?? '$'),
      descNorm: normalizeStepToken(slots[3] ?? '$'),
      nameRaw: stripSlotTrivia(slots[2] ?? '$'),
      descRaw: stripSlotTrivia(slots[3] ?? '$'),
    };
    const list = byKey.get(key);
    if (list) list.push(entry);
    else byKey.set(key, [entry]);
  }
  return byKey;
}

/** Plan three-way carry-over and conflicts for Name/Description on indexed `IFCREL*` records. */
export function planIndexedRelAttrs(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  relTypes: ReadonlySet<string>,
  projectKey: string,
): IndexedRelAttrsPlan {
  const take: IndexedRelAttrUpdate[] = [];
  const conflicted: IndexedRelAttrUpdate[] = [];
  const manualKeys = new Set<string>();
  const conflicts: MergeConflict[] = [];
  const attrSig = (list: readonly IndexedRelAttrEntry[] | undefined) =>
    (list ?? []).map((e) => `${e.nameNorm}|${e.descNorm}`).sort().join('\n');

  for (const relType of [...relTypes].sort()) {
    const bMap = indexIndexedRelAttrs(baseCtx, relType);
    const oMap = indexIndexedRelAttrs(oursCtx, relType);
    const tMap = indexIndexedRelAttrs(theirsCtx, relType);
    const allKeys = new Set([...bMap.keys(), ...oMap.keys(), ...tMap.keys()]);
    let relTypeConflicted = false;
    let relTypeManual = false;
    for (const key of [...allKeys].sort()) {
      const [bList, oList, tList] = [bMap.get(key), oMap.get(key), tMap.get(key)];
      const [bSig, oSig, tSig] = [attrSig(bList), attrSig(oList), attrSig(tList)];
      if (tSig === bSig || oSig === tSig) continue;
      if (!tList) {
        if (bList && oList && oSig !== bSig) {
          relTypeConflicted = true;
          relTypeManual = true;
        }
        continue;
      }
      const theirsHasNonNull = tList.some((e) => e.nameNorm !== '$' || e.descNorm !== '$');
      if (!bList && !theirsHasNonNull) continue;
      // Fix D: a brand-new named relation added only by `theirs` is not a conflict — carry its attrs cleanly.
      if (!bList && !oList && tList.length === 1) {
        take.push({
          relType,
          oursRelId: null,
          endpointKey: tList[0].endpointKey,
          nameToken: tList[0].nameRaw,
          descToken: tList[0].descRaw,
        });
        continue;
      }
      if (bList && oList && oSig === bSig && oList.length === 1 && tList.length === 1) {
        take.push({
          relType,
          oursRelId: oList[0].relId,
          endpointKey: tList[0].endpointKey,
          nameToken: tList[0].nameRaw,
          descToken: tList[0].descRaw,
        });
      } else {
        relTypeConflicted = true;
        if (oList && oList.length === 1 && tList.length === 1) {
          conflicted.push({
            relType,
            oursRelId: oList[0].relId,
            endpointKey: tList[0].endpointKey,
            nameToken: tList[0].nameRaw,
            descToken: tList[0].descRaw,
          });
        } else {
          relTypeManual = true;
        }
      }
    }
    if (relTypeConflicted) {
      const componentKey = `rel-attr:${relType}`;
      if (relTypeManual) manualKeys.add(componentKey);
      conflicts.push({
        kind: 'concurrent-edit',
        path: projectKey,
        componentKey,
        base: snapshotOf({ display: `${relType} Name/Description` }),
        ours: snapshotOf({ display: `${relType} Name/Description (ours)` }),
        theirs: snapshotOf({ display: `${relType} Name/Description (theirs)` }),
      });
    }
  }
  return { take, conflicted, manualKeys, conflicts };
}

/** Apply planned `Name`/`Description` updates onto surviving or recreated indexed `IFCREL*` records (`A4`, `D`). */
export function applyIndexedRelAttrs(
  records: Map<number, MutableStepRecord>,
  updates: readonly IndexedRelAttrUpdate[],
  mergedAnchors?: ReadonlyMap<number, string>,
): void {
  if (updates.length === 0) return;
  const applyTo = (rec: MutableStepRecord, upd: IndexedRelAttrUpdate): void => {
    const slots = parseStepRecordSlots(rec);
    if (slots.length >= 4) {
      slots[2] = upd.nameToken;
      slots[3] = upd.descToken;
      rec.body = slots.join(',');
    }
  };
  const fallbackUpdates: IndexedRelAttrUpdate[] = [];
  for (const upd of updates) {
    const direct = upd.oursRelId !== null ? records.get(upd.oursRelId) : undefined;
    if (direct) applyTo(direct, upd);
    else fallbackUpdates.push(upd);
  }
  if (fallbackUpdates.length === 0 || !mergedAnchors) return;

  // Build one O(N) lookup table by endpoint key for only the rel types needed (`Should-fix #1`).
  const neededTypes = new Set<string>(fallbackUpdates.map((u) => u.relType));
  const mergedParsed: ParsedStep = {
    header: '',
    instances: new Map(
      [...records.entries()].map(([id, r]) => [id, { id: r.id, type: r.type, body: r.body, full: `#${r.id}= ${r.type}(${r.body});` }]),
    ),
    guidToId: new Map(),
  };
  const hashCache = new Map<number, string>();
  const emptyAttachments = new Map();
  const byEndpointKey = new Map<string, MutableStepRecord[]>();
  for (const rec of records.values()) {
    if (!neededTypes.has(rec.type)) continue;
    const slots = parseStepRecordSlots(rec);
    if (slots.length < 6) continue;
    const parts = slots.slice(4).map((slot) => {
      const refs = refsInStepText(slot);
      if (refs.length === 0) return normalizeStepToken(slot);
      const refHashes = refs.map((id) => {
        const anchor = mergedAnchors.get(id);
        if (anchor !== undefined) return `@anchor:${anchor}`;
        let cached = hashCache.get(id);
        if (cached === undefined) {
          cached = canonicalSubgraphHash([id], mergedParsed, mergedAnchors, emptyAttachments);
          hashCache.set(id, cached);
        }
        return cached;
      });
      const trimmed = normalizeStepToken(slot);
      return trimmed.startsWith('(') && trimmed.endsWith(')') ? `SET(${[...refHashes].sort().join(',')})` : refHashes.join(',');
    });
    const epKey = `${rec.type}(${parts.join('|')})`;
    const list = byEndpointKey.get(epKey);
    if (list) list.push(rec);
    else byEndpointKey.set(epKey, [rec]);
  }
  for (const upd of fallbackUpdates) {
    const match = byEndpointKey.get(upd.endpointKey)?.[0];
    if (match) applyTo(match, upd);
  }
}
