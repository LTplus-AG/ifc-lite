/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComponentType } from 'react';
import { lazyToolComponent } from './lazy-tool-component';
import { SectionBar, SectionScene } from './lazy-section-tool';
import { TOOL_IDS } from './tool-ids';

// Resolves once the Section / Measure / Command tool chunks are loaded.
export { loadSectionTool } from './lazy-section-tool';
export { loadCommandHud } from './lazy-command-hud';
const measure = lazyToolComponent(() =>
  import('@/components/viewer/tools/MeasurePanel').then((m) => m.MeasureOverlay),
  'MeasurePanel',
);
export const loadMeasureTool = measure.ready;
import { SelectEditSceneHost } from './lazy-select-edit-scene';
import { CommandBar, CommandScene } from './lazy-command-hud';
// Workplane resolvers needed before any command runs; built-in commands load on first use.
import '@/lib/commands/modeling/builtin-resolvers';

/**
 * `TOOL_HUD` registry (#5485, #5503; charter #5478 item 3).
 *
 * `ToolOverlays.tsx` reads this table instead of an `if (activeTool === …)`
 * chain: a tool declares its bar, its scene layer and its hint, and the HUD
 * places them — the bar in the top-center region, the hint in the
 * bottom-center region, both through `HudItem`, so a tool has no way to
 * invent its own `absolute` position the way `SunSkyPanel` (`top-32
 * right-4`) and `PointCloudPanel` (`bottom-4 left-4`) still do today.
 *
 * `ToolId` is the closed set of `activeTool` string literals in use across
 * the viewer (`store/slices/uiSlice.ts`'s `activeTool` is typed as a plain
 * `string`). The list lives in `tool-ids.ts`, and `ToolOverlays` uses
 * `isToolId` to enter the table. Every
 * id gets a row, even an empty `{}` one, rather than making the table
 * `Partial`: a tool that has NOT declared a bar/scene/hint is still a
 * decision ("nothing here yet"), not an absence the table can't represent.
 */

export { TOOL_IDS } from './tool-ids';

export type ToolId = (typeof TOOL_IDS)[number];

export function isToolId(id: string): id is ToolId {
  return (TOOL_IDS as readonly string[]).includes(id);
}

export interface ToolHudEntry {
  /**
   * The tool's bar, mounted by `ToolOverlays` in the HUD's top-center region
   * (order 0) while the tool is active. A bar that owns further HUD
   * presence (a card, a parked chip, a live hint) portals those through
   * `HudItem` too, so region + order stay the only
   * placement knobs it has.
   */
  Bar?: ComponentType;
  /** The tool's world-anchored scene overlay layer, rendered inside `SceneOverlayRoot`. */
  Scene?: ComponentType;
  /**
   * An i18n catalogue KEY (not literal text) for the HUD's bottom-center
   * hint line while this tool is active — resolved with `t(hint)` by
   * `ToolOverlays`, which renders it into `HudHint`, so this table stays
   * locale-agnostic.
   */
  hint?: string;
}

export const TOOL_HUD: Record<ToolId, ToolHudEntry> = {
  // Edit mode's move / rotate, wall endpoint and push-pull handles; lazy until editEnabled.
  select: { Scene: SelectEditSceneHost },
  // Measure still carries its own bar inside its scene component (#5510
  // splits it into a Bar + Scene). Registered as the scene slot so it
  // renders exactly as before, without a bespoke branch in `ToolOverlays`.
  measure: { Scene: measure.Component },
  // The Section bar (#5499); its hint is dynamic (pick / cut / off), so the
  // scene side renders it rather than this table's static `hint` key. Both load
  // on first use (#7616): `ToolOverlays` mounts them under a Suspense boundary.
  section: { Bar: SectionBar, Scene: SectionScene },
  annotate: {},
  'cesium-placement': {},
  'polygon-area': {},
  'appearance-face': {},
  cloud: {},
  text: {},
  walk: {},
  // The running modeling command's HUD (#6232): bar, scene and hint come
  // from `ModelingCommand.hud`; the bar also renders the hint.
  command: { Bar: CommandBar, Scene: CommandScene },
  none: {},
};
