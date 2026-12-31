/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import type { SkippedWallJoin } from '@/store/slices/mutation-wall-joins';

/** Longer than a short notice: it says why the walls stay apart. */
const NOTICE_MS = 8_000;

/** Say that a new wall stands unjoined beside a wall of the shared file, which someone who joined cannot change (#14903). */
export function noticeUnjoinedWall(skipped: readonly SkippedWallJoin[]): void {
  if (skipped.some(({ sharedFile }) => sharedFile)) toast.info(translate('notices.edit.wallNotJoinedToFile'), undefined, NOTICE_MS);
}
