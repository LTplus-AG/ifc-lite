/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { f64BitsLEBytes, u32LEBytes } from './little-endian.js';
import type {
  ElementPayload,
  LayerPayload,
  NodeKind,
  PropertySetPayload,
  PropertyValue,
  RelationshipPayload,
} from './node-hash.js';

const KIND_TAG: Record<Exclude<NodeKind, 'geometry-mesh'>, number> = {
  'property-set': 1,
  relationship: 2,
  layer: 3,
  element: 4,
};

/**
 * Ordinal UTF-8 byte compare — NOT locale-aware, so sort order never depends
 * on ICU/locale data across runtimes (spec §3.2).
 *
 * Compares the **NFC-normalized** bytes, exactly the bytes {@link ByteWriter.str}
 * will later encode. Sorting the raw strings while encoding the normalized ones
 * would let the *pre-normalization spelling* pick the set order: `{"é"(NFD),
 * "z"}` and `{"é"(NFC), "z"}` are the same set after NFC, but raw-byte order
 * puts `é`(NFD, `0x65 0xcc 0x81`) before `z` and `é`(NFC, `0xc3 0xa9`) after it,
 * so one canonical input would produce two different hashes. That dual is worse
 * for a verifier than a collision — it makes "recompute and compare" fail on
 * honest data. Sort key and encoding must agree; they are the same bytes here.
 *
 * Ties — two entries of one set whose keys normalize to the SAME NFC form — are
 * not resolved here and must not be: see {@link assertUniqueSetKeys}. Equal keys
 * have no defined order, so a keyed set containing them has no canonical form,
 * and such payloads are rejected before anything is encoded.
 */
export function compareUtf8(a: string, b: string): number {
  const ea = textEncoder.encode(a.normalize('NFC'));
  const eb = textEncoder.encode(b.normalize('NFC'));
  const len = Math.min(ea.length, eb.length);
  for (let i = 0; i < len; i++) {
    if (ea[i] !== eb[i]) return ea[i] - eb[i];
  }
  return ea.length - eb.length;
}

const textEncoder = new TextEncoder();

/**
 * Thrown when a keyed set (property-set properties, relationship roles, element
 * components) carries two entries whose keys are EQUAL under the canonical
 * comparison — either the same string twice, or two different spellings with
 * the same NFC form (`"Ä"` vs `"Ä"`).
 *
 * Such a payload has no canonical form, which in a hash-based identity scheme
 * is a second preimage. Both halves are real and both were observed on the
 * pre-freeze encoder (see spec §3.2):
 *
 * - **Ambiguity.** Equal keys have no defined order, so which of the two the
 *   sort emits first is unspecified — but each entry carries a VALUE beyond its
 *   key, so the two orders write different value bytes and hash differently.
 *   One logical set, two roots: "recompute and compare" fails on honest data.
 * - **Second preimage.** Because the sort key and the encoded key are the same
 *   NFC bytes, two genuinely different payloads — `{"Ä": A, "Ä": B}`
 *   and `{"Ä": A, "Ä": B}`, which disagree about which spelling
 *   holds which value — produce byte-identical encodings and therefore one
 *   hash. A certificate would happily verify the wrong model.
 *
 * Rejecting is the right resolution rather than inventing a tiebreak (e.g.
 * falling back to raw-byte order): a tiebreak makes the hash deterministic
 * again, but it does so by blessing two distinct models as one — it keeps the
 * second preimage and only hides the ambiguity. Refusing to hash keeps the
 * hash total on the payloads it does accept.
 *
 * Like the geometry-mesh domain checks, this is a **conformance rule, not part
 * of the wire format**: it changes no accepted payload's bytes, and no golden
 * vector can pin it, because a vector fixes how an accepted payload encodes
 * while this fixes which payloads are accepted at all.
 */
export class AmbiguousSetKeyError extends Error {
  /** The set-valued field that carried the duplicate, e.g. `'property-set.properties'`. */
  readonly field: string;
  /** The shared NFC-normalized key the two entries collapse onto. */
  readonly normalizedKey: string;
  /** The two raw spellings, in producer order. */
  readonly rawKeys: readonly [string, string];

  constructor(field: string, rawA: string, rawB: string) {
    const normalized = rawA.normalize('NFC');
    const escape = (s: string) =>
      [...s].map((c) => (c.codePointAt(0)! < 0x7f ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`)).join('');
    super(
      `@ifc-lite/provenance: ${field} has two entries with the same key after NFC ` +
        `normalization: "${escape(rawA)}" and "${escape(rawB)}" both normalize to ` +
        `"${escape(normalized)}". A set with duplicate keys has no canonical form — the ` +
        'entries carry different values, so the order the sort happens to pick decides the ' +
        'bytes (one model, two hashes), and swapping which spelling holds which value ' +
        'produces the SAME bytes (two models, one hash — a second preimage a certificate ' +
        'would verify). node-hash-v0 REJECTS these payloads rather than picking a tiebreak, ' +
        'which would only hide the ambiguity while keeping the collision (spec §3.2). ' +
        'Deduplicate or re-spell the keys before hashing.',
    );
    this.name = 'AmbiguousSetKeyError';
    this.field = field;
    this.normalizedKey = normalized;
    this.rawKeys = [rawA, rawB];
  }
}

/**
 * Reject a keyed set whose keys are not unique under the canonical comparison.
 *
 * Runs on the ALREADY-SORTED array: {@link compareUtf8} returns 0 exactly for
 * keys that collapse to the same NFC bytes, so all such entries form one
 * contiguous run after sorting and an adjacent-pair scan is complete in O(n).
 *
 * Deliberately NOT applied to the bare child-hash sets (`relationship` role
 * refs, `layer.childHashes`). There an entry IS its key: it carries no payload
 * beyond the string that was sorted, so equal entries encode to identical bytes
 * and the byte stream genuinely does not depend on their relative order. No
 * ambiguity exists there, so rejecting would refuse payloads that hash
 * unambiguously today — an unforced narrowing of the frozen format's accepted
 * input set.
 */
function assertUniqueSetKeys<T>(
  sorted: readonly T[],
  keyOf: (entry: T) => string,
  field: string,
): void {
  for (let i = 1; i < sorted.length; i++) {
    const prev = keyOf(sorted[i - 1]);
    const cur = keyOf(sorted[i]);
    if (compareUtf8(prev, cur) === 0) throw new AmbiguousSetKeyError(field, prev, cur);
  }
}

/** Reject element component keys that `encodeElement` would reject, without
 *  the hashes: lets the convergence oracle refuse the same states (#13756). */
export function assertUniqueComponentKeys(keys: readonly string[]): void {
  assertUniqueSetKeys([...keys].sort(compareUtf8), (k) => k, 'element.components');
}

/** Growable little-endian byte writer implementing the common framing rules
 *  from spec §3.2 (magic header, length-prefixed strings, LE integers/floats). */
class ByteWriter {
  private readonly chunks: Uint8Array[] = [];

  u8(v: number): void {
    this.chunks.push(Uint8Array.of(v & 0xff));
  }

  u32(v: number): void {
    this.chunks.push(u32LEBytes(v));
  }

  f64(v: number): void {
    this.chunks.push(f64BitsLEBytes(v));
  }

  /** NFC-normalized, `u32` LE byte-length prefix, then UTF-8 bytes. */
  str(s: string): void {
    const bytes = textEncoder.encode(s.normalize('NFC'));
    this.u32(bytes.length);
    this.chunks.push(bytes);
  }

  /** 4-byte ASCII magic `"NHV0"` + 1-byte kind tag + 1-byte format version (0). */
  header(kind: Exclude<NodeKind, 'geometry-mesh'>): void {
    this.chunks.push(textEncoder.encode('NHV0'));
    this.u8(KIND_TAG[kind]);
    this.u8(0);
  }

  finish(): Uint8Array<ArrayBuffer> {
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

function writePropertyValue(w: ByteWriter, value: PropertyValue): void {
  if (value === null) {
    w.u8(0);
  } else if (typeof value === 'string') {
    w.u8(1);
    w.str(value);
  } else if (typeof value === 'number') {
    w.u8(2);
    // Normalize -0 to 0 so it hashes identically to +0 (same rationale as
    // packages/ifcx/src/canonical.ts's canonicalStringify).
    w.f64(value === 0 ? 0 : value);
  } else if (typeof value === 'boolean') {
    w.u8(3);
    w.u8(value ? 1 : 0);
  } else {
    throw new Error(`@ifc-lite/provenance: unhashable property value: ${typeof value}`);
  }
}

export function encodePropertySet(payload: PropertySetPayload): Uint8Array<ArrayBuffer> {
  const w = new ByteWriter();
  w.header('property-set');
  w.str(payload.name);
  const sorted = [...payload.properties].sort((a, b) => compareUtf8(a.name, b.name));
  assertUniqueSetKeys(sorted, (p) => p.name, 'property-set.properties');
  w.u32(sorted.length);
  for (const p of sorted) {
    w.str(p.name);
    writePropertyValue(w, p.value);
  }
  return w.finish();
}

export function encodeRelationship(payload: RelationshipPayload): Uint8Array<ArrayBuffer> {
  const w = new ByteWriter();
  w.header('relationship');
  w.str(payload.relType);
  const roles = [...payload.roles].sort((a, b) => compareUtf8(a.roleName, b.roleName));
  assertUniqueSetKeys(roles, (r) => r.roleName, 'relationship.roles');
  w.u32(roles.length);
  for (const role of roles) {
    w.str(role.roleName);
    const refs = [...role.refs].sort(compareUtf8);
    w.u32(refs.length);
    for (const ref of refs) w.str(ref);
  }
  return w.finish();
}

export function encodeLayer(payload: LayerPayload): Uint8Array<ArrayBuffer> {
  const w = new ByteWriter();
  w.header('layer');
  w.str(payload.layerId);
  const children = [...payload.childHashes].sort(compareUtf8);
  w.u32(children.length);
  for (const c of children) w.str(c);
  return w.finish();
}

export function encodeElement(payload: ElementPayload): Uint8Array<ArrayBuffer> {
  const w = new ByteWriter();
  w.header('element');
  w.str(payload.key);
  w.str(payload.ifcType);
  const comps = [...payload.components].sort((a, b) => compareUtf8(a.componentKey, b.componentKey));
  assertUniqueSetKeys(comps, (c) => c.componentKey, 'element.components');
  w.u32(comps.length);
  for (const c of comps) {
    w.str(c.componentKey);
    w.str(c.hash);
  }
  return w.finish();
}
