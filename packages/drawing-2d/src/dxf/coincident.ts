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

/** `fmt`, with a coordinate that rounds to -0 keyed as 0 (CAD reads them as one). */
const keyCoord = (n: number): string => {
  const s = fmt(n);
  return s === '-0.000000' ? '0.000000' : s;
};

/**
 * Identity of a straight segment at the precision the file stores: its two
 * endpoints as written, in a fixed order, so a segment and its reverse agree.
 */
export function dxfSegmentKey(a: Point2D, b: Point2D): string {
  const ka = keyCoord(a.x) + ',' + keyCoord(a.y);
  const kb = keyCoord(b.x) + ',' + keyCoord(b.y);
  return ka < kb ? ka + ';' + kb : kb + ';' + ka;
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

/** Whether every edge of the closed `ring` is already one of `keys`. */
export function ringIsDrawn(ring: readonly Point2D[], keys: ReadonlySet<string>): boolean {
  return ring.length > 1 && ring.every((p, i) => keys.has(dxfSegmentKey(p, ring[(i + 1) % ring.length])));
}
