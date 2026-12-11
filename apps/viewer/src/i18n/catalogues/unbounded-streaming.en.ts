/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English UI strings for read-only unbounded local IFC streaming (#13165). */
export const unboundedStreamingEn = {
  'mutationPermission.unboundedReadOnly': 'This model is open in read-only streaming mode and cannot be edited',
  'unboundedStreaming.readOnlyReason': 'Unavailable while a large model is open in read-only streaming mode',
  'unboundedStreaming.federationRefused': 'Adding federated models is unavailable in read-only streaming mode',
  'unboundedStreaming.chip.label': 'Streaming · Read-only',
  'unboundedStreaming.chip.labelWithSize': 'Streaming ({size}) · Read-only',
  'unboundedStreaming.chip.title': 'Large local IFC streaming mode (bounded RAM/VRAM). Editing, model export, clash detection, measurement snapping, and federation are disabled.',
  'unboundedStreaming.chip.aria': 'Read-only large-file streaming mode',
  'unboundedStreaming.chip.ariaWithSize': 'Read-only large-file streaming mode ({size})',
} as const;
