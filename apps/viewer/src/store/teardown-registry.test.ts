/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { teardownOwnedKeys } from './teardown.js';
import { viewerTeardownRegistry } from './teardown-registry.js';
import { modelRemovedScope } from './teardown-scope.js';
import { viewerTeardown } from './teardown-registry.js';
import type { TeardownState } from './teardown.js';
import { UI_DEFAULTS } from './constants.js';
import type { FederatedModel } from './types.js';
import { TEARDOWN_EXEMPTIONS } from './teardown-exemptions.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Every key a session reset actually WRITES, measured by running the registry.
 *
 * This is the list that matters. `owns` is a declaration; this is the emission,
 * and the two are equal only by hand. Deleting a line from a teardown BODY
 * while leaving its key in `owns` compiles clean (`Partial<Pick<...>>` does not
 * require the key), passes an owns-only pin, and silently stops clearing that
 * field on every file swap.
 */
const PINNED_SESSION_RESET_KEYS: readonly string[] = [
  'groundXrayEnabled', 'groundOpacity', // Discussion #12466 World context session preferences
  'serverPropertiesRuns', // #9538 model-owned optional property polling
  'appearanceReferenceEntry', // #6615 unopened section requests cannot outlive their live model session
  'siteContextAbort', 'siteContextCategories', 'siteContextError', 'siteContextRunModelId', 'siteContextModels', 'siteContextProgress', 'siteContextRequest', 'siteContextStats', 'siteContextVisualStyle', 'siteStreetscapePlan', 'siteStreetscapeError', 'swissContextChoice', 'worldwideContextChoice', // site context: the fetch, its context models, and visual style reset with the session
  'siteRoadsVisible', 'siteTerrainRoads', 'siteTreesVisible', 'siteTerrainTrees', // #14522 roads on the terrain: what is drawn belongs to the loaded terrain
  'floodCheck', 'floodColoursShown', // flood check: the screening result belongs to the session's checked model
  'lcaOverrides', 'lcaOverridesBySource', 'lcaColoursShown', // #13356 LCA: overrides name the assessed models' materials
  'workspaceMode', 'session', // #6232 authoring session: it names one model and storey
  'documentPanelVisible', // #4594 documents: templates survive, the panel closes
  'flowPanelVisible', 'flowLastRun', 'flowLastError', 'flowLastRunWindow', // #5167 flow: graphs survive, the last run holds handles of the outgoing model
  'flowArtifacts', 'flowProgress', 'flowRunWarnings', // #6612 transient run evidence names the outgoing model inputs
  'chartPanelVisible', 'chartSelectionRevision', 'chartSlice', 'chartSliceSource', 'chartSliceBuckets', 'chartVisibilityOwned', 'chartVisibilityRevision', // #3944 charts: the slice is renderer ids of the outgoing model; the claim is on a shared channel
  'modelTagAssignments', 'modelTagView', // #4215 model tags: assignments and the Models-section view die with the federation, definitions survive
  'appearanceReferences', 'referenceUndo', 'referenceRedo', 'referenceRevision', 'selectedAppearanceReferenceId', // #4308 drawing workspace lifecycle
  'modelPlacement', 'repositionNudge', 'repositionOpen', 'placementStaleMeasurements', // #4226 workspace placement lifecycle
  'activeBasketViewId', 'activeChangeSetId', 'activeLensId', 'activeListId', 'activeModelId',
  'activePresetId',
  'activeSheet', 'activeStorey', 'activeTool', 'activeTopicId', 'activeViewpointId',
  'activeWorkScheduleId', 'animationEnabled', 'annotation2DActiveTool',
  'annotation2DCursorPos', 'basketVisibilityOwned', 'basketPresentationVisible', 'basketViews', 'bcfError',
  'bcfLoading', 'bcfPanelVisible', 'cameraRotation', 'cesiumAvailable', 'cesiumEnabled',
  'cesiumGlbLoaded', 'cesiumGlobePlacementStatus', 'cesiumEllipsoidalModelIds', 'cesiumHeightsAreEllipsoidal', 'cesiumPlacementDraft',
  'cesiumPlacementDraftModelId', 'cesiumPlacementEditMode', 'cesiumSourceModelId',
  'cesiumTerrainClipY', 'cesiumTerrainHeight', 'cesiumTerrainSaveHeight', 'cesiumTerrainSource', 'changeSets',
  'chatAbortController', 'chatError', 'chatStatus', 'chatStreamingContent', 'classFilter',
  'cloudAnnotation2DPoints', 'cloudAnnotations2D', 'compareAcceptedIdentity', 'compareError', 'compareKeyProperty', 'compareRejectedClaims', 'compareResult', // #4955/#4989 reviewed identity and its authored-key scheme name the outgoing files' entities
  'compareReconciliation', 'compareRunCaptures', // #6921 captured runs name the outgoing federation's model ids
  'compareRunning', 'compareSelectedKey', 'contactShadingIntensity', 'contactShadingQuality',
  'contactShadingRadius', 'contextMenu', 'customOverrideRules', 'dirtyModels', 'discoveredLensData', 'draft',
  'drawing2D', 'drawing2DDisplayOptions', 'drawing2DError', 'drawing2DPanelVisible', 'drawing2DPlane',
  'drawing2DPhase', 'drawing2DProgress', 'drawing2DStatus', 'drawing2DSvgContent',
  'editEnabled', 'editingZone', 'error',
  'expandedTaskGlobalIds', 'ganttPanelVisible', 'generateScheduleDialogOpen',
  'elementOpacity', // #13179 viewer-only opacity is keyed by the outgoing models' global ids
  'colorPresentationRevision', 'geometryProgress', 'geometryStreamingActive', 'geometryUpdateTick', 'ghostExceptEntities',
  'hiddenEntities', 'hierarchyBasketSelection', 'hoverState',
  'hoveredTaskGlobalId', 'idsActiveEntityId', 'idsActiveSpecificationId', 'idsColorRevision', 'idsError',
  'idsFocusVisibilityOwned', 'idsLoading', 'idsPanelVisible', 'idsProgress',
  'interactionMode', 'isolatedEntities',
  'landXmlUnitsRefusal', // #5175 LandXML units-refusal retry prompt: dies with the load it belongs to
  'landXmlAssumptionRefusal', // LandXML georef-assumption retry prompt: dies with the load it belongs to
  'layerDiffBusy', 'layerStack', 'layerStackDiff', 'layerStackModelId', 'layerStackPathToId', 'layersPanelVisible',
  'lensAppliedColors',
  'lensAppliedHiddenIds', 'lensAutoColorLegend', 'lensColorMap',
  'lensHiddenIds', 'lensPanelVisible', 'lensRuleCounts', 'lensRuleEntityIds',
  'lensRuleIsolation', 'listExecuting', 'listPanelVisible', 'listResult', 'listVisibilityOwned', 'loading',
  'loadingFileName', // #5849 the loading card's file name: dies with the load it names
  'lastLoadRetry', // #5851 the retry closure captures the outgoing File or URL
  'measure2DCurrent', 'measure2DLockedAxis', 'measure2DMode', 'measure2DResults',
  'measure2DShiftLocked', 'measure2DSnapPoint', 'measure2DStart', 'meshColorBackup',
  'metadataProgress', 'mutationVersion', 'mutationViews', 'overridesEnabled',
  'overridesPanelVisible', 'pendingCameraRotation', 'pendingColorUpdates',
  'pendingInteractionMode', 'pendingMeshColorUpdates',
  'pendingPropertyFocus', 'pendingPresentationLayerReveal', 'pinboardEntities', 'playbackIsPlaying',
  'playbackTime', 'pointCloudAlignmentAvailable', 'pointCloudAlignmentEnabled',
  'pointCloudAssetCount', 'pointCloudClassCounts', 'pointCloudClassMask',
  'pointCloudColorMode', 'pointCloudDeviationCenterOffset', 'pointCloudDeviationComputed',
  'pointCloudDeviationHalfRange', 'pointCloudDeviationRevision', 'pointCloudEdlEnabled', 'pointCloudEdlStrength',
  'pointCloudDeviationStatistics', // #6833 stored deviation statistics describe the outgoing scene's run
  'pointCloudFixedColor', 'pointCloudPointSize', 'pointCloudPreviewStride',
  'pointCloudRoundShape', 'pointCloudSizeMode', 'pointCloudWorldRadius', 'polygonArea2DPoints',
  'scanDetectionJob', 'scanDetectionRun', 'scanCreatedGlobalIds', 'scanProposalCreated', 'scanProposalDecisions', 'scanProposalFilter', // #6894 scan-to-BIM review
  'polygonArea2DResults', 'progress', 'projectionMode', 'redoStacks', 'scheduleData',
  'scheduleIsEdited', 'scheduleRange', 'scheduleRedoStack', 'scheduleSourceModelId',
  'scheduleTransaction', 'scheduleUndoStack', 'scriptAssistantTurnSnapshot', 'scriptDeleteConfirmId',
  'scriptExecutionState', 'scriptLastDiagnostics', 'scriptLastError', 'scriptLastResult',
  'searchFieldFilter', 'searchFilter', 'searchFilterActiveGroup', 'searchFilterError', 'searchFilterResult',
  'searchFilterRunning', 'searchFilterSchema', 'searchHighlightIndex', 'searchIndexes',
  'searchModalOpen', 'searchModelFilter', 'searchOpen', 'searchQuery', 'searchVimCycle',
  'sceneState', 'inactiveSectionPlanes', 'sectionExtraCaps', 'sectionPlane', 'sectionUndo', 'selectedAnnotation2D', 'selectedAnnotationId', 'selectedEntities', // #7545: inactiveSectionPlanes + sectionUndo reset with the active plane
  'selectedEntitiesSet', 'selectedEntity', 'selectedEntityId', 'selectedEntityIds', 'selectionRevision',
  'selectedLandXmlSource', 'selectedModelId', 'selectedStoreys', 'selectedTaskGlobalIds', 'separationLinesEnabled',
  'separationLinesIntensity', 'separationLinesQuality', 'separationLinesRadius',
  'sheetEnabled', 'sheetPanelVisible', // #6232: the Split tool's fields moved into the element.split command gesture
  'textAnnotation2DEditing', 'textAnnotations2D', 'tagAnnotations2D', 'dimension2DPoints', 'dimensions2D', 'dimension2DUndo', 'dimension2DRedo', // dimensions die with the session like the other markup
  'titleBlockEditorVisible', 'typeViewMode',
  'structuralViewMode', 'typeVisibility', 'undoStacks', 'visualEnhancementsEnabled', 'zoneApportionment',
  'zoneAssignmentTiming', 'zoneAssignments',
  'pendingMeshTranslations', 'pendingElementMoves', 'levelOffsetsBeforePending', // #14907 moves and lifts still to be drawn: the next file gives the ids out again
  'analysisRunGeneration', // A1/A2: a session reset ends every in-flight analysis run
];

/** The same, for `all-models-cleared`. */
const PINNED_ALL_MODELS_CLEARED_KEYS: readonly string[] = [
  'pendingMeshTranslations', 'pendingElementMoves', 'levelOffsetsBeforePending', // #14907 moves and lifts still to be drawn: ids are given out again, and the lift record holds the closed files
  'structuralViewMode',
  'siteContextAbort', 'siteContextCategories', 'siteContextModels', 'siteContextProgress', 'siteContextRequest', 'siteContextVisualStyle', 'siteStreetscapePlan', 'siteStreetscapeError', // site context: every context-model record goes with the models, no category stays reported loaded, a running fetch ends, and the visual style returns to its default (#10481 review)
  'siteTerrainRoads', 'siteTerrainTrees', // #14522 roads on the terrain go with it
  'floodCheck', // flood check: the result and its verdict colours go with the checked model
  'lcaOverrides', 'lcaOverridesBySource', 'lcaColoursShown', // #13356 LCA: overrides name the cleared models' materials
  'serverPropertiesRuns', // #9538 model-owned optional property polling
  'pendingPresentationLayerReveal', // #9273 one-shot layer reveal belongs to the outgoing model
  'appearanceReferenceEntry', // #6615 unopened section requests cannot outlive their live model session
  'workspaceMode', 'session', // #6232 authoring session: it names one model and storey
  'flowLastRun', 'flowLastError', 'flowLastRunWindow', // #5167 flow: the last run's outputs hold handles into the cleared models
  'flowArtifacts', 'flowProgress', 'flowRunWarnings', // #6612 transient run evidence names the outgoing model inputs
  'analysisRunGeneration', // A2: clearing the models ends every in-flight analysis run
  'chartSelectionRevision', 'chartSlice', 'chartSliceSource', 'chartSliceBuckets', 'chartVisibilityOwned', 'chartVisibilityRevision', // #3944 charts
  'listVisibilityOwned', // #6368 lists: the group-row isolate / X-ray claim names the cleared models' ids
  'modelTagAssignments', 'modelTagView', // #4215 model tags: assignments and the Models-section view die with the federation, definitions survive
  'modelPlacement', 'repositionNudge', 'repositionOpen', 'placementStaleMeasurements', // #4226 workspace placement lifecycle
  'activeModelId', 'activeStorey', 'basketVisibilityOwned', 'classFilter',
  'elementOpacity', // #13179 viewer-only opacity is keyed by the outgoing models' global ids
  'contextMenu', 'geometryResult', 'ghostExceptEntities', 'hiddenEntities',
  'hierarchyBasketSelection', 'hoverState', 'ifcDataStore', 'isolatedEntities',
  'layerDiffBusy', 'layerStack', 'layerStackDiff', 'layerStackModelId', 'layerStackPathToId',
  'meshColorBackup', 'models', 'pinboardEntities', 'sceneState', // #5893: every model gone is a new scene too
  'searchModelFilter', // #15626 full unload drops any per-model text search restriction
  'selectedEntities', 'selectedEntitiesSet',
  'selectedEntity', 'selectedEntityId', 'selectedEntityIds', 'selectedLandXmlSource', 'selectedModelId', 'selectedStoreys', 'selectionRevision',
  'validationRuleSetDraft', 'validationRuleSetEditing', // #5825 full unload discards the unsaved editor
  'scanDetectionJob', 'scanDetectionRun', 'scanCreatedGlobalIds', 'scanProposalCreated', 'scanProposalDecisions', // #6894 a scan-to-BIM run dies with its models
];

/**
 * Every key a `model-removed` teardown writes, for the fixture below.
 *
 * This scope needs a state to emit anything - its contributions return `{}`
 * when nothing of theirs names the removed model - so it is pinned against a
 * fixture rather than `{}`. It is also the scope with the most intricate
 * bodies (`isStale` filtering, `nextActiveModelId` following, the two-flag
 * gates), which is exactly why leaving it unpinned would have made this file
 * read as covering all three scopes while covering two.
 *
 * The five `*2D*`/`drawing2DDisplayOptions` entries are a deliberate widening
 * (#4159 bug 5): `drawing2DSlice.teardown.ts`'s `'model-removed'` arm used to
 * be `notApplicable` unconditionally, including when the removed model was
 * the ACTIVE one — the one case that must clear/restore the flat markup
 * fields exactly like an ordinary `setActiveModel` switch does, or they keep
 * describing the just-removed model under the survivor's new active id. The
 * fixture below removes the active model (`activeModelId: 'A'`), so this
 * scope now always emits these five via `markupTransitionPatch`.
 *
 * `cloudAnnotation2DPoints`, `measure2DCurrent`, `measure2DStart`,
 * `polygonArea2DPoints`, `selectedAnnotation2D` and `textAnnotation2DEditing`
 * are a second deliberate widening (#4196): `markupTransitionPatch` now also
 * clears in-progress placement and any live selection on every real
 * `activeModelId` transition, not just the five committed markup fields —
 * see that function's doc for why (a half-drawn shape or a selected id are
 * meaningless, or actively wrong, once carried into another model's
 * coordinate frame). `annotation2DActiveTool` is deliberately NOT in this
 * list: the chosen tool is a session preference, not frame-dependent data,
 * so it is left untouched and does not appear here.
 *
 * `measure2DSnapPoint` and `annotation2DCursorPos` are a third widening
 * (#4199): both are frame-dependent `Point2D | null` fields that `#4196`'s
 * own in-progress pass missed — see `drawing2DSlice.markupTransition.ts`'s
 * `FIELD_CLASSIFICATION` for the structural fix that now makes an omission
 * like this one a compile error.
 */
const PINNED_MODEL_REMOVED_KEYS: readonly string[] = [
  'pendingMeshTranslations', 'pendingElementMoves', 'levelOffsetsBeforePending', // #14907 moves and lifts still to be drawn: ids are given out again, and the lift record holds the closed files
  'serverPropertiesRuns', // #9538 model-owned optional property polling
  'modelTagAssignments', // #4215 model tags: assignments die with the model, definitions survive
  'flowLastRun', 'flowLastError', 'flowLastRunWindow', // #5167 flow: the last run's outputs hold handles into the removed model
  'flowArtifacts', 'flowProgress', 'flowRunWarnings', // #6612 transient run evidence names the outgoing model inputs
  'activeModelId', 'activeStorey', 'annotation2DCursorPos', 'classFilter',
  'cloudAnnotation2DPoints', 'cloudAnnotations2D', 'contextMenu', 'drawing2DDisplayOptions', 'geometryResult',
  'elementOpacity', // #13179 viewer-only opacity is keyed by the outgoing models' global ids
  'ghostExceptEntities', 'hiddenEntities',
  'hierarchyBasketSelection', 'hoverState', 'ifcDataStore', 'isolatedEntities',
  'layerDiffBusy', 'layerStack', 'layerStackDiff', 'layerStackModelId', 'layerStackPathToId',
  'measure2DCurrent', 'measure2DResults', 'measure2DSnapPoint', 'measure2DStart', 'meshColorBackup', 'models', 'pinboardEntities',
  'pointCloudDeviationStatistics', // #6833 the run measured scan points against the removed model's meshes
  'polygonArea2DPoints', 'polygonArea2DResults',
  'searchModelFilter', // #15626 removing a model reconciles stale model filter restrictions
  'selectedAnnotation2D', 'selectedEntities', 'selectedEntitiesSet',
  'selectedEntity', 'selectedEntityId', 'selectedEntityIds', 'selectedModelId', 'selectedStoreys', 'selectionRevision',
  'textAnnotation2DEditing', 'textAnnotations2D', 'tagAnnotations2D', 'dimension2DPoints', 'dimensions2D', 'dimension2DUndo', 'dimension2DRedo',
];

/**
 * A federation where model A owns state in every channel a removal touches.
 *
 * B survives with a disjoint id range, so `isStale` has a real survivor to ask
 * about rather than answering true for everything.
 */
function modelRemovedFixture() {
  const model = (id: string, idOffset: number, maxExpressId: number) =>
    ({ id, name: id, visible: true, idOffset, maxExpressId }) as unknown as FederatedModel;
  return {
    models: new Map([['A', model('A', 0, 100)], ['B', model('B', 1000, 1100)]]),
    activeModelId: 'A',
    selectedEntityId: 42,
    selectedEntityIds: new Set([42, 1005]),
    selectedStoreys: new Set([44]),
    selectedEntity: { modelId: 'A', expressId: 42 },
    selectedEntities: [{ modelId: 'A', expressId: 42 }],
    selectedEntitiesSet: new Set(['A:42', 'B:5']),
    selectedModelId: 'A',
    activeStorey: { modelId: 'A', expressId: 44 },
    hiddenEntities: new Set([43, 1006]),
    isolatedEntities: new Set([45, 1007]),
    ghostExceptEntities: new Set([46]),
    classFilter: { ids: new Set([47]), label: 'walls' },
    pinboardEntities: new Set(['A:42', 'B:5']),
    hierarchyBasketSelection: new Set(['A:42']),
    meshColorBackup: new Map([[42, [1, 1, 1, 1]]]),
    hoverState: { entityId: 42, screenX: 1, screenY: 2 },
    contextMenu: { isOpen: true, entityId: 42, screenX: 1, screenY: 2 },
    ifcDataStore: null,
    geometryResult: null,
    mutationViews: new Map(),
    // #4309: a federated layer stack composed as model 'A', the model being
    // removed (`setLayerStack` records it as `layerStackModelId`, #12217).
    layerStack: [{ id: 'A', name: 'a.ifcx' }],
    layerStackModelId: 'A',
    layerStackPathToId: new Map([['wall-1', 42]]),
    layerStackDiff: { layerId: 'A', diff: { added: [], deleted: [], modified: [] } },
    layerDiffBusy: true,
    // #4215: model 'A' carries a tag, so its assignment is what the removal drops.
    modelTagAssignments: new Map([['A', new Set(['tag-1'])]]),
    // #6833: a stored deviation run, measured against A's meshes among others.
    pointCloudDeviationStatistics: { revision: 0, clipRange: 1, overall: {}, assets: [], withinTolerance: null },
    // #15626: model filter naming removed model 'A'.
    searchModelFilter: new Set(['A']),
  } as unknown as Parameters<typeof modelRemovedScope>[0];
}

/**
 * Every key some slice DECLARES it may destroy, across all scopes.
 *
 * Wider than the emitted lists above by the four keys only a federation scope
 * writes (`models`, `activeModelId`, `ifcDataStore`, `geometryResult`). Pinned so a key vanishing from an
 * `owns` list fails even when no scope emits it under an empty state.
 */
const PINNED_OWNED_KEYS: readonly string[] = [
  'pendingMeshTranslations', 'pendingElementMoves', 'levelOffsetsBeforePending', // #14907 moves and lifts still to be drawn: ids are given out again, and the lift record holds the closed files
  'groundXrayEnabled', 'groundOpacity', // Discussion #12466 World context session preferences
  'serverPropertiesRuns', // #9538 model-owned optional property polling
  'appearanceReferenceEntry', // #6615 unopened section requests cannot outlive their live model session
  'siteContextAbort', 'siteContextCategories', 'siteContextError', 'siteContextRunModelId', 'siteContextModels', 'siteContextProgress', 'siteContextRequest', 'siteContextStats', 'siteContextVisualStyle', 'siteStreetscapePlan', 'siteStreetscapeError', 'swissContextChoice', 'worldwideContextChoice', // site context: the fetch, its context models, and visual style reset with the session
  'siteRoadsVisible', 'siteTerrainRoads', 'siteTreesVisible', 'siteTerrainTrees', // #14522 roads on the terrain: what is drawn belongs to the loaded terrain
  'floodCheck', 'floodColoursShown', // flood check: the screening result belongs to the session's checked model
  'lcaOverrides', 'lcaOverridesBySource', 'lcaColoursShown', 'overlayLayers', // #13356 LCA: overrides name the assessed models' materials; the impact layer goes with them
  'workspaceMode', 'session', // #6232 authoring session: it names one model and storey
  'authoringDefaults', // #6232 M2: type / layer-set picks name one model's entities; dimensions survive
  'documentPanelVisible', // #4594 documents
  'idsStudioRejection', 'idsStudioFixPreview', // IDS-030 Studio: transient gate/fix feedback; the document itself survives
  'flowPanelVisible', 'flowLastRun', 'flowLastError', 'flowLastRunWindow', // #5167 flow
  'flowArtifacts', 'flowProgress', 'flowRunWarnings', // #6612 transient run evidence names the outgoing model inputs
  'chartPanelVisible', 'chartSelectionRevision', 'chartSlice', 'chartSliceSource', 'chartSliceBuckets', 'chartVisibilityOwned', 'chartVisibilityRevision', // #3944 charts
  'modelTagAssignments', 'modelTagView', // #4215 model tags: assignments and the Models-section view die with the federation, definitions survive
  'appearanceReferences', 'referenceUndo', 'referenceRedo', 'referenceRevision', 'selectedAppearanceReferenceId', // #4308 drawing workspace lifecycle
  'modelPlacement', 'repositionNudge', 'repositionOpen', 'placementStaleMeasurements', // #4226 workspace placement lifecycle
  'activeBasketViewId', 'activeChangeSetId', 'activeLensId', 'activeListId', 'activeModelId',
  'activePresetId', 'activeSheet', 'activeStorey', 'activeTool', 'activeTopicId',
  'activeViewpointId', 'activeWorkScheduleId',
  'animationEnabled', 'annotation2DActiveTool', 'annotation2DCursorPos',
  'basketVisibilityOwned', 'basketPresentationVisible', 'basketViews', 'bcfError', 'bcfLoading', 'bcfPanelVisible',
  'cameraRotation', 'cesiumAvailable', 'cesiumEnabled', 'cesiumGlbLoaded',
  'cesiumGlobePlacementStatus', 'cesiumEllipsoidalModelIds', 'cesiumHeightsAreEllipsoidal', 'cesiumPlacementDraft', 'cesiumPlacementDraftModelId',
  'cesiumPlacementEditMode', 'cesiumSourceModelId', 'cesiumTerrainClipY',
  'cesiumTerrainHeight', 'cesiumTerrainSaveHeight', 'cesiumTerrainSource', 'changeSets', 'chatAbortController',
  'chatError', 'chatStatus', 'chatStreamingContent', 'classFilter', 'cloudAnnotation2DPoints',
  'cloudAnnotations2D', 'compareAcceptedIdentity', 'compareError', 'compareKeyProperty', 'compareRejectedClaims', 'compareResult', 'compareRunning', // #4955/#4989
  'compareReconciliation', 'compareRunCaptures', // #6921
  'compareSelectedKey', 'contactShadingIntensity', 'contactShadingQuality',
  'contactShadingRadius', 'contextMenu', 'customOverrideRules', 'dirtyModels', 'discoveredLensData', 'draft',
  'drawing2D', 'drawing2DDisplayOptions', 'drawing2DError', 'drawing2DPanelVisible', 'drawing2DPlane',
  'drawing2DPhase', 'drawing2DProgress', 'drawing2DStatus', 'drawing2DSvgContent',
  'editEnabled', 'editingZone', 'error',
  'expandedTaskGlobalIds', 'ganttPanelVisible', 'generateScheduleDialogOpen',
  'colorPresentationRevision', 'geometryProgress', 'geometryResult', 'geometryStreamingActive', 'geometryUpdateTick',
  'elementOpacity', // #13179 viewer-only opacity is keyed by the outgoing models' global ids
  'ghostExceptEntities', 'hiddenEntities', 'hierarchyBasketSelection',
  'hoverState', 'hoveredTaskGlobalId', 'idsActiveEntityId', 'idsActiveSpecificationId',
  'idsColorRevision', // #6373 report colours' paint-channel claim
  'idsError', 'idsFocusVisibilityOwned', 'idsLoading', 'idsPanelVisible', 'idsProgress',
  'ifcDataStore', 'interactionMode', 'isolatedEntities',
  'landXmlUnitsRefusal', // #5175
  'landXmlAssumptionRefusal',
  'layerDiffBusy', 'layerStack', 'layerStackDiff', 'layerStackModelId', 'layerStackPathToId', 'layersPanelVisible',
  'lensAppliedColors',
  'lensAppliedHiddenIds', 'lensAutoColorLegend',
  'lensColorMap', 'lensHiddenIds', 'lensPanelVisible', 'lensRuleCounts', 'lensRuleEntityIds',
  'lensRuleIsolation', 'listExecuting', 'listPanelVisible', 'listResult', 'listVisibilityOwned', 'loading',
  'loadingFileName', // #5849
  'lastLoadRetry', // #5851
  'measure2DCurrent', 'measure2DLockedAxis', 'measure2DMode', 'measure2DResults',
  'measure2DShiftLocked', 'measure2DSnapPoint', 'measure2DStart', 'meshColorBackup',
  'metadataProgress', 'models', 'mutationVersion', 'mutationViews', 'overridesEnabled',
  'overridesPanelVisible', 'pendingCameraRotation', 'pendingColorUpdates',
  'pendingInteractionMode', 'pendingMeshColorUpdates',
  'pendingPropertyFocus', 'pendingPresentationLayerReveal', 'pinboardEntities', 'playbackIsPlaying',
  'playbackTime', 'pointCloudAlignmentAvailable', 'pointCloudAlignmentEnabled',
  'pointCloudAssetCount', 'pointCloudClassCounts', 'pointCloudClassMask',
  'pointCloudColorMode', 'pointCloudDeviationCenterOffset', 'pointCloudDeviationComputed',
  'pointCloudDeviationHalfRange', 'pointCloudDeviationRevision', 'pointCloudEdlEnabled', 'pointCloudEdlStrength',
  'pointCloudDeviationStatistics', // #6833 stored deviation statistics describe the outgoing scene's run
  'pointCloudFixedColor', 'pointCloudPointSize', 'pointCloudPreviewStride',
  'pointCloudRoundShape', 'pointCloudSizeMode', 'pointCloudWorldRadius', 'polygonArea2DPoints',
  'scanDetectionJob', 'scanDetectionRun', 'scanCreatedGlobalIds', 'scanProposalCreated', 'scanProposalDecisions', 'scanProposalFilter', // #6894 scan-to-BIM review
  'polygonArea2DResults', 'progress', 'projectionMode', 'redoStacks', 'scheduleData',
  'scheduleIsEdited', 'scheduleRange', 'scheduleRedoStack', 'scheduleSourceModelId',
  'scheduleTransaction', 'scheduleUndoStack', 'scriptAssistantTurnSnapshot', 'scriptDeleteConfirmId',
  'scriptExecutionState', 'scriptLastDiagnostics', 'scriptLastError', 'scriptLastResult',
  'searchFieldFilter', 'searchFilter', 'searchFilterActiveGroup', 'searchFilterError', 'searchFilterResult',
  'searchFilterRunning', 'searchFilterSchema', 'searchHighlightIndex', 'searchIndexes',
  'searchModalOpen', 'searchModelFilter', 'searchOpen', 'searchQuery', 'searchVimCycle',
  'sceneState', 'inactiveSectionPlanes', 'sectionExtraCaps', 'sectionPlane', 'sectionUndo', 'selectedAnnotation2D', 'selectedAnnotationId', 'selectedEntities', // #7545: inactiveSectionPlanes + sectionUndo reset with the active plane
  'selectedEntitiesSet', 'selectedEntity', 'selectedEntityId', 'selectedEntityIds', 'selectionRevision',
  'selectedLandXmlSource', 'selectedModelId', 'selectedStoreys', 'selectedTaskGlobalIds', 'separationLinesEnabled',
  'separationLinesIntensity', 'separationLinesQuality', 'separationLinesRadius',
  'sheetEnabled', 'sheetPanelVisible', // #6232: the Split tool's fields moved into the element.split command gesture
  'textAnnotation2DEditing', 'textAnnotations2D', 'tagAnnotations2D', 'dimension2DPoints', 'dimensions2D', 'dimension2DUndo', 'dimension2DRedo',
  'titleBlockEditorVisible', 'typeViewMode',
  'structuralViewMode', 'typeVisibility', 'undoStacks', 'visibilityRevision', 'visualEnhancementsEnabled', 'zoneApportionment',
  'zoneAssignmentTiming', 'zoneAssignments',
  'validationRuleSetDraft', 'validationRuleSetEditing', // #5825 owned by the draft slice
  'analysisRunGeneration', // A1/A2
];


/** A `SliceTeardown` by shape, without importing the type into a runtime check. */
function isSliceTeardown(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { slice?: unknown; owns?: unknown; teardown?: unknown };
  return typeof v.slice === 'string' && Array.isArray(v.owns) && typeof v.teardown === 'function';
}

/**
 * The two failures `createTeardownRegistry` cannot see.
 *
 * It proves ownership is DISJOINT — no two slices claim one key — and throws on
 * import when they do. It proves nothing about COMPLETENESS, and completeness
 * is the half with no smell: a key that stops being torn down does not throw,
 * does not fail to compile, and does not fail any existing test. It just stops
 * being cleared, which is the exact defect this seam was built to remove.
 *
 * The pins fail in BOTH directions. A key leaving means something stopped being
 * torn down; a key arriving means a slice started destroying state it did not
 * before, which is Trap A and the class issue #2802 records as
 * three real shipped bugs. Neither direction throws, fails to compile, or
 * breaks another test on its own.
 *
 * Ways to lose or gain a key silently:
 *
 *   1. drop the key from a teardown's BODY while leaving it in `owns` — this
 *      compiles, because `Partial<Pick<...>>` does not require the key,
 *   2. drop it from `owns`,
 *   3. write the whole contribution and forget the registry import line.
 *
 * `teardownOwnedKeys` was exported for the first of these and nothing called
 * it, so the guard read as coverage while asserting nothing.
 */
describe('the teardown registry stays complete', () => {
  it('still WRITES every key it wrote when this was pinned, which an `owns`-only pin does not check', () => {
    // Run the registry, do not read its declarations. A body that stops
    // emitting a key type-checks clean and keeps its `owns` entry, so this is
    // the only place that failure shows up.
    const emitted = (kind: 'session-reset' | 'all-models-cleared'): string[] => {
      const keys = new Set<string>();
      for (const entry of viewerTeardownRegistry) {
        for (const key of Object.keys(entry.teardown({ kind }, {}))) keys.add(String(key));
      }
      return [...keys].sort();
    };

    for (const [kind, pinned] of [
      ['session-reset', PINNED_SESSION_RESET_KEYS],
      ['all-models-cleared', PINNED_ALL_MODELS_CLEARED_KEYS],
    ] as const) {
      const actual = emitted(kind);
      const dropped = pinned.filter((key) => !actual.includes(key));
      assert.deepStrictEqual(
        dropped,
        [],
        `${kind} used to write these keys and does not any more: ${dropped.join(', ')}`,
      );
      // Fails too, and that is the point. An `added` key is Trap A: the slice
      // now destroys something it did not before. Issue #2802
      // records three of those shipping in one day - sheetSlice.clearSheet
      // wiping savedSheetTemplates, drawing2DSlice.clearDrawing2D wiping
      // override rules, DXF underlays and text annotations. Ownership stays
      // disjoint through all of them, so the registry does not throw and the
      // body type-checks. A one-directional pin would pass.
      const added = actual.filter((key) => !pinned.includes(key));
      assert.deepStrictEqual(
        added,
        [],
        `${kind} now writes keys it did not before: ${added.join(', ')}. If that is intended, ` +
          'add them to the pinned list IN THE SAME COMMIT so the widening is reviewable. If it is ' +
          'not, some slice just started destroying state it does not own.',
      );
    }
  });

  it('still writes every `model-removed` key it wrote when this was pinned, the scope the other two pins cannot reach', () => {
    const state = modelRemovedFixture();
    const scope = modelRemovedScope(state, 'A');
    const keys = new Set<string>();
    for (const entry of viewerTeardownRegistry) {
      for (const key of Object.keys(entry.teardown(scope, state))) keys.add(String(key));
    }
    const actual = [...keys].sort();

    const dropped = PINNED_MODEL_REMOVED_KEYS.filter((key) => !actual.includes(key));
    assert.deepStrictEqual(
      dropped,
      [],
      `model-removed used to write these keys and does not any more: ${dropped.join(', ')}`,
    );

    const added = actual.filter((key) => !PINNED_MODEL_REMOVED_KEYS.includes(key));
    assert.deepStrictEqual(
      added,
      [],
      `model-removed now writes keys it did not before: ${added.join(', ')}. Same rule as above: ` +
        'intended widening belongs in the pinned list in the same commit.',
    );
  });

  it('declares the same ownership it declared when this was pinned', () => {
    const owned = teardownOwnedKeys(viewerTeardownRegistry);
    const actual = [...owned.keys()].map(String).sort();

    const dropped = PINNED_OWNED_KEYS.filter((key) => !actual.includes(key));
    assert.deepStrictEqual(
      dropped,
      [],
      `these keys were declared owned when this was pinned and are not any more: ${dropped.join(', ')}`,
    );

    // Same both-directions rule as the emission pin above.
    const added = actual.filter((key) => !PINNED_OWNED_KEYS.includes(key));
    assert.deepStrictEqual(
      added,
      [],
      `these keys are newly declared owned: ${added.join(', ')}. Widening what a slice is willing ` +
        'to destroy is a deliberate act; add them to PINNED_OWNED_KEYS in the same commit.',
    );
  });

  it('keeps both visibility channels in a session-reset patch even when neither value changes', () => {
    // `withVisibilityOwnershipInvalidation` keys on PRESENCE - it tests
    // `'isolatedEntities' in patch` - not on value. The hand-written
    // resetViewerState always carried both, so it fired on every reset.
    // composeTeardown's Object.is filter would drop them on the common reset
    // where both are already null, silently ending that. NEVER_DROPPED exempts
    // them, and this is what fails if the exemption is removed.
    const bothAlreadyNull = { isolatedEntities: null, ghostExceptEntities: null } as TeardownState;
    const patch = viewerTeardown({ kind: 'session-reset' }, bothAlreadyNull);

    assert.ok(
      'isolatedEntities' in patch,
      'isolatedEntities must stay in the patch or the ownership middleware stops running on a reset',
    );
    assert.ok(
      'ghostExceptEntities' in patch,
      'ghostExceptEntities must stay in the patch for the same reason',
    );

    // Non-vacuity: the filter must genuinely be dropping unchanged keys, or the
    // two assertions above pass for the wrong reason and prove nothing.
    const unchanged = { activeTool: UI_DEFAULTS.ACTIVE_TOOL } as TeardownState;
    const filtered = viewerTeardown({ kind: 'session-reset' }, unchanged);
    assert.ok(
      !('activeTool' in filtered),
      'the Object.is filter must drop an ordinary unchanged key, or this test is not testing an exemption',
    );
  });

  it('registers every teardown a slice exports, so a contribution cannot be written and then left out of the registry', async () => {
    // Import every slice module and look at the VALUES it exports. Reading the
    // directory is a filesystem question ("what slices exist"); reading their
    // source text and grepping it would be the banned kind of assertion, and
    // would also be weaker — this compares object identity against the
    // registry's own contents, so a teardown renamed, re-exported or shadowed
    // still has to be the same object the registry holds.
    const slicesDir = join(HERE, 'slices');
    const registered = new Set<unknown>(viewerTeardownRegistry);
    const found: string[] = [];
    const missing: string[] = [];

    for (const file of readdirSync(slicesDir).sort()) {
      if (!file.endsWith('.ts') || file.includes('.test.')) continue;
      const mod = (await import(join(slicesDir, file))) as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        if (!isSliceTeardown(value)) continue;
        found.push(`${file}:${name}`);
        if (!registered.has(value)) missing.push(`${file}:${name}`);
      }
    }

    assert.deepStrictEqual(
      missing,
      [],
      `these teardowns exist but are not in viewerTeardownRegistry, so their slices are never torn down: ${missing.join(', ')}`,
    );

    // Non-vacuity: the sweep must actually find the contributions. Without this
    // an import that stopped resolving would report "nothing missing" forever.
    assert.ok(
      found.length >= 20,
      `expected the slices directory to yield at least 20 teardowns, found ${found.length} — the sweep is broken, not the registry`,
    );
    assert.strictEqual(
      viewerTeardownRegistry.length,
      found.length,
      'the registry holds a different number of entries than the slices directory exports',
    );
  });

  it('requires every slice composed into ViewerState to be registered or explicitly exempt, so a slice cannot be born without a teardown answer', () => {
    // The gap issue #4249 calls out: the sweep above catches a teardown that
    // was WRITTEN and then left out of the registry. It says nothing about a
    // slice that never had a teardown written for it in the first place —
    // exactly splitToolSlice's shape, for as long as nobody happened to grep
    // for it. This closes that: every slice actually wired into the store
    // must answer "registered" or "exempt, and here is why", or this fails
    // by name.
    //
    // The canonical list of composed slices comes from `index.ts`'s own
    // `import { createXxxSlice, type XxxSlice } from './slices/xxxSlice.js'`
    // lines — a TEXT parse, not a module import, so this test never has to
    // load index.ts's full module graph (and whatever wasm-backed slice
    // happens to be unimportable in this environment) just to get a list of
    // file names. That also makes it hard to spoof: adding a slice to
    // `ViewerState` without one of these import lines does not compile, the
    // sequence of slice imports is the input `store/index.ts`'s own module
    // doc says to read side-by-side with the registry, and `createXxxSlice`
    // is the one spelling every slice-composing import in this file shares
    // (a plain `export type { X } from './slices/xxxSlice.js'` re-export
    // does NOT match, so a type-only re-export cannot inflate the list).
    const indexSource = readFileSync(join(HERE, 'index.ts'), 'utf8');
    const sliceImportPattern = /^import \{ create[A-Za-z0-9]+Slice(?:,[^}]*)? \} from '\.\/slices\/([A-Za-z0-9]+)\.js';$/gm;
    const composedSlices = new Set<string>();
    for (const match of indexSource.matchAll(sliceImportPattern)) {
      composedSlices.add(match[1]);
    }

    // Non-vacuity: if the regex stops matching (index.ts reshuffles its
    // import style), this must fail loudly rather than silently checking zero
    // slices and reporting "nothing missing".
    assert.ok(
      composedSlices.size >= 40,
      `expected to parse at least 40 slice imports out of index.ts, found ${composedSlices.size} — ` +
        'the parser is broken, not the registry (index.ts likely changed its import style)',
    );

    const registeredSliceNames = new Set(viewerTeardownRegistry.map((entry) => entry.slice));
    const exemptSliceNames = new Set(Object.keys(TEARDOWN_EXEMPTIONS));

    const unaccountedFor = [...composedSlices]
      .filter((name) => !registeredSliceNames.has(name) && !exemptSliceNames.has(name))
      .sort();

    assert.deepStrictEqual(
      unaccountedFor,
      [],
      'these slices are composed into ViewerState but have NEITHER a registered teardown NOR an ' +
        `exemption: ${unaccountedFor.join(', ')}. Either give the slice a SliceTeardown and add it ` +
        "to viewerTeardownRegistry (teardown-registry.ts), or — only if it genuinely holds no " +
        'per-model state, or tears itself down some other documented way — add an entry to ' +
        'TEARDOWN_EXEMPTIONS (teardown-exemptions.ts) explaining why.',
    );

    // Catch the exemption list drifting the OTHER way too: an entry for a
    // slice that is registered (redundant) or that no longer exists in
    // ViewerState (stale) is a smell worth a loud failure, not a silent typo.
    const staleExemptions = [...exemptSliceNames].filter((name) => !composedSlices.has(name));
    assert.deepStrictEqual(
      staleExemptions,
      [],
      `these TEARDOWN_EXEMPTIONS entries name a slice not composed into ViewerState any more: ${staleExemptions.join(', ')}`,
    );
    const redundantExemptions = [...exemptSliceNames].filter((name) => registeredSliceNames.has(name));
    assert.deepStrictEqual(
      redundantExemptions,
      [],
      'these slices are BOTH registered and exempt, which cannot both be true: ' +
        redundantExemptions.join(', '),
    );
  });
});
