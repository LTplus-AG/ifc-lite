# Full-Codebase Architecture, Code Quality & Maintainability Overhaul RFC

**Status:** Exploratory Lane (`M0 -> M3`, branch `delusion/codebase-architecture-overhaul`)  
**Baseline Commit:** `8ebc98755b` (`origin/main`)  
**Scope:** Entire `ifc-lite` monorepo (`76` TS packages, `6` apps, `23` Rust crates, `scripts/*`)  
**Scorecard Tool:** `node scripts/perf/codebase-health-scorecard.mjs [--json]`

---

## 1. Charter & Standing Architectural Principles

This RFC defines a full-repository structural overhaul across five pillars: Rust decomposition & safety, TypeScript package architecture & dead-code removal, type/error soundness, viewer state/React/a11y/UI convergence, and test/contract ratchet tightening.

Every change in this program obeys five non-negotiable rules:

1. **No mechanical splits ("anti-fake-split rule").** Never chop a file into `foo-part1.ts` / `foo-part2.ts` to game the 400-line ratchet. Every extracted module must own a single domain responsibility with clear input/output contracts, collapse duplicated policy where present, and reduce cognitive fan-out.
2. **Behavior & determinism preservation.** Zero product regressions, zero feature creep, zero new LLM/AI plumbing. Geometry and export changes must preserve `mesh_determinism.json`, `mesh_determinism.wasm32.json`, `export_golden`, and `ifcopenshell-parity` byte-for-byte unless explicitly justified (none are planned here).
3. **Public-API & bundle discipline.** Internal decompositions preserve published package export surfaces (`scripts/api-surface.json`, `scripts/check-rust-api-surface.mjs`), committed WASM typings (`packages/wasm/pkg/ifc-lite.d.ts`), and bundle-size ceilings (`tests/perf-ratchets/bundle.json`). Dead-code removals distinguish internal non-public exports from semver-bound package entrypoints.
4. **Ratchets move strictly downward.** Never pass `--allow-raise` / `--allow-increase`. Every structural improvement locks in its lower baseline in the same checkpoint commit.
5. **Conflict-aware distillation.** Phase 1 (`M0 -> M3`) proves the full end-state across both low-conflict and high-traffic seams on a Draft exploratory branch. Phase 2 distills the proven work into clean, independently reviewable PRs (`<= 1,500` changed lines each, one defect class / architectural seam per PR), ordered by live merge-conflict surface.

---

## 2. M0 Baseline Scorecard (`origin/main @ 8ebc98755b`)

Measured with `node scripts/perf/codebase-health-scorecard.mjs --json` on a clean tree (after keeping the scorecard modules themselves under the 400-line limit).

| Metric | M0 Live Measured | M0 Committed Baseline / Allowlist | Notes / Existing Slack |
|---|---:|---:|---|
| **TS/Node Module-Size (>400L)** | **233 files / 165,607 lines** | 233 files / 169,019 lines | `9,118` production files scanned; `3,412` lines of uncollected slack |
| **Rust Module-Size (>400L)** | **32 files / 25,134 lines** | 32 files / 27,204 lines | `1,785` production `.rs` files scanned; `2,070` lines of uncollected slack |
| **Rust Function-Length (>=150L)** | **56 functions / 12,421 lines** | 56 functions / 12,421 lines | Top: `gltf.rs` `plan_bounded_glb` (619L) & `build_gltf` (373L) |
| **TS Escape Hatches (Total)** | **701** (`0` banned) | 701 | `as-any: 0`, `ts-ignore: 0` |
| &nbsp;&nbsp;↳ `any-type` | **163** | 163 | Top: `packages/cli` & `packages/sandbox` (>100 hits) |
| &nbsp;&nbsp;↳ `as-unknown-as` | **417** | 417 | Top: `cli/create.ts` (28), `geometry.worker.ts` (24), `scene.ts` (15) |
| &nbsp;&nbsp;↳ `catch-swallow` | **84** | 84 | Top: `panel-windows.ts` (6), `chatSlice.ts` (6), `laz-source.ts` (6) |
| &nbsp;&nbsp;↳ `promise-swallow` | **37** | 37 | Top: `gaussianDecodeStream.ts` (3), `useIfcLoader.ts` (2) |
| **Viewer `useEffect` calls** | **693** (`420` files) | 695 | Top: `ChatPanel.tsx` (11), `LocationMap.tsx` (9), `Viewport.tsx` (8) |
| **`react-hooks(exhaustive-deps)`** | **336** (`144` files) | 337 (`145` files) | Top: `useVisibleListRows.ts` (14), `PropertiesPanel.tsx` (14) |
| **`jsx-a11y` warnings** | **37** (`26` files) | 37 (`26` files) | Burnable to `0` (`combo-input.tsx` 4, `FloatingPanel.tsx` 3, etc.) |
| **`react(set-state-in-effect)`** | **0** (`0` files) | 0 | Already clean — keep at 0 |
| **UI Style Drift (Total)** | **2,210** | 2,231 | `21` units of uncollected slack |
| &nbsp;&nbsp;↳ `native-control` | **1,020** | 1,024 | Top: `SemanticPanel.tsx` (40), `ClashPanel.tsx` (19) |
| &nbsp;&nbsp;↳ `palette-class` | **487** | 499 | Top: `LensPanel.tsx` (58), `AutoColorEditor.tsx` (24), `IdsReportPreview.tsx` (23) |
| &nbsp;&nbsp;↳ `arbitrary-value` | **354** | 355 | Top: `McpLanding.tsx` (67), `PlaygroundChat.tsx` (21) |
| &nbsp;&nbsp;↳ `hex-literal` | **240** | 244 | Top: `Drawing2DCanvas.tsx` (26), `PlaygroundChat.tsx` (16) |
| &nbsp;&nbsp;↳ `bw-class` | **109** | 109 | Top: `PlaygroundChat.tsx` (30), `McpPlayground.tsx` (26) |
| **Unused Locals (`tsc --noUnusedLocals`)** | **522** (`26 / 86` pkgs) | 522 | **86% (450/522) in 3 pkgs:** `viewer-embed` (170), `viewer` (168), `parser` (112) |
| **Rust Positional Reads (`get(N)`)** | **671 reads / 117 files** | 117 rows (`125` lines w/ comments) | Top: `steel_shapes.rs` (26), `alignment.rs` (25), `shapes.rs` (24) |
| **Rust Float-Sort `partial_cmp`** | **4 files / 4 sites** | 4 rows (`13` lines w/ comments) | `0` violations, `0` stale; all 4 are verified non-sort uses |
| **Source-Text Assertions** | **23 TS files, 0 Rust files** | 23 TS (`101` lines w/ comments), 0 Rust | `20` of `23` are `scripts/**/*.test.mjs` added before widening |
| **Reviewed Architecture Inventories** | `raw-enum: 128`, `fed-id: 26/13`, `single-load: 28/15` | Same | `store-import-cycle-allowlist`: `0` (clean) |
| **Rust Production `.unwrap()`/`.expect()`** | **354** (`123` unwrap / `231` expect) | Unratcheted | Top crates: `geometry` (91), `landxml` (75), `export` (55), `processing` (42), `diff` (24) |
| **TS Workspace Dependency Graph** | **76 pkgs, 6 apps, 356 edges** | **0 cycles** (runtime & dev) | Top fan-out: `viewer-embed` (60), `viewer` (59), `cli` (34), `mcp` (29), `sdk` (21) |
| **Knip Dead Code (`pnpm knip`)** | **3,475 total issues** | Unratcheted | `270` unused files, `2,246` exports, `909` types, `25` dupes, `4` deps, `10` devDeps, `6` unlisted, `5` unresolved |

### Root-Cause Taxonomy

1. **Monolith gravity wells (Feature accretion without seam extraction):** `gltf.rs` (3,411L), `scene.ts` (3,976L), `renderer.ts` (3,587L), `ifc-creator.ts` (2,804L), `useIfcLoader.ts` (2,166L), `mutationSlice.ts` (2,085L), `mutable-property-view.ts` (1,861L), and `test-wasm-contract.mjs` (2,070L) accumulated multiple distinct responsibilities (data schema, planning, serialization, orchestration, UI state) in a single file before the 400-line ratchets existed.
2. **Untyped boundary edges:** Over 60% of `any-type` hits sit in `packages/cli/src/commands/*` and `packages/sandbox/src/bridge-*.ts`, where JSON command payloads and headless SDK adapters lacked narrowed DTO types. Over half of `as-unknown-as` hits come from polymorphic command dispatch (`cli/create.ts`), untyped worker messages (`geometry.worker.ts`), and WebGPU/Collab type mismatches.
3. **Concentrated hygiene debt:** 86% of `unused-locals` (450 of 522) lives in just three packages (`apps/viewer-embed`, `apps/viewer`, `packages/parser`). 100% of `jsx-a11y` (37 hits) sits in 26 viewer files. 20 of 23 TS source-text assertion allowlist rows live in `scripts/*.test.mjs`.
4. **Duplicated policy across parallel paths:** As noted in `packages/geometry/AGENTS.md`, WASM mesh extraction (`convertMeshCollectionToBatch` vs `collectMeshes`) is maintained in two places; `apps/viewer` repeats native `<button>`/`<input>`/`<select>` markup and raw palette classes across MCP/lens/semantic panels instead of consuming existing `components/ui/*` primitives and `@theme` tokens.
5. **Healthy macro topology:** The TS workspace graph (`76` packages, `6` apps, `356` runtime edges) has **0 dependency cycles**, and `store-import-cycle-allowlist.txt` is **0**. Our refactorings must strictly preserve this acyclicity.

---

## 3. Five-Pillar Target Architecture

### Pillar 1 — Rust Core / Export / Geometry Decomposition & Safety

**Goals:** Eliminate the largest Rust monoliths and long functions via genuine domain submodules, burn down `positional_read` debt to typed `ifc_lite_core::slot` constants, and audit/eliminate risky production `.unwrap()`s without altering any geometry or export bytes.

| Target | Current Size / Debt | Target Domain Architecture | Invariants |
|---|---|---|---|
| `rust/export/src/gltf.rs` | 3,411L (budget 4,028); 5 fns >=150L (1,499L total, max 619L) | Convert `gltf.rs` to `rust/export/src/gltf/mod.rs` + cohesive submodules: `options.rs` (`GltfOptions`, `GltfStats`, `VisibilityFilter`), `schema.rs` (glTF 2.0 JSON structs), `material.rs` (`make_material`, `attach_texture`, `geom_color_key`), `chunker.rs` (`Chunker`, `push_mesh`, decomposed `push_mesh_quantized`), `nodes.rs` (`node_extras`, `push_occurrence_node`, `site_restore`, `scene_root`, quaternion math), `build.rs` (`MeshView`, flat/instanced/collated builders, decomposed `build_gltf`), `streaming.rs` (`GltfBuffer`, decomposed `export_gltf_streaming_impl`), `bounded.rs` + `bounded_plan.rs` + `bounded_write.rs` (decomposed 619L `plan_bounded_glb` & 158L `write_bounded_glb`), `pack.rs` (`bake_mesh`, `pack_glb`). Keep existing `element_nodes`, `from_meshes`, `matrix`, `finish`, `texture` siblings. | Byte-identical `export_golden`, `gltf-validator` clean, `ifc_lite_export::gltf::*` public API unchanged. |
| `rust/geometry/src/alignment.rs` | 1,061L; `parse_horizontal` (160L); 25 positional reads | Split into `alignment/{mod.rs, horizontal.rs, vertical.rs, cant.rs, curve_eval.rs}`; migrate all 25 positional reads to `slot::*`. | Exact alignment sampling preserved; `rust/geometry` pub API unchanged. |
| `rust/geometry/src/extrusion.rs` | 792L (budget 1,078) | Split into `extrusion/{mod.rs, profile_extrude.rs, watertight.rs, caps.rs}` separating standard extrusion, watertight boolean-ready extrusion, and cap/sidewall generation. | `mesh_determinism*.json` byte-identical. |
| `rust/geometry/src/cdt.rs` | 1,578L (budget 1,617) | Split into `cdt/{mod.rs, mesh_state.rs, locate.rs, constraint.rs, steiner.rs, refine.rs, pslg.rs}` alongside existing `enc_grid`, `incircle`, `insertion`, `predicates`. | Exact predicates & conforming CDT output byte-identical. |
| `rust/geometry/src/space_dcel/mod.rs` | 1,293L (budget 1,472) | Extract `types.rs`, `topology.rs`, `build.rs`, `face_extract.rs` alongside existing `arrangement`, `geom2d`, `remove`, `walk`. | All `space_dcel` tests & public types unchanged. |
| `rust/geometry/src/facet_weld.rs` | 449L; `weld_near_coplanar_facets` (332L) | Decompose `weld_near_coplanar_facets` into named stages (coplanar grouping, loop extraction, retriangulation) and bring `facet_weld.rs` <= 400L. | `mesh_determinism*.json` unchanged. |
| `positional_read_allowlist.txt` | 671 reads / 117 files | Convert top Wave 1 clusters (`steel_shapes.rs` 26, `alignment.rs` 25, `shapes.rs` 24, `curve_source.rs` 19, `profiles/mod.rs` 16, `data_model/properties.rs` 19, `processor/properties.rs` 16, `step_log/*` 29) to `ifc_lite_core::slot::<Entity>::<ATTR>`. | Schema-version aware reads; exact allowlist row updates. |
| Rust production `.unwrap()`/`.expect()` | 354 (`123` unwrap / `231` expect) | Audit and eliminate genuine panicking `.unwrap()`s on untrusted input in `rust/diff`, `rust/export`, `rust/processing`, `rust/geometry` (preserving proven infallible invariants and avoiding numeric clippy rewrites per `rust/AGENTS.md`). | Zero panic regressions on malformed IFC; WASM abort safety improved. |
| `float-sort-comparator-allowlist.txt` | 4 files / 4 sites | All 4 remaining sites are audited non-sort uses (`float_order.rs` itself, `raw_rebase.rs` rounding check, and 2 `rust/diff` NaN-rejecting predicates). Keep `float_order.rs` & `raw_rebase.rs`; document or replace `rust/diff` predicates only if cleaner without altering NaN semantics. | `check-float-sort-comparators.mjs` stays 0 violations / 0 stale. |

---

### Pillar 2 — TS `packages/*` Domain Architecture, Deduplication & Dead Code

**Goals:** Break up monolithic package classes/modules along clean domain boundaries, deduplicate parallel extraction policies, and burn down safe internal `knip` dead code without breaking semver-pinned `scripts/api-surface.json`.

| Target | Current Size | Target Domain Architecture | Public API / Seam Notes |
|---|---:|---|---|
| `packages/create/src/ifc-creator.ts` | 2,804L | Extract domain emitter modules mirroring existing `ifc-creator-*.ts` helpers: `ifc-creator-context.ts` (shared emitter interface), `ifc-creator-geometry.ts` (placements, directions, profiles, solids, shape reps), `ifc-creator-elements.ts` (structural/architectural element builders), `ifc-creator-openings.ts` (doors, windows, openings, hosted voids), `ifc-creator-generic.ts` (`addElement`, `addAxisElement`, generic profiles), `ifc-creator-schedule-api.ts` (4D/5D delegation). `IfcCreator` stays a thin cohesive facade (<= 400L). | `IfcCreator` public class & method signatures 100% unchanged; `api-surface.json` unchanged. |
| `packages/mutations/src/mutable-property-view.ts` | 1,861L | Extract cohesive domain collaborators: `overlay-transactions.ts` (`prepareAtomic`/`runAtomic`), `overlay-property-ops.ts` (pset read/write/delete), `overlay-quantity-ops.ts` (qto read/write/delete), `overlay-attribute-ops.ts` (entity attributes, type overrides, placements), `overlay-serialization.ts` (JSON export/import & history inspection). `MutablePropertyView` stays <= 400L facade. | Public class surface & cooperative overlay contract 100% preserved. |
| `packages/export/src/merged-exporter.ts` | 1,468L | Split into `merged/types.ts`, `merged/entity-remapper.ts`, `merged/spatial-merger.ts`, `merged/step-emitter.ts`, with `merged-exporter.ts` <= 400L orchestrator. | All exports in `@ifc-lite/export` preserved. |
| `packages/geometry/src/geometry.worker.ts` & `index.ts` | 1,768L & 1,486L | **Deduplicate** WASM mesh extraction (`convertMeshCollectionToBatch` vs `collectMeshes`, documented in `packages/geometry/AGENTS.md`) into shared `wasm-mesh-extract.ts` supporting both `get(i)` copy and `takeMesh(i)` move with deterministic `try/finally .free()`. Decompose `geometry.worker.ts` (message handlers, prepass handler, batch processor, symbolic/instanced extraction) and `index.ts` (processor class, streaming pipeline, batch helpers) below 400L. | Preserves `new Worker(new URL('./geometry.worker.ts', import.meta.url))` build rewrite & `pnpm test:wasm-contract`. |
| `packages/viewer/src/viewer-html.ts` | 1,485L | Extract `viewer-html-styles.ts`, `viewer-html-markup.ts`, `viewer-html-client.ts` (cohesive template layers) so `viewer-html.ts` composes them cleanly <= 400L. | Exact HTML output preserved. |
| `packages/renderer/src/scene.ts` & `renderer.ts` *(Wave 2)* | 3,976L & 3,587L | Prove cohesive internal seam extractions (e.g., `scene-batch-store.ts`, `scene-instancing.ts`, `scene-visibility.ts`, `renderer-pass-setup.ts`, `renderer-picking.ts`) keeping `Scene` & `Renderer` public surfaces intact for Phase 2 rebase after PRs #13178/#13192/#12952 settle. | Strictly isolated into Wave 2 commits for clean cherry-pick/rebase. |
| `pnpm knip` dead-code burn-down | 3,475 issues (`270` files, `2,246` exports, `909` types) | Classify & burn down: (a) remove genuinely dead internal files/exports/types in `apps/viewer/src/*` and non-public internal modules of `packages/*`, (b) remove duplicate exports (`25`) and truly unused `dependencies`/`devDependencies` (`14`), (c) NEVER remove an export pinned in `scripts/api-surface.json` without an explicit Phase 2 changeset decision. | Zero `api-surface.json` accidental removals; `pnpm build` & `pnpm typecheck` green. |

---

### Pillar 3 — Type Soundness, Zero Silent Catches & Numeric/Hygiene Safety

**Goals:** Sharply reduce `ts-escape-hatches` (`701` → target `< 250`, with `catch-swallow: 84 -> 0` and `promise-swallow: 37 -> 0`), eliminate `unused-locals` (`522` → target `<= 20` / `0`), and maintain `0` banned escape hatches (`as-any`, `ts-ignore`).

1. **Zero silent catches (`84 catch-swallow` + `37 promise-swallow` → `0`):**
   - Audit every single empty `catch {}` and `.catch(() => {})`.
   - Where failure indicates a real operational bug (network/storage/decode/worker error), log with contextual error reporting or propagate to caller state.
   - Where swallowing is genuinely required (e.g. `localStorage` in private browsing, already-closed popout `Window`, AbortError during unmount cleanup), document with an explicit `// swallow-ok: <concrete reason>` per `AGENTS.md`.
2. **Eliminate explicit `any` (`163` → `< 30`):**
   - `packages/cli/src/commands/{ask,query-output,query-aggregation,schedule,schema,export,mutate}.ts` (~75 hits): replace `: any` with typed `@ifc-lite/sdk` / `@ifc-lite/parser` / `unknown` + narrowing helpers.
   - `packages/sandbox/src/bridge-{structural,schedule,...}.ts` (~25 hits): type bridge parameters using `Record<string, unknown>` + schema validators or imported domain types.
   - `packages/export/src/glb.ts` (8 hits): define strict glTF 2.0 JSON interfaces for TS GLB writer/reader.
3. **Burn down `as unknown as` (`417` → `< 150`):**
   - `packages/cli/src/commands/create.ts` (28 hits): replace raw untyped dispatch casts with typed parameter parsers / discriminated union command schema.
   - `packages/geometry/src/geometry.worker.ts` (24 hits): replace double-casts on `self` / `postMessage` / WASM return objects with typed `DedicatedWorkerGlobalScope` & WASM interface narrowing.
   - `packages/collab/src/{branch/history-automerge.ts,security/e2e.ts}` (17 hits), `packages/extensions/src/flavor/merge.ts` (9 hits), `apps/viewer/src/store/slices/{modelSlice,uiSlice}.ts` (16 hits): fix underlying generic/interface types instead of double-casting.
4. **Unused locals sweep (`522` → `0` or near-`0`):**
   - Sweep the three mega-offenders first: `apps/viewer-embed` (170), `apps/viewer` (168), `packages/parser` (112) = 450/522 (86%), then `packages/drawing-2d` (17), `packages/sdk` (10), and all remaining 21 non-zero packages.
   - Lock down `scripts/unused-locals-baseline.json` via `pnpm lint:baseline`.

---

### Pillar 4 — Viewer State/Slice Architecture, React Purity, A11y & UI Convergence

**Goals:** Decompose monolithic Zustand slices and viewer panels into domain-focused modules, burn `jsx-a11y` from `37 → 0`, eliminate derived/sync `useEffect` chains and `exhaustive-deps` warnings, and reduce `ui-drift` using existing design primitives and `@theme` tokens.

| Target | Current Debt | Target Domain Architecture |
|---|---|---|
| `apps/viewer/src/store/slices/mutationSlice.ts` | 2,085L | Split into cohesive action builders composed by `createMutationSlice`: `mutation-property-actions.ts`, `mutation-placement-actions.ts`, `mutation-authoring-actions.ts`, `mutation-duplicate-actions.ts`, `mutation-history-actions.ts`. Preserve `ViewerState` & `check-store-import-cycles.mjs` (`0` cycles). |
| `apps/viewer/src/store/slices/scheduleSlice.ts` | 1,268L | Split into `schedule-state.ts`, `schedule-task-actions.ts`, `schedule-playback-actions.ts`, `schedule-import-actions.ts` composed by `scheduleSlice.ts` (<= 400L). |
| `apps/viewer/src/components/viewer/Drawing2DCanvas.tsx` | 1,446L; 26 hex literals | Split into `drawing2d/palette.ts` (theme-aware drafting palette), `drawing2d/render-scene.ts`, `drawing2d/render-annotations.ts`, `drawing2d/useDrawing2DInteractions.ts`, keeping `Drawing2DCanvas.tsx` <= 400L. |
| `apps/viewer/src/components/mcp/playground-dispatcher.ts` | 1,541L | Split dispatch handlers by tool domain (`dispatcher-query.ts`, `dispatcher-geometry.ts`, `dispatcher-viewer.ts`, `dispatcher-authoring.ts`, `dispatcher-analysis.ts`) with a thin router in `playground-dispatcher.ts` (<= 400L). Keep `single-load-path-reviewed-files.txt` exact. |
| `apps/viewer/src/components/viewer/ChatPanel.tsx` | 1,428L; 11 `useEffect`s | Split into `chat/ChatComposer.tsx`, `chat/ChatMessageList.tsx`, `chat/ChatHeader.tsx`, `chat/useChatSession.ts`; replace prop/state-sync `useEffect`s with render-time derivation and event handlers. |
| `jsx-a11y` (26 files) | 37 warnings | Burn **`37 → 0`**: replace clickable `<div>`/`<span>` with `<button>` or keyboard-accessible roles, add missing `aria-label`/label associations in `combo-input.tsx`, `FloatingPanel.tsx`, `SearchInlinePopoverBody.tsx`, `SidebarDock.tsx`, `ShareScopeField.tsx`, `HudValueField.tsx`, and all 20 single-hit files. |
| `viewer-use-effect` & `exhaustive-deps` | 693 calls / 336 warnings | Convert redundant sync/derived `useEffect` chains (target `< 600` calls) and resolve `exhaustive-deps` warnings (target `< 150`) starting with top clusters (`useVisibleListRows.ts`, `useDxfUnderlay.ts`, `CommandPalette.tsx`, `InfluxPanel.tsx`, `BulkPropertyEditor.tsx`, `ModelMetadataPanel.tsx`, `ChatPanel.tsx`, `LocationMap.tsx`). |
| `ui-drift` (2,210 total) | 1,020 native, 487 palette, 354 arb, 240 hex, 109 bw | Migrate top Wave 1 panels (`SemanticPanel.tsx` 40 native, `LensPanel.tsx` 67, `AutoColorEditor.tsx` 33, `LensLegendRows.tsx` 28, `IdsReportPreview.tsx` 23, `McpLanding.tsx` 96, `PlaygroundChat.tsx` 84, `McpPlayground.tsx` 56, `WelcomeRecentFiles.tsx` 39, `WelcomeLayerScene.tsx` 35) to `components/ui/*` primitives (`Button`, `Input`, `Select`, `Badge`) and `@theme` semantic CSS tokens. |
| Wave 2 Viewer Seams | `useIfcLoader.ts` (2,166L), `PropertiesPanel.tsx` (1,759L), `Viewport.tsx` (1,436L) | Prove clean internal hook/handler extractions on Wave 2 commits without conflicting with Wave 1 PRs; preserve `single-load-path` & `federation-id-math` invariants and `bootstrap.tsx` / `apps/viewer/AGENTS.md` contracts. |

---

### Pillar 5 — Test/Contract Architecture & Ratchet Tightening

**Goals:** Decompose oversized test harnesses into domain modules, replace brittle source-text assertions with real behavioral/AST tests, and commit tightened ratchets across all machine-enforced gates.

1. **`scripts/test-wasm-contract.mjs` (2,070L → < 250L runner + `scripts/wasm-contract/*.mjs`):**
   - Split by contract domain: `helpers.mjs`, `prepass.mjs`, `mesh-geometry.mjs`, `instancing.mjs`, `styles-textures.mjs`, `symbolic-section.mjs`, `disposal-errors.mjs`.
   - `pnpm test:wasm-contract` runs the exact same assertions against the real built `@ifc-lite/wasm` runtime.
2. **`scripts/source-text-assertion-allowlist.txt` (23 TS files → sharp reduction):**
   - Audit all 23 rows (noting `packages/data/scripts/generate-ifc-schema.test.ts`, `packages/geometry/src/prepass-class-spans.test.ts`, and `apps/viewer/src/hooks/modelLoadedGeometryProps.test.ts` are explicitly documented blockers; focus on the 20 `scripts/**/*.test.mjs` rows added in #3639/#3754 — especially `scripts/review/*`, `scripts/check-module-size.test.mjs`, `scripts/check-clash-degenerate-reason-parity.test.mjs`, `scripts/check-collab-room-model-target.test.mjs`, `scripts/check-server-bin-targets.test.mjs`, `scripts/docs/check-doc-samples.test.mjs`).
   - Convert source-text greps into behavioral runs / exported API tests / parsed AST checks, deleting each cleared row so `check-source-text-assertions.mjs` enforces the tighter list.
3. **Downward ratchet lock-in:**
   - Update all allowlists/baselines strictly downward and verify `node scripts/pre-handoff.mjs` passes with 0 failures.

---

## 4. Conflict-Awareness Wave Matrix

Cross-referenced against live open PRs on `origin/main` (2026-12-10) so Phase 2 lands smoothly with minimal rebase friction.

### Wave 1 — Low-Conflict Targets (Ship First in Phase 2)

| Domain / Target | Pillar | Live Open-PR Overlap | Rationale |
|---|---|---|---|
| `rust/export/src/gltf.rs` -> `gltf/*` | P1 | None (PR #12447 already merged at `33ad4a74d4`) | Largest Rust monolith (3,411L) & 5 biggest Rust fns (1,499L); zero active conflict |
| `rust/geometry/src/{alignment,extrusion,cdt,space_dcel,facet_weld}` | P1 | None (PR #13176 only adds `gpu_parametric.rs`) | High-ROI Rust decomposition & positional reads |
| `rust/processing/tests/positional_read_allowlist.txt` sweep | P1 | Low (avoid `wasm-bindings/src/api/gpu_meshes/*` in PR #13170) | Pure schema-typed `slot::*` conversions |
| `packages/create/src/ifc-creator.ts` | P2 | None | 2,804L monolith, clean internal delegation |
| `packages/mutations/src/mutable-property-view.ts` | P2 | None | 1,861L monolith, clean collaborator extraction |
| `packages/export/src/merged-exporter.ts` | P2 | None | 1,468L monolith, self-contained |
| `packages/viewer/src/viewer-html.ts` | P2 | None | 1,485L template split |
| `packages/cli` & `packages/sandbox` escape hatches | P3 | None | Eliminates >50% of `any-type` and top `as-unknown-as` cluster |
| `catch-swallow` (84) & `promise-swallow` (37) -> 0 | P3 | Minimal (skip `useIfcLoader.ts` until Wave 2 if needed) | Repo-wide error-handling soundness |
| `unused-locals` sweep (522 -> ~0) | P3 | Low (`viewer-embed`, `parser`, `drawing-2d`, `sdk`, non-hot `viewer` files) | Huge hygiene win across 26 packages |
| `apps/viewer/src/store/slices/{mutationSlice,scheduleSlice}.ts` | P4 | None | 3,353 combined lines of monolith slices |
| `apps/viewer/src/components/viewer/{Drawing2DCanvas,ChatPanel}.tsx` | P4 | None | 2,874 combined lines + 11 effects + 26 hex literals |
| `apps/viewer/src/components/mcp/{playground-dispatcher,McpLanding,PlaygroundChat,McpPlayground}.*` | P4 | None | 4,097 combined lines + 259 UI drift hits! |
| `jsx-a11y` (37 -> 0) & `ui-drift` Wave 1 panels | P4 | Low (avoid `StatusBar`, `HierarchyPanel`, `ActivityBar`, `RibbonToolbar` touched by PRs #13198–#13200) | High-impact accessibility & token convergence |
| `scripts/test-wasm-contract.mjs` & `source-text-assertion-allowlist` | P5 | None | 2,070L script decomposition + behavioral test upgrades |
| `pnpm knip` internal dead-code burn-down | P2/P5 | Low (skip files touched by Wave 2 PRs) | Immediate dead-code reduction |

### Wave 2 — Hot-Path Targets Shared With Currently-Landing PRs (Rebase & Ship After In-Flight PRs Land)

| Target | Active Open PRs | Coordination Rule |
|---|---|---|
| `packages/renderer/src/{scene,renderer}.ts` | PR #13178 (`ExternalTileLayer`), PR #13192 (optics), PR #12952 (GPU tessellation), PR #12042 (highlight theme) | Prove clean domain seams in exploratory branch on separate commits; rebase after #13178/#13192 merge before opening Phase 2 PRs. |
| `apps/viewer/src/hooks/useIfcLoader.ts` & `packages/geometry/src/{geometry-parallel,geometry.worker,index}.ts` | PR #13015 / #13010 (OOC streaming), PR #12956 (exploratory OOC) | Deduplicate `wasm-mesh-extract.ts` cleanly; coordinate `geometry-parallel.ts` & `useIfcLoader.ts` Phase 2 PRs after #13010/#13015 settle. |
| `apps/viewer/src/components/viewer/PropertiesPanel.tsx` | PR #13194 (OPFS async hydration) | Wait for #13194 to land before Phase 2 split of `PropertiesPanel.tsx`. |
| `apps/viewer/src/components/viewer/Viewport.tsx` & camera controls | PR #12980 (OPFS reopen), PR #13195/#13193 (camera pan/zoom) | Wait for #12980/#13193 to land before Phase 2 `Viewport.tsx` decomposition. |
| `apps/viewer/src/components/viewer/{ClashPanel,RibbonToolbar,HierarchyPanel,StatusBar,sidebar/*}` | PR #13201 (clash), PR #13198–#13200 (IA/ribbon/sidebar/status) | Exclude from Wave 1 UI-drift / a11y sweeps unless zero conflict; fold into Wave 2. |
| `rust/clash/` & `rust/wasm-bindings/` | PR #13201 (clash), PR #13170/#13169/#13176/#13183/#12992 (WASM/unbounded/lazy extras) | Do NOT refactor `rust/clash` or `rust/wasm-bindings` in Wave 1; defer to Wave 2 after those PRs settle. |

---

## 5. M1 Adversarial Council Review & Resolution Log

*(Populated after fresh-context reviews from `codex_hotmail / gpt-6.2-sol (xhigh)` and `antigravity_hotmail / claude-opus-5-5`, prior to M2 implementation.)*

- **Review #1 (Architecture, API/Semver, Perf/WASM-size, Anti-Fake-Split):** *Pending*
- **Review #2 (Rust Safety/Determinism, React/Store Invariants, Wave 1/Wave 2 Conflict Realism):** *Pending*

---

## 6. M0 -> M3 Scorecard & Phase 2 Distillation Roadmap

*(Populated in M3 with measured before/after deltas, full fleet verification receipts, and exact `<= 1,500`-line Phase 2 PR stack.)*
