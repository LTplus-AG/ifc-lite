/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helpers for reading, linearly interpolating, and emitting cross-sections of
 * `IfcExtrudedAreaSolidTapered` linear elements (#15604).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { toNativeLength, type SpatialAnchor } from '../anchor.js';
import { emitRectangleProfile } from '../_emit-helpers.js';
import {
  emitProfileSection,
  profileSectionExtent,
  validateProfileSection,
  type ProfileSection,
} from '../profile.js';
import { sectionFromProfile } from './read-profile.js';
import { asExpressIdRef } from './placement-core.js';

export interface TaperedEndSection {
  readonly endProfileId: number;
  readonly endProfile: ProfileSection;
  readonly endProfileWidth: number;
  readonly endProfileHeight: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpOptional(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return lerp(a ?? 0, b ?? 0, t);
}

/**
 * Linearly interpolate between two compatible cross-sections at `t` in `[0, 1]`.
 * Returns `null` when the profile kinds differ or the interpolated dimensions
 * fail section validation.
 */
export function interpolateProfileSection(
  start: ProfileSection,
  end: ProfileSection,
  t: number,
): ProfileSection | null {
  if (start.Type !== end.Type || !Number.isFinite(t) || t < 0 || t > 1) return null;
  let result: ProfileSection;
  switch (start.Type) {
    case 'Rectangle': {
      if (end.Type !== 'Rectangle') return null;
      result = { Type: 'Rectangle', XDim: lerp(start.XDim, end.XDim, t), YDim: lerp(start.YDim, end.YDim, t) };
      break;
    }
    case 'I': {
      if (end.Type !== 'I') return null;
      const fillet = lerpOptional(start.FilletRadius, end.FilletRadius, t);
      result = {
        Type: 'I',
        OverallWidth: lerp(start.OverallWidth, end.OverallWidth, t),
        OverallDepth: lerp(start.OverallDepth, end.OverallDepth, t),
        WebThickness: lerp(start.WebThickness, end.WebThickness, t),
        FlangeThickness: lerp(start.FlangeThickness, end.FlangeThickness, t),
        ...(fillet === undefined ? {} : { FilletRadius: fillet }),
      };
      break;
    }
    case 'L': {
      if (end.Type !== 'L') return null;
      const fillet = lerpOptional(start.FilletRadius, end.FilletRadius, t);
      result = {
        Type: 'L',
        Depth: lerp(start.Depth, end.Depth, t),
        Width: lerp(start.Width, end.Width, t),
        Thickness: lerp(start.Thickness, end.Thickness, t),
        ...(fillet === undefined ? {} : { FilletRadius: fillet }),
      };
      break;
    }
    case 'T': {
      if (end.Type !== 'T') return null;
      const fillet = lerpOptional(start.FilletRadius, end.FilletRadius, t);
      result = {
        Type: 'T',
        Depth: lerp(start.Depth, end.Depth, t),
        FlangeWidth: lerp(start.FlangeWidth, end.FlangeWidth, t),
        WebThickness: lerp(start.WebThickness, end.WebThickness, t),
        FlangeThickness: lerp(start.FlangeThickness, end.FlangeThickness, t),
        ...(fillet === undefined ? {} : { FilletRadius: fillet }),
      };
      break;
    }
    case 'U': {
      if (end.Type !== 'U') return null;
      const fillet = lerpOptional(start.FilletRadius, end.FilletRadius, t);
      result = {
        Type: 'U',
        Depth: lerp(start.Depth, end.Depth, t),
        FlangeWidth: lerp(start.FlangeWidth, end.FlangeWidth, t),
        WebThickness: lerp(start.WebThickness, end.WebThickness, t),
        FlangeThickness: lerp(start.FlangeThickness, end.FlangeThickness, t),
        ...(fillet === undefined ? {} : { FilletRadius: fillet }),
      };
      break;
    }
    case 'C': {
      if (end.Type !== 'C') return null;
      const fillet = lerpOptional(start.InternalFilletRadius, end.InternalFilletRadius, t);
      result = {
        Type: 'C',
        Depth: lerp(start.Depth, end.Depth, t),
        Width: lerp(start.Width, end.Width, t),
        WallThickness: lerp(start.WallThickness, end.WallThickness, t),
        Girth: lerp(start.Girth, end.Girth, t),
        ...(fillet === undefined ? {} : { InternalFilletRadius: fillet }),
      };
      break;
    }
    case 'Circle': {
      if (end.Type !== 'Circle') return null;
      result = { Type: 'Circle', Radius: lerp(start.Radius, end.Radius, t) };
      break;
    }
    case 'RectangleHollow': {
      if (end.Type !== 'RectangleHollow') return null;
      const inner = lerpOptional(start.InnerFilletRadius, end.InnerFilletRadius, t);
      const outer = lerpOptional(start.OuterFilletRadius, end.OuterFilletRadius, t);
      result = {
        Type: 'RectangleHollow',
        XDim: lerp(start.XDim, end.XDim, t),
        YDim: lerp(start.YDim, end.YDim, t),
        WallThickness: lerp(start.WallThickness, end.WallThickness, t),
        ...(inner === undefined ? {} : { InnerFilletRadius: inner }),
        ...(outer === undefined ? {} : { OuterFilletRadius: outer }),
      };
      break;
    }
    case 'CircleHollow': {
      if (end.Type !== 'CircleHollow') return null;
      result = {
        Type: 'CircleHollow',
        Radius: lerp(start.Radius, end.Radius, t),
        WallThickness: lerp(start.WallThickness, end.WallThickness, t),
      };
      break;
    }
  }
  try {
    validateProfileSection(result, 'tapered');
    return result;
  } catch (error) {
    if (error instanceof Error) return null;
    throw error;
  }
}

/** Validate and parse `IfcExtrudedAreaSolidTapered.EndSweptArea` (attr 4). */
export function readTaperedEndSection(
  dataStore: IfcDataStore,
  editor: StoreEditor,
  read: (id: number | null) => unknown[] | null,
  isCenteredProfilePos: (posAttr: unknown) => boolean,
  solidAttrs: readonly unknown[],
  startParsed: ProfileSection,
  lengthUnitScale: number,
): TaperedEndSection | null {
  const endProfileId = asExpressIdRef(solidAttrs[4]);
  if (endProfileId === null) return null;
  const endAttrs = read(endProfileId);
  if (!endAttrs || !isCenteredProfilePos(endAttrs[2])) return null;
  const endType = editor.getEntityType(endProfileId);
  const endParsed = endType
    ? sectionFromProfile(endType, endAttrs, lengthUnitScale, dataStore.schemaVersion ?? 'IFC4')
    : null;
  if (!endParsed || endParsed.Type !== startParsed.Type) return null;
  if (!interpolateProfileSection(startParsed, endParsed, 0.5)) return null;
  const [endProfileWidth, endProfileHeight] = profileSectionExtent(endParsed);
  return { endProfileId, endProfile: endParsed, endProfileWidth, endProfileHeight };
}

/** Reconstruct the start `ProfileSection` from a resolved linear chain. */
export function startProfileSectionOf(
  chain: { readonly profile: ProfileSection | null; readonly profileWidth: number; readonly profileHeight: number },
): ProfileSection {
  return chain.profile ?? { Type: 'Rectangle', XDim: chain.profileWidth, YDim: chain.profileHeight };
}

/** Emit any `ProfileSection` (including plain `Rectangle`) centred at `(0, 0)` in native units. */
export function emitSectionProfile(
  editor: StoreEditor,
  anchor: Pick<SpatialAnchor, 'schema' | 'lengthUnitScale'>,
  section: ProfileSection,
  op: string,
): number {
  if (section.Type === 'Rectangle') {
    validateProfileSection(section, op);
    return emitRectangleProfile(
      editor,
      toNativeLength(anchor, section.XDim),
      toNativeLength(anchor, section.YDim),
    );
  }
  return emitProfileSection(editor, anchor, section, op);
}
