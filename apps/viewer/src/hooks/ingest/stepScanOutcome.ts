/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a STEP load's record scan tells the user. The parser is tolerant: it
 * skips records it cannot read, and reports only some of them on its `scan:`
 * diagnostic channel. A store with no entity at all is not a model, so that
 * load fails with a reason instead of completing empty; a store that lost
 * reported records still loads, with a warning, as the CLI warns on stderr.
 */

import { IfcInputError, type IfcDataStore } from '@ifc-lite/parser';

export function createStepScanOutcome(fileName: string) {
  let dropped: string | undefined; // the first report: one names the problem
  let refused = false;
  return {
    /** The parser's `onDiagnostic`: keeps the first `scan:` line saying records were dropped or skipped. Lines that only
     * say coverage is unknown (a pre-pass that reports no counts, the usual case for a sharded scan) are not a warning. */
    onDiagnostic(message: string): void {
      if (/^scan: (dropped|skipped) /.test(message)) dropped ??= message.slice('scan: '.length);
      else if (message.startsWith('refused: ')) refused = true;
    },
    /** The scan reported dropped records: a cache hit would restore the store without the warning. */
    droppedRecords: (): boolean => dropped !== undefined,
    /** The parser refused records as too wide and logged each: a cache hit would lack them and log nothing (#14546). */
    refusedRecords: (): boolean => refused,
    /** Throws when the scan found no entity; otherwise warns once if it dropped records. */
    settle(store: IfcDataStore, warn: (message: string) => void): void {
      if (store.entityCount === 0) {
        throw new IfcInputError('MISSING_DATA', `${fileName} contains no IFC entities: its DATA section has no record the parser can read.`);
      }
      if (dropped) warn(`${fileName} loaded with missing records: ${dropped}`);
    },
  };
}
