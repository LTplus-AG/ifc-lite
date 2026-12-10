/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coincident geometry in the DXF export (#12666): coordinates as the file
 * stores them, and keys that tell when two segments are the same LINE.
 */

import type { DrawingLine, Point2D } from '../types.js';

/** A coordinate as the DXF file stores it. */
export function fmt(n: number): string {
  // Non-finite input stays deterministic ('0.0'); the condition is surfaced
  // to the caller via DxfWriter.extend()'s once-per-document console.warn.
  if (!Number.isFinite(n)) return '0.0';
  // Fixed precision keeps output deterministic (stable for golden/round-trip
  // tests) while giving sub-micrometre resolution at metre scale.
  return n.toFixed(6);
}

/** A coordinate as the file reads it back: -0 and the non-finite `'0.0'` fallback key as 0. */
const keyCoord = (n: number): string => fmt(Number(fmt(n)) + 0);

const keyPoint = (p: Point2D): string => keyCoord(p.x) + ',' + keyCoord(p.y);

/** Two point keys in a fixed order, so a segment and its reverse agree. */
const joinKeys = (ka: string, kb: string): string => (ka < kb ? ka + ';' + kb : kb + ';' + ka);

/** Identity of a straight segment at the precision the file stores. */
export function dxfSegmentKey(a: Point2D, b: Point2D): string {
  return joinKeys(keyPoint(a), keyPoint(b));
}

/** Keys of the segments the exporter writes as `IFC-CUT` LINEs. */
export function cutLineKeys(lines: readonly DrawingLine[], map: (p: Point2D) => Point2D): Set<string> {
  const keys = new Set<string>();
  for (const line of lines) {
    if (line.visibility !== 'hidden' && line.category === 'cut') {
      keys.add(dxfSegmentKey(map(line.line.start), map(line.line.end)));
    }
  }
  return keys;
}

/**
 * Whether every edge of `ring` (closed unless `closed` is false) is already one of `keys`. A
 * zero-length edge (a repeated closing vertex) draws nothing, so it needs no
 * matching LINE; a ring with no real edge is never drawn.
 */
export function ringIsDrawn(ring: readonly Point2D[], keys: ReadonlySet<string>, closed = true): boolean {
  const ks = ring.map(keyPoint);
  let edges = 0;
  for (let i = 0; i < (closed ? ks.length : ks.length - 1); i++) {
    const next = ks[(i + 1) % ks.length];
    if (ks[i] === next) continue;
    if (!keys.has(joinKeys(ks[i], next))) return false;
    edges++;
  }
  return edges > 0;
}
