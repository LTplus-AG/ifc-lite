/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';

/** A message has room for a few names; the count tells the rest. */
const NAMED = 5;

export function droppedEditsNotice(edits: readonly string[]): string {
  const names = edits.slice(0, NAMED).join(', ') + (edits.length > NAMED ? ', …' : '');
  return translate('notices.collab.editsDropped', { count: edits.length, edits: names });
}
