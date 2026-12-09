/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * Shared command labels rendered by the ribbon, palette and mobile surfaces
 * from one registry (#4918 slice 2, #5874):
 * - `export-commands.ts` — `RibbonExportGroup` / command palette / mobile menu
 * - `camera-commands.ts` tooltips and registered View commands — `ViewTab`
 * - panel registry titles — ribbon Analyze / Author / View tabs
 * - `ClassVisibilityMenu` (`ClassVisibilityMenuContent`)
 *
 * The data-only registries carry translation keys rather than calling `t()`
 * themselves. The camera table supplies tooltips; registered View commands
 * supply button names. This follows `sectionConstants.ts`'s `AXIS_INFO`.
 * IFC EXPRESS names and single-letter/number keyboard shortcuts stay literal.
 */
export const sharedCommandsEn = {
  "exportCommands.cityjson.label": "CityJSON",
  "exportCommands.cityjson.menuLabel": "Export CityJSON",
  "exportCommands.cityjson.tooltip": "Export CityJSON / CityJSONSeq",

  'exportCommands.ion.label': 'Cesium ion',
  'exportCommands.ion.menuLabel': 'Upload to Cesium ion',
  'exportCommands.ion.tooltip': 'Upload edited IFC to your Cesium ion account',

  'exportCommands.ifc.label': 'IFC',
  'exportCommands.ifc.menuLabel': 'Export IFC (with changes)',
  'exportCommands.ifc.tooltip': 'Export IFC (with changes)',

  'exportCommands.anonymized.label': 'Anonymized',
  'exportCommands.anonymized.menuLabel': 'Export anonymized subset (selection)',
  'exportCommands.anonymized.tooltip': 'Export selected objects as an anonymized IFC',

  'exportCommands.glb.label': 'GLB',
  'exportCommands.glb.menuLabel': 'Export GLB (3D Model)',
  'exportCommands.glb.tooltip': 'Export GLB (3D model)',

  'exportCommands.kmz.label': 'KMZ',
  'exportCommands.kmz.menuLabel': 'Export KMZ (Google Earth Pro)',
  'exportCommands.kmz.tooltip': 'Export KMZ (Google Earth Pro)',

  'exportCommands.usd.label': 'USD',
  'exportCommands.usd.menuLabel': 'Export USD (OpenUSD)',
  'exportCommands.usd.tooltip': 'Export USD (OpenUSD .usda)',

  'exportCommands.rhino.label': 'Rhino (.3dm)',
  'exportCommands.rhino.menuLabel': 'Export Rhino (.3dm)',
  'exportCommands.rhino.tooltip': 'Export Rhino (.3dm)',

  'exportCommands.energy.label': 'Energy',
  'exportCommands.energy.menuLabel': 'Energy Model (HBJSON / DFJSON)',
  'exportCommands.energy.tooltip': 'Export energy model (HBJSON / DFJSON)',

  'exportCommands.landxmlTerrain.label': 'LandXML (terrain)',
  'exportCommands.landxmlTerrain.menuLabel': 'Export LandXML (terrain)',
  'exportCommands.landxmlTerrain.tooltip': 'Export the selected terrain surface as LandXML',

  'exportCommands.csv.label': 'CSV',
  'exportCommands.csv.menuLabel': 'Export CSV',
  'exportCommands.csv.tooltip': 'Export CSV tables',
  'exportCommands.csv.item.entities': 'Entities',
  'exportCommands.csv.item.properties': 'Properties',
  'exportCommands.csv.item.quantities': 'Quantities',
  'exportCommands.csv.item.spatial': 'Spatial Hierarchy',

  'exportCommands.json.label': 'JSON',
  'exportCommands.json.menuLabel': 'Export JSON (active model)',
  'exportCommands.json.tooltip': 'Export the active model as JSON',

  'exportCommands.screenshot.label': 'Screenshot',
  'exportCommands.screenshot.menuLabel': 'Screenshot',
  'exportCommands.screenshot.tooltip': 'Save viewport as PNG',
  'exportCommands.screenshot.saved': 'Screenshot saved',
  'exportCommands.screenshot.notReady': 'Open the 3D view and wait for it to finish loading, then try again.',
  'exportCommands.screenshot.failed': 'Could not capture the 3D view. Try again after rendering finishes.',

  'exportCommands.pdf.label': 'PDF',
  'exportCommands.pdf.menuLabel': 'Export PDF (to-scale 3D view)',
  'exportCommands.pdf.tooltip': 'Export PDF (to-scale 3D view)',
  'exportCommands.renderStill.label': 'Render image',
  'exportCommands.renderStill.menuLabel': 'Export rendered image (PNG)',
  'exportCommands.renderStill.tooltip': 'Export a path-traced still of the current view as PNG',
  'exportCommands.renderVideo.label': 'Render video',
  'exportCommands.renderVideo.menuLabel': 'Export rendered video (MP4)',
  'exportCommands.renderVideo.tooltip': 'Export a path-traced video of the saved presentation views as MP4',

  'exportCommands.modifiedIfc.label': 'Modified IFC',
  'exportCommands.modifiedIfc.menuLabel': 'Export modified IFC…',
  'exportCommands.modifiedIfc.tooltip': 'Export every model with unexported edits, edits applied',

  // Extension-contributed exporters: the row text is the exporter's own name.
  'exportCommands.extension.exportedToast': 'Exported with {name}',
  'exportCommands.extension.failedToast': '"{name}" failed: {error}',

  'cameraCommands.home.tooltip': 'Home (isometric camera + fit)',
  'cameraCommands.zoomIn.label': 'Zoom in',
  'cameraCommands.zoomIn.tooltip': 'Zoom in',
  'cameraCommands.zoomOut.label': 'Zoom out',
  'cameraCommands.zoomOut.tooltip': 'Zoom out',
  'cameraCommands.fitAll.label': 'Fit all',
  'cameraCommands.fitAll.tooltip': 'Fit all in view',
  'cameraCommands.viewTop.label': 'Top',
  'cameraCommands.viewTop.tooltip': 'Top view',
  'cameraCommands.viewBottom.label': 'Bottom',
  'cameraCommands.viewBottom.tooltip': 'Bottom view',
  'cameraCommands.viewFront.label': 'Front',
  'cameraCommands.viewFront.tooltip': 'Front view',
  'cameraCommands.viewBack.label': 'Back',
  'cameraCommands.viewBack.tooltip': 'Back view',
  'cameraCommands.viewLeft.label': 'Left',
  'cameraCommands.viewLeft.tooltip': 'Left view',
  'cameraCommands.viewRight.label': 'Right',
  'cameraCommands.viewRight.tooltip': 'Right view',
  'cameraCommands.rotateLeft.label': 'Rotate left',
  'cameraCommands.rotateLeft.tooltip': 'Rotate left 90°',
  'cameraCommands.rotateRight.label': 'Rotate right',
  'cameraCommands.rotateRight.tooltip': 'Rotate right 90°',

  'workspacePanels.panel.collab': 'Collaboration room',
  'workspacePanels.panel.layers': 'Layer stack',
  'workspacePanels.panel.presentation': 'Presentation',
  'workspacePanels.bottom.gantt': 'Schedule (Gantt)',
  'workspacePanels.bottom.charts': 'Charts',
  'workspacePanels.bottom.document': 'Document',

  'classVisibility.viewHeading': '3D View',
  'classVisibility.viewModeAriaLabel': '3D view mode',
  'classVisibility.modelMode': 'Model',
  'classVisibility.typesMode': 'Types',
  'classVisibility.heading': 'Visibility',
  'classVisibility.reset': 'Reset',

  'classVisibility.spaces.label': 'Spaces',
  'classVisibility.spaces.description': 'Room volumes (IfcSpace)',
  'classVisibility.spatialZones.label': 'Spatial Zones',
  'classVisibility.spatialZones.description': 'Gross-area volumes (IfcSpatialZone)',
  'classVisibility.openings.label': 'Openings',
  'classVisibility.openings.description': 'Door & window voids',
  'classVisibility.openings.note': 'No effect on 2D plans and sections, which never draw opening elements.',
  'classVisibility.virtualElements.label': 'Virtual Elements',
  'classVisibility.virtualElements.description': 'Non-physical boundaries & clearance volumes',
  'classVisibility.site.label': 'Site',
  'classVisibility.site.description': 'Terrain & context',
  'classVisibility.annotations.label': 'Annotations',
  'classVisibility.annotations.description': 'Text, dimensions, leaders',
  'classVisibility.grids.label': 'Grids',
  'classVisibility.grids.description': 'Structural axes',
  'classVisibility.structuralGlyphs.label': 'Supports & loads',
  'classVisibility.structuralGlyphs.description': 'Structural analysis symbols',
  'classVisibility.structuralGlyphs.maskedHint': 'Hidden in the physical-only structural view',

  'classVisibility.mergeLayers.label': 'Merge multilayer walls',
  'classVisibility.mergeLayers.description': 'Render walls as one solid · on reload',

  'classVisibility.fastGeometry.label': 'Fast geometry',
  'classVisibility.fastGeometry.descriptionFast': 'Skip tiny cuts, auto-detail · on reload',
  'classVisibility.fastGeometry.descriptionExact': 'Exact: full cuts + density · on reload',

  'classVisibility.pinnedDetail.label': 'Detail pinned: {tier}',
  'classVisibility.pinnedDetail.descriptionIgnored': 'Ignored in Exact · manage in Performance settings',
  'classVisibility.pinnedDetail.descriptionOverrides': 'Overrides automatic detail · manage in Performance settings',
  'classVisibility.performanceSettings': 'Performance settings',
} as const satisfies Record<string, TranslationValue>;
