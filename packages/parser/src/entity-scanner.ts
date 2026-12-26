/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import {
  scanColumnarEntitiesCore,
  scanEntitiesCore,
  wasmBytesScanAllowed,
  type EntityScanOptions,
  type EntityScanPath,
  type EntityScanResult,
  type PreScannedEntityIndex,
  type WasmScanApi,
} from './entity-scanner-core.js';
import { scanEntitiesInWorker } from './scan-worker-inline.js';
import type { IfcSourceBytes } from './source-bytes.js';

export { wasmBytesScanAllowed };
export type { EntityScanOptions, EntityScanPath, EntityScanResult, PreScannedEntityIndex, WasmScanApi };

/** Internal columnar consumer; public scanIfcEntities still returns EntityRef[]. */
export function scanColumnarEntities(
  buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
  options: EntityScanOptions = {},
): Promise<EntityScanResult & { entityColumns?: ScannedEntityColumns }> {
  return scanColumnarEntitiesCore(buffer, options, scanEntitiesInWorker);
}

export async function scanIfcEntities(
  buffer: ArrayBuffer | SharedArrayBuffer,
  options: EntityScanOptions = {},
): Promise<EntityScanResult> {
  return scanEntitiesCore(buffer, options, false, scanEntitiesInWorker);
}
