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
    known = chain.includes('IfcProject')
      || chain.includes('IfcSpatialElement') || chain.includes('IfcSpatialStructureElement');
    sharedContainers.set(typeUpper, known);
  }
  return known;
}
const sharedContainers = new Map<string, boolean>();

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

/** Who writes the GlobalIds one model introduces: {@link sourceFirstOwners}. */
export interface LocalGuidOwners {
  /** Each GlobalId written by more than one record → the local id first in source order. */
  owners: Map<string, number>;
  /** Every GlobalId the model introduces → its source-first local id; a mint avoids these. */
  written: Map<string, number>;
  /** The written records re-stamped (an earlier model or an earlier copy holds their GlobalId), in source order. */
  restamped: number[];
}

/**
 * The GlobalIds one model introduces, each mapped to the written record that
 * comes first in source byte order. That record keeps the GlobalId and any
 * other copy is re-stamped, as in Rust, which emits in `ModelIndex::order`;
 * the TS emit loop runs in express-id order (#12719). A re-stamp written
 * early in that order must not mint onto one of these before its record does.
 * `localGuids` must be in source order (`readLocalGuids`). A GlobalId already
 * in `emitted` is left out: an earlier model owns it. So are relationships:
 * the emit pass can still withhold one after planning (all subjects hidden, a
 * stripped member), and no later model unifies onto one, so the first copy
 * written keeps the GlobalId as before.
 */
export function sourceFirstOwners(
  localGuids: ReadonlyMap<number, string>,
  written: (localId: number) => boolean,
  typeOf: (localId: number) => string,
  emitted: ReadonlyMap<string, unknown>,
): LocalGuidOwners {
  const result: LocalGuidOwners = { owners: new Map(), written: new Map(), restamped: [] };
  for (const [id, guid] of localGuids) {
    if (!written(id) || isRelationshipType(typeOf(id).toUpperCase())) continue;
    const owner = emitted.has(guid) ? -1 : result.written.get(guid);
    if (owner === undefined) result.written.set(guid, id);
    else {
      if (owner !== -1) result.owners.set(guid, owner);
      result.restamped.push(id);
    }
  }
  return result;
}

/** {@link LocalGuidOwners} with every re-stamp minted up front: {@link sourceOrderGuids}. */
export interface SourceOrderGuids extends LocalGuidOwners {
  /** A `restamped` local id → the GlobalId it is written with. */
  mints: Map<number, string>;
  /** Every GlobalId minted for the model; a later mint avoids these. */
  minted: Set<string>;
}

/**
 * {@link sourceFirstOwners}, then each `restamped` record's GlobalId minted in
 * source order, as Rust's emit loop and both drop planners do. Minting as the
 * express-id emit loop reaches each record would hand the copies of one
 * repeated GlobalId their mints in another order, so a later model repeating
 * one would unify onto a different copy than in Rust (#12719).
 */
export function sourceOrderGuids(
  localGuids: ReadonlyMap<number, string>,
  written: (localId: number) => boolean,
  typeOf: (localId: number) => string,
  emitted: ReadonlyMap<string, unknown>,
  modelId: string,
): SourceOrderGuids {
  const owners = sourceFirstOwners(localGuids, written, typeOf, emitted);
  const minted = new Set<string>();
  const mints = new Map(owners.restamped.map(id => [id, mintUniqueGuid(localGuids.get(id)!, modelId, emitted, minted, owners.written)]));
  return { ...owners, mints, minted };
}

/**
 * Mint a fresh, deterministic, collision-free GlobalId for an entity whose id
 * collides. Seeded from the original GlobalId and the model's stable id so the
 * output is reproducible and does not churn when an unrelated earlier model
 * changes size; checked against already-emitted ids, the ids minted so far
 * for this model, and `reserved` (`LocalGuidOwners.written`), so a re-stamp
 * never takes a GlobalId a later record of the model still has to write (#12719).
 */
export function mintUniqueGuid(
  original: string,
  modelId: string,
  emitted: ReadonlyMap<string, unknown>,
  pendingMinted: Set<string>,
  reserved: ReadonlyMap<string, unknown>,
): string {
  let candidate = deterministicGlobalId(`${original}#${modelId}`);
  let n = 0;
  while (emitted.has(candidate) || pendingMinted.has(candidate) || reserved.has(candidate)) {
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

/**
 * Every rooted entity's GlobalId, by local id in source byte order (matching
 * Rust's `ModelIndex::order`): what GlobalId reconciliation works from (#12719).
 * `CompactEntityIndex` iterates by ascending express id, which diverges from
 * source order when a model's records are not strictly ascending in the DATA
 * section.
 */
export function readLocalGuids(
  index: Iterable<[number, ExportEntityRef]>,
  source: Uint8Array | IfcSourceBytes,
): Map<number, string> {
  const entries: Array<[number, number, string]> = [];
  let ordered = true;
  let prevOffset = -1;
  for (const [id, ref] of index) {
    const guid = extractGlobalIdFast(ref, source);
    if (guid === null) continue;
    if (ref.byteOffset < prevOffset) ordered = false;
    prevOffset = ref.byteOffset;
    entries.push([id, ref.byteOffset, guid]);
  }
  if (!ordered) entries.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const guids = new Map<number, string>();
  for (const [id, , guid] of entries) guids.set(id, guid);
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
