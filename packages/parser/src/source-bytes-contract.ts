/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared interface, wire transfer contract, empty singleton, and range/hash helpers
 * for `IfcSourceBytes`. Kept free of `MutableSourceBytes` / `BlockStore` imports.
 */

import type { RefBloom } from './block-ref-bloom.js';

/**
 * Structured-clone-safe description of a source, for handing it to a worker
 * WITHOUT materialising it on the sending side.
 *
 * `blocked` is declared here but not yet produced; it is the shape the
 * compressed implementation will post.
 */
export type IfcSourceTransfer =
  | { kind: 'contiguous'; bytes: Uint8Array; contentKey: string | null }
  | {
      kind: 'blocked';
      blocks: Uint8Array;
      index: Uint32Array;
      storedMask: Uint8Array;
      blockSize: number;
      totalLength: number;
      refBloom?: RefBloom;
      /**
       * Required, unlike the contiguous arm's nullable key. A contiguous
       * receiver can recompute a missing key with one linear pass over bytes it
       * already holds; a blocked one would have to inflate every block to do
       * it. Making it non-nullable here forces the compression swap to compute
       * and carry the key eagerly, while the source is still contiguous.
       */
      contentKey: string;
    };

export interface IfcSourceBytes {
  /** Logical (uncompressed) length. `0` means "this model has no source". */
  readonly byteLength: number;

  /**
   * Alias of {@link byteLength}, kept so existing `?.length` guards compile
   * and behave identically. Prefer `byteLength` in new code.
   */
  readonly length: number;

  /** True when the bytes are contiguous and resident: `slice` is a view and
   *  `materialize` is free. */
  readonly isResident: boolean;

  /** Stable identity of the CONTENT. `null` when there is no source. */
  readonly contentKey: string | null;

  /**
   * Bytes in `[start, end)`. Clamped to the source and never throws, so a
   * caller reading a stale byte range gets an empty or short view rather than
   * an exception. Returns a view when resident.
   */
  slice(start: number, end: number): Uint8Array;

  /** UTF-8 decode of `[start, end)`, without allocating an intermediate view
   *  when the implementation can avoid it. This is the hot path. */
  decodeUtf8(start: number, end: number): string;

  /**
   * The whole source as one contiguous view. May allocate `byteLength` bytes,
   * so callers must drop the result promptly. Prefer
   * {@link withMaterialized}, which makes that structural.
   */
  materialize(): Uint8Array;

  /** Scoped {@link materialize}: the buffer cannot outlive the callback. */
  withMaterialized<T>(fn: (bytes: Uint8Array) => T): T;

  /** Async form of {@link withMaterialized}. */
  withMaterializedAsync<T>(fn: (bytes: Uint8Array) => Promise<T>): Promise<T>;

  /** Describe the source for a worker without materialising it here. */
  toTransferable(): IfcSourceTransfer;
}

/** FNV-1a over the whole buffer. Matches the viewer's existing source hash. */
export function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${bytes.length.toString(16)}-${(h >>> 0).toString(16)}`;
}

/**
 * Clamp a half-open range to `[0, len]`, tolerating reversed or wild input.
 *
 * Only NaN falls back to 0. Infinities are truncated and clamped like any
 * other out-of-range number, so `decodeUtf8(2, Infinity)` means "to the end"
 * rather than the empty string — a caller expressing an open upper bound that
 * way should get the remainder, not silence.
 */
export function clampRange(start: number, end: number, len: number): [number, number] {
  const clamp = (v: number): number =>
    Number.isNaN(v) ? 0 : Math.max(0, Math.min(Math.trunc(v), len));
  const s = clamp(start);
  const e = clamp(end);
  return e < s ? [s, s] : [s, e];
}

/**
 * The no-source state, shared. Frozen and stateless, so it is safe to hand the
 * same instance to every store that has no bytes.
 */
class EmptySourceBytes implements IfcSourceBytes {
  readonly byteLength = 0;
  readonly length = 0;
  readonly isResident = true;
  readonly contentKey = null;

  // A FRESH array each call: callers occasionally write into what they get
  // back, and a shared mutable empty would couple them.
  slice(): Uint8Array { return new Uint8Array(0); }
  decodeUtf8(): string { return ''; }
  materialize(): Uint8Array { return new Uint8Array(0); }
  withMaterialized<T>(fn: (bytes: Uint8Array) => T): T { return fn(new Uint8Array(0)); }
  withMaterializedAsync<T>(fn: (bytes: Uint8Array) => Promise<T>): Promise<T> {
    return fn(new Uint8Array(0));
  }
  toTransferable(): IfcSourceTransfer {
    return { kind: 'contiguous', bytes: new Uint8Array(0), contentKey: null };
  }
}

/** The canonical "this model has no source" value. */
export const EMPTY_SOURCE_BYTES: IfcSourceBytes = Object.freeze(new EmptySourceBytes());

/**
 * Narrowing helper for the call sites that accept either shape.
 *
 * Checks every member EXCEPT `contentKey`, deliberately: that is a lazy getter
 * which hashes the whole file on first read, and this predicate runs inside
 * `asSourceBytes` — i.e. in the `EntityExtractor` constructor. Probing it here
 * would turn a type check into a full-file scan.
 */
export function isSourceBytes(value: unknown): value is IfcSourceBytes {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Partial<IfcSourceBytes>;
  return (
    typeof s.byteLength === 'number'
    && typeof s.length === 'number'
    && typeof s.isResident === 'boolean'
    && typeof s.slice === 'function'
    && typeof s.decodeUtf8 === 'function'
    && typeof s.materialize === 'function'
    && typeof s.withMaterialized === 'function'
    && typeof s.withMaterializedAsync === 'function'
    && typeof s.toTransferable === 'function'
  );
}
