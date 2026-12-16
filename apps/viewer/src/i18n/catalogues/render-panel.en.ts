/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Render panel (#12386): the switch, status line and settings of the
 * path-traced Render mode. Lazy (#6923): registered by
 * `render-panel.register.ts`, imported by the lazy Render panel and export dialog.
 * The panel's name on the rail is eager (`ribbon.view.render`).
 */
export const renderPanelEn = {
  'renderPanel.live': 'Live',
  'renderPanel.trace': 'Trace',
  'renderPanel.liveReady': 'Live daylight · WebGPU',
  'renderPanel.liveQuality': 'Draft reduces shadow cost. High smooths edges over time. Final adds screen-space reflections.',
  'renderPanel.start': 'Render',
  'renderPanel.stop': 'Stop',
  'renderPanel.close': 'Close the Render panel',

  'renderPanel.status.off': 'Rendering is stopped. Press Render to trace the current view.',
  'renderPanel.status.unavailable': 'Render mode needs the 3D view. Open a model to use it.',
  'renderPanel.status.preparing': 'Preparing the scene…',
  'renderPanel.status.previewing': 'Live preview: refines when you stop moving.',
  'renderPanel.status.rendering': 'Tracing: {samples} of {total} samples',
  'renderPanel.status.denoising': 'Smoothing the image…',
  'renderPanel.status.ready': 'Finished.',
  'renderPanel.status.error': 'Tracing failed.',

  'renderPanel.quality.title': 'Quality',
  'renderPanel.quality.draft': 'Draft',
  'renderPanel.quality.standard': 'Standard',
  'renderPanel.quality.high': 'High',
  'renderPanel.quality.final': 'Final',
  'renderPanel.quality.hint': '{samples} samples per pixel, {bounces} light bounces',

  'renderPanel.look.title': 'Look',
  'renderPanel.look.tone.label': 'Tone mapping',
  'renderPanel.look.tone.agx': 'AgX (natural)',
  'renderPanel.look.tone.aces': 'ACES (filmic)',
  'renderPanel.look.tone.linear': 'Linear (none)',
  'renderPanel.look.exposure': 'Exposure',
  'renderPanel.look.contrast': 'Contrast',
  'renderPanel.look.saturation': 'Saturation',
  'renderPanel.look.vignette': 'Vignette',
  'renderPanel.look.bloom': 'Bloom',
  'renderPanel.look.bloomHint': 'A soft glow around the brightest highlights.',

  'renderPanel.light.title': 'Light',
  'renderPanel.light.environment': 'Environment',
  'renderPanel.light.sky': 'Sky',
  'renderPanel.light.hdri': 'HDRI',
  'renderPanel.light.hdriNone': 'No HDRI loaded',
  'renderPanel.light.hdriUpload': 'Load .hdr…',
  'renderPanel.light.hdriReplace': 'Replace…',
  'renderPanel.light.hdriClear': 'Remove the HDRI',
  'renderPanel.light.hdriTooLarge': 'That HDRI is larger than {size} MB. Choose a smaller file.',
  'renderPanel.light.hdriNotRadiance': 'That file is not a Radiance .hdr image.',
  'renderPanel.light.hdriFailed': 'The HDRI could not be read, so the sky lights the scene instead.',
  'renderPanel.light.intensity': 'Intensity',
  'renderPanel.light.rotation': 'Rotation',
  'renderPanel.light.sun': 'Sun',
  'renderPanel.light.sunLighting': 'From Lighting',
  'renderPanel.light.sunLightingHint': 'Follows the sun set in the Lighting panel, including the sun study.',
  'renderPanel.light.sunManual': 'Manual',
  'renderPanel.light.elevation': 'Elevation',
  'renderPanel.light.azimuth': 'Azimuth',
  'renderPanel.light.sunClamped': 'The sky adjusted the sun elevation to fit its supported range.',

  'renderPanel.scene.title': 'Scene',
  'renderPanel.scene.background.label': 'Background',
  'renderPanel.scene.background.viewer': 'Viewer colour',
  'renderPanel.scene.background.sky': 'Sky',
  'renderPanel.scene.background.transparent': 'Transparent',
  'renderPanel.scene.ground': 'Shadow ground',
  'renderPanel.scene.groundHint': 'An invisible ground under the model that catches its shadows.',

  'renderPanel.camera.title': 'Camera',
  'renderPanel.camera.dof': 'Depth of field',
  'renderPanel.camera.dofHint': 'Blurs what lies in front of and behind the focus distance.',
  'renderPanel.camera.fStop': 'Aperture',
  'renderPanel.camera.focus': 'Focus',
  'renderPanel.camera.focusTarget': 'Orbit target',
  'renderPanel.camera.focusTargetHint': 'Keeps the point the camera orbits around sharp.',
  'renderPanel.camera.focusManual': 'Manual',
  'renderPanel.camera.focusDistance': 'Focus distance (m)',
  'renderPanel.camera.focusPick': 'Pick focus',
  'renderPanel.camera.focusPickHint': 'Click or tap a visible surface to set focus.',
  'renderPanel.camera.focusPickMiss': 'No surface found. Try another point.',
  'renderPanel.camera.focusPickPerspective': 'Switch to perspective to pick focus.',
  'renderPanel.camera.focusPickSelect': 'Switch to Select to pick focus.',
  'renderPanel.camera.focusPickLoading': 'Wait for the model to finish loading to pick focus.',

  'renderPanel.resetValue': 'Reset {setting}',
  'renderPanel.resetAll': 'Reset all settings',
} as const;
