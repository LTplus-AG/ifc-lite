/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Overlay tokens shared by the measurement overlays (#5490): finished
 * measurements are passive ink; the live drag, polyline, snap and pending
 * marks are the one accent; point fills are the halo so they read against
 * the model in every theme.
 */

import { overlayColor } from '@/lib/viewport-ui/overlay-theme';

export const INK = overlayColor('overlay-ink');
export const ACCENT = overlayColor('overlay-accent');
export const HALO = overlayColor('overlay-halo');
