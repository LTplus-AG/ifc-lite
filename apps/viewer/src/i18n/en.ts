/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DeferredEnglishCatalogues } from './deferred-english-catalogues';
import type { LazyTranslationKey } from './lazy-catalogues';
import { spaceEnvelopeEn } from './catalogues/space-envelope.en';
import { flowStartupEn } from './catalogues/flow-startup.en';
import { analysisPanelEn } from './catalogues/analysis-panel.en';
import { activityTrayEn } from './catalogues/activity-tray.en';
import type { reviewWorkspaceEn } from './catalogues/review-workspace.en';
import { panelNoModelEn } from './catalogues/panel-no-model.en';
import { annotationsEn } from './catalogues/annotations.en';
import { cesiumGeoEn } from './catalogues/cesium-geo.en';
import { workspaceMigrationEn } from './catalogues/workspace-migration.en';
import type { TranslationValue } from './types';
import type { semanticAssistEn } from './catalogues/semantic-assist.en';
import type { landXmlGeorefAssumptionsEn } from './catalogues/landxml-georef-assumptions.en';
import type { ifcFederationAssumptionsEn } from './catalogues/ifc-federation-assumptions.en';
import type { renderPanelEn } from './catalogues/render-panel.en';
import { commandPaletteEn } from './catalogues/command-palette.en';
import { commandsEn } from './catalogues/commands.en';
import { filterOperatorsEn } from './catalogues/filter-operators.en';
import { hierarchyEn } from './catalogues/hierarchy.en';
import { settingsEn } from './catalogues/settings.en';
import { landXmlEn } from './catalogues/landxml.en';
import { measureEn } from './catalogues/measure.en';
import { mutationPermissionEn } from './catalogues/mutation-permission.en';
import { mergeLayersBannerEn } from './catalogues/merge-layers-banner.en';
import { miscPanelsBEn } from './catalogues/misc-panels-b.en';
import { miscPanelsAEn } from './catalogues/misc-panels-a.en';
import { propertiesEn } from './catalogues/properties.en';
import { gaussianCaptureEn } from './catalogues/gaussian-capture.en';
import { propertiesPanelEn } from './catalogues/properties-panel.en';
import { attributeEditorEn } from './catalogues/attribute-editor.en';
import { propertiesSelectionEn } from './catalogues/properties-selection.en';
import { relationshipCardEn } from './catalogues/relationship-card.en';
import { ribbonToolbarEn } from './catalogues/ribbon-toolbar.en';
import { sectionToolEn } from './catalogues/section-tool.en';
import { sectionPlanesEn } from './catalogues/section-planes.en';
import { searchModalEn } from './catalogues/search-modal.en';
import { visibilityReasonsEn } from './catalogues/visibility-reasons.en';
import { sharedCommandsEn } from './catalogues/shared-commands.en';
import { shellChromeEn } from './catalogues/shell-chrome.en';
import { toursEn } from './catalogues/tours.en';
import { viewerShellEn } from './catalogues/viewer-shell.en';
import { viewportLightingEn } from './catalogues/viewport-lighting.en';
import { splitToolEn } from './catalogues/split-tool.en';
import { modelWorkspaceEn } from './catalogues/model-workspace.en';
import { roomToolEn } from './catalogues/room-tool.en';
import { curtainGridEn } from './catalogues/curtain-grid.en';
import { copyArrayEn } from './catalogues/copy-array.en';
import { moveRotateEn } from './catalogues/move-rotate.en';
import { hostedPlaceEn } from './catalogues/hosted-place.en';
import { stairRailingEn } from './catalogues/stair-railing.en';
import { multiSplitEn } from './catalogues/multi-split.en';
import { pushPullAlignEn } from './catalogues/push-pull-align.en';
import { trimExtendEn } from './catalogues/trim-extend.en';
import { remeshEn } from './catalogues/remesh.en';
import { storeyContextEn } from './catalogues/storey-context.en';
import { storeyManagerEn } from './catalogues/storey-manager.en';
import { webgpuTroubleshootingEn } from './catalogues/webgpu-troubleshooting.en';

/** English is assembled from feature catalogues so no locale becomes a monolith. */
export const en = {
  ...analysisPanelEn,
  ...activityTrayEn,
  // Panel titles & shell strings for lazily registered feature catalogues.
  'reviewWorkspace.title': 'Review',
  'extensionsPanels.widgetErrorBoundary.crashed': '{label} crashed while rendering',
  'appearance.panelView.heading': 'Appearance',
  'sources.sourcesPanel.title': 'Cloud storage',
  'sources.sourceEntityList.loading': 'Loading…',
  'lists.panel.title': 'Lists',
  'bcf.panel.title': 'BCF Topics',
  'validationPanel.title': 'Data validation',
  'clashPanel.title': 'Clash detection',
  'idsPanel.specifications': { one: '{countDisplay} specification', other: '{countDisplay} specifications' },
  'comparePanel.panel.title': 'Compare models',
  'idsStudio.title': 'IDS Studio',
  'repositionPanel.staleBadge.title':
    'Model positions changed. These points remain at their old workspace coordinates; re-measure to validate.',
  'repositionPanel.staleBadge.label': 'Stale',
  'repositionPanel.cancelAriaLabel': 'Cancel repositioning',
  'chartComparison.missing': 'Saved comparison unavailable in this browser. Choose another saved comparison; the latest run is not substituted.',
  'chartComparison.recorded': 'Saved comparison: {name}. Recorded report rows; 3D selection and snapshots are unavailable.',
  'section2d.heading': 'Drawing',
  'assistant.suggestAuthoring': 'Prepare a model authoring proposal for review: ',
  'bulkPropertyEditor.title': 'Bulk Property Editor',
  'compareAnalysis.reconcile.savedTitle': 'Saved runs',
  'assistantArtifacts.suggestList': 'Build a list of walls with their area and fire rating',
  'assistantArtifacts.suggestChart': 'Chart element counts by IFC class',
  'assistant.suggestIdsDraft': 'Draft IDS specifications for review: ',
  'assistant.suggestReportOutline': 'Outline a validation report with live result tables',
  'assistant.suggestRulesDraft': 'Draft information rules (uniqueness, counts, comparisons) for review: ',
  'lensPanel.title': 'Lens',
  'drawingUnderlay.dxf.explicitUnitsRequired': '"{name}" has no known DXF unit declaration. Choose its units, then import it again.',
  'semantic.title': 'Linked records',
  'dataConnector.dialogTitle': 'Import External Data',
  'sceneActions.suggestShowClashes': 'Show me the elements of the most severe clashes',
  'sceneActions.suggestShowFailing': 'Show me the failing elements',
  'sceneActions.suggestShowChanged': 'Colour the changed elements by change type',
  'scriptPanel.header.defaultTitle': 'Script Editor',
  'assistant.suggestValidationCorrections': 'Prepare corrections for the failing requirements',
  'layoutPresets.paletteLabel': 'Layout presets…',
  'influx.title': 'InfluxDB 2',
  'properties.structural.heading': 'Structural Analysis',
  'costPanel.title': 'Cost',
  'placementPanel.title': 'Placement',
  'changesPanel.title': 'Changes',
  'properties.georef.coordinateOperationReadOnlyNotice': 'Georeferenced by an IFC4X3 IfcRigidOperation or IfcWellKnownText CRS definition. This view is read-only.',
  'extensionsFlavors.extensionsPanel.heading': 'Extensions',
  'extensionsFlavors.flavorIndicator.activeAriaLabel': 'Active profile: {name}. Click to manage profiles.',
  'extensionsFlavors.flavorIndicator.inactiveAriaLabel': 'No active profile. Click to manage profiles.',
  'extensionsFlavors.flavorIndicator.activeTitle':
    'Profiles bundle your extensions, lenses, queries, and overlay.\nActive: {name}\nClick to switch / export / import / merge.',
  'extensionsFlavors.flavorIndicator.activeTitleWithDescription':
    'Profiles bundle your extensions, lenses, queries, and overlay.\nActive: {name}\n{description}\nClick to switch / export / import / merge.',
  'extensionsFlavors.flavorIndicator.inactiveTitle':
    'Profiles bundle your extensions, lenses, and settings.\nClick to manage.',
  'extensionsFlavors.flavorIndicator.defaultLabel': 'Default',
  'extensionsFlavors.flavorIndicator.defaultDescription':
    'Baseline profile — no extensions, no overrides.',
  'assistant.title': 'Assistant',
  'assistant.explain': 'Discuss with AI',
  'assistant.evidence': 'Inspect evidence sent to the model',
  'zonesPanel.header.title': 'Location zones',
  'zonesPanel.volumeBreakdown.inheritedUnavailable': 'Inherited type quantities are unavailable ({reason}).',
  'zonesPanel.volumeBreakdown.quantityUnitsUnavailable': 'Current quantity units are unavailable ({reason}).',
  'flowPanel.title': 'Flow',
  'flowPanel.status.restored': 'restored',
  'flowAssistant.preflightRunningWorkflow': 'A workflow is running; wait or cancel it first',
  'zonesPanel.writeBack.emitZonesLabel': 'Write zones to IFC',
  'zonesPanel.writeBack.emitZonesTitle': 'Emit the zones themselves as IfcSpatialZone entities, each referencing the elements it contains',
  'modelingCommand.closeAria': 'Leave the command',
  'modelingCommand.slab.mode': 'Outline',
  'modelingCommand.slab.polygon': 'Polygon',
  'properties.georef.degUnit': 'deg',
  'properties.georef.reloadModels': 'Reload models',
  'modelInspector.panel.title': 'Model inspector',
  'modelInspector.layers.title': 'Material layers',
  'changeSets.panel.title': 'Change sets',
  'changeSets.rail.label': 'Change sets',
  'changeSets.rail.active': 'Active: {name}',
  'changeSets.rail.none': 'No active change set',
  'resultView.actions': 'Result actions',
  'siteContext.ribbon.label': 'Site context',
  'siteContext.ribbon.tooltip': 'Terrain, parcel and neighbouring buildings from swisstopo around a georeferenced Swiss model',
  'siteContext.palette.label': 'Load site context',
  'floodCheck.palette.label': 'Surface runoff check',
  'floodCheck.ribbon.label': 'Runoff',
  'floodCheck.ribbon.tooltip': 'Screen doors, windows and openings near the ground against the federal overland flow map',
  'keyboardShortcuts.header.title': 'Info',
  'keyboardShortcuts.tabs.about': 'About',
  'keyboardShortcuts.tabs.whatsNew': "What's New",
  'keyboardShortcuts.tabs.shortcuts': 'Shortcuts',
  'keyboardShortcuts.privacy.banner': 'Local model viewing runs on your device.',
  'ionUpload.noModel': 'Load a STEP IFC model to upload. IFCX and LandXML are not supported.',
  ...panelNoModelEn,
  ...annotationsEn,
  ...cesiumGeoEn,
  ...mergeLayersBannerEn,
  ...sectionToolEn,
  ...sectionPlanesEn,
  ...ribbonToolbarEn,
  ...relationshipCardEn,
  ...sharedCommandsEn,
  ...commandPaletteEn,
  ...commandsEn,
  ...filterOperatorsEn,
  ...toursEn,
  ...viewerShellEn,
  ...shellChromeEn,
  ...measureEn,
  ...mutationPermissionEn,
  ...splitToolEn,
  ...modelWorkspaceEn,
  ...roomToolEn,
  ...curtainGridEn,
  ...copyArrayEn,
  ...moveRotateEn,
  ...hostedPlaceEn,
  ...stairRailingEn,
  ...multiSplitEn,
  ...pushPullAlignEn,
  ...trimExtendEn,
  ...remeshEn,
  ...storeyContextEn,
  ...storeyManagerEn,
  ...settingsEn,
  ...hierarchyEn,
  ...propertiesEn,
  ...gaussianCaptureEn,
  ...propertiesPanelEn,
  ...attributeEditorEn,
  ...propertiesSelectionEn,
  ...landXmlEn,
  ...flowStartupEn,
  ...workspaceMigrationEn,
  ...searchModalEn,
  ...visibilityReasonsEn,
  ...webgpuTroubleshootingEn,
  ...miscPanelsBEn,
  ...viewportLightingEn,
  ...miscPanelsAEn,
  ...spaceEnvelopeEn,
} as const;

/** Strings that load with the panels that use them (see `registerEnglish`); their keys are typed here, their text is not in the eager bundle. */
type LazyEnglish = typeof semanticAssistEn & typeof landXmlGeorefAssumptionsEn & typeof ifcFederationAssumptionsEn & typeof renderPanelEn;
export type TranslationKey = keyof typeof en | keyof DeferredEnglishCatalogues | keyof LazyEnglish | LazyTranslationKey | keyof typeof reviewWorkspaceEn;
/** The live English catalogue: `en` plus whatever lazy catalogues have registered. */
export const englishCatalogue: Partial<Record<TranslationKey, TranslationValue>> = en;
