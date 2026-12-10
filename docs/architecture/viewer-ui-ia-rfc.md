# Viewer UI Information Architecture RFC — Declutter & Functional Taxonomy

> **Status:** Locked Blueprint (M1 v2 — Revised after Council Round 1: Codex GPT-6.2 Sol & Claude Opus 5.5)  
> **Branch:** `delusion/ui-ia-declutter-explore`  
> **Scope:** Desktop viewer chrome only (`RibbonToolbar`, `ribbon/tabs/*`, `ActivityBar` / `ActivityBarOverflow` / `rail-overflow.ts` / `lib/panels/registry.ts` / `layout-migration.ts`, `HierarchyPanel` header & `StoreyDisplayControls`, `StatusBar` / `StatusBarWorkspaceChip` / `FlavorIndicator`). No store/component rewrites, no lost features, `bundle/viewer-eager-js-bytes <= +0 B`, `scripts/check-ui-drift.mjs <= +0`.

---

## 1. Problem Statement & M0 Empirical Baseline

A full M0 audit of the live Chromium build (`9f687e65a6`) across **Empty** & **Loaded** (`AC20-FZK-Haus.ifc`), **Light** & **Dark**, and **1280×800** & **1600×900** revealed six systemic information-architecture defect classes across all five chrome zones:

### Measured M0 Baseline (`AC20-FZK-Haus.ifc` + Empty State)

| Metric | 1600×900 (Loaded) | 1280×800 (Loaded) | Empty 1600×900 | Defect Class |
|---|---:|---:|---:|---|
| Top chrome height (strip + band) | `81 px` | `81 px` | `81 px` | Hard ceiling: `<= 81 px` |
| Top-right utility cluster (right of SearchInline) | `6` btns (`~392 px`) | `6` btns (`~392 px`) | `6` btns | Twin magnifying-glass icons (`SearchInline` + `Commands…`); `Theme` + `Info` + text `Settings` crowd strip |
| Left Hierarchy header height (above tree) | `174 px` | `188 px` | — | **6 unlabeled icons**, duplicate `SectionHeader`, permanent 1–2 line helper prose, **`Exploded` clipped off-edge at 1280px** |
| Right ActivityBar visible / overflow | `15` icons / `+20 More` | `13` icons / `+22 More` | `15` / `+20 More` | Unlabeled monochrome icon wall; **`+22 More` menu clips off top & bottom at 1280×800** (`Author` cut off) |
| Bottom StatusBar height / right items | `28 px` / `7` items | `28 px` / `7` items | `28 px` / `6` items | Mixes passive telemetry with primary launchers (`Model`, `Present`), permanent `"Default"` flavor, and outbound link |
| Ribbon `View` tab scroll / client width | `1665 / 1600` (**OVERFLOW**) | `1665 / 1280` (**OVERFLOW**) | — | **Overflows even at 1600px** (`Follow work` clipped off-screen!) |
| Ribbon `Analyze` tab scroll / client width | `1600 / 1600` | `1401 / 1280` (**OVERFLOW**) | — | **9 simultaneous duplicate buttons** with Right Rail; `Document`/`Drawing` clipped at 1280px |
| Simultaneous duplicate primary buttons | **`18+`** across chrome | **`18+`** across chrome | `5+` | `Model` (×3 visible), `Present` (×3), 6 Hierarchy modes (×2), 9 Analyze panels (×2), `Modified IFC` (×2 when dirty) |
| `bundle/viewer-eager-js-bytes` | `7,945,274 B` (`698` files) | — | — | Hard ceiling: `<= +0 B` |
| `scripts/check-ui-drift.mjs` grand total | `2,210` | — | — | Hard ceiling: `<= +0` |

> **M0 visual note:** The M0 SwiftShader captures verified chrome geometry and clipping, while the WebGPU canvas did not finish painting before capture. M2 AFTER captures will explicitly trigger framing and wait for non-uniform canvas pixels so real 3D building geometry is visible in every loaded screenshot. Side-panel default widths (`left` / `sidebarWidthPct: 22`) are intentionally left untouched so existing layout preferences stay intact; vertical tree space grows by `+72–86 px` and top/bottom chrome stays `<= 81 px` / `28 px`.

---

## 2. Benchmark Design Principles & Non-Duplicate Ownership Rules

Benchmarked against **Solibri, BIMcollab Zoom, Dalux, Revit, Rhino, and Linear/Figma**:

1. **One Unmistakable Job per Chrome Zone**:
   - **Top Strip (`32 px`)**: Brand + 6 Ribbon Tabs + Global Quick Search (`/`) + **1 persistent Workspace Mode switch (`Model`, `#9296`, shortcut `M`)** + Compact Command Palette (`Ctrl+K`) + Icon-only `Settings` + `Collapse`.
   - **Ribbon Band (`48 px`)**: Task-contextual **actions & workflows** — never a duplicate panel wall, zero overflow at `1600px` and `1280px` in English, graceful scroll fallback for long locales (`de`/`fr`/`it`/`ru`).
   - **Left Panel (`Hierarchy`)**: Self-contained model tree navigation with an always-labeled grouping dropdown (`min-w-0` width priority at `213px` pane width), compact `"Filter tree…"` input, and non-clipping 3-segment level bar (`<= 104 px` header height).
   - **Right Activity Rail + 2-Column Panel Directory**: The **single authoritative workspace panel switcher** — 6 curated everyday pins (0 overlap with any Ribbon tab!) + a dedicated **active-panel dock slot** below a divider (zero rail jumping when opening other panels!) + a balanced **2-column categorized `Panels` directory** covering all remaining offered panels with zero clipping/scrolling at `1280×800`.
   - **Bottom StatusBar (`28 px`)**: **Passive telemetry & ambient status only** (`Ready`/progress, active storey, hidden/ghosted counts, element count, optional FPS/tris, `WebGPU`, passive `Model · <storey>` badge ONLY while modeling, active custom Flavor ONLY when non-default, quiet `Activity` tray, version).
2. **Exact Zero-Duplicate Definition**:
   - **0 simultaneous duplicate actionable primary buttons** across always-visible chrome (Top Strip, active Ribbon tab, static Right Rail pins, StatusBar — excluding Command Palette).
   - Non-simultaneous ribbon tabs never coexist on screen: `Show all` (`vis:show`) deliberately lives on BOTH `Home → Scene` AND `Elements → Selection` (next to `Isolate`/`Hide`) so selecting an element and isolating never orphans its undo action (Revit / BIMcollab Zoom pattern).
   - When a panel outside the 6 curated pins is opened (e.g. `Clash detection` or `Point Cloud`), it mounts in the rail's **active-panel dock slot** with `aria-pressed="true"` — truthful dock-tab state, not a duplicate static launcher.
3. **Visual Calm in Active State**:
   - Refine `RIBBON_ACTIVE_CLASS` from a harsh solid inverted black/white block (`bg-foreground text-background`) to an architecturally calm, high-contrast tint (`bg-primary/15 text-primary ring-1 ring-inset ring-primary/30 hover:bg-primary/20`) using semantic `@theme` tokens (`+0` UI drift).
4. **Surgical Implementation & Zero Eager Bundle Regressions**:
   - Reuse `RibbonGroup`, `RibbonCommandLargeButton`, `RibbonCommandSmallButton`, `RibbonSmallStack`, `DropdownMenu`, `IconButton`, `WORKSPACE_PANELS`, `PANEL_GROUPS`, and `useExportRunner`. Delete unused `StatusBarPresentationButton.tsx`; remove eager `ThemeSwitch` and top-strip `Info` button from `RibbonToolbar`. Keep lazy chunks lazy (`bundle/viewer-eager-js-bytes <= +0 B`).

---

## 3. Unified 7-Category Functional Panel Taxonomy (All 36 Panels)

To eliminate the `Site` junk drawer and misfiled `lens`, `changes`, `zones`, and `layers` while keeping all 5 `panel-groups-5873.e2e.spec.ts` headings (`Coordinate`, `Check`, `Quantify`, `Automate`, `Site`) and `layout-migration.test.ts` (`assistant` in `coordinate`) 100% intact, we add **one verb-consistent category** (`publish` — **`Publish`**) positioned at index 3 of `PANEL_GROUPS`:

| Order | Group ID | Visible Label | Description (new i18n keys) | Panels (exact 36 total) | Count |
|---:|---|---|---|---|---:|
| 1 | `coordinate` | **Coordinate** | Model structure, properties, triage, composition layers, and shared sources | `hierarchy`, `properties`, `review`, `sources`, `layers`, `collab`, `semantic`, `assistant` | **8** |
| 2 | `check` | **Check** | Clashes, validation rules, IDS authoring, issues, model comparison, and visual lenses | `clash`, `validation`, `idsStudio`, `bcf`, `compare`, `lens`, `loadReport` | **7** |
| 3 | `quantify` | **Quantify** | Lists, measurements, charts, 4D schedule, location zones, and 5D cost | `lists`, `measurements`, `charts`, `cost`, `gantt`, `zones` | **6** |
| 4 | `publish` | **Publish** | 2D drawings, PDF documents, presentations, photoreal renders, and surface styles | `drawing`, `document`, `presentation`, `render`, `appearance` | **5** |
| 5 | `site` | **Site** | Sun/sky environment, point clouds, model placement, and sensor telemetry | `environment`, `pointclouds`, `placement`, `influx` | **4** |
| 6 | `author` | **Author** | Building model inspector, change sets, and pending edit history | `model`, `changeSets`, `changes` | **3** |
| 7 | `automate` | **Automate** | Scripts, node flows, and workspace extensions | `script`, `flow`, `extensions` | **3** |

**Invariants preserved:**
- Total panels = `8 + 7 + 6 + 5 + 4 + 3 + 3 = 36`.
- `WORKSPACE_PANELS[0..9]` array order is **100% FROZEN** (`Alt+1` Properties … `Alt+0` Lists byte-identical; verified by `registry.test.ts` & `gates.test.tsx`).
- Every panel keeps its unique `Icon`.
- Every `Analyze` tab group maps **1:1** to `PANEL_GROUPS` — zero invented mismatch groups.
- **i18n safety**: All updated group descriptions & new labels use **new English keys** (`pack-05.en.ts` / `pack-12.en.ts`); zero existing keys are deleted or semantically mutated, so `de`/`fr`/`it`/`ru` locales never display stale descriptions and `catalogue-problems.test.ts` stays 100% green.

### Curated Right Rail, Stable Active-Panel Slot, Migration & 2-Column `Panels` Directory

1. **Everyday Curated Rail (`CURATED_RAIL_IDS`, 6 pins — 0 overlap with ANY Ribbon tab!)**:
   - **Coordinate**: `hierarchy` (Hierarchy), `properties` (Properties, `Alt+1`), `review` (Review)
   - **Check**: `bcf` (BCF Topics, `Alt+3`)
   - **Quantify**: `lists` (Lists, `Alt+0`), `measurements` (Measurements)
   - **Empty-viewer state**: `hierarchy`, `properties`, `measurements` wait in the directory (`needsModel`), leaving 3 calm working icons (`review`, `bcf`, `lists`) + `Panels`.
   - **Loaded-model state**: All 6 everyday icons show in 3 clean hairline-separated groups.
   - **Active-panel dock slot (Zero Rail Jumping)**: Any currently open/rendered panel (right pane, split half, bottom strip, floating, popped-out) or active `tourRailAnchor` that is NOT one of the 6 static pins mounts below a dedicated divider right above the `Panels` button. Opening `Clash detection`, `Drawing`, `Point Cloud`, or `Model inspector` NEVER shifts the 6 pinned icons vertically, keeps a live DOM `activity-*` anchor for tours, and satisfies `federation-control-triplet.e2e.spec.ts:351` (`aria-pressed="true"`).
2. **Saved Layout Migration & Custom-Layout Detection (`layout-migration.ts`)**:
   - `sidebarHiddenIds` stays strictly user-hidden panels (mobile `Panels` sheet via `useRailPanelIds()` keeps all 36 panels; `anchor-resolver.ts` never falsely emits `panel-hidden-by-user`).
   - Add `PRIOR_V2_DEFAULT_ORDER` (the shipped 6-group default order) alongside `PRE_GROUP_DEFAULT_ORDER` in `layout-migration.ts`: untouched v1 OR v2 default orders cleanly regroup to the new 7-group `DEFAULT_SIDEBAR_ORDER` (`kind: 'regrouped'`), preventing fractured `Check → Publish → Check` headings for returning users while preserving every customized order and Flavor snapshot!
   - `ActivityBar` measures container height in **`useLayoutEffect`** (zero 1-frame flash from 36 icons to 6 on mount!).
   - When `sidebarHiddenIds.length === 0 && orderMatchesDefault(sidebarOrder)` (fresh users + migrated untouched defaults) and `availablePx > 0`, `layoutRail` applies `curatedIds: CURATED_RAIL_SET`. Users who customize their rail via `CustomizeSidebar` or apply a `LayoutPreset` (`Coordinator`, `IDS Studio`) get their chosen order & full height-fitted rail!
   - Dedicated unit tests exercise `layoutRail` with `curatedIds` at `availablePx = 600` (loaded, empty, active panel, tour anchor, short window) AND `migrateSidebarLayout` for untouched v2 defaults!
3. **Balanced 2-Column `Panels` Directory (`ActivityBarOverflow.tsx`)**:
   - Trigger `[data-rail-overflow]`: `LayoutGrid` icon + `+{count}` + `"Panels"` caption (`max-w-full truncate`, `w-11`, fits 48px rail in all locales with full accessible tooltip/description).
   - Menu layout: single Radix `DropdownMenuContent` (`role="menu"`) with **dynamic balanced 2-column split** across populated groups (switches to 1 column when `<= 12` items or `<= 2` populated groups — so feature flags turning off groups NEVER leave an empty column!).
   - **Verified height math at `1280×800`** (available vertical height between top chrome & status bar = `691 px`):
     - With 6 curated pins on rail, 30 panels remain (29 when `collab` off):
       - Col 1 (`Coordinate` 4–5 + `Check` 6 + `Quantify` 4) = **14–15 rows + 3 headings** → `15×28 + 3×22 + 18 + 16 = 520 px`
       - Col 2 (`Publish` 5 + `Site` 4 + `Author` 3 + `Automate` 3) = **15 rows + 4 headings** → `15×28 + 4×22 + 27 + 16 = 551 px`
     - **`551 px < 691 px` → 140 px margin, ZERO vertical scrolling & ZERO clipping at `1280×800`!**
   - Height & collision guard: `max-h-[min(var(--radix-dropdown-menu-content-available-height),78vh)] overflow-y-auto` + `collisionPadding={12}`!
   - **Accessibility & `readRailSurface()` contract**:
     - Each offered panel appears **once** (rail icon OR directory menuitem, never both).
     - Inside every `DropdownMenuItem`: icon, then `:scope > span` holding ONLY the canonical title, then `aria-hidden` `Alt+N` shortcut badge (paired with `aria-keyshortcuts="Alt+N"`), then `aria-hidden` state hint (`open` / `floating` / `open a model first`). Preserves exact menuitem matching (`getByRole('menuitem', { name: 'Point Cloud', exact: true })`) AND single-stream Radix Arrow/typeahead navigation!
   - **ActivityBar Footer**: 2 clean icons (`Collapse/Expand`, `⋮ Options` — which contains `Customize panels…`, `Show all panels`, `Reset layout`, `Float current panel`, `Pop out`). Removes redundant standalone `Customize` icon that duplicated the first item of `⋮`.

---

## 4. Complete Element-by-Element Before → After Migration Matrix (100% Accounting)

### 4A. Top Strip (`RibbonToolbar.tsx`)

| # | Element (BEFORE) | Action | Location (AFTER) | Shortcut / Contract Notes |
|---|---|---|---|---|
| 1 | `BrandWordmark` (`IFClite`) | Keep | Top Strip left | Unchanged |
| 2 | 6 Ribbon Tabs (`File`…`Author`) | Keep | Top Strip left (`TOUR_ANCHORS.ribbonTabs`) | Unchanged |
| 3 | Loading progress bar | Keep | Top Strip center (conditional) | Survives ribbon collapse |
| 4 | `SearchInline` (`🔍` + Filter btn) | Refine width | Top Strip right (`w-64 xl:w-72`) | Keeps generous width at 1600px, breathes at 1280px; `/` & `⌘F` unchanged |
| 5 | `DeferredExtensionToolbarSlot` | Keep | Top Strip right | Unchanged |
| 6 | `ExportChangesButtonHost` | Keep (conditional) | Top Strip right (only when edits exist) | `Modified IFC` moved inside `File → IFC ▾` → **0 simultaneous duplicate!** |
| 7 | **`Model` (`tool:edit-mode`)** | **Keep (#9296!)** | Top Strip right (sole persistent mode switch!) | Preserves `#9296` & all 6 Author E2E specs; shortcut **`M`**; removed from StatusBar viewing mode! |
| 8 | **`Commands… Ctrl+K`** (`Search` icon, `148px`) | **Compact & Swap Icon** | Top Strip right (**`SquareChevronRight` icon + `Ctrl+K` keycap**, `~68px`) | Eliminates twin magnifying-glass box; OS-neutral icon; keeps `aria-label="Commands… Ctrl+K"` (`command-palette-entry` green!) |
| 9 | **`Settings` (`pref:settings`)** (`78px`) | **Compact to icon-only** | Top Strip right (`28×28` icon button, `aria-label="Settings"`) | Saves ~50px; keeps `dialog-notices` & `sticky-overrides` green |
| 10 | **`ThemeSwitch`** (`28px`) | **Consolidate** | **`Settings → General → Theme`** + `T` + `⌘K` | Retires permanent chrome |
| 11 | **`Info (?)`** (`24px`, `<Button size="icon-xs">`) | **Move** | **`File → Help`** (`Shortcuts & About`, `Guided Tours`) + `?` + Welcome footer + `⌘K` | Retires rare help icon from every screen; reuses `ShortcutsDialog` (About/What's New/Shortcuts) |
| 12 | **`Collapse ribbon`** (`24px`, `<Button size="icon-xs">`) | **Upgrade to `IconButton`** | Top Strip right (`TOUR_ANCHORS.ribbonCollapse`) | Drops `RibbonToolbar.tsx` legacy allowance in `check-icon-button-adoption.mjs`! |

**Top-Right Utility Cluster Reduction:** **`~392 px → ~200 px` (`-49%` utility width, exceeding `>= 40%` target!)**, utility buttons `6 → 4` while preserving `#9296` persistent `Model`!

---

### 4B. Ribbon Tabs (`ribbon/tabs/*`)

#### Tab 1: `File` (`FileTab.tsx` + `RibbonExportGroup.tsx`) — 17 buttons loaded (`~950 px`, down from 23)
| Element (BEFORE) | Action | Location (AFTER) |
|---|---|---|
| `Open`, `Cloud storage` | Keep | `File → Model` (large) |
| `Add model`, `Refresh` | Keep | `File → Model` (small stack) |
| *(from `Home` #1)* **`Reposition` (`model:reposition`)** | **Moved here** | `File → Federation` (small stack beside `Model Tags` — keeps empty start screen calm; preserves `federation-control-triplet`!) |
| `Save Federation Setup`, `Open Federation Setup`, `Model Tags` | Keep | `File → Federation` (2 small stacks — preserves `#6604` `>= 24×24` targets & `16×16` icons!) |
| `Export` (16 buttons across 8 cols when loaded) | **Clean split + menu** | Empty: folded `Export` (`data-export-folded`). Loaded: **`IFC`** (large) + attached **`▾`** (`Modified IFC`, `Anonymized`) + Stack 1 (`CSV ▾` all 4 tables, `PDF`) + Stack 2 (`Screenshot`, `Render image`) + **`More formats ▾`** (`GLB`, `USD`, `Rhino (.3dm)`, `CityJSON`, `KMZ`, **`Upload to Cesium ion`**, `Energy`, `LandXML (terrain)`, `JSON`, + extension exporters via `useExportRunner('ribbon')` mounted outside menu with `data-export-command`, disabled reasons & focus return!) |
| `Share`, `Collaboration room` (conditional) | Keep | `File → Share` (unchanged) |
| *(from Top Strip)* `Shortcuts & About`, `Guided Tours` | **Added here** | `File → Help` (small stack; `Guided Tours` gated by `help.tours`) |

#### Tab 2: `Home` (`HomeTab.tsx`) — 10 buttons (`~700 px`)
| Element (BEFORE) | Action | Location (AFTER) |
|---|---|---|
| `Reposition` (`model:reposition`, was slot #1) | **Moved** | `File → Federation` |
| `Select` (`tool:select`, was slot #2) | **Promoted to Slot #1** | `Home → Tools` Slot #1 (`toolAnchor('select')`) |
| `Walk` + `Walk from point` (2 wide buttons) | **Split button** | `Home → Tools` Slot #2: **`Walk`** (`toolAnchor('walk')`) + attached `24×44px` `▾` menu containing `Walk from point` (highlights when armed!) |
| `Measure`, `Section`, `Annotate` | Keep | `Home → Measure & Mark` (all tour anchors & feature gate preserved) |
| `Home` (`view:home`) | Keep | `Home → Scene` |
| *(from `View`)* **`Fit all` (`view:fit`)** | **Moved here** | `Home → Scene` (removed from `View`) |
| *(from `Elements`)* **`Show all` (`vis:show`)** | **Added here too** | `Home → Scene` (also stays on `Elements` next to `Isolate` — tabs never coexist!) |

#### Tab 3: `View` (`ViewTab.tsx` + `StructuralRibbonGroup.tsx`) — 14 buttons (`~840 px`, down from 27 / `1665 px`!)
| Element (BEFORE) | Action | Location (AFTER) |
|---|---|---|
| `Orthographic` (`view:projection`) | Keep | `View → Camera` (large) |
| `Home`, `Fit all` | **Removed from `View`** | Live on `Home → Scene` |
| 6 Axis Views (`Top`…`Right`) | **Compact into `Views ▾`** | `View → Camera`: single **`Views ▾`** large dropdown (`Top`, `Front`, `Left`, `Bottom`, `Back`, `Right` + `1..6` shortcuts) |
| `Zoom in`, `Zoom out`, `Rotate left`, `Rotate right` | **Compact 2×2 stack** | `View → Camera` (`RibbonSmallStack`) |
| `Save view` (conditional) | Keep | `View → Camera` |
| `Environment`, `Render`, `Presentation` | Keep | `View → Display` (sole primary chrome buttons for all 3 — `Present` removed from StatusBar!) |
| `Centreline`, conditional `World`, `Move georef` | **Compact stack** | `View → Display` (`RibbonSmallStack`) |
| `Site context`, `Runoff` (2 large buttons) | **Compact stack** | `View → Site` (`RibbonSmallStack`) |
| `Structural` (5 buttons, mostly disabled) | **Compact `Structural ▾`** | `View → Structural`: single large dropdown (`Derive analytical`, `DropdownMenuRadioGroup` for `Both`/`Analytical`/`Physical`, checkbox `Supports & loads`), using **`aria-disabled` + `onSelect` guard** (never native Radix `disabled`!) so keyboard focus reads unavailable reasons! |
| `SpaceMouse` (`view:spacemouse` + connection indicator) | **Consolidate** | **`Settings → Display`** + `⌘K` (`view:spacemouse`). *(Explicitly noted: View's live SpaceMouse connection state moves to Settings → Display.)* |
| `Follow work` (`TOUR_ANCHORS.ribbonFollowWork`) | Keep (no longer clipped!) | `View → Interface` (`RibbonSmallStack`) |
| *(from `Elements`)* `Hover tips`, `Hover outline` | **Moved & compacted** | `View → Interface` (`RibbonSmallStack` beside `Follow work`) |

#### Tab 4: `Elements` (`ElementsTab.tsx`) — 10 buttons (`~680 px`, down from 18)
| Element (BEFORE) | Action | Location (AFTER) |
|---|---|---|
| `Isolate`, `Hide` | **Promoted to Slot #1** | `Elements → Selection` (with live `Selection · N`) |
| `Frame` (was small) | **Promoted to large** | `Elements → Selection` |
| `Show all` (`vis:show`) | **Kept right beside Isolate/Hide!** | `Elements → Selection` (fixes Claude P0 #4: un-isolating stays 1 click away after contextual switch!) |
| `Copy GlobalId`, `Entity actions` | Keep | `Elements → Selection` (2-row stack; preserves `ribbon-entity-actions.e2e.spec.ts`!) |
| `Filter ▾` (`elements:class-filter`) | Keep | `Elements → Visibility` (large) |
| 6 Hierarchy buttons (`Spatial`, `Class`, `Type`, `Materials`, `Groups`, `Presentation layers`) | **Compact into `Tree view ▾`** | `Elements → Visibility`: single large **`Tree view ▾`** dropdown running `surfaceCommand(...).run` (`Class`→`'type'`, `Type`→`'ifc-type'`, auto-opens collapsed/folded left pane!) |
| `Search` (`elements:search`) | **Compact & label accurately** | `Elements → Visibility` (`RibbonSmallStack`): **`Search & filter`** (opens `SearchModal` **Search** tab — preserves exact behavior, distinct from inline quick search & Filter tab!) |
| `Toggle Collection Visibility`, `Reset Colors` | Keep | `Elements → Visibility` (`RibbonSmallStack`) |
| `Hover tips`, `Hover outline` | **Moved** | `View → Interface` |

#### Tab 5: `Analyze` (`AnalyzeTab.tsx`) — 15 buttons (`~920 px`, down from `1401 px` — ZERO overflow at 1280px!)
All groups match `PANEL_GROUPS` **1:1**; **0 simultaneous duplicates** with the 6 pinned Right Rail icons (`hierarchy`, `properties`, `review`, `bcf`, `lists`, `measurements`)!
- **Browse**: `Browse panels ▾` (`PanelGroupBrowser`, aligned to 7 `PANEL_GROUPS`, preserves `#5873` icon & `gates.test.tsx`).
- **Coordinate**: Stack (`Linked records`, `Layer stack`).
- **Check**: Large (`Data validation` — preserves `panel-name-parity.test.tsx`!, `Clash detection`, `Compare models`) + Stack (`Lens`, `IDS Studio`, `Load report`).
- **Quantify**: Large (`Cost`) + Stack (`Schedule (Gantt)`, `Charts`, `Location zones`).
- **Publish**: Stack (`Drawing`, `Document`).
- **Automate**: Stack (`Script Editor`, `Flow`).
- **Apps**: Dynamic `analysisExtensions` (unchanged).

#### Tab 6: `Author` (`AuthorTab.tsx`) — 7 buttons (`~480 px`)
- **Edit**: Stack (`Undo`, `Redo`, `Change sets`, **`Changes`** — both change panels sit together in `Author`!).
- **Surface** *(renamed from misleading `"Create"`)*: Large (`Appearance`).
- **Properties**: Stack (`Bulk property editor`, `Import data (CSV)`).
- **Customize**: Large (`Extensions`).
- *(Persistent `Model` toggle lives right above in the Top Strip beside `Author` per `#9296`!)*

---

### 4C. Left Hierarchy Panel Header (`HierarchyPanel.tsx` + `StoreyDisplayControls.tsx`)

| Element (BEFORE) | Height | Action | Layout (AFTER) & Min-Width (`213 px`) Rule |
|---|---:|---|---|
| Search `<Input className="h-8">` | `48 px` | Compact & rename | Row 2 (`34 px`): `<Input className="h-7 text-xs" placeholder="Filter tree…" />` (eliminates twin `"Search…"` confusion) |
| 6 unlabeled icons (`hierarchy-grouping-tabs`) + `SectionHeader` | `68 px` | **Merge into 1 labeled row** | Row 1 (`34 px`): **`[Icon] <Mode> ▾`** dropdown (`min-w-0 flex-1 truncate` — **first claim on width at 213px!**) + muted count (`shrink-0`) + trailing actions (`Sort` + `Floorplan` in Spatial; `LayerGroupingControl` in Presentation layers). Multi-model Spatial keeps Storeys/Models split below cleanly. Groups sub-filter chips render only when `groupingMode === 'groups'`. |
| `StoreyDisplayControls` (`Stacked\|Solo` + separate `Exploded` clipped at 1280px + permanent 1–2 line prose) | `58–72 px` | **Unified 3-segment bar, tooltip hint** | Row 3 (`34 px`, spatial + `>=2` storeys only): single `[Stacked \| Solo \| Exploded]` bar (`flex w-full rounded-md bg-muted p-0.5`, each `flex-1 min-w-0 h-6 truncate`, all wired to `applyLevelDisplayMode()` — **zero clipping at 213px!**). Idle prose removed (`stackedHintClickStorey` moves to tooltip preserving `#1265`); gap input renders only in `Exploded`; active storey pill renders only in `Solo`. |
| **Total Header Height** | **`174–188 px`** | **`-72 to -86 px (-44%)`** | **`~102 px`** (2+ storeys) / **`~68 px`** (single storey) |

---

### 4D. Bottom StatusBar (`StatusBar.tsx`, `StatusBarWorkspaceChip.tsx`, `FlavorIndicator.tsx`)

| Element (BEFORE) | Action | Location (AFTER) |
|---|---|---|
| `Ready` / phase + `Cancel` + storey pill + hidden/ghosted count | Keep | StatusBar left (passive telemetry) |
| Element count (+ optional `Tris`) | Keep | StatusBar center |
| Optional `FPS / Mem`, `WebGPU`, conditional `AgentBridgeStatusSlot`, `ActivityTrayButton`, `v7.7.0` | Keep | StatusBar right |
| **`StatusBarWorkspaceChip` (`Model`)** | **Active-only passive readout** | Renders **ONLY while `workspaceMode === 'model'`** as a passive `<span>` (`Model · <storey>`) — 0 duplicate clickable buttons in viewing OR modeling mode! |
| **`StatusBarPresentationButton` (`Present`)** | **Delete** | Lives in `View → Display → Presentation` + Rail `Panels → Publish → Presentation` (also cuts eager JS bytes!) |
| **`FlavorIndicator` (`Default`)** | **Non-default only** | Renders (with its own leading separator) **ONLY when a custom flavor is active**! Default sessions show zero `"Default"` noise. |
| **`ifclite.dev →`** | **Remove from StatusBar** | Retained in Welcome footer + `Shortcuts & About` dialog (listed in Section 6 sign-off table) |

**StatusBar Right-Side Clutter (Viewing Mode):** **`7 items → 3 calm items`** (`WebGPU` · `Activity` · `v7.7.0`) = **`-57%`**!

---

## 5. Scoped 15-Task Entry-Point Findability Audit

Every task specifies exact **starting state**, **entry-point path**, **clicks to launch / reach the command**, and **prerequisites** (distinguishing reaching the entry point from multi-step workflow execution):

| # | User Task | Starting State | Entry-Point Path (AFTER) | Clicks to Entry | Prereqs / Notes |
|---|---|---|---|---:|---|
| 1 | Launch Distance Measure | Loaded, `Home` expanded | `Home` → `Measure` (or `L`) | **1** | Geometry-backed model |
| 2 | Launch Live Section Plane | Loaded, `Home` expanded | `Home` → `Section` (or `X`) | **1** | Any loaded model |
| 3 | Arm Walk from Picked Point | Loaded, `Home` expanded | `Home` → `Walk ▾` → `Walk from point` | **2** | Viewport click picks floor point |
| 4 | Isolate or Frame Selected Wall | Loaded, element selected (`Elements` auto-opened) | `Elements` → `Isolate` / `Frame` | **1** each | `Show all` sits beside `Isolate` |
| 5 | Restore All Hidden Elements | Loaded, `Home` OR `Elements` | `Show all` (or `A`) | **1** | Available on both tabs |
| 6 | Open Reposition / Placement | Loaded, any tab | `File` → `Reposition` **or** Rail `Panels` → `Site` → `Placement` | **2** | Alignment requires model/pointcloud input |
| 7 | Open Cesium ion / Rhino Export | Loaded, `File` tab (or any tab via `⌘K`) | `File` → `More formats ▾` → `Upload to Cesium ion` / `Rhino (.3dm)` | **2** (`3` from another tab) | Exact geometry for Rhino/ion |
| 8 | Switch Tree to Presentation Layers | Loaded, Left pane expanded | Hierarchy `Spatial ▾` → `Presentation layers` (or `Elements` → `Tree view ▾` → `Presentation layers`) | **2** | Works even if Left pane collapsed via `Elements` |
| 9 | Toggle Exploded Storeys | Loaded, Spatial mode, `>=2` storeys, Left pane expanded | Hierarchy → `Exploded` | **1** | Never clipped at 1280px (`213px` pane) |
| 10 | Open Clash Detection Panel | Loaded, any tab | Rail `Panels` → `Check` → `Clash detection` (or `Analyze` → `Clash detection`, or `Alt+6`) | **2** (`1` key) | Running clashes happens inside panel |
| 11 | Open IDS Studio Panel | Any state, any tab | Rail `Panels` → `Check` → `IDS Studio` (or `Analyze` → `IDS Studio`) | **2** | Works even without model loaded |
| 12 | Open 2D Section Drawing Panel | Loaded, any tab | Rail `Panels` → `Publish` → `Drawing` (or `Analyze` → `Drawing`) | **2** | Requires section/model |
| 13 | Open 5D Cost Panel | Loaded, any tab | Rail `Panels` → `Quantify` → `Cost` (or `Analyze` → `Cost`) | **2** | — |
| 14 | Enter Model Authoring Workspace | Loaded, any tab | Top Strip → `Model` (or `M`) | **1** | Drawing walls uses Model rail after entry |
| 15 | Open Theme or SpaceMouse Settings | Any state, any tab | Top Strip `⚙` (`Settings`) → `General` / `Display` | **2** | `T` also cycles theme globally |

**Guarantee:** **100% of offered workspace panels (36/36)** launch in **<= 2 clicks** from the Right Rail (6 pinned icons = 1 click; all remaining panels via `Panels` 2-column categorized directory = 2 clicks, zero icon memorization, zero scrolling at `1280×800`). *Note: `placement` and `presentation` intentionally have rail/ribbon entry points rather than `panel:*` Command Palette rows (per `panel-name-parity.test.tsx:70`).*

---

## 6. Maintainer Sign-Off Table (Refined Prior Decisions) & Verification Plan

### Explicitly Refined Prior Decisions (Zero Silent Reversals)

| Prior Decision / PR | Shipped Behavior | Proposed Refinement & Justification | Sign-Off Needed |
|---|---|---|---|
| **#9296** (`Model` in Top Strip) | Persistent `Model` toggle beside every tab | **PRESERVED** (not reversed!). Deduplicated by making StatusBar chip active-only passive. | None (kept!) |
| **#1269** (`Exploded` separate button) | `[Stacked \| Solo]` + separate `[Exploded]` button | Unified 3-segment `[Stacked \| Solo \| Exploded]` bar wired to `applyLevelDisplayMode()`. Fixes real horizontal clipping at `1280×800` (`213px` pane) and truthfully reflects the 3-value `LevelDisplayMode` state. | Maintainer review in Draft PR |
| **#7619** (`Presentation layers` ribbon button) | 6 separate Hierarchy buttons on `Elements` | Compacted into 1 **`Tree view ▾`** dropdown on `Elements` (all 6 modes, same `showHierarchy` handler) + always-labeled selector in Hierarchy header. Reclaims ~400px; `ribbon-reachability-5874` updated to open `Tree view ▾` and click `Presentation layers` verifying live switch. | Maintainer review in Draft PR |
| **#6587** (`Cesium ion` File button) | Direct button on `File` tab (`23` buttons) | Grouped inside `File → More formats ▾` as **`Upload to Cesium ion`** via `useExportRunner('ribbon')`. Reclaims File overflow space; `ribbon-reachability-5874` updated to open `More formats ▾`, click `Upload to Cesium ion`, and assert the live upload dialog. | Maintainer review in Draft PR |
| **StatusBar `ifclite.dev →`** | Permanent outbound link on right of StatusBar | Removed from StatusBar (already in Welcome footer & `Shortcuts & About` dialog) to restore passive telemetry calm. | Maintainer review in Draft PR |
| **View `SpaceMouse` button** | Small button in `View` showing connection state & opening Settings | Consolidated into `Settings → Display` + `⌘K` (`view:spacemouse`). | Maintainer review in Draft PR |

### Verification & Regression Gates
- **Bundle & UI Drift**: `measure-bundle.mjs` (`viewer-eager-js-bytes <= 7,945,274 B`, `<= +0 B`), `check-ui-drift.mjs` (`<= 2,210`, `<= +0` per category), `check-icon-button-adoption.mjs` (drop `RibbonToolbar.tsx` baseline `2 → 0`!), `check-i18n-literals.mjs`, `check-module-size.mjs`.
- **Unit Tests**: `panel-name-parity.test.tsx` (unmodified!), `gates.test.tsx`, `registry.test.ts`, `layout-migration.test.ts` (+ new v2 regrouping test), `rail-overflow` curation unit tests (tested at `availablePx = 600`!), `anchors.contract.test.ts`, `catalogue-problems.test.ts`, `StatusBar.federation.test.tsx`, `export-commands.lazy.test.tsx`, `RibbonExportGroup` focus-return & `More formats ▾` dialog host test.
- **Playwright E2E**: `ribbon-reachability-5874`, `ribbon-band-overflow` (`en/de/fr/it/ru` at `1280` & `1440`), `ribbon-labels`, `panel-groups-5873`, `command-palette-entry`, `target-size-focus-5826`, `ribbon-entity-actions`, `sticky-overrides`, `dialog-notices`, `federation-control-triplet` (updated `File` tab click before `model:reposition`).
- **Pre-handoff**: `node scripts/pre-handoff.mjs` with **0 skipped gates** (including revert oracle).

---

## 7. Recommended 3-PR Split Plan for Clean Landing on `main`

This exploration Draft PR (`delusion/ui-ia-declutter-explore`) proves the full end-to-end IA cohesively in one live preview & visual comparison. For clean review & queue landing against individual `ready` issues (per `AGENTS.md`), it decomposes cleanly along zero-coupling seams into **3 stacked PRs**:

1. **PR 1 — Top Strip, StatusBar & Hierarchy Header Declutter**: `RibbonToolbar.tsx` (compact `Ctrl+K`, icon-only `Settings`, `IconButton` collapse, retire `ThemeSwitch`/`Info`), `StatusBar.tsx` + `StatusBarWorkspaceChip.tsx` + `FlavorIndicator.tsx` + delete `StatusBarPresentationButton.tsx`, `HierarchyPanel.tsx` + `StoreyDisplayControls.tsx`, `check-icon-button-adoption.mjs` baseline tightening.
2. **PR 2 — 7-Category Panel Taxonomy, Curated Rail & 2-Column `Panels` Directory**: `registry.ts`, `layout-migration.ts`, `rail-overflow.ts`, `ActivityBar.tsx`, `ActivityBarOverflow.tsx`, `PanelGroupBrowser.tsx`, plus unit tests for curation & v2 migration.
3. **PR 3 — Ribbon Tabs Workflow Cleanup**: `HomeTab.tsx` (`Select` #1, `Walk ▾` split, `Fit all`/`Show all`), `FileTab.tsx` + `RibbonExportGroup.tsx` (`Reposition` in Federation, `IFC ▾` split, `More formats ▾`, `Help`), `ViewTab.tsx` + `StructuralRibbonGroup.tsx` (`Views ▾`, `Structural ▾` w/ `aria-disabled`, `Interface`), `ElementsTab.tsx` (Selection #1, `Tree view ▾`), `AnalyzeTab.tsx` (1:1 taxonomy, 0 rail overlap), `AuthorTab.tsx`, `primitives.tsx` active tint, and updated E2E specs.
