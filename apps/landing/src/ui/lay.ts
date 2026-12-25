/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { HoverPoint } from '../world/api.js';

/** Length of the leader line and its gap, and the least distance to the window's edge and to the panel. */
const LEADER = 30;
const EDGE = 8;

type Side = 'right' | 'left' | 'above' | 'below';
interface Size { width: number; height: number }
export interface Box { left: number; top: number; right: number; bottom: number }

/**
 * Where a label goes: beside its point, or above or below it where there is no room at the side. Never over the panel,
 * which holds the buttons.
 */
export function lay({ x, y }: HoverPoint, { width, height }: Size, room: Size, panel: Box): { side: Side; left: number; top: number } {
  const within = (value: number, size: number, most: number): number => Math.max(EDGE, Math.min(value, most - size - EDGE));
  const [column, row] = [within(x - width / 2, width, room.width), within(y - 17, height, room.height)];
  const places: { side: Side; left: number; top: number }[] = [
    { side: 'right', left: x + LEADER, top: row },
    { side: 'left', left: x - LEADER - width, top: row },
    { side: 'above', left: column, top: y - LEADER - height },
    { side: 'below', left: column, top: y + LEADER },
  ];
  const free = places.find(({ left, top }) =>
    left >= EDGE && top >= EDGE && left + width <= room.width - EDGE && top + height <= room.height - EDGE
    && (left + width <= panel.left - EDGE || left >= panel.right + EDGE || top + height <= panel.top - EDGE || top >= panel.bottom + EDGE));
  return free ?? { side: 'above', left: column, top: Math.max(EDGE, Math.min(y - LEADER, panel.top - EDGE) - height) };
}
