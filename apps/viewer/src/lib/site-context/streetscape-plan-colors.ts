/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PlanKind } from './streetscape-plan';

/*
 * Canvas/print colours of the site plan. The plan is painted on a fixed paper
 * background, like a printed map, so these are deliberately independent of the
 * app theme: theme tokens would change the map's meaning and contrast between
 * light and dark mode, and a canvas cannot resolve CSS classes anyway.
 * Canvas painting only: never use them for DOM or CSS styling.
 */
export const PAPER_FILL = '#f4f1e9';
export const SITE_MARK_FILL = '#9e2135';
const WATER_INK = '#1978aa';
const VEGETATION_INK = '#5d8c5a';
const RAIL_INK = '#41404b';
const ROAD_INK = '#9a5c28';
const BRIDGE_INK = '#843d88';
const BUILDING_INK = '#373e58';
const TREE_INK = '#206445';

/** Ink per map layer, in draw order. */
export const PLAN_INK: Record<PlanKind, string> = {
  vegetation: VEGETATION_INK, water: WATER_INK, road: ROAD_INK,
  bridge: BRIDGE_INK, rail: RAIL_INK, building: BUILDING_INK, tree: TREE_INK,
};

/** Fill of the layers that show an area: opaque, so that a wood inside a park looks like the park around it. */
export const PLAN_AREA_FILL: Partial<Record<PlanKind, string>> = { vegetation: '#c7d3be', water: '#b2cdd6', tree: TREE_INK };
