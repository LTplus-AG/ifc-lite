/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * English catalogues loaded lazily with their owning feature chunk rather than
 * bundled into `en.ts` at startup.
 *
 * Imported at runtime ONLY by `catalogue-problems.ts` (which `locale-activation.ts`
 * dynamically imports only when activating a non-English locale, and unit tests
 * import directly) so English boot never downloads or parses these strings.
 * `en.ts` references this module via `import type` only to keep `TranslationKey`
 * complete.
 */

import { aiReportsEn } from './catalogues/ai-reports.en';
import { alignmentSectionEn } from './catalogues/alignment-section.en';
import { appearanceAssignmentListEn } from './catalogues/appearance-assignment-list.en';
import { appearanceAssignmentMembersEn } from './catalogues/appearance-assignment-members.en';
import { appearancePanelEn } from './catalogues/appearance-panel.en';
import { appearancePickersEn } from './catalogues/appearance-pickers.en';
import { appearanceWorkflowsEn } from './catalogues/appearance-workflows.en';
import { assistantArtifactsEn } from './catalogues/assistant-artifacts.en';
import { assistantReuseEn } from './catalogues/assistant-reuse.en';
import { assistantUsageEn } from './catalogues/assistant-usage.en';
import { assistantWorkbenchEn } from './catalogues/assistant-workbench.en';
import { automationEditorEn } from './catalogues/automation-editor.en';
import { bcfDraftsEn } from './catalogues/bcf-drafts.en';
import { bcfEn } from './catalogues/bcf.en';
import { bulkPropertyEditorEn } from './catalogues/bulk-property-editor.en';
import { capturedArtifactsEn } from './catalogues/captured-artifacts.en';
import { changesPanelEn } from './catalogues/changes-panel.en';
import { chartsEn } from './catalogues/charts.en';
import { chatByokEn } from './catalogues/chat-byok.en';
import { checkAuthoringEn } from './catalogues/check-authoring.en';
import { clashGroupApplyEn } from './catalogues/clash-group-apply.en';
import { clashGroupsEn } from './catalogues/clash-groups.en';
import { clashPanelEn } from './catalogues/clash-panel.en';
import { clashQualityEn } from './catalogues/clash-quality.en';
import { clashToolsEn } from './catalogues/clash-tools.en';
import { compareAnalysisEn } from './catalogues/compare-analysis.en';
import { compareKeyPropertyEn } from './catalogues/compare-key-property.en';
import { comparePanelEn } from './catalogues/compare-panel.en';
import { costPanelEn } from './catalogues/cost-panel.en';
import { costReviewEn } from './catalogues/cost-review.en';
import { customGroupingEn } from './catalogues/custom-grouping.en';
import { dataConnectorEn } from './catalogues/data-connector.en';
import { deviationStatsEn } from './catalogues/deviation-stats.en';
import { documentMenuEn } from './catalogues/document-menu.en';
import { drawingUnderlayEn } from './catalogues/drawing-underlay.en';
import { extensionsPanelsEn } from './catalogues/extensions-panels.en';
import { filterGroupsEn } from './catalogues/filter-groups.en';
import { ganttWorkCalendarEn } from './catalogues/gantt-work-calendar.en';
import { groupReviewEn } from './catalogues/group-review.en';
import { idsAgentEn } from './catalogues/ids-agent.en';
import { idsPanelEn } from './catalogues/ids-panel.en';
import { idsStudioEn } from './catalogues/ids-studio.en';
import { influxEn } from './catalogues/influx.en';
import { landXmlTerrainExportEn } from './catalogues/landxml-terrain-export.en';
import { layersPanelEn } from './catalogues/layers-panel.en';
import { lensPanelEn } from './catalogues/lens-panel.en';
import { listsEn } from './catalogues/lists.en';
import { manualValidationEn } from './catalogues/manual-validation.en';
import { mcpEn } from './catalogues/mcp.en';
import { mcpPlaygroundEn } from './catalogues/mcp-playground.en';
import { modelAuthoringEn } from './catalogues/model-authoring.en';
import { modelChangesEn } from './catalogues/model-changes.en';
import { placementPanelEn } from './catalogues/placement-panel.en';
import { repositionPanelEn } from './catalogues/reposition-panel.en';
import { rhinoExportEn } from './catalogues/rhino-export.en';
import { roomLayoutEn } from './catalogues/room-layout.en';
import { roomReviewEn } from './catalogues/room-review.en';
import { scanToBimEn } from './catalogues/scan-to-bim.en';
import { sceneActionsEn } from './catalogues/scene-actions.en';
import { scheduleEn } from './catalogues/schedule.en';
import { scriptPanelEn } from './catalogues/script-panel.en';
import { searchFiltersEn } from './catalogues/search-filters.en';
import { section2dEn } from './catalogues/section-2d.en';
import { semanticEn } from './catalogues/semantic.en';
import { semanticIdentityEn } from './catalogues/semantic-identity.en';
import { semanticResultsEn } from './catalogues/semantic-results.en';
import { sourcesEn } from './catalogues/sources.en';
import { structuralPropertiesEn } from './catalogues/structural-properties.en';
import { structuralReviewEn } from './catalogues/structural-review.en';
import { tableCorrectionsEn } from './catalogues/table-corrections.en';
import { validationEditorEn } from './catalogues/validation-editor.en';
import { validationPanelEn } from './catalogues/validation-panel.en';
import { zoneEmissionEn } from './catalogues/zone-emission.en';

import { documentEn } from './catalogues/document.en';
import { georeferencingEn } from './catalogues/georeferencing.en';
import { extensionsFlavorsEn } from './catalogues/extensions-flavors.en';
import { chatEn } from './catalogues/chat.en';
import { zonesPanelEn } from './catalogues/zones-panel.en';
import { geometryExportDialogsEn } from './catalogues/geometry-export-dialogs.en';
import { sheetsPdfEn } from './catalogues/sheets-pdf.en';
import { propertyEditorEn } from './catalogues/property-editor.en';
import { errorReportEn } from './catalogues/error-report.en';
import { exportDialogEn } from './catalogues/export-dialog.en';
import { flowPanelEn } from './catalogues/flow-panel.en';
import { anonymizedExportEn } from './catalogues/anonymized-export.en';
import { flowAssistantEn } from './catalogues/flow-assistant.en';
import { modelInspectorEn } from './catalogues/model-inspector.en';
import { modelingCommandEn } from './catalogues/modeling-command.en';
import { assistantSourcesEn } from './catalogues/assistant-sources.en';
import { assistantPackChecksEn } from './catalogues/assistant-pack-checks.en';
import { assistantPackCoordinationEn } from './catalogues/assistant-pack-coordination.en';
import { assistantPackSiteEn } from './catalogues/assistant-pack-site.en';
import { assistantPackTablesEn } from './catalogues/assistant-pack-tables.en';
import { assistantPackMeasureEn } from './catalogues/assistant-pack-measure.en';
import { assistantPackAutomationEn } from './catalogues/assistant-pack-automation.en';
import { extrusionInspectionEn } from './catalogues/extrusion-inspection.en';
import { sweptDiskInspectionEn } from './catalogues/swept-disk-inspection.en';
import { terrainImageryEn } from './catalogues/terrain-imagery.en';
import { newIfcEn } from './catalogues/new-ifc.en';
import { profileSectionEn } from './catalogues/profile-section.en';
import { planHandlesEn } from './catalogues/plan-handles.en';
import { changeSetsEn } from './catalogues/change-sets.en';
import { resultViewEn } from './catalogues/result-view.en';
import { siteContextEn } from './catalogues/site-context.en';
import { floodCheckEn } from './catalogues/flood-check.en';
import { keyboardShortcutsEn } from './catalogues/keyboard-shortcuts.en';
import { ionUploadEn } from './catalogues/ion-upload.en';
import { propertiesEn } from './catalogues/properties.en';
import { miscPanelsAEn } from './catalogues/misc-panels-a.en';
import { hierarchyEn } from './catalogues/hierarchy.en';
import { storeyManagerEn } from './catalogues/storey-manager.en';
import { cesiumGeoEn } from './catalogues/cesium-geo.en';
import { propertiesPanelEn } from './catalogues/properties-panel.en';
import { workspaceMigrationEn } from './catalogues/workspace-migration.en';
import { stairRailingEn } from './catalogues/stair-railing.en';
import { annotationsEn } from './catalogues/annotations.en';
import { hostedPlaceEn } from './catalogues/hosted-place.en';
import { propertiesSelectionEn } from './catalogues/properties-selection.en';
import { analysisPanelEn } from './catalogues/analysis-panel.en';
import { filterOperatorsEn } from './catalogues/filter-operators.en';
import { storeyContextEn } from './catalogues/storey-context.en';
import { attributeEditorEn } from './catalogues/attribute-editor.en';
import { relationshipCardEn } from './catalogues/relationship-card.en';

export const deferredEnglishCatalogues = {
  ...aiReportsEn,
  ...alignmentSectionEn,
  ...appearanceAssignmentListEn,
  ...appearanceAssignmentMembersEn,
  ...appearancePanelEn,
  ...appearancePickersEn,
  ...appearanceWorkflowsEn,
  ...assistantArtifactsEn,
  ...assistantReuseEn,
  ...assistantUsageEn,
  ...assistantWorkbenchEn,
  ...automationEditorEn,
  ...bcfDraftsEn,
  ...bcfEn,
  ...bulkPropertyEditorEn,
  ...capturedArtifactsEn,
  ...changesPanelEn,
  ...chartsEn,
  ...chatByokEn,
  ...checkAuthoringEn,
  ...clashGroupApplyEn,
  ...clashGroupsEn,
  ...clashPanelEn,
  ...clashQualityEn,
  ...clashToolsEn,
  ...compareAnalysisEn,
  ...compareKeyPropertyEn,
  ...comparePanelEn,
  ...costPanelEn,
  ...costReviewEn,
  ...customGroupingEn,
  ...dataConnectorEn,
  ...deviationStatsEn,
  ...documentMenuEn,
  ...drawingUnderlayEn,
  ...extensionsPanelsEn,
  ...filterGroupsEn,
  ...ganttWorkCalendarEn,
  ...groupReviewEn,
  ...idsAgentEn,
  ...idsPanelEn,
  ...idsStudioEn,
  ...influxEn,
  ...landXmlTerrainExportEn,
  ...layersPanelEn,
  ...lensPanelEn,
  ...listsEn,
  ...manualValidationEn,
  ...mcpEn,
  ...mcpPlaygroundEn,
  ...modelAuthoringEn,
  ...modelChangesEn,
  ...placementPanelEn,
  ...repositionPanelEn,
  ...rhinoExportEn,
  ...roomLayoutEn,
  ...roomReviewEn,
  ...scanToBimEn,
  ...sceneActionsEn,
  ...scheduleEn,
  ...scriptPanelEn,
  ...searchFiltersEn,
  ...section2dEn,
  ...semanticEn,
  ...semanticIdentityEn,
  ...semanticResultsEn,
  ...sourcesEn,
  ...structuralPropertiesEn,
  ...structuralReviewEn,
  ...tableCorrectionsEn,
  ...validationEditorEn,
  ...validationPanelEn,
  ...zoneEmissionEn,
  ...documentEn,
  ...georeferencingEn,
  ...extensionsFlavorsEn,
  ...chatEn,
  ...zonesPanelEn,
  ...geometryExportDialogsEn,
  ...sheetsPdfEn,
  ...propertyEditorEn,
  ...errorReportEn,
  ...exportDialogEn,
  ...flowPanelEn,
  ...anonymizedExportEn,
  ...flowAssistantEn,
  ...modelInspectorEn,
  ...modelingCommandEn,
  ...assistantSourcesEn,
  ...assistantPackChecksEn,
  ...assistantPackCoordinationEn,
  ...assistantPackSiteEn,
  ...assistantPackTablesEn,
  ...assistantPackMeasureEn,
  ...assistantPackAutomationEn,
  ...extrusionInspectionEn,
  ...sweptDiskInspectionEn,
  ...terrainImageryEn,
  ...newIfcEn,
  ...profileSectionEn,
  ...planHandlesEn,
  ...changeSetsEn,
  ...resultViewEn,
  ...siteContextEn,
  ...floodCheckEn,
  ...keyboardShortcutsEn,
  ...ionUploadEn,
  ...propertiesEn,
  ...miscPanelsAEn,
  ...hierarchyEn,
  ...storeyManagerEn,
  ...cesiumGeoEn,
  ...propertiesPanelEn,
  ...workspaceMigrationEn,
  ...stairRailingEn,
  ...annotationsEn,
  ...hostedPlaceEn,
  ...propertiesSelectionEn,
  ...analysisPanelEn,
  ...filterOperatorsEn,
  ...storeyContextEn,
  ...attributeEditorEn,
  ...relationshipCardEn,
} as const;

export type DeferredEnglishCatalogues = typeof deferredEnglishCatalogues;
