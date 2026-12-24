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
  'unboundedStreaming.partsMissing': 'Parts of the model in this view are missing because the graphics memory has no room for them. Move closer to see more.',
  'unboundedStreaming.schedule.reason': 'Generating a schedule from this model is not available in read-only streaming mode',
  'unboundedStreaming.schedule.importReason': 'Importing a schedule is not available in read-only streaming mode, because it could not be saved into the file',
  'unboundedStreaming.schedule.title': 'Schedule not read',
  'unboundedStreaming.schedule.message': 'The viewer does not read schedules from files in read-only streaming mode, which it uses for large files. This file may contain {task} records that are not shown here. Generating a schedule from this model is switched off for the same reason. Importing one is switched off too, because it could not be saved into the file.',
  'unboundedStreaming.error.webgpu': 'Streaming large IFC models needs the WebGPU 3D view, which is not available in this browser. The model was not opened.',
  'unboundedStreaming.error.rendererUnavailable': 'The WebGPU 3D view could not start, so this large IFC model could not be streamed. The model was not opened.',
  'unboundedStreaming.error.storageUnsupported': 'This browser cannot store the working files that streaming a large IFC model needs. Open the file in a normal window of a current Chrome, Edge, Firefox or Safari. The model was not opened.',
  'unboundedStreaming.error.storageCheckFailed': 'The browser storage could not be checked, so this large IFC model could not be prepared. Try again, or open the file in a normal window of a current Chrome, Edge, Firefox or Safari. The model was not opened.',
  'unboundedStreaming.error.storageTooSmall': 'Streaming this large IFC model needs {needed} of browser storage, but this site can only use {available}. Free up disk space, or use a normal window instead of a private one, then try again. The model was not opened.',
  'unboundedStreaming.error.storageLost': 'The browser can no longer read the working files of this large IFC model, so the model cannot be shown completely. This can happen when the disk is nearly full or the site data is cleared. Load the file again.',
  'unboundedStreaming.error.storageFull': 'The browser storage is full, so this large IFC model could not be prepared. Free up disk space, then load the file again.',
  'unboundedStreaming.error.lengthUnit': 'The length unit of this large IFC model cannot be used, because one of its conversion factors is missing, zero, negative or too large. The size of the model is therefore unknown. Correct the unit in the authoring software and export the file again. The model was not opened.',
  'unboundedStreaming.error.alreadyOpen': 'This large IFC file is already open in this browser, in this tab or in another one. Close it there first, then load the file again.',
  'unboundedStreaming.fallback.webgpu': 'The viewer normally streams an IFC file this large, which needs far less memory. That takes the WebGPU 3D view, which is not available right now, so the whole file is loaded.',
  'unboundedStreaming.fallback.storage': 'The viewer normally streams an IFC file this large, which needs far less memory. That takes browser storage, which cannot be used right now, so the whole file is loaded.',
  'unboundedStreaming.fallback.space': 'The viewer normally streams an IFC file this large, which needs far less memory. That takes {needed} of browser storage, but this site can only use {available}, so the whole file is loaded.',
  'unboundedStreaming.fallback.alreadyOpen': 'The viewer normally streams an IFC file this large, which needs far less memory. This file is already open in this tab or in another one, and only one of them can stream it, so the whole file is loaded.',
  'unboundedStreaming.frame.indexing': 'Zooming to elements works once the whole file has been indexed',
  'unboundedStreaming.frame.locating': 'Looking for the selection in the file…',
  'unboundedStreaming.frame.noGeometry': 'The selection has no geometry of its own, so there is nothing to zoom to',
  'unboundedStreaming.frame.incomplete': 'Not every selected element could be measured, so some may be outside the view',
  'unboundedStreaming.frame.failed': 'Could not find where the selection is in the model',
  'unboundedStreaming.frame.ended': 'This model can no longer be read. Load the file again to zoom to elements',
  'unboundedStreaming.unshown.heading': 'The model may not be shown completely',
  'unboundedStreaming.unshown.uncertain': 'Some objects may be missing because this file refers to data that it does not contain.',
  'unboundedStreaming.unshown.undrawable': {
    one: 'So far, {countDisplay} object of this file could not be drawn: its data is unreadable or its shape is too detailed.',
    other: 'So far, {countDisplay} objects of this file could not be drawn: their data is unreadable or their shape is too detailed.',
  },
  'unboundedStreaming.unshown.unplaced': {
    one: 'The position of {countDisplay} object is not known yet, so it is not shown. Move the view to continue the search.',
    other: 'The position of {countDisplay} objects is not known yet, so they are not shown. Move the view to continue the search.',
  },
} as const;
