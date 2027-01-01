/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classes the viewer keeps switched off until asked (rooms, zones, openings).
 * Selecting one of their elements in the tree, a list or the search marks
 * nothing in the model, so the viewer has to say why (#307).
 */

import type { ViewerState } from '@/store';
import type { EntityRef, TypeVisibility } from '@/store/types';
import { getEntityTypeName } from '@/store/basketVisibleSet.refs';

const SWITCH_OF_CLASS = {
  IfcSpace: 'spaces',
  IfcSpatialZone: 'spatialZones',
  IfcOpeningElement: 'openings',
  IfcVirtualElement: 'virtualElements',
} as const satisfies Record<string, keyof TypeVisibility>;

export type QuietClassSwitch = (typeof SWITCH_OF_CLASS)[keyof typeof SWITCH_OF_CLASS];

const isQuietClass = (name: string): name is keyof typeof SWITCH_OF_CLASS => Object.hasOwn(SWITCH_OF_CLASS, name);

/** The switches to turn on when nothing of the selection can show; empty as soon as one element can. */
export function switchesHidingSelection(
  state: ViewerState, selected: readonly EntityRef[],
): QuietClassSwitch[] {
  const off = new Set<QuietClassSwitch>();
  for (const ref of selected) {
    const name = getEntityTypeName(state, ref);
    if (!isQuietClass(name) || state.typeVisibility[SWITCH_OF_CLASS[name]]) return [];
    off.add(SWITCH_OF_CLASS[name]);
  }
  return [...off];
}
