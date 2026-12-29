/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread STEP fallback wrapper loaded dynamically by `stepDataModelParse.ts`.
 * Keeps `IfcParser` behind a named static import rather than a dynamic barrel
 * namespace import so unused `@ifc-lite/parser` exports (such as eager schema
 * table constants) stay tree-shaken.
 */

import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';

export function parseStepColumnarOnMainThread(
  ...args: Parameters<IfcParser['parseColumnar']>
): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(...args);
}
