/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The parser worker's last read of the file: the georeference it hands over (#3983). */

import type { IfcDataStore } from './columnar-parser.js';
import type { WorkerStorePayload } from './worker-index-types.js';
import { extractGeoreferencingOnDemand } from './on-demand-georeferencing.js';
import { refusedMessage, reportedRecords, reportedUnreadRecords } from './record-width.js';
import { pushUnreadRecord, stripScanPrefix, type UnreadRecord } from './unread-records.js';

/** Read the georeference of `store` into its `payload`, which is serialized
 * already. Records that this read is the first to refuse, of any type, also go
 * into the payload, so that the host does not log them again. The result is the
 * line that reports them, for a read after the load has sent its own (#14738). */
export function addGeoreference(payload: WorkerStorePayload, store: IfcDataStore): string | undefined {
  const reported = reportedRecords(store.source);
  const before = reported.size;
  const beforeKeys = before > 0 ? new Set(reported) : undefined;
  payload.georeferencing = extractGeoreferencingOnDemand(store);
  if (reported.size === before) return undefined;
  payload.reportedRecords = [...reported];
  const message = refusedMessage(reported.size - before, before > 0);
  payload.scanWarnings = [...(payload.scanWarnings ?? []), message];
  const details = reportedUnreadRecords(reported);
  const next = [...(payload.unreadRecords ?? [])];
  const overflowByType = new Map<string, UnreadRecord>();
  let addedAny = false;
  for (const offset of reported) {
    if (beforeKeys?.has(offset)) continue;
    const rec = details.get(offset);
    if (rec) {
      pushUnreadRecord(next, overflowByType, rec);
      addedAny = true;
    }
  }
  if (!addedAny) {
    pushUnreadRecord(next, overflowByType, {
      expressId: null,
      entityType: null,
      count: reported.size - before,
      reason: stripScanPrefix(message),
    });
  }
  payload.unreadRecords = next;
  return message;
}
