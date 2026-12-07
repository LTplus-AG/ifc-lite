/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { resolveDrawingPen } from './drawing-pen.js';
import { LINE_STYLES, getLineStyle } from './styles.js';

describe('resolveDrawingPen (#12697)', () => {
  it('takes the category weight, colour and hidden dash from the shared tables', () => {
    expect(resolveDrawingPen('projection', 'visible')).toEqual({
      widthMm: 0.25,
      dashMm: [],
      color: LINE_STYLES.projection.color,
    });
    expect(resolveDrawingPen('hidden', 'visible')).toEqual({
      widthMm: LINE_STYLES.hidden.weight,
      dashMm: LINE_STYLES.hidden.dashPattern,
      color: LINE_STYLES.hidden.color,
    });
  });

  it('applies TYPE_LINE_WEIGHTS per IFC type, as getLineStyle does', () => {
    expect(resolveDrawingPen('cut', 'visible', 'IfcWall').widthMm).toBe(getLineStyle('cut', 'IfcWall').weight);
    expect(resolveDrawingPen('cut', 'visible', 'IfcWall').widthMm).toBe(0.7);
    expect(resolveDrawingPen('projection', 'visible', 'IfcSpace').widthMm).toBe(0.09);
    expect(resolveDrawingPen('cut', 'visible', 'IfcProxy').widthMm).toBe(0.5);
    expect(resolveDrawingPen('cut', 'visible', 'toString').widthMm).toBe(0.5);
  });

  it('dashes an occluded segment, thins it to 70% of its type weight, and sets occluded grey', () => {
    const pen = resolveDrawingPen('cut', 'hidden', 'IfcWall');
    expect(pen.dashMm).toEqual([2, 1]);
    expect(pen.widthMm).toBeCloseTo(0.49, 10);
    expect(pen.color).toBe('#888888');
  });

  it('falls back safely on an unknown category', () => {
    expect(resolveDrawingPen('toString' as unknown as 'cut', 'visible')).toEqual({
      widthMm: 0.25,
      dashMm: [],
      color: '#000000',
    });
  });

  it('returns a fresh dash array every call', () => {
    const a = resolveDrawingPen('hidden', 'visible');
    a.dashMm.push(9);
    expect(resolveDrawingPen('hidden', 'visible').dashMm).toEqual([2, 1]);
    expect(LINE_STYLES.hidden.dashPattern).toEqual([2, 1]);
  });
});
