/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Shared study intent. WebGPU works independently, while Cesium adds context and the dome.
import type { StateCreator } from 'zustand';

/** Resolved solar readout for the currently studied instant + site. */
export interface SolarSunInfo {
  /** Present for IfcSite/manual studies without a projected anchor. */
  siteNorth?: number;
  northAssumed?: boolean;
  /** Site latitude in degrees (north positive), from the model georeference. */
  latitude: number;
  /** Site longitude in degrees (east positive). */
  longitude: number;
  /** Sun azimuth in degrees clockwise from true north. */
  azimuth: number;
  /** Sun altitude in degrees above the horizon (negative below). */
  altitude: number;
  /** Sunrise epoch ms, or null (polar night / midnight sun). */
  sunriseMs: number | null;
  /** Sunset epoch ms, or null. */
  sunsetMs: number | null;
  /** Solar-noon epoch ms. */
  solarNoonMs: number;
}

/** Which dimension the animation sweep advances. */
export type SolarSweepMode = 'day' | 'year';
export type SolarClockMode = 'site' | 'solar' | 'utc';

export interface SolarLocation {
  northAssumed?: boolean;
  latitude: number;
  longitude: number;
  /** Clockwise from the model's +Y axis toward +X. */
  north: number;
}

/** Before location resolution, the study toggle controls the ordinary scene sun. */
export function studyShadowsEnabled(state: Pick<SolarSlice, 'solarEnabled' | 'solarShowShadows' | 'solarSunDirection'>, normal: boolean) {
  if (!state.solarEnabled) return normal;
  return state.solarShowShadows && (!state.solarSunDirection || state.solarSunDirection[1] > 0);
}

export interface SolarSlice {
  solarManualSite: SolarLocation | null;
  setSolarManualSite: (site: SolarLocation | null) => void;
  /** Whether the sun-path / shadow study is active. */
  solarEnabled: boolean;
  /** Studied instant as epoch milliseconds (UTC). */
  solarDateMs: number;
  /** Draw the 3D sun-path dome (analemmas, day arc, graticule). */
  solarShowSunPath: boolean;
  /** Render real cast shadows (model ↔ OSM context) via Cesium. */
  solarShowShadows: boolean;
  /** Resolved sun position/times for the readout panel; null until computed. */
  solarSunInfo: SolarSunInfo | null;
  /**
   * Unit vector toward the sun in viewer/world space (Y-up), derived from the
   * studied instant + site georeference. Drives the WebGPU renderer's sun
   * (lighting + procedural sky) so daylight reads identically with and
   * without the Cesium context. Null when the study is off or the site is
   * unknown.
   */
  solarSunDirection: [number, number, number] | null;
  solarClockMode: SolarClockMode;
  /** Automatically resolved IANA zone for the site. */
  solarTimeZone: string | null;
  solarTimeZoneOverride: string | null;
  solarPlaybackSpeed: number;
  solarDaylightOnly: boolean;
  /** Whether the animation sweep is playing. */
  solarPlaying: boolean;
  /** Which dimension the sweep advances (time-of-day vs day-of-year). */
  solarSweepMode: SolarSweepMode;

  setSolarEnabled: (enabled: boolean) => void;
  toggleSolar: () => void;
  setSolarDateMs: (ms: number) => void;
  setSolarShowSunPath: (show: boolean) => void;
  setSolarShowShadows: (show: boolean) => void;
  setSolarSunInfo: (info: SolarSunInfo | null) => void;
  setSolarSunDirection: (dir: [number, number, number] | null) => void;
  setSolarClockMode: (mode: SolarClockMode) => void;
  setSolarTimeZone: (zone: string | null) => void;
  setSolarTimeZoneOverride: (zone: string | null) => void;
  setSolarPlaybackSpeed: (speed: number) => void;
  setSolarDaylightOnly: (only: boolean) => void;
  setSolarPlaying: (playing: boolean) => void;
  toggleSolarPlaying: () => void;
  setSolarSweepMode: (mode: SolarSweepMode) => void;
}

/** Default studied instant: a bright equinox midday so the dome reads well. */
function defaultSolarDateMs(): number {
  return Date.UTC(new Date().getUTCFullYear(), 2, 20, 12, 0, 0);
}

export const createSolarSlice: StateCreator<SolarSlice, [], [], SolarSlice> = (set) => ({
  solarManualSite: null,
  setSolarManualSite: (solarManualSite) => set({ solarManualSite, solarPlaying: false }),
  solarEnabled: false,
  solarDateMs: defaultSolarDateMs(),
  solarShowSunPath: true,
  solarShowShadows: true,
  solarSunInfo: null,
  solarSunDirection: null,
  solarClockMode: 'site',
  solarTimeZone: null,
  solarTimeZoneOverride: null,
  solarPlaybackSpeed: 1,
  solarDaylightOnly: false,
  solarPlaying: false,
  solarSweepMode: 'day',

  setSolarEnabled: (enabled) =>
    set(enabled
      ? { solarEnabled: true }
      : { solarEnabled: false, solarSunInfo: null, solarSunDirection: null, solarPlaying: false }),
  toggleSolar: () =>
    set((s) => (s.solarEnabled
      ? { solarEnabled: false, solarSunInfo: null, solarSunDirection: null, solarPlaying: false }
      : { solarEnabled: true })),
  setSolarDateMs: (ms) => {
    if (Number.isFinite(new Date(ms).getTime())) set({ solarDateMs: ms });
  },
  setSolarShowSunPath: (show) => set({ solarShowSunPath: show }),
  setSolarShowShadows: (show) => set({ solarShowShadows: show }),
  setSolarSunInfo: (info) => set({ solarSunInfo: info }),
  setSolarSunDirection: (dir) => set({ solarSunDirection: dir }),
  setSolarClockMode: (mode) => set({ solarClockMode: mode }),
  setSolarTimeZone: (zone) => set({ solarTimeZone: zone }),
  setSolarTimeZoneOverride: (zone) => set({ solarTimeZoneOverride: zone }),
  setSolarPlaybackSpeed: (speed) => {
    if (Number.isFinite(speed) && speed > 0) set({ solarPlaybackSpeed: speed });
  },
  setSolarDaylightOnly: (only) => set({ solarDaylightOnly: only }),
  setSolarPlaying: (playing) => set({ solarPlaying: playing }),
  toggleSolarPlaying: () => set((s) => ({ solarPlaying: !s.solarPlaying })),
  setSolarSweepMode: (mode) => set({ solarSweepMode: mode }),
});
