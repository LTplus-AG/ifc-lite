/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxFile } from '@ifc-lite/ifcx';

export type Store = { schemaVersion: string };
export type LoadedSource = { kind: 'single' | 'stack'; files: readonly IfcxFile[] };

/** Tied to the exact data store the loader registered. A copied store or reused model id
 * cannot inherit the source. Keep it out of store snapshots and layer publication. */
export const loadedSources = new WeakMap<Store, LoadedSource>();
