/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * KBOB code prefixes (main groups) plausible for an IFC entity type. Empty
 * means no hint: generic types such as `IfcBuildingElementProxy` can be anything.
 */
const ELEMENT_TYPE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  IfcWall: ['01', '02', '03', '04', '07', '10'],
  IfcSlab: ['01', '03', '04', '07', '09', '10', '11'],
  IfcBeam: ['01', '06', '07'],
  IfcColumn: ['01', '06', '07'],
  IfcFooting: ['00', '01'],
  IfcPile: ['00', '01'],
  IfcRamp: ['01', '03', '11'],
  IfcRoof: ['01', '03', '07', '09', '10'],
  IfcWindow: ['03', '05'],
  IfcDoor: ['05', '06', '07', '12'],
  IfcCurtainWall: ['05', '06'],
  IfcCovering: ['03', '04', '07', '10', '11'],
  IfcStair: ['01', '03', '07'],
  IfcRailing: ['06'],
  IfcMember: ['06', '07'],
  IfcPlate: ['03', '05', '06'],
};

/** Keyed upper-case: parser stores carry STEP names such as `IFCWALLSTANDARDCASE`. */
const GROUPS_BY_TYPE = new Map(Object.entries(ELEMENT_TYPE_GROUPS).map(([type, groups]) => [type.toUpperCase(), groups]));

/** Subtypes that share their supertype's hints, e.g. `IfcWallStandardCase` and `IfcStairFlight`. */
const SUBTYPE_SUFFIX = /(STANDARDCASE|ELEMENTEDCASE|FLIGHT)$/;

/** Whether a KBOB code is in the element type's plausible groups; undefined when the type has no hints. */
export function hintedGroups(ifcType: string | undefined): ((code: string) => boolean) | undefined {
  if (!ifcType) return undefined;
  const type = ifcType.toUpperCase();
  const groups = GROUPS_BY_TYPE.get(type) ?? GROUPS_BY_TYPE.get(type.replace(SUBTYPE_SUFFIX, ''));
  if (!groups) return undefined;
  const prefixes = groups.map((g) => `${g}.`);
  return (code) => prefixes.some((p) => code.startsWith(p));
}
