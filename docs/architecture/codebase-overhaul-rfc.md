# Full-Codebase Architecture, Code Quality & Maintainability Overhaul RFC

**Status:** M1 Council-Reviewed & Approved for M2 Execution (PR #13225)  
**Baseline Commit:** `8ebc98755b` (`origin/main`)  
**Scope:** Entire `ifc-lite` monorepo (`76` TS packages, `6` apps, `23` Rust crates, `scripts/*`)  
**Scorecard Tool:** `node scripts/perf/codebase-health-scorecard.mjs [--json]` (unit-tested in `scripts/perf/codebase-health-scorecard.test.mjs`)

---

## 1. Charter, Standing Principles & Verification Protocol

This RFC defines a full-repository structural overhaul across five pillars: Rust decomposition & safety, TypeScript package architecture & dead-code removal, type/error soundness, viewer state/React/a11y/UI convergence, and test/contract ratchet tightening.

Every change in this program obeys six non-negotiable rules (amended per M1 Adversarial Council reviews):

1. **No mechanical splits ("anti-fake-split rule").** Never chop a file into `foo-part1.ts` / `foo-part2.ts` or punch broad `this as unknown as Host` holes across mutable state to game the 400-line ratchet. Every extracted module owns a single domain responsibility with narrow, explicit contracts.
2. **Behavior, determinism & recursion-guard preservation.** Zero product regressions, zero feature creep, zero new LLM/AI plumbing. In decomposed Rust geometry code, ban new `std::collections::HashMap`/`HashSet` iteration and any reordering of floating-point operations. Never split a recursive walk cycle across files (`scripts/check-refwalk-guards.mjs` is single-file only and `CANDIDATE_FLOOR = 21` has zero margin), and never lower `CANDIDATE_FLOOR`.
3. **Public-API, declaration & bundle discipline.** Internal decompositions preserve published package surfaces, **consumer-facing `.d.ts` signatures** (not merely export names in `scripts/api-surface.json`, which omits parameter/callback/protected-member types), Rust crate-root `pub use` items (`scripts/check-rust-api-surface.mjs`), `pub mod space_dcel::*` paths, committed WASM typings (`packages/wasm/pkg/ifc-lite.d.ts`), `NAMESPACE_SCHEMAS` / `bim-globals.d.ts`, and `tests/perf-ratchets/bundle.json` ceilings (plus startup/first-use asset graphs and `audit-viewer-eager`).
4. **Ratchets move strictly downward (with explicit move-order rule).** Never pass `--allow-raise` / `--allow-increase`. Because per-file ratchets (`jsx-a11y`, `exhaustive-deps`, `i18n-literals`) treat moving an unfixed warning into a new file as a regression at the destination, **every per-file warning MUST be fixed in place BEFORE moving code to a new file**. Keep 2018-style Rust module layouts (`x.rs` + `x/` submodules, never renaming `x.rs` → `x/mod.rs`) so `#[path]` test hooks, allowlist rows, and git blame stay intact.
5. **Site-pinning rule for reviewed-inventory gates.** Gates that pin sites to exact paths (`single-load-path`, `federation-id-math`, `raw-entity-enumeration`) must NOT be bypassed with aliases or `@raw-entity-enumeration-ok` markers. Keep reviewed calls in the original thin router file, or move them explicitly alongside the exact reviewed-row update in the same PR.
6. **Conflict-aware distillation & anti-silent-revert.** Phase 1 (`M0 -> M3`) proves the full end-state on a Draft exploratory branch. Phase 2 builds every PR (`<= 1,500` changed lines, one defect class or seam per PR) fresh from `origin/main` (re-applying clean transforms rather than cherry-picking stale files that could trip `scripts/check-silent-revert.mjs`), ordered by complete paginated open-PR conflict checks.

### 1.1 Refactor PR Verification & Revert-Oracle Protocol (Closes Council R2-C1, R2-H5, R1-6)

Behavior-preserving refactors cannot pass `scripts/check-test-revert-oracle.mjs --ci` unaided:
- Changing production code without touching tests returns `UNOBSERVED` (blocks `Build + WASM + Rust + Node`).
- Editing tests only to import newly created modules fails to compile/load when production is reverted (`INCONCLUSIVE`).
- Never count a ratchet or digest test (`module_size_ratchet.rs`) as a behavioral observer.

Therefore Phase 2 follows a two-step **Witness-First Refactor Protocol**:
1. **Behavioral witnesses land first** in standalone PRs against `main` where coverage is currently thin:
   - Hash-pinned witnesses for bounded, streaming, quantized, and instanced GLB export across >= 3 fixtures (closing the gap where `export_golden` only tests `try_export_glb(&GltfOptions::default())` and `glb_from_meshes`).
   - Alignment sampling dumps on IFC4X1 and IFC4X3 fixtures, and a CDT output hash witness.
   - `mutationSlice.lazy.ts` vs `mutationSlice.ts` exported key-set parity test.
2. **Pure structural refactor PRs** cite those witnesses, attach base-vs-branch byte-identity receipts (and for perf-sensitive Rust paths under `AGENTS.md`: 5-iteration paired `scripts/perf/probe.sh` verdicts on `AC20-FZK-Haus.ifc`, `ISSUE_129`, and `Holter` where applicable, plus `glb_export_profile` time/output-size — setting an explicit nonzero `IFC_LITE_GLB_STREAM_THRESHOLD_MB` no greater than the fixture size, e.g., `<= 64` on a `>= 64 MiB` fixture, for bounded-streaming changes — and whole-export peak RSS via `/usr/bin/time -v` on Linux or `/usr/bin/time -l` on macOS, or phase-aware RSS around serialization when meshing sets the process peak), and either request maintainer-applied `revert-oracle-exempt` (required when a refactor adds no new production file) or supply a surgical `--mutation <patch>` verifying the witness catches a real bug. When a structural PR changes no tests (because the witness landed separately), pass `--test <witness>` alongside `--mutation <patch>` locally so `scripts/check-test-revert-oracle.mjs` does not abort on zero changed tests, and register a newly added `tests/evidence/<slug>/oracle.json` manifest (with the fields validated by `scripts/revert-oracle-discover.mjs`, explicitly setting `"test"` to the separately landed witness and adding a production file so CI discovery selects both `--mutation` and `--test` automatically).

---

## 2. M0 Baseline Scorecard (`origin/main @ 8ebc98755b`)

Measured on the `origin/main @ 8ebc98755b` tree via the exploratory M0 scorecard commit (`4a1e7188f8` in §6.1, adding only the scorecard script atop `8ebc98755b`; reproducible from any branch carrying this script via `node scripts/perf/codebase-health-scorecard.mjs --root <path-to-8ebc98755b-checkout> --json`), hardened to separate `live` measurements from ratchet `budget` rows — tagging each budget's `source` as `committed-*` vs `worktree-*` against `meta.commit` — mirror `rust/processing/tests/common/source_walk.rs`, preserve `#2` function keys, validate Knip JSON schema, handle `#![cfg(test)]`/`cfg(all(test, ...))`/test-gated struct fields, and stamp `dirty` worktree status.

| Metric | M0 Live Measured | M0 Committed Budget / Allowlist | Measurement Source & Notes |
|---|---:|---:|---|
| **TS/Node Module-Size (>400L)** | **233 files / 165,607 lines** | 233 files / 169,019 lines | Live walk (`9,118` prod files); `3,412` lines uncollected slack |
| **Rust Module-Size (>400L)** | **32 files / 25,134 lines** | 32 files / 27,204 lines | Live walk matching `source_walk.rs` (`1,785` prod `.rs`); `2,070` lines slack |
| **Rust Function-Length (>=150L)** | *(run `cargo test ... print_current_offenders`)* | 56 rows / 12,421 budget lines | Committed allowlist carries slack (e.g., `gltf.rs` `build_gltf` is already 15L live vs 373L budget!) |
| **TS Escape Hatches (Total)** | **701** (`0` banned) | 701 | Live AST scan (`as-any: 0`, `ts-ignore: 0`) |
| &nbsp;&nbsp;↳ `any-type` / `as-unknown-as` | **163** / **417** | 163 / 417 | Top: `cli` & `sandbox` (`any`), `cli/create.ts` & `geometry.worker.ts` (`as-unknown-as`) |
| &nbsp;&nbsp;↳ `catch-swallow` / `promise-swallow` | **84** / **37** | 84 / 37 | Track real fixes vs `swallow-ok:` markers separately (R2-H10) |
| **Viewer `useEffect` calls** | **693** (`420` files) | 695 | Live AST spelling census (informational; not a blind numeric quota) |
| **`react-hooks(exhaustive-deps)`** | **336** (`144` files) | 337 (`145` files) | Live oxlint JSON |
| **`jsx-a11y` warnings** | **37** (`26` files) | 37 (`26` files) | Live oxlint JSON (`11` of `26` files overlap draft PR #12927) |
| **`react(set-state-in-effect)`** | **0** (`0` files) | 0 | Clean — keep at 0 |
| **UI Style Drift (Total)** | **2,210** | 2,231 | Live scan (`native: 1020`, `palette: 487`, `arb: 354`, `hex: 240`, `bw: 109`) |
| **Unused Locals (`tsc --noUnusedLocals`)** | *(run `node scripts/check-unused-locals.mjs`)* | **522** (`26/86` pkgs) | Two-way exact CI gate; 86% (450/522) in `viewer-embed` (170), `viewer` (168), `parser` (112) |
| **Rust Positional Reads (`get(N)`)** | *(exact CI gate)* | **671 reads / 117 files** | Two-way exact CI gate (`positional_read_ratchet.rs`) |
| **Rust Float-Sort `partial_cmp`** | **4 files / 4 sites** | 4 rows (`0` viol, `0` stale) | All 4 audited non-sort uses |
| **Source-Text Assertions** | **23 TS, 0 Rust** | 23 TS, 0 Rust | `13` of `20` `scripts/` rows are merge-queue/release governance tests (out of Wave 1 scope) |
| **Reviewed Inventories** | `raw-enum: 128`, `fed-id: 26/13`, `single-load: 28/15` | Same | `store-import-cycle`: `0` (note: checks `store/index.ts` only; slice-to-slice checked separately) |
| **Rust Prod `.unwrap()`/`.expect()` Census** | **355** (`123` unwrap, `232` expect) | Unratcheted census | Includes `133` `cfg(any(test,..))` attrs, `rust/python`, & bins; census, not a blind target (R2-L1) |
| **TS Manifest Dependency Graph** | **76 pkgs, 6 apps, 356 edges** | **0 cycles** | Manifest-level only; runtime intra-slice imports audited separately (R1-13, R2-M11) |
| **Knip Dead Code (`pnpm knip`)** | **3,475 issues** (Knip 6.49.0) | Unratcheted | `270` files, `2,246` exports, `909` types, `25` dupes, `4` deps, `10` devDeps, `6` unlisted, `5` unresolved |

---

## 3. Five-Pillar Target Architecture (Revised per Council Findings)

### Pillar 1 — Rust Core / Export / Geometry Decomposition & Safety

**Invariants:** Keep 2018-style `x.rs` + `x/` submodules (never rename to `x/mod.rs`). Verify every Rust checkpoint with `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo check -p ifc-lite-export --no-default-features` (engine WASM feature set), and `rust/python` build check where public crates are touched.

| Target | Live Size / Debt | Revised Domain Ownership Design | Safety / Perf / Determinism Contract |
|---|---|---|---|
| `rust/export/src/gltf.rs` | 3,411L (budget 4,028); 5 fn rows (`plan_bounded_glb` 619L, `export_gltf_streaming_impl` 190L, `push_mesh_quantized` 159L, `write_bounded_glb` 158L; `build_gltf` is already 15L live!) | **Keep `gltf.rs` as module root** alongside existing `gltf/{element_nodes,from_meshes,matrix,finish,texture}.rs`. Extract into `gltf/`: `schema.rs` (glTF JSON structs), `options.rs` (`GltfOptions`, `GltfStats`, `VisibilityFilter`), `material.rs` (`make_material`, `attach_texture`, `geom_color_key`), `chunker.rs` (`Chunker` owns binary runs, flush, alignment, index-width & returns written ranges to accessor assembly; decompose `push_mesh_quantized`), `nodes.rs` (transform/node extras/scene root), `build.rs` (`MeshView`, flat/instanced/collated builders), `streaming.rs` (decomposed `export_gltf_streaming_impl`), `bounded.rs` + `bounded_plan.rs` + `bounded_write.rs` (private bounded owner: checked `BoundedGlbPlan` validated before writing, decomposing `plan_bounded_glb` & `write_bounded_glb` < 150L), `pack.rs` (`bake_mesh`, `pack_glb`). | Preserve `rust/export/src/lib.rs` `pub use gltf::{...}` verbatim; keep `cfg(feature = "gltf-textures")` clean; zero generic monomorphization bloat; add hash-pinned tests covering bounded, streaming, quantized, and instanced GLB. |
| `rust/geometry/src/extrusion.rs` | 792L (budget 1,078); lines 463–792 are inline `#[cfg(test)]`! | Move inline `mod tests` to `extrusion_tests.rs` (house pattern alongside existing `extrusion_watertight_tests.rs` & `extrusion_byte_identity_tests.rs`), dropping to ~462L; extract lofting/partial-void helper without duplicating `extrusion_generic.rs` so `extrusion.rs` <= 400L. | `mesh_determinism*.json` byte-identical; zero new HashMap/float reordering. |
| `rust/geometry/src/alignment.rs` | 1,061L; `parse_horizontal` (160L); 25 positional reads | Keep `alignment.rs` root; reuse existing 6 `alignment_*` siblings (do NOT duplicate `alignment_sampling_curve.rs`); decompose `parse_horizontal` (< 150L) and extract vertical/cant parsing into `alignment/` submodules. Classify all 25 positional reads: convert fixed `Slot` reads now, isolate any `SchemaSlot` (`PREDEFINED_TYPE`, `AXIS`) changes with multi-schema IFC4X1/4X3 tests! | `rust/python` (`sample_alignment_axes`) builds clean; alignment sampling bit-identical. |
| `rust/geometry/src/cdt.rs` | 1,578L (budget 1,617) | Smaller, invariant-safe cut (R1-10): keep `Cdt` topology mutation invariants cohesive; extract read-only triangle location (`cdt/locate.rs`), PSLG entry/extraction adapters (`cdt/pslg.rs`), and work-budget / refinement driver (`cdt/refine.rs`) alongside existing `cdt/{enc_grid,incircle,insertion,predicates}.rs`. | Exact predicates & conforming CDT output byte-identical; zero perf regression. |
| `rust/geometry/src/space_dcel/mod.rs` | 1,293L (budget 1,472); **`pub mod space_dcel`** | Keep `pub mod space_dcel` and re-export every public symbol via `pub use` from private submodules (`types.rs`, `topology.rs`, `build.rs`, `face_extract.rs`) so `wasm-bindings/space_plate*.rs` paths never move. | Zero Rust API changes; all `space_dcel` tests green. |
| `rust/geometry/src/facet_weld.rs` | 449L; `weld_near_coplanar_facets` (332L) | Keep `facet_weld.rs` root; decompose `weld_near_coplanar_facets` into named deterministic stages (`facet_weld/coplanar_groups.rs`, `facet_weld/retriangulate.rs`) preserving deterministic ordering (zero `HashMap` iteration!). | `mesh_determinism*.json` & void-cut tests byte-identical; `facet_weld.rs` <= 400L & fn row deleted. |
| `positional_read_allowlist.txt` | 671 reads / 117 files | Convert **fixed `Slot`** reads in non-colliding Wave 1 files (`steel_shapes.rs` 26, `shapes.rs` 24, `curve_source.rs` 19, `data_model/properties.rs` 19, `processor/properties.rs` 16, `step_log/*` 29, etc.). **Do NOT convert chase-loop `get`/`get_ref` cursors in `profiles/mod.rs` or any file where `check-refwalk-guards.mjs` candidate count changes.** Defer `SchemaSlot` reads (behavior changes on 4X1/4X2) to dedicated defect PRs with multi-schema fixtures, and exclude files touched by #13176/#12952/#13192. | `check-refwalk-guards.mjs` stays at exact 21 candidates; `positional_read_ratchet` exact-match green. |
| Rust `.unwrap()`/`.expect()` audit | 355 census | Audit untrusted-input reachability ONLY; never add `ExportError` variants (semver-major), never write `check-leaf-reader-copies` patterns, never rewrite numeric clamps. Replace genuine untrusted-input panics with bounded error handling + malformed-input tests; document proven invariants as `expect("invariant: ...")`. | Zero parity/census regressions; WASM size does not regress. |

---

### Pillar 2 — TS `packages/*` Domain Architecture, Deduplication & Dead Code

**Reviewed-Inventory Pinning & Declaration Contract:** Preserve consumer-facing `.d.ts` signatures (including subpaths like `@ifc-lite/export/merged-exporter`), keep `packages/geometry/package.json` worker `.ts -> .js` rewrite intact, and keep every reviewed inventory site pinned.

| Target | Live Size | Inventory Sites | Revised Domain Ownership Design |
|---|---:|---|---|
| `packages/create/src/ifc-creator.ts` | 2,804L | None | Mirror `DefinitionContext` (narrow record emitter + explicit placement refs, NOT a mutable god-context). Extract STEP geometry primitives (`ifc-creator-geometry.ts`), standalone elements (`ifc-creator-elements.ts`), generic/axis elements (`ifc-creator-generic.ts`), and hosted openings consuming a resolved host descriptor (`ifc-creator-openings.ts`). Keep ID allocation, product registration, and `toIfc()` finalization on `IfcCreator` (<= 400L). |
| `packages/mutations/src/mutable-property-view.ts` | 1,861L | None | Keep `prepareAtomic`/`runAtomic` draft creation and publication behind the single cooperative overlay owner (`MutableOverlayState`). Extract pure row resolution (`overlay-row-resolution.ts`), legacy-compatible history JSON encode/decode (`overlay-history-codec.ts`), and read-only effective-view projection helpers (`overlay-read-queries.ts`) without exposing protected mutable maps. |
| `packages/export/src/merged-exporter.ts` | 1,468L | `raw-enum` reviewed | Extract pure spatial lookup/matching (`merged-spatial-match.ts`) and unify the duplicated sync/async per-model prepare -> emit -> finalize pipeline into one sequential `MergeSession` (`merged-session.ts`), keeping async overlay baking, yield points, and progress callbacks at the async entrypoint. Keep `raw-enum` sites pinned cleanly. |
| `packages/viewer/src/viewer-html.ts` | 1,485L | None | Split embedded stylesheet (`viewer-html-css.ts`), HTML shell (`viewer-html-markup.ts`), and inline client script (`viewer-html-client.ts`), composed cleanly by `viewer-html.ts` (<= 400L). |
| `packages/geometry/src/{geometry-coordinate,geometry.worker,index}.ts` *(Wave 2)* | 1,768L / 1,486L | None | Extract a **per-handle WASM mesh reader** (`wasm-mesh-reader.ts`) sharing common `MeshData` & texture field extraction, while keeping `get(i)` vs `takeMesh(i)`, collection lifetime, transfer lists, compact rows, GPU-parametric data, and retry atomicity with each caller (fixing the partial-batch retry duplication hazard with a fault test!). Keep literal `new Worker(new URL('./geometry.worker.ts', import.meta.url))` intact. |
| `packages/renderer/src/{scene,renderer}.ts` *(Wave 2)* | 3,976L / 3,587L | None | Avoid `this as unknown as Host` splits. Start with pure visibility calculation (`scene-visibility-eval.ts`) and extending the existing `SceneGpuBatches` owner on isolated Wave 2 exploratory commits. |
| `pnpm knip` dead-code burn-down | 3,475 issues | N/A | Classify before deleting: (a) remove genuinely dead internal files, unreferenced internal exports/types, and truly unused `dependencies`/`devDependencies` (excluding published entrypoints in `scripts/api-surface.json`, worker/dynamic targets, templates, and intentional subpath re-exports); (b) inspect each of the 25 duplicate exports individually (keep deliberate multi-subpath re-exports). |

---

### Pillar 3 — Type Soundness, Zero Silent Catches & Numeric/Hygiene Safety

1. **Silent catches (`84 catch-swallow` + `37 promise-swallow`):**
   - Audit every site. Never rethrow on fire-and-forget promises (prevents PostHog unhandled-rejection floods and filename leaks, R2-H10).
   - Where errors matter operationally, route through existing scrub-safe diagnostics/logging or explicit error state.
   - Where swallowing is genuinely intentional, add `// swallow-ok: <specific reason>`.
   - **Report `real fixes` vs `swallow-ok markers added` separately** in the M3 scorecard so progress is 100% transparent.
2. **Explicit `any` (`163`) & `as unknown as` (`417`):**
   - Wave 1 high-ROI burn-down: `packages/cli/src/commands/*` (~75 `any` + 28 `as-unknown-as` in `create.ts`), `packages/sandbox/src/bridge-*.ts` (~25 `any`, verifying `NAMESPACE_SCHEMAS`, `pnpm check:bim-globals`, and `pnpm check:templates`), `packages/export/src/glb.ts` (8 `any`), `packages/collab` (17 `as-unknown-as`), `packages/extensions` (9 `as-unknown-as`).
   - Wave 2: `geometry.worker.ts` (24 `as-unknown-as`), `modelSlice.ts` (10), `scene.ts` (15), `renderer.ts` (7).
3. **`unused-locals` (`522` across `26` packages → target near `0`):**
   - Sweep Wave 1 packages: `apps/viewer-embed` (170), `packages/parser` (112), `packages/drawing-2d` (17), `packages/sdk` (10), non-colliding `apps/viewer` files (portion of 168), and all 21 remaining single-digit packages. Lock down `scripts/unused-locals-baseline.json` via `pnpm lint:baseline`.

---

### Pillar 4 — Viewer State/Slice Architecture, React Purity, A11y & UI Convergence

**Strict Viewer Invariants (R2-H1, R2-H2, R2-H6–H10, R2-M10, R2-M11):**
- Fix per-file `exhaustive-deps` / `jsx-a11y` warnings **in place BEFORE splitting** any file.
- Action modules extracted from slices import ONLY types from the slice; verify zero intra-`store/slices` cycles in addition to `check-store-import-cycles.mjs`.
- Never add literal English text to `aria-label`/`title`/`placeholder`/`alt` (use `t()` keys across locales to preserve 0-row `check-i18n-literals.mjs`).
- Ban `<select>` → Radix `Select` swaps in Wave 1 (preserves `selectOption` tests and pop-out portals); never hide raw design values inside `components/ui/`.
- Drop arbitrary numeric targets (`<600` effects / `<150` deps); classify every touched `useEffect` (derivable / external sync / command queue), preserve effect declaration order, and pair dependency fixes with behavioral verification.

| Target | Live Size / Debt | Inventory Sites | Wave | Revised Domain Design |
|---|---|---|---|---|
| `apps/viewer/src/store/slices/scheduleSlice.ts` | 1,268L | None | **W1** | Extract `schedule-state.ts`, `schedule-task-actions.ts`, `schedule-import-actions.ts` (do NOT create `schedule-playback-actions.ts` — playback already owns `playbackSlice.ts`!). Preserve `store/index.ts:141-150` value re-exports. |
| `apps/viewer/src/components/viewer/Drawing2DCanvas.tsx` | 1,446L; 1 `exhaustive-deps` | None | **W1** | Fix the 1 `exhaustive-deps` warning first. Extract canvas rendering layers & pointer controller into existing `components/viewer/drawing/` directory (do NOT create a parallel `drawing2d/` folder or duplicate `resolveDrawingPaperTheme` / `drawing/ifc-fill-colors.ts`!). **Exclude paper-space ink hex literals from UI-drift goals.** |
| Non-#12927 `jsx-a11y` & `ui-drift` Wave 1 panels | `15` a11y files (non-#12927); `SemanticPanel` (40 native `<button>`), `LensPanel` (67), `LensLegendRows` (28), `IdsReportPreview` (23) | None | **W1** | Fix Wave 1 `jsx-a11y` warnings using existing `t()` keys & semantic `<button>` (no nested interactives, check contrast/axe). Migrate Wave 1 native `<button>`/`<input>` and exact-match palette classes to `components/ui/button`, `input`, and `@theme` tokens (zero `<select>` swaps!). |
| `apps/viewer/src/store/slices/mutationSlice.ts` | 2,085L | `raw-enum` reviewed | **W2** (#12980, #12927) | Map onto existing ~50 `mutation-*.ts` seams; new modules imported ONLY by `mutationSlice.ts` (NEVER by `mutationSlice.lazy.ts` or `store/index.ts`); preserve `@/lib/placement-edit.boot` on line 1; add lazy-vs-full key-set parity test & check `bundle.json` eager bytes! |
| MCP files (`playground-dispatcher`, `McpLanding`, `PlaygroundChat`, `McpPlayground`) & `ChatPanel.tsx` | 5,525L combined; 259 UI drift | `single-load: 2`, `raw-enum` on `playground-dispatcher` | **W2** (#12927) | Reuse existing `components/viewer/chat/` folder; keep `single-load-path` & `raw-enum` calls pinned in `playground-dispatcher.ts` router; preserve `.register` catalogue import order; fix `ChatPanel`'s 4 `exhaustive-deps` warnings before splitting; preserve command-queue effects. |
| `useIfcLoader.ts`, `PropertiesPanel.tsx`, `Viewport.tsx`, `SidebarDock.tsx` | 5,361L combined | `single-load: 4`, `fed-id: 2` on `useIfcLoader` | **W2** (#12980, #13015, #13194, #13199, #12927) | Keep `useIfcLoader` strictly Wave 2 (6 open PRs); prove clean seam design after blocking PRs land. |

---

### Pillar 5 — Test/Contract Architecture & Ratchet Tightening

1. **`scripts/test-wasm-contract.mjs` (2,070L — Wave 2 after #13192, proven in exploratory branch):**
   - Extend the existing `scripts/lib/wasm-*-contract*.mjs` family (do NOT create a second `scripts/wasm-contract/` folder, and never put `*.test.mjs` inside a subdirectory CI doesn't glob!).
   - Move the WASM-binary prerequisite check AHEAD of build-dependent imports (`scripts/lib/wasm-flat-winding-contract.mjs`'s static `packages/renderer/dist/scene.js` import).
   - Upgrade the `test()` runner to `await` async callbacks, free owned handles in `finally`, move the two malformed-input assertions (L762) outside `try/catch`, preserve fixture-free execution before early exit, and add a pass-count floor so tests can never be silently dropped!
2. **`scripts/source-text-assertion-allowlist.txt` (23 TS files):**
   - Exclude the 13 merge-queue/release/review governance tests (out of charter) and the 3 documented blockers.
   - Focus Wave 1 conversions on the remaining eligible non-governance rows (`check-clash-degenerate-reason-parity`, `check-collab-room-model-target`, `check-module-size`, `check-server-bin-targets`, `check-doc-samples`, `module-size-ratchet`), converting source greps to real behavioral/API tests (NEVER laundering with `@source-text-assertion-ok`!).
3. **Downward ratchet lock-in:** Lock every improved baseline strictly downward without `--allow-raise` and document which PR in each Phase 2 stack updates shared single-file baselines (`ts-escape-hatch-baseline.json`, `ui-drift-baseline.json`, `viewer-use-effect-baseline.json`, `module_size_ratchet.rs` digests).

---

## 4. Complete Conflict-Awareness Wave Matrix (Audited Against Paginated Open PRs)

Audited via full paginated `gh api` PR file lists (`#12927` touches 1,044 files, `#13017` touches 241 files).

### Wave 1 — True Zero/Low-Conflict Targets (First in Phase 2)

| Domain / Target | Pillar | Verified Open-PR Overlap |
|---|---|---|
| `rust/export/src/gltf.rs` -> 2018 `gltf.rs` + `gltf/*` | P1 | **None** (#12447 already merged) |
| `rust/geometry/src/{extrusion,alignment,cdt,space_dcel,facet_weld}.rs` (sequenced 1 PR at a time for `rust/geometry` digest) | P1 | **None** (distinct from `processors/extrusion*.rs` and `gpu_parametric.rs`) |
| `positional_read_allowlist.txt` fixed-`Slot` sweep (excluding #13176 `disk.rs`/`surface_curve.rs`, #12952 `operand.rs`, #13192 `prepass*.rs`, and `profiles/mod.rs` chase cursors) | P1 | **None** |
| `packages/create/src/ifc-creator.ts` | P2 | **None** |
| `packages/mutations/src/mutable-property-view.ts` | P2 | **None** |
| `packages/export/src/merged-exporter.ts` | P2 | **None** |
| `packages/viewer/src/viewer-html.ts` | P2 | **None** |
| `packages/cli` & `packages/sandbox` & `packages/export/src/glb.ts` & `packages/collab` & `packages/extensions` escape hatches | P3 | **None** (note: `ts-escape-hatch-baseline.json` touched by #13010; rebase baseline line cleanly) |
| `catch-swallow` & `promise-swallow` sweep (non-#12927/#13015 files) | P3 | **None** |
| `unused-locals` sweep (`apps/viewer-embed`, `packages/parser`, `packages/drawing-2d`, `packages/sdk`, 21 small pkgs, non-colliding `apps/viewer` files) | P3 | **None** |
| `apps/viewer/src/store/slices/scheduleSlice.ts` & `apps/viewer/src/components/viewer/Drawing2DCanvas.tsx` | P4 | **None** |
| Wave 1 `jsx-a11y` (13 non-#12927/non-#13198/non-#13199 files) & Wave 1 `ui-drift` (`SemanticPanel`, `LensPanel`, `LensLegendRows`, `IdsReportPreview`, etc.) | P4 | **None** |
| Non-governance `source-text-assertion-allowlist.txt` conversions & safe internal `knip` cleanups | P5/P2 | **None** |

### Wave 2 — Hot-Path Targets Shared With Open PRs (Proven in Exploratory Branch, Rebased After Blockers Merge)

| Target | Blocking Open PR(s) | Coordination Rule |
|---|---|---|
| `apps/viewer/src/store/slices/mutationSlice.ts` | **#12980** (`opfsPlacementRefusal` in `translateEntity`/`setEntityPosition`), **#12927** (lazy slice split) | Ship after #12980 (+ #12927 if active); enforce lazy-entry boundary. |
| `apps/viewer/src/components/mcp/*`, `ChatPanel.tsx`, `AutoColorEditor.tsx`, `modelSlice.ts`, `bootstrap.tsx`, and 11 `jsx-a11y` files (`BCFServerDialog`, `BCFTopicList`, `GanttPanel`, `TitleBlockEditor`, `CesiumOverlay`, `PlacementFiles`, etc.) | **#12927** (1,044-file draft "Defer optional viewer code"), **#12278** (i18n catalogues) | Ship after #12927 lands or is superseded; align `t()` catalogue keys with #12278. |
| `scripts/test-wasm-contract.mjs` | **#13192** (optics contract edits at L439/L2063) | Rebase onto #13192 before splitting into `scripts/lib/wasm-*-contract.mjs`. |
| `packages/renderer/src/{scene,renderer}.ts` | **#13178**, **#13192**, **#12952**, **#12042** | Rebase after #13178/#13192 merge. |
| `apps/viewer/src/hooks/useIfcLoader.ts` & `packages/geometry/src/{geometry-parallel,geometry.worker,index}.ts` | **#13010**, **#13015**, **#12956**, **#12980**, **#12927**, **#13192** (6 PRs on `useIfcLoader`) | Mandatory Wave 2; ship after OOC & optics PRs settle. |
| `PropertiesPanel.tsx`, `Viewport.tsx`, `SidebarDock.tsx`, `SearchInlinePopoverBody.tsx`, `ClashPanel.tsx` | **#13194**, **#12980**, **#13193**, **#13195**, **#13198–#13201** | Rebase after respective viewer IA/OPFS/camera/clash PRs merge. |
| `rust/clash/` & `rust/wasm-bindings/` | **#13201**, **#13170**, **#13169**, **#13176**, **#13183**, **#12992** | Frozen during Wave 1; revisit only in Wave 2. |

---

## 5. M1 Adversarial Council Review & Resolution Log

Both independent fresh-context council reviews were executed before any M2 production edits:

- **Independent Review #1** — 13 findings (7 HIGH, 6 MEDIUM):
  - **#1 (Live vs budget conflation, `build_gltf` 15L slack, dirty HEAD):** Closed in `scripts/perf/codebase-health-scorecard.mjs` & §2 — separate `live` vs `budget` fields, `dirty` worktree stamp, explicit `meta.skipped`.
  - **#2 (`packages/geometry` shared per-handle reader vs coupled walker & retry atomicity):** Closed in §3 Pillar 2 — per-handle reader only; callers retain `get`/`takeMesh`, transfer lists, and retry atomicity with a fault test.
  - **#3 (`MutablePropertyView` single publication owner):** Closed in §3 Pillar 2 — keep draft/commit/rollback behind cooperative overlay owner; extract pure row resolution, history codec, and read helpers.
  - **#4 (API snapshot blind spots beyond export names):** Closed in §1 Rule 3 & §3 Pillar 2 — declaration comparison, `NAMESPACE_SCHEMAS`/`bim-globals`/`templates`/`docs-samples`, and Rust `pub use` checks.
  - **#5 (`gltf.rs` `Chunker` & private bounded plan/write ownership):** Closed in §3 Pillar 1 — `Chunker` owns binary layout returning written ranges; checked `BoundedGlbPlan` consumed by private bounded writer.
  - **#6 (Bundle/perf blind spots):** Closed in §1.1 & §3 Pillar 1 — paired base-vs-branch release bundle checks, startup/first-use asset graphs, and 5-iter paired `probe.sh` / `glb_export_profile` verdicts.
  - **#7 (`test-wasm-contract.mjs` static import, sync `test()`, swallowed malformed-input assertions):** Closed in §3 Pillar 5 — preflight before dynamic build-dependent imports, async `await` runner with `finally` cleanup, assertions outside `try/catch`.
  - **#8 (`IfcCreator` narrow capabilities mirroring `DefinitionContext`):** Closed in §3 Pillar 2.
  - **#9 (`MergedExporter` shared sequential merge session):** Closed in §3 Pillar 2.
  - **#10 (Smaller first cuts for `cdt.rs`, `extrusion.rs`, `scene.ts`):** Closed in §3 Pillars 1 & 2.
  - **#11 (Knip 6.49.0 schema validation & `nsExports`/`nsTypes`):** Closed in `scripts/perf/codebase-health-analyzers.mjs` (`parseKnipReport` + unit tests) & §3 Pillar 2.
  - **#12 (Rust census parity with `source_walk.rs`, `stripRustCfgTest` edge cases, `#2` function keys):** Closed in `codebase-health-analyzers.mjs` + `codebase-health-scorecard.mjs` + unit tests in `codebase-health-scorecard.test.mjs`.
  - **#13 (Viewer behavioral evidence, slice import graph, move-order lint discipline):** Closed in §1 Rule 4 & §3 Pillar 4.

- **Independent Review #2** — 28 findings (2 CRITICAL, 10 HIGH, 12 MEDIUM, 4 LOW):
  - **C1 (Revert-oracle blocks pure refactors) & H5 (Thin determinism coverage for bounded GLB/alignment/CDT):** Closed in §1.1 (Witness-First Refactor Protocol + `revert-oracle-exempt` / `--mutation` path).
  - **C2 & M12 & L2 (Truncated PR list missed #12927 1,044 files, #12980 `mutationSlice`, #13192 `test-wasm-contract`, etc.):** Closed in §4 (rebuilt Wave 1 / Wave 2 matrix from complete paginated PR lists).
  - **H1 (Per-file ratchets & `gltf/mod.rs` rename):** Closed in §1 Rule 4 (fix in place before move; keep 2018-style `x.rs` + `x/` layout).
  - **H2 (Reviewed-inventory path pinning):** Closed in §1 Rule 5 & inventory columns in §3.
  - **H3 & H4 (`SchemaSlot` behavior changes & refwalk `CANDIDATE_FLOOR=21` / single-file cycle detection):** Closed in §1 Rule 2 & §3 Pillar 1 (fixed `Slot` only in pure refactors; no chase-cursor rewrites; no cross-file recursion splits).
  - **H6 (`mutationSlice.lazy.ts` alias & boot import):** Closed in §3 Pillar 4 (strict lazy-entry contract + key-set parity test).
  - **H7 (React `useEffect`/`exhaustive-deps` numeric quotas & effect order):** Closed in §3 Pillar 4 (dropped arbitrary numeric quotas; require effect classification & order preservation).
  - **H8 (A11y vs i18n zero-row gate, axe two-way baseline, focus-ring #13200):** Closed in §3 Pillar 4 (a11y recipe using `t()` keys, no nested interactives, Wave 2 ordering).
  - **H9 (UI-drift `<select>` Radix trap, `Drawing2DCanvas` ink exclusion, `components/ui/` non-laundering):** Closed in §3 Pillar 4.
  - **H10 (Silent-catch PostHog autocapture & transparent `swallow-ok` accounting):** Closed in §3 Pillar 3.
  - **M1–M11 & L1–L4 (Rust digest sequencing, `.unwrap()` reachability & semver, `HashMap` ban, `rust/python` & `--no-default-features`, `pub mod space_dcel`, `scripts/lib/` reuse, governance test exclusion, anti-silent-revert, baseline contention, existing `playbackSlice`/`chat/`/`drawing/` seams, intra-slice cycle audit, 2018 `#[path]` preservation):** Closed across §1, §3, and §4.

---

## 6. M0 -> M3 Scorecard, Verification Summary & Phase 2 Distillation Roadmap

### 6.1 Measured M0 -> M3 Health Scorecard

Measured via `node scripts/perf/codebase-health-scorecard.mjs --json` comparing clean M0 (`4a1e7188f8`, merge-base `8ebc98755b`) against M3 (`5a9c68c382` / `1aa0abe229`, `376` changed files, `+25,182 / -25,573`, net `-391` lines). Every ratchet moved strictly downward (`0` `--allow-raise`, `0` `--allow-increase`, `0` `as any`, `0` `@ts-ignore`, `0` breaking public API changes).

| Metric | M0 Baseline (`4a1e7188f8`) | M3 Measured | Delta | % Change |
|---|---:|---:|---:|---:|
| **TS module-size allowlist files (>400L)** | 233 | **218** | **-15 files** | **-6.4%** |
| **TS module-size budget lines** | 169,019 | **148,600** | **-20,419 lines** | **-12.1%** |
| **TS module-size live lines** | 165,607 | **146,080** | **-19,527 lines** | **-11.8%** |
| **Rust module-size allowlist files (>400L)** | 32 | **26** | **-6 files** | **-18.8%** |
| **Rust module-size budget lines** | 27,204 | **17,499** | **-9,705 lines** | **-35.7%** |
| **Rust module-size live lines** | 25,134 | **16,550** | **-8,584 lines** | **-34.2%** |
| **Largest Rust module (live lines)** | 3,411 (`gltf.rs`) | **922** (`retriangulate.rs`) | **-2,489 lines** | **-73.0%** |
| **Rust function-length allowlist functions** | 56 | **49** | **-7 functions** | **-12.5%** |
| **Rust function-length budget lines** | 12,421 | **10,430** | **-1,991 lines** | **-16.0%** |
| **TS escape hatches (total)** | 701 | **280** | **-421** | **-60.1%** |
| — `any-type` | 163 | **5** | **-158** | **-96.9%** |
| — `as-unknown-as` | 417 | **275** | **-142** | **-34.1%** |
| — `catch-swallow` | 84 | **0** | **-84** | **-100.0%** |
| — `promise-swallow` | 37 | **0** | **-37** | **-100.0%** |
| — `as-any` / `ts-ignore` | 0 / 0 | **0 / 0** | 0 | — |
| **Unused locals (`check-unused-locals`, all 86 pkgs incl. tests)** | 522 (26 pkgs) | **19** (9 pkgs; **0** in non-generated `src/`) | **-503** | **-96.4%** |
| **`jsx-a11y` warnings** | 37 (26 files) | **0 (0 files)** | **-37** | **-100.0%** |
| **`react-hooks(exhaustive-deps)` warnings** | 337 baseline (336 live, 144 files) | **326 (138 files)** | **-11 baseline / -10 live** | **-3.3%** |
| **`viewer-use-effect` calls** | 695 baseline (693 live) | **690** | **-5 baseline / -3 live** | **-0.7%** |
| **`ui-drift` total** | 2,231 baseline (2,210 live) | **1,757** | **-474 baseline / -453 live** | **-21.2%** |
| — `bw-class` | 109 | **18** | **-91** | **-83.5%** |
| — `palette-class` | 499 baseline (487 live) | **230** | **-269 baseline** | **-53.9%** |
| — `hex-literal` | 244 baseline (240 live) | **208** | **-36 baseline** | **-14.8%** |
| — `arbitrary-value` | 355 baseline (354 live) | **319** | **-36 baseline** | **-10.1%** |
| — `native-control` | 1,024 baseline (1,020 live) | **982** | **-42 baseline** | **-4.1%** |
| **`positional_read` allowlist** | 671 reads (117 files) | **646 reads (116 files)** | **-25 reads** (`alignment.rs` deleted) | **-3.7%** |
| **`source-text-assertion` TS allowlist** | 23 | **21** (`ALLOWLIST_CEILING=21`) | **-2** | **-8.7%** |
| **Rust production `.unwrap()`** | 123 | **122** | **-1** | **-0.8%** |
| **Knip duplicate exports** | 25 | **6** | **-19** | **-76.0%** |
| **Knip total issues** | 3,487 | **3,449** | **-38** | **-1.1%** |
| **TS workspace package cycles** | 0 | **0** | 0 | — |

**Transparent silent-catch accounting (Council H10):** Of the `121` silent catches eliminated (`84 catch-swallow + 37 promise-swallow -> 0`):
- **10** converted to real error logging / structured reporting (previously swallowed failures in viewer hooks, worker cleanup, and storage/sync boundaries).
- **31** deduplicated into shared error-handling primitives (`apps/viewer/src/lib/safeStorage.ts`, `packages/pointcloud/src/streaming/laz-cleanup.ts`, `withViewerStore`).
- **80** audited best-effort teardown / optional-API / probe sites annotated with explicit, domain-specific `swallow-ok: <reason>` justifications verified by `check-ts-escape-hatches.mjs`.

**21 monoliths completely removed from module-size allowlists (`<= 400` lines each):**
- **Rust (6):** `rust/export/src/gltf.rs` (`4,028L -> 235L`, 14 domain submodules, `-5` function-length rows), `rust/geometry/src/cdt.rs`, `rust/geometry/src/space_dcel/mod.rs`, `rust/geometry/src/extrusion.rs`, `rust/geometry/src/alignment.rs` (`-25` positional reads), `rust/geometry/src/kernel/facet_weld.rs` (function-length decomposed).
- **TypeScript & scripts (15):** `packages/create/src/ifc-creator.ts` (`2,804L -> 215L`), `packages/mutations/src/mutable-property-view.ts` (`1,879L -> 374L`), `packages/export/src/merged-exporter.ts` (`1,527L -> 379L`), `packages/viewer/src/viewer-html.ts` (`1,485L -> 86L`), `packages/codegen/src/rust-generator.ts` (`478L -> 174L`, `-304` lines dead code deleted), `apps/viewer/src/store/slices/scheduleSlice.ts` (`1,317L -> 219L`), `apps/viewer/src/components/viewer/Drawing2DCanvas.tsx` (`1,578L -> 307L`), `apps/viewer/src/components/mcp/playground-dispatcher.ts` (`1,541L -> 213L`, fixed BCF `originatingSystem` casing bug), `apps/viewer/src/components/viewer/ChatPanel.tsx` (`1,428L -> 335L`, cleared 4 `exhaustive-deps` warnings), `apps/viewer/src/components/mcp/PlaygroundChat.tsx` (`715L -> 394L`), `apps/viewer/src/components/viewer/PropertyEditor.tsx` (`577L -> 320L`), `apps/viewer/src/components/viewer/LensPanel.tsx` (`563L -> 387L`), `apps/viewer/src/components/mcp/McpPlayground.tsx` (`525L -> 335L`), `scripts/test-wasm-contract.mjs` (`2,070L -> 241L`, split into 7 domain contract modules with preflight/async/floor fixes).
- **Plus major partial reductions on Wave 2 hot-path seams:** `packages/geometry/src/geometry.worker.ts` (`1,770L -> 1,298L`, extracted `wasm-mesh-reader.ts` with single-read getter unit tests), `packages/geometry/src/index.ts` (`1,486L -> 1,318L`, extracted `mesh-simplify-kmz.ts`), `packages/renderer/src/scene.ts` (`3,980L -> 3,781L`, extracted `scene-entity-bounds.ts` + `scene-textured-upload.ts` with zero `as unknown as` host casts).

**Real bugs fixed during overhaul (beyond structural hygiene):**
1. `packages/pointcloud/src/streaming/laz-source.ts`: removed unused `this.fileBytes` field that retained an entire duplicate multi-hundred-MB LAZ buffer in JS heap after copying to WASM linear memory.
2. `apps/viewer/src/components/mcp/playground-dispatch-bcf.ts`: fixed BCF topic `originatingSystem` casing bug surfaced by strict typing.
3. `packages/geometry/src/worker-mesh-texture.ts` & `wasm-mesh-reader.ts`: unified single-read WASM texture getter extraction (eliminated double boundary crossing on `hasTexture`/`uvs`/`textureRgba` and preserved `repeatS`/`repeatT`).
4. `packages/codegen/src/typescript-generator.ts`: fixed root-cause over-importing of all IFC measure/select types into `entities.ts` (`-102` dead imports at generation time).
5. `scripts/test-wasm-contract.mjs`: fixed silent async test drop (awaits pending promises), malformed-input assertions outside `try/catch`, preflight WASM check before dynamic imports, and `MIN_FULL_CONTRACT_TESTS = 40` vacuous-pass floor.
6. `scripts/coverage-ledger-creatable.mjs` & `docs/architecture/coverage-ledger.md`: updated creatable-type derivation across `IfcCreator` submodules, accurately crediting 5 IFC4/IFC4X3 scheduling entities (`IfcRecurrencePattern`, `IfcTaskTime`, `IfcTimePeriod`, `IfcWorkCalendar`, `IfcWorkTime`).

---

### 6.2 M3 Verification Summary

| Gate / Lane | Environment | Commit | Verdict | Notes / Skips |
|---|---|---|---|---|
| `cargo check -p ifc-lite-export --no-default-features` | Linux x86_64 | `f843685e0d` | **PASS** | No Rust edits after `f843685e0d` |
| `cargo clippy --workspace --all-targets -- -D warnings` | Linux x86_64 | `f843685e0d` | **PASS** | 0 warnings across all 23 Rust crates |
| `cargo test --workspace` | Linux x86_64 | `f843685e0d` | **PASS** | **9,366 passed, 0 failed, 51 ignored** across 620 suites (incl. `module_size_ratchet`, `function_length_ratchet`, `positional_read`, `export_golden`, `mesh_determinism`) |
| `pnpm build` | Linux x86_64 | `1aa0abe229` | **PASS** | **87/87 packages** (incl. `@ifc-lite/wasm` & `@ifc-lite/viewer` TLA/lazy-chunk checks) |
| `pnpm typecheck` | Linux x86_64 | `1aa0abe229` | **PASS** | **155/155 tasks**, **4,048/4,048 test files** across 82 packages |
| `pnpm lint` | Linux x86_64 | `1aa0abe229` | **PASS** | 13,789 files, 0 errors; `check-unused-locals` 19 known (`0` hand-written `src/`), `jsx-a11y` 0, `exhaustive-deps` 326, `viewer-use-effect` 690, `check-type-scale` 0 |
| `pnpm test:wasm-contract` | Linux x86_64 | `1aa0abe229` | **PASS** | Refactored 7-module suite passes against real WASM (`georef` & `spaces` fixture tests skipped when optional `pnpm fixtures` are absent) |
| Repo guardrails (17 scripts) + `check:templates` + `docs:check-samples` | Linux x86_64 | `1aa0abe229` | **PASS** | `check-api-surface` (71 pkgs / 15,726 exports), `check-rust-api-surface` (9 crates / 824 items), `generate-bim-globals --check` (17 namespaces), `docs:check-samples` (547 snippets / 146 docs, 15 skipped), `add-license-headers --check` (17,697 files / 0 missing) |
| Bundle perf ratchets (`measure-bundle.mjs` + `perf-ratchet.mjs check`) | Linux x86_64 | `1aa0abe229` | **PASS** | All bundle ratchet metrics within committed `tests/perf-ratchets/bundle.json` ceilings (see `docs/guide/performance.md` for generated size numbers) |
| `pnpm test` | Linux x86_64 | `1aa0abe229` + `b092a2e289` | **PASS** | 153/154 passed on `1aa0abe229`; sole failure (`@ifc-lite/sdk: store-structural-results.test.ts` coverage-ledger check) fixed in `coverage-ledger-creatable.mjs` & `docs/architecture/coverage-ledger.md` and confirmed **75/75 files (1,011 passed, 18 skipped, 0 failed)** on `b092a2e289` |
| `node scripts/pre-handoff.mjs` | Linux x86_64 | `1aa0abe229` | **14/15 PASS** | 14 gates PASS; `silent-revert --base origin/main` exited 2 solely because `origin/main` advanced past merge-base `8ebc98755b` during exploratory work (`check-silent-revert --base 8ebc98755b` verified **PASS**: `376 files, 100 commits examined`); `revert-oracle (CI changed-tests)` **SKIPPED** (`unavailable prerequisites: tsx` in `pre-handoff` probe) |

---

### 6.3 Phase 2 Distillation Roadmap (Stacked & Independent PRs, Every PR `<= 1,500` Changed Lines)

Every Phase 2 PR enforces:
- **Size cap:** `<= 1,500` changed lines (`+` and `-` combined) per PR; monolith splits exceeding 1,500 lines are broken into stacked PRs against one issue, each leaving CI green and ratcheting the allowlist downward at every step.
- **Single defect class / single architectural seam per PR** (no cross-pillar mixing; each PR lowers only its own ratchet rows).
- **Changeset & API-surface rules:** Published `packages/*` PRs include `pnpm changeset` (`patch` for internal refactors with zero `api-surface.json` delta); `api-surface.json` and `rust-api-surface.json` remain unchanged across all pure refactors.
- **Witness-First / Revert-Oracle discipline:** Behavioral bugfixes ship targeted failing-on-main regression tests; pure structural decompositions use Witness-First / `revert-oracle-exempt` manifests per §1.1.
- **Mandatory Independent Review Gate:** Each Phase 2 PR (`<= 1,500` changed lines) requires an independent exact-head review after CI settles before applying the `mergify-trial` label.

#### Wave 1 — Low-Conflict Independent & Stacked PRs (Start Immediately After Phase 1 Approval)

| Track | PR(s) | Scope & Architectural Seam | Est. Lines / PR | Changeset / Notes |
|---|---|---|---:|---|
| **W1-01** | 1 PR | `scripts/perf/codebase-health-{scorecard,analyzers,scorecard.test}.mjs` + `docs/architecture/codebase-overhaul-rfc.md` | ~1,080 | Tooling/docs only; no changeset |
| **W1-02** | Stack of 5 PRs | `rust/export/src/gltf.rs` (`4,028L -> 235L`, 14 cohesive domain submodules: primitives/buffers/accessors/materials/textures/nodes/metadata/gltf-writer/glb-writer, `-5` function-length rows) | ~1,100–1,400 each | Rust internal; verify `export_golden` + `--no-default-features` + `check-rust-api-surface` |
| **W1-03a** | Stack of 2 PRs | `rust/geometry/src/cdt.rs` decomposition (predicates/topology/edge-flip/hull) | ~1,150 each | Rust internal; verify `mesh_determinism*.json` unchanged |
| **W1-03b** | Stack of 2 PRs | `rust/geometry/src/space_dcel/mod.rs` decomposition (graph/cycles/faces/extrude) | ~1,030 each | Rust internal; keep `pub mod space_dcel` surface exact |
| **W1-03c** | 1 PR | `rust/geometry/src/extrusion.rs` + `kernel/facet_weld.rs` decomposition | ~1,200 | Rust internal; `-2` function-length rows |
| **W1-03d** | 1 PR | `rust/geometry/src/alignment.rs` decomposition + remove all 25 `positional_read` entries | ~1,478 | Rust internal; deletes `alignment.rs` from both module-size and `positional_read` allowlists |
| **W1-04** | Stack of 4 PRs | `packages/create/src/ifc-creator.ts` (`2,804L -> 215L`) + `scripts/coverage-ledger-creatable.mjs` + `coverage-ledger.md` | ~1,250–1,400 each | `patch` changeset on `@ifc-lite/create`; 0 API delta |
| **W1-05** | Stack of 2 PRs | `packages/export/src/merged-exporter.ts` (`1,527L -> 379L`) + `glb.ts` / `columns-to-parquet.ts` typing | ~1,230 each | `patch` changeset on `@ifc-lite/export`; 0 API delta |
| **W1-06** | Stack of 2 PRs | `packages/mutations/src/mutable-property-view.ts` (`1,879L -> 374L`) | ~1,410 each | `patch` changeset on `@ifc-lite/mutations`; 0 API delta |
| **W1-07** | Stack of 2 PRs | `packages/viewer/src/viewer-html.ts` (`1,485L -> 86L`) + `test/viewer-html.test.ts` | ~1,490 each | `patch` changeset on `@ifc-lite/viewer-core` |
| **W1-08** | Stack of 2 PRs | `packages/geometry`: PR1 `wasm-mesh-reader.ts` + `worker-mesh-texture.ts` single-read fix & unit tests; PR2 `mesh-simplify-kmz.ts` extraction *(Wave 2 prereq per §4.1/§5: sequence `geometry.worker.ts` & `index.ts` edits after OOC and optics PRs land)* | ~950 each | `patch` changeset on `@ifc-lite/geometry`; perf-probe required per `AGENTS.md` |
| **W1-09** | 1 PR | `packages/codegen` (`typescript-generator.ts` referenced-only imports + `rust-generator.ts` `-304L` dead block) + regenerated `parser/src/generated/{entities,test-compile}.ts` | ~467 | `patch` changeset on `@ifc-lite/codegen`, `@ifc-lite/parser`; drops 110 `unused-locals` |
| **W1-10** | 1 PR | `packages/cli` structural `Cli*Bim` types (`any-type` burn-down + `ask.ts` deduplication) | ~1,370 | `patch` changeset on `@ifc-lite/cli`; 0 API delta |
| **W1-11** | 1 PR | `packages/sandbox` typed bridge schemas (`any-type` burn-down) | ~106 | `patch` changeset on `@ifc-lite/sandbox` |
| **W1-12** | 1 PR | Cross-package escape-hatch, silent-catch, LAZ `fileBytes` leak fix & `unused-locals` burn-down | ~625 | `patch` changesets on touched packages; drops `unused-locals` to 19 |
| **W1-13** | Stack of 2 PRs | `apps/viewer`: `scheduleSlice.ts` (`1,317L -> 219L`) decomposition | ~1,015 each | Viewer-only (no npm changeset) |
| **W1-14** | Stack of 2 PRs | `apps/viewer`: `Drawing2DCanvas.tsx` (`1,578L -> 307L`) decomposition | ~1,235 each | Viewer-only |
| **W1-15** | 1 PR | `apps/viewer`: `PropertyEditor.tsx` & `LensPanel.tsx` decomposition | ~877 | Viewer-only |
| **W1-16** | Stack of 3 PRs | `apps/viewer`: PR1 `jsx-a11y` (`37 -> 0`); PR2 `ui-drift` (`-474` via semantic tokens/primitives); PR3 escape-hatches (`safeStorage` + silent-catch elimination) + 19 duplicate `export default` removals | ~400–600 each | Viewer-only; each PR strictly single defect class |
| **W1-17** | Stack of 3 PRs | `scripts/test-wasm-contract.mjs` (`2,070L -> 241L`, 7 domain contract modules + preflight/async/floor fixes) | ~1,280 each | Coordinate after #13192 settles |
| **W1-18** | 1 PR | Behavioral test conversions (`check-module-size.test.mjs`, `check-doc-samples.test.mjs`) + `ALLOWLIST_CEILING 23 -> 21` | ~52 | Scripts/tests only |

#### Wave 2 — Hot-Path Targets (Sequence Cleanly After Active PRs Land on `main`)

| Track | PR(s) | Scope & Architectural Seam | Est. Lines / PR | Pre-Condition / Coordination |
|---|---|---|---:|---|
| **W2-01** | 1 PR | `packages/renderer/src/scene.ts`: `scene-entity-bounds.ts` (+ unit tests) & `scene-textured-upload.ts` (zero `as unknown as` host casts) | ~607 | Rebase after active renderer PRs; run `scripts/perf/probe.sh` + GPU check |
| **W2-02** | Stack of 3 PRs | `apps/viewer/src/components/mcp/`: PR1 `playground-dispatcher.ts` (`1,541L -> 213L` + BCF casing fix); PR2 `PlaygroundChat.tsx` (`715L -> 394L`); PR3 `McpPlayground.tsx` (`525L -> 335L`) | ~1,250 each | Rebase after MCP playground PRs settle |
| **W2-03** | Stack of 2 PRs | `apps/viewer/src/components/viewer/ChatPanel.tsx` (`1,428L -> 335L`, 6 `chat/*` modules, `-4` `exhaustive-deps`) | ~1,330 each | Rebase after active chat/LLM PRs settle |
| **W2-04** | Future Wave 2 (not modified in Phase 1) | `mutationSlice.ts` (`mutationSlice.lazy.ts` + collab gate `check-collab-room-model-target.mjs` 15-site coordination), `useIfcLoader.ts`, `Viewport.tsx`, `PropertiesPanel.tsx`, `renderer.ts`, `geometry-parallel.ts`, remaining 275 `as-unknown-as` & 326 `exhaustive-deps` | `<= 1,500` each | Sequence after #12927, #12980, and #13200 land on `main` |
