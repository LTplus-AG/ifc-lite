/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one reader of a stored provenance manifest.
 *
 * A stored layer's manifest is untrusted JSON: layers from other tools,
 * and history written before the manifest was validated on every write,
 * can lack an author, carry a non-string principal, omit `created` or
 * `intent`, or hold `null`. `readProvenance` returns a value whose type
 * says what is actually known, so a reader cannot dereference a field
 * that is not there. Only the fields the v1 schema declares
 * (docs/architecture/layer-prs/03-provenance.md §3.1) are read; an
 * undeclared key, such as an extra author key, is not returned. The raw
 * stored value, undeclared keys included, is `getProvenance()`. Stored files
 * are never rewritten.
 */

import type { IfcxFile } from './types.js';
import { PROVENANCE_KEY } from './types.js';
import { AUTHOR_KINDS } from './provenance.js';
import type {
  AuthorKind,
  IdentityMapEntry,
  MergeRecord,
  MergeResolution,
  ProvenanceBase,
  ProvenanceCheck,
  ProvenanceManifest,
  ProvenanceSignature,
  WaivedCheck,
} from './provenance.js';

/** A stored author. `principal` is `undefined` when the layer names nobody. */
export interface StoredProvenanceAuthor {
  /** `undefined` when the stored kind is missing or not agent | human | hybrid. */
  kind: AuthorKind | undefined;
  /** The stored principal when it is a string (kept as written), else `undefined`. */
  principal: string | undefined;
  tool?: string;
  model?: string;
  session?: string;
}

/**
 * A stored manifest as read back: the declared v1 fields. Equal to the
 * written `ProvenanceManifest` when that was valid and held no undeclared
 * key; otherwise each field is what can be read off it.
 */
export interface StoredProvenance
  extends Omit<ProvenanceManifest, 'v' | 'author' | 'intent' | 'created'> {
  v?: number;
  /** Always present; an absent or malformed author reads as an unknown one. */
  author: StoredProvenanceAuthor;
  intent?: string;
  created?: string;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isOptionalString = (value: unknown): boolean => value === undefined || isString(value);

/** Copy the string-valued keys among `keys` from `from` onto `to`. */
function copyStrings<T extends object>(to: T, from: Json, keys: readonly (keyof T & string)[]): T {
  for (const key of keys) {
    if (isString(from[key])) (to as Json)[key] = from[key];
  }
  return to;
}

/**
 * The array's entries `read` can read, each a fresh record of its declared
 * fields (never the stored object), or `[]` for a non-array.
 */
function listOf<T>(value: unknown, read: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value) {
    const item = read(entry);
    if (item !== undefined) out.push(item);
  }
  return out;
}

/** A stated principal is any string, kept as written; anything else names nobody. */
function readStatedPrincipal(author: unknown): string | undefined {
  return isObject(author) && isString(author.principal) ? author.principal : undefined;
}

function readAuthor(value: unknown): StoredProvenanceAuthor {
  const a = isObject(value) ? value : {};
  const author: StoredProvenanceAuthor = {
    kind: AUTHOR_KINDS.includes(a.kind as AuthorKind) ? (a.kind as AuthorKind) : undefined,
    principal: readStatedPrincipal(a),
  };
  return copyStrings(author, a, ['tool', 'model', 'session']);
}

/**
 * A declared base that cannot be read must not read as no base (`null`), which
 * merges treat as a baseless import. A string id with no kind keeps its id as
 * a layer base (MCP already resolved it so); anything else, including an
 * unknown kind, reads as a layer base with an empty id. Either way a merge
 * that cannot match it refuses it as unrelated.
 */
function readBase(value: unknown): ProvenanceBase | null {
  if (value === null || value === undefined) return null;
  if (isObject(value) && isString(value.id)) {
    if (value.kind === 'layer' || value.kind === 'stack') return { kind: value.kind, id: value.id };
    if (value.kind === undefined) return { kind: 'layer', id: value.id };
  }
  return { kind: 'layer', id: '' };
}

/**
 * Scope claims restrict a layer, so an unreadable claim is never dropped
 * (that would widen it): it is kept as its JSON text, which parses as no
 * valid claim and fails verification. A bare value reads as a one-claim list;
 * only an absent or null list is unrestricted.
 */
function readScopeClaims(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const toClaim = (entry: unknown): string => (isString(entry) ? entry : JSON.stringify(entry) ?? String(entry));
  return Array.isArray(value) ? value.map(toClaim) : [toClaim(value)];
}

/**
 * Checks gate merges, so a malformed entry is kept as a failing check
 * rather than dropped: it can never make a layer read as all-green.
 */
function readCheck(value: unknown): ProvenanceCheck {
  const c = isObject(value) ? value : {};
  const tool = isString(c.tool) ? c.tool : undefined;
  const wellFormed =
    tool !== undefined && isOptionalString(c.spec) && isOptionalString(c.specDigest) && isOptionalString(c.report);
  const check: ProvenanceCheck = {
    tool: tool ?? '',
    result: wellFormed && c.result === 'pass' ? 'pass' : 'fail',
  };
  return copyStrings(check, c, ['spec', 'specDigest', 'report']);
}

/** An absent or null list has no checks; a bare value reads as one (failing) check. */
function readChecks(value: unknown): ProvenanceCheck[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map(readCheck);
  return [{ ...readCheck(value), result: 'fail' }];
}

const readString = (e: unknown): string | undefined => (isString(e) ? e : undefined);
const readIdentityEntry = (e: unknown): IdentityMapEntry | undefined =>
  isObject(e) && isString(e.base) && isString(e.here) && isString(e.reason)
    ? { base: e.base, here: e.here, reason: e.reason }
    : undefined;
function readResolution(e: unknown): MergeResolution | undefined {
  if (!isObject(e) || !isString(e.entity) || !isOptionalString(e.componentKey)) return undefined;
  if (e.choice !== 'ours' && e.choice !== 'theirs' && e.choice !== 'edited') return undefined;
  return copyStrings<MergeResolution>({ entity: e.entity, choice: e.choice }, e, ['componentKey']);
}
const readWaiver = (e: unknown): WaivedCheck | undefined =>
  isObject(e) && isString(e.spec) && isString(e.reason) && isString(e.waivedBy)
    ? { spec: e.spec, reason: e.reason, waivedBy: e.waivedBy }
    : undefined;
const readSignature = (e: unknown): ProvenanceSignature | undefined =>
  isObject(e) && e.alg === 'ed25519' && isString(e.key) && isString(e.sig)
    ? { alg: 'ed25519', key: e.key, sig: e.sig }
    : undefined;

/**
 * A record naming its candidate still marks a merge layer (auto-merge
 * idempotency looks it up by candidate); an unreadable `into` or `resolver`
 * reads as empty.
 */
function readMerge(value: unknown): MergeRecord | null {
  if (!isObject(value) || !isString(value.candidate)) return null;
  return {
    candidate: value.candidate,
    into: isString(value.into) ? value.into : '',
    resolutions: listOf(value.resolutions, readResolution),
    waived_checks: listOf(value.waived_checks, readWaiver),
    resolver: isString(value.resolver) ? value.resolver : '',
  };
}

/** The manifest value exactly as stored on the header. */
function storedManifest(file: IfcxFile): unknown {
  const header: unknown = file.header;
  return isObject(header) ? header[PROVENANCE_KEY] : undefined;
}

/**
 * `readProvenance(file)?.author.principal` without reading the rest of the
 * manifest, for callers that run per path per layer.
 */
export function readPrincipal(file: IfcxFile): string | undefined {
  const m = storedManifest(file);
  return isObject(m) ? readStatedPrincipal(m.author) : undefined;
}

/**
 * Read a layer's provenance manifest. `undefined` means the layer carries
 * none: the key is absent, or holds `null` or another non-object.
 */
export function readProvenance(file: IfcxFile): StoredProvenance | undefined {
  const m = storedManifest(file);
  if (!isObject(m)) return undefined;
  const manifest: StoredProvenance = {
    author: readAuthor(m.author),
    base: readBase(m.base),
    parents: listOf(m.parents, readString),
    scope_claim: readScopeClaims(m.scope_claim),
    identity_map: listOf(m.identity_map, readIdentityEntry),
    checks: readChecks(m.checks),
    merge: readMerge(m.merge),
    signatures: listOf(m.signatures, readSignature),
  };
  if (typeof m.v === 'number') manifest.v = m.v;
  return copyStrings(manifest, m, ['intent', 'created', 'instructions_digest']);
}
