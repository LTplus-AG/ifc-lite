/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The roads of the site plan on the loaded terrain: whether to show them, and
 * what became of them. The lines themselves are only in the renderer;
 * `hooks/useTerrainRoads.ts` draws them and writes this record, which the Site
 * panel and the credits in the viewport read.
 */

import type { StateCreator } from 'zustand';
import type { StreetscapeLayer } from '@/lib/site-context/streetscape-plan';
import type { TerrainRoads } from '@/lib/site-context/terrain-roads';
import { defineSliceTeardown } from '../teardown.js';

export interface SiteTerrainRoads extends Pick<TerrainRoads, 'limitMetres' | 'gapMetres' | 'offGround' | 'unstated'>,
  Partial<Pick<StreetscapeLayer, 'limitedRadius'>>, Pick<StreetscapeLayer, 'attribution' | 'reasons'> {
  /** The project the plan and the terrain were loaded around. */
  modelId: string;
  terrainId: string;
  /** Whether there is any line. */
  drawn: boolean;
  /** Set when they could not be placed at all. */
  failed?: string;
}

export interface SiteRoadsSlice {
  siteRoadsVisible: boolean;
  siteTerrainRoads: SiteTerrainRoads | null;
  setSiteRoadsVisible: (visible: boolean) => void;
  setSiteTerrainRoads: (roads: SiteTerrainRoads | null) => void;
}

export const createSiteRoadsSlice: StateCreator<SiteRoadsSlice, [], [], SiteRoadsSlice> = (set) => ({
  siteRoadsVisible: true,
  siteTerrainRoads: null,
  setSiteRoadsVisible: (visible) => set({ siteRoadsVisible: visible }),
  setSiteTerrainRoads: (roads) => set({ siteTerrainRoads: roads }),
});

export const siteRoadsTeardown = defineSliceTeardown('siteRoadsSlice', ['siteRoadsVisible', 'siteTerrainRoads'], {
  'session-reset': () => ({ siteRoadsVisible: true, siteTerrainRoads: null }),
  'model-removed': ({ modelId }, { siteTerrainRoads: roads }) =>
    (roads && (roads.modelId === modelId || roads.terrainId === modelId) ? { siteTerrainRoads: null } : {}),
  'all-models-cleared': () => ({ siteTerrainRoads: null }),
});
