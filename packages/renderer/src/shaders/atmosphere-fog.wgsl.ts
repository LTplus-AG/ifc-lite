/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Subtle distance-based atmospheric horizon fog for sky-enabled views.
 * Blends far geometry smoothly toward the linear sky horizon radiance so
 * terrain borders dissolve into the horizon instead of reading as hard edges.
 * When `fogDensity <= 0` (sky disabled, the default), this is a no-op.
 */
export const atmosphereFogWgsl = `
        fn applyAtmosphereFog(
          color: vec3<f32>,
          eyePos: vec3<f32>,
          fogColor: vec3<f32>,
          fogDensity: f32,
          exposure: f32,
        ) -> vec3<f32> {
          if (fogDensity <= 0.0) { return color; }
          let fogDist = max(length(eyePos) - 200.0, 0.0);
          let fogFactor = clamp((1.0 - exp(-fogDist * fogDensity)) * 0.72, 0.0, 0.72);
          return mix(color, fogColor * exposure, fogFactor);
        }
`;
