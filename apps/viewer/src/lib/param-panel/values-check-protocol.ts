/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpenDefinition, StatedValues, ValueReport } from './values-check.js';

/** `open` comes with the first request a worker gets for a definition. */
export interface ValuesWorkerRequest { id: number; open?: OpenDefinition; values: StatedValues }
export type ValuesWorkerResponse = { id: number; report: ValueReport } | { id: number; error: string };
