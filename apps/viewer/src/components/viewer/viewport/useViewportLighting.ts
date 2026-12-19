/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Renderer, VisualEnhancementOptions, LightingEnvironment } from '@ifc-lite/renderer/core';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import { studyShadowsEnabled } from '@/store/slices/solarSlice';
import { useViewerStore } from '@/store';
import { LIGHTING_PRESETS } from '@/lib/lighting-presets';
import { composeLightingEnvironment } from '@/lib/compose-environment';
import { sunDirectionForTimeOfDay } from '@/lib/sun-time-of-day';
import { instancedPassDrawn } from '@/lib/visibility/visible-bounds';
import { useThemeState } from '../../../hooks/useViewerSelectors.js';
import { useLatestRef } from '../../../hooks/useLatestRef.js';
import { getThemeClearColor } from '../../../utils/viewportUtils.js';
import { useDaylight } from '../useDaylight.js';
import { useLiveRendering, useRasterLighting } from '../useRasterLighting.js';
import type { SunShadowSettings } from '../useAnimationLoop.js';

export interface UseViewportLightingParams {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  cesiumActive?: boolean;
  pointClouds?: ReadonlyArray<PointCloudAsset> | null;
  sectionPlaneEnabled: boolean;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
}

export interface ViewportLightingResult {
  theme: ReturnType<typeof useThemeState>['theme'];
  clearColorRef: RefObject<[number, number, number, number]>;
  visualEnhancementRef: RefObject<VisualEnhancementOptions>;
  environmentRef: RefObject<LightingEnvironment>;
  sunShadowsRef: RefObject<SunShadowSettings | null>;
}

/** Manages clear color, visual enhancements, lighting environment, sun shadows, and instanced-pass visibility. */
export function useViewportLighting({
  rendererRef, isInitialized, gpuRecoveryEpoch, cesiumActive, pointClouds,
  sectionPlaneEnabled, hiddenEntities, isolatedEntities,
}: UseViewportLightingParams): ViewportLightingResult {
  const {
    theme, isMobile, visualEnhancementsEnabled,
    contactShadingQuality, contactShadingIntensity, contactShadingRadius,
    separationLinesEnabled, separationLinesQuality, separationLinesIntensity, separationLinesRadius,
  } = useThemeState();

  const clearColorRef = useRef<[number, number, number, number]>(getThemeClearColor('dark'));
  const { realTime, draft } = useLiveRendering(rendererRef, isInitialized, !!cesiumActive || isMobile || !!pointClouds?.some((asset) => asset.chunk.pointCount > 0), gpuRecoveryEpoch);
  const visualEnhancement = useMemo<VisualEnhancementOptions>(() => ({
    enabled: !isMobile && (realTime || visualEnhancementsEnabled),
    contactShading: {
      quality: isMobile ? 'off' : realTime ? (draft ? 'low' : 'high') : contactShadingQuality,
      intensity: contactShadingIntensity,
      radius: contactShadingRadius,
    },
    separationLines: {
      enabled: !isMobile && !realTime && separationLinesEnabled,
      quality: isMobile ? 'low' : separationLinesQuality,
      intensity: isMobile ? Math.min(0.4, separationLinesIntensity) : separationLinesIntensity,
      radius: isMobile ? 1.0 : separationLinesRadius,
    },
  }), [
    realTime, draft, visualEnhancementsEnabled, isMobile,
    contactShadingQuality, contactShadingIntensity, contactShadingRadius,
    separationLinesEnabled, separationLinesQuality, separationLinesIntensity, separationLinesRadius,
  ]);
  const visualEnhancementRef = useLatestRef(visualEnhancement);

  useEffect(() => {
    clearColorRef.current = cesiumActive ? [0, 0, 0, 0] : getThemeClearColor(theme);
    rendererRef.current?.requestRender();
  }, [cesiumActive, theme, rendererRef]);

  const envPreset = useViewerStore((s) => s.envPreset);
  const envExposure = useViewerStore((s) => s.envExposure);
  const envHardness = useViewerStore((s) => s.envHardness);
  const envSoftness = useViewerStore((s) => s.envSoftness);
  const solarEnabledForEnv = useViewerStore((s) => s.solarEnabled);
  const solarSunDirection = useViewerStore((s) => s.solarSunDirection);
  const solarSunAltitude = useViewerStore((s) => s.solarSunInfo?.altitude);
  const sunTimeEnabled = useViewerStore((s) => s.envSunTimeEnabled);
  const sunTime = useViewerStore((s) => s.envSunTime);

  const baseEnvironment = useMemo<LightingEnvironment>(() => {
    const preset: LightingEnvironment = realTime && envPreset === 'default' ? {
      skyEnabled: true, sunDirection: [-0.65, 0.58, 0.49], sunColor: [1, 0.89, 0.73],
      sunIntensity: 1.65, skyColor: [0.48, 0.68, 1], groundColor: [0.44, 0.37, 0.28],
      ambientIntensity: 0.38, fillIntensity: 0, rimIntensity: 0, sunSoftness: 0,
      sky: { zenith: [0.15, 0.42, 0.9], horizon: [1.45, 1.65, 1.9], ground: [0.65, 0.68, 0.71] },
    } : LIGHTING_PRESETS[envPreset].environment;
    // Sun override precedence: real georeferenced solar study wins; else manual "time of day" arc (#2670); else preset sun.
    let solar: { sunDirection: [number, number, number]; altitudeDeg: number } | null = null;
    if (solarEnabledForEnv && solarSunDirection) {
      solar = { sunDirection: solarSunDirection, altitudeDeg: solarSunAltitude ?? Math.asin(Math.max(-1, Math.min(1, solarSunDirection[1]))) * (180 / Math.PI) };
    } else if (sunTimeEnabled) {
      solar = sunDirectionForTimeOfDay(sunTime);
    }
    return composeLightingEnvironment(preset, { exposure: envExposure, hardness: envHardness, softness: envSoftness }, { cesiumActive: !!cesiumActive, solar });
  }, [realTime, envPreset, envExposure, envHardness, envSoftness, cesiumActive, solarEnabledForEnv, solarSunDirection, solarSunAltitude, sunTimeEnabled, sunTime]);

  const lighting = useRasterLighting(rendererRef, realTime, baseEnvironment, gpuRecoveryEpoch);
  const volume = useDaylight(rendererRef, realTime && isInitialized && !cesiumActive && !sectionPlaneEnabled, hiddenEntities, isolatedEntities);
  const environment = useMemo(() => (volume ? { ...lighting, daylightVolume: volume } : lighting), [lighting, volume]);
  const environmentRef = useLatestRef(environment);
  useEffect(() => { rendererRef.current?.requestRender(); }, [environment, rendererRef]);

  // Sun cast shadows (#2670) — driven by the Environment panel. Standalone WebGPU only:
  // in world-context Cesium casts its own shadows, so pass null (skips depth pre-pass).
  const shadowsEnabled = useViewerStore((s) => studyShadowsEnabled(s, realTime || s.envShadowsEnabled));
  const shadowSunAngle = useViewerStore((s) => s.envSunAngle);
  const shadowResolution = useViewerStore((s) => s.envShadowResolution);
  const sunShadows = useMemo<SunShadowSettings | null>(() => {
    if (cesiumActive || !shadowsEnabled) return null;
    return { enabled: true, resolution: realTime && !shadowResolution ? (draft ? 1024 : 2048) : shadowResolution, sunAngleDeg: shadowSunAngle };
  }, [realTime, draft, cesiumActive, shadowsEnabled, shadowResolution, shadowSunAngle]);
  const sunShadowsRef = useLatestRef(sunShadows);
  useEffect(() => { rendererRef.current?.requestRender(); }, [sunShadows, rendererRef]);

  const typeViewMode = useViewerStore((s) => s.typeViewMode);
  const hasTypeGeometry = useViewerStore((s) => s.hasTypeGeometry);
  useEffect(() => {
    if (!isInitialized) return;
    const scene = rendererRef.current?.getScene();
    if (!scene) return;
    scene.setInstancedVisible(instancedPassDrawn({ hasTypeGeometry, typeViewMode }));
    rendererRef.current?.requestRender();
    // Depend on isInitialized so the instanced-visibility state is applied once
    // the renderer is ready, even if the view-mode inputs never change after the
    // first (pre-init) run that bailed. Mirrors the annotation/grid effects.
    // (#1238 review)
  }, [typeViewMode, hasTypeGeometry, isInitialized, rendererRef]);

  return { theme, clearColorRef, visualEnhancementRef, environmentRef, sunShadowsRef };
}
