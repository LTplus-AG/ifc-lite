/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

type CesiumNs = typeof import('cesium');
type CesiumViewer = Pick<import('cesium').Viewer, 'clock' | 'shadows'> & {
  scene: Pick<import('cesium').Scene, 'requestRender' | 'light'> & {
    globe: { enableLighting: boolean };
    sun?: { show: boolean };
  };
  shadowMap: Pick<import('cesium').ShadowMap, 'enabled' | 'softShadows' | 'darkness'>;
};

interface SolarSceneOptions {
  /** Studied instant. */
  date: Date;
  /** Whether to render the shadow map (mutual model ↔ context shadows). */
  shadows: boolean;
  sunAltitude: number;
  /**
   * Show the sun billboard. Off by default (transparent compositing); the
   * environment panel's Sky toggle turns it on together with the atmosphere.
   */
  showSun?: boolean;
}

/**
 * Drive Cesium's sun, lighting and shadow map from the studied instant.
 * Idempotent — safe to call every time the date or toggles change.
 */
function applySolarScene(
  Cesium: CesiumNs,
  viewer: CesiumViewer,
  options: SolarSceneOptions,
  shadows: boolean,
  sun: import('cesium').SunLight,
): void {
  const scene = viewer.scene;
  const { date, showSun = false } = options;

  // Pin the simulation clock to the studied instant so Cesium's SunLight and
  // shadow map are computed for exactly this date/time.
  const julian = Cesium.JulianDate.fromDate(date);
  viewer.clock.shouldAnimate = false;
  viewer.clock.currentTime = julian;
  if (scene.light !== sun) scene.light = sun;
  if (scene.sun) scene.sun.show = showSun; // billboard only with the Sky toggle
  scene.globe.enableLighting = true;
  viewer.shadows = shadows;
  if (viewer.shadowMap) {
    viewer.shadowMap.enabled = shadows;
    viewer.shadowMap.softShadows = true;
    viewer.shadowMap.darkness = 0.35;
  }
  scene.requestRender();
}

interface ShadowTarget {
  shadows?: unknown;
  isDestroyed?(): boolean;
}

/** Own the temporary changes made during one solar study. */
export class CesiumSolarStudy {
  private daySun?: import('cesium').SunLight;
  private nightSun?: import('cesium').SunLight;
  private readonly originalShadows = new Map<ShadowTarget, unknown>();
  private readonly restoreScene: (showSun: boolean) => void;

  constructor(private readonly viewer: CesiumViewer) {
    const { clock, scene, shadowMap, shadows } = viewer;
    const { currentTime, shouldAnimate, clockStep } = clock;
    const { light } = scene;
    const { enableLighting } = scene.globe;
    const shadowSettings = shadowMap && {
      enabled: shadowMap.enabled,
      softShadows: shadowMap.softShadows,
      darkness: shadowMap.darkness,
    };

    this.restoreScene = (showSun) => {
      clock.currentTime = currentTime;
      clock.shouldAnimate = shouldAnimate;
      clock.clockStep = clockStep;
      scene.light = light;
      scene.globe.enableLighting = enableLighting;
      if (scene.sun) scene.sun.show = showSun;
      viewer.shadows = shadows;
      if (shadowMap && shadowSettings) Object.assign(shadowMap, shadowSettings);
    };
  }

  update(Cesium: CesiumNs, options: SolarSceneOptions, targets: readonly (ShadowTarget | null)[]): void {
    for (const [target, original] of this.originalShadows) {
      if (targets.includes(target)) continue;
      if (!target.isDestroyed?.()) target.shadows = original;
      this.originalShadows.delete(target);
    }

    const shadows = options.shadows && options.sunAltitude > 0;
    const mode = shadows
      ? Cesium.ShadowMode.ENABLED
      : Cesium.ShadowMode.DISABLED;
    for (const target of targets) {
      if (!target || target.isDestroyed?.()) continue;
      if (!this.originalShadows.has(target)) this.originalShadows.set(target, target.shadows);
      if (target.shadows !== mode) target.shadows = mode;
    }
    const sun = options.sunAltitude > 0
      ? this.daySun ??= new Cesium.SunLight()
      : this.nightSun ??= new Cesium.SunLight({ intensity: 0 });
    applySolarScene(Cesium, this.viewer, options, shadows, sun);
  }

  restore(showSun: boolean): void {
    for (const [target, original] of this.originalShadows) {
      if (!target.isDestroyed?.()) target.shadows = original;
    }
    this.originalShadows.clear();
    this.restoreScene(showSun);
    this.viewer.scene.requestRender();
  }
}
