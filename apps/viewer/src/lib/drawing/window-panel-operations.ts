/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The panel operations of a window, from its type's `IfcWindowPanelProperties`, in the order
 * `@ifc-lite/drawing-2d` lays the panels of its partitioning out (left to right, bottom to top),
 * for the opening lines of elevations and sections.
 */

import { extractTypeEntityOwnProperties, type IfcDataStore } from '@ifc-lite/parser';

type MetadataView = Parameters<typeof extractTypeEntityOwnProperties>[2];

/** `PanelPosition` of each panel, in the order the drawing's panel layout for the partitioning lists them. */
const PANEL_POSITIONS: Readonly<Record<string, readonly string[]>> = {
  SINGLE_PANEL: [],
  DOUBLE_PANEL_VERTICAL: ['LEFT', 'RIGHT'],
  DOUBLE_PANEL_HORIZONTAL: ['BOTTOM', 'TOP'],
  TRIPLE_PANEL_VERTICAL: ['LEFT', 'MIDDLE', 'RIGHT'],
  TRIPLE_PANEL_HORIZONTAL: ['BOTTOM', 'MIDDLE', 'TOP'],
  TRIPLE_PANEL_BOTTOM: ['BOTTOM', 'LEFT', 'RIGHT'],
  TRIPLE_PANEL_TOP: ['LEFT', 'RIGHT', 'TOP'],
  TRIPLE_PANEL_LEFT: ['LEFT', 'BOTTOM', 'TOP'],
  TRIPLE_PANEL_RIGHT: ['BOTTOM', 'TOP', 'RIGHT'],
};

const token = (value: unknown): string => (typeof value === 'string' ? value.replace(/\./g, '').trim().toUpperCase() : '');

/**
 * `OperationType` of each panel, ordered to the partitioning's panels; undefined when the type states no
 * panel set, or the sets do not match the partitioning one to one (a missing, repeated or foreign
 * `PanelPosition`): no lines are better than lines on the wrong panel. An unstated partitioning is one
 * panel, as the plan's window frame treats it.
 */
export function orderPanelOperations(
  partitioning: string | undefined,
  panels: ReadonlyArray<{ position: string; operation: string | undefined }>,
): string[] | undefined {
  if (panels.length === 0) return undefined;
  const wanted = PANEL_POSITIONS[token(partitioning) || 'SINGLE_PANEL'];
  if (!wanted) return undefined;
  if (wanted.length === 0) return panels.length === 1 && panels[0].operation !== undefined ? [panels[0].operation] : undefined;
  if (panels.length !== wanted.length) return undefined;
  const ordered: string[] = [];
  for (const position of wanted) {
    const match = panels.filter((p) => p.position === position);
    if (match.length !== 1 || match[0].operation === undefined) return undefined;
    ordered.push(match[0].operation);
  }
  return ordered;
}

/** The `IfcWindowPanelProperties` of the type `typeId` (read-only predefined sets, #12518), as panel operations. */
export function typePanelOperations(
  store: IfcDataStore,
  view: MetadataView,
  typeId: number,
  partitioning: string | undefined,
): string[] | undefined {
  const panels: Array<{ position: string; operation: string | undefined }> = [];
  for (const set of extractTypeEntityOwnProperties(store, typeId, view)) {
    if (!set.predefined) continue;
    const operation = set.properties.find((p) => p.name === 'OperationType');
    if (!operation) continue; // a lining or door set
    const position = set.properties.find((p) => p.name === 'PanelPosition');
    panels.push({ position: token(position?.value), operation: typeof operation.value === 'string' ? operation.value : undefined });
  }
  return orderPanelOperations(partitioning, panels);
}
