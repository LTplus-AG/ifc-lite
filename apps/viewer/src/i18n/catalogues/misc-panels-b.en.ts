/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The #4918 sweep's final "grab-bag" slice: eighteen small, otherwise
 * unrelated standalone components grouped into one file purely to avoid
 * eighteen near-empty catalogue files, one key prefix per component:
 * `pointCloudPanel.*` / `pointCloudClasses.*` / `pointCloudLegend.*`
 * (`PointCloudPanel.tsx`, `PointCloudClasses.tsx`, `PointCloudLegend.tsx`
 * — the point-cloud rendering controls, per-ASPRS-class visibility list,
 * and intensity/height ramp legends), `modelTagRuleEditor.*`
 * (`ModelTagRuleEditor.tsx`, the shared `modelTag` chip rule editor),
 * `federationSetupControls.*` (`FederationSetupControls.tsx`, the
 * save/reopen federation-setup dialog, including its slot-match
 * confidence badges), `shareDialog.*` / `shareScopeField.*`
 * (`ShareDialog.tsx`, `ShareScopeField.tsx`, the accountless link-sharing
 * dialog and its multi-model scope picker), `loadReportPanel.*`
 * (`LoadReportPanel.tsx`, the per-model geometry load-warning report),
 * `geometryModeBanner.*` (`GeometryModeBanner.tsx`, the reload-to-apply
 * Fast/Exact geometry banner), `filterRuleControls.*`
 * (`FilterRuleControls.tsx`, the shared AND/OR combinator toggle and
 * "Add rule" menu), `geometryAxisRow.*` (`GeometryAxisRow.tsx`, the
 * Geometry edit card's X/Y/Z nudge row),
 * `entityContextMenu.*` (`EntityContextMenu.tsx` — its default-direction
 * duplicate row plus the frame/hide/basket/show-all items that carry a
 * shortcut hint (#5597); the menu's remaining per-action `label` props are
 * still plain JSX attributes, out of THIS slice's scope), `textAnnotationEditor.*`
 * (`TextAnnotationEditor.tsx`, the 2D-drawing text annotation inline
 * editor), `peerPresenceLayer.*` (`presence/PeerPresenceLayer.tsx`, the
 * live-cursor DOM overlay), `bottomStrip.*` (`BottomStrip.tsx` /
 * `BottomStripHeader.tsx`'s tab row, detach grip, maximize/restore and
 * Close, #5498), `saveMarkupToModelButton.*` / `exportChangesButton.*`
 * (`SaveMarkupToModelButton.tsx`, `ExportChangesButton.tsx` — the two
 * dedicated export-adjacent toolbar buttons), and `searchableSelect.*`
 * (`SearchableSelect.tsx`, the searchable dropdown `LensPanel`'s editors
 * use).
 *
 * Several small data tables solely defined and consumed inside one of
 * these files moved to the same `labelKey`/`hintKey`-per-row pattern
 * `sectionConstants.ts`'s `AXIS_INFO` established: `PointCloudPanel.tsx`'s
 * `COLOR_MODES`/`SIZE_MODES`, `ShareDialog.tsx`'s `ROLE_OPTIONS`, and
 * `FederationSetupControls.tsx`'s `confidenceBadge()` match-confidence
 * table — none of these are hardcoded JSX text the gate below flags (the
 * row value only ever reaches JSX through a variable), but leaving them
 * untranslated while every other user-facing string in the same small
 * file goes through `t()` would read as an arbitrary gap. Toast/console
 * messages that never reach the DOM (`SaveMarkupToModelButton.tsx`'s
 * `refusalText()`, `ExportChangesButton.tsx`'s `toast.*` calls,
 * `FederationSetupControls.tsx`'s `toast.*` calls) are deliberately left
 * English, same reasoning several earlier slices already document (e.g.
 * the charts catalogue's `DashboardMenu.tsx`/`ReportExportDialog.tsx`
 * exclusions) — they are not on-screen chrome this slice's "no hardcoded
 * JSX text" charter is about.
 *
 * Point-cloud ASPRS CLASS names (`lasClassificationName()`) are model
 * content loaded from the scan and stay out of the catalogue, same house
 * rule as an IFC class/property/tag NAME anywhere else in this sweep.
 */
export const miscPanelsBEn = {
  "federationSetupControls.saved": "Project setup saved.",
  "federationSetupControls.invalid": "Not a valid project setup file: {reason}",
  'federationSetupControls.chooseSources': 'Choose source files',
  'federationSetupControls.readFailed': 'Could not read the selection. Choose the files again.',
  'federationSetupControls.restoreFailed': 'Could not finish restoring the project. Any models already loaded remain open. {reason}',
  "federationSetupControls.pickSources": "Loaded a setup with {count} model slots — now pick the source files to match.",
  "federationSetupControls.result.restored": "Restored {restored}/{total} models",
  "federationSetupControls.result.missing": "source files missing: {names}",
  "federationSetupControls.result.mismatched": "same name, different content: {names}",
  "federationSetupControls.result.anchorMissing": "alignment anchor could not be restored",
  "federationSetupControls.result.tagsMissing": "tags not restored for missing sources: {names}",
  "federationSetupControls.result.failed": "source files found but not loaded: {slots}",
  "federationSetupControls.result.failedSlot": "{name} ({reason})",
  // ---- PointCloudPanel.tsx --------------------------------------------
  'pointCloudPanel.title': 'Point Cloud',
  'pointCloudPanel.close': 'Close point cloud panel',
  'pointCloudPanel.inlineRenderFailed': 'Could not display the inline IFCx point cloud.',
  'pointCloudPanel.assetCount': { one: '{count} asset', other: '{count} assets' },
  'pointCloudPanel.colourSectionLabel': 'Colour',
  'pointCloudPanel.colorMode.rgb.label': 'RGB',
  'pointCloudPanel.colorMode.rgb.hint': 'Per-point colour from the source',
  'pointCloudPanel.colorMode.classification.label': 'Classification',
  'pointCloudPanel.colorMode.classification.hint':
    'ASPRS class palette (ground, vegetation, building...)',
  'pointCloudPanel.colorMode.intensity.label': 'Intensity',
  'pointCloudPanel.colorMode.intensity.hint': 'Greyscale ramp from per-point intensity',
  'pointCloudPanel.colorMode.height.hint': 'Cool-warm ramp by Y-up world height',
  'pointCloudPanel.colorMode.fixed.label': 'Solid',
  'pointCloudPanel.colorMode.fixed.hint': 'Single colour override',
  'pointCloudPanel.colorMode.deviation.label': 'Deviation',
  'pointCloudPanel.colorMode.deviation.hint':
    'Signed distance to nearest BIM surface (compute below)',
  'pointCloudPanel.deviation.computeHint':
    'Run “Compute deviation” below to populate the heatmap.',
  'pointCloudPanel.deviation.needsModelHint': 'Load a BIM model to compare the scan against.',
  'pointCloudPanel.solidColourLabel': 'Solid colour',
  'pointCloudPanel.solidColourPickerAriaLabel': 'Pick the solid colour applied in fixed mode',
  'pointCloudPanel.alignToModel.hint':
    "Applies the inverse IfcMapConversion so the scan's absolute map coordinates (eastings/northings/height) line up with the IFC model. Turn off to see the scan at its raw, un-transformed coordinates.",
  'pointCloudPanel.alignToModel.label': 'Align to model georeference',
  'pointCloudPanel.alignToModel.checkboxTitle': 'Align to model georeference (IfcMapConversion)',
  'pointCloudPanel.sizeSectionLabel': 'Size',
  'pointCloudPanel.sizeMode.fixedPx.label': 'Fixed',
  'pointCloudPanel.sizeMode.fixedPx.hint': 'Always render at the slider value (in pixels)',
  'pointCloudPanel.sizeMode.attenuated.label': 'Auto',
  'pointCloudPanel.sizeMode.attenuated.hint':
    'Adaptive (closer = bigger), clamped to the slider as max',
  'pointCloudPanel.sizeMode.adaptiveWorld.label': 'World',
  'pointCloudPanel.sizeMode.adaptiveWorld.hint':
    'Pure world-space radius — splat covers N mm in source space',
  'pointCloudPanel.pointSizePx': '{value}px',
  'pointCloudPanel.splatSizeTitle': 'Splat size in pixels (or upper cap in Auto mode)',
  'pointCloudPanel.worldRadiusMm': '{value}mm',
  'pointCloudPanel.worldRadiusTitle': 'World-space splat radius in millimetres',
  'pointCloudPanel.edlSectionLabel': 'Edge shading',
  'pointCloudPanel.edlCheckboxTitle':
    'Edge shading (EDL, Eye-Dome Lighting) adds depth perception to point clouds.',
  'pointCloudPanel.edlStrengthTitle': 'Edge shading (EDL) strength',

  // ---- PointCloudClasses.tsx -------------------------------------------
  'pointCloudClasses.summaryLabel': 'Classes',
  'pointCloudClasses.visibleCount': '{visible} of {total} visible',
  'pointCloudClasses.emptyState': 'No classification data in the loaded scans.',
  'pointCloudClasses.toggleAriaLabel': 'Toggle {label} (class {classId})',

  // ---- PointCloudLegend.tsx --------------------------------------------
  'pointCloudLegend.intensityLabel': 'Intensity',
  'pointCloudLegend.intensityRampAriaLabel':
    'Intensity ramp from low (black) to high (white)',
  'pointCloudLegend.low': 'low',
  'pointCloudLegend.high': 'high',
  'pointCloudLegend.heightLabel': 'Height (Y-up)',
  'pointCloudLegend.heightRampAriaLabel': 'Height ramp from low (blue) to high (red)',

  // ---- ModelTagRuleEditor.tsx -------------------------------------------
  'modelTagRuleEditor.pickTagsAriaLabel': 'Pick model tags',
  'modelTagRuleEditor.pickTagsPlaceholder': 'Pick tags…',
  'modelTagRuleEditor.selectedCount': '{count} selected',
  'modelTagRuleEditor.noTagsYet': 'No model tags yet — tag a model in the hierarchy first.',
  'modelTagRuleEditor.unresolvedWarning': {
    one: 'A tag in this rule no longer exists — the rule matches nothing until it is fixed.',
    other: '{count} tags in this rule no longer exist — the rule matches nothing until it is fixed.',
  },

  // ---- FederationSetupControls.tsx --------------------------------------
  'federationSetupControls.reopenTitle': 'Reopen project setup',
  'federationSetupControls.reopenDescription':
    'Review how each saved model slot matched your local files before restoring.',
  'federationSetupControls.restoringButton': 'Restoring…',
  'federationSetupControls.restoreButton': 'Restore project',
  'federationSetupControls.confidence.content': 'Matched',
  'federationSetupControls.confidence.nameSize': 'Matched (by name)',
  'federationSetupControls.confidence.nameOnly': 'Same name, different file',
  'federationSetupControls.confidence.none': 'Missing',

  // ---- ShareDialog.tsx ---------------------------------------------------
  'shareDialog.titleMulti': 'Share {count} models',
  'shareDialog.titleSingle': 'Share “{model}”',
  'shareDialog.description': 'Anyone with the link can join — no account needed.',
  'shareDialog.loadModelFirst': 'Load a model first, then share it.',
  'shareDialog.anyoneCanLabel': 'Anyone with the link can',
  'shareDialog.accessLevelAriaLabel': 'Access level',
  'shareDialog.role.viewer.label': 'View',
  'shareDialog.role.viewer.hint': 'See the model, cursors, and comments',
  'shareDialog.role.commenter.label': 'Comment',
  'shareDialog.role.commenter.hint': 'Also add issues and markups',
  'shareDialog.role.editor.label': 'Edit',
  'shareDialog.role.editor.hint': 'Also change properties and geometry',
  'shareDialog.linkLabel': 'Link',
  'shareDialog.copied': 'Copied',
  'shareDialog.copyFailed': 'Could not copy the link. Select it in the field and copy it manually.',
  'shareDialog.liveNow': 'Live now',
  'shareDialog.linkExpiryNotice': 'Link expires in 7 days. Anyone with it gets {role} access.',
  'shareDialog.youSuffix': '{name} (you)',
  'shareDialog.guestName': 'Guest',
  'shareDialog.roomCreationFailed':
    'No session was created. Close and reopen this dialog to try again.',
  'shareDialog.shareSkipped.noRecords':
    'Left out of the shared session, no IFC records to share from: {models}.',
  'shareDialog.shareSkipped.allRefused':
    'Nothing here can be shared, no IFC records to share from: {models}.',
  'shareDialog.linkCreationFailed': 'Link creation failed. Check the connection and try again.',
  'shareDialog.joinedViaInvite':
    'You joined via an invite - sharing it forwards the same access. Only the session admin can mint new links.',
  'shareDialog.onlyAdminCanCreate': 'Only the session admin can create invite links for this session.',
  'shareDialog.mintFailedReusing':
    'Could not mint a fresh link - reusing your current invite (same access).',
  'shareDialog.linkField.awaitingScope': 'Choose what to share, then create the link',
  'shareDialog.linkField.awaitingConsent': 'Create the link to share this model',
  'shareDialog.linkField.seedInFlight': 'Link is ready once the upload finishes…',
  'shareDialog.linkField.creatingRoom': 'Creating session…',
  'shareDialog.linkField.generating': 'Generating link…',

  // ---- ShareScopeField.tsx -----------------------------------------------
  'shareScopeField.allPartial': 'All {seedable} of {loaded} loaded models',
  'shareScopeField.allFull': 'All {loaded} loaded models',
  'shareScopeField.roomCarries': {
    one: 'This session carries {count} model.',
    other: 'This session carries {count} models.',
  },
  'shareScopeField.partialCanBeShared':
    '{seedable} of {loaded} loaded models can be shared, each as its own model; a GLB, a point cloud or a model still loading has nothing to put in a session.',
  'shareScopeField.allShared':
    'Every loaded model is shared as its own model, so recipients see the whole workspace.',
  'shareScopeField.onlyActiveShared':
    'Only “{model}” is shared; the other loaded models stay private.',
  'shareScopeField.shareLabel': 'Share',
  'shareScopeField.scopeAriaLabel': 'Share scope',
  'shareScopeField.activeOnly': 'Active model only',
  'shareScopeField.createLink': 'Create link',
  'shareScopeField.uploadNotice':
    'Creating the link uploads the shared model data to the collaboration server, so people with the link can open it.',

  // ---- LoadReportPanel.tsx ------------------------------------------------
  'loadReportPanel.selectAndFrameTitle': 'Select and frame this entity',
  'loadReportPanel.entitySummary':
    '#{productId} {ifcType} — {csgFailures} failure(s), {openings} opening(s)',
  // #9268: one work-budget refusal under its product; {budget} is the engine's meter name.
  'loadReportPanel.budgetRefusal': '{budget}: limit {limit}, reached {reached}; source #{sourceId}',
  'loadReportPanel.tierSuffix': ' · tier {tier}',
  'loadReportPanel.fastModeSuffix': ' · fast mode',
  'loadReportPanel.affectedEntitiesLabel': 'Affected entities',
  'loadReportPanel.title': 'Load report',
  'loadReportPanel.exportJsonTitle': 'Export JSON',
  'loadReportPanel.noModelsLoaded': 'No models loaded.',
  'loadReportPanel.status.unavailable': 'Diagnostics unavailable',
  'loadReportPanel.status.clean': 'Clean',
  'loadReportPanel.status.issuesFound': 'Issues found',
  // #8341: type records the decoder could not read; only their type geometry is affected.
  // One message for the load notice and the report line (eager-bundle budget).
  'loadReportPanel.omittedTypeRecords': {
    one: '"{name}": {count} type definition could not be read, so its type geometry was left out.',
    other: '"{name}": {count} type definitions could not be read, so their type geometry was left out.',
  },
  // #16102: sections authored beyond the solid's line. {drawn} and {written} are lengths with their unit.
  'loadReportPanel.drawnShorter': {
    one: '"{name}": {count} element is drawn shorter than the file says: its sections reach beyond its line. Check where the sections are placed in the program the model comes from.',
    other: '"{name}": {count} elements are drawn shorter than the file says: their sections reach beyond their lines. Check where the sections are placed in the program the model comes from.',
  },
  'loadReportPanel.drawnShorterUnlisted': {
    one: '{count} more entry is not listed. Its element may also be missing or incomplete.',
    other: '{count} more entries are not listed. Their elements may also be missing or incomplete.',
  },
  'loadReportPanel.drawnShorterEntity': '{drawn} of {written} drawn · #{sourceId} in the file',
  "loadReportPanel.unreadableLength": "The length unit in \"{name}\" cannot be read. Its 3D geometry was not drawn. Its properties and hierarchy are still available.",
  "loadReportPanel.invalidLengthFactor": "The length conversion factor in \"{name}\" is invalid. Its 3D geometry was not drawn. Its properties and hierarchy are still available.",
  "loadReportPanel.partialLength": "One or more projects in \"{name}\" have an unusable length unit. Any shapes in those projects are omitted. Other projects can still be displayed.",
  "loadReportPanel.refusedLength": "\"{name}\" has an unusable length unit. The unit cannot be read or its conversion factor is invalid. Its 3D geometry was not drawn. Its properties and hierarchy are still available.",
  "loadReportPanel.unreadableProjectLength": "The length unit for project #{id} in \"{name}\" cannot be read. Check dimensions before using this model.",
  // #14566: {units} lists each unit once, {drawn} is the one the 3D view uses. An unreadable first unit names none.
  'loadReportPanel.mixedLengthUnits':
    '"{name}" holds projects in different length units ({units}). The 3D view draws everything in one unit ({drawn}), so objects of projects in another unit can have the wrong size and position. To see them correctly, open the source files instead.',
  'loadReportPanel.mixedAngleUnits':
    '"{name}" holds projects in different angle units ({units}). The 3D view draws everything in one unit ({drawn}), so arcs and slopes of projects in another unit can be wrong. To see them correctly, open the source files instead.',
  'loadReportPanel.mixedUnitsFirstUnreadable':
    '"{name}" holds projects in different units ({units}), and the first project’s unit cannot be read. The 3D view uses one unit for the whole file, so objects can have the wrong size, position or shape.',
  'loadReportPanel.unreadableUnit': 'unreadable unit',
  'loadReportPanel.unreadableOwnLength':
    '"{name}" holds projects in different units, and the length unit of at least one of them cannot be read. The 3D view draws that project in {drawn}, so its objects can have the wrong size and position. All other projects are drawn in their own unit.',
  'loadReportPanel.unreadableOwnAngle':
    '"{name}" holds projects in different units, and the angle unit of at least one of them cannot be read. The 3D view draws that project in {drawn}, so its arcs and slopes can be wrong. All other projects are drawn in their own unit.',

  // ---- GeometryModeBanner.tsx ---------------------------------------------
  'geometryModeBanner.detailPinRemoved': 'Detail pin removed',
  'geometryModeBanner.fastEnabled': 'Fast geometry enabled',
  'geometryModeBanner.exactEnabled': 'Exact geometry enabled',
  'geometryModeBanner.reloadHint': 'Reload model to apply the new setting.',
  'geometryModeBanner.reloadButton': 'Reload',
  'geometryModeBanner.dismissAriaLabel': 'Dismiss reload reminder',

  // ---- FilterRuleControls.tsx ---------------------------------------------
  'filterRuleControls.combinatorTitle': 'AND requires every rule to match. OR matches any rule.',
  'filterRuleControls.filterDimensionLabel': 'Filter dimension',
  'filterRuleControls.addRuleDefaultLabel': 'Add rule',

  // ---- GeometryAxisRow.tsx -------------------------------------------------
  'geometryAxisRow.decreaseAriaLabel': 'Decrease {label}',
  'geometryAxisRow.increaseAriaLabel': 'Increase {label}',

  // ---- EntityContextMenu.tsx (shortcut-hinted items + DuplicateItems)
  'entityContextMenu.entityActions': 'Entity actions',
  'entityContextMenu.canvasActions': 'Canvas actions',
  'entityContextMenu.duplicateDefaultTitle': 'Duplicate one bbox-width along +X (default)',
  'entityContextMenu.duplicateLabel': 'Duplicate',
  'entityContextMenu.duplicateDirectionLabel': 'Duplicate in direction',
  'entityContextMenu.hide': 'Hide',
  'entityContextMenu.transparent': 'Make transparent / solid',
  'entityContextMenu.opacity': 'Opacity',
  'entityContextMenu.opacityLevel': '{percent}% opacity',
  'entityContextMenu.setBasket': 'Set Collection',
  'entityContextMenu.addToBasket': 'Add to Collection',
  'entityContextMenu.removeFromBasket': 'Remove from Collection',
  'entityContextMenu.saveBasketView': 'Save Collection View',
  'entityContextMenu.selectAllType': 'Select all {type}',
  'entityContextMenu.selectSameStorey': 'Select same storey',
  'entityContextMenu.exportAnonymized': 'Export anonymized…',
  'entityContextMenu.deleteEntity': 'Delete entity',
  'entityContextMenu.duplicateXPlus': 'Duplicate +X (east)',
  'entityContextMenu.duplicateXMinus': 'Duplicate −X (west)',
  'entityContextMenu.duplicateYPlus': 'Duplicate +Y (north)',
  'entityContextMenu.duplicateYMinus': 'Duplicate −Y (south)',
  'entityContextMenu.duplicateZPlus': 'Duplicate +Z (up)',
  'entityContextMenu.duplicateZMinus': 'Duplicate −Z (down)',

  // ---- TextAnnotationEditor.tsx ---------------------------------------------
  'textAnnotationEditor.placeholder': 'Type annotation text...',
  'textAnnotationEditor.inputLabel': 'Annotation text',
  'textAnnotationEditor.hint': 'Enter to confirm · Shift+Enter for newline · Esc to cancel',

  // ---- presence/PeerPresenceLayer.tsx -----------------------------------------
  'peerPresenceLayer.cursorsAriaLabel': 'Collaborator cursors',
  'peerPresenceLayer.guestName': 'Guest',
  'peerPresenceLayer.nameWithTool': '{name} — {tool}',

  // ---- BottomStrip.tsx / BottomStripHeader.tsx --------------------------------
  'bottomStrip.gripTitle': 'Drag to float · drag onto another screen to pop out',
  'bottomStrip.tabListAriaLabel': 'Open bottom panels',
  'bottomStrip.closeTabAriaLabel': 'Close {name}',
  'bottomStrip.maximize': 'Maximize',
  'bottomStrip.restore': 'Restore',
  // Side-by-side 2D/3D layout preset (#5515) — Drawing-only toggle.
  'bottomStrip.dockBeside': 'Dock beside 3D view',
  'bottomStrip.dockBelow': 'Dock below 3D view',

  // ---- SaveMarkupToModelButton.tsx -------------------------------------------
  'saveMarkupToModelButton.menuItemLabel': 'Save Markup to Model',

  // ---- ExportChangesButton.tsx -----------------------------------------------
  'exportChangesButton.buttonLabel': 'Export modified IFC…',
  'exportChangesButton.tooltipMulti': 'Export modified IFC… for {models} models ({count} changes)',
  'exportChangesButton.tooltipSingle': {
    one: 'Export modified IFC… with {count} change applied',
    other: 'Export modified IFC… with {count} changes applied',
  },
  'exportChangesButton.warningsTitle': 'Exported with warnings',
  'exportChangesButton.warningsDescription': {
    one: 'The export was saved, but it changed or left out something. It gave {countDisplay} warning:',
    other: 'The export was saved, but it changed or left out something. It gave {countDisplay} warnings:',
  },

  // ---- SearchableSelect.tsx ---------------------------------------------------
  'searchableSelect.defaultPlaceholder': 'Select...',
  'searchableSelect.searchPlaceholder': 'Search...',
  'searchableSelect.filterOptionsLabel': 'Filter options',
  'searchableSelect.noMatches': 'No matches',
} satisfies Record<string, TranslationValue>;
