/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DefinitionCheck } from './check.js';

export type DefinitionWorkerRequest = { id: number; text: string; documents: readonly string[] };

export type DefinitionWorkerResponse =
  | { id: number; check: DefinitionCheck }
  | { id: number; error: string };
