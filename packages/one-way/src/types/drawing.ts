/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Problem } from './model.js';
/** `problems`: what this drawing lacks, for example a wall that couldn't be cut. */
export interface Drawing { readonly problems: readonly Problem[]; svg(): string; dxf(): string }
