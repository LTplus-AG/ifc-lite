/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_OBJECT_STYLES,
  LINE_PATTERN_DASH_ARRAYS,
  getHiddenIfcTypes,
  isIfcTypeVisible,
  resolveObjectStyle,
} from './object-styles.js';

describe('LINE_PATTERN_DASH_ARRAYS', () => {
  it('defines SVG dash arrays for every line pattern preset', () => {
    expect(LINE_PATTERN_DASH_ARRAYS).toEqual({
      solid: [],
      dashed: [2, 1],
      dotted: [0.5, 0.5],
      dashdot: [3, 1, 0.5, 1],
      center: [6, 1, 1, 1],
    });
  });
});

describe('resolveObjectStyle', () => {
  it('falls back to _default for unknown IFC types and uses defaults when unoverridden', () => {
    expect(resolveObjectStyle('IfcUnknownElement')).toBe(DEFAULT_OBJECT_STYLES['_default']);
    const wall = resolveObjectStyle('IfcWall');
    expect(wall).toBe(DEFAULT_OBJECT_STYLES['IfcWall']);
    expect(wall.cutLines.lineWeight).toBe(0.7);
  });

  it('deep-merges cutLines, projectionLines, and hatch overrides without dropping sibling fields', () => {
    const resolved = resolveObjectStyle('IfcWall', {
      IfcWall: {
        cutLines: { lineColor: '#FF0000' },
        hatch: { spacing: 5.0 },
      },
    });
    expect(resolved.cutLines).toEqual({ lineWeight: 0.7, lineColor: '#FF0000', linePattern: 'solid' });
    expect(resolved.projectionLines).toEqual(DEFAULT_OBJECT_STYLES['IfcWall'].projectionLines);
    expect(resolved.hatch).toEqual({
      ...DEFAULT_OBJECT_STYLES['IfcWall'].hatch!,
      spacing: 5.0,
    });
  });

  it('allows disabling hatch explicitly with null while keeping default fills on other fields', () => {
    const resolved = resolveObjectStyle('IfcColumn', {
      IfcColumn: { hatch: null },
    });
    expect(resolved.hatch).toBeNull();
    expect(resolved.fillColor).toBe('#FFFFFF');
  });
});

describe('isIfcTypeVisible and getHiddenIfcTypes', () => {
  it('hides IfcOpeningElement by default and excludes _default from hidden list', () => {
    expect(isIfcTypeVisible('IfcOpeningElement')).toBe(false);
    expect(isIfcTypeVisible('IfcWall')).toBe(true);
    const hidden = getHiddenIfcTypes();
    expect(hidden).toContain('IfcOpeningElement');
    expect(hidden).not.toContain('_default');
  });

  it('reflects user visibility overrides in both helpers', () => {
    const overrides = {
      IfcOpeningElement: { visible: true },
      IfcWall: { visible: false },
      IfcCustomThing: { visible: false },
    };
    expect(isIfcTypeVisible('IfcOpeningElement', overrides)).toBe(true);
    expect(isIfcTypeVisible('IfcWall', overrides)).toBe(false);
    const hidden = getHiddenIfcTypes(overrides);
    expect(hidden).not.toContain('IfcOpeningElement');
    expect(hidden).toContain('IfcWall');
    expect(hidden).toContain('IfcCustomThing');
  });
});
