/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Neutral HDR swatches and their display-encoded 8-bit
 * references, shared by the CPU tone-map test and the GPU resolve e2e spec so
 * both pin the same numbers (#13207).
 */

/** Linear swatch values; two are brighter than SDR white. */
export const RESOLVE_SWATCH_LINEAR = [0.03125, 0.25, 2, 8] as const;
/** The same values as IEEE half floats, for an `rgba16float` upload. */
export const RESOLVE_SWATCH_HALF = [0x2800, 0x3400, 0x4000, 0x4800] as const;

/** Expected sRGB bytes per swatch, independently evaluated at 0 EV and +1 EV. */
export const RESOLVE_SWATCH_REFERENCE: Record<'none' | 'aces' | 'agx', readonly (readonly number[])[]> = {
  none: [[49, 137, 251, 254], [71, 188, 253, 255]],
  aces: [[40, 165, 245, 255], [71, 206, 252, 255]],
  agx: [[52, 143, 224, 248], [79, 174, 239, 254]],
};
