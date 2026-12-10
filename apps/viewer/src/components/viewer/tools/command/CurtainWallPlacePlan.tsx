/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `curtainwall.place`'s plan layer (charter #6232, D3), the 2D twin of
 * `CurtainWallPlaceScene`: the base line and its live length.
 */

import type { CommandPlanProps } from '@/lib/commands/modeling/types';
import { anchorOf, endPoint } from '@/lib/commands/modeling/commands/wall-place-geometry';
import type { CurtainWallGesture } from '@/lib/commands/modeling/commands/curtainwall-place-geometry';
import { LinearPlacePlan } from './WallPlacePlan';

export function CurtainWallPlacePlan({ gesture, toScreen }: CommandPlanProps<CurtainWallGesture>) {
  const anchor = anchorOf(gesture);
  return <LinearPlacePlan command="curtainwall.place" anchor={anchor} trail={anchor ? [anchor] : []} end={endPoint(gesture)} toScreen={toScreen} />;
}
