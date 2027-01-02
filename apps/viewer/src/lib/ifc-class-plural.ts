/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plain plural names for the IFC classes people look for. `IfcWallStandardCase` and
 * `IfcWall` are one kind of thing to a user, so the variants share their base class.
 */

import type { TranslationKey } from '@/i18n';
import { canonicalEntityType } from './canonical-entity-type';

/** The familiar classes, in the order a list of them is shown. */
const NAMED = [
  'IfcWall', 'IfcDoor', 'IfcWindow', 'IfcSlab', 'IfcColumn', 'IfcBeam', 'IfcMember', 'IfcPlate', 'IfcStair', 'IfcRamp',
  'IfcRoof', 'IfcCovering', 'IfcCurtainWall', 'IfcRailing', 'IfcFooting', 'IfcFurniture', 'IfcSpace', 'IfcAnnotation',
] as const;
type NamedClass = (typeof NAMED)[number];

const BY_UPPER = new Map<string, NamedClass>(NAMED.map((name) => [name.toUpperCase(), name]));
BY_UPPER.set('IFCFURNISHINGELEMENT', 'IfcFurniture');

/** The class a variant belongs to: `IfcWallStandardCase` → `IfcWall`. Accepts either spelling (`IFCWALL`). */
export function classFamily(type: string): string {
  const base = type.replace(/(StandardCase|ElementedCase|Flight)$/i, '');
  return BY_UPPER.get(base.toUpperCase()) ?? canonicalEntityType(type);
}

/** The translation key of a family's plain name, or null: then the class name itself is shown. */
export function classPluralKey(family: string): TranslationKey | null {
  const named = BY_UPPER.get(family.toUpperCase());
  return named ? `ifcClass.plural.${named}` : null;
}

/** Familiar classes first, in their fixed order; the others after them by name. */
export function compareClassFamilies(a: string, b: string): number {
  const rank = (family: string) => { const i = (NAMED as readonly string[]).indexOf(family); return i < 0 ? NAMED.length : i; };
  return rank(a) - rank(b) || a.localeCompare(b);
}
