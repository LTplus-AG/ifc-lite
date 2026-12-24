/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `@ifc-lite/renderer/unbounded`: O(1)-VRAM streaming tile layer implementing
 * `ExternalTileLayer` for local multi-gigabyte IFC files.
 */

export { UnboundedTileLayer } from './unbounded-tile-layer.js';
export { UNBOUNDED_INSTANCE_STRIDE } from './unbounded-pipelines.js';
export { tilePoolBytes } from './unbounded-tile-room.js';
export type {
  UnboundedHlodBoxRecord,
  UnboundedInstancedGroupPayload,
  UnboundedPrototypePayload,
  UnboundedTilePagePayload,
  UnboundedTilePayload,
  UnboundedTileStats,
} from './unbounded-tile-types.js';
