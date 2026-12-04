/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GlobalId reading, minting and re-stamping for the merged exporter — the JS
 * twin of `rust/export/src/merged/guid.rs`.
 *
 * Split out of `merged-exporter.ts` (none of it used `this`) so the rules for
 * recognising and reconciling an `IfcGloballyUniqueId` live in one module rather
 * than inside the merge loop.
 */

import { deterministicGlobalId, getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import type { IfcSourceBytes } from '@ifc-lite/parser';
import { asSourceBytes } from '@ifc-lite/parser';
import type { ExportEntityRef } from './entity-iteration.js';
import { stepContentKey } from './merged-content-key.js';
import { duplicateSetWarnings, untypedTypeWarnings } from './merged-duplicate-sets.js';
import { unitScalesEqual } from './merged-context.js';
import type { GuidShapeSource } from './merged-shared-shape.js';
import { stepRecordHead } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';

/**
 * An IfcGloballyUniqueId is exactly 22 characters of the buildingSMART base64
 * alphabet. We use this to recognise a rooted entity (IfcRoot subtype) by its
 * first attribute. Geometry/list entities never carry a string there, but some
 * non-rooted RESOURCE entities lead with a Name/Identifier string that can
 * legitimately be 22 charset chars (e.g. a coded property key). Those are
 * excluded with a schema-derived rootedness check ({@link isRootedType}) so
 * their Name is never mistaken for a GlobalId — otherwise the GlobalId
 * reconciliation could drop or rename them.
 */
const GLOBAL_ID_RE = /^[0-9A-Za-z_$]{22}$/;

/** True for IfcRelationship subtypes (objectified relationships), which GlobalId reconciliation never unifies. */
export function isRelationshipType(typeUpper: string): boolean {
  return typeUpper.startsWith('IFCREL');
}

/** Relationships and conversion-created proxies keep distinct records. */
export function canUnifyByGlobalId(sourceType: string, writtenType = sourceType): boolean {
  return !isRelationshipType(sourceType) && !isRelationshipType(writtenType)
    && (writtenType !== 'IFCPROXY' || sourceType === writtenType);
}

/**
 * IfcProject and every spatial element (site, building, storey, space, the
 * IFC4X3 facilities and their parts, spatial zones). Discipline models share
 * these by GlobalId and often differ in Name or Elevation, so a repeat of one
 * unifies without a content check (#12648). Schema-derived, like
 * {@link isRootedType}; the Rust twin is `guid::is_shared_container_type`.
 */
export function isSharedContainerType(typeUpper: string): boolean {
  let known = sharedContainers.get(typeUpper);
  if (known === undefined) {
    const chain = getInheritanceChainAcrossSchemas(typeUpper);
    known = chain.includes('IfcProject') || chain.includes('IfcContext')
      || chain.includes('IfcSpatialElement') || chain.includes('IfcSpatialStructureElement');
    sharedContainers.set(typeUpper, known);
  }
  return known;
}
const sharedContainers = new Map<string, boolean>();

/** Where a record's source bytes are in its model, and its type. */
export interface RecordSpan { byteOffset: number; byteLength: number; type: string }

/** One model's source, as {@link unifiesByContent} reads records from it. */
export interface ModelOrigin {
  /** The model's own source schema and length unit scale, before any conversion or rescale. */
  schema: string;
  scale: number;
  bytes: IfcSourceBytes;
  /** Every record of the model by local id: a property set's members are read through it. */
  index: { get(localId: number): RecordSpan | undefined };
}

/** A record's source: its model, and its span there. `key` caches its content key once read. */
export interface RecordOrigin {
  origin: ModelOrigin;
  span: RecordSpan;
  key?: string;
}

/** Local id `localId` of the model `origin` describes, as {@link unifiesByContent} reads it. */
export const recordOrigin = (origin: ModelOrigin, localId: number): RecordOrigin => ({ origin, span: origin.index.get(localId)! });

/** A record's source text. */
export const textOf = (bytes: IfcSourceBytes, span: RecordSpan): string => bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);

function contentKeyOf({ origin, span }: RecordOrigin): string {
  return stepContentKey(textOf(origin.bytes, span), id => {
    const member = origin.index.get(id);
    return member === undefined ? undefined : textOf(origin.bytes, member);
  });
}

/**
 * Whether a later record that repeats the GlobalId `earlier` was written
 * under, and meets every other condition for unifying onto it, is unified
 * (#12648). A container always is ({@link isSharedContainerType}). Anything
 * else is only when its content matches the earlier record's
 * (`merged-content-key.ts`); otherwise the caller keeps it, re-stamped, and
 * reports it. The emit pass (`planModel`) and the drop planner
 * (`PlannerGuids`) both decide through this, so their verdicts agree. The Rust
 * twin is `guid::unifies_by_content`.
 *
 * Content is compared only between models with the same source schema and the
 * same source length unit: across those the same record is written
 * differently (an IFC2X3 wall has no PredefinedType, a door's OverallHeight is
 * `2100.` in millimetres and `2.1` in metres), and merging a file with its own
 * conversion would otherwise duplicate it. Such repeats unify by GlobalId alone,
 * as before. Known gap: an edit made together with a schema conversion or a
 * unit change goes undetected.
 */
export function unifiesByContent(typeUpper: string, earlier: RecordOrigin, later: RecordOrigin): boolean {
  if (isSharedContainerType(typeUpper)) return true;
  if (earlier.origin.schema !== later.origin.schema || !unitScalesEqual(earlier.origin.scale, later.origin.scale)) return true;
  // Both keys are kept: a self-merge, or N models repeating one record, reads the earlier once, and a
  // later record compared with several copies (`matchCopy`) is read once too.
  return (earlier.key ??= contentKeyOf(earlier)) === (later.key ??= contentKeyOf(later));
}

/**
 * What a later record repeating a GlobalId unifies onto (#12648): the first of
 * `copies` (the record first written under it, then each copy re-stamped from
 * it, in write order) that `mayUnify` allows and whose content matches;
 * `'apart'` when one was allowed but none matched, so the record is re-stamped
 * and reported; `undefined` when none was allowed. The emit pass
 * ({@link MergedGuids.match}) and the drop planner decide through this. The
 * Rust twin is `guid::match_copy`.
 */
export function matchCopy<R extends RecordOrigin>(copies: Iterable<R>, typeUpper: string, later: RecordOrigin, mayUnify: (record: R) => boolean): R | 'apart' | undefined {
  let apart = false;
  for (const copy of copies) {
    if (!mayUnify(copy)) continue;
    if (unifiesByContent(typeUpper, copy, later)) return copy;
    apart = true;
  }
  return apart ? 'apart' : undefined;
}

/** How many GlobalIds the kept-apart warning names. */
const NAMED_GUIDS = 3;

/** What an emitted GlobalId resolves to: the record that wrote it, its unit scale, and whether a later repeat may unify onto it. */
export interface GuidRecord extends GuidShapeSource, RecordOrigin {
  finalId: number;
  scale: number;
  canUnify: boolean;
}

/**
 * Every GlobalId emitted so far, by the record that wrote it, plus the later
 * records written with a new GlobalId because their content differs from that
 * record's (#12648), reported once as a merge warning. The warning names the
 * lowest GlobalIds rather than the first written, as the Rust twin
 * (`guid::KeptApart`) writes records in another order. Each such copy is
 * remembered under the GlobalId it repeats, so a later model carrying the same
 * edit unifies onto it rather than being re-stamped again.
 */
export class MergedGuids extends Map<string, GuidRecord> {
  private keptApart = 0;
  private readonly keptApartGuids = new Set<string>();
  private readonly copies = new Map<string, string[]>();
  private readonly keptApartIds = new Set<number>();

  /** A record repeating `guid` was kept apart by content and re-stamped as `minted`, written as `finalId`. */
  noteKeptApart(guid: string, minted: string, finalId: number): void {
    this.keptApart++;
    this.keptApartIds.add(finalId);
    this.keptApartGuids.add(guid);
    const copies = this.copies.get(guid);
    if (copies === undefined) this.copies.set(guid, [minted]);
    else copies.push(minted);
  }

  /** {@link matchCopy} over the record written under `guid` and every copy re-stamped from it. */
  match(guid: string, typeUpper: string, later: RecordOrigin, mayUnify: (record: GuidRecord) => boolean): GuidRecord | 'apart' | undefined {
    return matchCopy(this.copiesOf(guid), typeUpper, later, mayUnify);
  }

  /** The record `guid` or a copy re-stamped from it was written as `finalId`: what a repeat unified onto. */
  unifiedOnto(guid: string, finalId: number | undefined): GuidRecord | undefined {
    return finalId === undefined ? undefined : this.copiesOf(guid).find(record => record.finalId === finalId);
  }

  private copiesOf(guid: string): GuidRecord[] {
    return [guid, ...this.copies.get(guid) ?? []].map(g => this.get(g)).filter((r): r is GuidRecord => r !== undefined);
  }

  /**
   * The kept-apart warning, then {@link duplicateSetWarnings} and {@link untypedTypeWarnings} over the written
   * `lines`. `untyped` pairs each occurrence a later typing relation lost to an earlier one with that relation's type.
   */
  warnings(
    lines: readonly string[],
    modelOffsets: ReadonlyMap<string, number>,
    untyped: readonly (readonly [number, number])[] = [],
  ): string[] {
    if (this.keptApart === 0) return [];
    const named = [...this.keptApartGuids].sort().slice(0, NAMED_GUIDS).join(', ');
    return [
      `${this.keptApart} record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${named}`,
      ...duplicateSetWarnings(lines, this.keptApartIds, modelOffsets, readLeadingGuid),
      ...untypedTypeWarnings(lines, this.keptApartIds, untyped, modelOffsets, readLeadingGuid),
    ];
  }
}

export function canUnifyEmittedRecord(sourceType: string, converted?: string): boolean {
  if (converted === undefined) return canUnifyByGlobalId(sourceType);
  const head = stepRecordHead(converted);
  return head !== null && canUnifyByGlobalId(sourceType, converted.slice(head.typeStart, head.typeEnd).toUpperCase());
}

/**
 * Whether `type` is an IfcRoot subtype — a schema-derived replacement for a
 * hand-maintained denylist of "non-rooted types whose first attribute happens
 * to be a string". A denylist has to be told about every such type by hand and
 * silently under-covers as the schema grows — `IfcMaterialProfileWithOffsets`
 * and several other resource types were missing and got their leading Name
 * treated as a GlobalId, corrupting ordinary model data on a collision.
 *
 * `getInheritanceChainAcrossSchemas` walks the bundled IFC2X3/IFC4/IFC4X3
 * schema union to the entity's root ancestor; a rooted entity's chain always
 * ends in `IfcRoot`. This mirrors the Rust side's `IfcType::is_subtype_of`
 * schema check, so the two implementations of "is this rooted" agree instead
 * of drifting apart as separate hand-maintained lists.
 *
 * A type unknown to every bundled schema (typo, vendor extension) yields an
 * empty chain and is treated as non-rooted — the same safe-miss direction the
 * old denylist documented: it just skips one GlobalId reconciliation.
 */
export function isRootedType(type: string): boolean {
  return getInheritanceChainAcrossSchemas(type).includes('IfcRoot');
}

function leadingGuidStart(entityText: string): number {
  let open = entityText.indexOf('(');
  if (open >= 0 && entityText.slice(0, open).includes('/*')) open = stepRecordHead(entityText)?.open ?? -1;
  if (open === -1) return -1;
  const quote = skipStepTrivia(entityText, open + 1);
  return entityText[quote] === "'" ? quote + 1 : -1;
}

/** Read the GlobalId actually emitted after remap, re-stamping or conversion. */
export function readLeadingGuid(entityText: string): string | null {
  const start = leadingGuidStart(entityText);
  if (start === -1 || entityText[start + 22] !== "'") return null;
  const raw = entityText.slice(start, start + 22);
  return GLOBAL_ID_RE.test(raw) ? raw : null;
}

/**
 * Mint a fresh, deterministic, collision-free GlobalId for an entity whose id
 * collides. Seeded from the original GlobalId and the model's stable id so the
 * output is reproducible and does not churn when an unrelated earlier model
 * changes size; checked against both already-emitted ids and the ids minted
 * so far for this model.
 */
export function mintUniqueGuid(
  original: string,
  modelId: string,
  emitted: ReadonlyMap<string, unknown>,
  pendingMinted: Set<string>,
): string {
  let candidate = deterministicGlobalId(`${original}#${modelId}`);
  let n = 0;
  while (emitted.has(candidate) || pendingMinted.has(candidate)) {
    candidate = deterministicGlobalId(`${original}#${modelId}#${n++}`);
  }
  pendingMinted.add(candidate);
  return candidate;
}

/**
 * Read an entity's GlobalId (first attribute), usually from its head alone.
 * Returns the 22-char id for a rooted entity, or `null` for any entity whose
 * first attribute is not a GlobalId (geometry, lists, property atoms, …).
 */
export function extractGlobalIdFast(
  ref: ExportEntityRef,
  source: Uint8Array | IfcSourceBytes,
): string | null {
  // Non-rooted resource entities (property/quantity/material/style/actor …)
  // lead with a Name string that can itself be 22 charset chars; never treat
  // those as a GlobalId or reconciliation would drop/rename them.
  if (!isRootedType(ref.type ?? '')) return null;
  const bytes = asSourceBytes(source);
  const recordEnd = ref.byteOffset + ref.byteLength;
  const headEnd = Math.min(ref.byteOffset + 128, recordEnd);
  const guid = readLeadingGuid(bytes.decodeUtf8(ref.byteOffset, headEnd));
  // Leading trivia can put the first slot outside the usual head window.
  return guid ?? (headEnd < recordEnd ? readLeadingGuid(bytes.decodeUtf8(ref.byteOffset, recordEnd)) : null);
}

/** Every rooted entity's GlobalId, by local id in index order: what GlobalId reconciliation works from. */
export function readLocalGuids(
  index: Iterable<[number, ExportEntityRef]>,
  source: Uint8Array | IfcSourceBytes,
): Map<number, string> {
  const guids = new Map<number, string>();
  for (const [id, ref] of index) {
    const guid = extractGlobalIdFast(ref, source);
    if (guid !== null) guids.set(id, guid);
  }
  return guids;
}

/**
 * Replace an entity's GlobalId (first quoted attribute) with `newGuid`.
 * `newGuid` is a 22-char IFC id (no quote in its charset), so this is safe.
 */
export function replaceGlobalId(entityText: string, newGuid: string): string {
  const start = leadingGuidStart(entityText);
  if (start === -1) return entityText;
  const q2 = entityText.indexOf("'", start);
  if (q2 === -1) return entityText;
  return entityText.slice(0, start) + newGuid + entityText.slice(q2);
}
