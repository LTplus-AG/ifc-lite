/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isValidIfcGuid, isValidUuid, uuidToIfcGuid, uuidV5 } from '@ifc-lite/encoding';
import { IDENTITY_NAMESPACE } from '@ifc-lite/ifcx';
import { str, type StepToken } from './step-records.js';

/**
 * The entities with no IFCX node of their own. A role starts with `#`, which no generated child's name contains, so
 * the two never share a GlobalId. The list is closed: another entity needs a row in the export mapping first.
 */
export type Role =
  | '#site' | '#site/aggregates' | '#building' | '#building/aggregates' | '#storey' | '#storey/contains'
  | '#declares' | '#aggregates' | '#contains' | '#definesByType' | '#definesByProperties' | '#nestsPorts' | '#material' | '#library'
  | `#classification/${number}` | `#pset/${string}` | `#port/${string}` | `#accessory/${string}`;

/** Role of a property set: of a node, or of the entity with the role `of`, which is none. */
export const propertySetRole = (name: string, of?: `#accessory/${string}` | `#port/${string}`): Role =>
  (of === undefined ? `#pset/${name}` : of.startsWith('#port/') ? `${of}/pset` : `${of}/pset/${name}`);

/** GlobalId of an entity that is no node: two exports of one model have the same ones. */
export function roleGuid(anchor: string, role: Role): StepToken {
  return str(uuidToIfcGuid(uuidV5(IDENTITY_NAMESPACE, `${anchor}/${role}`)));
}

/**
 * GlobalId of the entity of a node: the 128 bits of its path. A path that is a GlobalId already is kept.
 *
 * Any other path gets one from the role `#node`. That includes a UUID in upper case, since IFCX tells two paths apart
 * by case and their entities must not share a GlobalId.
 */
export function nodeGuid(path: string): StepToken {
  if (isValidUuid(path) && path === path.toLowerCase()) return str(uuidToIfcGuid(path));
  return str(isValidIfcGuid(path) ? path : uuidToIfcGuid(uuidV5(IDENTITY_NAMESPACE, `${path}/#node`)));
}
