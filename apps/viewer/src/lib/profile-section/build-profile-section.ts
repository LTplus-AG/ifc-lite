/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compiler-checked constructors and dimension updaters for `ProfileSection`
 * variants (#13379), avoiding `Record<string, number | string> as unknown as ProfileSection`.
 */

import type { ProfileSection, ProfileSectionType } from '@ifc-lite/create';

export type NonRectangleProfileType = Exclude<ProfileSectionType, 'Rectangle'>;

export type DefaultSectionsMap = {
  readonly [K in NonRectangleProfileType]: Extract<ProfileSection, { Type: K }>;
};

/** Steel-scale defaults (an IPE 200-ish I, a 100 x 10 angle, a 100 x 100 x 8 tube, ...), metres. */
export const DEFAULT_SECTIONS: DefaultSectionsMap = {
  I: { Type: 'I', OverallWidth: 0.1, OverallDepth: 0.2, WebThickness: 0.0056, FlangeThickness: 0.0085 },
  L: { Type: 'L', Depth: 0.1, Width: 0.1, Thickness: 0.01 },
  T: { Type: 'T', Depth: 0.1, FlangeWidth: 0.1, WebThickness: 0.008, FlangeThickness: 0.01 },
  U: { Type: 'U', Depth: 0.2, FlangeWidth: 0.075, WebThickness: 0.006, FlangeThickness: 0.0115 },
  C: { Type: 'C', Depth: 0.15, Width: 0.065, WallThickness: 0.003, Girth: 0.02 },
  Circle: { Type: 'Circle', Radius: 0.1 },
  RectangleHollow: { Type: 'RectangleHollow', XDim: 0.1, YDim: 0.1, WallThickness: 0.008 },
  CircleHollow: { Type: 'CircleHollow', Radius: 0.06, WallThickness: 0.005 },
};

function pickFinite(dims: Readonly<Record<string, number>>, key: string, fallback: number): number {
  if (!Object.hasOwn(dims, key)) return fallback;
  const value = dims[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Construct a typed non-rectangle `ProfileSection` over its defaults; extra or non-finite entries are ignored. */
export function buildProfileSection(
  type: NonRectangleProfileType,
  dims: Readonly<Record<string, number>> = {},
): ProfileSection {
  switch (type) {
    case 'I': {
      const base = DEFAULT_SECTIONS.I;
      return {
        Type: 'I',
        OverallWidth: pickFinite(dims, 'OverallWidth', base.OverallWidth),
        OverallDepth: pickFinite(dims, 'OverallDepth', base.OverallDepth),
        WebThickness: pickFinite(dims, 'WebThickness', base.WebThickness),
        FlangeThickness: pickFinite(dims, 'FlangeThickness', base.FlangeThickness),
      };
    }
    case 'L': {
      const base = DEFAULT_SECTIONS.L;
      return {
        Type: 'L',
        Depth: pickFinite(dims, 'Depth', base.Depth),
        Width: pickFinite(dims, 'Width', base.Width),
        Thickness: pickFinite(dims, 'Thickness', base.Thickness),
      };
    }
    case 'T': {
      const base = DEFAULT_SECTIONS.T;
      return {
        Type: 'T',
        Depth: pickFinite(dims, 'Depth', base.Depth),
        FlangeWidth: pickFinite(dims, 'FlangeWidth', base.FlangeWidth),
        WebThickness: pickFinite(dims, 'WebThickness', base.WebThickness),
        FlangeThickness: pickFinite(dims, 'FlangeThickness', base.FlangeThickness),
      };
    }
    case 'U': {
      const base = DEFAULT_SECTIONS.U;
      return {
        Type: 'U',
        Depth: pickFinite(dims, 'Depth', base.Depth),
        FlangeWidth: pickFinite(dims, 'FlangeWidth', base.FlangeWidth),
        WebThickness: pickFinite(dims, 'WebThickness', base.WebThickness),
        FlangeThickness: pickFinite(dims, 'FlangeThickness', base.FlangeThickness),
      };
    }
    case 'C': {
      const base = DEFAULT_SECTIONS.C;
      return {
        Type: 'C',
        Depth: pickFinite(dims, 'Depth', base.Depth),
        Width: pickFinite(dims, 'Width', base.Width),
        WallThickness: pickFinite(dims, 'WallThickness', base.WallThickness),
        Girth: pickFinite(dims, 'Girth', base.Girth),
      };
    }
    case 'Circle': {
      const base = DEFAULT_SECTIONS.Circle;
      return {
        Type: 'Circle',
        Radius: pickFinite(dims, 'Radius', base.Radius),
      };
    }
    case 'RectangleHollow': {
      const base = DEFAULT_SECTIONS.RectangleHollow;
      return {
        Type: 'RectangleHollow',
        XDim: pickFinite(dims, 'XDim', base.XDim),
        YDim: pickFinite(dims, 'YDim', base.YDim),
        WallThickness: pickFinite(dims, 'WallThickness', base.WallThickness),
      };
    }
    case 'CircleHollow': {
      const base = DEFAULT_SECTIONS.CircleHollow;
      return {
        Type: 'CircleHollow',
        Radius: pickFinite(dims, 'Radius', base.Radius),
        WallThickness: pickFinite(dims, 'WallThickness', base.WallThickness),
      };
    }
  }
}

/** Return `section` with one valid numeric dimension replaced; unknown keys for that variant leave it unchanged. */
export function updateProfileSectionDimension(section: ProfileSection, name: string, value: number): ProfileSection {
  switch (section.Type) {
    case 'Rectangle':
      if (name === 'XDim') return { ...section, XDim: value };
      if (name === 'YDim') return { ...section, YDim: value };
      return section;
    case 'I':
      if (name === 'OverallWidth') return { ...section, OverallWidth: value };
      if (name === 'OverallDepth') return { ...section, OverallDepth: value };
      if (name === 'WebThickness') return { ...section, WebThickness: value };
      if (name === 'FlangeThickness') return { ...section, FlangeThickness: value };
      if (name === 'FilletRadius') return { ...section, FilletRadius: value };
      return section;
    case 'L':
      if (name === 'Depth') return { ...section, Depth: value };
      if (name === 'Width') return { ...section, Width: value };
      if (name === 'Thickness') return { ...section, Thickness: value };
      if (name === 'FilletRadius') return { ...section, FilletRadius: value };
      return section;
    case 'T':
      if (name === 'Depth') return { ...section, Depth: value };
      if (name === 'FlangeWidth') return { ...section, FlangeWidth: value };
      if (name === 'WebThickness') return { ...section, WebThickness: value };
      if (name === 'FlangeThickness') return { ...section, FlangeThickness: value };
      if (name === 'FilletRadius') return { ...section, FilletRadius: value };
      return section;
    case 'U':
      if (name === 'Depth') return { ...section, Depth: value };
      if (name === 'FlangeWidth') return { ...section, FlangeWidth: value };
      if (name === 'WebThickness') return { ...section, WebThickness: value };
      if (name === 'FlangeThickness') return { ...section, FlangeThickness: value };
      if (name === 'FilletRadius') return { ...section, FilletRadius: value };
      return section;
    case 'C':
      if (name === 'Depth') return { ...section, Depth: value };
      if (name === 'Width') return { ...section, Width: value };
      if (name === 'WallThickness') return { ...section, WallThickness: value };
      if (name === 'Girth') return { ...section, Girth: value };
      if (name === 'InternalFilletRadius') return { ...section, InternalFilletRadius: value };
      return section;
    case 'Circle':
      if (name === 'Radius') return { ...section, Radius: value };
      return section;
    case 'RectangleHollow':
      if (name === 'XDim') return { ...section, XDim: value };
      if (name === 'YDim') return { ...section, YDim: value };
      if (name === 'WallThickness') return { ...section, WallThickness: value };
      if (name === 'InnerFilletRadius') return { ...section, InnerFilletRadius: value };
      if (name === 'OuterFilletRadius') return { ...section, OuterFilletRadius: value };
      return section;
    case 'CircleHollow':
      if (name === 'Radius') return { ...section, Radius: value };
      if (name === 'WallThickness') return { ...section, WallThickness: value };
      return section;
  }
}
