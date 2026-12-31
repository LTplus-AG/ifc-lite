/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

export const pack38En = {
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
  'viewportLighting.container.emptyState.lead.returning': 'Choose a file from Recent. For entries marked Locate…, select the original file again.',
  'viewportLighting.container.emptyState.lead.firstVisit': 'Open the sample building, then click a wall to inspect its properties.',
  'viewportLighting.container.emptyState.hostOpens.heading': 'No model open',
  'viewportLighting.container.emptyState.hostOpens.lead': 'Open a model from the page that brought you here.',
  'viewportLighting.container.emptyState.recentFiles.reopen': 'Reopen',
  'viewportLighting.container.emptyState.recentFiles.locate': 'Locate…',
  'viewportLighting.container.emptyState.recentFiles.locateHint': 'Choose the original file again to reopen this model.',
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
  'viewportLighting.container.emptyState.loadDemo.explore': 'Explore sample building',
  'viewportLighting.container.emptyState.loadDemo.failed': 'The demo project could not be loaded. Check your connection and try again.',
  "viewportLighting.container.emptyState.paramSample.title": "Try parametric objects",
  "viewportLighting.container.emptyState.paramSample.select": "Select the handle.",
  "viewportLighting.container.emptyState.paramSample.guide": "In Properties → Parameters, change the lever length from 120 to 150 mm.",
  'viewportLighting.container.emptyState.layersDemo': 'Layers demo',
  "yearOneFilm.title": "Year one",
  "yearOneFilm.soundHint": "Plays with sound.",
  "yearOneFilm.unavailable": "The film couldn’t load. Try again later.",
  "yearOneFilm.intro": "IFClite turns one. Nobody asked for a disco track. We made one anyway.",
  "yearOneFilm.dismiss": "Skip the disco. I have models to open.",
  "yearOneFilm.master": "Watch in 4K (550 MB)",
  "yearOneFilm.captions": "English lyrics",
  "yearOneFilm.note": "Real IFClite footage. The 2009 CAD app is a parody.",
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
  'viewportLighting.sunStudyControls.playback': 'Playback',
  'viewportLighting.sunStudyControls.stepBack': 'Step backward',
  'viewportLighting.sunStudyControls.stepForward': 'Step forward',
  'viewportLighting.sunStudyControls.sweepMode': 'Sweep mode',
  'viewportLighting.sunStudyControls.speed': 'Speed',
  'viewportLighting.sunStudyControls.daylightOnly': 'Daylight only',
  'viewportLighting.sunStudyControls.reset': 'Reset study',
  'viewportLighting.sunStudyControls.clock': 'Clock',
  'viewportLighting.sunStudyControls.siteTime': 'Site time',
  'viewportLighting.sunStudyControls.solarTime': 'Solar time',
  'viewportLighting.sunStudyControls.timeZoneOverride': 'Time zone override (IANA)',
  'viewportLighting.sunStudyControls.applyZone': 'Apply',
  'viewportLighting.sunStudyControls.clearZone': 'Clear',
  'viewportLighting.sunStudyControls.invalidZone': 'Enter a valid IANA time zone, such as Europe/Zurich.',
  'viewportLighting.sunStudyControls.unavailableTime': 'This date or time is unavailable in the selected clock.',
  'viewportLighting.sunStudyControls.scrub': 'Time of day',
  'viewportLighting.sunStudyControls.today': 'Today',
  'viewportLighting.sunStudyControls.now': 'Now',
  'viewportLighting.sunStudyControls.seasonalDates': 'Approximate seasonal dates',
  'viewportLighting.sunStudyControls.marchEquinox': 'March equinox',
  'viewportLighting.sunStudyControls.juneSolstice': 'June solstice',
  'viewportLighting.sunStudyControls.septemberEquinox': 'September equinox',
  'viewportLighting.sunStudyControls.decemberSolstice': 'December solstice',
  'viewportLighting.sunStudyControls.sunEvents': 'Sun events',
  'viewportLighting.sunStudyControls.polarDay': 'Midnight sun',
  'viewportLighting.sunStudyControls.polarNight': 'Polar night',
  'viewportLighting.sunStudyControls.night': 'Sun below the horizon',
  'viewportLighting.mobileToolbar.loadingLabel': 'Loading model…',
  // PresentationPanel (`presentation` bottom panel, formerly BasketPresentationDock)
  'presentationPanel.inBasketCount': '{count} in collection',
  'presentationPanel.viewsCount': { one: '{count} view', other: '{count} views' },
  'presentationPanel.setFromContextTitle': 'Set collection from current context',
  'presentationPanel.addToBasketTitle': 'Add current context to collection',
  'presentationPanel.removeFromBasketTitle': 'Remove current context from collection',
  'presentationPanel.hideActiveBasketTitle': 'Hide active collection',
  'presentationPanel.showActiveBasketTitle': 'Show active collection',
  'presentationPanel.clearActiveBasketTitle': 'Clear active collection',
  'presentationPanel.saveCurrentViewTitle': 'Save current collection as presentation view',
  'presentationPanel.stopPlaybackTitle': 'Stop playback',
  'presentationPanel.playAllTitle': 'Play all saved views (Shift+Click to loop)',
  'presentationPanel.scrollLeftTitle': 'Scroll left',
  'presentationPanel.emptyStripHint':
    'Save collection views here. Click any card to restore both visibility and viewpoint.',
  'presentationPanel.activeBadge': 'Active',
  'presentationPanel.objectsCount': { one: '{count} object', other: '{count} objects' },
  'presentationPanel.transitionSuffix': ' · {duration}s',
  'presentationPanel.renameViewTitle': 'Rename view',
  'presentationPanel.setTransitionTitle': 'Set transition duration',
  'presentationPanel.transitionDurationPrompt': 'Transition duration in seconds (optional). Leave empty for the default smooth transition.',
  'presentationPanel.deleteViewTitle': 'Delete view',
  'presentationPanel.scrollRightTitle': 'Scroll right',
  // DeviationPanel
  'deviationPanel.sectionLabel': 'Deviation (BIM ↔ scan)',
  'deviationPanel.computeButtonTitle':
    'Build spatial index from {count} triangles, then signed-distance every loaded point against the nearest surface',
  'deviationPanel.computingLabel': 'Computing…',
  'deviationPanel.recomputeLabel': 'Recompute',
  'deviationPanel.computeLabel': 'Compute deviation',
  'deviationPanel.exportCsv': 'Export CSV',
  'deviationPanel.exportingCsv': 'Exporting CSV…',
  'deviationPanel.exportCancelledNotice': 'CSV export cancelled.',
  'deviationPanel.resultsChangedError': 'Deviation results changed during export. Compute deviation again.',
  'deviationPanel.statsLine': '{points} pts vs. {triangles} tris in {duration} ms',
  'deviationPanel.rangeSliderTitle':
    'Deviation half-range in millimetres — values past ±this map to the ramp endpoints',
  'deviationPanel.rangeSliderAriaLabel': 'Deviation range half-width',
  'deviationPanel.rampAriaLabel': 'Deviation ramp from negative (blue) to positive (red)',
  'deviationPanel.sliderValueLabel': '±{value}mm',
  'deviationPanel.legendMinLabel': '−{value}mm (inside)',
  'deviationPanel.legendMaxLabel': '+{value}mm (outside)',
  'deviationPanel.switchToDeviationButton': 'Switch colour mode to Deviation',
  'deviationPanel.rendererNotReadyError': 'Renderer not initialised yet.',
  'deviationPanel.positionsChangedError': 'Model positions changed during computation. Compute deviation again.',
  'deviationPanel.noPointsError': 'No points processed — load a point cloud first.',
  'deviationPanel.exportNoPointsNotice': 'No scan points are loaded in the current view. Frame the scan and recompute.',
  'deviationPanel.noMeshError': 'No mesh geometry in the scene — load an IFC first.',
  // ExportChangesReviewDialog
  'exportChangesReviewDialog.title': 'Review changes',
  'exportChangesReviewDialog.kindAttribute': 'Attribute: {name}',
  'exportChangesReviewDialog.kindProperty': 'Property: {set}.{name}',
  'exportChangesReviewDialog.kindQuantity': 'Quantity: {set}.{name}',
  'exportChangesReviewDialog.kindPsetAdded': 'Property set added: {set}',
  'exportChangesReviewDialog.kindPsetDeleted': 'Property set deleted: {set}',
  'exportChangesReviewDialog.kindQsetAdded': 'Quantity set added: {set}',
  'exportChangesReviewDialog.kindQsetDeleted': 'Quantity set deleted: {set}',
  'exportChangesReviewDialog.kindType': 'Entity type',
  'exportChangesReviewDialog.kindEntityAdded': 'Entity created',
  'exportChangesReviewDialog.kindEntityDeleted': 'Entity deleted',
  'exportChangesReviewDialog.entityFallback': 'entity',
  'exportChangesReviewDialog.newEntityLabel': 'New {type} #{id}',
  'exportChangesReviewDialog.entityIdLabel': '#{id}',
  'exportChangesReviewDialog.entityTypeIdLabel': '{type} #{id}',
  'exportChangesReviewDialog.entityTypeIdNameLabel': '{type} #{id} — {name}',
  'exportChangesReviewDialog.noPendingChanges': 'No pending changes to export.',
  'exportChangesReviewDialog.modelsCount': { one: '{count} model', other: '{count} models' },
  'exportChangesReviewDialog.changesSummaryOneFile': {
    one: '{count} change across {models} will be applied to the exported file.',
    other: '{count} changes across {models} will be applied to the exported file.',
  },
  'exportChangesReviewDialog.changesSummaryMultipleFiles': {
    one: '{count} change across {models} will be applied to the exported files.',
    other: '{count} changes across {models} will be applied to the exported files.',
  },
  'exportChangesReviewDialog.emptyStateMessage':
    'Nothing has changed since the last export — there is no overlay to apply.',
  'exportChangesReviewDialog.noneValue': '(none)',
  'exportChangesReviewDialog.deletedValue': '(deleted)',
  'exportChangesReviewDialog.unitemizedNote': {
    one: '+ {count} georeferencing / schedule change (not itemized above)',
    other: '+ {count} georeferencing / schedule changes (not itemized above)',
  },
  'exportChangesReviewDialog.exportingLabel': 'Exporting...',
  'exportChangesReviewDialog.exportButton': 'Export',
  // ScanSectionPanel
  'scanSectionPanel.showScanPointsLabel': 'Show scan points',
  'scanSectionPanel.noPointCloudMessage':
    'No point cloud is loaded. Load a .laz/.las/.e57/.ply/.pcd scan and this layer will show the points within a thin band around the section plane.',
  'scanSectionPanel.bandThicknessLabel': 'Band thickness: {value}',
  'scanSectionPanel.thicknessSliderTitle': 'Points within ± half this thickness of the section plane are shown',
  'scanSectionPanel.dotOpacityLabel': 'Dot opacity: {percent}%',
  'scanSectionPanel.includeInExportLabel': 'Include in SVG export',
  'scanSectionPanel.overlayHiddenMessage':
    'A scan is loaded but the overlay is hidden — enable "Show scan points" above.',
  'scanSectionPanel.showingAllMessage': 'Showing all {total} points in band.',
  'scanSectionPanel.showingPartialMessage': 'Showing {rendered} of {total} points in band (decimated for display).',
  'scanSectionPanel.outlineLabel': 'Vector outline',
  'scanSectionPanel.outlineTitle':
    'Trace closed outlines from every point in the band; drawn as lines and exported to DXF on the SCAN-OUTLINE layer',
  'scanSectionPanel.outlineMaxGapLabel': 'Bridge gaps up to: {value}',
  'scanSectionPanel.outlineMaxGapTitle':
    'Gaps in the scan narrower than this are closed, about one wall thickness; wider openings such as doors stay open',
  'scanSectionPanel.outlineTracingMessage': 'Tracing the outline…',
  'scanSectionPanel.outlineFailedMessage': 'The outline could not be traced. Details are in the browser console.',
  'scanSectionPanel.outlineSummary': {
    one: '{count} outline ring, traced on {cell} cells.',
    other: '{count} outline rings, traced on {cell} cells.',
  },
  'scanSectionPanel.outlineCapHitMessage': 'The scan is too large for the cell budget, so the outline uses coarser cells.',
  // SpaceMousePanel — the Navigation section's own heading comes from
  // `settings.display.spaceMouseTitle` (Settings → Display, #5857), so no
  // header/drag-title strings live here any more.
  'spaceMousePanel.noWebHidMessage':
    'This browser has no WebHID support. Use a Chromium-based browser (Chrome or Edge) to navigate with a 3D mouse.',
  'spaceMousePanel.deviceNameFallback': 'SpaceMouse',
  'spaceMousePanel.disconnectTitle': 'Disconnect the device',
  'spaceMousePanel.disconnectButton': 'Disconnect',
  'spaceMousePanel.connectButton': 'Connect SpaceMouse',
  'spaceMousePanel.sensitivityLabel': 'Sensitivity',
  'spaceMousePanel.resetSensitivityTitle': 'Reset sensitivity',
  'spaceMousePanel.sensitivityValue': '{value}x',
  'spaceMousePanel.guidanceMessage':
    'Slide the cap to pan, push or pull it to zoom, twist and tilt to orbit. The device buttons fit the view. If the 3Dconnexion driver is running it may hold the device; quit it before connecting here.',
  'spaceMousePanel.diagnosticsLabel': 'Diagnostics',
  'spaceMousePanel.layoutLine': 'layout: {value}',
  'spaceMousePanel.layoutDescriptor': 'descriptor ({axes} axes)',
  'spaceMousePanel.layoutBuiltIn': 'built-in fallback',
  'spaceMousePanel.noReportsMessage': 'no reports received yet, move the cap',
  'spaceMousePanel.reportLine': 'report {id}: {count}x {bytes}B [{hex}]',
  'spaceMousePanel.copiedLabel': 'Copied',
  'spaceMousePanel.copyFailedLabel': 'Copy failed, try again',
  'spaceMousePanel.copyDeviceReportLabel': 'Copy device report',
  'spaceMousePanel.reportHintMessage':
    'If motion is wrong or dead for your device, copy this report and paste it into a GitHub issue so the axis layout can be fixed for your model.',
  // The opt-in driver path (#9131).
  'spaceMousePanel.useDriverLabel': 'Use the 3Dconnexion driver',
  'spaceMousePanel.useDriverHint': 'Connect through the running 3DxWare driver instead of WebHID. Speed, axes and navigation mode then come from your 3Dconnexion settings. The 3Dconnexion SDK is loaded only while this is on.',
  'spaceMousePanel.driverConnecting': 'Connecting to the 3Dconnexion driver…',
  'spaceMousePanel.driverConnected': 'Connected through the 3Dconnexion driver',
  'spaceMousePanel.driverUnavailable': 'The 3Dconnexion driver is not reachable, so WebHID stays in use. Check that 3DxWare 10 is running.',
} as const satisfies Record<string, TranslationValue>;
