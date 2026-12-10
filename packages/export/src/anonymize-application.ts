/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { attrIndex } from './subset-entity-reader.js';

/**
 * Replace `IfcApplication.Version` on every given application, returning how
 * many were written. `anonymize-scrub.ts` keeps the tool
 * (ApplicationFullName / ApplicationIdentifier) and drops the build string,
 * which can carry the licence region.
 *
 * Version is MANDATORY (IfcLabel) in IFC2X3, IFC4 and IFC4X3, so `$` is not a
 * valid blank. The schemas' UNIQUE rule UR2 is (ApplicationFullName, Version):
 * one constant would make two applications of the same tool collide, so each
 * gets its own numbered value, in ascending id order (the caller's iteration
 * order is not a determinism guarantee).
 */
export function scrubApplicationVersions(view: MutablePropertyView, applicationIds: number[]): number {
  const versionIdx = attrIndex('IFCAPPLICATION', 'Version');
  if (versionIdx === -1) return 0;
  [...applicationIds]
    .sort((a, b) => a - b)
    .forEach((id, i) => view.setPositionalAttribute(id, versionIdx, `Anonymous-${i + 1}`));
  return applicationIds.length;
}
