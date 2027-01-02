/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Tell the person when two people moved the same element to different storeys at the same time. */

import type { CollabSession } from '@ifc-lite/collab';
import { dismiss, getToasts, toast } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { watchRoomStoreyNotices } from './room-storey-notices';

/** `isCurrent`: whether the session is still the one on screen. The returned function stops it and takes its toasts away. */
export function watchRoomStoreyToasts(
  session: CollabSession, collab: Pick<typeof import('@ifc-lite/collab'), 'getEntity'>, roomId: string, isCurrent: () => boolean,
): () => void {
  const roomAttribute = (path: string, name: string): unknown => {
    const attrs = collab.getEntity(session.doc, path)?.get('attributes');
    return typeof attrs === 'object' && attrs !== null && 'get' in attrs && typeof attrs.get === 'function'
      ? attrs.get(name) : undefined;
  };
  const storeyNoticePrefix = `storey-move:${JSON.stringify(roomId)}:`;
  const storeyNotices = watchRoomStoreyNotices(session.doc, {
    isStorey: (path) => {
      const kind = roomAttribute(path, 'bsi::ifc::class');
      return typeof kind === 'object' && kind !== null && 'code' in kind && kind.code === 'IfcBuildingStorey';
    },
    notify: (children, details) => {
      if (!isCurrent()) return;
      const name = children.length === 1 ? roomAttribute(children[0], 'bsi::ifc::prop::Name') : undefined;
      const element = typeof name === 'string' && name.trim() ? name : translate('notices.edit.unnamedEntity');
      const message = details?.more
        ? (children.length === 0
            ? translate('notices.collab.concurrentStoreyMovesTrimmed')
            : children.length === 1
              ? translate('notices.collab.concurrentStoreyMoveAndMore', { element })
              : translate('notices.collab.concurrentStoreyMovesAndMore', { count: children.length }))
        : (children.length === 1
            ? translate('notices.collab.concurrentStoreyMove', { element })
            : translate('notices.collab.concurrentStoreyMoves', { count: children.length }));
      toast.info(message, undefined, 6000, storeyNoticePrefix + message);
    },
  });
  return () => {
    storeyNotices.detach();
    for (const { id, key } of getToasts()) if (key?.startsWith(storeyNoticePrefix)) dismiss(id);
  };
}
