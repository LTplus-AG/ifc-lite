/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WallEndpointOverlay } from './WallEndpointOverlay';
import { PushPullHandles } from './command/PushPullHandles';
import { TransformHandles } from './TransformHandles';

/**
 * The Select tool's scene layer (`TOOL_HUD.select.Scene`) while edit mode is
 * on: the Move / Rotate handles (#6232 C2), the wall-endpoint handles and the
 * push-pull handles. Each overlay self-gates (returns null when its conditions
 * aren't met), so always rendering them here is safe. A wall selection gets
 * both the Move / Rotate handles at its centre and the endpoint handles at its
 * start and end, so they don't overlap.
 */
export function SelectEditScene() {
  return (
    <>
      <TransformHandles />
      <WallEndpointOverlay />
      <PushPullHandles />
    </>
  );
}
