/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How a colour override and X-Ray compose on one instanced occurrence.
 *
 * The two channels share the instance colour bytes, so whichever wrote last
 * would otherwise win. A deliberate override owns RGB and the fade owns alpha.
 * The X-Ray plan does not ghost a deliberate override (`isDeliberateOverride`,
 * #13209), so once it has run that fade is a user fade (#13179). A ghost-tier
 * override under a fade gives way to the occurrence's own colour.
 *
 * It lives here because several writers apply it: `setInstancedColorOverrides`
 * when the override changes, `setInstancedGhosting` when the fade changes,
 * device recovery, and `addInstancedShard` for occurrences that arrive AFTER an
 * override was recorded (#3890) — a shard can stream in long after the colour
 * was chosen, and nothing re-derives the overlay for it. Copies of a composition
 * rule held together by nothing but proximity is how they drift.
 */

import { isDeliberateOverride } from './overlay-routing.js';

/** An occurrence's original colour at `alpha` (X-Ray fade of an un-overridden occurrence). */
export function originalColorWithAlpha(color: readonly [number, number, number, number], alpha: number): Float32Array {
  return new Float32Array([color[0], color[1], color[2], alpha]);
}

/** The two colour writers an occurrence needs; `Scene` and the device-recovery host both have them. */
export interface OccurrenceColorWriter {
  writeInstanceColor(device: GPUDevice, eid: number, color: readonly [number, number, number, number]): void;
  writeOriginalInstanceColors(device: GPUDevice, eid: number, alpha: number): void;
}

/** Write an occurrence's override under its fade, else its original colour at the fade; nothing when neither is set. */
export function writeOccurrenceColor(
  writer: OccurrenceColorWriter, device: GPUDevice, eid: number,
  override: readonly [number, number, number, number] | undefined, fade: number | undefined,
): void {
  // A faded occurrence drops a ghost-tier colour and shows its own, as the flat path does (#13179).
  if (override && (fade === undefined || isDeliberateOverride(override))) {
    writer.writeInstanceColor(device, eid, fade === undefined ? override : [override[0], override[1], override[2], fade]);
  } else if (fade !== undefined) writer.writeOriginalInstanceColors(device, eid, fade);
}
