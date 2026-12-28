/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The parser worker's last read of the file: the georeference it hands over (#3983). */

import type { IfcDataStore } from './columnar-parser.js';
import type { WorkerStorePayload } from './worker-index-types.js';
import { extractGeoreferencingOnDemand } from './on-demand-georeferencing.js';
import { refusedMessage, reportedRecords } from './record-width.js';

/** Read the georeference of `store` into its `payload`, which is serialized
 * already. Records that this read is the first to refuse, of any type, also go
 * into the payload, so that the host does not log them again. The result is the
 * line that reports them, for a read after the load has sent its own (#14738). */
export function addGeoreference(payload: WorkerStorePayload, store: IfcDataStore): string | undefined {
  const reported = reportedRecords(store.source);
  const before = reported.size;
  payload.georeferencing = extractGeoreferencingOnDemand(store);
  if (reported.size === before) return undefined;
  payload.reportedRecords = [...reported];
  return refusedMessage(reported.size - before, before > 0);
}
