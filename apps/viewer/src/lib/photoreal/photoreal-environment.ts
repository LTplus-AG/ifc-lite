/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lighting for the path-traced Render mode (#12386): the procedural sky or a
 * user HDRI, the sun that orients the sky, the shadow-catching ground and the
 * camera-ray background. Owned by `PhotorealSession`; applied whenever the
 * Render settings or the viewer's sun change.
 */

import {
  EnvironmentLight, Mesh, OpenPBRMaterial, ProceduralSky, createPlaneGeometry,
  type Scene, type Texture,
} from '@meimu/mutracer';
import { mapSunToSky, rotationYMatrix } from './photoreal-sun.js';
import { manualSunDirection, type PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { decodePhotorealHdri } from './photoreal-rgbe.js';

type Vec3 = [number, number, number];
/** Used when the viewer has no sun yet (no preset or study). */
export const PHOTOREAL_DEFAULT_SUN: Vec3 = [-0.4, 0.83, 0.45];
/** Ground extends this many model widths past the model so low-sun shadows stay on it. */
const GROUND_EXTENT_FACTOR = 12;
const GROUND_MIN_HALF_SIZE = 60;

export interface PhotorealEnvironmentState {
  /** The sun was above the procedural sky's 50° peak and was lowered. */
  sunClamped: boolean;
  /** An HDRI was requested but could not be decoded; the sky is used instead. */
  hdriFailed: boolean;
}

export class PhotorealEnvironment {
  readonly sky = new ProceduralSky({ resolution: [2048, 1024] });
  readonly light = new EnvironmentLight({ map: this.sky });
  private ground: Mesh | null = null;
  private hdriSource: PhotorealHdri | null = null;
  private hdriTexture: Texture | null = null;
  private hdriRevision = 0;
  private lastKey = '';
  readonly state: PhotorealEnvironmentState = { sunClamped: false, hdriFailed: false };

  /** The meshes this environment adds for a collected scene (the ground under it). */
  meshesFor(data: PhotorealSceneData): Mesh[] {
    this.ground = data.bounds ? createGround(data.bounds) : null;
    this.lastKey = ''; // the new ground needs its visibility applied
    return this.ground ? [this.ground] : [];
  }

  /**
   * Point the lights at `settings`. Returns true when anything that affects
   * tracing changed (the caller then restarts accumulation).
   */
  apply(scene: Scene, settings: PhotorealSettings, viewerSun: Vec3 | undefined, hdri: PhotorealHdri | null): boolean {
    const sun = settings.sunSource === 'manual'
      ? manualSunDirection(settings.sunElevationDeg, settings.sunAzimuthDeg)
      : viewerSun ?? PHOTOREAL_DEFAULT_SUN;
    const useHdri = settings.environment === 'hdri' && hdri !== null;
    const texture = useHdri ? this.decodeHdri(hdri!) : null;
    const mapping = texture ? null : mapSunToSky(sun);
    this.state.hdriFailed = useHdri && texture === null;
    this.state.sunClamped = mapping?.clampedElevation ?? false;
    // What is traced, not what was asked: a sun the sky clamps to the same
    // place changes nothing, and MuTracer would then never report a new image.
    const key = [
      texture ? `hdri:${this.hdriRevision}:${settings.environmentRotationDeg}` : `sky:${mapping!.time.toFixed(6)}:${mapping!.rotationY.toFixed(6)}`,
      settings.environmentIntensity, settings.ground, settings.background,
    ].join('|');
    if (key === this.lastKey) return false;
    this.lastKey = key;

    if (texture) {
      this.light.map = texture;
      this.light.transform = rotationYMatrix((settings.environmentRotationDeg * Math.PI) / 180);
    } else {
      this.sky.time = mapping!.time;
      this.light.map = this.sky;
      this.light.transform = rotationYMatrix(mapping!.rotationY);
    }
    this.light.intensity = settings.environmentIntensity;
    if (this.ground) this.ground.visible = settings.ground;
    // Without an explicit background the environment (sky or HDRI) is drawn.
    // Otherwise missed rays are transparent and the overlay composites over
    // the viewer colour (or a checkerboard for a transparent export).
    scene.background = settings.background === 'sky' ? undefined : [0, 0, 0, 0];
    return true;
  }

  private decodeHdri(hdri: PhotorealHdri): Texture | null {
    if (this.hdriSource === hdri) return this.hdriTexture;
    this.hdriSource = hdri;
    this.hdriRevision++;
    try {
      this.hdriTexture = decodePhotorealHdri(hdri.bytes) ?? null;
    } catch (error) {
      console.warn('[photoreal] could not decode the HDRI:', error);
      this.hdriTexture = null;
    }
    return this.hdriTexture;
  }
}

/**
 * An invisible plane under the model that only receives shadows
 * (`shadowCatcher`), so a building stands on its shadow instead of floating.
 * It sits at the lowest vertex: anything higher would slice through
 * foundations, and a catcher hides whatever is below it.
 */
function createGround(bounds: NonNullable<PhotorealSceneData['bounds']>): Mesh {
  const { min, max } = bounds;
  const width = Math.max(max[0] - min[0], max[2] - min[2]);
  const half = Math.max(width * GROUND_EXTENT_FACTOR, GROUND_MIN_HALF_SIZE);
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  const plane = new Mesh(createPlaneGeometry(), new OpenPBRMaterial({ shadowCatcher: true }));
  // createPlaneGeometry is 2×2 in XZ, so scaling by `half` spans ±half.
  plane.transform = [half, 0, 0, 0, 0, 1, 0, 0, 0, 0, half, 0, cx, min[1] - 0.001, cz, 1];
  return plane;
}
