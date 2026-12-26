/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A level in its own scene, seen by the shared camera moved into that level's units. */
import { Fog, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three';
import type { Turn } from './building.js';
import type { Level, LevelFrame, LevelLook, Mode } from './contract.js';
import { direction, type Pose } from './route.js';

/** Clip planes as a share of the camera distance, so depth means the same in every level. */
export const NEAR = 0.005;
export const FAR = 2000;
/** Plates are 16:9. On a wider screen the view narrows instead of showing more, as a cover crop does. */
export const PLATE_ASPECT = 16 / 9;

/** Tangent of half the vertical angle that is on screen. */
export const halfHeight = (fov: number, aspect: number): number =>
  Math.tan((fov * Math.PI) / 360) * Math.min(1, PLATE_ASPECT / aspect);

/** How far a flight leans towards a click, as a share of the camera distance, right and up. */
export function leanTo(x: number, y: number, { width, height }: { width: number; height: number }, fov: number): { x: number; y: number } {
  const size = halfHeight(fov, width / height) * 0.55;
  return { x: ((x / width) * 2 - 1) * size * (width / height), y: (1 - (y / height) * 2) * size };
}

/** Points a camera at a pose in the units the pose is given in. */
export function aim(camera: PerspectiveCamera, pose: Pose, aspect: number, near = NEAR): void {
  const focus = new Vector3(...pose.focus);
  camera.fov = (Math.atan(halfHeight(pose.fov, aspect)) * 360) / Math.PI;
  camera.aspect = aspect;
  camera.near = pose.distance * near;
  camera.far = pose.distance * FAR;
  camera.position.set(...direction(pose.azimuth, pose.elevation)).multiplyScalar(pose.distance).add(focus);
  camera.up.set(0, 1, 0);
  camera.lookAt(focus);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

export class LevelScene {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera();
  distance = 1;

  /** `turn`: when the shaders of this level are built. */
  constructor(readonly level: Level, readonly turn?: Turn) {
    this.scene.add(level.root);
    this.applyLook(level.look);
  }

  /** Levels may change their look as they go, so this runs before every draw. */
  applyLook(look: LevelLook): void {
    const { scene } = this;
    scene.background = look.background;
    scene.environment = look.environment?.map ?? null;
    scene.environmentIntensity = look.environment?.intensity ?? 1;
    if (!look.fog) {
      scene.fog = null;
    } else if (scene.fog instanceof Fog) {
      scene.fog.color.copy(look.fog.color);
      scene.fog.near = look.fog.near;
      scene.fog.far = look.fog.far;
    } else {
      scene.fog = new Fog(look.fog.color, look.fog.near, look.fog.far);
    }
  }

  private frame: LevelFrame | null = null;

  update(frame: LevelFrame): void {
    this.frame = frame;
    this.level.update(frame);
  }

  /** Brings the level into another mode for one extra pass. */
  as(mode: Mode): void {
    if (this.frame && this.frame.mode !== mode) this.update({ ...this.frame, mode });
  }

  paints(mode: Mode): boolean {
    return this.level.look.paints?.includes(mode) ?? false;
  }

  /** `near`: the clip plane as a share of the camera distance, the same for every level in one frame. */
  aim(pose: Pose, aspect: number, near = NEAR): void {
    this.distance = pose.distance;
    aim(this.camera, pose, aspect, near);
  }

  /** View space with the camera at distance 1 from its focus, to this level's units. */
  fromView(into: Matrix4): Matrix4 {
    const d = this.distance;
    return into.copy(this.camera.matrixWorld).multiply(new Matrix4().makeScale(d, d, d));
  }
}
