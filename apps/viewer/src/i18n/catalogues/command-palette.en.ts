/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The Ctrl/Cmd+K command palette (`CommandPalette.tsx`, #4918 slice 3):
 * every static command label, the category headers browse mode groups by,
 * and the dialog's own chrome (search placeholder, empty state, footer
 * hints, aria-label).
 *
 * Deliberately NOT covered, same reasoning as slice 2's shared-commands
 * catalogue:
 *  - Recent-file entries (`file:recent:*`) — the label IS the filename.
 *  - Script-template entries (`auto:*`) — label/keywords come from
 *    `SCRIPT_TEMPLATES`, user-authored automation content, not UI copy.
 *  - Tour entries (`tour:*`) — the label wraps `tour.title` from
 *    `TOUR_REGISTRY`; only the "Tour: " wrapper and the "{minutes} min"
 *    detail are catalogued here, the registry resolves the title through the shared tours catalogue.
 *  - Extension-contributed entries (`ext:*`) — `payload.title`, sourced
 *    from the extension registry at runtime, not a literal in this repo.
 *  - Built-in panel rows resolve their names from the workspace panel registry
 *    so the palette, rail, and ribbon display the same name.
 */
export const commandPaletteEn = {
  "commandPalette.vis.resetFilters.label": "Reset visibility filters",
  "commandPalette.vis.resetFilters.detail": "Keep selection and collection",
  "commandPalette.vis.resetFilters.aliases": "reset visibility filters restore visibility without clearing selection",
  "commandPalette.availability.noVisibilityFilters": "No visibility filters to reset",

  "commandPalette.errorReport.label": "Review error report…",
  "commandPalette.errorReport.aliases": "report error bug failed load report help improve resume recent report pending report",
  "commandPalette.paths.errorReport": "Error report → existing invitation first; otherwise recent or pending report → review, attachment consent, send",
  "commandPalette.availability.errorReportHost": "Error reporting is not available in this viewer.",
  "commandPalette.availability.errorReportContext": "No eligible error or retained report reference. A report invitation appears after a reportable error.",
  "commandPalette.paths.properties": "Select entity → Edit mode → Properties → edit properties, add or reassign; Location zones above tabs → volume split for straddling elements",
  "commandPalette.paths.tree": "Hierarchy → model tags; multiple models in Spatial mode → tag grouping, isolate tagged models; storey sort, exploded gap, source sync and changed-model removal",
  "commandPalette.paths.learn": "Learn → Get started / Layers tours → load demo projects",
  "commandPalette.paths.about": "About → version, privacy, dependencies, MCP playground",
  "commandPalette.view.orientation.front-left-top": "View from front / left / top",
  "commandPalette.view.orientation.front-top": "View from front / top",
  "commandPalette.view.orientation.front-right-top": "View from front / right / top",
  "commandPalette.view.orientation.front-left": "View from front / left",
  "commandPalette.view.orientation.front-right": "View from front / right",
  "commandPalette.view.orientation.front-left-bottom": "View from front / left / bottom",
  "commandPalette.view.orientation.front-bottom": "View from front / bottom",
  "commandPalette.view.orientation.front-right-bottom": "View from front / right / bottom",
  "commandPalette.view.orientation.back-right-top": "View from back / right / top",
  "commandPalette.view.orientation.back-top": "View from back / top",
  "commandPalette.view.orientation.back-left-top": "View from back / left / top",
  "commandPalette.view.orientation.back-right": "View from back / right",
  "commandPalette.view.orientation.back-left": "View from back / left",
  "commandPalette.view.orientation.back-right-bottom": "View from back / right / bottom",
  "commandPalette.view.orientation.back-bottom": "View from back / bottom",
  "commandPalette.view.orientation.back-left-bottom": "View from back / left / bottom",
  "commandPalette.view.orientation.right-top": "View from right / top",
  "commandPalette.view.orientation.right-bottom": "View from right / bottom",
  "commandPalette.view.orientation.left-top": "View from left / top",
  "commandPalette.view.orientation.left-bottom": "View from left / bottom",
  "commandPalette.paths.panels.bcf": "BCF → server connect review topics viewpoints comments import export",
  "commandPalette.paths.panels.ids": "Validation → IDS requirements results; IDS Studio → author specifications facets",
  "commandPalette.paths.panels.clash": "Clash → rules matrix clearance run saved reports results",
  "commandPalette.paths.panels.compare": "Compare → models revisions matching tolerances results saved reports",
  "commandPalette.paths.panels.quantify": "Lists → columns filter CSV; Schedule → tasks playback; Cost → rates quantities estimate",
  "commandPalette.paths.panels.drawing": "Drawings → Overrides Sheet Underlays Scan; title block PDF DXF registration",
  "commandPalette.paths.panels.appearance": "Appearance → textures image PDF crop scale calibration UV projection",
  "commandPalette.paths.panels.clouds": "Point clouds → scan registration alignment classification deviation outline",

  "commandPalette.paths.section": "Section toolbar → Cap → fill hatch; distance → step zoom; Views → save restore clear cuts; plane menu → rename duplicate reverse remove resume",
  "commandPalette.paths.modelPlan": "Model workspace → plan beside 3D → Plan Split 3D layout storey fit grid",
  "commandPalette.paths.retainedReport": "Retained geometry chip → report → refused products engine details reload with exact kernel",
  "commandPalette.availability.retainedReport": "Load a model with a retained geometry report in a supported build.",

  "commandPalette.paths.settings.general": "Settings General → theme, hover helpers, IFC federation, LandXML georeferencing",
  "commandPalette.paths.settings.display": "Settings Display → navigation preset Default Navisworks Trackpad, SpaceMouse, performance statistics",
  "commandPalette.paths.settings.performance": "Settings Performance → worker overrides, workers tier, reset overrides; kernel only in supported builds",
  "commandPalette.paths.settings.collaboration": "Settings Collaboration → display name, save name",
  "commandPalette.paths.settings.feature-flags": "Settings Feature Flags → OCI Registry",
  "commandPalette.paths.settings.privacy": "Settings → Privacy → analytics consent, local action log export and clear, personal prompt overlay",
  "commandPalette.paths.measure": "Measure toolbar → Distance Polyline Angle Radius Point; Angle → points edges faces; Geo XYZ → geographic reference",
  "commandPalette.paths.measurePanel": "Measurements panel → List Point Qty Centreline; List → clear all confirmation; Point → coordinates reference offset; Qty → selection quantities area volume weight",
  "commandPalette.paths.sectionAdd": "Section toolbar → Add Down Front Side Face Box Alignment; face pick; alignment chooser",
  "commandPalette.paths.search.filter": "Advanced search → Filter → rules groups properties operators select isolate hide results",
  "commandPalette.paths.search.filterHint": "Advanced search → Filter · rules and groups",
  "commandPalette.paths.search.libraries": "Advanced search → Libraries → native libraries saved filters lenses IDS BCF reports profiles",
  "commandPalette.paths.basepoints": "Show model basepoints origin coordinates IFC zero",
  "commandPalette.availability.sectionLimit": "Remove a cutting plane to make room for another.",
  "commandPalette.availability.sectionBounds": "Load geometry with bounds, or select geometry with bounds, to fit a section box.",

  "commandPalette.elements.entityActions": "Selected entity actions…",
  "commandPalette.aliases.entityActions": "Copy GlobalId select same type storey duplicate X Y Z positive negative delete anonymized selection export",
  "commandPalette.model.array": "Array selected elements…",
  "commandPalette.model.move": "Move selected elements…",
  "commandPalette.model.rotate": "Rotate selected elements…",
  "commandPalette.model.copy": "Copy selected elements",
  "commandPalette.model.paste": "Paste elements at cursor…",
  "commandPalette.model.pasteInPlace": "Paste elements in place on current storey",
  "commandPalette.model.storeyUp": "Work on storey above",
  "commandPalette.model.storeyDown": "Work on storey below",
  "commandPalette.availability.workspace": "Open the Model workspace first",
  "commandPalette.availability.storeyBoundary": "No next storey in this direction",
  "commandPalette.availability.copyTarget": "Select elements with a copyable placement; hosted elements need their host",
  "commandPalette.availability.textSelection": "Clear the selected page text before copying elements",
  "commandPalette.availability.rendererEntity": "Select a resolvable element in the model; a property-only reference cannot open entity actions",
  "commandPalette.availability.world": "Enable the available 3D world context first",
  "commandPalette.file.newBlank.label": "New blank model",
  "commandPalette.file.newBlank.keywords": "new blank empty model create wall",
  "commandPalette.file.cancelLoad.label": "Cancel model load",
  "commandPalette.file.cancelLoad.keywords": "cancel stop abort loading",
  "commandPalette.file.retryLoad.label": "Retry failed load",
  "commandPalette.file.retryLoad.keywords": "retry failed error reload",
  "commandPalette.file.dismissLoadError.label": "Dismiss load error",
  "commandPalette.file.dismissLoadError.keywords": "dismiss clear close error",
  "commandPalette.availability.blankSession": "Start blank requires an empty session; close the current model first",
  "commandPalette.availability.noLoad": "No matching load is still running",
  "commandPalette.availability.noLoadError": "No load error to recover from",
  "commandPalette.availability.loadErrorReplaced": "The load error changed; choose the current recovery action",
  "commandPalette.availability.noLoadRetry": "This load error has no available retry",
  'commandPalette.paths.panels.assistant': 'Conversations · Recipes · Preferences · Proposal reviews',
  'commandPalette.paths.panels.semantic': 'Identity · Profiles · Sources · Workspace · Projection',
  'commandPalette.paths.panels.script': 'Import · Export · Promote to tool',
  'commandPalette.paths.panels.chat': 'Model · API keys · Attachments · Code actions',
  'commandPalette.extension.conditions': 'This tool’s conditions are not met. Check the model or selection requirement shown beside its owner.',
  'commandPalette.extension.busy': 'Wait for the current extension export to finish',
  'commandPalette.availability.undo': 'No workspace edits to undo',
  'commandPalette.availability.redo': 'No workspace edits to redo',
  'commandPalette.aliases.bulk': 'bulk properties query set attribute construction stage',
  'commandPalette.aliases.import': 'CSV spreadsheet data mapping import',
  'commandPalette.aliases.classes': 'class visibility spaces openings annotations grids merge layers fast exact geometry',
  'commandPalette.availability.refresh': 'Reopen every model with a live file handle to refresh',
  'commandPalette.availability.gpuChecking': 'Wait for the WebGPU check to finish',
  'commandPalette.availability.gpu': 'WebGPU is unavailable — see the welcome screen for help',
  'commandPalette.availability.reopen': 'Reopen the file from disk; the cached copy is no longer available',
  'commandPalette.availability.editor': 'Requires editor access',
  'commandPalette.availability.feature': 'Unavailable in this configuration',
  'commandPalette.availability.selection': 'Select elements in the viewer first',
  'commandPalette.availability.entity': 'Select an IFC entity first',
  'commandPalette.availability.ifc': 'Load a model with IFC data first',
  'commandPalette.availability.model': 'Load a model first',
  'commandPalette.availability.camera': 'Wait for the viewer camera to be ready',
  'commandPalette.availability.workplane': 'Choose a valid modeling workplane first',
  'commandPalette.availability.schedule': 'Create or import a schedule first',
  'commandPalette.availability.host': 'This tool is not available in the current view',
  'commandPalette.availability.loading': 'Wait for model loading to finish',
  'commandPalette.state.on': 'On',
  'commandPalette.state.off': 'Off',

  // ── File ──
  'commandPalette.file.open.label': 'Open File',
  'commandPalette.file.saveFederationSetup.label': 'Save Federation Setup',
  'commandPalette.file.openFederationSetup.label': 'Open Federation Setup',
  'commandPalette.file.modelTags.label': 'Model Tags',

  // ── View ──
  'commandPalette.view.home.label': 'Home',
  'commandPalette.view.fit.label': 'Fit All',
  'commandPalette.view.frame.label': 'Frame Selection',
  'commandPalette.view.stacked.label': 'Level — Stacked',
  'commandPalette.view.exploded.label': 'Level — Exploded',
  'commandPalette.view.solo.label': 'Level — Solo',
  'commandPalette.view.projection.label': 'Projection',
  'commandPalette.view.top.label': 'Top View',
  'commandPalette.view.bottom.label': 'Bottom View',
  'commandPalette.view.front.label': 'Front View',
  'commandPalette.view.back.label': 'Back View',
  'commandPalette.view.left.label': 'Left View',
  'commandPalette.view.right.label': 'Right View',
  'commandPalette.view.world.label': 'Toggle 3D World Context',
  'commandPalette.view.spacemouse.label': 'SpaceMouse',

  // ── Tools ──
  'commandPalette.tool.select.label': 'Select',
  'commandPalette.tool.walk.label': 'Walk',
  'commandPalette.tool.walkFromPoint.label': 'Walk from a point',
  'commandPalette.tool.reposition.label': 'Reposition models',
  'commandPalette.tool.measure.label': 'Measure',
  'commandPalette.tool.section.label': 'Section',
  'commandPalette.tool.annotate.label': 'Annotate',
  'commandPalette.tool.wall.label': 'Draw walls',
  'commandPalette.tool.slab.label': 'Draw slabs',
  'commandPalette.tool.roof.label': 'Draw roofs',
  'commandPalette.tool.column.label': 'Place columns',
  'commandPalette.tool.beam.label': 'Draw beams',
  'commandPalette.tool.editMode.label': 'Toggle Edit Mode',
  'commandPalette.tool.split.label': 'Split selected entity',
  'commandPalette.tool.extensionsAuthor.label': 'Author an extension…',

  // ── Visibility ──
  'commandPalette.vis.hide.label': 'Hide Selection',
  'commandPalette.vis.setBasket.label': 'Set Collection from Selection',
  'commandPalette.vis.addBasket.label': 'Add to Collection',
  'commandPalette.vis.removeBasket.label': 'Remove from Collection',
  'commandPalette.vis.toggleBasket.label': 'Toggle Collection Visibility',
  'commandPalette.vis.saveBasketView.label': 'Save Collection as View',
  'commandPalette.vis.togglePresentation.label': 'Toggle Collection Presentation Dock',
  'commandPalette.vis.clearBasket.label': 'Clear Collection',
  'commandPalette.vis.spaces.label': 'Spaces',
  'commandPalette.vis.spatialZones.label': 'Spatial Zones',
  'commandPalette.vis.openings.label': 'Openings',
  'commandPalette.vis.site.label': 'Site',
  'commandPalette.vis.ifcAnnotations.label': 'Annotations',
  'commandPalette.vis.ifcGrid.label': 'Grids',
  'commandPalette.availability.structural': 'Load a model with structural analysis data.',
  'commandPalette.vis.structuralView.label': 'Cycle analytical / physical / both models',
  'commandPalette.vis.structuralGlyphs.label': 'Supports & loads',
  'commandPalette.vis.resetColors.label': 'Reset Colors',

  // ── Panels ──
  'commandPalette.panel.chat.label': 'AI Chat',
  'commandPalette.panel.agentBridge.label': 'Connect local agent…',
  'commandPalette.panel.flavors.label': 'Manage profiles…',
  'commandPalette.sidebar.toggle.label': 'Toggle Sidebar',
  'commandPalette.sidebar.collapse.label': 'Collapse Sidebar to Icons',
  'commandPalette.sidebar.customize.label': 'Customize Sidebar…',
  'commandPalette.sidebar.reset.label': 'Reset Layout',

  // ── Schedule / 4D ──
  'commandPalette.schedule.generate.label': 'Generate Schedule from Storeys…',
  'commandPalette.schedule.toggleAnimation.label': 'Toggle 4D Construction Animation',
  'commandPalette.schedule.reset.label': 'Reset Schedule (Clear 4D Data)',

  // ── Export ──
  // Every other Export row reads `exportCommands.*.menuLabel` from the
  // toolbar registry (#5601); CSV is flattened to one row per table here.
  'commandPalette.export.csvEntities.label': 'Export CSV: Entities',
  'commandPalette.export.csvProperties.label': 'Export CSV: Properties',
  'commandPalette.export.csvQuantities.label': 'Export CSV: Quantities',
  'commandPalette.export.csvSpatial.label': 'Export CSV: Spatial',
  'commandPalette.export.unavailable': 'Nothing to export yet. Load a model first.',

  // ── Preferences ──
  'commandPalette.pref.theme.label': 'Theme',
  "commandPalette.search.inline.label": "Quick search",
  "commandPalette.search.inline.aliases": "inline recent queries history clear filters next previous cycle",
  'commandPalette.pref.tooltips.label': 'Hover Tooltips',
  'commandPalette.pref.hoverOutline.label': 'Hover Outline',
  'commandPalette.pref.settings.label': 'Settings…',

  // ── Learn ──
  'commandPalette.learn.hub.label': 'Open Learn Hub',
  'commandPalette.tour.label': 'Tour: {title}',
  'commandPalette.tour.minutes': '{minutes} min',

  // ── Chrome ──
  'commandPalette.ariaLabel': 'Command palette',
  'commandPalette.searchAriaLabel': 'Search commands',
  'commandPalette.searchPlaceholder': 'What do you need?',
  'commandPalette.escKey': 'Esc',
  'commandPalette.noResults': 'No results',
  'commandPalette.noResultsHint': 'Try a different name or keyword.',
  'commandPalette.clearSearch': 'Clear search',
  'commandPalette.footer.navigate': 'navigate',
  'commandPalette.footer.run': 'run',
  'commandPalette.footer.close': 'close',

  // ── Category headers (browse mode) ──
  'commandPalette.category.recent': 'Recent',
  'commandPalette.category.file': 'File',
  'commandPalette.category.view': 'View',
  'commandPalette.category.tools': 'Tools',
  'commandPalette.category.visibility': 'Visibility',
  'commandPalette.category.panels': 'Panels',
  'commandPalette.category.export': 'Export',
  'commandPalette.category.automation': 'Automation',
  'commandPalette.category.preferences': 'Preferences',
  'commandPalette.category.extensions': 'Extensions',
  'commandPalette.category.learn': 'Learn',
  'commandPalette.tool.deriveStructural.label': 'Derive structural analysis model',
  'commandPalette.vis.structural.both.label': 'Structural view: both models',
  'commandPalette.vis.structural.analytical.label': 'Structural view: analytical model only',
  'commandPalette.vis.structural.physical.label': 'Structural view: physical model only',
  'commandPalette.availability.structuralDerivable': 'Load a model with structural analysis data, or create one with Derive structural analysis model.',
} as const satisfies Record<string, TranslationValue>;
