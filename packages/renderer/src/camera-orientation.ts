/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CameraInternalState } from './camera-state.js';
import type { CameraAnimator } from './camera-animation.js';
import { areFiniteNumbers, isUsableDistance } from './camera-guards.js';
import { viewBasis } from './math.js';

/** Angle from the pole within which `getRotation` blends in the screen-up heading (#9501). */
const POLE_BLEND = (10 * Math.PI) / 180;

/** Absolute orientation and readouts share the camera's authored f64 pose. */
export class CameraOrientation {
  constructor(
    private readonly state: CameraInternalState,
    private readonly animator: CameraAnimator,
    private readonly updateMatrices: () => void,
  ) {}

  /** Raw camera-to-target distance (unsanitized, see #2441). */
  getDistance(): number {
    const dir = {
      x: this.state.camera.position.x - this.state.camera.target.x,
      y: this.state.camera.position.y - this.state.camera.target.y,
      z: this.state.camera.position.z - this.state.camera.target.z,
    };
    return Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
  }

  /**
   * Get current camera rotation angles in degrees.
   * - azimuth: horizontal rotation (0-360), 0 = front
   * - elevation: vertical rotation (-90 to 90), 0 = horizon
   */
  getRotation(): { azimuth: number; elevation: number } {
    const dir = {
      x: this.state.camera.position.x - this.state.camera.target.x,
      y: this.state.camera.position.y - this.state.camera.target.y,
      z: this.state.camera.position.z - this.state.camera.target.z,
    };
    const distance = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
    if (!isUsableDistance(distance, 1e-6)) return { azimuth: 0, elevation: 0 };

    // Full f64 precision right up to exact ±90° (unlike asin(dir.y / distance)).
    const horizontal = Math.hypot(dir.x, dir.z);
    const elevation = (Math.atan2(dir.y, horizontal) * 180) / Math.PI;

    // Two readings of the heading (#9501, #13191): away from the pole the
    // camera's horizontal offset carries it (`atan2(dir.x, dir.z)`), preserving
    // position-based azimuth across rolled/inverted poses. Near exact ±90°,
    // screen-up carries plan-spin azimuth, blended in proportion to
    // `max(0, dot(H_dir, H_up))` so opposing headings during inverted pitch
    // never cancel through zero or hit a branch cutoff while agreeing headings
    // and preset tweens remain identical.
    const screenUp = viewBasis(this.state.camera.position, this.state.camera.target, this.state.camera.up).up;
    const screenUpHorizontal = Math.hypot(screenUp.x, screenUp.z);
    const weight = Math.min(1, horizontal / distance / Math.sin(POLE_BLEND));
    const side = dir.y < 0 ? -1 : 1;
    let azimuthRad = 0;
    if (horizontal <= 1e-12 * distance) {
      azimuthRad = screenUpHorizontal > 1e-9 ? Math.atan2(-side * screenUp.x, -side * screenUp.z) : 0;
    } else if (weight >= 1 || screenUpHorizontal <= 1e-9) {
      azimuthRad = Math.atan2(dir.x, dir.z);
    } else {
      const dx = dir.x / horizontal;
      const dz = dir.z / horizontal;
      const ux = (-side * screenUp.x) / screenUpHorizontal;
      const uz = (-side * screenUp.z) / screenUpHorizontal;
      const upBlend = (1 - weight) * Math.max(0, dx * ux + dz * uz);
      azimuthRad = Math.atan2(weight * dx + upBlend * ux, weight * dz + upBlend * uz);
    }
    const azimuth = (((azimuthRad * 180) / Math.PI) % 360 + 360) % 360;

    return { azimuth, elevation };
  }

  /**
   * Place the camera at an ABSOLUTE orientation around its current target,
   * supporting the full closed interval `elevation ∈ [-90°, +90°]` with no
   * `MIN_PHI` dead zone.
   */
  setRotation(azimuth: number, elevation: number): void {
    if (!areFiniteNumbers(azimuth, elevation)) return;

    const target = this.state.camera.target;
    const dir = {
      x: this.state.camera.position.x - target.x,
      y: this.state.camera.position.y - target.y,
      z: this.state.camera.position.z - target.z,
    };
    const current = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
    const distance = isUsableDistance(current, 1e-6) ? current : 1;

    if (!areFiniteNumbers(target.x, target.y, target.z)) return;

    this.animator.reset();

    const theta = ((((azimuth % 360) + 360) % 360) * Math.PI) / 180;
    const clampedElev = Math.max(-90, Math.min(90, elevation));

    // Straight down or up (#9501): exactly on the pole with horizontal `up`.
    if (clampedElev === 90 || clampedElev === -90) {
      const sign = clampedElev > 0 ? 1 : -1;
      this.state.camera.position = { x: target.x, y: target.y + sign * distance, z: target.z };
      this.state.camera.up = { x: -sign * Math.sin(theta), y: 0, z: -sign * Math.cos(theta) };
      this.updateMatrices();
      return;
    }

    const elevRad = (clampedElev * Math.PI) / 180;
    const cosElev = Math.cos(elevRad);
    const sinElev = Math.sin(elevRad);
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);

    this.state.camera.position = {
      x: target.x + distance * cosElev * sinTheta,
      y: target.y + distance * sinElev,
      z: target.z + distance * cosElev * cosTheta,
    };
    // Keep exact world Y up across ordinary elevations (|elev| <= 85°), and
    // C¹-smoothly blend into the orthonormal meridian screen-up across (85°, 90°]
    // so `getUp()` has no step discontinuity and never becomes collinear with look.
    const absElev = Math.abs(clampedElev);
    if (absElev <= 85) {
      this.state.camera.up = { x: 0, y: 1, z: 0 };
    } else {
      const s = (absElev - 85) / 5;
      const w = s * s * (3 - 2 * s);
      const ux = w * (-sinElev * sinTheta);
      const uy = (1 - w) + w * cosElev;
      const uz = w * (-sinElev * cosTheta);
      const uLen = Math.hypot(ux, uy, uz) || 1;
      this.state.camera.up = { x: ux / uLen, y: uy / uLen, z: uz / uLen };
    }
    this.updateMatrices();
  }
}
