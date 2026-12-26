/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent STEP subgraph hashing and reverse-attachment indexing for
 * post-merge verification (`step-merge-verify-model.ts`).
 *
 * Intentionally shares ZERO hashing or attachment-table code with the merge
 * planner (`step-attachments.ts`, `step-merge-state.ts`, `step-merge-loose.ts`).
 * Rewrites `#id` references inline via `rewriteStepRefs` so slots that mix
 * references with scalar parameters (such as `IfcTrimmedCurve`) preserve every
 * scalar token in the digest.
 */

import { createHash } from 'node:crypto';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import {
  cachedAttributeNames,
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  rewriteStepRefs,
  slotRefId,
  slotRefList,
} from './step-graph.js';

export const VERIFY_GEOREF_TYPES: ReadonlySet<string> = new Set([
  'IFCMAPCONVERSION',
  'IFCMAPCONVERSIONSCALED',
  'IFCRIGIDOPERATION',
  'IFCPROJECTEDCRS',
]);

export const VERIFY_CONTEXT_TYPES: ReadonlySet<string> = new Set([
  'IFCREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
]);

const VERIFY_INFRA_TYPES: ReadonlySet<string> = new Set([
  'IFCPROJECT',
  'IFCUNITASSIGNMENT',
  'IFCOWNERHISTORY',
  ...VERIFY_CONTEXT_TYPES,
  ...VERIFY_GEOREF_TYPES,
]);

const REVERSE_SINGLE_TARGET: Readonly<Record<string, string | number>> = {
  IFCSTYLEDITEM: 0,
  IFCINDEXEDCOLOURMAP: 'MappedTo',
  IFCINDEXEDTRIANGLETEXTUREMAP: 'MappedTo',
  IFCINDEXEDPOLYGONALTEXTUREMAP: 'MappedTo',
  IFCTEXTUREMAP: 'MappedTo',
  IFCSHAPEASPECT: 'PartOfProductDefinitionShape',
  IFCMATERIALDEFINITIONREPRESENTATION: 3,
  IFCMATERIALPROPERTIES: 'Material',
  IFCEXTENDEDMATERIALPROPERTIES: 'Material',
  IFCFUELPROPERTIES: 'Material',
  IFCGENERALMATERIALPROPERTIES: 'Material',
  IFCHYGROSCOPICMATERIALPROPERTIES: 'Material',
  IFCMECHANICALMATERIALPROPERTIES: 'Material',
  IFCOPTICALMATERIALPROPERTIES: 'Material',
  IFCPRODUCTSOFCOMBUSTIONPROPERTIES: 'Material',
  IFCTHERMALMATERIALPROPERTIES: 'Material',
  IFCWATERPROPERTIES: 'Material',
  IFCPROFILEPROPERTIES: 'ProfileDefinition',
  IFCGENERALPROFILEPROPERTIES: 'ProfileDefinition',
  IFCSTRUCTURALPROFILEPROPERTIES: 'ProfileDefinition',
  IFCSTRUCTURALSTEELPROFILEPROPERTIES: 'ProfileDefinition',
};

const REVERSE_LIST_SLOT: Readonly<Record<string, number>> = {
  IFCPRESENTATIONLAYERASSIGNMENT: 2,
  IFCPRESENTATIONLAYERWITHSTYLE: 2,
  IFCEXTERNALREFERENCERELATIONSHIP: 3,
  IFCRESOURCEAPPROVALRELATIONSHIP: 2,
  IFCRESOURCECONSTRAINTRELATIONSHIP: 3,
};

export interface VerifyHashContext {
  readonly parsed: ParsedStep;
  readonly keyById: ReadonlyMap<number, string>;
  /** Representation context ID -> canonical context key (`ctx:...` / `sub:...`). */
  readonly contextKeyById: ReadonlyMap<number, string>;
  /** Target record ID -> unreferenced single-target attachment IDs pointing to it. */
  readonly singleAttachments: ReadonlyMap<number, readonly number[]>;
  /** Member record ID -> canonical signatures of list attachments (layers, etc.) containing it. */
  readonly listAttachmentSigs: ReadonlyMap<number, readonly string[]>;
  /** Unreferenced records that are neither entities, relations, infra, nor attached to any record. */
  readonly looseHeadIds: readonly number[];
}

/** Canonical key for an `IfcRepresentationContext` / `SubContext`, or `null` for other records. */
export function verifyContextKey(rec: StepRecord): string | null {
  if (!VERIFY_CONTEXT_TYPES.has(rec.type)) return null;
  const slots = parseStepRecordSlots(rec);
  const ident = decodeSlotString(slots[0] ?? '') ?? '';
  const ctxType = decodeSlotString(slots[1] ?? '') ?? '';
  if (rec.type === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT') {
    return `sub:${ident}|${ctxType}|${normalizeStepToken(slots[8] ?? '')}`;
  }
  return `ctx:${ident}|${ctxType}`;
}

const NON_LOOSE_PREFIXES = [
  'IFCLOCALPLACEMENT',
  'IFCPRODUCTDEFINITIONSHAPE',
  'IFCSHAPEREPRESENTATION',
  'IFCREPRESENTATIONMAP',
  'IFCAXIS2PLACEMENT',
  'IFCCARTESIANPOINT',
  'IFCDIRECTION',
  'IFCMATERIAL',
  'IFCPROPERTY',
  'IFCQUANTITY',
];

function isOrphanedSubgraphType(type: string): boolean {
  return NON_LOOSE_PREFIXES.some((p) => type === p || type.startsWith(p));
}
function pushToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function resolveSingleTargetId(rec: StepRecord): number | null {
  const spec = REVERSE_SINGLE_TARGET[rec.type];
  if (spec === undefined) return null;
  const idx = typeof spec === 'number' ? spec : cachedAttributeNames(rec.type).indexOf(spec);
  if (idx < 0) return null;
  return slotRefId(parseStepRecordSlots(rec)[idx] ?? '');
}

/** Build the independent hash context (anchors + reverse attachments + loose heads) for `parsed`. */
export function buildVerifyHashContext(
  parsed: ParsedStep,
  keyById: ReadonlyMap<number, string>,
): VerifyHashContext {
  const contextKeyById = new Map<number, string>();
  const ctxCounts = new Map<string, number>();
  for (const rec of parsed.instances.values()) {
    const ck = verifyContextKey(rec);
    if (ck !== null) ctxCounts.set(ck, (ctxCounts.get(ck) ?? 0) + 1);
  }
  for (const rec of parsed.instances.values()) {
    const ck = verifyContextKey(rec);
    if (ck !== null && ctxCounts.get(ck) === 1) contextKeyById.set(rec.id, ck);
  }

  const referenced = new Set<number>();
  for (const rec of parsed.instances.values()) {
    for (const ref of refsInStepText(rec.body)) {
      if (ref !== rec.id) referenced.add(ref);
    }
  }

  const singleAttachments = new Map<number, number[]>();
  const listAttachmentSigs = new Map<number, string[]>();
  const looseHeadIds: number[] = [];

  const baseCtx: VerifyHashContext = {
    parsed,
    keyById,
    contextKeyById,
    singleAttachments: new Map(),
    listAttachmentSigs: new Map(),
    looseHeadIds: [],
  };

  for (const rec of parsed.instances.values()) {
    if (keyById.has(rec.id) || rec.type.startsWith('IFCREL') || VERIFY_INFRA_TYPES.has(rec.type)) continue;
    const isUnreferenced = !referenced.has(rec.id);

    const listSlot = REVERSE_LIST_SLOT[rec.type];
    if (listSlot !== undefined) {
      const slots = parseStepRecordSlots(rec);
      const members = slotRefList(slots[listSlot] ?? '') ?? [];
      if (members.length > 0) {
        const sigParts = slots.map((slot, idx) =>
          idx === listSlot ? '*' : hashSlotInline(slot, baseCtx),
        );
        const sig = `${rec.type}(${sigParts.join('|')})`;
        for (const mId of new Set(members)) pushToMap(listAttachmentSigs, mId, sig);
        continue;
      }
    }

    const singleTarget = resolveSingleTargetId(rec);
    if (singleTarget !== null && parsed.instances.has(singleTarget)) {
      pushToMap(singleAttachments, singleTarget, rec.id);
      continue;
    }

    if (isUnreferenced && !isOrphanedSubgraphType(rec.type)) {
      looseHeadIds.push(rec.id);
    }
  }

  return { parsed, keyById, contextKeyById, singleAttachments, listAttachmentSigs, looseHeadIds };
}

/** Hash a single STEP slot token, replacing every `#id` inline while preserving all scalar tokens. */
export function hashSlotInline(
  slot: string,
  ctx: VerifyHashContext,
  options: { readonly includeAttachments?: boolean } = {},
): string {
  const norm = normalizeStepToken(slot);
  if (refsInStepText(norm).length === 0) return norm;
  return rewriteStepRefs(norm, (id) => independentRecordHash(id, ctx, options));
}

/**
 * Independent `#id`-free structural hash of one STEP record (and its subgraph +
 * reverse attachments such as styles, layers, and material properties).
 */
export function independentRecordHash(
  rootId: number,
  ctx: VerifyHashContext,
  options: {
    readonly includeAttachments?: boolean;
    readonly pinnedTarget?: number;
    readonly ignoreRootAnchor?: boolean;
  } = {},
): string {
  const includeAttachments = options.includeAttachments ?? true;
  const active = new Set<number>();
  const memo = new Map<number, string>();

  const visit = (id: number, isRoot: boolean): string => {
    if (options.pinnedTarget !== undefined && id === options.pinnedTarget) return '@TARGET';
    if (!isRoot || !options.ignoreRootAnchor) {
      const entityKey = ctx.keyById.get(id);
      if (entityKey !== undefined) return `@E:${entityKey}`;
      const ctxKey = ctx.contextKeyById.get(id);
      if (ctxKey !== undefined) return `@CTX:${ctxKey}`;
    }
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (active.has(id)) return '@CYCLE';
    const rec = ctx.parsed.instances.get(id);
    if (!rec) return '@MISSING';

    active.add(id);
    const slots = parseStepRecordSlots(rec);
    const isRooted = cachedAttributeNames(rec.type)[0] === 'GlobalId';
    const startIdx = isRooted ? 2 : 0;
    const parts = slots.slice(startIdx).map((slot) =>
      rewriteStepRefs(normalizeStepToken(slot), (r) => visit(r, false)),
    );

    const attSigs: string[] = [];
    if (includeAttachments) {
      for (const lSig of ctx.listAttachmentSigs.get(id) ?? []) {
        attSigs.push(`L:${lSig}`);
      }
      for (const attId of ctx.singleAttachments.get(id) ?? []) {
        if (active.has(attId)) continue;
        attSigs.push(
          `A:${independentRecordHash(attId, ctx, { includeAttachments: false, pinnedTarget: id })}`,
        );
      }
      attSigs.sort();
    }

    active.delete(id);
    const payload = attSigs.length > 0
      ? `${rec.type}(${parts.join('|')})[${attSigs.join(',')}]`
      : `${rec.type}(${parts.join('|')})`;
    const digest = `h:${createHash('sha256').update(payload).digest('hex').slice(0, 24)}`;
    memo.set(id, digest);
    return digest;
  };

  return visit(rootId, true);
}

/** Build a `#id`-free endpoint signature for an `IFCREL*` record (slots 4..N). */
export function recordRelEndpointsKey(rec: StepRecord, slots: readonly string[], hashCtx: VerifyHashContext): string {
  const parts = slots.slice(4).map((slot) => {
    const refs = refsInStepText(slot);
    if (refs.length === 0) return normalizeStepToken(slot);
    const listIds = slotRefList(slot);
    if (listIds !== null) {
      const hashes = listIds.map((id) => independentRecordHash(id, hashCtx)).sort();
      return `SET(${hashes.join(',')})`;
    }
    return rewriteStepRefs(normalizeStepToken(slot), (id) => independentRecordHash(id, hashCtx));
  });
  return `${rec.type}(${parts.join('|')})`;
}

/**
 * Expected signature of an `ours` unindexed relation after `--resolve theirs`
 * deletes entities missing from `survivingEntityKeys` (`I1`).
 * Returns `undefined` if scrubbing leaves a required endpoint or list empty.
 */
export function scrubUnindexedRelSignature(
  rec: StepRecord,
  hashCtx: VerifyHashContext,
  survivingEntityKeys: ReadonlySet<string>,
): string | undefined {
  const slots = parseStepRecordSlots(rec);
  const parts: string[] = [];
  for (const slot of slots.slice(4)) {
    const refs = refsInStepText(slot);
    if (refs.length === 0) {
      parts.push(normalizeStepToken(slot));
      continue;
    }
    const listIds = slotRefList(slot);
    if (listIds !== null) {
      const kept = listIds.filter((id) => {
        const k = hashCtx.keyById.get(id);
        return k === undefined || survivingEntityKeys.has(k);
      });
      if (listIds.length > 0 && kept.length === 0) return undefined;
      const hashes = kept.map((id) => independentRecordHash(id, hashCtx)).sort();
      parts.push(`SET(${hashes.join(',')})`);
      continue;
    }
    for (const id of refs) {
      const k = hashCtx.keyById.get(id);
      if (k !== undefined && !survivingEntityKeys.has(k)) return undefined;
    }
    parts.push(rewriteStepRefs(normalizeStepToken(slot), (id) => independentRecordHash(id, hashCtx)));
  }
  return `${rec.type}(${parts.join('|')})|${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`;
}

/** Independent `#id`-free semantic anchor key (without GlobalId) for an unindexed `IFCREL*` record (`I4`). */
export function recordRelIdentityKey(rec: StepRecord, slots: readonly string[], hashCtx: VerifyHashContext): string | null {
  const h = (idx: number) => (idx < slots.length ? hashSlotInline(slots[idx], hashCtx) : '$');
  if (rec.type === 'IFCRELASSIGNSTOGROUP' && slots.length > 6) return `grp:${h(6)}`;
  if (rec.type === 'IFCRELASSOCIATESDOCUMENT' && slots.length > 5) return `doc:${h(5)}`;
  if (rec.type === 'IFCRELASSOCIATESCLASSIFICATION' && slots.length > 5) return `cls:${h(5)}`;
  if (
    (rec.type === 'IFCRELCONNECTSPATHELEMENTS' || rec.type === 'IFCRELCONNECTSELEMENTS' || rec.type === 'IFCRELCONNECTSWITHREALIZINGELEMENTS') &&
    slots.length > 6
  ) {
    return `con:${[h(5), h(6)].sort().join('|')}`;
  }
  if (rec.type.startsWith('IFCRELSPACEBOUNDARY') && slots.length > 5) return `sb:${h(4)}|${h(5)}`;
  const scalarRefs: string[] = [];
  for (let i = 4; i < slots.length; i++) {
    if (slotRefId(slots[i]) !== null) scalarRefs.push(`${i}:${h(i)}`);
  }
  return scalarRefs.length > 0 ? `ref:${scalarRefs.join('|')}` : null;
}
