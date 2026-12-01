/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `query` flags that take a value: the value is never the model path (`--type IfcWall m.ifc`). */
export const QUERY_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--avg', '--group-by', '--limit', '--max', '--min', '--offset',
  '--select', '--sort', '--storey', '--sum', '--type', '--unique',
  '--where',
]);
