/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { editRefusalsEn } from './catalogues/edit-refusals.en';

type Key = keyof typeof editRefusalsEn extends `editRefusal.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy editing refusals; checked against the catalogue in tests. */
const shape = {
  'wallJoinBody': ['id'],
  'wallJoinSchema': [],
  'stairSchema': [],
  'profileNotEditable': [],
  'gridColumnHeight': [],
  'add.wall': ['reason'],
  'add.column': ['reason'],
  'add.beam': ['reason'],
  'add.member': ['reason'],
  'add.slab': ['reason'],
  'add.roof': ['reason'],
  'add.plate': ['reason'],
  'add.stair': ['reason'],
  'add.railing': ['reason'],
  'add.grid': ['reason'],
  'add.curtainWall': ['reason'],
  'add.room': ['reason'],
  'elementGone': [],
  'gableEdges': [],
  'spaceChanged': [],
  'rename': ['id'],
  'wallUnreadable': ['id'],
  'wallMinLength': ['length'],
  'wallMinHeight': ['height'],
  'wallNoStorey': ['id'],
  'storeyNoGlobalId': [],
  'wallBelowStorey': ['height', 'id'],
  'topNotRecorded': ['id'],
  'wallNotFixed': ['id'],
  'finiteOffset': [],
  'storeyTopRequired': [],
  'pickSameModel': [],
  'pickSlabOrRoof': [],
  'scan.noProposals': [],
  'scan.noStorey': [],
  'scan.pipeClass': ['id', 'ifcClass'],
  'scan.provenance': ['id'],
  'scan.noGlobalId': ['id'],
  'element': ['id', 'reason'],
  'nothingWritten': [],
  'noValuesChanged': [],
  'setRenameConflict': ['entityId', 'memberName', 'newName', 'oldName'],
} as const satisfies Record<Key, readonly string[]>;

export function editRefusalMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
