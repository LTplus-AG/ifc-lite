/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { errorReportEn } from './catalogues/error-report.en';
import { newIfcEn } from './catalogues/new-ifc.en';
import type { DeferredEnglishCatalogues } from './deferred-english-catalogues';
import type { LazyTranslationKey } from './lazy-catalogues';
import { spaceEnvelopeEn } from './catalogues/space-envelope.en';
import { flowStartupEn } from './catalogues/flow-startup.en';
import { analysisPanelEn } from './catalogues/analysis-panel.en';
import { resultViewEn } from './catalogues/result-view.en';
import { activityTrayEn } from './catalogues/activity-tray.en';
import type { reviewWorkspaceEn } from './catalogues/review-workspace.en';
import { panelNoModelEn } from './catalogues/panel-no-model.en';
import { annotationsEn } from './catalogues/annotations.en';
import { anonymizedExportEn } from './catalogues/anonymized-export.en';
import { changeSetsEn } from './catalogues/change-sets.en';
import { ionUploadEn } from './catalogues/ion-upload.en';
import { cesiumGeoEn } from './catalogues/cesium-geo.en';
import { chatEn } from './catalogues/chat.en';
import { assistantSourcesEn } from './catalogues/assistant-sources.en';
import { assistantPackChecksEn } from './catalogues/assistant-pack-checks.en';
import { assistantPackCoordinationEn } from './catalogues/assistant-pack-coordination.en';
import { assistantPackSiteEn } from './catalogues/assistant-pack-site.en';
import { assistantPackTablesEn } from './catalogues/assistant-pack-tables.en';
import { assistantPackMeasureEn } from './catalogues/assistant-pack-measure.en';
import { assistantPackAutomationEn } from './catalogues/assistant-pack-automation.en';
import { workspaceMigrationEn } from './catalogues/workspace-migration.en';
import { flowAssistantEn } from './catalogues/flow-assistant.en';
import type { TranslationValue } from './types';
import type { semanticAssistEn } from './catalogues/semantic-assist.en';
import type { landXmlGeorefAssumptionsEn } from './catalogues/landxml-georef-assumptions.en';
import type { ifcFederationAssumptionsEn } from './catalogues/ifc-federation-assumptions.en';
import type { renderPanelEn } from './catalogues/render-panel.en';
import { commandPaletteEn } from './catalogues/command-palette.en';
import { commandsEn } from './catalogues/commands.en';
import { exportDialogEn } from './catalogues/export-dialog.en';
import { extensionsFlavorsEn } from './catalogues/extensions-flavors.en';
import { geometryExportDialogsEn } from './catalogues/geometry-export-dialogs.en';
import { filterOperatorsEn } from './catalogues/filter-operators.en';
import { documentEn } from './catalogues/document.en';
import { hierarchyEn } from './catalogues/hierarchy.en';
import { flowPanelEn } from './catalogues/flow-panel.en';
import { keyboardShortcutsEn } from './catalogues/keyboard-shortcuts.en';
import { settingsEn } from './catalogues/settings.en';
import { landXmlEn } from './catalogues/landxml.en';
import { terrainImageryEn } from './catalogues/terrain-imagery.en';
import { siteContextEn } from './catalogues/site-context.en';
import { floodCheckEn } from './catalogues/flood-check.en';
import { propertyEditorEn } from './catalogues/property-editor.en';
import { measureEn } from './catalogues/measure.en';
import { mutationPermissionEn } from './catalogues/mutation-permission.en';
import { mergeLayersBannerEn } from './catalogues/merge-layers-banner.en';
import { miscPanelsBEn } from './catalogues/misc-panels-b.en';
import { miscPanelsAEn } from './catalogues/misc-panels-a.en';
import { propertiesEn } from './catalogues/properties.en';
import { gaussianCaptureEn } from './catalogues/gaussian-capture.en';
import { georeferencingEn } from './catalogues/georeferencing.en';
import { propertiesPanelEn } from './catalogues/properties-panel.en';
import { attributeEditorEn } from './catalogues/attribute-editor.en';
import { propertiesSelectionEn } from './catalogues/properties-selection.en';
import { sweptDiskInspectionEn } from './catalogues/swept-disk-inspection.en';
import { extrusionInspectionEn } from './catalogues/extrusion-inspection.en';
import { relationshipCardEn } from './catalogues/relationship-card.en';
import { ribbonToolbarEn } from './catalogues/ribbon-toolbar.en';
import { sectionToolEn } from './catalogues/section-tool.en';
import { sectionPlanesEn } from './catalogues/section-planes.en';
import { sheetsPdfEn } from './catalogues/sheets-pdf.en';
import { searchModalEn } from './catalogues/search-modal.en';
import { visibilityReasonsEn } from './catalogues/visibility-reasons.en';
import { sharedCommandsEn } from './catalogues/shared-commands.en';
import { shellChromeEn } from './catalogues/shell-chrome.en';
import { toursEn } from './catalogues/tours.en';
import { viewerShellEn } from './catalogues/viewer-shell.en';
import { viewportLightingEn } from './catalogues/viewport-lighting.en';
import { splitToolEn } from './catalogues/split-tool.en';
import { modelingCommandEn } from './catalogues/modeling-command.en';
import { modelWorkspaceEn } from './catalogues/model-workspace.en';
import { roomToolEn } from './catalogues/room-tool.en';
import { curtainGridEn } from './catalogues/curtain-grid.en';
import { copyArrayEn } from './catalogues/copy-array.en';
import { moveRotateEn } from './catalogues/move-rotate.en';
import { modelInspectorEn } from './catalogues/model-inspector.en';
import { hostedPlaceEn } from './catalogues/hosted-place.en';
import { stairRailingEn } from './catalogues/stair-railing.en';
import { profileSectionEn } from './catalogues/profile-section.en';
import { planHandlesEn } from './catalogues/plan-handles.en';
import { multiSplitEn } from './catalogues/multi-split.en';
import { pushPullAlignEn } from './catalogues/push-pull-align.en';
import { trimExtendEn } from './catalogues/trim-extend.en';
import { remeshEn } from './catalogues/remesh.en';
import { storeyContextEn } from './catalogues/storey-context.en';
import { storeyManagerEn } from './catalogues/storey-manager.en';
import { webgpuTroubleshootingEn } from './catalogues/webgpu-troubleshooting.en';
import { zonesPanelEn } from './catalogues/zones-panel.en';

/** English is assembled from feature catalogues so no locale becomes a monolith. */
export const en = {
  ...newIfcEn,
  ...errorReportEn,
  ...analysisPanelEn,
  ...resultViewEn,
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
  ...panelNoModelEn,
  ...annotationsEn,
  ...anonymizedExportEn,
  ...exportDialogEn,
  ...cesiumGeoEn,
  ...ionUploadEn,
  ...mergeLayersBannerEn,
  ...sectionToolEn,
  ...sectionPlanesEn,
  ...ribbonToolbarEn,
  ...relationshipCardEn,
  ...propertyEditorEn,
  ...sharedCommandsEn,
  ...commandPaletteEn,
  ...commandsEn,
  ...filterOperatorsEn,
  ...changeSetsEn,
  ...toursEn,
  ...viewerShellEn,
  ...shellChromeEn,
  ...measureEn,
  ...mutationPermissionEn,
  ...splitToolEn,
  ...modelingCommandEn,
  ...modelWorkspaceEn,
  ...roomToolEn,
  ...curtainGridEn,
  ...copyArrayEn,
  ...moveRotateEn,
  ...modelInspectorEn,
  ...hostedPlaceEn,
  ...stairRailingEn,
  ...profileSectionEn,
  ...planHandlesEn,
  ...multiSplitEn,
  ...pushPullAlignEn,
  ...trimExtendEn,
  ...remeshEn,
  ...storeyContextEn,
  ...storeyManagerEn,
  ...documentEn,
  ...keyboardShortcutsEn,
  ...settingsEn,
  ...hierarchyEn,
  ...propertiesEn,
  ...gaussianCaptureEn,
  ...georeferencingEn,
  ...propertiesPanelEn,
  ...attributeEditorEn,
  ...propertiesSelectionEn,
  ...sweptDiskInspectionEn,
  ...extrusionInspectionEn,
  ...landXmlEn,
  ...terrainImageryEn,
  ...siteContextEn,
  ...floodCheckEn,
  ...extensionsFlavorsEn,
  ...flowStartupEn,
  ...flowPanelEn,
  ...chatEn,
  ...assistantSourcesEn,
  ...assistantPackChecksEn,
  ...assistantPackCoordinationEn,
  ...assistantPackSiteEn,
  ...assistantPackTablesEn,
  ...assistantPackMeasureEn,
  ...assistantPackAutomationEn,
  ...workspaceMigrationEn,
  ...flowAssistantEn,
  ...searchModalEn,
  ...visibilityReasonsEn,
  ...webgpuTroubleshootingEn,
  ...zonesPanelEn,
  ...geometryExportDialogsEn,
  ...miscPanelsBEn,
  ...viewportLightingEn,
  ...miscPanelsAEn,
  ...sheetsPdfEn,
  ...spaceEnvelopeEn,
} as const;

/** Strings that load with the panels that use them (see `registerEnglish`); their keys are typed here, their text is not in the eager bundle. */
type LazyEnglish = typeof semanticAssistEn & typeof landXmlGeorefAssumptionsEn & typeof ifcFederationAssumptionsEn & typeof renderPanelEn;
export type TranslationKey = keyof typeof en | keyof DeferredEnglishCatalogues | keyof LazyEnglish | LazyTranslationKey | keyof typeof reviewWorkspaceEn;
/** The live English catalogue: `en` plus whatever lazy catalogues have registered. */
export const englishCatalogue: Partial<Record<TranslationKey, TranslationValue>> = en;
