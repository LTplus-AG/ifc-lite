/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the engine says about parts it couldn't draw properly (#16102, part 6). It comes on the `complete` event of a load.
 * Agreed form; the engine doesn't send it yet. Absent = unknown, never "nothing is missing": also if a worker stopped early or
 * a place wasn't covered.
 */
export type MissingKind =
  | 'notDrawn' | 'cutMissing' | 'cutFlawed' | 'boundaryReplaced' | 'boundaryCutMissing'
  /** The openings in the file remove the whole part. Left out on purpose, not a fault. */
  | 'emptiedByOpenings'
  | 'fileContradiction';
export type MissingCause = 'file' | 'unsupported' | 'limit' | 'engine' | 'unknown';

export interface MissingParts {
  /** Number of the record in the file, one entry for each element and kind. In an IFC file that is the `Key`. */
  ids: Uint32Array;
  /** Same length: index into `reasonTable`. */
  reasons: Uint8Array;
  /** An unreadable record is `notDrawn` with a `code` that starts with `unreadable-`. */
  reasonTable: { kind: MissingKind; cause: MissingCause; code: string }[];
  /** A kind that isn't there can't be told yet: unknown, never 0. */
  totals: Partial<Record<MissingKind, number>>;
  /** Same length, NaN = no limit known. Only for `boundaryReplaced`. */
  maxErrorM3?: Float32Array;
  /** Same length, 0 = none: the opening or other record it is about. */
  otherIds?: Uint32Array;
}
