/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcApplication` unification for {@link MergedExporter}.
 *
 * `IfcApplication` declares `UR1: ApplicationIdentifier` and
 * `UR2: ApplicationFullName, Version` (IFC2X3, IFC4, IFC4X3 alike), so one file
 * may hold no two applications sharing an identifier. Every authoring tool writes
 * its own, so two files exported by the same tool carry the same one, and
 * appending both breaks the rule.
 *
 * An application equal in identifier, full name and version to one already
 * written is the same application: this plans it onto the first (every
 * `IfcOwnerHistory.OwningApplication`, or any other referrer, follows through
 * the shared remap) and withholds it. The first application's developer stands
 * for both. The repeat's developer organization is still written: an
 * `IfcOrganization` nothing names is valid, and it may carry data.
 *
 * Two applications that share only the identifier, or only the name and
 * version, still collide under the rule; they are NOT unified here, because
 * no rename or choice between them is the merge's to invent.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { getStepAttr } from './merged-subcontext.js';

const VERSION_ATTR = 1, FULL_NAME_ATTR = 2, IDENTIFIER_ATTR = 3;

/** Output ids of the applications written so far, by identifier + full name + version. */
export type WrittenApplications = Map<string, number>;

function applicationKey(dataStore: IfcDataStore, id: number): string | null {
  const identifier = getStepAttr(dataStore, id, IDENTIFIER_ATTR);
  const name = getStepAttr(dataStore, id, FULL_NAME_ATTR);
  const version = getStepAttr(dataStore, id, VERSION_ATTR);
  // An unreadable attribute is no basis for calling two records one application.
  if (identifier === null || name === null || version === null) return null;
  return JSON.stringify([identifier, name, version]);
}

/**
 * Plan one model's applications against the ones already written. A repeat is
 * added to `sharedRemap` and `skipEntityIds`; `written` grows with the others.
 * Every application reaches the output: a `visibleOnly` export keeps them too.
 */
export function planApplicationUnify(
  dataStore: IfcDataStore,
  written: WrittenApplications,
  modelOffset: number,
  sharedRemap: Map<number, number>,
  skipEntityIds: Set<number>,
): void {
  // Only an earlier model's application is a precedent: a repeat inside one file is that file's own to fix.
  const own = new Map<string, number>();
  // @raw-entity-enumeration-ok applications of a merge input after overlay baking
  for (const id of dataStore.entityIndex.byType.get('IFCAPPLICATION') ?? []) {
    if (skipEntityIds.has(id)) continue;
    const key = applicationKey(dataStore, id);
    if (key === null) continue;
    const first = written.get(key);
    if (first === undefined) {
      if (!own.has(key)) own.set(key, id + modelOffset);
    } else {
      sharedRemap.set(id, first);
      skipEntityIds.add(id);
    }
  }
  for (const [key, finalId] of own) written.set(key, finalId);
}
