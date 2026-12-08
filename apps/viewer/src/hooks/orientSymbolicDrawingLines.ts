/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';

/**
 * Authored symbols come from WASM in the unflipped basis. Match the cutter's
 * negated U axis on flipped cardinal cuts. Custom planes keep their own basis.
 */
export function orientSymbolicDrawingLines(
  lines: SymbolicDrawingLine[],
  mirrorX: boolean,
): SymbolicDrawingLine[] {
  return mirrorX
    ? lines.map((line) => ({
        ...line,
        line: {
          start: { x: -line.line.start.x, y: line.line.start.y },
          end: { x: -line.line.end.x, y: line.line.end.y },
        },
      }))
    : lines;
}
