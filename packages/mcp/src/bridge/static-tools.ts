/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Combined static catalog of the 46 tools the ifc-lite browser viewer serves
 * over `--bridge` (#15949). Pre-registered at server startup under `tab_*` so
 * clients that do not refresh after `notifications/tools/list_changed` (such
 * as ChatGPT STDIO) can still discover and invoke them once paired.
 */

import type { BridgeToolDescriptor } from './protocol.js';
import { STATIC_MODEL_BRIDGE_TOOLS } from './static-model-tools.js';
import { STATIC_VIEWER_BRIDGE_TOOLS } from './static-viewer-tools.js';

export const STATIC_BRIDGE_TOOLS: readonly BridgeToolDescriptor[] = [
  ...STATIC_MODEL_BRIDGE_TOOLS,
  ...STATIC_VIEWER_BRIDGE_TOOLS,
];
