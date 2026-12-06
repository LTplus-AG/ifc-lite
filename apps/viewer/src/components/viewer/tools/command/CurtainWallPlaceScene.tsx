/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `curtainwall.place`'s scene layer (charter #6232, D3): the base line from
 * the start to the end and its live length.
 */

import type { CommandHudProps } from '@/lib/commands/modeling/types';
import { anchorOf, endPoint } from '@/lib/commands/modeling/commands/wall-place-geometry';
import type { CurtainWallGesture } from '@/lib/commands/modeling/commands/curtainwall-place-geometry';
import { LinearPlaceScene } from './WallPlaceScene';

export function CurtainWallPlaceScene({ gesture, ctx }: CommandHudProps<CurtainWallGesture>) {
  const anchor = anchorOf(gesture);
  return <LinearPlaceScene ctx={ctx} anchor={anchor} trail={anchor ? [anchor] : []} end={endPoint(gesture)} baseOffset={gesture.baseOffset} />;
}
