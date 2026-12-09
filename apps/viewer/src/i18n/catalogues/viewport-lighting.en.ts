/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The 3D-viewport-chrome + sun/lighting catalogue (#4918 viewport/lighting
 * slice, `viewportLighting.*`) covers seven files: `ViewportContainer.tsx`
 * (the empty/welcome state, its WebGPU-unavailable banner, and the
 * "Add Model" drop overlay), `ViewportOverlays.tsx` (the mobile touch-nav
 * cluster and the per-model basepoint toggle), `Viewport.tsx`'s own
 * render-failure fallback, `FlySpeedIndicator.tsx`'s fly-mode HUD,
 * `ShadowControls.tsx` and `SunTimeControls.tsx` (the Environment panel's
 * shadow and manual time-of-day sub-panels), and `EnvironmentPanel.tsx` itself
 * (environment/base-map pickers, the sun study's date/time/sweep controls
 * and its readout grid). `CONTEXT_SOURCES`/`SWEEP_MODES` moved their
 * `label`/`hint` strings to `labelKey`/`hintKey` fields, the same
 * data-table-plus-`labelKey` pattern `sectionConstants.ts`'s `AXIS_INFO`
 * and this sweep's other select-option tables use, so a locale switch
 * retranslates the Environment panel's dropdowns too, even though the gate
 * below does not itself see through an object literal's own fields.
 * `ShadowControls.tsx`'s `resolutionLabel` takes the same non-hook
 * `t: typeof resolve = resolve` default parameter `bulk-property-value.ts`
 * already uses, since it is a plain formatting function, not a component.
 * Model/entity content — a selected storey's own NAME, a model's own
 * displayed name — remains runtime data and stays out of the catalogue;
 * only the surrounding chrome, hints, and counted/toggled messages are
 * translated here.
 */
export const viewportLightingEn = {
  "viewportLighting.container.loadErrorCard.sourceTooLarge": "This IFC file exceeds the size the in-browser engine can load. Each source must be smaller than {limit}. Export smaller files or use the native CLI/server.",
  // ── ViewportContainer.tsx — empty/welcome state ──────────────────────
  'viewportLighting.container.emptyState.dropOverlay.title': 'Drop File to Load',
  'viewportLighting.container.emptyState.webgpuBanner.heading': 'WebGPU Not Available',
  'viewportLighting.container.emptyState.webgpuBanner.checkBrowserSupport': 'Check Browser Support',
  'viewportLighting.container.emptyState.webgpuBanner.supportedBrowsers':
    'Chrome 113+ / Edge 113+ / Firefox 141+ / Safari 26+',
  'viewportLighting.container.emptyState.webgpuBanner.hideTroubleshooting': 'Hide Troubleshooting',
  'viewportLighting.container.emptyState.webgpuBanner.showTroubleshooting': 'Show Troubleshooting',
  'viewportLighting.container.emptyState.heading': 'Open a model',
  'viewportLighting.container.emptyState.lead.returning': 'Pick a file from your computer, or continue where you left off.',
  'viewportLighting.container.emptyState.lead.firstVisit': 'Pick a file from your computer, or start from one of the samples below.',
  'viewportLighting.container.emptyState.hostOpens.heading': 'No model open',
  'viewportLighting.container.emptyState.hostOpens.lead': 'Open a model from the page that brought you here.',
  'viewportLighting.container.emptyState.recentFiles.reopen': 'Reopen',
  'viewportLighting.container.emptyState.recentFiles.locate': 'Locate…',
  'viewportLighting.container.emptyState.recentFiles.locateHint': 'Too large to keep in this browser. Choose the file again to open it.',
  'viewportLighting.container.emptyState.noModel.heading': 'No model handy?',
  'viewportLighting.container.emptyState.noModel.demoHint': 'A small sample building',
  'viewportLighting.container.emptyState.noModel.layersHint': 'Stack .ifcx layers',
  'viewportLighting.container.emptyState.noModel.llmHint': 'Connect an agent via MCP',
  'viewportLighting.container.emptyState.scene.layerOf': 'Layer {index} of {count} · {file}',
  'viewportLighting.container.emptyState.scene.metres': '{value} m',
  'viewportLighting.container.emptyState.openButton.checking': 'Checking WebGPU...',
  'viewportLighting.container.emptyState.openButton.open': 'Open model file',
  'viewportLighting.container.emptyState.openButton.required': 'WebGPU Required',
  'viewportLighting.container.emptyState.dragDropHint': 'Or drop files anywhere in the viewport:',
  // Family names for the format list under the hint; the extensions come
  // from `DROP_FORMAT_GROUPS` in services/supported-model-files.ts.
  'viewportLighting.container.emptyState.formats.ifc': 'IFC',
  'viewportLighting.container.emptyState.formats.gltf': 'glTF',
  'viewportLighting.container.emptyState.formats.rhino': 'Rhino',
  'viewportLighting.container.emptyState.formats.pointClouds': 'Point clouds',
  'viewportLighting.container.emptyState.formats.terrain': 'Terrain',
  'viewportLighting.container.emptyState.formats.underlays': 'Underlays',
  'viewportLighting.container.emptyState.formats.splats': 'Splats',
  'viewportLighting.container.emptyState.startBlank': 'Start blank',
  'viewportLighting.container.emptyState.openFromCloud': 'Open from cloud storage',
  'viewportLighting.container.emptyState.driveWithLlm': 'Drive with any LLM',
  'viewportLighting.container.emptyState.recentFiles.heading': 'Recent',
  // Privacy footnote (#5119): the visible line itself is the shared
  // `keyboardShortcuts.privacy.banner` key; this is only the tooltip on the
  // click-through to the About tab where the WASM/F12 detail lives.
  'viewportLighting.container.emptyState.privacyDetailsHint': 'How your data stays on your device',
  // The demo-kit sample (#5840), loaded through the same `loadFile` as any
  // user file. Listed under "No model handy?", after the user's own file.
  'viewportLighting.container.emptyState.loadDemo.button': 'Demo project',
  'viewportLighting.container.emptyState.loadDemo.failed': 'The demo project could not be loaded. Check your connection and try again.',
  'viewportLighting.container.emptyState.layersDemo': 'Layers demo',
  'viewportLighting.container.emptyState.footer.discoverPrompt': 'New here?',
  'viewportLighting.container.emptyState.footer.discoverLink': 'ifclite.dev →',
  'viewportLighting.container.emptyState.footer.shortcutsLabel': 'Shortcuts',
  // ── ViewportContainer.tsx — loaded-model "Add Model" drop overlay ────

  // ── ViewportLoadErrorCard.tsx — one load-error card for every load
  // path: the picker, drop, ?model= autoload and federated adds (#5851) ──
  'viewportLighting.container.loadErrorCard.invalidInput': 'This file is invalid or is not in the expected format. Check the file type, or export a new copy and open it again.',
  'viewportLighting.container.loadErrorCard.title': 'Could not load the model',
  'viewportLighting.container.loadErrorCard.retry': 'Retry',
  'viewportLighting.container.loadErrorCard.dismiss': 'Dismiss',
  'viewportLighting.container.loadErrorCard.webgpuChecking': 'WebGPU support is still being checked. Try opening the model again in a moment.',
  'viewportLighting.container.loadErrorCard.webgpuUnsupported':
    "This browser can't run the WebGPU renderer this viewer needs. Try a recent Chrome, Edge, Firefox or Safari — see the browser-support link at the top of the viewer.",
  'viewportLighting.container.loadErrorCard.wasmSimdUnsupported':
    "This browser can't run the WebAssembly SIMD instructions the geometry engine needs. Update it, or try a recent Chrome, Edge, Firefox or Safari. Some security settings and older processors also turn SIMD off.",
  'viewportLighting.container.modelUrlAutoload.malformedUrl': 'The linked model address is not a valid URL.',
  'viewportLighting.container.processedModelAutoload.malformedLink': 'The model link is incomplete or damaged.',
  'viewportLighting.container.processedModel.noProperties': 'The server sent this model\'s geometry but not its properties yet, so it cannot join the federation. Try again shortly.',
  'viewportLighting.container.processedModel.noServer': 'No processing server is configured for this viewer, so processed models cannot be opened.',
  'viewportLighting.container.processedModel.unreachable': 'The configured processing server cannot be reached from this page.',
  'viewportLighting.container.processedModel.unsupported': 'Could not initialize the Parquet decoder needed to open this processed model.',
  'viewportLighting.container.processedModel.notStored': 'This model is not available on the server (yet).',
  'viewportLighting.container.processedModel.forbidden': 'You have no access to this model.',
  'viewportLighting.container.processedModel.busy': 'The processing server is busy. Try again in a moment.',
  'viewportLighting.container.processedModel.serverError': 'The processing server failed to send this model. Try again.',
  'viewportLighting.container.processedModel.refused': 'The processing server refused this model ({status}).',
  'viewportLighting.container.processedModel.network': 'The processed model could not be loaded from the server. Check the connection and try again.',
  'viewportLighting.container.processedModel.unknown': 'The processed model could not be opened, and no cause was reported. Try again.',
  'viewportLighting.container.modelUrlAutoload.crossOrigin':
    "The linked model is hosted on a different site, so it was not loaded for your safety.",
  'viewportLighting.container.modelUrlAutoload.fetchFailed': 'The linked model could not be downloaded: {reason}',
  'viewportLighting.container.dropOverlay.addModelTitle': 'Add Model to Scene',
  'viewportLighting.container.dropOverlay.addModelSubtitle': {
    one: 'Drop to federate with {count} existing model',
    other: 'Drop to federate with {count} existing models',
  },

  // ── ViewportOverlays.tsx — mobile touch-nav cluster ──────────────────
  'viewportLighting.overlays.mobileNav.homeAria': 'Home view',
  'viewportLighting.overlays.mobileNav.homeTooltip': 'Home (H)',
  'viewportLighting.overlays.mobileNav.zoomInAria': 'Zoom in',
  'viewportLighting.overlays.mobileNav.zoomOutAria': 'Zoom out',
  // ── ViewCube.tsx — face, edge and corner buttons ─────────────────────
  'viewportLighting.viewCube.zoneAria': 'View from {faces}',
  'viewportLighting.viewCube.face.front': 'front',
  'viewportLighting.viewCube.face.back': 'back',
  'viewportLighting.viewCube.face.top': 'top',
  'viewportLighting.viewCube.face.bottom': 'bottom',
  'viewportLighting.viewCube.face.right': 'right',
  'viewportLighting.viewCube.face.left': 'left',
  // ── ViewportOverlays.tsx — selected-storey count (the storeys' own
  // NAMEs are model content and are never routed through this key) ────
  'viewportLighting.overlays.storeyCount': { one: '{count} storey', other: '{count} storeys' },
  // ── ViewportOverlays.tsx — per-model basepoint toggle ────────────────
  'viewportLighting.overlays.basepointToggle.hide': 'Hide model basepoints',
  'viewportLighting.overlays.basepointToggle.showAria': 'Show model basepoints',
  'viewportLighting.overlays.basepointToggle.showTooltip': 'Show model basepoints (IFC 0,0,0)',

  // ── Viewport.tsx — renderer init failure fallback ────────────────────
  'viewportLighting.viewport.renderFailed.title': '3D Rendering Failed',
  'viewportLighting.viewport.renderFailed.browserHint':
    'Try using Chrome 113+, Edge 113+, or Safari 26+ with WebGPU support.',

  // ── FlySpeedIndicator.tsx — fly-mode speed HUD ───────────────────────
  'viewportLighting.flySpeed.label': 'Fly speed {level}/{total}',
  'viewportLighting.walk.walking': 'Walking',
  'viewportLighting.walk.crouching': 'Crouching',
  'viewportLighting.walk.floating': 'Floating · collision off',
  'viewportLighting.walk.hint': 'Shift run · Space jump · Z/C crouch · G collision',
  'viewportLighting.walk.floatHint': 'Space/Shift up · Z/C down · G collision',
  'viewportLighting.walk.pickStart': 'Click where to start walking',

  // ── ShadowControls.tsx — Environment panel's shadow sub-panel ──────────
  'viewportLighting.shadowControls.title': 'Cast shadows',
  'viewportLighting.shadowControls.toggleAria': 'Toggle sun cast shadows',
  'viewportLighting.shadowControls.softnessLabel': 'Softness',
  'viewportLighting.shadowControls.softnessResetTitle':
    "Reset shadow softness — the sun's angular size (degrees). Larger = softer, blurrier shadow edges (crisp ~0.53° clear sky). It does NOT move the sun; use Time of day for that.",
  'viewportLighting.shadowControls.qualityLabel': 'Shadow quality',
  'viewportLighting.shadowControls.qualityAria': 'Shadow map resolution',
  'viewportLighting.shadowControls.qualityTitle':
    "Shadow-map resolution — Auto picks from the device's texture limit; higher is sharper but costs more GPU",
  'viewportLighting.shadowControls.resolution.auto': 'Auto (device)',
  'viewportLighting.shadowControls.resolution.low': 'Low ({resolution}px)',
  'viewportLighting.shadowControls.resolution.medium': 'Medium ({resolution}px)',
  'viewportLighting.shadowControls.resolution.high': 'High ({resolution}px)',

  // ── SunTimeControls.tsx — Environment panel's manual time-of-day sub-panel
  'viewportLighting.sunTimeControls.title': 'Time of day',
  'viewportLighting.sunTimeControls.toggleAria': 'Toggle manual time-of-day sun',
  'viewportLighting.sunTimeControls.sunTimeLabel': 'Sun time',
  'viewportLighting.sunTimeControls.resetTitle': 'Reset to early afternoon',
  'viewportLighting.sunTimeControls.overriddenHint': 'Overridden by the georeferenced sun study.',

  // ── EnvironmentPanel.tsx — header (#5506: docked side panel, was the
  // floating SunSkyPanel.tsx) ──────────────────────────────────────────
  'viewportLighting.sunSkyPanel.header.title': 'Environment',
  'viewportLighting.sunSkyPanel.header.closeTitle': 'Close Environment panel',
  // ── EnvironmentPanel.tsx — world-context (Cesium) environment ─────────
  'viewportLighting.sunSkyPanel.cesium.groundXray': "Ground X-ray",
  'viewportLighting.sunSkyPanel.cesium.groundOpacity': "Ground opacity",
  'viewportLighting.sunSkyPanel.cesium.groundXrayUnavailable': "Ground X-ray is available with OpenStreetMap or a custom XYZ basemap.",
  'viewportLighting.sunSkyPanel.cesium.skyToggleLabel': 'Sky',
  'viewportLighting.sunSkyPanel.cesium.skyToggleTitle':
    'Sky, sun disc and haze in the world context — also drives lighting',
  'viewportLighting.sunSkyPanel.cesium.lightingHint': 'Lighting follows the sun & atmosphere',
  'viewportLighting.sunSkyPanel.cesium.baseMapLabel': 'Base map',
  'viewportLighting.sunSkyPanel.cesium.baseMapAria': 'World context base map',
  'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.label': 'OSM Map',
  'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.hint':
    'Plain OpenStreetMap tiles — a simple flat base map',
  'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label': 'OSM Buildings',
  'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.hint':
    'Extruded footprints over the satellite base map',
  'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.label': 'Photorealistic',
  'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.hint':
    'Google 3D Tiles — textured real-world context',
  'viewportLighting.sunSkyPanel.cesium.contextSources.custom.label': 'Custom (XYZ)',
  'viewportLighting.sunSkyPanel.cesium.contextSources.custom.hint': 'Your own XYZ/TMS tile URL template',
  'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.label': 'Custom (3D Tiles)',
  'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.hint':
    'Your own 3D Tiles tileset URL (1.0 or 1.1)',
  // ── EnvironmentPanel.tsx — standalone (WebGPU) environment ────────────────
  'viewportLighting.sunSkyPanel.standalone.environmentLabel': 'Environment',
  'viewportLighting.sunSkyPanel.standalone.environmentAria': 'Environment preset',
  'viewportLighting.sunSkyPanel.standalone.noSkySuffix': ' (no sky)',
  // ── EnvironmentPanel.tsx — sun study ───────────────────────────────────────
  'viewportLighting.sunSkyPanel.sunStudy.title': 'Sun study',
  'viewportLighting.sunSkyPanel.sunStudy.on': 'On',
  'viewportLighting.sunSkyPanel.sunStudy.off': 'Off',
  'viewportLighting.sunSkyPanel.sunStudy.dateLabel': 'Date',
  'viewportLighting.sunSkyPanel.sunStudy.dateAria': 'Sun study date',
  'viewportLighting.sunSkyPanel.sunStudy.pauseAria': 'Pause sweep',
  'viewportLighting.sunSkyPanel.sunStudy.playAria': 'Play sweep',
  'viewportLighting.sunSkyPanel.sunStudy.timeLabel': 'Time',
  'viewportLighting.sunSkyPanel.sunStudy.enableWorldContextHint':
    'The sun lights the model directly; for the sun-path dome and real cast shadows, click to enable the 3D world context.',
  'viewportLighting.sunSkyPanel.sunStudy.noSiteWarning':
    "Site location unavailable — the model's projected CRS could not be resolved, so the real sun position can't be computed.",
  // Sweep-mode select
  'viewportLighting.sunSkyPanel.sunStudy.sweepModes.day.label': 'Day',
  'viewportLighting.sunSkyPanel.sunStudy.sweepModes.day.hint': 'Sweep the time of day',
  'viewportLighting.sunSkyPanel.sunStudy.sweepModes.year.label': 'Year',
  'viewportLighting.sunSkyPanel.sunStudy.sweepModes.year.hint': 'Sweep the date across the year',
  // Timezone toggle — `{offset}` is a formatted `UTC±H.h` string built by the
  // component, not translated text (same as an interpolated `Error.message`
  // elsewhere in this sweep).
  'viewportLighting.sunSkyPanel.sunStudy.timezone.utc': 'UTC',
  'viewportLighting.sunSkyPanel.sunStudy.timezone.site': 'Site',
  'viewportLighting.sunSkyPanel.sunStudy.timezone.siteWithOffset': 'Site ({offset})',
  'viewportLighting.sunSkyPanel.sunStudy.timezoneToggleTitle':
    'Toggle UTC / local solar time (from site longitude)',
  // World-context extras
  'viewportLighting.sunSkyPanel.sunStudy.domeToggle': 'Dome',
  'viewportLighting.sunSkyPanel.sunStudy.shadowsToggle': 'Shadows',
  // Readout grid labels — the values themselves stay numeric/formatted, not
  // translated (azimuth/altitude degrees, lat/long, times).
  'viewportLighting.sunSkyPanel.sunStudy.readout.azimuth': 'Azimuth',
  'viewportLighting.sunSkyPanel.sunStudy.readout.altitude': 'Altitude',
  'viewportLighting.sunSkyPanel.sunStudy.readout.sunrise': 'Sunrise',
  'viewportLighting.sunSkyPanel.sunStudy.readout.sunset': 'Sunset',
  'viewportLighting.sunSkyPanel.sunStudy.readout.noon': 'Noon',
  'viewportLighting.sunSkyPanel.sunStudy.readout.site': 'Site',
  'viewportLighting.mobileToolbar.loadingLabel': 'Loading model…',
} as const satisfies Record<string, TranslationValue>;
