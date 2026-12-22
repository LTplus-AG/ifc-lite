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
  'unboundedStreaming.error.webgpu': 'Streaming large IFC models needs the WebGPU 3D view, which is not available in this browser. The model was not opened.',
  'unboundedStreaming.error.rendererUnavailable': 'The WebGPU 3D view could not start, so this large IFC model could not be streamed. The model was not opened.',
  'unboundedStreaming.uncutParts': {
    one: '{countDisplay} part is shown without the openings of the element it belongs to, because cutting them would take too long.',
    other: '{countDisplay} parts are shown without the openings of the elements they belong to, because cutting them would take too long.',
  },
} as const;
