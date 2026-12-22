/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Workspace-panel registry (issues #1200 / #1201 / #1208).
 *
 * Single source of truth for the panels the unified sidebar switches
 * between, floats, and pops out. Each entry carries its id, labels, icon,
 * a task `group` shared by panel surfaces and a `prefersWide`
 * hint (code/table/timeline panels want a wider sidebar + bigger pop-out).
 *
 * The panel switcher, the activity bar, the keyboard shortcuts (Alt+N by
 * array index — DO NOT reorder the first seven, that mapping shipped in
 * #1200), the floating-panel host and the pop-out windows all read this.
 * The actual panel components are mapped from an id by `renderPanelBody`,
 * which keeps this module free of heavy imports.
 */

// lucide only, never `@/icons`: the store imports this module, so it sits in
// the viewer-embed bundle too, which has no unplugin-icons resolver for the
// `~icons/viewer/*` virtual modules (#6315 broke that build).
import { BarChart3, Bot, Box, CalendarRange, ChartLine, ClipboardCheck, ClipboardPen, Cloud, Coins, Crosshair, DraftingCompass, FileText, FileWarning, GitBranch, GitCompareArrows, Globe, History, Info, Leaf, Link2, Layers as LayersIcon, ListChecks, ListTree, MessageSquare, Move3d, Paintbrush, Palette, PencilRuler, Presentation, Puzzle, Ruler, Scan, Sun, SunDim, Table2, Terminal, type LucideIcon, Users, Workflow } from 'lucide-react';
import type { TranslationKey } from '@/i18n';
import { RenderPanelIcon } from '@/components/viewer/render-panel-icon';

/** Every panel reachable from the unified sidebar rail. `properties` is the
 *  Properties panel (the right pane's default fallback). Each panel opens in
 *  its home {@link WorkspacePanelDef.region} — `side` panels in the right pane,
 *  `bottom` panels (Script / Schedule / Lists) in the bottom strip, and the
 *  `left` panel (Hierarchy) in the left navigation slot (#1267). */
export type WorkspacePanelId =
  | 'hierarchy'
  | 'properties'
  | 'compare'
  | 'bcf'
  | 'validation'
  | 'lens'
  | 'clash'
  | 'extensions'
  | 'sources'
  | 'script'
  | 'gantt'
  | 'lists'
  | 'collab'
  | 'layers'
  | 'zones'
  | 'loadReport'
  | 'appearance'
  | 'charts'
  | 'flow'
  | 'document'
  | 'cost'
  | 'solarAnalysis'
  | 'environment'
  | 'render'
  | 'drawing'
  | 'pointclouds'
  | 'measurements'
  | 'placement'
  | 'presentation'
  | 'changes'
  | 'model'
  | 'changeSets'
  | 'semantic'
  | 'review'
  | 'assistant'
  | 'idsStudio'
  | 'influx'
  | 'lca'
  | 'site';

/** Shared task grouping for the rail, ribbon panel browser, and palette commands (#5873). */
export type PanelGroup = 'coordinate' | 'check' | 'quantify' | 'publish' | 'site' | 'author' | 'automate';

export const PANEL_GROUPS = [
  { id: 'coordinate', labelKey: 'shellChrome.panelGroups.coordinate', descriptionKey: 'shellChrome.panelGroups.coordinateSummary' },
  { id: 'check', labelKey: 'shellChrome.panelGroups.check', descriptionKey: 'shellChrome.panelGroups.checkSummary' },
  { id: 'quantify', labelKey: 'shellChrome.panelGroups.quantify', descriptionKey: 'shellChrome.panelGroups.quantifyDescription' },
  { id: 'publish', labelKey: 'shellChrome.panelGroups.publish', descriptionKey: 'shellChrome.panelGroups.publishDescription' },
  { id: 'site', labelKey: 'shellChrome.panelGroups.site', descriptionKey: 'shellChrome.panelGroups.siteSummary' },
  { id: 'author', labelKey: 'shellChrome.panelGroups.author', descriptionKey: 'shellChrome.panelGroups.authorDescription' },
  { id: 'automate', labelKey: 'shellChrome.panelGroups.automate', descriptionKey: 'shellChrome.panelGroups.automateDescription' },
] as const satisfies readonly { id: PanelGroup; labelKey: TranslationKey; descriptionKey: TranslationKey }[];

/** Everyday panels pinned by default on the desktop activity rail, keeping core
 *  inspection, triage, issues, lists, and measurement one click away. */
export const CURATED_RAIL_IDS: readonly WorkspacePanelId[] = [
  'hierarchy',
  'properties',
  'review',
  'bcf',
  'lists',
  'measurements',
];

export function panelGroupDefinition(id: PanelGroup): (typeof PANEL_GROUPS)[number] {
  const definition = PANEL_GROUPS.find((group) => group.id === id);
  if (!definition) throw new Error(`Unknown panel group ${id}`);
  return definition;
}

/** Where a panel docks when opened from the rail. `left` is the dedicated
 *  hierarchy navigation slot, toggled via `leftPanelCollapsed` (#1267). */
export type PanelRegion = 'side' | 'bottom' | 'left';

export interface WorkspacePanelDef {
  id: WorkspacePanelId;
  /** One name for every panel surface, translated at the rendering boundary. */
  titleKey: TranslationKey;
  Icon: LucideIcon;
  /** Task group shared by the rail, ribbon, and panel commands. */
  group: PanelGroup;
  /** Home dock: the right pane (`side`) or the bottom strip (`bottom`). */
  region: PanelRegion;
  /** Wider default pop-out / float size for content-heavy panels. */
  prefersWide?: boolean;
}

export const WORKSPACE_PANELS: readonly WorkspacePanelDef[] = [
  // Alt+1..9 / Alt+0 — order frozen since #1200 for the first seven.
  { id: 'properties', titleKey: 'properties.panel.title', Icon: Info, group: 'coordinate', region: 'side' },
  { id: 'compare', titleKey: 'comparePanel.panel.title', Icon: GitCompareArrows, group: 'check', region: 'side' },
  { id: 'bcf', titleKey: 'bcf.panel.title', Icon: MessageSquare, group: 'check', region: 'side' },
  // Renamed from 'ids' (#5138): the panel now covers both IDS validation and
  // rule-based information validation. Supersede = delete — `migratePanelId`
  // below is the only place the retired id is still spelled out.
  { id: 'validation', titleKey: 'validationPanel.title', Icon: ClipboardCheck, group: 'check', region: 'side' },
  { id: 'lens', titleKey: 'lensPanel.title', Icon: Palette, group: 'check', region: 'side' },
  { id: 'clash', titleKey: 'clashPanel.title', Icon: Crosshair, group: 'check', region: 'side' },
  { id: 'extensions', titleKey: 'extensionsFlavors.extensionsPanel.heading', Icon: Puzzle, group: 'automate', region: 'side' },
  // Bottom-strip panels — launched from the rail, open at the bottom by default.
  { id: 'script', titleKey: 'scriptPanel.header.defaultTitle', Icon: Terminal, group: 'automate', region: 'bottom', prefersWide: true },
  { id: 'gantt', titleKey: 'workspacePanels.bottom.gantt', Icon: CalendarRange, group: 'quantify', region: 'bottom', prefersWide: true },
  { id: 'lists', titleKey: 'lists.panel.title', Icon: Table2, group: 'quantify', region: 'bottom', prefersWide: true },
  // Left-slot nav panel (#1267), APPENDED so the frozen Alt+1..0 mapping above
  // is untouched (it gets no Alt shortcut). Its default *display* position is the
  // top of the rail (see DEFAULT_ORDER in sidebarSlice); the activity bar toggles
  // its left slot via `leftPanelCollapsed` rather than the right-pane flags.
  { id: 'hierarchy', titleKey: 'hierarchy.panel.title', Icon: ListTree, group: 'coordinate', region: 'left' },
  // Collaboration room roster (link-based multiuser). APPENDED so the frozen
  // Alt+1..0 mapping stays intact (no Alt shortcut). The activity bar hides it
  // while the collab feature flag is off (see ActivityBar).
  { id: 'collab', titleKey: 'workspacePanels.panel.collab', Icon: Users, group: 'coordinate', region: 'side' },
  // Cloud sources (CDE integrations). APPENDED — no Alt shortcut. Always on
  // the rail; providers that failed to register are reported inside the panel.
  { id: 'sources', titleKey: 'sources.sourcesPanel.title', Icon: Cloud, group: 'coordinate', region: 'side' },
  // IFCX layer stack + per-layer diff (#1717). APPENDED so the frozen
  // Alt+1..0 mapping stays intact (no Alt shortcut). The activity bar only
  // surfaces it while a federated layer stack is loaded.
  { id: 'layers', titleKey: 'workspacePanels.panel.layers', Icon: LayersIcon, group: 'coordinate', region: 'side' },
  // Location zones (construction sections / takt areas, #1810). APPENDED so
  // the frozen Alt+1..0 mapping stays intact (no Alt shortcut).
  { id: 'zones', titleKey: 'zonesPanel.header.title', Icon: Box, group: 'quantify', region: 'side' },
  // Flag-free like 'zones' above (#1869 precedent) — no dedicated
  // `loadReportPanelVisible` boolean; `openWorkspacePanel`'s generic
  // non-SIDEBAR_PANEL_FLAGS branch adopts it directly (issue #3927).
  { id: 'loadReport', titleKey: 'loadReportPanel.title', Icon: FileWarning, group: 'check', region: 'side' },
  { id: 'appearance', titleKey: 'appearance.panelView.heading', Icon: Paintbrush, group: 'publish', region: 'side' },
  // Charts bound to the model, bidirectional with the 3D view (#3944). Bottom
  // strip like Lists / Schedule; the table in `bottom-panels.ts` carries it.
  { id: 'charts', titleKey: 'workspacePanels.bottom.charts', Icon: BarChart3, group: 'quantify', region: 'bottom', prefersWide: true },
  // Node-graph editor over the SDK (#5167): the same `*.flow.json` the CLI runs. Bottom strip, table-driven like Charts.
  { id: 'flow', titleKey: 'flowPanel.title', Icon: Workflow, group: 'automate', region: 'bottom', prefersWide: true },
  // A free-form page over the model — text with bindings, logos, charts, BCF topics — printed to PDF (#4594).
  { id: 'document', titleKey: 'workspacePanels.bottom.document', Icon: FileText, group: 'publish', region: 'bottom', prefersWide: true },
  // Read-only IFC 5D cost inspector: schedule/item tree + detail (#4858). APPENDED
  // so the frozen Alt+1..0 mapping stays intact (no Alt shortcut). Flag-free
  // like 'zones'/'loadReport' above (#1869 precedent) — docks in the right
  // pane, no dedicated costPanelVisible boolean or bottom-strip wiring.
  { id: 'cost', titleKey: 'costPanel.title', Icon: Coins, group: 'quantify', region: 'side', prefersWide: true },
  // Environment — sky, lighting presets and the sun-path study (#5506: the
  // docked side panel that replaced the floating "Sun & Sky" panel).
  // APPENDED so the frozen Alt+1..0 mapping stays intact (no Alt shortcut).
  // Flag-free like 'zones'/'loadReport'/'cost' above (#1869 precedent) —
  // docks in the right pane, no dedicated envPanelOpen visibility flag.
  { id: 'solarAnalysis', titleKey: 'solarAnalysis.title', Icon: SunDim, group: 'site', region: 'side', prefersWide: true },
  { id: 'environment', titleKey: 'viewportLighting.sunSkyPanel.header.title', Icon: Sun, group: 'site', region: 'side' },
  // The 2D drawing of the current section (#5493): docks in the bottom strip
  // instead of floating over the 3D view, so it can float or pop out like any
  // other panel. APPENDED (no Alt shortcut); its runtime is DrawingRuntimeHost.
  { id: 'drawing', titleKey: 'section2d.heading', Icon: PencilRuler, group: 'publish', region: 'bottom', prefersWide: true },
  // Point cloud rendering controls + BIM<->scan deviation heatmap (#5507).
  // Replaces the floating `PointCloudPanel` card that used to sit at
  // `bottom-4 left-4`, colliding with the axis/scale cluster there. Flag-free
  // like 'zones'/'loadReport'/'cost' above (#1869 precedent) — driven purely
  // by `sidebarActivePanel`, no dedicated visibility boolean. APPENDED so the
  // frozen Alt+1..0 mapping stays intact (no Alt shortcut). The activity bar
  // keeps its rail icon available before an asset loads; the panel explains
  // what to load. The Session icon still follows the collaboration flag.
  { id: 'pointclouds', titleKey: 'pointCloudPanel.title', Icon: Scan, group: 'site', region: 'side' },
  // The Measure tool's LIST / POINT / QTY readouts (#5502): they used to expand
  // out of a floating card over the model; the tool's bar now lives on the
  // HUD and opens this docked panel instead. Flag-free like 'environment' /
  // 'pointclouds' (#1869 precedent). APPENDED so the frozen Alt+1..0 mapping
  // stays intact (no Alt shortcut).
  { id: 'measurements', titleKey: 'measure.panel.title', Icon: Ruler, group: 'quantify', region: 'side' },
  // Local reposition + georeference editing (#5505): replaces the floating
  // `RepositionPanel` (`absolute top-32 right-4`) and the floating
  // `CesiumPlacementEditor` card with one docked panel, Local / Georeference
  // tabs. Flag-free like 'zones'/'loadReport'/'cost'/'pointclouds' above
  // (#1869 precedent) — driven by `repositionOpen` / `cesiumPlacementEditMode`,
  // no dedicated visibility boolean. APPENDED so the frozen Alt+1..0 mapping
  // stays intact (no Alt shortcut). The gizmos stay scene overlays.
  { id: 'placement', titleKey: 'placementPanel.title', Icon: Move3d, group: 'site', region: 'side' },
  // One entry point for model location, placement, nearby context and its
  // display environment. Appended to preserve the shipped Alt+digit mapping.
  { id: 'site', titleKey: 'ribbon.view.siteGroup', Icon: Globe, group: 'site', region: 'side', prefersWide: true },
  // A filmstrip of saved basket views (#5508). Replaces `BasketPresentationDock`,
  // which drew an always-on "Presentation 0" pill at the viewport's
  // bottom-center even with an empty basket, and opened as its own
  // draggable / resizable floating card. Bottom strip like Charts/Document/
  // Flow/Drawing above — table-driven; the bottom-strip flag it reuses is
  // `basketPresentationVisible` (`lib/panels/bottom-panels.ts`), unchanged
  // from the floating dock so saved views and their transitions are
  // unaffected. APPENDED so the frozen Alt+1..0 mapping stays intact (no Alt
  // shortcut). Entry points: View -> Presentation and the rail Panels directory.
  { id: 'presentation', titleKey: 'workspacePanels.panel.presentation', Icon: Presentation, group: 'publish', region: 'bottom', prefersWide: true },
  // Active model edits and their undoable operations (#5902). Appended so
  // existing Alt+digit panel shortcuts remain stable.
  { id: 'changes', titleKey: 'changesPanel.title', Icon: History, group: 'author', region: 'side' },
  // The Model workspace's inspector (#6232 M2): shown on entry, the previous
  // panel restored on exit (`authoringSessionSidebar.ts`). Flag-free like
  // 'changes' / 'zones' (#1869 precedent). APPENDED (no Alt shortcut).
  { id: 'model', titleKey: 'modelInspector.panel.title', Icon: DraftingCompass, group: 'author', region: 'side' },
  // Named change sets (#6232 D4): the active set collects new edits; export /
  // import as files. Flag-free like 'changes' / 'model'. APPENDED (no Alt shortcut).
  { id: 'changeSets', titleKey: 'changeSets.panel.title', Icon: GitBranch, group: 'author', region: 'side' },
  { id: 'assistant', titleKey: 'assistant.title', Icon: Bot, group: 'coordinate', region: 'side', prefersWide: true },
  { id: 'semantic', titleKey: 'semantic.title', Icon: Link2, group: 'coordinate', region: 'side', prefersWide: true },
  { id: 'review', titleKey: 'reviewWorkspace.title', Icon: ListChecks, group: 'coordinate', region: 'side', prefersWide: true },
  // IDS Studio (IDS-030): authoring of IDS documents through the typed ops of
  // `@ifc-lite/ids-authoring`. Results stay in Data validation. APPENDED (no
  // Alt shortcut). Flag-free like 'review'; no model gate, an IDS is
  // authored before any model is loaded.
  { id: 'influx', titleKey: 'influx.title', Icon: ChartLine, group: 'site', region: 'side' },
  { id: 'idsStudio', titleKey: 'idsStudio.title', Icon: ClipboardPen, group: 'check', region: 'side', prefersWide: true },
  { id: 'render', titleKey: 'ribbon.view.render', Icon: RenderPanelIcon, group: 'publish', region: 'side' },
  // Life cycle assessment of the loaded models' materials (#13356). APPENDED (no Alt shortcut).
  { id: 'lca', titleKey: 'lcaPanel.title', Icon: Leaf, group: 'quantify', region: 'side', prefersWide: true },
];

/** How a panel opened on an empty viewer offers a way to a model
 *  (`components/viewer/PanelModelGate.tsx`). */
export type PanelModelGateMode = 'takeover' | 'banner';

/**
 * Panels that mean nothing without a model. `takeover`: the whole panel is
 * model-derived (a lens over no elements, a chart of nothing), so it shows a
 * no-model state instead. `banner`: the panel also holds work that exists
 * before a model (list and document definitions, a schedule imported from MS
 * Project or CSV, zone sets imported from JSON), so one quiet line sits above
 * it and the panel stays mounted across the load.
 *
 * Left out on purpose: panels that are themselves a way in (Cloud sources,
 * Layers' demo stack), that carry their own demo empty state (Compare,
 * Clash, Data validation), that work on a model-independent artifact (BCF
 * topics, IDS / rule sets, scripts, extensions, a collaboration room),
 * Measurements (only the Measure tool opens it, and that needs a model), and
 * Properties / Hierarchy, whose own no-model states the welcome tour anchors.
 */
const PANEL_MODEL_GATE: Partial<Record<WorkspacePanelId, PanelModelGateMode>> = {
  lens: 'takeover',
  charts: 'takeover',
  environment: 'takeover',
  render: 'takeover',
  presentation: 'takeover',
  drawing: 'takeover',
  model: 'takeover',
  changes: 'takeover',
  changeSets: 'takeover',
  cost: 'takeover',
  lca: 'takeover',
  placement: 'takeover',
  loadReport: 'takeover',
  lists: 'banner',
  document: 'banner',
  flow: 'banner',
  gantt: 'banner',
  zones: 'banner',
};

export function panelModelGateMode(id: WorkspacePanelId): PanelModelGateMode | undefined {
  return PANEL_MODEL_GATE[id];
}

// The bottom strip (Script / Schedule / Lists) is table-driven; the id union and
// the type guard are re-exported here so registry consumers keep one import.
export { isBottomPanel, type BottomPanelId } from './bottom-panels';

/** The left-slot nav panel (Hierarchy, #1267): toggled via `leftPanelCollapsed`,
 *  never floated / popped / docked into the right pane. */
export function isLeftPanel(id: WorkspacePanelId): id is 'hierarchy' {
  return id === 'hierarchy';
}

const PANEL_BY_ID = new Map<WorkspacePanelId, WorkspacePanelDef>(WORKSPACE_PANELS.map((p) => [p.id, p]));

export function getPanelDef(id: WorkspacePanelId): WorkspacePanelDef | undefined {
  return PANEL_BY_ID.get(id);
}

export function panelGroupFor(id: WorkspacePanelId): PanelGroup {
  const group = PANEL_BY_ID.get(id)?.group;
  if (!group) throw new Error(`Workspace panel ${id} is missing its task group`);
  return group;
}


/** All built-in panel entry points share this one translated name. */
export function panelTitleKey(id: WorkspacePanelId): TranslationKey {
  const key = PANEL_BY_ID.get(id)?.titleKey;
  if (!key) throw new Error(`Workspace panel ${id} is missing its title key`);
  return key;
}

/** Type guard for narrowing arbitrary strings to a known panel id. */
export function isWorkspacePanelId(id: string): id is WorkspacePanelId {
  return PANEL_BY_ID.has(id as WorkspacePanelId);
}

/** Panel ids retired by a rename, mapped to their replacement (#5138: the
 *  IDS panel became the Data validation panel, `'ids'` -> `'validation'`). */
const LEGACY_PANEL_ID_MIGRATIONS: Readonly<Record<string, WorkspacePanelId>> = {
  ids: 'validation',
};

/**
 * Resolve a persisted panel id (sidebar order/hidden set, dock/float layout)
 * to a live {@link WorkspacePanelId}, migrating a retired id to its
 * replacement instead of silently dropping it. `undefined` means the id is
 * neither current nor a known legacy alias — genuinely unrecognised, and the
 * caller's existing "drop it" handling applies.
 */
export function migratePanelId(id: string): WorkspacePanelId | undefined {
  if (isWorkspacePanelId(id)) return id;
  return LEGACY_PANEL_ID_MIGRATIONS[id];
}

/** The panels Alt+1..9 / Alt+0 open, in key order (Alt+0 is the tenth). */
export const ALT_SHORTCUT_PANELS: readonly WorkspacePanelDef[] = WORKSPACE_PANELS.slice(0, 10);

/** The digit of the Alt shortcut for `ALT_SHORTCUT_PANELS[position]`. */
export function altShortcutDigit(position: number): number {
  return (position + 1) % 10;
}

/**
 * Map an Alt+digit shortcut's `KeyboardEvent.code` to the workspace panel it
 * opens (#1200/#1208). Digit/Numpad 1-9 select the first nine panels; 0 selects
 * the tenth. Keyed off `code` (not `key`) so it stays layout-independent — on
 * macOS Alt+1 yields the character "¡" but the code is still "Digit1". Returns
 * undefined for non-digit codes (so other Alt combos fall through) or a digit
 * past the registry length.
 */
export function workspacePanelForShortcutCode(code: string): WorkspacePanelId | undefined {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (!m) return undefined;
  const digit = Number(m[1]);
  return ALT_SHORTCUT_PANELS.find((_, position) => altShortcutDigit(position) === digit)?.id;
}

/** The analysis / tool panels that toggle in the sidebar (everything except
 *  the Properties fallback, which shows when no other panel is open). */
export type AnalysisPanelId = Exclude<WorkspacePanelId, 'properties'>;

export function isAnalysisPanel(id: WorkspacePanelId): id is AnalysisPanelId {
  return id !== 'properties';
}

/** Default docked-sidebar width as a % of the viewport. */
export const SIDEBAR_DEFAULT_WIDTH_PCT = 22;
