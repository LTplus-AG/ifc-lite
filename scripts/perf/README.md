<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

# Performance diagnosis kit

Citations to `evidence/`, `tests/evidence/` and `docs/architecture/evidence/` paths resolve
at commit [`f98785c722`](https://github.com/LTplus-AG/ifc-lite/tree/f98785c722); the retained
bundles left the tree in #9054.

## Compact integer widths for internal geometry and prepass sort keys (#13918)

**Shipped: compact internal sorting keys to fixed integer widths across CDT spokes, retriangulation constraints, prepass wire/styled tables, and global GPU mesh key plans.**
Wide and tuple-keyed internal sorts across `rust/geometry`, `rust/processing`, and `rust/wasm-bindings` monomorphized redundant sort instantiations into the capped single-thread core engine WASM binary. Compacting those internal keys into fixed integer widths removed duplicated sort code across both raw and Brotli core WASM payloads while keeping JS glue, TypeScript declarations, and inline snippets identical. Matched base-vs-branch native and WASM verification established identical mesh/vertex/triangle counts, fingerprints, and CSG diagnostics across small architectural, CSG-heavy, and large models (including Holter), identical arm64 and wasm32 determinism snapshots, unchanged native allocator peaks and WASM peak pages under high-volume prepass stress tests, and overlapping shared-VM timing ranges with no speed claim.

Lessons:

- **Narrow internal sort keys to fixed integer widths before touching hot algorithms.** Consolidating key widths cuts core WASM codegen substantially without altering sort stability, float ordering, or runtime memory peaks.
- **Pair size measurements with wire-equality and high-volume memory harnesses on the exact retained WASM artifact.** Checking zero-skip paired WASM contract tests and peak allocator/page counts (`D4`) alongside interleaved multi-model probes catches silent build-artifact drift and memory regressions early.

## File-adaptive pre-scan and post-scan skipping (`ModelNeeds`)

**Shipped: large native `preprocess` and `parse` instruction-count reductions and a small total instruction reduction on `AC20-FZK-Haus` vs `main` directly before it, with a small core WASM increase (overall bundle remains well below the committed ceiling); multi-model worker-pool wall-clock timing unmeasured.** Reuse the scanner’s geometry spans and project ids for RTC and unit discovery. Use feature presence to skip irrelevant material, opening, layer, door and georeferencing work. Default loads move the void index instead of cloning it.

A missing style index rules out a colour match. It does not rule out decoder diagnostics. A type map can include a valid item alongside a mapped item whose target is missing. Geometry stops before reading that source. Keep the bounded representation-map walk in `type_parts` so a strict decoder still records a malformed nested source. For skipped pre-pass records, preserve refusal accounting with `check_span_refusal` or `check_id_refusal`. Compare diagnostics as well as mesh output when qualifying a skip.

## Core WASM non-sort size trim (`perf/wasm-size-trim-non-sort`)

**Verdict: bit-identical refactor; core WASM size reduction stands; timing and peak RSS neutral across all four models.**
Matched parent-vs-commit native worker-pool A-B-B-A probes on Pop!_OS preserved
identical counts and ordered fingerprints across all four models with overlapping
timing ranges and flat peak RSS on the three larger models. A follow-up
quiet-host alternating `AC20` repeat at larger sample size resolved the initial
small-sample spread as noise, confirming neutral `AC20` timing and peak RSS
with identical fingerprints.
Trims single-thread core WASM code size without altering geometry output, public
API surfaces, or native hot-loop codegen:
- **Scoped `[profile.wasm-core]` cold leaf overrides:** moves cold image/deflate
  decoders (`png`, `jpeg-decoder`, `flate2`, `miniz_oxide`, `fdeflate`,
  `crc32fast`, `simd-adler32`, `adler2`, `zlib-rs`), rare exact fallback crates
  (`num-bigint`, `num-rational`, `num-integer`), and cold
  serialization/interop/panic/async/tracing leaves (`serde`, `serde_core`,
  `serde_json`, `itoa`, `zmij`, `console_error_panic_hook`,
  `wasm-bindgen-shared`, `futures-*`, `tracing`, `tracing-core`, `once_cell`)
  to size optimization on WASM core builds only; workspace crates and hot
  geometry/parsing dependencies (including `bnum`) stay at speed optimization.
- **Non-generic `FixedInt` `wasm32` arithmetic & out-of-line `bnum` bridge:**
  routes `wasm32` `checked_add`/`checked_sub`/`checked_mul` and u32-digit
  schoolbook multiplication through shared slice-based `#[inline(never)]`
  helpers instead of stamping width-specialized copies across all widths and
  call sites, while leaving native const-generic limb arithmetic unchanged.
- **Cold exact-rational and error constructors:** marks `kernel/rational`
  fallback helpers, `contact_stability`, `rational_height_span`,
  `Error::geometry`/`Error::geometry_fmt`, `ifc_lite_core::Error::{parse,unexpected}`,
  and `csg_console` formatting `#[cold] #[inline(never)]`, routing high-density
  formatted geometry errors through `Error::geometry_fmt(format_args!(...))`.
- **Dead `wasm32` stderr elimination & `plane_weld::promote` deduplication:**
  compiles out no-op `eprintln!` fallback branches in `diag_warn!`/`diag_debug!`
  and `report_sink::emit` on browser `wasm32-unknown-unknown` (preserving
  `observability` tracing, WASI stderr, and native stderr), and shares one
  non-generic body for `plane_weld::promote`.
- **WASM-only out-of-lining of whole-mesh `#[inline]` helpers, JS property
  setters, and internal SipHash consolidation:** keeps whole-mesh helpers
  (`Mesh::merge`/`bounds`, `calculate_normals`, `transform_mesh_local`,
  extrusion/tessellation builders) out-of-line on `wasm32` only (native stays
  `#[inline]`), moves `set_js_prop` and `js_serialize` field setters out of
  line, and converts order-independent internal `std::collections::HashMap`/
  `HashSet` instances to `FxHashMap`/`FxHashSet`.

## One copy of identical functions in the engine WASM (`perf/wasm-size-pr1`)

**Verdict: bit-identical browser meshes; cuts uncompressed single-thread engine WASM size materially with flat executed-operator counts and negligible Brotli change.**
Generic Rust code compiled for several types often ends up as identical functions, and `wasm-ld` cannot fold them. `rust/wasm-shrink` runs after linking on the main engine WASM: it folds identical internal functions, preserves externally observable identities (exported functions, observable `funcref` tables, and exported globals) as well as every table slot so function pointers keep their values, drops `wasm-bindgen`'s `name` section, and validates the output. Three source changes in the same PR provide the remaining uncompressed savings and reach every WASM bundle containing that code: deriving `IfcType` display names on `wasm32` from `KNOWN_UPPER_BLOB` plus a capital-letter bitmask, sorting source-boundary rings by a packed `u64`, and consolidating additional internal maps/sets onto `FxHashMap`/`FxHashSet` (plus replacing a bounded 64-entry set in `mesh_compact_weld.rs` with a small linear `Vec`). The win is uncompressed WASM size (which the bundle cap counts); Brotli-compressed download size barely changes because dictionary compression already absorbed most duplicate function bodies.

**Rejected:**

- LLVM's `mergefunc` pass: no size reduction on this target (identical output).
- A hand-written three-item sort: negligible size reduction at the cost of a measurable executed-operator increase on `ISSUE_129`.
- Moving `hashbrown`'s table growth (`rehash`/`resize`/`reserve`) out of line: per-function operator profiling showed table growth is hot on both `AC20` and `ISSUE_129`.
- Patching `i_overlay` to deduplicate its sorts: requires a crate patch, and post-link function merging already folds the identical copies.

**Lesson:** Pair uncompressed byte measurements with per-function executed-operator profiling, not bytes alone. Reconstructing `IfcType` names byte-by-byte at engine startup initially added noticeable startup operator overhead compared with word-sized capital-bitmask flipping, and shifting static data size can perturb allocator work on larger fixtures. Preserve JS-observable function and exported-table reference identities when folding functions after linking.

## Size-optimized unbounded scan and tile-mesh paths in `wasm-core` (`perf/wasm-unbounded-opt-size`, #16216)

**Status: pending Fleet proof — gated on paired scan/tile output equality and large-file timing within `<= +2%`.**
The unbounded streaming scanner (`rust/wasm-bindings/src/api/unbounded_scan/*`) and sparse leaf-tile mesher (`rust/wasm-bindings/src/api/unbounded_mesh*.rs`) ship in the single-thread `wasm-core` browser engine alongside normal whole-file loading, where speed-optimized (`opt-level = 3`) codegen inflates their uncompressed WASM footprint. Annotating those functions with `#[cfg_attr(wasm_core_opt_size, optimize(size))]` under `#![cfg_attr(wasm_core_opt_size, feature(optimize_attribute))]` and passing `--cfg wasm_core_opt_size` only to the `wasm-core` build step in `scripts/build-wasm.sh` compiles those streaming paths for size in the core browser bundle without altering exports, normal model loading, or native `-O3` builds (where `wasm_core_opt_size` is unset).

**Lesson:** Setting `RUSTFLAGS` on a `cargo` / `wasm-pack` invocation replaces `[target.wasm32-unknown-unknown].rustflags` from `.cargo/config.toml` rather than appending to it, so passing `--cfg wasm_core_opt_size` must explicitly repeat `-C link-arg=--max-memory=4294967296`, `-C link-arg=-zstack-size=8388608`, and `-C target-feature=+simd128` to preserve SIMD and memory/stack limits. Because size changes on unbounded paths bypass normal whole-file loading, pair bundle-size checks with direct `UnboundedStreamScanner` and `meshUnboundedTileSparse` output-equality and large-file timing verification before merging.

## Shared wasm32 stable sort for rare geometry and bindings sorts (#13918)

**Shipped: route rare and short-list sorts through one shared `wasm32` index sort (`rust/geometry/src/shared_sort.rs`).**
Seventeen rarely executed or short-list sort sites across `rust/geometry` and `rust/wasm-bindings` previously monomorphized separate copies of `core::slice::sort` into the capped single-thread engine WASM and extras bundles. Wrapping the existing `compact_sort_by` index sort on `wasm32` while keeping standard `slice::sort_by` / `slice::sort_unstable` on native removed sixteen compiled sort copies (fifteen stable and one plain-integer unstable copy), shrank both the capped engine and extras WASM bundles substantially, and kept native fingerprints, four-route WASM outputs, and cross-platform determinism pins bit-identical with noise-level timing on standard fixtures (very large single faces remained unmeasured after a synthetic stress timeout). `kernel/broadphase.rs` (`build_node`), `core/columnar_index.rs` (`from_hashmap_consuming`), and budget-charging `kernel/arrangement/mixed.rs` intentionally stayed on standard `slice::sort`, with `mixed.rs` shrinking only its per-call comparison helper.

Lessons:

- **Profile the capped `--profile wasm-core --no-default-features --features core,console_error_panic_hook` artifact, not an all-features unstripped binary.** Unstripped all-features dumps include `ifc_lite_export` and other crates absent from the capped engine, overstating available sort savings by several times.
- **Reuse an existing `wasm32` sort helper and leave hot or side-effecting comparators on standard `slice::sort`.** Preserving stability, exact float comparators (`total_cmp` vs `cmp_f64_nan_last`), and comparison-count semantics in budget-charging paths keeps outputs byte-identical without adding a second sort implementation.

## Demand-driven worker work-queue and eager IFCX isolation (#13918)

**Eager JS bundle reduction proven; browser cold-load timing unmeasured.**
Replacing static whole-file worker batching with demand-driven work-stealing
dispatch, zero-copy transfers across pre-pass and style finalization, and eager
`@ifc-lite/ifcx` isolation left Rust and core WASM unchanged while trimming the
viewer's eager JS bundle (raw and Brotli). Browser cold-load wall-clock timing
was not measured in this closeout and is carried forward in the `#13918`
follow-up issue alongside `geomWorkers` scaling.

## `#13918` closeout verification summary (Pop!_OS 32c & CI)

### Matched `(parent, commit)` worker-pool A-B-B-A (`--iters 5`, `n=10/arm`, `wait4` peak RSS, `16/16` bit-identical fingerprints)

| PR | Fixture | Base med (min–max) ms | Cand med (min–max) ms | Delta | Base spread | RSS B→C MiB | Core WASM / Fingerprint / Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **#15196** (`bc0b87e1`→`27a717a9`) | `AC20` | 24.0 (17–27) | 25.0 (21–32) | +4.2% | 41.7% | 35.3→35.7 | `−92,342 B` raw (`−7,533 B` Br11); speed/RSS neutral |
| **#15196** | `ISSUE_129` | 723.5 (691–751) | 728.5 (708–753) | +0.7% | 8.3% | 229.9→235.5 | FP `1ef539db37021d69` identical |
| **#15196** | `advanced_model` | 98.5 (92–132) | 102.0 (91–114) | +3.6% | 40.6% | 303.9→299.6 | FP `97d459fc9749e6e3` identical |
| **#15196** | `Holter` | 548.0 (523–616) | 554.0 (532–615) | +1.1% | 17.0% | 1260.9→1256.8 | FP `aa8490a5aef23f37` identical |
| **#15808** (`466a34ae`→`80ad353a`) | `AC20` | 19.0 (17–23) | 26.0 (17–37) | +36.8% | 31.6% | 36.3→37.0 | `−52,101 B` raw (`−11,902 B` Br11); see `n=50/arm` repeat below |
| **#15808** | `ISSUE_129` | 699.0 (671–729) | 714.5 (687–743) | +2.2% | 8.3% | 241.3→240.7 | FP `fe2434893b965c18` identical |
| **#15808** | `advanced_model` | 111.0 (95–122) | 104.5 (99–119) | −5.9% | 24.3% | 310.5→303.9 | FP `97d459fc9749e6e3` identical |
| **#15808** | `Holter` | 532.5 (525–608) | 540.5 (520–603) | +1.5% | 15.6% | 1287.0→1257.6 | FP `195f85ba86d96544` identical |
| **#15809** (`b8284a42`→`d8357381`) | `AC20` | 24.5 (16–35) | 29.5 (20–36) | +20.4% | 77.6% | 35.6→35.7 | `−986,337 Ir`; see `n=50/arm` repeat below |
| **#15809** | `ISSUE_129` | 699.0 (686–716) | 693.5 (666–719) | −0.8% | 4.3% | 236.9→246.1 | `−12.88M Ir`; no clear wall-time delta |
| **#15809** | `advanced_model` | 100.5 (91–117) | 104.0 (93–123) | +3.5% | 25.9% | 306.7→305.8 | FP `97d459fc9749e6e3` identical |
| **#15809** | `Holter` | 543.5 (518–638) | 558.5 (513–605) | +2.8% | 22.1% | 1258.4→1256.2 | FP `195f85ba86d96544` identical |
| **#15787** (`a2003a43`→`c1794239`) | `AC20` | 20.5 (17–30) | 21.5 (18–32) | +4.9% | 63.4% | 35.3→35.2 | `+1,058 B` raw (`+255 B` Br11, `.d.ts` identical) |
| **#15787** | `ISSUE_129` | 710.0 (668–759) | 696.0 (680–717) | −2.0% | 12.8% | 245.2→244.2 | `−6.23M Ir`; overlapping ranges |
| **#15787** | `advanced_model` | 102.0 (93–113) | 99.0 (88–125) | −2.9% | 19.6% | 305.4→307.4 | Overlapping ranges |
| **#15787** | `Holter` | 544.5 (517–617) | 529.0 (524–602) | −2.8% | 18.4% | 1256.5→1280.2 | Overlapping ranges; no proven wall-time win |

### Quiet-host `AC20` alternating repeat (`perf-13918-ac20-repeat`, `SHA256SUMS 720a4ae3e8f3c243b778d10d257693f0e1b8dc832b6c0e92aec391baf918c1d9`, `load_start=1.79`, `elapsed_s=15.93`, `OUT_DIR=/home/louistrue/build-workers/perf-13918-ac20-repeat/out-20261231T181659Z`)

| PR | Mode | n/arm | Base med (IQR, min–max) ms | Cand med (IQR, min–max) ms | Delta | Base spread | Paired-quad med Δ | Quads S/E/F | Geom B→C ms | RSS B→C MiB | FP |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | --- |
| `pr15808` | `iters=1` | 50 | 25.0 (21.0–28.0, 18–38) | 23.0 (22.0–26.0, 19–39) | −8.0% | 80.0% | −1.00 ms (−4.4%) | 10/0/15 | 17.5→16.0 | 22.5→22.7 | `062a63cfc3cabb10` |
| `pr15808` | `iters=5` | 50 | 23.0 (20.0–26.0, 17–37) | 23.0 (19.2–27.0, 16–37) | +0.0% | 87.0% | −1.00 ms (−4.8%) | 2/0/3 | 12.5→11.0 | 36.7→36.8 | `062a63cfc3cabb10` |
| `pr15809` | `iters=1` | 50 | 25.5 (22.0–30.0, 18–36) | 25.5 (22.0–29.0, 19–36) | +0.0% | 70.6% | −1.00 ms (−4.1%) | 10/1/14 | 18.0→17.0 | 22.6→22.5 | `062a63cfc3cabb10` |
| `pr15809` | `iters=5` | 50 | 24.0 (20.0–27.0, 17–37) | 24.0 (21.2–27.0, 15–40) | +0.0% | 83.3% | +0.40 ms (+1.8%) | 3/0/2 | 12.5→11.5 | 36.6→36.6 | `062a63cfc3cabb10` |

### Additional `#13918` receipts (host attribution, WASM shrinkers, CI ratchets, GLB & `dense4-4`)

- **#14020 (`b2efb7f457f0`, `native_memory_probe`):** On `ISSUE_129` (1 worker), wall `#61300` (`301.10 ms`, `311.41→3.80 ms` without link) and slab `#12381` (`292.49 ms`, `307.50→0.32 ms` without links; final 3-cutter cluster `193.54 ms`) account for `66.7%` of job time (`593.59 / 890.26 ms`). On `advanced_model` (12 workers), geometry peak RSS measured `233.6` (`full`), `190.3` (`batched`), and `101.6 MiB` (`stream`, `−88.7 MiB` at 50-job batch size); `schependomlaan` `156.6 / 146.6 / 128.1 MiB` (`−18.5 MiB`). Opening-count scheduler trial (`7ad1feab983f` vs `3f15cbca0d07`, 240 runs) **rejected** (identical fingerprints; base spreads `FZK` `30.0%/70.6%`, `FZK-reporter` `61.1%/64.7%`, `advanced_model` `18.4%/32.3%`).
- **#15183 (`144e3da5b246`):** core WASM `5,219,993 → 5,042,205 B` (`−177,788 B` raw, `−32,648 B` Br11); `FZK` unchanged; 5-round A/B inconclusive.
- **#15991 (`4d01c58028e5`):** core WASM `5,359,357 → 5,281,840 B` (`−77,517 B` raw, `−11,517 B` Br11); bit-identical outputs, `.d.ts`, `determinism.yml`; shared-VM timing overlapping (no speed claim).
- **#16004 (`781b19a86b7a`):** standalone `5,359,419 → 5,260,227 B` (`−99,192 B`); combined with `#15991` on `d4476dd4ef56`: `5,188,063 B` raw (`−171,306 B` vs `5,359,369 B`, `171,937 B` spare; `1,451,896 B` Br11); bit-identical.
- **#15820 (`5e863a857b83`, head `66175d42c853`, CI job `164109963898` on base `dce6287519cd`):**
  - **Vs `main` directly before `#15820` (`#16032` job `164113744980`):** `preprocess 18,399,273 → 3,752,203 Ir` (`−79.6%`, ~80%), `parse 69,522,017 → 54,799,770 Ir` (`−21.2%`), `total 302,222,307 → 287,476,251 Ir` (`−4.9%`); matched core WASM on `781b19a8`: `5,188,063 → 5,191,723 B` (`+3,660 B`, `+3.7 KB`).
  - **Distance to committed CI ceilings (separate from `#15820`'s own delta):** `bundle/engine-wasm-bytes = 5,235,446 B` (`−119,200 B` / `−2.23%` vs `5,354,646 B` ceiling, `124,554 B` spare below `5,360,000 B` cap, `1,466,298 B` Br11; unrelated geometry/units fixes landed between `781b19a8` and `dce6287519cd` added `~44 KB`); `fzk-haus.preprocess = 3,752,203 Ir` (`−81.96%` vs `20,801,053 Ir`), `fzk-haus.parse = 54,799,770 Ir` (`−25.12%` vs `73,185,077 Ir`), `fzk-haus.geometry = 232,674,562 Ir` (`−2.88%`), `fzk-haus.total = 287,476,251 Ir` (`−7.45%` vs `310,605,096 Ir`). Bit-identical meshes & refusal accounting; worker-pool wall-clock timing unmeasured.
- **#15794 (`0ef32f220278`, TS-only):** `viewer-eager-js-bytes = 3,869,090 → 3,802,855 B` (`−66,235 B`; eager Br `−16,661 B`); Rust/WASM unchanged; browser cold-load timing unmeasured.
- **#15811 (`1de5762`):** byte-identical GLB across default and `parquet-bos` modes; faster bounded/multi-buffer exports on PC WSL (`AC20`, `Holter`, `O-S1`), small overhead on tiny `AC20` in-memory export.
- **#15812 (`f2cfeec` vs `681c1d9dfee2`):** `dense4-4` `20.59 s` wall / `19.77 s` CPU / `37,561` tris / `12,643` open edges / `3` refusals (`2 KernelError`, `1 OperandTooLarge`) → `0.33 s` / `107` open edges; `AC20`, `ISSUE_129`, `Holter` bit-identical (`fp 778a84118115ec78` on `AC20`); worker-pool timing inconclusive on loaded PC (`loadavg > 12`).

## Large-pack IDS linting (`perf/ids-lint-large-packs`)

**Shipped: linear-time node sharing, candidate ranking, and cross-spec overlap checks in `@ifc-lite/ids-authoring`.**
Linting large IDS packs spent quadratic time in four places: simulating quick fixes allocated a fresh `NodeIndex` and rebuilt the full document lookup map even when node ids and key order were unchanged (`reducer/edit.ts`, `reducer/value-ops.ts`), suggestion ranking re-lowercased, re-tokenized, and ran allocating Damerau-Levenshtein over all schema property-set names per specification (`gate/rank.ts`), `IDSL-SPEC-006` compared every earlier specification pair linearly (`lint/rules/spec-doc.ts`), and document-rule owner attribution and `IDSL-PSET-001` alternatives scanned linearly per finding (`lint/engine.ts`, `lint/rules/pset.ts`). Reusing unchanged node records when constraint ids and key order match, preparing candidate pools per array lifetime in a `WeakMap` (with per-slot value checks and never storing queries) plus reusable scratch buffers and an exact IEEE-754 length/token upper bound, and indexing `IDSL-SPEC-006` by applicability and required subject keep diagnostics, fixes, JSON serialization, and ordering byte-identical while removing the quadratic scaling.

**Rejected:** Module-level string-keyed `PREPARED_CACHE` and per-pool query match caches (`markStaticPool` + freezing) kept entire IDS XML buffers alive through V8 sliced substrings, growing retained heap across dropped documents; `DELTA_CACHE` (`SpecDelta` in `document/node-index.ts`) brought no measurable lint gain over node sharing and risked missing in-place specification replacement by a host.

**Lesson:** Never key a module-level cache on strings parsed from user documents (a short V8 substring retains its whole parent XML buffer), and reuse unchanged structural-sharing objects only when both values and key order match.

## Detaching the five-schema attribute registries from core WASM

**Shipped: remove the last two core-WASM roots reaching `SchemaVersion::attribute_layout` / `attribute_names`.**
Even after #12969 replaced per-class `IfcType` match arms with static tables and
#14771 compacted `attribute_names()` / `attribute_flags()` into static layout
tables, all five generated EXPRESS schema registries (`ifc2x3`, `ifc4`,
`ifc4x1`, `ifc4x2`, and canonical `schema` layout tables) remained linked into
the single-thread core WASM bundle through just two call sites:

1. `SchemaSlot::entity_declared_in` (`rust/core/src/slot.rs`) fell back to
   `SchemaVersion::attribute_names` for legacy two-argument `SchemaSlot::new`
   values, and dynamic callers (`EntityDecoder::slot_or`) prevented LLVM from
   constant-folding that branch away. Codegen now emits a compact per-`IfcType`
   declaration bitmask table (`KNOWN_SCHEMA_MASKS` in `generated/slots.rs`,
   indexed by `IfcType::known_tag()`), preserving exact parity across every
   canonical type and bundled schema without referencing the five full
   registries.
2. `AsymmetricI::read` (`rust/geometry/src/profiles/asymmetric_i.rs`) called
   `EntityDecoder::attribute_index` solely to choose IFC2X3 vs IFC4+ error
   strings; checking `decoder.slot(Shape::BOTTOM_FLANGE_EDGE_RADIUS).is_some()`
   answers the same question through a const `SchemaSlot` without pulling in
   `SchemaVersion::attribute`.

The split reduced core WASM size with a small increase in extras. FZK mesh and
triangle counts were unchanged. Instruction count rose slightly and interleaved
timing was inconclusive.

Lessons:

- **Trace live call roots before compacting cold tables further.** Shrinking a
  table saves part of its bytes; removing the last one or two dynamic fallback
  references lets LTO drop the entire table family from the core bundle.
- **Avoid dynamic `attribute_index` / `attribute_names` checks in geometry
  readers.** Prefer generated `const` `Slot` / `SchemaSlot` lookups (or a
  generated per-tag bitmask when legacy constructors need a runtime fallback)
  so core geometry never pulls the full multi-schema attribute registries into
  `wasm-core`.

## Reuse inside one exact cut (#16073)

**Shipped: three values the exact kernel worked out again within one cut are
kept.** `tritri_ends` places each end of a crossing on the line once for all
five compares; the interner keeps `point_to_f64` per vertex; recovery keeps a
face's vertex list until a constraint finds an edge missing. Geometry,
diagnostics and the exact-work count are unchanged. The PR has the figures.

Lessons:

- **Keep the value, never the verdict.** The exact-work count decides where a
  hard element falls back, so a skipped predicate that would have escalated
  changes geometry near the cap. None of the three kept values counts. Reusing
  a constraint's chain across passes would skip counted predicates, so it was
  left out.
- **Keep the result of the same function.** The cached lambda looks like a
  cheaper source for the f64 image, but its positive denominator can give a
  zero the other sign.
- **Take the invalidation from a report that already exists.**
  `recover_subsegment` already reports every missing edge, and only a missing
  edge lets either recovery touch the triangles.
- **Two checkouts must not share a target directory.** Their crates get the same
  symbol hash, so cargo linked the base library into the "changed" probe and
  the comparison read as no gain. Look for a symbol of the change in the binary.

## Enclosed voids need no boolean cut (#14136)

**Shipped: `prism_cut::sealed` takes vertical openings that lie wholly inside
the host out of the cut and adds their surfaces as cavities.** A
slab part with many cast-in void formers was cut one row at a time from a
host that grew with every row, until the element's incidence budget ended: most
cuts failed with `OperandTooLarge`, and the few that did run did most
of the work. A former touches no host face, so its cut result is known without
traversing the host. The budget is unchanged. The PR has the before/after
figures.

Lessons:

- **Many `OperandTooLarge` failures in one element are one event.** The budget
  is per element and stays spent, so look at what the first cuts cost, not at
  the ones that failed.
- **World bounding boxes say nothing about a grid turned in plan.** Turned
  rows overlap in world axes, so classification merged them and every
  box-based separation test refused them. Measure along the solids' own edges.
- **The placement decides which path runs.** The same part with its survey
  placement on `IfcSite` is meshed axis-aligned: every former is a separate
  rectangular opening, all of them fail, and each fallback leaves fragments. A
  part cut out of a model must keep the placement chain, or it measures a
  different path.
- **A shorter list of openings is a different cut.** The planned 2D cut of the
  shafts is captured for one set of openings. Taking the formers out before it
  ran lost that plan, and the round shafts then went through the exact kernel
  one by one, for far more work and an open slab. The formers now come out only
  after the planned cuts have accepted or declined the host, and the attempt is
  dropped when its result is open.
- **A cavity needs a closed container.** Boolean operands lose nearly
  collinear cap points that the side faces keep. The open host made the later
  winding pass turn the cavities outward, which added their volume. No
  exception for "only a few seams" is safe: a small tear counts the same.
- **Look at why a cut tears before allowing for the tear.** The one that left
  the slab open cut nothing: both of its openings were already holes in the
  profile, so their walls lay in the holes' walls. `prism_cut::idle` finds
  such an opening: no host triangle projects into its footprint.
- **Leaving out an opening that removes nothing is still a different cut.** Done
  for every host, it changed dozens of ordinary walls in the local models and
  left two of them open. It is done only where nothing is left to cut, or where
  an open result is dropped anyway.

## An interval pre-filter cannot certify "on the plane" (#14233)

**Shipped: `mixed::validate_one` checks supported seam endpoints with
`on_plane`, not `on_plane_cached`.** #14183 put the cached-lambda interval
tier in front of these four checks. A valid endpoint lies ON its carrier and
support planes, and an interval filter can only certify a nonzero sign, so on
FZK-Haus and ISSUE_129 the tier never decided a call: every call paid for it
and then ran the same `on_plane` anyway. Output was unchanged either way. The
PR has the callgrind figures.

Lessons:

- **Put a filter where the expected answer is the one it can prove.**
  `on_plane_cached` pays off in `propagate_prepared`, where most candidate
  points are off the plane and the filter rejects them cheaply. In a
  validation that expects `Zero` it is pure overhead.
- **"Verdicts unchanged, cheaper" needs a call-count check.** Under callgrind,
  compare the call counts of the downstream exact predicates
  (`predicates::orient3d`, `fixed::indirect_orient3d`) before and after. If
  they do not drop, the new tier settled nothing.
- **Attribute a mixed PR per function before rebaselining.** #14183's ISSUE_129
  gain came entirely from the `finite_patch::near_shared_patch` simplification.
  Its FZK cost came from this tier, so dropping the tier kept the gain and
  removed the cost.

## Compact uploads and the first finalize slice

A fixed mesh cap prolonged the queue drain. Timing every small arrival also
added render turns on the largest model. Instead, check elapsed placement time
during bursts above the flat upload limit, keep the unconsumed suffix in place,
and register the same placed shell for picking. Smaller arrivals stay whole.
Share the frame with flat uploads and count page settlement and regrouping
against the first asynchronous rebuild slice.

A shorter callback gap does not prove visible progress. Check visible changes
separately from timing, and verify the settled camera and geometry before
attributing a faster run to the renderer.

## Moving settled compact groups in slices

When a stream ends, compact groups whose bucket stays f32, or already holds f32
meshes, move from pages to buckets. Done in one task this was the longest pause
of the load. Move them in chunks of about 6,144 triangle indices (`MOVE_CHUNK_INDICES`),
each leaving its page and joining its bucket in the same task, and re-group once
all have moved. An entity's meshes in one group stay in one chunk: the lattice
check judges them together.

This shortens the pause and leaves the settle time where it was. A slice ends
only after a whole chunk, so the chunk size sets how far it can run past the
frame budget. Chunks two and four times as large cost the same in total and ran
past it by more. The measurements are in the pull request (#14456).

Slicing makes every state between two chunks visible, so check what a frame
draws there and what else can arrive there. Two defects passed the timing runs:
a cached load that had spent its first-paint budget stopped drawing the moved
meshes until the swap, and pages owed a rebuild kept the viewer waiting for a
drain that waited for the next finalize.

## Parser lookups as typed columns (#14404)

The parser worker hands the viewer two stores per load, one when the spatial
tree is ready and the finished one. Both carried whole-model lookups as `Map`s
or arrays of pairs: relationship offsets and counts, element to storey, element
to container, and the on-demand property maps. Structured clone rebuilds those
entry by entry on the main thread, in the second after a large model settles.

The lookups now cross as transferred typed columns. Relationship rows are read
from the columns. Each remaining lookup becomes its plain `Map` when something
first reads it, and the columns are let go. The viewer's annotation cache key
hashed a printed line per element while a panel rendered; it now sums a numeric
hash per pair. The gain grows with the number of records: clear on the largest
model, small on a mid-size one, none on a small one. The measurements are in the
pull request (#14456).

**Lesson:** what `postMessage` costs the receiver follows the number of entries,
not bytes. Replacing a `Map` or an array of pairs with two transferred arrays
removes the work, where slicing the hydration would only have moved it. An
earlier attempt that sent the unchanged hierarchy once instead of twice cut
unpack time a little and left the worst gap alone, because a larger pause hid it.

## Compiled per-transformer point projection (`@ifc-lite/geo`)

**Shipped: each `CrsTransformer` compiles its `proj4` converter lazily once and reuses it across `toWgs84`, `fromWgs84`, and `gridFactors`; `computeGridPointFactors` compiles once instead of four times.**
Previously every point call re-ran `isGeographicProj4`, `projectedDefinitionInMetres`, and `proj4(from, to, coords)`, re-parsing the PROJ definition and constructing new `Projection` objects per vertex. The compiled converter lives on the `CrsTransformer` instance (no global cache) and only until the running synchronous code ends; until then every call compares the `proj4.defs` references. A definition that names a datum grid the package did not load itself is compiled for every point, because proj4 does not tell when such a grid is loaded or replaced. Functions for a single point keep nothing. A failed compile is never kept, so broken definitions report the same error on every call. Output is bit-identical across projected, geographic, foot, and bounded-WKT CRSs.

Rejected: keeping the converter for the life of the transformer. A datum grid that is loaded late or replaced, or a definition changed in place, was then ignored.

Lesson: a cache over a library with hidden mutable registries can live for one synchronous loop, which is where the repeated work is. Keep input validation ahead of lazy compilation so invalid coordinates on broken definitions stay silent.

## Thin wall containment after translation (#14414)

A centroid-directed inset can advance too little along a thin panel's depth to
cross the kernel's rounding error. O-S1 then leaves disconnected end faces.
Retry only a rejected vertex sample, with a half-grid minimum movement on each
axis bounded by the centroid. Keep the actual cutter mesh as the containment
test. Widening the bounding box alone risks erasing real strips. Use the
translated panel and narrower opening in `engulfing_solid_void` together.
This is a geometry correction. No speedup is claimed.

## Main-thread WASM streaming holds the source once (#13914, closed)

**Rejected: holding the source file in wasm across the main-thread stream's
batches, instead of letting wasm-bindgen copy it per call, cannot be made to
never fail where the per-call copy fits.** The gain was real but small: a few
per cent on a 169 MB model, nothing at 34-68 MB, byte-identical output, on the
fallback path used without workers or SharedArrayBuffer. PR #14027 has the
A/B figures and every review round.

Lessons:

- **A held file costs heap while its stream is suspended.** The per-call copy
  is freed before each yield, so between batches base has no file in wasm. A
  held one is there whenever any other load runs.
- **Hold one copy, never two.** Holding the file while the pre-pass marshalled
  its own copy needed both at once. A pre-pass over the held file
  (`buildPrePassOnceFromSource`) fixed that for one stream.
- **JS-side rules cannot bound the heap.** A registry of holders missed a third
  stream and every direct call, and no headroom factor bounds what the next
  load allocates.
- **Eviction does not restore the heap either.** An allocator that drops held
  files when an allocation fails and then retries still failed where base
  fitted. Two holders sit in two regions; base's transient copies reuse one.
  Freeing both leaves interior holes, not the contiguous space base had.
- **Ownership comes first.** `getApi()` shares one `IfcAPI`, so other loads
  and direct calls can replace, clear or reuse its source, index and finishes
  between batches. A holder needs an identity for its own file, not just a
  content generation, and must never take a file it did not install.
- **Where holding pays:** the geometry workers already hold one copy each
  (`setSourceBytes`), each in its own worker's wasm heap. The main-thread
  fallback shares one heap with every load, so it keeps the per-call copy.

## Local STEP streaming (#13165)

The exact engine streams standalone local STEP files at 500 MiB and above by
default (optional below 2 GiB with `?perf.unbounded=0` full-edit opt-out and
automatic pre-admission fallback if WebGPU/OPFS prerequisites are unavailable;
mandatory at 2 GiB and above). The retained engine refuses sources at 2 GiB
and above before loading and offers a retry with the exact engine. Smaller
files need `?perf.unbounded=1` to force streaming. Keep the OPFS and WebGPU
checks ahead of scene replacement and leave the File with the streaming session
so subscribers cannot accidentally materialize it.

Use the gigabyte probe with a persistent Chromium profile. Test automatic
routing without a flag above the threshold. Verify cold index readiness,
warm cache hits and late-offset picks using the same tile scheduler as the
viewer. A small FZK-Haus smoke test alone cannot establish memory scaling.

### Post-GA streaming upgrades (#13627, PR 7)

- **Parallel macro-stripe scanning (evaluated, dead end on current stateful scanner — serial kept):**
  Evaluated a four-worker sliding-window macro-stripe scanner (64 MiB stripes aligned
  to the warm-revalidation hash interval) against serial `scanFile` on both the
  Holter and mixed-campus ladders. Under relaxed speculative commits (seeding shared
  placements, geometric contexts, and spatial budgets), parallel workers roughly
  halved multi-gigabyte cold-scan wall time, **but** diverged from serial on real
  models in both tile counts and `truncatedRecordCount`: `UnboundedStreamScanner`
  maintains multiple cumulative, threshold-evicted scratch tables (`eviction.rs` and
  `promotion.rs`: points, directions, axes, local placements, pending promotions,
  product shapes, shape representations, and evicted non-drawable IDs) whose eviction
  phase and truncation counters depend on prior-stripe history, alongside cross-stripe
  unpromoted placement/axis/representation references and shifted 8 MiB cut windows.
  Enforcing strict serial-parity verification (rejecting unresolved representations,
  cross-stripe placement/axis dependencies, shifted-cut forward placements, and stale
  budgets/epochs) restored bit-for-bit serial parity across entities, products,
  truncation counts, tiles, bounds, spatial trees, and all OPFS tables on both 1 GiB
  real models, **but** yielded zero accepted speculative stripes on either model
  because intra-stripe scratch evictions fire every 8–16 MiB, turning speculative
  workers into wasted disk I/O and CPU before serial fallback.
  **Verdict / prerequisite for future attempts:** Keep single-worker serial `scanFile`
  as the cold-scan path with no unused WASM semver surface. Do not re-attempt
  speculative macro-stripe scanning against `UnboundedStreamScanner` unless the Rust
  scanner first gains deterministic boundary-aligned scratch resets or a stateless
  two-pass dependency index.
- **Multi-level octree HLOD (shipped win):**
  `UnboundedHlodOctree` builds a bounded hierarchy over finite tile AABBs and
  selects an active conservative projected screen-space-error cut in one instanced
  draw call (using the RTE view-projection matrix for both perspective and
  orthographic views, descending whenever a box crosses the near plane), collapsing
  distant clusters while always descending around resident WASM tiles (guarding
  against both 3D AABB overlap and projected footprint + reverse-Z depth occlusion
  across subtrees or gaps) and hidden entities, and descending to individual leaf
  proxies during picking so point/rectangle picks never return a collapsed cluster's
  surrogate ID or hit empty gaps. Stationary-camera caching (keyed on full pose,
  projection, and view-projection matrix so in-place rotation invalidates the cut)
  and active-cut equality checks skip redundant `queue.writeBuffer` uploads when
  the selected octree cut is unchanged, while recomputing the cut on camera movement
  so small clusters subdivide cleanly even on multi-kilometer models; each GPU
  instance buffer is clamped to `MAX_HLOD_BOXES`.
  Verified end-to-end across cold and warm runs of both the Holter and mixed-campus
  ladders (1 GiB, 4.5 GiB, and 10 GiB) with bounded OS private memory, steady
  interactive orbit/zoom frame rates, late-offset pick and multi-angle verification,
  sub-second warm OPFS reopens, and active multi-level octree draw collapsing.
- **500 MiB+ default local STEP streaming (`perf.unbounded=0` kill switch for full-edit < 2 GiB) + unbounded stability fixes:**
  Fixed four production blockers on large real models: late renderer acquisition right before synchronous preview upload & attach (`UnboundedSessionCoordinator`) so viewport remounts during storage/scout/preview preflight do not orphan the tile layer (with cancellation guards across awaits and post-attachment detachment detection before index install), guarded async `onTilesChanged` redraw wiring from `UnboundedTileLayer` (`onProductBufferVerified`/`onDrained`) eliminating blank preview stalls, a bounded per-tile `TileBlockCache` + `FileReaderSync` eliminating redundant disk re-reads across closure rounds, and raised closure/OPFS side-data limits with shared recoverable-limit classification, recursive batch half-splitting, and HLOD preservation when all products in a tile fail. Promoted `wantsLocalStreaming` default to `>= 500 MiB` (`?perf.unbounded=0` opts out below the 2 GiB WASM limit; optional `< 2 GiB` loads fall back to standard local admission if WebGPU/OPFS prerequisites are unavailable and skip streaming during multi-model federation restoration).

## Requesting Dalux version sets four at a time (#15259)

**Shipped.** The history of a Dalux model reads the file list of every version set of the project, one
request after another before. Up to four lists are now read at once per history, and they are still merged
in the order of the sets. After the first refusal (429, 503) or dropped connection, lists already being
read are finished and the rest is read one at a time. A list that stays refused ends the sweep, because
an incomplete history is not shown anyway.

**Lesson:** look for retries in the layers below before adding one. The source host already waits as long
as a `Retry-After` header asks, up to 30 seconds for each request, so a second reading of that header only
added time and mistakes. And limit the time of the whole action: with a server that refuses everything,
180 lists that each wait 30 seconds take 90 minutes to report a failure that the first one already proves.

**Not shipped:** the same for a Forma proposal import (up to four large meshes in memory at once, and no
way to test against the service) and for the BCF server pull (already runs up to twelve requests at once).

## Rust alignment decomposition (W1-03d)

Five paired FZK-Haus probes kept mesh, vertex, and triangle counts identical.
The native mesh determinism pins passed. Timing was inconclusive because
the baseline spread exceeded the noise threshold. On this short workload,
small differences between runs can dominate the relative timing deltas.

## Full-edit OOC File streaming & adaptive GPU instancing

- **Won on large full-edit memory and hardware VRAM (`?perf.ooc=1` + default adaptive `GpuInstancePool`):**
  Enabled direct `File`-backed OOC streaming (`allowStreaming: true`), shrank LZ4 shard blocks from 64 KiB to 16 KiB to cut random sparse decompression amplification and quadruple cached blocks per worker, replaced multi-pass affinity extraction with a bounded single monotonic file-order pass emitting exact-sized per-chunk slices, enforced `<= 2` in-flight backpressure across both sticky mapped and small/mixed locality waves, deferred parser handoff until sparse acceptance (preserving `preScannedEntityIndex` through main-thread fallback), restored `earlyScout` first-frame paint, and enabled adaptive `GpuInstancePool` by default above its high-occurrence threshold (`?perf.gpuInstancing=0` kill switch) with validation-failure recovery back to per-template buffers. On large heavily instanced CSG fixtures this substantially reduced hardware VRAM and OS private memory by avoiding per-batch instanced buffer proliferation; below the occurrence threshold `GpuInstancePool` remains unengaged on the conventional per-template path.

## OPFS zero-copy instant reopen and offline app shell

**Won on browser reopen.** Reopening a previously loaded local IFC model in an empty
viewer bypasses dense-geometry preflight, the full input-file read, and WASM parsing by streaming three
versioned, checksum-framed binary artifacts (`gpu.bin`, `meta.bin`, `source.bin`) from an
OPFS `FileSystemSyncAccessHandle` worker directly into GPU buffers and zero-copy views
(including compact GPU pages with LOD1, CSR entity/type indices, lazy UTF-8 string tables,
georeference facts, and cached symbolic `IfcGrid`/`IfcAnnotation` overlays). Verified matching entity
counts, spatial hierarchy, IDs and properties for up to 20 sampled entities, pick and projection
results, and offline Service Worker reload preserving `crossOriginIsolated` on both models
(exact pixel identity on the architectural model, near-zero mean channel difference on the
huge compact-paged model). First-frame timing uses observed model draws.

Lessons:
- Pre-warming `<Viewport>` behind the welcome overlay on real WebGPU browsers removes both
  cold device/pipeline startup and late `requantizeEarlyBatches` f32→quantized LOD drift
  between cold and reopened frames; gate viewport pre-warming on `typeof GPUDevice === 'function' && webgpu.supported` (`WebGPUStatus` has no
  `error` field).
- Uploading `SymbolicTextAtlas` via `queue.writeTexture` from a `{ willReadFrequently: true }`
  canvas eliminates multi-second `copyExternalImageToTexture` stalls on SwiftShader.
- Awaiting `LanePickPass` async validation before capturing viewport/RTE state in
  `PickingManager` eliminates dropped first clicks when reopening settles rapidly while layout
  resizes.
- Keep cold snapshot capture (`coldSceneCapture.ts`) and idle boot (`offline-opfs-boot.ts`)
  behind dynamic imports so Rolldown `__vite__mapDeps` tables do not inflate
  `viewer-eager-js-bytes`.

**Won again on reopen (local Mac, headless Chrome on Metal).** An entry that did not
hold a world view now draws from `gpu.bin` alone; metadata decodes after the first frame, and an entry
that then fails validation withdraws the scene and loads normally. The instance pool engages before the
first stored shard instead of after its threshold (no second upload), the source fingerprint reads its
windows concurrently, and the snapshot stores the storeys' own source blocks verbatim, which the
publishing render used to inflate one by one. Settled pixels, picks, hierarchy and property samples were
identical in every run. The full click-to-selection time gained less than the first frame did, and on
the smallest model it did not gain at all: work moved behind the first frame still runs before a click
is answered. Judge a reopen by click-to-selection, not by the first frame or a pick probe.

- A reopen runs its hot functions once, cold. A rewrite of the annotation key's printed digest that was
  three times faster in a warm microbenchmark saved nothing in the browser. Summing a number per pair
  instead (#14404, "Parser lookups as typed columns") removed the printing and the sort, so the key is
  computed at reopen and not stored: it stays private to the session and can change without a format bump.
- A lazy field is built by the first object spread that copies it. `captureSettledGeometry` copies
  property descriptors for that reason.
- Remaining on the instance-heavy model: the per-template columns, bounds and geometry hashes that
  `addInstancedShard` derives. They could be stored in the snapshot, which needs a format bump.

## Startup JS in one boot chunk (#13220)

Non-recursive `codeSplitting` groups left Rolldown to give each module shared
between startup and a lazy chunk its own chunk, so index.html preloaded
hundreds of sub-2 KB files. A top-priority group on Rolldown's `$initial` tag
gathers them into one chunk. Startup loads them all anyway, and a lazy chunk
that needs one imports an already-loaded file. Eager bytes fell too: fewer
chunk boundaries meant less import/export glue.

- `$initial` counts the unused re-exports of side-effect-free barrels, so a
  barrel import pulls a whole lazy package in (drawing-2d, ids). The group
  therefore leaves modules to the groups that keep code lazy and skips
  barrel-only modules. `audit-viewer-eager.mjs --expect-lazy` catches the next one.
- A static `importedIds` closure is far worse than `$initial`: barrels pulled
  echarts, acorn and the structural writes onto startup.
- `entriesAware` on the group does not replace the hosted-entry exclusion: it
  counts dynamic entries, so it splits startup back into hundreds of chunks,
  and merging them reintroduces startup cycles.
- The group must outrank the groups that gather only startup code, or their
  chunks import the boot chunk back and form startup cycles. React and its DOM
  runtime stay in their own vendor chunk, which imports nothing from boot.
- Entry modules and Vite's modulepreload polyfill stay out of the group: taking
  them turned index.html into a dozen module scripts, and made the hosted entry
  import the whole viewer statically. Vite's preload helper keeps its own leaf
  chunk too: in boot, every page that uses `import()` (the E2E laz probe) imported
  all startup code for it.
- The hosted error screen's translator gets its own chunk (`hosted-translator`),
  and the build fails if the hosted entry reaches boot other than through the viewer.

## Autodesk Forma version check reads each proposal list once

**Shipped: share a lazy per-site proposal index within one `AutodeskProvider.watchRevisions` call (Refs #15259).**
`watchRevisions` previously restarted Forma proposal paging from page 1 for every watched proposal, turning multi-proposal checks on a multi-page site into quadratic repeated page fetches. Retaining a call-local `(region, project)` page cursor and first-seen revision map reads each site page at most once while stopping as soon as every requested proposal is located, and deduplicates repeated ACC item refs within the same check. ACC items already resolve one item endpoint per distinct model rather than re-reading a shared list, so they remain serial. Output order, deleted detection, error propagation, and abort handling match `main`.

**Lesson:** Page lazily per site rather than eagerly reading every page up front: a single open proposal on page 1 stays at one request instead of regressing to a full-site sweep, and pages beyond the last watched proposal are never touched (avoiding spurious errors on later pages).

## IFCX parameter slice WASM payload (#13035)

Linking the slice evaluator into the default engine exceeded the raw WASM size
ceiling. Twiggy attributed part of the increase to static data. Building the
evaluator and adapter as an independent package entry point kept the default
engine byte-identical. Load the evaluator payload when a worker needs to bake a
definition. The native FZK-Haus probe retained its ordered mesh fingerprint.

## Authored optics in Render (#12436)

The native FZK-Haus A/B retained the same mesh count, triangle count and ordered
mesh fingerprint (`062a63cfc3cabb10`) in all interleaved runs. Build activity
on the host varied during the samples, so the run establishes output identity
without a throughput verdict.

Carrying only the winning style ID in the geometry bundle keeps the lookup
off the model-load path. The first implementation included the IFC optics
reader in that bundle and exceeded the byte cap. Loading that reader when
Render starts kept the default bundle within the cap.

## Click-to-first-visible-geometry on cold, warm, and large IFC loads (#12962)

**Shipped win, exact output identity.** Interleaved base-vs-branch browser runs on
FZK-Haus (`3ec162733d0ae915`), Snowdon Towers (`0ff4ce64d6c75240`), and Holter Tower
(`3fa071fb673b9d83`) produced identical mesh counts and output fingerprints while
cutting click-to-first-visible-geometry and first-presented-GPU-frame latency across
cold small, cold medium, cold large, and cached reopen loads.

What won:
- **Boot overlap:** an inline HTML boot script (`wasm-boot-prewarm.ts`) begins
  `WebAssembly.compileStreaming` during HTML parse (subject to the existing SIMD,
  `saveData`, `2g`/`slow-2g`, and route gates), `prewarmAdapterWithTimeout` overlaps
  WebGPU adapter/device acquisition with boot, and `prewarmGeometryWorkers` keeps a
  lightweight standby worker ready for `t=0` dispatch.
- **Bounded STEP prefix scout with direct GPU upload:** a lazy `@ifc-lite/geometry/scout`
  worker meshes an early bounded prefix slice on primary local `.ifc` opens and uploads
  provisional batches directly to WebGPU ahead of React state commit, then hands off
  atomically to authoritative Batch #1 or cache restore while preserving instanced
  templates and cancel cleanup.
- **Load-time GPU pipeline deferral:** non-critical overlays, post passes, draw-stream
  engagement, and the initial quantized pipeline probe defer until after the first
  geometry frame presents; `StreamPipelines` hoist across model reloads and
  `OpaqueDrawVariants` serialize async compiles one at a time.

Dead ends and lessons:
- **Never gate `enableQuantizedBatches` until post-finalize settle:** delaying the
  quantized probe until after finalize caused compact-page models (Holter) to decode
  into f32 buckets during finalize and caused non-compact cold loads to abort W2 cold
  scene snapshot capture with `policy-changed`. Holding compact pages in probe-wait
  from tick 0 and flushing immediately after frame 1 (or from the hidden-tab queue pump)
  keeps first-pixel latency free of shader compiles without breaking compact pages or
  W2 snapshot capture.
- **Never eagerly trigger the full fast-path spare suite inside `boot.promise`:**
  spawning a warmed spare parser worker and fast-geometry worker ahead of idle added
  boot contention and memory pressure on large cold loads; limit boot prewarm to one
  lightweight standby geometry worker and let `scheduleFastPath` own the idle spares.
- **Watch Vite `__vite__mapDeps` tables:** every dynamic `import(...)` call site into
  `@/*` store-transitive modules duplicates a multi-kilobyte dependency array in eager
  chunks; centralizing lazy imports and keeping the eager scout slot free of dynamic
  imports kept `viewer-eager-js-bytes` below the bundle ceiling.

## Out-of-core streaming for 1 GB+ browser loads

Streaming large uncached STEP files straight from `File` slices across the
parallel shard workers into one shared LZ4 block-compressed `SharedArrayBuffer`
eliminates the main-thread contiguous file allocation while keeping every
worker inside a budget-managed sparse arena (reset once it crosses its budget, so
one batch's closure can overshoot it; not a hard cap). Real-WASM contract checks and live RTX
GPU probes confirmed identical entity, row, product, and streamed mesh counts
against the contiguous whole-file baseline on `O-S1-BWK.ifc`,
`O-S1-BWK-3x-synthetic.ifc`, and `AC20-FZK-Haus.ifc`.

Lessons from profiling the 1 GB+ geometry pool end-to-end:

- **Static modulo-N worker chunking causes multi-second straggler skew** when
  tiled or clustered B-rep/CSG jobs align with the chunk stride. A demand-driven
  contiguous-slice locality queue (small interleaved first wave/tail, contiguous
  512-job slices with at most two in flight per worker) preserves 64 KiB block
  locality and shortens straggler tails (the small first wave is still assigned
  modulo-N, so a straggler there can remain).
- **Releasing per-shard scan arrays and compressed block pieces right after
  stitching/assembly** avoids holding a duplicate copy of the compressed source
  and shard columns across the entire meshing phase.
- **Companion parser/viewer wins in the same stack** keep `byType`/CSR maps lazy
  (avoiding `.entries()` / `for..of` materialization), preserve raw-byte
  pre-filtering on compressed reads, and defer whole-model georef diagnostics
  until `afterSceneSettled()`.

## Global instance plan: staged key plan and a job cap (#13121, #13138)

The plan's load-time cost was serial content-key hashing on the pre-pass
worker, not the keyed join or the upload. Hashing the whole model before the
first dispatch held back first paint; hashing in doubling stages, with the
first wave planned from its own keys, removed that on the real models. On a
very large model of small, cheap elements the stages still dispatch at
hashing speed, which is slower than the workers mesh, so the stream finished
far behind off. The plan therefore stops at a job cap and such models load
exactly as off.

Native profiling traced most of the cost to decoding the product, shape and
representation records before hashing their items. Project references from
complete STEP tokens to avoid allocating owned attributes. Reading just a
prefix can count malformed records toward the instancing gate. Limit the
total projected bytes per job and use the decoder cache on larger paths so
a large shared wrapper is not scanned afresh for every occurrence. Keep the
200k occurrence cap until paired worker-pool runs establish the effect on
larger loads.
Hashing on the geometry workers stays a lever if a larger model needs it.

The byte budget alone left two repeated costs in the decoded path (#13748).
Remember failed wrapper decodes across shapes and retain the sorted multiset
key when a shape recurs. A small bitmap tracks first visits so most one-off
shapes need no map entry. Keep admission per product, scope answers to the
decoder generation, and revisit sparse references on every call. Growing
shared fixtures show bounded decode attempts and linear signature counts.
The qualified native AC20 comparison found no timing change beyond noise.
All runs matched on geometry counts. The native probe skips the browser
planner, so the work counters establish a reduction in repeated key
construction only. Viewer load time remains unmeasured.

## Lossless staging for flat and instanced vertices

On Apple Metal the existing vertex codec still sent repeated coordinate and
normal words, even for meshes that could not share a whole vertex dictionary
entry. Packing each of the four word lanes independently reduced non-uniform
writes on Snowdon in both regular streaming and the fixed upload cohort.
Including template vertices mattered most in the fixed cohort. The packed
input costs another short-lived buffer and a compute pass. Small inputs,
long probe chains and inputs with little repetition take the raw upload path.

The draw layout is unchanged. The unpack pass precedes expansion in the same
encoder, after any pool growth copy. A submit can fail asynchronously.
Retain packed inputs and old pools until validation completes. A dependent
batch replays each pending input once and restores pending pool prefixes
before using them. A failed submit invalidates both dictionaries for future
batches. This does not redraw the failed batch. Independent raw dictionary
writes and excluding pending entries both exceeded the fixed upload budget.
Replaying pending inputs met it with matching Metal readback and images,
but adds GPU work and extends buffer lifetimes. Traced Snowdon loads settled
later in paired runs. Upload savings alone establish no latency or peak
memory improvement.

## Raycast spatial index for instanced parts and scalar triangle scan (Refs #15259)

**Shipped: flat typed-array BVH (reusing `bvh.ts`) for GPU-instanced occurrences plus allocation-free scalar Möller–Trumbore in `Raycaster`.**
`RaycastInstancedIndex` indexes instanced entity world AABBs above the BVH
threshold using `bvh.ts`'s outward-rounded `Float32Array` median-split tree,
keyed on both `getPickGeometryRevision()` and `getInstancedEntityRevision()`,
method identity, and count (plain scalar scan below threshold, without
revisions, or when nearly all boxes are non-finite/invalid). It counts scanned
parts at an unchanged revision (no clock) and builds the tree only once plain
scans have paid for the build, so streaming loads, drags, and a single
`raycastSceneMagnetic` call per revision change never trigger a throwaway build.
Hit ordinals are sorted back into scan order before materializing pieces so
equal-distance tie-breaking matches the linear scan. `Raycaster.raycastMesh`
replaces per-triangle `Vec3` allocations with a stateless scalar
Möller–Trumbore scan. Output hashes match across real IFC models and synthetic
edge cases.

**Rejected: lazy per-mesh triangle BVH inside `Raycaster` / `RaycastEngine`.**
A per-mesh triangle BVH built on the second ray was tried and dropped: on a
dense mesh it blocks a single pointer move for a noticeable stall during the
build, while on real architectural/structural models (where per-ray time is
dominated by the flat-scene broad phase and most meshes are modest in size) it
added only a small gain over the allocation-free scalar scan.

Lessons:

- **Pay for a lazy index with scanned work before building it.** Counting
  scanned parts at one revision (no clock) keeps single-ray and single
  `raycastSceneMagnetic` revision churn strictly faster than `main` while still
  building automatically once interactive hovering pays off. Any future
  per-mesh triangle index would likewise need to be paid for by prior triangle
  scans before blocking a pointer move.
- **Key instanced freshness on both revision channels and keep tie-break order explicit.**
  Suppression moves `instancedEntityRevision` without `pickGeometryRevision`,
  while transforms and pass visibility move `pickGeometryRevision` without
  `instancedEntityRevision`; sorting the small per-ray hit set by scan ordinal
  preserves equal-distance winners at negligible cost.

## Compact GPU geometry expansion and GPU RTE deltas (delusion/07-gpu-writes)

**Measured win on the deterministic BeginFrame rig (Snowdon and FZK-Haus).**
Keeping the renderer's existing 12-byte quantized / 28-byte f32 vertex, u32
index, and 88-byte instance draw layouts while compressing CPU→GPU staging cut
Snowdon's streaming-load `GPUQueue.writeBuffer` payload by nearly four-fifths
even after #12895 shifted fine millimetre detail onto exact f32 vertices (and
below 5 MiB pre-#12895), shortened streaming-load main-thread time, and cut
orbit GPU writes by more than an order of magnitude, while preserving bit-exact
vertex/matrix reconstruction, pixel parity on home and post-orbit framebuffers,
and eager viewer JS under the bundle ceiling. `tests/perf-ratchets/browser-frames.json`
is left untouched in this PR so `perf-ratchet-lower.yml` lowers it on `main`
post-merge without conflicting with #13049.

What drove the gain:
- **GPU-side finalize index rebasing** (`StreamAssembly`) removed CPU index
  re-uploads for assembled buckets; **device-scoped u16 topology and
  bit-exact vertex dictionaries** (combining bias-coded IEEE-754 ULP deltas and
  8-byte scalar exactness patches) plus compact 8B/16B raw uploads expanded
  flat batches on the GPU in one command encoder per batch.
- **Instanced GPU expansion and GPU RTE deltas** expanded 16B template
  vertices, batch-local u16 template indices, and 40B bit-exact axis-permutation /
  72B affine instance records in one submit per shard, and replaced
  per-camera-move CPU RTE delta uploads with a cached per-template compute
  dispatch writing a single camera uniform per move (reusing `instanceBuffer`
  column 3 directly when exact, and split hi+lo anchors for georeferenced
  models).
- **Dynamic import split** (`gpu-codec-loader.ts` → `gpu-codec-runtime.ts`)
  preloaded during `Renderer.init()` kept all codec shaders and dictionaries
  out of the viewer's eager startup JS bundle.

Lessons:
- Never allocate a dynamic-offset uniform buffer per template on every camera
  move — 256-byte uniform alignment turns hundreds of templates into hundreds
  of kilobytes per frame. Cache one static 16-byte param buffer and bind group
  per template and write only the shared camera uniform per move.
- Keep small-batch thresholds on GPU expansion (tiny sub-batches cost more in
  descriptors than raw uploads and stay on the direct path) and release
  temporary geometry dictionaries on both normal and early-return finalize
  paths.

## Parse, entity indexing, parallel scan/styles, and WASM prepass speedups

**Shipped, output-identical.** Native and WASM parse/prepass throughput improved on real models with bit-identical outputs and `mesh_determinism` hashes:
- **Core indexing & STEP scanning (`rust/core`, `content_hash.rs`):** O(1) contiguous `ColumnarEntityIndex::lookup`, O(N) dense bucket scatter + packed u64 sort fallback in `from_unsorted`, `DenseEntityIndex::try_from_sorted_rows`, SIMD `memchr2` (`find_ref_or_quote`), and zero-allocation `geometry_routing_key_from_bytes`.
- **Native scan, styles, and teardown (`rust/processing`):** `is_boring_leaf` fast-skip (disjoint from `IfcPropertySet` / georef / quick-spatial / `ScanClass`), `>= 8 MiB` parallel shard scan with validated byte-offset handoff, parallel `IfcStyledItem` resolution with `refuse_record` replay, untextured scan skip, and scoped rayon teardown (`finalize_dispose.rs`).
- **WASM prepass & cold-crate size-opt (`rust/wasm-bindings`, `scripts/build-wasm.sh`):** single-pass `buildPrePassOnce`, cached void/material maps, `TypedArray::from` transfers, and `opt-level="s"/"z"` on cold crates while keeping IFC hot crates at `-O3`.

Lessons:
- Keep `Scan::visit_non_boring` as the single native call site for `ScanClass::classify`, `is_geometry_job`, and `type_product_ifc_type` (and avoid duplicate `FxHashMap::insert` call sites in `scan_parallel.rs`) so LLVM LTO preserves single-use inlining on small-file serial scans.
- Never include `IFCPROPERTYSET` in `is_boring_leaf`: IFC2x3 `ePSet_MapConversion` / `ePSet_ProjectedCRS` georeferencing depends on scanning `IfcPropertySet` candidates.
- Keep WASM sharding gated above IPC break-even and preserve `SerialIndex`'s `Arc<EntityIndex>` ownership.

## Lazy `@ifc-lite/wasm/extras` split and core `serde` elimination (`perf/wasm-lazy-extras`)

Splitting non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF
vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary
bundle (`pkg-extras/ifc-lite-extras_bg.wasm`, compiled with `[profile.wasm-extras]`
at `-Oz`) while keeping cold-load parsing/meshing/overlays in `pkg/ifc-lite_bg.wasm`
(`--no-default-features --features core,console_error_panic_hook` with
`[profile.wasm-core]` `-O3` Fat LTO), replacing `serde`/`serde-wasm-bindgen` on
the core diagnostics path with exhaustive direct `js_sys::Object` serializers
(`js_serialize.rs`), and stitching a transparent lazy bridge into
`pkg/ifc-lite.{js,d.ts}` (`scripts/lib/stitch-wasm-extras.mjs`) cuts the cold-load
WASM binary by more than half while preserving high-level JavaScript entry
points, `#1196/#2527` panic-location telemetry, default std sort algorithms
(no `optimize_for_size`), and byte-identical mesh output. Browser callers must
await `initExtras()` before calling extras-backed entry points. The default
initializer returns core WASM exports. Raw extras exports come from the
secondary module.

## Browser core source capture and stable sorting

A constant opt-in check alone left the coefficient walker in the core engine.
Curve extraction also calls the recorder on a default capture, so make the
enabled check constant at that point too. Native and opt-in builds still
consult the capture state on each visit.

Identical closure bodies at separate call sites can produce separate copies
of Rust’s stable sort in WASM. Reuse a closure or slice helper where both the
element type and ordering match. Keep NaN-last and `total_cmp` separate and
preserve insertion order for equal keys.

**Verdict: speed and peak RSS neutral; core WASM size reduction stands.**
Matched parent-vs-commit native worker-pool A-B-B-A probes on Pop!_OS preserved
identical counts and ordered fingerprints across small architectural, CSG-heavy,
and large models with overlapping timing ranges and flat peak RSS; the core WASM
reduction carries no measured wall-time regression.

For CSG records with different layouts, sharing a heap sort over indices
reduced the raw core WASM size (#15652). Break ties by original index, then
apply the permutation in place. This costs one temporary index per record
on wasm32. Native builds keep the standard stable sort.

## Rust core WASM compaction and scoped `[profile.wasm-core]` (`perf/wasm-core-compaction`)

Compacting generated `IfcType` dispatch tables (replacing per-variant match
arms with `#[repr(C, u16)]` tag-indexed static tables, sorted CRC32 lookup, and
a boxed `UnknownIfcType` payload so `IfcType` shrinks to two pointer words),
embedding per-schema entity declaration masks directly in `SchemaSlot` (keeping
full-schema `attribute_names` tables out of hot paths), collapsing repeated
fixed-width exact-kernel instantiations into generic `fixed_ops`, gating
`rayon` in `FacetedBrepPlan` behind `wasm-threads` on `wasm32`, skipping redundant
sorts in `SourceIndexBuilder` and `ColumnarEntityIndex::from_hashmap_consuming`, and moving single-threaded WASM builds onto a
scoped `[profile.wasm-core]` (inheriting `release`'s `-O3`, Fat LTO,
`strip = true` and `panic = "abort"`, preserving the cold crate overrides
from #12982 and #12990, and size-optimizing additional external leaf crates)
shrinks the single-thread engine WASM with zero JS/TS API changes while
preserving `#1196/#2527` panic-location telemetry (`panic = "abort"`).

Dead ends refuted during this work (do not re-spike without a new mechanism):
- Setting `opt-level = "z"` on `ifc-lite-{geometry,processing,wasm}` (even with
  per-function `#[optimize(speed)]` overrides on hot kernels) breaks cross-crate
  Fat LTO inlining, inflates function count, and regresses CSG/geometry
  throughput on heavy models.
- Enabling `-C panic=immediate-abort` bypasses `std::panic::set_hook`, and
  `-Z location-detail=none` redacts file/line/column metadata — both break
  `globalThis.__ifclite_wasm_panic` source-location attribution (#1196/#2527).
- Enabling `CARGO_UNSTABLE_BUILD_STD_FEATURES="optimize_for_size"` switches
  `std::slice::sort_unstable*` from `ipnsort` to heapsort at every length (and
  drops run detection from stable sort), introducing tie-order divergence vs
  native builds and O(N log N) presorted risk in exchange for minimal savings.
- Using a custom `--profile` with `wasm-pack` without `--no-opt` silently
  re-enables `wasm-opt` (ignoring `[package.metadata.wasm-pack.profile.release]`);
  and `strip = "none"` leaves the `name` custom section intact. Always pair
  `--profile wasm-core` with `--no-opt` and `strip = true`.

## Faceted BREP output: one buffer pair per shell (#13918)

**Verdict: no proven end-to-end wall-time win; small core WASM size increase; peak RSS neutral.** Each face used to return its
own vertex and index vectors, which a second pass concatenated. A shell, or an
ordered Rayon chunk of it, now writes one pair, and hole-free faces share their
projection scratch. Positions, indices and refusal records are unchanged: a
refused face still leaves no gap in the index base. Holed faces are left out of
the sizing pass, and resource accounting charges capacity, so the finished mesh
is shrunk to its lengths.

- **Evidence status:** Paired native instruction-count runs verified lower
  instruction counts on both `AC20-FZK-Haus` and `ISSUE_129`, and matched
  parent-vs-commit A-B-B-A probes on Pop!_OS preserved identical counts and
  ordered fingerprints across `AC20`, `ISSUE_129`, `advanced_model`, and
  `Holter`. The three larger models leaned slightly faster within overlapping
  ranges (no proven wall-time win), peak RSS stayed flat, and a matched
  production WASM build grew slightly with an identical `.d.ts` surface.

## Indexed curves in IFC2X3 export (#12611)

The WASM engine fits the bundle limit with one shared STEP scanner body.
The indexed-curve converter caches the generated point ID beside its source
coordinates and writes references directly into the polyline. Closed curves
and curves sharing a point list retain the same generated IDs. The before
and after engines emitted identical STEP bytes for the Archicad house and
the indexed-curve and attribute-edit cases. Size-optimizing the entire
export crate more aggressively also fit, but slowed the house export.

## Linear deduplication when reading 4D schedules (`perf/schedule-reading`)

**Shipped: replace per-link `.includes()` scans in `extractScheduleOnDemand` with call-local `Set`s.**
Walking `IfcRelNests`, `IfcRelAssignsToControl`, and `IfcRelAssignsToProduct` previously checked
`Array.prototype.includes` on growing `childGlobalIds`, `taskGlobalIds`, `childScheduleGlobalIds`,
`outputProductExpressIds`, and `calendarGlobalIds` lists for every link, making schedule extraction
quadratic on large master schedules. A call-local `Map<owner, Set<id>>` keeps exact insertion order
and frees all state on return with no cross-call cache.

- **Lesson:** removing the quadratic `.includes()` scans alone delivers the order-of-magnitude win
  with zero semantic drift; bypassing `CostEntityReader.get` for product `GlobalId` reads was
  deliberately skipped because the columnar entity table does not share `EntityExtractor`'s STEP
  string unescaping, refused-record checks, or host-object/overlay semantics.

## IFC2X3 custom CRS from a property set (#12296)

The native worker-pool probe on FZK-Haus produced identical ordered mesh
fingerprints and mesh and triangle counts before and after enabling the
explicit `Name = WKT` convention. It changes CRS metadata during property-set
extraction. Parse, geometry and total times varied across interleaved runs
on the shared host, so no throughput change was established.

On the failed merge-queue tree, the property-set reader reduced WASM size
by writing into the existing WKT field and sharing the CRS name check with
the `TargetCRS` fallback. The matched build cleared the existing ceiling.

## Hosted door topology

The ordinary native mesh pass returned the same mesh, vertex, and triangle
counts on FZK-Haus before and after the opt-in topology request was added.
The paired cohort exceeded the baseline spread limit, leaving its timing
inconclusive. Test the topology pass separately from ordinary model loading:
only the analysis request collects door boundary evidence and restricts jobs
to the required space, opening and host bodies.

## Sub-cells for crowded places when clashes are grouped (`@ifc-lite/clash`)

**Shipped: `clusterBucketPoints` keeps its `epsilon`-grid, but leaves cells with more than 16 points, and the points that reach one, to cells of `0.577 * epsilon`.** Two points in one such cell are always in reach of each other (`3 * 0.577^2 < 1`, with room for rounding), so they are joined without a test, and all pairs in reach lie at most two cells apart. Before, every new clash in a crowded place was compared with all earlier ones there. Groups, ids, titles and order are identical.

Rejected: switching the whole set to the small cells, on the fullest cell or on the work done so far. One crowded spot in a large, spread-out set then slowed down all of it, and the result depended on the order of the clashes.

Lesson: treat the crowded places, not the set they are in. Pick the cell factor with explicit room for rounding (`0.577`, not `1/sqrt(3)`). Mix the cell hash axis by axis: a plain XOR of three products put regularly spaced points into one run of slots, before this change too.

## Room occupancy, shared walls, and vertical connectivity

The qualified comparison on FZK-Haus measured the ordinary native geometry
path with spatial analysis off. It found no timing change beyond the measured
spread. Both revisions produced the same ordered mesh fingerprint
(`062a63cfc3cabb10`). Topology-query cost was outside the measurement scope.

## Bounded surface body items

The native perf probe gave the same ordered mesh fingerprint on FZK-Haus with
and without this change (`062a63cfc3cabb10`; 285 meshes, 20,074 triangles).
Timings were not compared.

Bounded surface items dispatch on their own type, so ordinary faces skip the
trim sampling. A face whose surface is bounded is meshed from its own loops.

## Flat mapped source tessellation (#13915)

Cache the clean, unplaced leaf mesh. Each occurrence still resolves its own
placement, appearance and openings. A single lock and continual eviction for
one-off pipes made the native MEP run slower. Splitting the same budget across
locks and requiring a repeat before displacing a resident removed that penalty.

The native worker-pool comparison showed the clearest gain on `advanced_model`.
The generated MEP result was close to the measured spread, as was the single
Node WASM worker result. FZK-Haus was noisy. Treat the timing evidence as
workload-dependent. Ordered mesh fingerprints matched on all five inputs,
including ISSUE_129 and schependomlaan. Flat WASM mesh and diagnostic hashes
also matched, with a modest increase in linear memory.

Run `node scripts/perf/gen-mapped-mep.mjs > mapped-mep.ifc` to reproduce the
pipe workload. It matches the reported map and occurrence counts with an
assumed mix of common fittings and unique runs. The original model was
unavailable, so these results cannot predict its load time.

## Section cap fill triangulation (`perf/section-cap-fill`)

**Shipped: exact-order linked-list ear clipping with blocker waitlists, bounded reflex grid, and AABB-culled hole bridging and ring nesting.**
`earClip` (`packages/renderer/src/fill-ear-clip.ts`, `fill-triangulate.ts`) previously restarted from index 0 after every ear, re-evaluated every vertex's orientation on every candidate check, and `splice`d the index array, growing cubically on curved cut rings. Keeping the ring in a doubly-linked list indexed by initial rank, picking the lowest-rank candidate from a two-level bitset, parking each blocked vertex on its blocking reflex vertex's waitlist until that blocker leaves the reflex set or a neighbour is clipped, and indexing reflex vertices in a direct-addressed bounded 2D grid preserves byte-for-byte identical triangle output and order while eliminating the cubic rescans. `chooseBridgeAnchor` (`fill-bridge-anchor.ts`) now tests the nearest right-side candidate before allocating and sorting all candidates and prunes distant edges with padded segment AABBs; `groupRingsByNesting` skips disjoint pairs by AABB. Rings below twelve vertices stay on the allocation-free loop so four-corner quads do not regress.

Lesson: exact output parity does not require giving up asymptotic speed — remembering which reflex vertex blocked a corner lets a linked-list clipper reproduce the exact first-in-ring-order triangulation, and bounding AABB/grid pruning to finite non-overflow/non-underflow coordinates keeps NaN, huge, and subnormal inputs bit-exact without a persistent cache.

## Hidden-line depth raster (`perf/drawing-cut`)

**Shipped: one transform per vertex, inlined weights, rows narrowed within a proven bound, and early exit for pixels that would keep nothing.**
Hidden-line removal in `packages/drawing-2d` was the largest part of a section cut with construction lines. `hidden-line-raster.ts` transformed every vertex again for each triangle corner and ran the barycentric test over each triangle's whole box. It now transforms a mesh's vertices once (or only the named corners, when a chunk indexes a few vertices of a large shared array), skips a mesh with no vertex in the window, and scans only the columns of a row that can pass. The exact test still decides every scanned pixel, with the same float operations in the same order, so all four buffers are identical. Two smaller exact savings came with it: `Math.hypot` only decides points within a hair of the tolerance in `cut-face-occlusion.ts`, and a triangle that needs no clipping is not copied in `outline-depth.ts`.

Lesson: a narrowed scan needs its rounding bound derived, not guessed. A test with no slack fails only on needles, edge-on triangles and corners on pixel centres, which real models rarely show. What remains of a cut is spread over the WASM outlines, line clipping and garbage collection, with no single large part left.

## Swept-disk miter joints

| Change | Models | Measured | Result |
|---|---|---|---|
| Mitred corners | FZK-Haus, ISSUE_129 | native worker-pool mesh fingerprints | identical |
| Mitred corners | Snowdon Towers | mesh and triangle counts | identical; swept-disk positions and normals change |
| Local joint limits | FZK-Haus, ISSUE_129, Snowdon Towers bars | serialized positions and faces | identical |
| Bounded tapers, arc tangents | Snowdon Towers, 149 bars | positions, indices and normals per bar | identical |

Timing on the shared host varied too much to show a throughput change. When a
change moves swept-disk output, compare the section along each leg, not only
the bounds: a taper can keep the bounds while thinning a whole leg.

## 3D body representation selection

The native worker-pool probe produced identical ordered mesh fingerprints on
AC20-FZK-Haus. Other builds were active during the measurements, so the runs
establish output identity without a throughput claim.

Apply body and context selection before testing for duplicated mapped
geometry. Otherwise an auxiliary direct solid can suppress the mapped Body.
On Office_A and duplex, excluding mapped Plan contexts removed unnecessary
walks while preserving the rendered meshes. Context classification is memoized
by STEP id, and native type-map planning reuses the index built during discovery.

An admitted Body takes precedence over unnamed shapes because IFC4.3's
`HasRepresentationIdentifier` rule requires a shape identifier. When no Body
is admitted, keep type-based admission for unnamed and analytical shapes.
When the admitted Body produces zero triangles, try the explicit Body-FallBack.
A Reference-only shape contributes no body mesh. Surface is a valid 3D Body
type in a 3D context. Table A leaves Survey and Plan application-defined,
so they follow the same selection rules as other custom identifiers.

## Gradient-curve directrix sweeps cost only where they occur (#9969)

**Measured, no regression.** Swept solids along an `IfcGradientCurve` now sample the
vertical profile until every chord is within `CHORD_TOL_M`, at most 1,024 splits per
span, and build their frames from the curve's evaluated tangents. The sampler runs
only for a gradient directrix, so files without one produce byte-identical meshes
(same mesh, vertex and triangle counts) at the same speed; on a file that has them
the extra time is the extra stations.

Lesson: bound the refinement per span and report when the bound is hit
(`diag_warn`), so a pathological profile costs a fixed amount of work and says so
instead of returning chords that silently miss the advertised tolerance.

## Flush recesses at touching body interfaces (#10528)

The native load probe produced identical mesh fingerprints on FZK-Haus,
ISSUE_129, and Holter. Timing from the shared host was variable, so the probe
establishes output identity on those cases without a throughput claim.

Use the paired source faces to establish the interface. Broadening the
face-alignment tolerance alone also changed a separate authored recess in
`rvt01.ifc` and increased slivers. At the exact-kernel fallback, compare with
the source host before allowing a weld-induced bounds shift to extend the
cutter through the core.

## Flush recesses beyond a finish strip (#11313)

When a weld changes the rectangle extension decision, check the authored
box against the source triangles. A box that encloses only air and touches
the exterior wall face can be skipped. Probe the face beyond the cutter's
edge as well as inside its footprint. An empty box alone also matches a
reveal already modeled into the finish, as on wall #6934 in `rvt01.ifc`.
Require clear passage from the box interior away from the touching cap.
This catches intersections that even parity can hide in overlapping shells.

The native load probe matched mesh fingerprints on FZK-Haus, ISSUE_129,
Holter, and `rvt01.ifc`. Timings were within the spread of the shared
workstation runs.

## Narrow finish strips in the exact fallback (#11275)

The exact route now retains the core in the narrow-strip regression. A
bounded surface-intersection test covers the area that point parity probes
miss. It runs only after the welded/source extension disagreement and
insets the authored box to ignore contact on its flush faces.

Meshes matched the base on FZK-Haus, ISSUE_129, Holter, and rvt01.
Timing on the loaded host did not establish a throughput change.

## Native finishes for mapped occurrences (#10995)

The worker-pool A/B on AC20-FZK-Haus found no measurable change in parse or
total time, and the geometry delta was within the base spread. The lookup
phase was below timer resolution. Mesh fingerprints matched in every round.
USD requests finishes from the existing native scan and keys its materials
by finish as well as colour, so per-occurrence styles can share geometry.

## Long lists of failing elements mount only the rows in view (validation results)

**Shipped: a requirement with more than 50 failing elements, or a set check with more than 50 members, uses the list component that the list by element beside it already uses.** Up to 50 rows the markup is unchanged.

Lesson: mounting fewer rows can drop the row that has the keyboard focus. Keep that row, found by its key, and its two neighbours mounted while the focus is in the list, and test with real Tab presses after the row has scrolled away.

## Renderer-first edits: panels settle after the edit (#10535)

**Maintainer decision, measured locally; the qualified Pop number is pending.**
On the F5 tower an edit published its mutation and, a little later, its
re-meshed geometry, and every mounted panel re-rendered synchronously for
both. The worker meshed the column almost at once; its reply then waited
behind that render, and the scene took the mesh only after a second one.

`useViewerStore` used as a hook now reads a settled state: the live state,
published synchronously, except while an edit is in flight. From a
`mutationVersion` change it holds until the edit's re-mesh is in (a hold ends
after 2 s), its mesh edits have drained and two frames have passed (capped at
250 ms), or until the user's next input (`INPUT_EVENTS` in
`settled-store.ts`), in this or a popped-out panel window, which publishes it with `flushSync` before any handler runs. An edit
made by a form control's own input, change or click is published at once.
The viewport reads live state inside a `LiveViewerScope`; `getState()` and
the rest of the store API stay live for writes and staleness checks.

Lessons: narrowing individual subscriptions (#9978, and a per-site prototype
here) leaves dozens of other live paths into the same render; fixing the
default and allowlisting the viewport by scope removes them all. Under the
parity harness the publication must wait a second frame, or it can land
before the frame that draws the drained edit. A guard test counts the
component fibers each commit renders during an edit: only the live scope may
appear.

Publishing on a form control's `input` or `click` was wrong: the browser has
already written the control's new value, and the re-render writes the old
controlled value back, so React never sees the change (typed text, checkbox
toggles). Holding a control's own edit is wrong for the same reason. A click
outside a form control with no pointer press (`detail === 0`: keyboard,
assistive technology, `element.click()`) publishes before its handler; a
pressed click does not, since its `pointerdown` already did, so an edit a
drag tool commits on `pointerup` stays held. Each new edit restarts the
close, so it gets its own drain and frames; the first edit's cap still
bounds the window.

## Playback in the Gantt panel (#15259)

**Shipped: a task bar gets its phase (not started, running, done) instead of the playback time, the layers that do not depend on the time are memoised, and the panel hands stable callbacks to the task tree.**
Every playback step used to render every row, bar and grid line again. The memo around the bars and around the task tree could never hold: the bars got the time itself, and the panel made new callbacks on each step. Opening a large schedule still mounts every row and bar.

**Lesson:** a `memo` only pays off if everything passed in stays the same. Count renders per step in a test, because nothing else shows that a memo stopped working.

## Rows of a large Gantt schedule (#15259)

**Shipped: above 500 rows the task tree and the timeline draw only the rows in view, and only the dependency arrows that cross them.** Up to 500 rows every row is drawn as before: rows that are not drawn cannot be found by the browser's own search, so the limit is a product decision, not the point where the gain starts.

**Rejected:** windowing only the SVG of the timeline: the table of tasks alone still ran out of memory on a very large schedule. Also a virtualizer library for this: it kept a scroll position of its own next to the one the two panes share, and a fast scroll threw a pane back.

**Lesson:** all rows are equally high, so the shared position and the height of the window say which rows to draw; nothing has to be observed or measured. Keep the first, the last, the focused and the dragged row in the page, or Tab and dragging lose their place, and the widest rows, or the browser sizes the columns anew while scrolling. A panel can have a window of its own: listen for the print of that window, and draw every row before `beforeprint` returns.

## Hierarchy rows survive a loaded-tower edit (#10535, part)

**Partial lever; the F5 edit target is still open.** A fiber census of one
loaded-column Move on F5 showed the hierarchy panel committing its whole
visible subtree (about 3,500 component fibers: rows with tooltips, poppers
and menus) five times per edit: on the mutation, a follow-up commit, the mesh
swap and the idle structure build. Each panel render also re-resolved every
storey row's membership up to three times, and once the session has edits
each resolution re-reads the relationship overlay. The worker meshes the
column almost at once; its reply waits behind this main-thread work.

Rows are now memoized with one stable handler object, unchanged tree rows
keep their objects across rebuilds and projections, and row membership is
resolved once per input generation and view revision. Paired local
diagnostics improved the edit and undo medians; unmounting the hierarchy
entirely bounds what this lever can reach. The figures and the run protocol
are in the PR; none of them is admission-qualified.

Lesson: narrowing panel subscriptions (#9978) cost more synchronous
publication than it saved. Cutting what each render does inside the panel
leaves the subscriptions and the store's publication unchanged. Check a
"hidden" panel experiment against a fiber census: collapsing the left panel
keeps the hierarchy mounted and rendering, so it bounds nothing.

## Hierarchy rebuilds with pending property edits (#15259)

Restrict relationship resolution to edited relationship candidates before reading base values.
Check candidates for net changes and keep source-id order so undo and member ordering survive the faster rebuild.

## Post-cut sliver bisection removed (#10511)

The native mesh census found one changed wall across the capped fixture
corpus. ISSUE_171 #528 retained its enclosure and surface area with fewer
triangles. The cut paths still canonicalize vertices to preserve closure.
The aspect threshold now only gates the rebuild, and the prism path still
checks closure before adopting it.

The native load probe kept byte-identical meshes on FZK-Haus, ISSUE_129 and
Holter, and the optimized WebAssembly engine shrank.

## Seam conform looks candidates up by position (#15259, #16073)

**Shipped, output-identical.** After boolean cuts, consolidation matches each
merged face and fallback triangle bucket against seam vertices kept by abutting
buckets. Previously every ring vertex and every ring edge scanned the bucket's
entire candidate list, turning faces with many holes or many raw triangles into
a quadratic pass across `conform_plans`, `snap_near_duplicates`, and
`conform_ring`. `csg/consolidate/conform/candidates.rs` now sorts a bucket's
candidates by x and by y once when both the candidate count and ring vertex
count clear a small threshold, and each lookup reads only the shorter axis
window around the vertex or edge.

The sort happens once per bucket. Sorting again for every ring or raw triangle
was tried and made the arc wall in #16073 more than twice as expensive as the
scan. Sorting by x alone left part of the gain behind on that wall, whose end faces
stack many regions over the same x.

**Lesson:** preserve the caller's exact acceptance predicate and tie-break by
the candidate's original list index. A window only drops candidates the exact
test already refuses (with padding for floating-point subtraction and
perpendicular tolerance), and non-finite or overflow-prone coordinates fall back
to the full scan so the output stays bit-identical across native and wasm.

## Consolidation runs each retention variant once

**Shipped, output-identical.** A consolidation that retains a healthy fold or
thin source cells compares its output against the same input consolidated
with that retention off, and each of those calls does the same. On a host
with both a fold and thin cells the comparisons meet: of nine passes over the
same mesh, three unique ones are run again. `csg/consolidate/sub_results.rs`
keeps each result for the duration of the outer call, keyed by the three
retention switches (mesh, unit scale and use are fixed below the first call).

Found on `ISSUE_129` #61300, a 300-facet arc wall whose prism cut neither
consolidation keeps closed. Cut in its placement root frame it certifies one
fold, which the same wall in world coordinates does not, and then pays the
fold-free comparison at every level plus the welded retry: 18 passes for 3,
about 28 ms each, all discarded for the raw cut. Single-worker CPU for the
host alone: 286 ms in world coordinates, 604 ms in the root frame, 455 ms
with this change (12 passes). One other host in the census corpus loses
passes (17 to 14); no other host changes.

Identity: census and heavy lane rows byte-identical with and without the
change, and an FNV hash over every mesh payload identical on the 35 census
and heavy fixtures on disk.

Lesson: the remaining 170 ms is the path, not waste. Whether a bucket
certifies as a fold is decided on f32 coordinates, so it can differ between
two frames of the same wall, and each certificate buys a full extra
consolidation of the host. A host that cannot be consolidated still pays for
every attempt; deciding that before the first pass would need a predictor
that does not exist yet.

## Capped-memory load test and synthetic dense IFC (#10264, known issue)

Reproduces "a large IFC kills the tab instead of being refused" without private files.
Two tools:

- `gen-dense-ifc.mjs` writes a deterministic synthetic model (same arguments, same bytes;
  `gen-dense-ifc.test.mjs` pins that). Every element is a unique jittered ellipsoid, so
  nothing instances away. Never commit the output.

  | `--kind` | schema / geometry | triangles per MB | entities per MB | reproduces |
  |---|---|---:|---:|---|
  | `tfs` | IFC4 `IfcTriangulatedFaceSet` | ~40.6 k | ~150 | mode B: killed mid-stream by geometry the main thread keeps (84 B/triangle) |
  | `brep` | IFC2X3 `IfcFacetedBrep`, one face per triangle | ~6.1–7.1 k | ~21–25 k | mode A: killed before geometry, while the entity pre-pass overlaps worker source copies |

  Default mesh 24×48: 2×48×(24−1) = 2,208 triangles per element. Densities are a little higher
  on small files (fixed header) and lower on large brep files (longer ids): measured 5–300 MB,
  plus the attribution's 1.2 GB brep. Generation runs at 15–75 MB/s on one core (tfs slower).
  Only `tfs` has measured thresholds below; the `brep` mode-A sizes come from the #10264
  attribution on other hardware and were not re-measured here.
- `oom-load-probe.mjs` opens one file in a built viewer (`apps/viewer/dist`) with
  `navigator.deviceMemory` / `hardwareConcurrency` overridden, and runs only Chrome inside
  `systemd-run --user --scope -p MemoryMax=CAP -p MemorySwapMax=0 -p CPUQuota=…`. It reports
  `loaded` (checked first), `refused` (only the explicit pre-read "local processing memory
  budget" refusal; the probe never infers a refusal from a read it did not see), `killed` (the tab died: the renderer or browser
  was seen vanishing at an OOM kill, the page crashed, or the browser exited). An OOM kill of only
  a GPU or utility process does not end the run: the probe keeps watching and reports what the
  load then did (`loaded` with a note, `killed` if the renderer dies later, or `timeout`). An OOM
  kill whose victim it could not identify, with the page alive, is `error`. `error` also covers
  any other load error, including main's "Ran out of memory while processing", always, and the
  worker/runtime crash messages that leave the tab alive. Messages are read from the store's load error and dialogs/alerts/toasts, never the whole
  page. It also reports peak summed Chrome PSS, the cgroup peak, the phase reached, which process
  types an OOM kill took, and source tracking (below).
  Needs Linux with cgroup v2 and the memory controller delegated to the systemd user manager;
  anything missing exits 2, never skips.

`--expect` is required. `--expect killed` passes only while the tab is still killed and **fails
on any other outcome**; unless that outcome is `error` or `timeout`, it tells you to switch to
`--expect not-killed` (the #10264 acceptance: the tab is never killed). `--expect loaded`,
`refused` and `awaiting-decision` each pass only that exact outcome. `error` and `timeout` never
pass. Admission now scales its estimate by the sampled share of dense triangulated geometry
(`geometryDensity.ts`), so the dense minimal case below is expected to be `refused` after a
bounded sample (four 256 KiB windows), before the whole source is read. The manual example
runs it with `--expect not-killed`; the nightly lane below pins it with `--expect refused`.

A viewer may instead warn before an oversized load (a dialog "This model may exceed available
memory" with Continue loading / Cancel). `--on-memory-dialog wait` (default) reports
`awaiting-decision`, `cancel` reports `cancelled`, and `continue` clicks Continue loading and
then reports `loaded` or `killed-after-continue`. `--expect not-killed` accepts `loaded`,
`refused`, `awaiting-decision` and `cancelled`; a kill after an explicit Continue passes only
`--expect warned`, and its verdict says so. The warning title, its button names and the refusal
text come from draft PR #10353 and may drift; they live together in `oom-load-probe-lib.mjs`.
Source tracking (`oom-load-probe-tracker.mjs`, injected into the page) identifies the picked file
by object identity: the `File` a file `<input>` delivers, and every `Blob.slice` of it. Only reads
of those count as source reads (with bytes; "large" means the whole file or at least 1 MiB). A read
of any other Blob of 1 MiB or more is reported as an unattributed read, never as a source read.
Every `postMessage` to a worker, a `MessagePort` or a `BroadcastChannel` is scanned whole (nested
objects, arrays, Maps, Sets and the transfer list, cycle-safe, up to 50,000 objects per message);
each Blob found is recorded with its time, the receiver (worker script URL), its path in the
message and whether it was the source. A message beyond the budget is marked `scanTruncated` and
makes the post verdict `null`. `URL.createObjectURL` of the source and every `new Worker` (with a
`blob:` flag) are recorded too. The result lists the channels that are not watched
(`channels.notInstrumented`: copies of the source as ArrayBuffer or stream, whose producing read
is counted as a source read; reads and fetches inside workers; SharedWorker/ServiceWorker;
IndexedDB/Cache API), so a `false` means only that every listed instrumented channel reported none.
Counts and the facts the verdicts use (first and largest source read, first large source read,
first unattributed read, first source post) are kept for every event; only the detailed event log
is bounded (first and last 100 per kind, with `truncated` and the number dropped), and no flag is
computed from it. Dialogs, alerts and toasts are stamped every time their text changes, and the
store's load error by a subscription the moment it is set. If a decision was only seen by the
probe's 2 s poll, an event inside that window has unknown order (`null`). Peak summed PSS is
sampled every 500 ms; the cgroup peak is the kernel's exact high-water mark.

`--watch-url URL` records every request to that origin in the page (`fetch` and `XMLHttpRequest`,
on the page clock); the driver's view of the same requests is kept only for the browser's error
code. The time origin is the page's own pick stamp, taken when the tracker marks the source, so
every order is on one clock; without it (source never marked) every order is `null`. The probe
builds a timeline relative to that pick: server attempts, dialogs (stamped when they
appear), the store's load error, source reads, unattributed reads and worker posts. Each derived
flag (`attemptBeforeDecision`, `readBeforeDecision`, `unattributedReadBeforeDecision`,
`sourcePostBeforeDecision`) is `true`, `false` only when the instrument that would have seen the
event was installed and reported, or `null`. `--expect-server-first` additionally requires a
server attempt before the warning or refusal and no large source read or source post before it;
a `null` fails it. Only requests at or after the file pick count as this load's attempt;
earlier ones are reported as `startupRequests`. If the picked file was never marked (it arrived
without a file-input `change` event), or an unattributed read or worker post of at least 1 MiB
happened before the decision, the identity-dependent flags are `null` with the reason in
`unknownBecause`.

```bash
pnpm install && pnpm build:wasm && pnpm turbo build --filter=@ifc-lite/viewer   # or any built apps/viewer/dist
npx playwright install chromium                            # once
node scripts/perf/oom-load-probe.mjs --dist apps/viewer/dist --expect not-killed \
  --kind tfs --target-mb 300 --device-memory 4 --cores 4 --cap 3G   # swiftshader, headless
# Hardware GL: headed on a private Xvfb, e.g. DISPLAY=:181 ... --gl hardware
```

Measured 2026-11-15 on one Linux laptop (32 logical CPUs, NVIDIA RTX 4000 Ada laptop GPU, driver
595.104, kernel 7.2.15, CPU held at a 65 W package limit and a 60% frequency ceiling), Chrome for
Testing 156, viewer built from main `5db30f9a6b`, generator seed 1, device memory 4, 4 cores,
3 GiB cap with no swap, CPU quota 400%. Peak PSS is summed over all Chrome processes; the cgroup
peak is what the cap charges (3,072 MiB = the cap). Untimed; the seconds only place the kill.

| file | GL | runs | outcome | peak PSS MiB | cgroup peak MiB | where it ended |
|---|---|---:|---|---:|---:|---|
| tfs-100 (100 MB, 4.06 M tris) | swiftshader | 1 | loaded | 2,143 | 1,976 | interactive after ~5 min |
| tfs-150 (150 MB, 6.10 M tris) | swiftshader | 1 | timeout | 2,537 | 2,427 | all geometry streamed, never interactive in 8 min |
| tfs-225 (225 MB, 9.15 M tris) | swiftshader | 1 | timeout | 3,219 | 3,029 | all geometry streamed at ~78 s, never interactive in 8 min |
| **tfs-300** (300 MB, 12.19 M tris) | swiftshader | 3 | **killed 3/3** | 3,202–3,271 | 3,072 | OOM kill at ~36 s, 9.0 M tris streamed |
| tfs-225 | NVIDIA Vulkan, headed Xvfb | 3 | loaded 3/3 | 3,086–3,116 | 2,938–2,987 | interactive at ~12 s |
| **tfs-300** | NVIDIA Vulkan, headed Xvfb | 3 | **killed 3/3** | 3,313–3,320 | 3,072 | OOM kill at ~10 s, 7.9 M tris streamed |

Every `killed` row is a tab death: each of those six runs ended with Playwright's "Target
crashed" (the renderer died) at the OOM kill. They ran before the probe recorded the killed
process type, so the renderer evidence is that message.

The minimal reproducer is the same on both backends: tfs-300 at device memory 4 / 3 GiB. Under
swiftshader the GPU buffers count against the cap, but rendering is slow enough that geometry
streams more slowly, so the peak is not lower than on hardware. A 150-225 MB file under
swiftshader survives its peak but takes longer than the 8 minute limit to render the
scene, so treat it as a `timeout`, not a pass. These numbers are not comparable with earlier
campaign runs that put the driver process inside the cap as well: there tfs-225 was killed on
hardware, here it loads with about 90 MiB to spare.

CI: `.github/workflows/oom-load-probe.yml`, nightly and `workflow_dispatch`, not a PR gate (a
viewer build plus two browser runs). It starts the runner user's systemd manager with
`loginctl enable-linger` so `systemd-run --user` works on a hosted runner, then pins each case's
outcome: dense 300 MB at a reported 4 GB / 3 GiB is `refused`, and dense 1100 MB at a reported
8 GB / 6 GiB (with `--query perf.unbounded=0` so it exercises the full-edit admission dialog now
that `>= 500 MiB` defaults to bounded local streaming) is `awaiting-decision`. If the hosted runner does not delegate the memory controller
to the user manager, the probe's preflight exits 2 and the lane is red, never skipped. First
hosted run (ubuntu-latest, 2026-11-19, run 44519558141): the user manager delegated
`cpu memory pids`; 300 MB at 4 GB was `refused` before open after five source reads (the 4 KiB
header, then four 256 KiB sample windows; no OOM kill), and 1100 MB at 8 GB was
`awaiting-decision` after the 4 KiB header.

## Gaussian capture memory ownership (#9018, #10401)

**Accepted: the M5 memory budgets (peak 3x, retained 2x the file size) are met only by three changes together.** The dropped file is the only full copy of the splats, streamed in bounded slices. The CPU keeps just the depth-sort and clip columns. Higher-order SH is stored as float16 on the GPU. Measured on Pop with the round-6 harness unchanged; numbers are in the PR.
- **Removing the CPU copy alone was not enough.** The viewer baseline, render targets and float32 GPU splats already exceed the retained budget. Float16 SH (with a float32 fallback when a coefficient would overflow) is the remaining lever. It changes pixels within a small envelope, and the maintainer approved that trade on 2026-11-15.
- **The decode worker must not read the file whole.** It held the file bytes plus a materialized table, invisible to the page-heap metric. It now range-reads chunks through upstream's lazy reader. Measure memory across all isolates (page and workers) as well as the page heap. Otherwise moving work into a worker can fake a pass.
- **The retained budget is sampled before GC.** Per-slice garbage counted against it until the decoded buffers were recycled back to the worker, normalization was done in place and staging was kept small.
- **The trade:** placement edits, device-loss recovery and SH-layout changes re-read the source instead of reusing a CPU copy. A validating summary pass precedes streaming. It runs in parallel helper workers owned by the decode worker, so the first visible frame did not regress.

## Streaming native `.ifclite` writer (#9584 slice 3, `ifc-build-cache`)

**Accepted: streaming lowers peak RSS on Holter.** The admitted Pop run compared the release builds at `ee77162e0` and `48a4873a0` over five interleaved rounds at eight threads. All three writers produced byte-identical caches on all three fixtures. Streaming lowered Holter's peak by 35.8% versus the base and 29.2% versus the branch's in-memory writer. O-S1 and AC20-FZK-Haus stayed within measurement noise. [Paired run and provenance](https://github.com/LTplus-AG/ifc-lite/pull/10361#issuecomment-7042221543)

The shared-host measurements below are diagnostic.
- The base below is slice 2 before the rebase (`5093d52f3`), not the merge base `ee77162e0`; the fleet run measures against the latter.
- Byte identity: base (slice 2, `5093d52f3`) in-memory, branch in-memory and branch streamed caches compared with `cmp` on every model below: all identical. Tests: `rust/cache/tests/streamed_matches_in_memory.rs`, `src/stream_tests.rs` (1-, 7- and 1024-job batches).
- Peak RSS (`/usr/bin/time -l`, MiB, mean of 2 runs, release, Apple M2 Pro 10-core 16 GB, macOS 26.5.2, shared host with load 4-6). Floor is `examples/pipeline_floor.rs` (the same geometry pass, meshes dropped, nothing written); "data model" is `ifc-build-cache --no-geometry`; the open chunks can hold up to 8 MiB plus one mesh per cell, and "open" is their measured peak:

| Model (source MB) | Meshes | Cells / open | Floor | Data model | Base in-memory | Branch in-memory | Streamed |
|---|---:|---:|---:|---:|---:|---:|---:|
| AC20-FZK-Haus (2.5) | 285 | 5 / 1 | 20 | 14 | 27 | 27 | 28 |
| ISSUE_129 (12) | 1,402 | 21 / 6 | 106 | 84 | 158 | 153 | 159 |
| dental_clinic (13) | 5,927 | 16 / 14 | 87 | 120 | 177 | 174 | 170 |
| FM_ARC_DigitalHub (14) | 4,058 | 17 / 19 | 100 | 77 | 134 | 150 | 149 |
| 01_BIMcollab_Example_ARC (18) | 7,846 | 10 / 12 | 106 | 93 | 167 | 163 | 162 |
| advanced_model (35) | 11,472 | 9 / 35 | 165 | 230 | 463 | 475 | 401 |
| schependomlaan (49) | 6,062 | 6 / 8 | 128 | 245 | 322 | 246 | 242 |
| ISSUE_068 (56) | 16,777 | 17 / 36 | 277 | 377 | 646 | 628 | 505 |
| Holter_Tower_10 (177) | 110,633 | 43 / 107 | 557 | 907 | 1,492 | 1,470 | 1,098 |

- The streamed peak stays at or about the data-model peak plus the pipeline floor (under their sum on eight models, a few MiB over on advanced_model), so the writer adds no mesh-proportional memory beyond its open chunks; on the larger models it sits well under the in-memory one; the gap is the retained mesh set and grows with it. Streamed peak is not flat in model size: the data model (entity index, strings, relationship tables) and the pipeline's own floor both grow with the source, and on Holter the data-model phase alone is the larger part. Wall time moved within the host's noise; no timing claim.
- Tried and dropped: running the geometry pass before the data model. It did not lower the peak (one Holter run read slightly higher), because the allocator keeps the first phase's pages for the second.

Lesson: streaming removes the retained mesh set, while the data model and the geometry pipeline's own working set still contribute to peak RSS. Source file size alone does not predict the saving. Further reductions depend on which phase sets the peak on the model being measured.

## Reopen interactive mark with a geometry-restore gate (#10218, merged)

**Accepted: a reopened model counts as interactive when its stored scene is shown and metadata is published, while geometry-dependent input waits for geometry restore.**
- Picking, hover highlight, measure/snap, command placement and section caps stay held until geometry restore finishes. User decisions on 2026-11-14: use the earlier mark with gating; ignore input during the hold and show a progress cursor after one frame. The click queue and replay were removed after three review rounds found 17 bugs in them. Cold loads are unchanged.
- Capped timed A/B on Pop, shared drain, 2026-11-14 15:47-16:02, Holter; main `f64111d981` vs #10218 `d7a4380f94` (timed commit), 5 rounds, own A/A in the same admission, 0 flagged samples:

| Holter cell | Main -> #10218 | Change / 2x A/A floor |
|---|---:|---:|
| First reopen, new mark | 1,252 -> 856 ms | +31.6%, 7.4% |
| Snapshot reopen, new mark | 1,249 -> 810 ms | +35.1%, 3.8% |
| First reopen, old mark | 1,252 -> 1,337 ms | -6.7%, 7.9%, n.s. |
| Snapshot reopen, old mark | 1,249 -> 1,295 ms | -3.7%, 3.7%, n.s. |
| Cold | 3,172 -> 3,248 ms | -2.4%, 4.4%, n.s. |

  Main publishes metadata at load end, so its new mark equals its old mark. Both reopen goals were met: first reopen <= 1,000 ms and snapshot reopen <= 900 ms.
- The Holter hold was 453-501 ms per sample (median about 480), against an estimate of 150-300 ms. The old mark (“everything usable”) is 46-85 ms later than main, a trade accepted by the user. Snapshot-reopen UI quiet was 1,808 -> 1,878 ms (-3.9%), flagged against a 3.2% 2x floor. FZK is under the cache size tier, so its reopens are fresh loads and the gate never engages.

Lesson: Size a gated hold from the real chain, not from stage arithmetic: publishing metadata earlier moved the panel commit in front of the chunk decode, so the hold was ~480 ms instead of the estimated 150-300 ms and the old mark moved later. Input replay during a short hold costs more than it saves: every input path needs its own replay semantics, and three review rounds found 17 bugs before the user chose to ignore held input.

## One store update for an edit of many elements

**Shipped: reviewed changes, IDS corrections, the rename of a selection and semantic projections update the viewer store once, not once per element.**

Each edit ran every store subscriber and copied the undo stack and the active change set, so the cost grew with the square of the number of edits. `editTogether` leaves checks and writes as they are and only holds the history entries until the action ends.

Lessons:

- A first version wrote to the models beside the store actions and committed at the end. An action that threw halfway left edits that no undo knew, and the room code existed twice. Holding one step, the history entry, needed a tenth of the code and none of that.
- Enter the held edits in `finally`: what is written has to be undoable, also after an error.
- In a shared room every edit still updates the store by itself, because it is sent as it is made.
- Holding entries hides them from code that reads history as it goes. Edits grouped by model lost their order in the change set, and a transaction inside a held action did not find its own edits. Letting them nest took two rounds and made new cases each time (a stale review accepted, an undo step that took an outer edit). Nothing nests, so a transaction or a second `editTogether` inside a held action now throws before it writes, and nothing is published before the action ends.
- After the store updates were gone, a profile of the projections showed what was left: every projection read all elements of the model again, in the preview and once more before applying. Nothing is written while a batch is checked, so it reads them once. That was the larger part of the win.

Open: `commitModelChanges` checks all rows again before it writes. That check is now most of its time.

## One store notification for a primary load's reset (#10196, closed)

**Rejected before timing: holding store notifications through the synchronous reset at a primary load's pick saves about 5 ms, not the 25-35 ms the profile suggested.**
- The reset is 32 store writes in one task, 14 of which change nothing. A hold that runs each subscriber once did cut them to one notification per subscriber.
- In a traced Holter reopen, the "store / zustand" share of the pick task fell only 38-41 -> 28-33 ms, and zustand's listener-loop self time 15-16 -> 12-15.
- Untraced, the pick task ended (`file.read` start) at:
  - cold 111/113/114 -> 110/114/121;
  - first reopen 104/105/138 -> 100/102/119;
  - snapshot reopen 110/119/192 -> 98/99/118.
- That is roughly 0-10 ms, below every capped 2x floor (FZK cold 6.6%, about 33 ms), so no timed slot was spent.

Lesson: a profile category matched by stack ("anything with zustand in the stack") counts selector evaluation inside React's render and mount together with notification fan-out. Here the selectors run by the shell's own mount were most of it. Separate the two before sizing a change: count the store writes and their subscriber callbacks (a store-update log), and read the listener loop's self time, not the category total.

## Extension action and audit log at startup (#15259)

**Shipped: `ActionLog.hydrate` and `AuditLog.hydrate` walk back from the newest stored row and stop at the limit.**
Both used to copy, freeze and measure every stored row and then trim the excess one row at a time from the front of a large array, which is quadratic. Stored rows are only removed by a manual clear, so this grew with the age of the profile. The kept rows, their order, the byte size and the next sequence number are unchanged.

**Tried, not shipped: reading only the newest rows from IndexedDB.** It gained much less than the change above, needed a reader of its own with a fallback for unusual keys, and changed what the pattern miner receives at startup (it gets every stored row, not only the kept ones). A reverse `openCursor` row by row was slower than one `getAll()`.

**Lesson:** look at how a capped log trims itself before looking at how it is read.

## After-load jobs wait for the load window (#9915, closed)

**Rejected: gating the after-load queue (snapshot write, overlay parse, source compaction, tier-1 search) on #9855's load window does not move a Holter reopen.**
- Capped timed A/B r43, main 65083544b0 vs #9915 f6533d5f9f (main merged in), 5 rounds. The same admission carried an A/A of main against itself; every sample was inside its cap window and none was flagged.
- Snapshot reopen 1,230 -> 1,221 ms (+0.7%, capped A/A 2x floor 3.3%).
- First reopen 1,279 -> 1,261 (+1.4%, 5.8%).
- Cold 3,287 -> 3,289 (-0.1%, 6.2%), with output identical.
- An earlier uncapped run read +6.8% on the snapshot reopen, against an 8.7% own floor. Under the cap the same cell's A/A floor is 1.7%, so that reading was host noise.
- These are the first capped A/A floors for the reopen cells (Holter, n=5): own floor 2.9% first reopen and 1.7% snapshot reopen, against 3.1% cold.

Lesson: once #9855 holds the store's panel work behind the window, the after-load jobs most likely no longer start before interactive on a reopen. This was not traced on this build. Size a change of start order from a trace of the current main, not from a trace taken before the change it builds on landed. Uncapped floors on Pop (8-25%) cannot decide a 5-10% effect; time such changes capped.

## Reopening a downloaded model (#15259)

Keep the modification date unknown when a download becomes a File. Using
the time of the download discarded the stored model on every repeat open.
Verify the full source before displaying a stored model. The viewer load
harness measured load completion only. Browser worker-pool and first-frame
timings remain unverified.

A matching sample alone can miss a same-length edit, and a later load can
cancel background correction. The streamed index only has samples. Give
each undated File its own folder so another tab can scan a fresh download
while the original remains open.

## Cache-hit chunk decode on the workers (#9925) and lazy relationship maps (#9932, closed)

**Rejected: decoding a cache hit's geometry chunks on the cache workers (#9925) makes the Holter snapshot reopen ~60 ms slower, not faster.**
- The worker decode posted the first chunks from the entry header, so it ran beside the metadata decode, and transferred arena blocks back to main.
- Its chunk stage takes ~197 ms wall against 159 ms for the main-thread decode it replaces, so hydrate starts 73-80 ms later.
- #9932 (lazy relationship node maps) saves a real ~17 ms of cache decode. That cannot clear a 4.6-7.5% floor on a 1.2-1.3 s cell, and it was only timed together with #9925.

Timed A/B on Pop:
- Exclusive admission, 5 interleaved rounds, scoreboard B5 harness with both marks + reopen identity.
- Base main c9dba2ff4c (with #9782, #9855, #9785); branch #9932 142b2049d4 containing #9925 eb0fc26093; slot 40/r41, 2026-11-13.
- 0 Holter samples overlapped a watchdog pass or ran under load. Output identity matched on every reopen.

| fixture | cell | base -> branch | 2x floor | verdict |
|---|---|---|---:|---|
| Holter | first reopen interactive | 1,260 -> 1,328 (-5.4%) | 7.5% | n.s. |
| Holter | snapshot reopen interactive | 1,219 -> 1,282 (-5.2%) | 4.6% | regression |
| Holter | UI quiet, both reopens | 1,817 -> 1,874 / 1,773 -> 1,830 | 2.7% / 1.4% | regression |
| Holter | cold interactive | 3,300 -> 3,381 | 5.5% | n.s. |
| BWK | reopens interactive | 1,192 -> 1,181 / 1,205 -> 1,182 | 6.2% / 3.5% | n.s. |
| BWK | snapshot reopen first geometry | 562 -> 575 | 2.1% | regression |

Spans (medians):
- `cache.chunkDecode` 700 +159 -> 674 +194 (first reopen); 661 +158 -> 653 +200 (snapshot reopen).
- `scene.snapshotHydrate` starts 910 -> 983 and 877 -> 957.
- `cache.decode` 92 -> 75 and 94 -> 77 (#9932).
- Both marks equal; 0/5 post-finalize stalls.
- The slot's memory unit did not run: the watchdog alignment left 1,143 s of the 1,265 it needed. No peak-memory reading exists for this pair on today's main. (On the earlier main, the decode's arena part landed in #9785, whose own memory pass is in its PR.)

The untraced sizing expected −95..−130 ms. It assumed the worker decode overlapped the metadata decode, so that main would find the chunks ready. On today's main the metadata decode is done before most chunks are back, and the main thread was otherwise idle in that window. So the move saved no critical-path time and added worker scheduling, a transfer and a re-link per chunk, with `min(4, cores − 2)` workers sharing the CPU with the browser.

**Lesson:** moving work to another thread pays only if something on the critical path was waiting for that thread's time. Check from untraced spans that the main thread is busy, not idle, in the window before moving work out of it. Size the overlap from the same main the PR will be timed against.

## Read-only CLI commands load only what they read

**Shipped: `info`, `props`, `query`, `stats`, `validate` and `ask` no longer load the authoring, export, geometry, rules and registry packages.**

On a small file most of a command's time was loading modules, not reading the model. Four static imports pulled nearly every package into each command:

1. The CLI loader and the model reader imported the SDK, the headless backend, the streaming viewer and the OCI client. They now load where they are used.
2. The query commands built the full SDK context to ask read-only questions. `@ifc-lite/sdk/headless/read` offers the same query code without the rest.
3. `validate` imported the authoring package for one structural check. It now loads only for a model that has structural curve members.
4. `@ifc-lite/ifcx` read one string constant from `@ifc-lite/mutations`, so the parser loaded that whole package. The constant now lives in `@ifc-lite/data`.

Lessons:

- A dynamic `import()` per command saves nothing while the command's own loader or a package's index file statically imports its siblings.
- Look for leaf constants and small helpers that sit next to heavy imports. One string can pull in a package.
- Guard this with a test that lists the loaded modules. It needs no clock.
- `export` was left alone, and `schedule` with it, which imports from it: #15285 already restructures it.

## Snapshot read during renderer start-up and cache key from file slices (#9826, #9827, closed)

**Rejected: reading the stored scene while the renderer starts (#9826) and
keying the cache lookup from Blob slices, so it runs during the file read (W1,
#9827), do not move reopen interactive time on the goal file and cost Holter
and advanced_model cold loads about 100-350 ms.** The one real gain in the pair, BWK's
first frame 50-80 ms sooner, came mostly from the yielding read that was split
out and landed as #9914.

Untimed, quiet-gated medians on Pop (n=5, it3; the arm also held the yielding
read), base -> pair:

| fixture | cold interactive | reopen first frame (w1 / w2) | reopen interactive (w1 / w2) |
|---|---|---|---|
| Holter | 4,611 -> 4,962 (4,871 without a watchdog-overlapped rep) | 522 -> 522 / 513 -> 486 | 1,833 -> 1,876 / 1,829 -> 1,794 |
| advanced_model | 1,818 -> 1,924 | 435 -> 405 / 404 -> 374 | 868 -> 847 / 848 -> 830 |
| BWK | 3,868 -> 3,873 | 619 -> 542 / 602 -> 551 | 1,595 -> 1,600 / 1,571 -> 1,587 |
| FZK (below the cache tier) | 593 -> 590 | | |

On a Holter cold miss the stream ends later and finalize -> interactive grows
(1,144 -> 1,359 ms medians). Traced cold (CDP; absolute times inflated):
Holter geometry stream end 2,529-2,852 ms on base vs 3,673 ms with the pair,
and 2,547 / 2,559 ms with #9826 alone; interactive 4,899-5,481 vs 5,775 and
4,928 / 4,948. So #9827 carries the cold cost, although on a miss it adds only
a sliced fingerprint and one IndexedDB get alongside the read; the mechanism
was not attributed further. #9826 alone looked cold-neutral on two traced
samples, but its reopen gain was never measured alone and would have needed
another slot. The output was identical in all tested cases: 24/24 reopen verdicts
matched, and the altered-snapshot control caught 24/24.
**Lesson:** the pre-pixel window on a Holter reopen is about 500 ms, and
after the renderer and read reordering most of it is device and pipeline
start-up, not cache work. Moving cache work earlier gives first-frame gains
that interactive time does not show, and every change on the shared pick path
must be checked on cold misses.

## Filters that read only the sets they name (#15259)

**Shipped.** A property or quantity rule names a set, but the filter evaluator
decoded every set of every element. It now reads the set names first and
decodes only what a rule of the run can match (`asked-set-reads.ts` in
`@ifc-lite/rules`, over `createSourceSetReader`). The rules that ask for absence
gain as well: they too are decided by the rows of the named set alone.

Lessons:

- A gate on `store.getProperties` being the parser's own reader shuts out every
  model that comes from the parse worker or the cache, so a gain measured on a
  directly parsed store would not have reached the viewer. The evaluator reads
  the file whatever is on the store, so its reader does as well.
- **Rejected: the file reader for a mutation view without edits.** Such a view is
  not the same as no view. It can have another reader or an element that stands
  for another, it reads a repeated relationship record in its own way, and it has
  limits of its own. Instead the view itself takes the name test: it finds the
  sets as before and only passes over the members of those with another current
  name. The viewer makes a view when an element is selected, so without this the
  gain ends at the first click.
- The first filter through a view costs several times a repeated one, because the
  view keeps each decoded record until the next edit. Measure both.
- Quantities through a view are still all read. The view refuses an element whose
  quantity sets are unreadable or too many, which takes reading them.
- **Rejected: a reader that remembers decoded sets across elements, for filters.**
  Unbounded it held hundreds of MB for a small file with long values. Bounded and
  cleared as a whole, it made SDK queries over cyclically shared sets several
  times slower. Filters never kept anything, and they gain as much without it.
  SDK queries keep their unbounded cache. A benchmark that visits the elements in
  the order of the relationship map does not show the cyclic case.
- A look at the name alone comes on top of the full read where a set is asked for.
  Without a cache that made a filter slower than before on a model where every
  set is asked for. Testing the name on the decoded record instead gave away half
  the gain where most sets are passed over. The reader does the first or the
  second by what the last sets needed.
- A `WeakMap` entry for each element costs more than the work it saves. The
  sets of a type are cached by their list, and an element without a type brings
  a new empty list each time.

## Renderer device requested at the file pick (#9825, closed)

**Rejected: asking for the renderer's WebGPU device at the file pick, before
the interface reset, buys 19-35 ms of first frame on a Holter reopen and costs
cold loads 30-190 ms of interactive time.** The pre-pixel lane's itemisation
found the reopen waiting about 0.33 s for the renderer, so the device request
moved to the pick (the renderer's setup held until the load knew its path).
Once setup waited for the cache decision, the reopen gain shrank to the first
frame only. Interactive time on reopens did not move: Holter 1,833 -> 1,800
and 1,829 -> 1,849 ms; advanced_model 868 -> 811 and 848 -> 797 ms.

Cold interactive, untimed quiet-gated medians on Pop, base -> branch (n=5, it3,
main 3ad8eae12e + the lane's base): FZK 593 -> 640 ms (branch median outside
base max 623), advanced_model 1,818 -> 1,967, Holter 4,611 -> 4,739, BWK
3,868 -> 4,057. A CDP-traced ABBA pair confirms it on Holter cold: geometry
stream end 2,529-2,852 ms on base (one outlier at 4,028) vs 3,131 and 3,666
with the change, and interactive 4,899-5,481 (6,412) vs 5,644 and 5,854
(traced, so absolute times are inflated).
The cost appears although renderer setup starts later than on base for Holter
and BWK (317-461 vs 236-387 ms), so it is not setup contention alone. The
device's own start-up overlapping the parser and geometry workers' start is the
remaining suspect; it was not attributed further.
**Lesson:** a pre-pixel lever must be judged on cold loads too: work moved to
the pick runs on every load, and the cold path has no idle main thread to hide
it. A device request that only pays on a hit has to wait for the cache answer,
and then most of the gain is gone.

## Immediate entity-index hand-off on large cold loads (#9823, draft)

**Rejected: handing the pre-pass's entity index to the parser as soon as it
exists, instead of deferring it for sources of 32 MB and up, gains nothing and
costs peak memory.** Rescheduling metadata work on a saturated main thread only
moves it. Timed A/B on Pop (exclusive, base 000532b2cc = main 12fd328582 +
#9684 + #9747, branch 84bd81e4c7, 5 rounds, memory pass, job a8faf2a6):

| fixture / lane | interactive, base -> branch | verdict |
|---|---|---|
| Holter cold | 3,865 -> 3,820 ms | no significant difference |
| BWK cold | 3,416 -> 3,387 ms | no significant difference |
| advanced_model cold | 1,514 -> 1,544 ms | no significant difference |
| FZK cold | 587 -> 568 ms | no significant difference |
| reopens (warm1, warm), all four | | no significant difference |
| Holter cold peak memory | 3,761 -> 3,959 MiB (+5.3%, 2x floor 3.9%) | regression |

Mechanism, Holter cold medians: the parser finishes 577 ms earlier
(`parser.complete` 3,285 -> 2,708) and the upload drain shrinks by 554 ms
(1,052 -> 498), because the store publication no longer lands in it. But stream
completion moves 420 ms later (2,519 -> 2,939): the publication's main-thread
work (hydration, store commit, panel renders) now runs during streaming,
which is main-thread bound too. Net zero, plus the parser/geometry allocation
overlap the deferral was added to avoid (#3921). BWK has the same shape.
**Lesson:** on a saturated main thread, metadata work moves the end of a load
only when it is removed, not when it is rescheduled. Coalescing store
publications (#9830) and deferring whole-model UI derivations to settle (#9855)
remove it; re-test an earlier hand-off only on top of those. A foreign `rustc`
ran during the slot (12 of 120 samples under load, one round per fixture); those
cells carry no formal verdict, and the memory regression holds on the clean
rows alone (median 3,761 vs ~3,986 MiB).

## Warm viewer shell at boot idle (#9750, closed)

**Rejected: creating the renderer and mounting the viewer shell before the
first file gains nothing on the goal lanes and costs every visitor GPU
memory.** #9750 mounted the viewer shell inert under the start screen and
created the WebGPU device and pipelines at boot idle, so an open would not
wait for `new Renderer` or pay the shell mount. Timed A/B on Pop (exclusive,
default quiet arm, main d45ace6b65 vs 88225664de, 5 rounds, job 35cda499):

| fixture / lane | interactive, main -> branch | verdict |
|---|---|---|
| FZK cold | +5.5% | no significant difference |
| Holter cold | -0.1% | no significant difference |
| Holter first reopen | +4.9% | no significant difference |
| Holter snapshot reopen | -0.3% | no significant difference |
| advanced_model first reopen | +19.8% (first geometry +49%) | gain (not a goal lane) |

Boot, same run: idle GPU 129 -> 294 MiB (+165), idle JS+DOM agent memory
77 -> 90 MiB (+13), peak boot PSS 659 -> 696 MiB (+37); time to interactive
unchanged. Control with WebGL denied on both sides (no welcome mark, so no
shared ANGLE-Vulkan driver warm-up; job 50bea912, n = 5): FZK cold 582 ->
559 ms and Holter cold 5,389 -> 5,316 ms, both no significant difference;
idle GPU 122 -> 261 MiB (+139). The confound described under the load
scoreboard does not explain the missing gain.

Lessons:
- **On a 2.5 MB file the renderer is not on the critical path.** The open
  creates the device and pipelines while the parser and geometry worker run;
  the open waits on the worker result, not on the device. Taking the device
  out of the open removes work that was already overlapped.
- **A warm second load in the same tab is not a proxy for a pre-warmed
  first load.** It is faster mostly because of tiered wasm in already-used
  workers and warm caches along the whole path, not because the shell and
  renderer exist.
- Pre-creating GPU state has a fixed per-visitor cost (~140-165 MiB idle VRAM
  here) that people who never open a file pay. Any boot pre-warm needs a
  goal-lane gain larger than its floor before that cost is acceptable.

## Cold finalize assembles streamed batches from their fragments (#9684)

**Shipped: browser-cold gain on the finalize-bound models.** Every streamed flat mesh was merged,
lattice-checked (#9068), quantized and uploaded twice: once as a streaming fragment and again when
`finalizeStreaming` rebuilt its bucket. Yet the fragments of one bucket hold exactly that bucket's meshes, in
the same order and frame. Finalize now copies the fragments' vertex buffers into the final batch on the GPU
(`copyBufferToBuffer`) and rebases only the indices. Fragments share one lattice origin per bucket, which
decodes to the same exact 2^-10 positions. The stream keeps one f32 topology verdict per (mesh, frame); each
mesh had been scanned four times per load. The regroup keeps buckets no colour change touched. Buckets that cannot be proven
identical take the old rebuild, and the `render.finalize.rebuilt.*` counters name the reason.

Timed A/B (exclusive, 5 rounds, A/A floors; the branch side also carried #9685, which measured as no
change, below): browser-cold Holter +6.8% and BWK +8.6% PASS. `scene.finalize`
went from 651 to 433 ms on Holter and from 1,584 to 1,239 ms on BWK. No regression in any lane or metric, peak
memory included. Output was identical in every sample, the settled frames stayed within main's own run-to-run
pixel spread, and the GPU e2e specs gave the same result on both sides.

Lessons:

- **Diagnose the main thread from the real mesh stream, not a loaded-host trace.** Browser traces at host load
  23-37 were 8× inflated. A dump of the real meshes, replayed through the real `Scene` with a counting GPU stub,
  gives load-independent attribution per function, plus a decoded-batch identity oracle against a verbatim
  copy of main's renderer.
- **A frame chosen before the shared frame exists makes its fragments useless.** Buckets created in a stream's
  first append took their first mesh's centre as frame, while finalize rebuilt them in the model's shared
  frame anyway. Fragments now draw in the shared frame once it exists.
- **Any in-place edit can stale a fragment's bytes.** A same-key recolour still changes the colour salt in the
  entity lane, and translate/rotate move positions in place. Two tests failed on the first head before runs
  recorded salts and dropped on position edits.
- **First reopen does not move.** A cache hit caps fragments at first paint, so its buckets have nothing to
  assemble from; W2 (snapshot at the end of the cold load) is that lane's lever. UI quiet is still bound by
  the post-stream drain (fragment building for the backlog), which this does not remove. Next lever: C5, the
  workers emitting final-layout quantized records.
- **Device recovery must drop the stream's records too.** A loss discards the fragments; records kept for
  assembly otherwise retain their CPU geometry past `releaseGeometryData` (adversarial review: 38 records,
  1.79 MB on FZK). Recovery and release now clear them, and a finalize after a loss rebuilds from CPU.
- **What still falls back.** Buckets whose fragments are f32, mostly thin members that fail the #9068 collapse
  check (skolebygg: 105 of 426). They would need a per-entity collapse verdict carried with each fragment.

## Run-scoped rule-engine applicability and entity read cache (#15259)

**Shipped win, identical validation output.** Above a small rule-count threshold
when at least one applicability block repeats (and no target model carries a
live `mutationView`), `runRuleSet` keeps a single-run cache of repeated
applicability results (skipping host-callback and non-serializable blocks,
replaying exact progress events, and yielding on multi-chunk hits so timer
cancellation stays responsive) and per-entity on-demand reads (merged property
sets, type-level quantities, attributes, materials, and classifications), keyed
per `IfcDataStore` and discarded when the run ends. Type property sets and own
quantities were dropped after ablation showed no net gain. Failed reads are
never stored, so repeated failing rules report the same errors. Property sets are
the largest reads and grow with the model, so the run keeps at most a
fixed number of properties and list entries and reads the rest per rule, as before.

Lesson: caching extracted per-entity object graphs unconditionally slows down
small or non-overlapping rule sets through extra old-space GC promotion;
requiring both a small rule-count threshold and at least one repeated
applicability block keeps non-overlapping runs on the exact uncached path while
capturing the full speedup on repeated packs without a separate planner.

## LOD1 cell table on typed arrays (#9685)

**Dead end: no gain over `Map`.** `simplifyIndicesByClustering` keys occupied cells by a 53-bit number
(entity lane × 2^21 + packed cell). Replacing the `Map` with an open-addressing typed table looked like 60%
less LOD time, but that came from whole-finalize CPU profiles taken under different host load. Isolated on
the real merged bucket data of Holter, BWK and skolebygg (old vs new interleaved, 7 reps, identical
outputs), the two are equal within spread (Holter 86 vs 81 ms, BWK 172 vs 176). The table also added a
hash-flooding surface: its hash was invertible and its probing unbounded, so 16,386 crafted valid vertices
cost 268.5 M probes (adversarial review). A bounded version, with a probe budget and an exact-Map fallback,
was correct and identical but still no faster. Withdrawn.

Lessons: compare a function against itself on identical inputs in one process before crediting it from
profiles of different runs. V8's numeric-key `Map` is not the bottleneck it looks like in a sampling profile.
Any hash table keyed by model data needs a work bound, not just a good hash.

## Deferred viewer cache encoding (NEW-5, #9622)

**Rejected: a short idle timeout does not establish scene readiness.** The
scheduler probe starts encoding during a saturated post-load task sequence,
while the original real-load attribution places cache work before scene
finalisation. Moving the same synchronous table serializers to that timer
preserves the long task and can charge it to the next file open instead.
Deep-cloning the captured mesh graph adds synchronous copies and a second
geometry lifetime inside the window this change was meant to shorten.

The attempted viewer-only implementation was withdrawn; no load-time win or
scoreboard acceptance is claimed. Reconsider only with an actual interactive
readiness signal followed by idle admission, yielding table/geometry encoding,
and cheap generation checks that discard writes after edits or supersession.
A new file must cancel pending work rather than synchronously encode the old
model. Hidden/pagehide handling must respect the same validity check; an
optional cache entry is preferable to persisting geometry from a later edit.
These are cross-layer scheduling and serializer contracts, beyond a small
write-site timing change. Preserve byte-format compatibility and measure the
whole load plus first interaction before accepting a replacement.

## Cold-load scene snapshot (W2, reopen lane, #9728)

**Shipped (pending merge): the first reopen adopts the stored scene.** Until
W2 only a streamed cache hit captured the finished-scene snapshot. The first
reopen after a cold load therefore streamed the hit, rebuilt every batch in
finalize and wrote the snapshot, so only the second reopen drew from it. Now
the primary cold load arms the same finalize capture. The capture is frozen at
the swap: no batch keeps the merged arrays it holds, so nothing is cloned and
later edits cannot change it. Its encode and IndexedDB write are deferred until
the store reports the load interactive and the page is idle, run in 4 MiB
slices, and are dropped on a new file. Timed A/B (exclusive, 7 fixtures, 5
rounds): first-reopen interactive gains of 18-39% on all six cached fixtures
(Holter 3.67 -> 2.44 s, BWK 2.93 -> 1.94 s). The first reopen is now as fast
as the snapshot reopen. Cold, native and snapshot-reopen lanes show no
significant difference, and per-element output is identical. The capture costs
about 9 ms at the swap on Holter.
Confirmation A/B on the review-fix head (89611a3c45 vs main 5187254915, the
#9740 scoreboard from main, exclusive, 5 rounds; job c1b26815): first-reopen
interactive ISSUE_129 1.07 -> 0.87 s (+18.5%) and Holter 3.70 -> 2.40 s
(+35.1%) PASS. BWK 2.84 -> 1.96 s (+31.1%) is inconclusive only by sample count:
the A/B timeout cut its fifth round. Cold and snapshot-reopen lanes show no
significant difference. First-reopen peak memory falls (Holter 2.78 -> 2.10
GiB) because the reopen no longer merges the stream. The scoreboard reports
cached reopens as UNVERIFIABLE (no element hashes). Output was checked
separately on a real GPU: per-mesh identity is equal across cold and both
reopens, and the reopen-vs-cold pixel difference is 0 on three fixtures. On
Holter the difference is the IfcGrid overlay, which arrives after interactive.

Lessons:
- **Hydration matches pieces by ordinal, and the cache does not keep arrival
  order.** `groupMeshesIntoChunks` stores meshes in spatial chunks, and a
  reopen decodes and hydrates them in that order. A snapshot captured from a
  cold stream (arrival order) was refused on every reopen, which re-uploaded
  every batch and cleared the snapshot. It still looked like a win in untimed
  runs, because adoption itself happened. W2 remaps the ordinals at write time
  (`captureNextFinalize` reports each piece's source mesh;
  `CacheWriteOptions.onGeometryOrder`; `reorderSnapshotPieces`). Check that
  the snapshot is still in the entry after a reopen, not just that the reopen
  adopted it.
- A cold-written snapshot is not byte-identical to one a first reopen writes,
  because the merge order differs. Accept it on per-element output identity
  and on hydration succeeding, not on a byte comparison.
- What made deferral work here, unlike #9622: a real readiness signal (store
  not loading or streaming) followed by idle, a sliced encode of data frozen
  at the swap rather than a later deep clone, and cancellation on supersession.

## Load scoreboard (`load-scoreboard.mjs`) (#9607)

One table for IFC load time, used to accept or reject load optimisations.
Per fixture and lane it reports time to first geometry, time to fully
interactive, UI-quiet time, peak memory, per-stage shares, median and
min-max, output identity, and a base-vs-branch verdict. It drives existing
tools and compiles nothing:

| lane | sample | interactive | peak memory |
|---|---|---|---|
| `native-cold` | fresh `perf_probe --cold --iters 1 --fingerprint` process | file read + whole `process_geometry` (incl. trailing metadata) | process max RSS (`/usr/bin/time`) |
| `browser-cold` | fresh Chrome, empty profile, first open (over `IFC_GPU_CDP_URL`: a fresh context in a running Chrome, not fully cold; see "IFCX load probe") | see below | separate memory pass: peak sampled PSS sum of the profile's Chrome processes (skipped over CDP) |
| `browser-warm1` | same browser, first reopen: adopts the snapshot the cold load wrote (W2, #9728; before it, streamed the hit and wrote the snapshot) | see below | as cold |
| `browser-warm` | same browser, last of `warmOpens` (default 2) reopens: adopts the scene snapshot | see below | as cold |
| `browser-cold-early` (#9740) | fresh Chrome, file picked at the first paint after the file input exists (no quiet arming) | as cold, but timed from the pick: the boot-delayed input dispatch counts | not sampled |
| `boot` (#9740) | fresh Chrome, no file, once per round and side | boot time-to-interactive: end of the last long task before 1 s without one | idle 5 s after navigation: PSS, JS heaps, WebAssembly heaps, GPU |

Native warm has no cache outside `apps/server`, so there is no native warm
lane. Native is a batch call with no streamed-geometry event, so it has no
first-geometry time. Below 10 MB and above 400 MB the viewer caches nothing,
so the warm lanes there are uncached reopens (the snapshot wait is skipped).
Each row states the expected tier and the observed load path. A reopen whose
cache write did not settle, or whose expected scene snapshot was not written
within 60 s, would time a different path. It is recorded as a failed sample
with that reason, kept in the data and left out of medians and verdicts;
`scenoptic-bench.mjs` applies the same rule (`prepareWarmOpen`).
Before the first reopen the harness waits until the stored cache entry stops
changing, so a scene snapshot captured at the end of the cold load cannot race
it. The reopen keeps its lane; the report counts how many samples adopted a
snapshot and whether one was stored before the first reopen (#9740).
`performance.measureUserAgentSpecificMemory()` does not count WebAssembly
memory: a 64 MiB `WebAssembly.Memory` moved it by 0.3 MiB on Pop. The `boot`
lane therefore sums every live `WebAssembly.Memory` in the page and each
worker through CDP `Runtime.queryObjects` (+64.0 MiB measured for the same
allocations), counting a shared memory once.

Browser timing (`viewer-load-probe.mjs`, `viewer-load-boot.mjs`; readiness is
shared with `scenoptic-bench.mjs`):

- **Clock.** Each open is armed only once the shell has run no long task for
  1 s (boot-tail work such as the welcome WebGL scene otherwise queues the
  input event by 1-3 s). Times run from the file input's `change` event; the
  delay from arming to it is reported, and samples over 100 ms are flagged.
- **Interactive** = geometry streamed, the GPU queue drained and the scene
  finalized; metadata ready (`parser.complete` or `cache.storeReady`); and
  the first frame after the store left its loading state with every model
  complete. The publish of the populated store (+ next frame) is reported
  beside it, and **UI quiet** = the end of the last main-thread long task
  before 500 ms without one, so UI work deferred past the settle event stays
  visible. First geometry is `geometry.firstVisible`.
- **Overhead control.** Timed opens run `?perfTrace=1` for spans, with the
  page's perf counters pre-installed disabled (`Symbol.for('ifc-lite.perf-counters')`),
  which removes the main-thread worker-message byte walk (about 0.5 s on a
  Holter cold load). Workers still count their own sends. Peak memory comes
  from a second, untimed-for-the-verdict pass with the 250 ms PSS sampler,
  which cost about 12% when it ran inside the timed opens.
- **Output identity** is the per-element Rust geometry hash (#924, taken before
  flat/instanced routing) over flat meshes plus `instancedGeometryHashes`.
  Batch-local instancing moves elements between flat meshes and IFNS shards
  with the batch partition, so flat mesh/triangle counts are not an identity.
  Cache hits carry no hashes: a warm open inherits its cold load's identity
  only when it restored that load's flat output exactly. A comparison without
  hashes is reported unverifiable. The report lists differing element ids.
- **Stages** are the union of each `?perfTrace=1` span name's intervals over
  the interactive time, milestones excluded, umbrella spans marked `*`, and the
  uncovered remainder as `(no span)`. Concurrent stages overlap. Native stages
  come from `perf_probe` and sum to the full load.
- **Host.** Before each sample the runner waits up to 20 s for CPU pressure
  (`/proc/pressure/cpu` avg10) below 5 and flags the sample when the host
  stays busy or build processes run. Each browser sample records the WebGPU
  adapter, GPU health (`tests/benchmark/gpu-health.ts`), crashes and page
  errors. Failed samples stay in the data.
- **WebGL backend (host-specific boot cost).** `CHROME_ARGS` force WebGL
  onto ANGLE's Vulkan backend (`--use-angle=vulkan`, `DefaultANGLEVulkan`).
  On this host the start screen's 3D mark then costs **2-3 s of main-thread
  time right after first paint**, and default macOS Chrome does not pay it
  (#9766). A traced FZK boot on main d45ace6b65 splits it into two parts.
  The first is a 1,258 ms context-creation task, with 1,144 ms in synchronous
  GL waits while the GPU process main thread was busy for 1,194 ms. The second
  is a 790 ms first draw, with 761 ms in shader and program status waits.
  The same boot elsewhere, n = 5, measured as the main-thread block a file
  picked at first paint queues behind:

  | host | WebGL backend | pick at first paint -> load start |
  |---|---|---|
  | Pop, scoreboard flags (FZK / Holter / advanced) | ANGLE-Vulkan, NVIDIA | 3,293 / 2,704 / 2,827 ms |
  | Pop, `--use-angle=gl` | Mesa llvmpipe (Xvfb has no NVIDIA GL) | 2,171 ms |
  | macOS, Chrome default flags, Apple M5 Pro | ANGLE-Metal | 0 (all GL waits in the boot: 41 ms) |
  | Windows, Chrome default flags, RTX 5070 Ti | ANGLE-D3D11 | 119-155 ms |

  The default (quiet) arm waits this block out, so open lanes are
  unaffected. It inflates the `boot` lane and sits inside every first-paint
  lane (`*-early`, `browser-cold-early`). A first-paint or boot gain that
  comes from the welcome mark is mostly host-specific: label it so, or
  confirm it off this host. On Pop the default WebGL backend cannot be
  measured: `--use-angle=gl` on Xvfb falls back to software GL.
- **The quiet arm can fire right after a long block.** Timed check on main
  d45ace6b65, default arm, browser-cold, FZK / Holter / BWK, n = 5 each
  (job 48cfe173). In 9 of 15 samples the file was picked only 17-35 ms after
  the start screen's 1.5-1.7 s WebGL block ended, instead of a full quiet
  second later. The other 6 waited 1,038-1,082 ms, as intended.
  - Likely cause: `waitShellQuiet` arms when `now - lastLongTaskEnd >= 1000`,
    but the PerformanceObserver delivers `longtask` entries asynchronously. A
    poll queued during the block runs as soon as it ends, before the block's
    entries arrive, and measures from the long task before it.
  - Effect: the pick never landed inside the block, but it lands on the
    boot's tail, which adds noise to the cold lanes on this host.
  - Possible fix: treat a late poll (round trip or gap over ~150 ms) as not
    quiet, or require two quiet polls at least 150 ms apart. It changes the
    default arm, so it needs an A/A before and after.
  - With #9766 (the mark starts at the first idle moment) the same check had
    13 of 15 picks 1,034-1,084 ms after the block and 2 of 15 at 14-17 ms.
    Compare goal-board runs across #9766 with that in mind.
- **Same-process GPU warm-up confound.** On this host the welcome mark's
  ANGLE-Vulkan context loads and initialises the NVIDIA Vulkan driver in the
  GPU process before any WebGPU device exists. Dawn's WebGPU device lives in
  the same process, so on Pop the first WebGPU device of an open or of a boot
  warm-up likely starts with that driver already warm. On ANGLE-Metal/D3D11
  hosts WebGL and WebGPU do not share a backend. Two consequences for changes
  that move device creation, such as the warm viewer shell (#9750):
  - **Open lanes (default arm) are probably pessimistic.** Main's in-open
    device creation is cheaper here than where nothing warmed the driver, so
    the gain from taking it out of the open is understated.
  - **The `boot` lane is probably optimistic.** The warm-up's own device and
    pipeline creation is cheaper here, so the boot cost is understated. The
    welcome context's GPU memory is also on both sides, which shrinks the
    relative idle-memory overhead.

  For a cleaner boot read, run the `boot` lane on both sides with the welcome
  mark disabled by an init script that returns `null` for `webgl`/`webgl2`
  contexts. The mark renders nothing on a WebGL-less browser by design, and
  the viewer's renderer stays on WebGPU (check the recorded adapter). Report
  it as a separately named control beside the default lanes, never instead of
  them.

Verdict: `gain = 1 - median(branch)/median(base)`. The noise floor of a
comparison is the larger of the recorded A/A floor for that fixture, lane and
metric and the run's own floor. The run's own floor is one robust standard
deviation (interquartile range / 1.349) of what the run can see: each side's
relative scatter and the scatter of the paired per-round differences. An A/A
run's floor also includes its own |gain|. A change counts only when
|gain| >= 2 x floor, with at least 5 complete pairs for that metric. Only
rounds with finite measurements on both sides enter the verdict medians,
spreads, bootstrap and A/A floor. If a successful browser sample lacks a
frame or reopen metadata mark, the A/A report withholds the floor for that
mark. Other metrics keep their own floors. The report still counts all failed loads
and lists individual observations below 3 samples. A branch with more failed loads
than the base is a regression. The timed A/A of the baseline picked this
estimator. A range or a 5-round paired bootstrap let one outlier hide a
consistent +37% regression. A median absolute deviation read bimodal metrics
(first geometry, peak memory) as differences between identical builds. At
2 x one SD with five rounds, expect about one false positive per hundred A/A
cells; the A/A floor's |gain| term then protects that cell. Rounds use the balanced, randomized
first-side order of `ab-order.mjs`, per lane group and fixture.

```sh
# 1. Build each side (ordinary fleet job): source-built WASM, viewer dist,
#    perf_probe (profiling profile). Copy them out of the checkout. Force or
#    hash-check the served WASM: the shared Turbo cache can replay another
#    checkout's @ifc-lite/wasm build.
# 2. Plan: sides {label, perfProbe, dist, query?, env?, probeArgs?}, fixtures
#    {name, path, set: tuning|holdout}, lanes, rounds (>= 5), seed, warmOpens,
#    memoryPass (default true).
# 3. Inside exclusive benchmark admission, on a private Xvfb display:
DISPLAY=:97 node scripts/perf/load-scoreboard.mjs run --plan plan.json --out DIR \
  [--fixtures a,b] [--aa-reference aa-run/report.json] [--resume]
node scripts/perf/load-scoreboard.mjs report --out DIR --aa-reference aa-run/report.json
```

A plan whose sides are two copies of one build (`"kind": "aa"`) measures the
noise floor. Its `report.json` `floors` become the `--aa-reference` for later
comparisons made with the same harness version. A side's `query` appends
viewer URL flags (e.g. `perf.sceneSnapshot=0`, `geomWorkers=1`). Its `env`
and `probeArgs` reach `perf_probe`. Worker reservations export
`RAYON_NUM_THREADS`, so the native lane removes it unless a side sets it.
Outside `IFC_WORKER_KIND=benchmark` the report marks itself a dry run. The OS
file cache is not purged in any lane.

## Native result cache, phase 1 (`result_cache`, warm-load hillclimb, #9614)

**Shipped (opt-in, off by default). This is a lever for a repeat open, not for a first
open.** `ifc_lite_processing::result_cache::ResultCache` stores the complete
`ProcessingResult` of a full pass and replays it when the same source bytes, request and
engine come back. A hit costs a SHA-256 over every source byte, plus reading and
SHA-256-checking the entry, plus decoding it. That is O(source + entry), not O(1). A miss
or the off mode runs the unchanged pipeline, and off hashes nothing. Design, key, format
and trust model: `docs/architecture/native-result-cache.md`.

Lessons:

- **The existing fingerprints were not enough to prove replay.** The perf fingerprint
  excludes text, materials, UVs, textures and instances. Serde skips `instance`,
  `local_bounds`, `local_to_world` and `presentation`. A JSON round trip loses all of
  these. `result_fingerprint` covers every field, including texture sharing, and is
  written separately from the codec. A test mutates each field and requires the digest
  to move.
- **Key on the build, not on a revision constant.** Geometry changes land daily, and no
  hand-bumped constant keeps up. `build.rs` digests the core, geometry and processing
  sources, `Cargo.lock`, rustc, the target, the profile and the flags. A dozen
  `IFC_LITE_*` environment knobs also change geometry at runtime, so they key too.
- **Timing a warm hit.** Run `perf_probe <f> --cold --iters 1 --result-cache DIR --expect-cache
  hit --json` in a fresh process. The JSON object `resultCache` holds this run's work.
  The phase table on a hit is the producer's (`statsAreProducers`). Never cite it as
  current work.

## Load scoreboard verdicts use the frame mark

Browser-lane verdicts in `load-scoreboard.mjs` use the frame mark by default: the first frame
the renderer started at or after the scene finished, never before the settled mark
(`load-scoreboard-frame-mark.mjs`, `frameMarkOf`). Reopen lanes may opt into the metadata
mark, the first frame at or after `load.metadataInteractive`, capped at the frame mark. The
settled mark stays in the report as its own verdict row and as a column in the both-marks
table. The baseline table labels the selected verdict mark by lane. A browser sample without
the required frame or metadata mark leaves its cell inconclusive (unverifiable). Native and
boot lanes keep `interactiveMs`. A/A runs record `frameMs` floors
beside the settled ones. An A/A reference without them gives "no A/A floor" for the
frame-mark row, so re-render an older A/A with this report before using it as a
reference. Its samples already carry frame times since #9857.

## IFCX load probe (`viewer-load-probe-ifcx.mjs`, `load-scoreboard-ifcx.mjs`)

Verdict: a measuring tool, no product change. IFCX loads now have an end-to-end browser number, so the
parametric-objects PRs that touch ingest get a before and after.

- **Why the IFC rule cannot be used.** `interactiveProbe` waits for `geometry.streamComplete` and `parser.complete`.
  The IFCX branch of `loadFile` (`useIfcLoader.ts`, `format === 'ifcx'`) emits neither, never calls `trace.finish`,
  and returns before the cache lookup and the WASM stream. A real IFCX open records `file.read`, `source.fingerprint`,
  `finalize.identityWait`, `camera.fit`, `finalize.publish`, then some after-load spans.
- **Readiness rule.** The mark is the latest of `finalize.publish` end (the model and its data store are committed),
  `camera.fit` end (same effect pass as the non-streaming `appendToBatches` upload; a failed upload still fits, so it
  witnesses the upload pass, not its success) and the paint after the store settled, under the viewer's settled gate. A load that publishes and settles but records
  no `camera.fit` fails the sample after 5 s with that reason; it never takes the publish time as its mark.
  `viewer-load-probe.mjs` picks this rule when every picked file is `.ifcx`.
- **Lanes.** Only `browser-cold` and `browser-cold-settled` are allowed. `native-cold` runs Rust `perf_probe`, which
  cannot load IFCX. The warm lanes read a cache the IFCX branch never writes (it returns before `cache.lookup`), so a
  reopen would time another cold load. Run it with `load-scoreboard-ifcx.mjs` and `ifcx-load-plan.json`, which refuses
  other lanes and non-IFCX fixtures. The committed plan runs `browser-cold` only: the viewer exposes no
  `__ifc_lite_boot_settled__()`, so every `browser-cold-settled` sample fails at its arm. Fixtures:
  `Tekla_House_TeklaHouse.ifcx` (the largest `ifc5/*.ifcx` in the manifest) and `IFC_Hero_Model_IFC_Hero_Model.ifcx`.
- **Launch.** Headed Chrome on a private Xvfb with the Vulkan flags of `load-scoreboard-browser.mjs` by default.
  With `IFC_GPU_CDP_URL` set (the PC's `ifc-gpu-check` / `ifc-benchmark-gpu` export it: WSL Chrome only gets
  SwiftShader there), each sample attaches to that Windows Chrome in a fresh context and picks files through CDP
  `DOM.setFileInputFiles` with `wslpath -w` paths. Chrome then runs outside Linux, so the PSS memory pass, VRAM and
  the instruction counter are skipped, its CPU is recorded as unknown (never a measured 0), and the `boot` lane,
  which launches its own Chrome, is refused. A CDP sample is a fresh context in an already-running Chrome: storage
  and IndexedDB are empty, but the browser and GPU processes are warm, so its `browser-cold` rows are not fully cold.
  Each browser row, the host record and each of its segments record `launchMode`, `isolation`, `fullyCold`, `cdpUrl`,
  `chromeArgs`, over CDP `harness` (`wsl` or `native`: recorded, not yet compared), `fixturesStaged` and
  `fixtureRead` (`staged`; unstaged from WSL, `9p`, or `direct` when every fixture
  path is on a Windows drive: the mount visible at that path, walked down the mount tree of `/proc/self/mountinfo`
  (ids, not table order, so a custom automount root counts and a Linux mount nested under, stacked on or moved over
  a drive does not, and a mount stacked on `/` is passed over, as the kernel's absolute lookups pass it over; no or
  malformed mountinfo, a mount the root does not reach (an orphan or a parent cycle), or two mounts on one point
  under one parent:
  `unknown`), `mixed` when some do; `direct` when
  the harness runs on Chrome's own host), and
  the report names CDP rows whose plan read fixtures through 9P. `--resume` checks the earlier segments and rows and
  refuses to mix launches. A report's browser rows must be one launch and match `host.json` (its top level and each
  segment), and an A/A `report.json`
  floors only browser runs of its own launch (checked before any sample, by the IFCX wrapper before its plan lands,
  and by a standalone `report` against the rows; native-only runs are not checked, a reference with no host record is
  refused). Over CDP each fixture-read kind counts as a different launch. Records from before `fixtureRead`, an
  `unknown` read and a `mixed` plan (which fixture read which way is not recorded) match nothing, themselves included.
  A scoreboard or IFCX wrapper run whose own read is `unknown` or `mixed` is refused before any sample (and, through
  the wrapper, before its plan lands); so is a WSL host whose mount table shows no Windows drive. Records from `b63b74c6ec` and
  earlier label a `/mnt/c` read `9p`; no timed run exists on them. A drvfs mount of a network share counts as the
  Windows disk. On success the scoreboard and `ifcx-commit-cost` exit once stdout drained. A failed stdout write is
  reported on stderr when it happens (the run goes on; its results are files) and the exit is 1; so is a drain that
  does not come within 60 s. The CDP connect, context, protocol sends, detach, closes, the open's own page reads and the post-open frame, GL and long-task
  reads (each 30 s: a page whose main thread is blocked longer fails the sample), the adapter and
  GPU-health reads and a failed sample's screenshot are bounded (30 s), since Playwright's CDP session has no timeout
  of its own. Every arm's wait ends over CDP: the first-paint arm's one frame at the CDP bound, the shell-quiet,
  boot-settled and UI-quiet waits (also `ifcx-commit-cost`'s shell-quiet wait) at their cap plus the CDP bound, polling at the page's pace until then:
  a renderer busy that long fails the sample over CDP, where a local run marks it capped.
  Other page-level calls (e.g. the fingerprint and identity reads, which may hash for minutes on a large model, and
  the warm-reopen preparation) have no timeout of their own, as in a local
  launch. From WSL the run resolves Windows' temp dir once and copies each fixture there before its open, untimed, so
  Windows Chrome does not read it through `\\wsl.localhost` (9P); `load1` and CPU pressure describe the WSL machine
  running the harness, not the Chrome host. Both IFCX probes use one launch (`load-scoreboard-launch.mjs`) and record
  the same launch modes.
- **Not covered.** Output identity is UNVERIFIABLE for IFCX rows: its meshes carry no element geometry hash.
  The cost measured is `loadFile` end to end: main-thread parse and composition (and, once the evaluator lands, its
  worker time). `probe.sh` does not see it, because IFCX bypasses the worker pool.
- **Noise floor.** The scoreboard needs Linux (`/proc` in `hostQuiet`), Playwright, and either a private Xvfb or a
  Chrome reached over `IFC_GPU_CDP_URL`, so its A/A has to run on a benchmark host, once per launch mode (the two are
  not comparable): `node scripts/perf/load-scoreboard-ifcx.mjs run --aa --base-dist D --branch-dist D
  --out DIR`, five rounds, then pass its `report.json` as `--aa-reference` for later comparisons. Until that report
  exists, the IFCX wrapper refuses a comparison.
- **Pop!_OS Linux A/A noise floor calibrated (#13035).** Completed on `2b83102f4c0e` (exclusive Pop!_OS bench job
  `fbbcfc46-6e78-4f4c-b798-5321198c0ec8`, `launchMode: "local"`, `fullyCold: true`, `isolation: "process"`, private Xvfb
  `:97`, NVIDIA RTX 4000 Ada `lovelace`, `n=5` per side, `20/20` rows `ok: true`, `0` stalls, `no significant
  difference` across all five scoreboard metrics). The run calibrated the local Linux `frameMs`/`interactiveMs` noise
  floors (`2.01%` floor / `4.02%` 2x threshold on `tekla-house`; `0.96%` floor / `1.92%` 2x threshold on `ifc-hero`). See
  `LTplus-AG/ifcx-param` `docs/milestones/m05-exit.md` and `docs/implementation.md#performance` for the numeric baseline
  and the derived M0.5 targets.

## IFCX commit cost (`ifcx-commit-cost.mjs`)

Lesson: one commit through `addIfcxOverlays` is a full reload today (it re-parses and recomposes the whole stack
through `loadFile`; ifcx-param ADR 0021, until incremental recompose), so commit cost tracks cold open. A measuring
tool, no product change, for the ifcx-param M0 "commit cost recorded" item (LTplus-AG/ifcx-param#3, W1.20).

- **Run.** Build the viewer (`pnpm turbo build --filter=@ifc-lite/viewer...`), fetch fixtures (`pnpm fixtures`), then
  `node scripts/perf/ifcx-commit-cost.mjs`. It launches Chrome the way the load probe does: headed on a private Xvfb
  with the scoreboard's Vulkan flags on Linux (it refuses a desktop or missing `DISPLAY`), over `IFC_GPU_CDP_URL`
  when set, and the installed Chrome on other hosts. Over CDP from WSL the fixtures and overlays are read from Windows'
  temp dir (copied once, untimed; `IFC_GPU_CDP_STAGE=0` reads them in place instead, for both probes, and wins over a
  handed-down `IFC_SCOREBOARD_STAGE_DIR`, which must exist; any stage dir must sit on a Windows drive mount, and with
  no mount tree only the dir `wslpath` returned is trusted: looked up in this run, or handed down by the IFCX wrapper
  marked as its `wslpath` dir). `IFC_SCOREBOARD_STAGE_DIR` and `IFC_SCOREBOARD_STAGE_WSLPATH` are internal hand-down
  variables from the IFCX wrapper to its child, not settings. These launch guards stop accidental launch mixing on
  standard Linux and WSL hosts; they do not defend against deliberate env forgery or privileged mount games. The
  probe's mesh, adapter and commit readbacks are bounded like the load probe's reads; the shell-quiet wait polls at the
  page's pace and ends over CDP at its 15 s cap plus the CDP bound, failing the session (a renderer that never yields
  cannot stop it in-page, and a pick armed on a stalled page would be tainted). It records a
  `mixed` or `unknown` read without refusing it (it never resumes or compares). When that dir is not found, the overlays sit in WSL's tmpdir and the run records
  a `9p` or `mixed` read. Provenance records the launch mode, the flags, the isolation and whether the run
  was inside benchmark admission (`timedEvidence`).
- **What it measures.** Each round is a fresh Chrome profile (a fresh browser context over `IFC_GPU_CDP_URL`) per
  fixture of `ifcx-load-plan.json`: one cold open, then commits in that page, 5 rounds of 5 by default. Both use the
  IFCX readiness rule above, from the input's change event. A commit picks a one-layer overlay through
  `#file-input-add`, the product route into `addIfcxOverlays`, so the stack grows by one layer each time. The cold
  open is the first load of a tab and also pays one-time setup.
- **The edit it times.** One string attribute (`bsi::ifc::prop::FireRating`) on the first `IfcWall`. Neither fixture
  authors a property value, so the first commit adds it and later ones change it. It moves no geometry, and no
  parametric evaluator runs. Each commit is checked for the value, the layer count and the mesh count. In a fresh
  profile the first commit also opens the Layers panel, and later commits run with it open.
- **Pop!_OS Linux A/A verdict (M0.5, #13035).** Completed two independent 5x5 cold-session A/A runs on
  `2b83102f4c0e` (exclusive Pop!_OS bench job `fbbcfc46-6e78-4f4c-b798-5321198c0ec8`, NVIDIA RTX 4000 Ada `lovelace`,
  private Xvfb `:97`, `launchMode: "local"`, `fullyCold: true`, `timedEvidence: true`, `quietTimeouts: 0`,
  `dirty: false`). Inter-run repeatability is within `~0.5%` on `tekla-house` and `~1.3%` on `ifc-hero`. Full-reload
  overlay commit tracks `~55-65%` of cold open (with a repeatable first-commit Layers-panel mount tax), confirming that
  M1c incremental recompose is warranted to hit sub-second interactive commit targets. Numeric baselines and derived M0.5
  targets live in `LTplus-AG/ifcx-param` `docs/milestones/m05-exit.md` and `docs/implementation.md#performance`.

## Presentation layer attribute reads (#9928)

Resolve schema positions once per type during each index build and read only
ownership attributes from unedited STEP records. Effective metadata remains the
single path for overlays and source-free stores. Shape Items can be omitted when
there are no mapped items and no assignments below shape models; mapped exports
still need these edges, even when every assignment targets a shape model.
**Measured win on the reported architectural model.** Exclusive Pop runs of the
cold index, paired against current main, cut first-build time substantially while
preserving every layer and member in the six-model/ten-shape comparison corpus.
Full-record decoding is replaced by selective attribute reads; those reads still
occur synchronously. The mapped export still needs its shape-representation
edges: skipping them merely because assignments target shape models would lose
layers reached through representation maps. This is an index-only measurement,
not a geometry throughput or browser click-to-populated claim.

## Report, chart and filter editing (#15259)

**Measured win on loaded models.** Report typing and chart saves reuse element
datasets when the full ordered bindings are equal. The filter editor reuses
scoped property suggestions when the ordered IFC classes are equal. Include
the whole binding because value kind, unit and declared type can change while
the field still names the same attribute.

A populated entity-table column already supplies the value for its attribute
on an unedited entity. Read it directly and use full record resolution for
blank columns and attribute overlays. Resolve scalar status and declared type
through the shared reader for both paths. Compare complete datasets,
aggregations and suggestions as well as counting the reads removed.

## Retained selection highlights (#9835, #9916)

**Diagnostic win on the real large-model WebGPU path.** Retaining merged highlight
buffers removes repeated per-piece submission while orbiting an unchanged large
selection. Same-camera checks include hide, isolate, glazing and x-ray context;
shared desktop timings are diagnostic rather than a benchmark qualification.

Lesson: preserve the per-piece path's hydration insertion history, not the latest
selection Set order. The highlight does not write depth, so later overlapping
selected surfaces decide the visible shading. Retire and rebuild pooled ranges
together, and merge only contiguous compatible model/origin runs. Regrouping
non-adjacent equal-origin pieces trades away visual correctness. Alternating
origins can still cost one draw per piece, matching the original path; a per-vertex
frame index and GPU origin table are the bounded-draw follow-up (#10008). Distinct
textured origins reuse their original GPU buffers in the late highlight and
outline-mask passes (#9946). This removes selection-time geometry copies and
uploads, but still submits one highlight draw per selected textured piece.
Uniform blocks share arena pages. Synthetic Metal checks preserve the glass
and cutout picture; tinting the original textured draw was rejected because
it moves selection before glass and retains texture cutouts. Keep stride
variants on shared shaders and invalidate borrowed records with scene revisions.

## The rooted data model is narrowed before it is built (#9582)

**Shipped: the rows are never materialised, not dropped after the fact.**
`extract_data_model` built an `EntityMetadata` row -- six owned `String`s -- for
every STEP instance, and `DataModelEntities::Rooted` then threw about five in six
away. The narrowing now runs before the metadata pass.

Two harnesses, because the lever and what a caller sees are different questions
and a win on the first is not a win on the second.

`rust/processing/examples/dm_peak.rs` isolates **the extraction**: one
`extract_data_model_with` per process, so `/usr/bin/time` attributes the peak to
it alone. `--entities rooted-postfilter` runs the pre-#9582 path -- full table,
then narrowed -- in the SAME binary, so the comparison holds codegen, allocator
and host fixed; the two agree digest-for-digest, which is the correctness half of
the same run. Five interleaved repetitions each, median: `schependomlaan` 959 ->
273 MiB peak (-72%) and 379 -> 141 ms (-63%); `AC20-FZK-Haus` 59 -> 15 MiB (-74%)
and 22 -> 9 ms (-59%). **Extraction only** -- no end-to-end or geometry claim
follows from it.

`scripts/perf/dm-e2e-ab.mjs` answers the second question: it builds the server
from both sides and runs a real `POST /api/v1/parse/parquet`, one fresh server
process and one fresh cache per measurement, and hashes both the geometry Parquet
body and the data-model Parquet the route cached. Seven interleaved rounds on
`schependomlaan`, median: `rooted` peak 1203 -> 556 MiB (-54%), total 185 -> 141
ms (-24%); `all` peak -0.2% and total -1.1%, both inside the base side's own
spread. Every digest byte-identical across sides in both variants.

The gap between the two is the point. The extraction's -72% becomes -54% of the
server process, because a parse also holds the upload, the geometry pass and two
Parquet buffers, and that fixed floor is most of what is left. A harness that only
reported the first number would have claimed a win a caller never sees.

The `rooted` run's **geometry** phase also drops, 112 -> 67 ms, which is not a
geometry change: the geometry pass runs in a `rayon::join` beside the extraction,
so a cheaper sibling returns cores to it. The byte-identical geometry Parquet is
what makes that reading safe rather than a guess.

Peak RSS and wall time are not equally trustworthy on a desktop. Across four
sweeps of this fixture the `rooted` peak reproduced within a point (-53.8% to
-55.1%) while its total ranged -24% to -34%, because the geometry phase it shares
cores with swings with whatever else the host is doing -- here macOS re-indexing
the build trees between sweeps. The quiet sweep is the one reported, the -24% end,
and the harness refuses a timing verdict outright when the base side's own total
spread passes 15%. Report the spread beside the median, or the reader cannot tell
which of the two numbers to believe.

The catch was ordering, not the filter. Deciding before the entities table exists
means deciding from the type name plus the ids the OTHER tables name, so every
other table has to be built first. The association pass was not: a materials row
names an `IfcMaterial` and an `IfcMaterialLayerSet` that carry no GlobalId and
that nothing else references, so they were dropped before anything recorded that
they were referenced. Moving that pass ahead of the filter fixes it.

Lessons. A filter applied to a finished result and the same filter applied to the
work that produces it are not the same filter; the difference is everything the
result knows that the work does not. Here that included the spatial hierarchy,
which is BUILT from the entities table and so can never be consulted by a
pre-filter -- safe only because every id it can reach is a spatial-typed row or a
relationship endpoint, which is an argument, so it is also a test.

And report peak RSS as a median with its spread, because the spread is what tells
you whether the machine was fit to measure on. An early sweep here put the 327 MB
model's `All` peak 43% apart between repetitions of the SAME binary, which read as
an unmeasurable model; it was this agent's own `cargo test` running beside it. Idle,
the same pair repeats to 4% and resolves to +1.0%. The existing rule about an
otherwise-idle machine already covered it -- the lesson is that a wide spread
should be read as a question about the harness before it is reported as a property
of the model, and that a min-of-N hides exactly that question.

## Single-edit IFC derivations (#9296, R7 P3)

**Diagnostic improvement; performance qualification remains open.** Storey display,
plan grids, wall axes and the spatial tree now share a cache of the overlay reads
made by their real derivations. A live overlay revision checks those dependencies
without reparsing source entities; unrelated column placement changes retain them.
Creation discovery, relationship/placement leaves, Undo/Redo, skip-history writes
and atomic publications remain live. Cache ownership follows the source store and
mutation view, including separate federated models.

The mutation profile also exposed an all-product top-attachment scan. Without a
moved slab or roof target, only explicitly refit products can need refitting; target
moves keep the full dependent scan. The real loaded F5 UI probe shows why a kernel
microbenchmark would miss both costs. Shared-host GPU timings are diagnostic and
cannot qualify the session-scale row; remaining React reconciliation and renderer
scheduling still need attention.

Lesson: avoid global history-count keys for derived IFC state. Read dependencies
include absent records and effective class discovery, and must be checked against
live overlay revisions rather than journal length. Read-only creation snapshots
also avoid exposing mutable rows to the next atomic transaction's guard.

## Named set reads in lenses, lists and charts (#15259)

Exact-name reads skip unrelated STEP properties and quantities and release decoded
sets after each element. Multiple fields of one set reuse the decoded records
within the row, including Lists conditions and Lens provider callbacks. Worker
and cache stores use the same source maps.
Wide lists and charts can spend more checking each set against many names, so
they read each entity's sets in one pass. Selecting an element in the Properties
panel can create a live view, whose reads keep their existing limits. Models with
complex properties keep the full read so the walk-budget diagnostic still appears.
After the Properties panel opens a live view, exact property reads can still skip
unrelated sets. Charts share reads within a synchronous row. Other live reads use
the view's current records, and live quantity reads validate the full collection.

## Raycast keeps one index across visibility changes (#9504)

**Shipped.** `collectVisibleMeshData` rebuilt its list on every ray, and the BVH was
keyed on the visible list, so each hide or isolate change rebuilt the tree. The flat
pieces are now collected once per pick-geometry revision, one BVH covers all of them,
and visibility filters each ray's candidates. Instanced occurrences stay per-ray.

Lesson: the freshness key is `getPickGeometryRevision()` plus draw-list identity.
`meshDataMap.size` is not enough, because fragments can be replaced under the same ids
(#4556). The renderer's `BVH` is separate from `@ifc-lite/spatial`'s (#5252), so a win
in one does not carry to the other. The tree's typed-array layout is a heap win; the
per-ray and post-hide wins come from the cache.

## Structural builders leave the boot path (#9668)

**Shipped: a small eager-bytes cut, no boot-time change.** The viewer's store adapter called
`createStructuralStoreBackend` at boot, which linked every `@ifc-lite/create` structural
builder into an eager chunk. That factory now loads in its own chunk behind
`store-adapter-structural.ts`, the same shape as the storey methods (#9200); a build-tail
gate (`check-structural-writes-lazy.mjs`) fails if a builder reaches the startup graph.

Lessons. The builders minify to about 7.6 KB; the ~38 KB first estimated was their
TypeScript source. The first cut put the collab gate and undo tracking in the lazy module
too. Its import of an eager module made the bundler carve the shared code out of two eager
chunks into two new ones, still eager: +2 files and only 3.3 KB saved. Keeping the
tracking in the eager facade and leaving the lazy module nothing but the factory saved
about 6.2 KB with the file count unchanged. A lazy module should import only what eager code
does not already share with it, and the eager file count is the tell.

## Storey planners and the QuickJS runtime leave the boot path (#9200)

**Shipped: an eager-bytes cut, no boot-time change.** Three changes, each one
synchronous with no behaviour change:

- The viewer's startup modules reference `createModellingStoreBackend` statically and
  call it only when an edit runs. That factory spread `createStoreyStoreBackend`, so it
  linked every storey planner, although the viewer's `bim.store` storey methods come from
  its own storey adapter, which loads on first use. The viewer now uses
  `createModellingStoreBackendWithoutStoreys`, and the full factory is that plus the
  storey methods, unchanged for the CLI and headless backends.
- The `sandbox` manual chunk is eager (eager code imports `SandboxAbortError` and the
  bridge schema). As a recursive group it also took the QuickJS runtime core, which only
  a script run needs. A non-recursive, higher-priority group now claims that core, except
  `quickjs-emscripten-core`'s index, which eager code does reach.
- `@ifc-lite/create` declares `sideEffects: false`. `@ifc-lite/sdk` lists only its index,
  which registers the schema normalizer at load.

Lessons. The bundler splits by module, not by function. The storey-free factory first
lived in the same module as the full one. The lazy headless backend still used the full
factory, so the shared module stayed eager and kept its import of the storey backend:
zero bytes saved until the factory moved to its own module. Storey code that
`ordinary-element` and `copy-attachment` really use at boot (the storey model, top
constraints, attachments) stays eager. Making the whole `sandbox` group non-recursive
saved fewer bytes and broke the old chunk into 19 more small eager files, and boot to
the welcome card measured about 20 ms slower unthrottled. So check the eager file count,
not only the byte total, and measure boot with each build in both A/B positions: on a
shared host, position alone moved the result by about 15 ms. A group that claimed every
QuickJS module also failed, because the one eager module in it made the whole group eager.

## Work-budget refusal diagnostics (#9268)

**Retained: detailed refusals behind cold error carriers.** Adding demand and
budget identity enlarged the errors returned by per-attempt admission helpers.
An owned four-byte slot token keeps logical detail in a synchronized registry
accessed only on refusal; drop reclaims the slot, including across threads.
The walk's demand payload stays boxed. Allocation occurs only on refusal. The walk
keeps its existing Result types, with a compile-time bound against the decoder
error carrier on both native and wasm32. Empty routers hold only a nullable
pointer to the refusal log; the buffer, identity strings and refusal constructors
are cold work. The public diagnostics remain complete and the work allowances
stay unchanged. RTC geometry probing is outlined so its refusal handling cannot
enlarge the loop that filters every model record. The native instruction comparison and output counts are recorded in
PR #9386; this is cost containment, not an end-to-end worker-pool speedup claim.

Verdict: **accepted performance exception, user-approved 2026-11-10**. The
matched native instruction comparison retains a small fixed regression for the
correct diagnostic, with identical output counts and a passing full functional
suite (official job `29f590e6`, PR #9386). Four levers were tried: vector
pre-sizing, the retained four-byte logical-refusal token, lazy aggregate
diagnostic storage, and a diagnostic handle in existing padding. Restoring
the logical Result and diagnostic/stat aggregates to main's sizes left equal
growth-call counts and the same growth-helper self-cost increase. The attribution verdict is a fixed
code-placement/compiler effect, rather than new refusal recording work on
accepted items. The latter two aggregate experiments were rejected and
reverted. Detailed numbers and attribution stay in the PR; this is an approved
correctness trade-off, not an end-to-end speedup or a wall-clock claim.

Lesson: refusal-only reporting can still affect successful work through error
layout. Shrinking an entire Result can also change its optimized callers;
contain the cold payload while preserving the common carrier, then check the
compiled pipeline. A boxed logical error kept the unit Result pointer-sized but
widened the intermediate Result carrying a u32; assertions now cover the token,
the value Result and the unit Result against main's layouts. No registry access
or identity construction occurs for accepted work.
Type-product attribution fits inside the existing owned type-map root slot,
with size/alignment assertions, rather than adding an owner field to every
mapping controller. A persistent dedup set and capped details run only on
refusal; retained transactions return their refusal without a second unread log.
Occurrence attribution attaches the owning product only from the existing
execution error arm. A second acceptance dispatcher, even with a lazy owner
callback, regressed successful work; restore the original monomorphic acceptance
path. A boxed execution error carries the refused transaction back to the
product without changing the controller or successful Result sizes; only that
cold error arm attaches identity. Instruction attribution also needs the
allocation call graph: identical growth-call counts can still cost more when
compiler inlining changes, outside the mapping controller itself.

## Georeference minimap waits for scene settlement (#9623)

**Untimed diagnostic, pending scoreboard confirmation.** The minimap already
imports MapLibre dynamically. Its WebGL context and painter setup nevertheless
ran during scene drain on real cold and metadata-cache loads. Waiting for the UI
loading flag, or merely observing visibility, did not remove that work: the flag
clears before geometry finalisation, and the default panel is already visible.

The gate now waits for the existing scene queue, streaming fragments and async
finalisation, together with the store's streaming and pending-shard state.
Readiness latches once eligible so subsequent model loads cannot reset the map's
viewport. A renderer-free metadata view retains its settled-store fallback.
Real Holter cold and warm diagnostics on hardware, repeated on both sources,
place context construction after interactive while still showing a usable map.
No load-latency or eager-byte saving is claimed.

Lesson: a loading flag is not scene readiness. Check the renderer's actual
protocol, including finalisation after its fragment collection has been emptied.
Keep negative visibility/UI-flag results so future changes do not reintroduce
a gate that only appears to leave the critical window.

## Floor plan snapping skips distant linework (#15259)

**Placement verdict: keep one flat bounds scan for a reused plan cut.** Dental
Clinic slab placement spent most of its pointer handling re-reading segments
that could never snap. A bounds scan before candidate collection cleared the
target on the original cut, so the grid prototype was unnecessary. Sketch-size
inputs kept the direct scan.

The bounds belong to the immutable cut snapshot, and the source builds them
only after reuse. Keep the endpoint, midpoint and edge passes in their original
order for ties. A free pointer can reject by bounds, while locked or inferred
snaps may need distant geometry. Keep the original distance test as the final
check, including at the snap radius and at large coordinate magnitudes.

## Presentation-layer membership follows the selected shape (#9273)

**Selection query verdict: remove the model-wide ownership scan.** The hierarchy's
layer-to-products resolver is appropriate when opening the Layers grouping; calling
it to populate one element's inspector decodes unrelated products and geometric
constituents, even when there are no assignments. A mutation revision invalidation
then repeats that work on an unrelated property edit.

The inspector now caches the assignment declarations, returns immediately for an
empty assignment set, and walks only the selected product's ownership graph. Shape
aspects supply the inverse owner edges; shared maps, boolean operands and topology
use the same schema ownership table as the full hierarchy resolver. Existing
ownership fixtures compare both directions. The code and lookup load after render,
and the generated BREP regression guards cold, empty and edited selections. The
paired selection probe is `scripts/perf/presentation-layer-selection.ts`; it reports
query latency and selected layer identity, not whole-viewer loading or rendering.

Lesson: a model-wide reverse index can amortize a hierarchy view while still being
the wrong query plan for selection. Cache small declarations and follow the selected
shape, rather than making the first click or every authoring revision pay for every
other product in the model.

## Session authoring envelope (#8452, part of #9296)

The pre-change CPU profile attributes ordinary creation primarily to whole-overlay
cloning, whole-overlay deep comparison, and collection of snapshot garbage,
in that order. Rebuilding class indices also repeats at each publication. A
no-op pays those costs, and nested builder transactions multiply them.

Synchronous edits now stage sparse entry copies and history appends, publish
only changed entries, and derive compound inverses from those entries. Escaping
prepared transactions retain exact snapshot validation. Copy source resolution
uses authored reference buckets plus edited-slot candidates, with effective
slot checks; metadata cloning asks for one entity's changes. Schema names use
one finite-operation snapshot. The deterministic regression counts unrelated
payload reads, rather than timing a host that may be running other jobs.

Mutable attribute aliases remain supported: a read barrier tracks exposed rows
and reference lookups recheck those rows. Internal readers borrow attributes
without exposing mutable aliases, so an earlier model inventory does not turn
every subsequent reference lookup into another inventory scan.

Compound undo records successor IDs, preserving authored and STEP record order
even across snapshots. An incremental successor index avoids scanning the
authored prefix while capturing that inverse; only undo rebuilds the order.

Mutation modules name their load-time encoder initializer explicitly so unused
modules can be tree-shaken safely. Prepared-operation execution loads after the
asynchronous action has copied its inputs and private checkpoints.

The residual candidate completed the full paired authoring cohort and the
sustained default-heap witness, but its first post-fill wall insertion regressed
at smaller sizes. Ordinary operation tracing located the long insertion in the
process-wide attribute-barrier WeakMap, after session-wide garbage collection.
Record-owned, non-enumerable metadata removes that shared insertion table while
keeping shared accessors and detached clone semantics. The allocation regression
asserts that observing new rows does not insert into a process-wide weak table.
The corrected candidate still needs fresh timing qualification. The original
F5 attempt stopped at its GPU prelaunch guard without collecting a timing sample;
its target remains unmet. Do not treat the completed authoring cohort or a
passing structural guard as a no-regression verdict.

Lesson: reducing retained allocation does not by itself bound the next edit's
latency; weak-table maintenance can charge an entire session to one insertion.

The record-owned candidate preserved the sustained witness and the small-model
wall insertion returned to the base range. Its original screen then stopped on
consistent hosted-window regression, leaving larger authoring pairs and F5
unrun. A paired ordinary allocation diagnostic found identical graph/journal
cardinality but extra per-row serialization calls in `finishHistory`: the old
path cloned the appended journal as one array. Clone only that appended batch
at one boundary, preserving draft detachment and avoiding serialization setup
per mutation. The batching correction remains unqualified until fresh
acceptance; neither earlier candidate's samples qualify it.

The batched candidate still stopped on the original hosted-window screen.
Record metadata had extra installation calls, but bounded CPU attribution did
not establish that as the cause: both sources used dictionary properties and
attribute observation had the same sparse sample count. Do not trade away its
clone or alias contracts on call counts alone. A cold engine-event diagnostic
instead exposed additional deoptimizations in empty typed override lookup and
the new proxy reference-slot dispatch. Empty override indexes need no typed
lookup; the proxy already knows whether its base is an entity map. Those
bounded corrections retain nonempty and unresolved-source candidates and still
require timing qualification.

The cold-path follow-up removed only the proxy dispatch deoptimization. The
original session still had an unrelated source override, so its override index
was not empty. The opening candidate path decoded that unrelated relationship
and resolved schema attributes just to reject its class, unlike canonical
source enumeration. Classify only the sparse source override domain through
that canonical iterator first; retain missing class metadata conservatively,
and do not enumerate the created bucket again. The real IFC regression locks
out unrelated payload reads while retaining source retypes, deletion and
unreadable-host refusal. The original bounded allocation diagnostic then
matched base's clone count and graph/journal cardinality. Throughput remains
unqualified until the unchanged acceptance protocol passes.


The corrected source `7f4becc2` completed the original exclusive cohort
`f81010cd`: all authoring pairs, the sustained default-heap witness, and all
hardware F5 runs were recovered from the original receipt after a client-host
shutdown. STEP/mesh/undo identities match the frozen base. Retained authoring
memory is lower, selected joins stay bounded as unrelated openings grow, and
the fixed-height planner's warm query avoids product payload reads; its cold
index still reads the product inventory and required writes remain unchanged.

**Verdict: improvements measured; overall acceptance not satisfied.** The small
hosted-window insertion remains slower beyond the run's observed interquartile
noise floor. Wall insertion and several larger-size cells have unresolved
scatter, so neither an early-stop escape nor a median paired ratio establishes
blanket no-regression acceptance. The original screen is a stop condition, not
a slowdown allowance. A matching authoring A/A reference was not collected.

Both sources fail the unchanged F5 edit-latency target. Load, orbit, five real
edits and undos, hardware admission, fixture identity and mesh counts pass;
the separate profile edit is excluded from those five timings. Existing phase
measurements put most elapsed edit time after the mutation, through mesh
replacement and drain. That localizes further investigation but does not
identify a single rendering cause or waive the target. The issue's three
residual mechanisms have supporting evidence; a full issue or row pass and
push remain blocked. Do not rerun blindly or turn exit status into a verdict.

Maintainer scope decision: the broader loaded-tower latency target is now
tracked separately in #10535. This PR must still remove the small-session
hosted-window slowdown and preserve the measured authoring gains under the
original paired noise gate; the F5 failure is not relabelled as a pass.

Preparation lesson: a viewer/typecheck build does not guarantee the CLI loader
used by the external SDK worker exists. The preceding cohort failed before
model creation, with no operations or fresh pairs. Repair only the missing
generated CLI graph and check every required protocol artifact before another
exclusive window; preserve that failed receipt instead of reusing its outputs.


The singleton-journal correction stores one mutation identity directly and
promotes only multi-row entity buckets to sets. A fail-first resource invariant
locks the allocation bound, while promotion, indexed removal and exact order
retain their contracts. The recovered final cohort `46a0ecd6` completed every
original authoring pair and the branch's sustained default-heap witness.
Its source and descendants finalized unchanged after a client interruption;
no timing was replayed.

**Scoped verdict: land the gains with an explicitly accepted small-session
trade-off; the full noise gate did not pass.** The user accepted the remaining
`session/1000/addHostedWindow` cost after the bounded correction failed.
Follow-up [#10555](https://github.com/LTplus-AG/ifc-lite/issues/10555) tracks that
fixed cost. F5 latency remains separately unmet in #10535; cold planning still
builds its inventory with N+1 reads.

Historical cohort `46a0ecd6` covered measured implementation `b8cd2415` versus
captured main `80f01cc5`, including path-identical rebased/ledger head `a7882871`.
Its gate was accepted for those trees only. The round-3 correctness fixes
changed the timed mutation, relationship and planner paths, so the old gate
does not cover those fixes.

Original exclusive cohort `ca7d9f29` covers implementation `0e280a3f` and this
final documentation-only head: production and test trees are unchanged from
that implementation. All original pairs completed; 38 of 39 registered rows
passed. Storey, join and planner gains held, memory was lower, and the fresh
main default-heap witness exhausted its heap while the branch completed its
sustained edit/export witness. This is an accepted scope trade-off, not a
claim that all rows passed. The one failed row, 1K hosted-window insertion,
was +4.26%; the same row improved approximately 13% at 10K and 31% at 50K.
[The full original gate](https://github.com/LTplus-AG/ifc-lite/pull/10420#issuecomment-6931259750)
retains source pins, pairs, identities and the unchanged noise-floor rule.

One bounded empty-opening shortcut was tested in original exclusive row job
`3ce943f6`. At 1K it measured 4.70 to 4.94 ms, about +0.24 ms per call, above
its approximately 3.0% noise boundary; it did not recover the regression.
That candidate (`bb492a5e`) is discarded and absent from this PR. Its evidence
is preserved, not reused as a passing measurement of the retained code.
[The bounded attempt](https://github.com/LTplus-AG/ifc-lite/pull/10420#issuecomment-6933690407)
records the failed row and passing 10K guard separately.

Lesson: ordinary profiles locate added fixed work in cold empty-opening
discovery, reference-slot queries and temporary candidate collections. A
shortcut removed countable query/allocation work but did not recover the 1K
throughput, so the profile lead is not a complete causal explanation. Keep
the accessor/alias, retained-draft journal and planner ownership correctness
contracts; do not infer latency from allocation counts or relax the gate.
The user explicitly accepted the small absolute cost to retain the broader
gains, with further investigation bounded by #10555.

## Rectangular-cut diagnostics measure area and volume (#10510)

Equal triangle counts can hide a real cut. Accepted rectangular cuts now
compare the input and final surface area and volume before the load report
identifies the host as unchanged. The real-model cohort included a cut with
nearly identical area and a substantial volume reduction, so both measurements
matter. Native load probes compare mesh fingerprints because this changes the
diagnostics the loader emits while retaining the mesh output.

## Small void classes walk canonically (#10555)

#10420's first hosted window in a 1K session exceeded the regression boundary. Phase timing through the real session API put
the extra cost in `readHostOpeningExtents` for an empty void class. It came
from the source projection, two reference-slot queries, override
classification (the session carries one source override) and V8 compiling
that path on first use. The rejected bb492a5e skipped only the slot queries.
Removing work from that call also moved its cold cost elsewhere: the
`addOpeningToStore` pre-registration became the slot code's first execution.

When both the authored and effective counts of `IfcRelVoidsElement` are at
most 32, `readHostOpeningExtents` takes the canonical class walk in reference
order. The pre-registration query is gone. Larger classes keep the #10420
candidate path and build the projection on the first query. Fail-first
tests pin "no slot query or override classification" for a small class and
for a session's first windows.

Exclusive Pop cohort `cc8c640c-5faf-486d-bc5f-8aa21a646c7a` measured
`b2dba7ba7e` against the exact #10420 parent `33339ce582`. It used the
unchanged session worker, five fresh pairs per size, the original quiet
guard (GPU samples all 0%, 0.51 busy cores) and the unchanged own-noise-floor
gate. Prepared identities and the WASM matched.

The original gate passed at 1K, 10K and 50K. The branch was faster in every pair at every size. Two earlier submissions
were refused by the quiet guard on GPU load from the Pop desktop compositor;
they recorded no timings. Still open, and not a registered row: a second
window on a wall that already has an opening costs more after #10420
(`readHostedFill`); see #10555.

## First selection reads typing relationships from the graph (#9192)

**Shipped: the scan is gone, not made cheaper.** `readCurrentTypeQuantities` read every
`IfcRelDefinesByType`/`IfcRelDefinesByProperties` record from block-compressed source on the
first selection, so the cost was decode and inflate per record, multiplied by the model's
relationship count. A per-scan schema snapshot cuts the registry cost per record but keeps
the reads. The parsed graph already records which relationship names which element (with
repeats as shadowed ids), so the read now walks effective rows from the index only and
decodes a relationship only when an edit touched it, the parser recorded no edge for it (the
byte reader records none for a record it cannot read cleanly), a definition set names a
non-definition, or it names the element or type being read. A
definition relationship an edit over-counts enters the reference budget at its graph count, an
upper bound, and is decoded only if that bound would cross it.
Answers were compared against base by digest,
under edits, on five large fixtures. That included raised-limit copies of the two models
whose row count passes `MAX_RELATIONSHIPS`, and a probe quantity on every type so each digest
compares the assigned type.

Lessons: on models past the 65,536-row limit, base read 65,536 records only to refuse, and
did not memoise the refusal, so every click repeated the walk. A refusal is now kept for the
edit revision, model-wide, per relationship and per type, as an answer always was. The limit
bounded work the read no longer does, so it was then raised to 131,072 rows: Holter (80,276)
and BWK (92,432) now answer, with a first read of about 0.1 s through the graph, and answers
matching a full read by probed digest. A store the graph cannot vouch for still reads every
row (about 45 us each), which is what the bound now caps. One store is not covered by that:
the one the viewer shows at spatial-ready time has typing edges but no definition edges yet,
and the panel reads synchronously in render, so a first click there read every definition
relationship from source (Holter 1.6 s, slower than base's refusal). Past 65,536 rows that
store now refuses as still loading without reading a relationship; the full store answers.

## Records of the file survive an edit (#15259)

**Measured win on loaded models, Node, no browser run.** `effectiveMetadataRecord` keeps decoded records per view and edit revision, so one renamed element made the next filter, lens, list or chart decode every record of the model again. Records that come only from the file now move into the memo of the next revision, one by one as they are read. A large read followed by an edit and a few small reads can keep the earlier heap level until another edit and read. This extends the lifetime of those rows while keeping the measured session peak near main.

**Lesson:** a cache keyed by revision throws away what the edit never touched. Before it may be kept, list all inputs of a record: source, indexes, schema, accessor, tables and the edits of that entity. A guarded read may leave out a nested list, so the first one of a revision still builds its record. Without a limit on misses, the records of the last search stay in memory beside those of the next one, which searches something else. Count only file rows that could have been reused. Edited and guarded reads need fresh work even when the search stays the same.

**Rejected:** a small cache that drops most records. It holds far less memory, but a repeated filter gets several times slower.

## Right-sized in-circle scratch restores the large instruction ceiling (#9016)

**Shipped: the CDT's adaptive in-circle test no longer zeroes stage-C scratch
it does not use.** The scheduled lane reported correctly. Bisected on one host,
the whole geometry overage came from #8421, a correctness fix that closes slab
footprint T-junctions on ISSUE_129 and legitimately changed its output. The
vertices it adds sit exactly on constraint edges, so CDT point insertion met
about 21k more nearly cocircular in-circle tests. Each one fell through to
`geometry_predicates::incircleadapt`, which declares every stage's scratch up
front and zeroes two 1152-entry `fin` buffers per call. About 85% of that
predicate's instructions were the memset, not arithmetic.

What won: `cdt/incircle.rs` runs stage A, stage B and the exact zero-tail
return itself, with the crate's public expansion routines in the crate's order
and 96 entries of scratch, and hands only stage C back to the crate. It returns
the same bits as the crate on every path, so the triangulation is unchanged by
construction; a unit test pins that across all three paths. About 23% of the
adaptive calls still reach stage C and pay the full zeroing, which leaves a
further lever if this budget tightens again.

Lesson: when a correctness fix moves an instruction budget, attribute the
increase before calling it inherent. Here the extra work was real but its cost
sat in a dependency's buffer initialisation, not in the geometry. The memset
cost about one instruction per byte zeroed: glibc's ERMS memset uses
`rep stosb` for large blocks, and Callgrind counts each iteration of it. So
memset-heavy code reads larger in instructions than in time, and glibc's memset
strategy makes the size of such a delta differ between hosts. This one measured
+1.28% on the bisect host against +1.04% in CI. Bisect on one host and compare
deltas, not absolute counts. This is an instruction verdict; the paired native
wall-time cohort and the per-commit bisect table are in the PR.

## Opt-in gross host geometry (#8875)

**Default worker-pool path qualified: no material regression within the preset
limits.** Fresh-browser paired runs on Haus, ISSUE_129 and Holter completed with
matching positions, normals and indices byte hashes, express IDs, colours, origins
and mesh/vertex/triangle counts across base and branch. Optional MeshData fields
(materials, shading colours, UVs, textures and geometry classes) were not compared;
complete MeshData identity is not established. The bounded timing scope is
four workers with flat geometry; renderer/GPU upload and enabled gross-mode
performance are not claimed. [Reports, raw samples and reproduction helpers](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/skip-voids-8875/worker-pool/provenance.json)
record source identities, WASM hashes, acceptance thresholds and host checks.

Lesson: more rounds did not fix the original short-model native variance;
matching physical CPU affinity did. Native integer-millisecond subphases still
rounded to zero, so those reports remain inconclusive. Full-viewer runs also
failed GPU initialization/device-lifetime checks on both base and branch.
Neither failure was relabelled a pass: the successful qualification measures
the actual geometry worker pipeline separately and hashes output after timing.
The [earlier rejected native evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/skip-voids-8875/performance.json)
is retained; this is not a speedup claim or a full-viewer qualification.

## Retained qualification runners (#7955)

Viewer first retained frame, built-CLI retained export, browser and native memory
runners, report-only: [retained-qual.md](retained-qual.md).

## Native diff compare (#8351)

**Shipped: the key pass and per-call setup, not the transport.** The warm
handle gap after #8042 was neither the boundary nor content matching. On the
large revision the GlobalId key pass took nearly all native time, hashing and
comparing `JsString` keys and component values through SipHash and two pointer
hops per string. On small models, about 30 µs per call went to rebuilding the
default class families twice, even with no split or successor candidates.
Each JS option key also cost several host crossings, including undefined ones.

What won: a keyed per-process digest cached in each `JsString`, reused by a
pass-through `JsHash` for component maps and the key index; skipping the
head-only component pass when equal cardinality already proves equal key sets;
recording paired head rows instead of re-probing; one process-wide default
family map; sending only set options. Warm handle compare is now at TS parity on
Haus, ahead of TS on large, and about 1.2× TS on demo, where the remaining cost
is boundary encode/decode and reference restore.

What lost: inline small-string storage beside the digest (no measurable gain once
hashing was cheap) and a linear scan for small component maps (faster on Haus,
slower on large). Both were dropped.

Lesson: on this engine, time the passes separately before touching transport.
The cost sat in one pass and one per-call constructor, and both were invisible
in boundary-level splits. Output identity was gated before timing in every run.
These are ordinary interleaved diagnostics, not a protocol v4 cohort; the
[sources, WASM hashes, receipts and per-run medians](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/diff-8351/warm-handle-diagnostics.json)
record the limits.

## Scenoptic-axes viewer levers (`scenoptic-bench.mjs`, 2026-10-31)

Measured on Pop's RTX 4000 Ada with an identical WASM hash per cohort, on the
343 MB Sixty5 model and a 7-file federation. Numbers are in each PR.

**Won: cache reopen (#8438).** Federated models had no cache at all, so a warm
open equalled a cold one. Single-file reopens gain from uploading once on a hit
and from taking two whole-source hashes off the main thread. Adding a federated
model was O(N^2) in copies and GPU batches.

**Won: frame CPU (#8439).** One uniform write per arena page, rather than one per
batch, is why a CPU change also cut GPU time.

**Won: finished-scene snapshot (#8545, #8592, on by default since this PR's merge).** A second warm open
draws the batches it stored, so the complete model appears before metadata
decodes. Its orbit GPU cost matches streaming. A higher post-load CPU figure
was post-load work moving into the settle window: from the open to quiet, it
uses less CPU overall.

**Won, with a cost: one compressed source (#8441).** Memory falls by about a
quarter on a warm open, paid for by a one-off worker deflate after each load. It
leaves settled orbit CPU alone.

**Not the warm-open gap.** Even with all of these, warm geometry takes seconds.
The profile is flat, so more trimming will not close it: the time is the rebuild
itself (streaming, drain, regroup). The next lever is storing the finished batches.

**Measurement traps.** Timer queries move with DVFS on this GPU and the clock
cannot be locked without root, so compare Mcycles. A cold `scene.finalize` is
bimodal in every build including base, so one slow round says nothing. Wait for
post-load CPU to settle before an orbit, or source compaction reads as a
frame-CPU regression.

## C2-perf: opening meshing and extension repeats (ROUTER-21, ROUTER-20, #8385)

**Declined: mesh each opening once (ROUTER-21).** Each opening is meshed three
to six times (body walk, bounds probe and item-mesh probe, repeated by the quiet
planar residual pass), but all of it is a small share of geometry. Even
deleting all opening capture work stays under the 0.5% bar, so no repeat-removal
can pay for its risk.

**Declined: memoise the through-host extension (ROUTER-20).** The extension is
costly, but a byte-safe memo hits only an uncut host with a bit-equal direction,
which is mostly small hosts. The expensive repeats follow an earlier cluster cut
of a large host and must be recomputed.

Measured on ISSUE_129 at base `ea0139026b` with callgrind, cross-checked with a
throwaway counter patch. Counts, estimates, sources and receipts:
[evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/router-21/README.md). Do not re-spike without a
mechanism that removes the body walk or the extension itself, not its repeats.

**#14136 follow-up: skip repeated misses on split slabs.** Each part
receives all openings of the parent slab. Once an opening's body is meshed,
its bounds can prove it is too far from the part to cut it. Classify the first
miss so misplaced openings are still reported and the elemented-wall cut path
is preserved. Skip bounds and item probes for subsequent misses, including
in the planar residual pass. Apply this only above 32 openings per host so ordinary walls keep the
existing cutter merges and diagnostics. The win is on slabs with many parts
that each inherit many openings.

The initial private-model run before #14540 removed empty or sliver output for
parts fully consumed by their openings and changed nine other sliver parts
and one slab's volume by about 1e-6 m³. After #14540 and the first-miss fix, the
maintainer's public comparison reported identical meshes across 147 models.
[PR measurements and maintainer comparison](https://github.com/LTplus-AG/ifc-lite/pull/16051#issuecomment-8268095660).

## C4-14 independent levers (#8341)

**Shipped: one symbolic style-index scan (PROCESSING-SYM-18).** The styled-item
index read the file twice, once per record kind; one scan now records both and
decodes in the old order. Callgrind puts `extract_symbolic_data` roughly a
seventh lower on Haus, HouseZ, dental_clinic, duplex and schependomlaan with
byte-identical symbolic JSON, because entity scans dominate that extractor.
Counts, sources and receipts: [evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/c4-14-symbolic-style/README.md).
Instructions only, no wall-time claim.

**Declined: opening filter allocations (PROCESSING-17).** "Filter after the
metadata phase" no longer has a home: identity metadata is now resolved per
chunk inside the streaming pass, with thread-local uncached decoders, while
the filter must settle skips and the void index before the first chunk. The
remaining levers (allocation-free `glas` matching, handing back the void index
instead of cloning it) moved at most 0.05% of the main thread's instructions
under IgnoreOpaque and 0.015% on the default path, far below the 0.5% bar, with
identical meshes, while the native geometry phase it does not touch moved
+0.04% to +0.05% from code layout alone. Do not re-spike without a mechanism that removes the
per-opening representation decode itself.

**Declined: a common reserve-capped index builder (PROCESSING-19).** No
measurable lever. The browser serial index already carries the 40 M reserve
cap (#8259/C4-11b); native sources from 32 MiB use the paged compact builder;
the remaining `len / 50` reservations bind the cap only above a 2 GB source.
An exact record count would not change the hash table either: Haus (44,249
records against 50,530 estimated) and HouseZ (81,806 against 101,455) round
to the same 65,536 and 131,072 buckets. Sharing the builder is DRY work, not
a performance claim; the browser index must also answer metadata lookups
mid-scan, which the paged builder cannot.

## C4-7b fallback full-file work (#8341)

Verdict: shipped. Instruction counts only, for the slice that reaches the lazy
fallbacks; no worker-pool wall-time or browser memory claim. Output hashes are
identical on six fixtures, merge layers off and on. Counts, fixtures and receipts
are in `tests/evidence/c4-7b/README.md`.

Two kinds of duplicate work remained. With merge layers on, every geometry worker's
parts-to-skip rebuilt the material-layer index with an ungated full scan, even
though the prepass had injected the same index, and then walked the aggregates.
Passing the per-content index and returning early when nothing is sliceable
removes both walks on files with no sliceable buildup, and the index walk on the
rest. `buildPrePassOnce` (remesh, viewer-html, the C4-0 gate) rescanned for type
jobs, then its first batch scanned again for the type plan and the layer index.
Building both pre-passes' columns once from scan spans (`PrepassColumns`) and
installing them on the once path removes all three.

Lesson: an injected column helps only consumers that read the slot. Look for
drivers that rebuild their own input. The keyword-gated indexed-colour and texture
fallbacks remain, because the worker wire carries no spans for them.

## Geometry workers without cross-origin isolation (#13916)

Keep the shared source on isolated pages. Elsewhere a single streaming
pre-pass can feed disjoint jobs to workers with private copies of the same
source. Budget the copies and the pre-pass alongside the WASM heaps. When
even one geometry worker and the pre-pass cannot fit, select single-thread
streaming before copying the source. Otherwise each worker installs its
source once and reuses it for later batches.

In paired Chromium loads the private pool finished ISSUE_129 sooner than
the previous single-thread path. On FZK the first batch arrived later and
total times overlapped. The shared path showed no clear change. Classic
workers on a local file produced the same mesh fingerprints with supplied
bytes and with a compiled module. Measure time to first batch as well as
completion before increasing the pool size on small files.

## C4 default browser worker-pool measurement (#8341)

**Cumulative C4 window neutral within noise; peak memory not strictly at or below base.**
One fresh-WASM, hardware-GPU browser cohort compared main before C4-10a with the
last C4-11b merge: five randomized pairs on three fixtures, identical CPU payload roots
and diagnostic lines. Observed readiness stays inside the base spread on every fixture.
Peak RSS is lower on the CSG model and marginally higher, within spread, on the two small
models. One reporter flag remains: later spatial-tree readiness on the CSG model,
offset by earlier first paint. The window also contains retained and diff commits, so no
single lane is attributed. Both native C4-10b layers show identical counts and no phase
outside noise; the reporter stays inconclusive on sub-millisecond phases. Evidence: [c4-browser-8341](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/c4-browser-8341/README.md).

Lessons: pass `page.evaluate` bodies as source text, because tsx wraps named closures
in a `__name` helper that is absent in the page. Chrome rewrites process titles, so
`/proc/*/cmdline` needs a whitespace split to find `--type=`. A fixture with
sub-millisecond phases makes the native reporter inconclusive by construction.

## Retained diff boundary A3 (#8042)

**Hold: the tested transport changes do not close the retained gap.** Five
fresh-process ordinary comparisons rejected both constructing final entries
during decoding and reusing shared component-name dictionary identities. Neither
consistently improved the complete handle call. Both production candidates were
removed; eager objects, snapshot identities and Map order remain unchanged.

An instrumented WASM split places most cost in native compare/result construction,
with encoding a small share. Native work alone exceeds the requested margin
against the supplied compiled TypeScript oracle in these diagnostics, so removing
transport cannot establish that target. This is not an official cohort or an
acceptance verdict. The [source pins, method, counts, medians and receipts](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/diff-8042/a3-retained-diagnostics.json)
preserve the changed oracle/warm-up conditions and measurement limits.

Lesson: remeasure the cost premise after introducing resident ownership. Keep
unproven boundary rewrites out, and investigate native compare/result construction
under a separately agreed scope rather than broadening a transport task.

## C4-11b content slots and serial metadata index (#7782)

Verdict: native metadata-handoff allocation reduction on the committed bare-map
and type-mode fixtures; no end-to-end worker-pool timing or browser peak-memory
claim. Source-pinned counts and coverage limits are recorded in
`tests/evidence/c4-11b-prepass/README.md`.

Temporary Arc leases eliminate the populated-row metadata copies while keeping
exclusive insertion between callbacks and consuming the same table into final
columns. The lease must drop before scanning resumes; clone-on-write would put
the full-table copy back. Existing sharded Arc columns already avoided this copy
and are credited separately. Unit/RTC fallback can still build its own index.
Content slots share one lazy initialization/publish lock and generate their reset
walk from their declarations; settings and post-load diagnostics keep their own
lifetimes. This result does not qualify the large-file crash band or the viewer's
full worker-pool memory budget.

## C4-11a content-install reset contract (#7782)

This is a correctness change at explicit browser load boundaries. Prepass and
external-index installation now discard all derived state together, while source
bytes and pending finalize finishes keep their separate input lifetime. Worker
columns installed before source bytes remain valid; clearing them from the byte
setter would force rebuilds and lose the prepass's injected plan. Lazy batch
index construction also preserves inputs supplied for that batch.

Verdict: no measured end-to-end worker-pool timing or speedup claim. C4-0
qualifies single-file output, not browser wall time or whole-host memory.
Cache/slot restructuring and the bounded allocation verdict are in the
C4-11b stack (#8328/#8329), the base of this reconciliation; merge qualification
is separate from the source-level description above.

## C4-4b comparison correction and D66 policy (#7782)

The original #8269 standalone qualification compared base with itself and is
invalid. The corrected standalone comparison fails per-phase acceptance; the
cumulative #8286 comparison recovers it. Its quick duplex total exception is
disclosed in the evidence, so it is not blanket strict compliance. Keep exact
figures in the run evidence, not this ledger.

D66 makes native material-layer slicing explicit and default-off. Building an
unused material-layer index on the unsliced path is dead work; gate construction
on the request, while preserving the browser merge-layers policy. Neither this
policy nor the C4-11b allocation-only result establishes worker-pool speedup or
browser peak-memory neutrality.

## C4-10b shared router and batch adapters (#7782)

Verdict: performance unmeasured; no speedup or neutrality claim. This is a
structural refactor around the existing owned production transaction. Keep
native worker caches and browser warm decode/batch-local template choice in the
schedulers; share router arming and decode/type/drain boundaries. The C4-0
contract and real-WASM contracts qualify output preservation, not worker-pool
throughput. Native A/B, browser timing and headed GPU qualification remain unmeasured.

## C4-7a-R shared type geometry plan (#7782)

The shared discovery-span plan passed the native instruction gate against
`241e855cd9` on Haus, duplex, and ISSUE_129 at `e5ab066bbe`. Every phase stayed
within 1.00005, and ordered mesh payload, serialized capture, aggregate
diagnostics, and per-Express-ID identity matched. The source-pinned comparison
is in `c4-7ar-build-r1.json` with the Rust sweep evidence. This is a native
reconciliation verdict; it makes no browser worker-pool timing claim.

Build referenced maps, instantiated types, mapped-item counts, and ordered type
jobs together from discovery spans. Keep the explicit type mode: native exports
suppress instantiated type geometry; the browser emits tagged classes for viewer
filtering and chooses mapped templates within each batch.

## Diff binary boundary transport (#8042)

An ordinary Haus diagnostic of the explicit batch and compact result transport
eliminated fingerprint and model-construction host callbacks, and removed the
per-result-property descriptor calls. Real IFC comparisons and the existing
observable-host and decode-leak suites retained parity. This is a boundary-cost
reduction, not a protocol-v3 acceptance verdict: fingerprint and public warm-call
latency still exceeded the TypeScript arm, including with retained native models
in the diagnostic. Removing callbacks alone does not remove native hashing,
document allocation, result decoding or per-call model construction costs.
The preserved large pair also retained the fingerprint regression and showed
that the warm-call cost scales with model size rather than staying a small
fixed overhead. Release optimization was enabled. Native strings still cache
UTF-8 alongside UTF-16, and dense canonical JSON is materialized as UTF-8 before
the hash consumes UTF-16 again; batching does not eliminate those costs.
Marked batch calls placed most remaining time inside WASM, not JS packing.
A decoded native slice retained byte identity, but spent most computation time
outside final serialization and hashing, in the rest of canonical processing.
Native timer shares are diagnostic proxies, not a WASM phase decomposition.

Bulk CLI, MCP and viewer adapters use the explicit internal snapshot batch;
the end-to-end harness reaches it through the CLI adapter without a protocol
change. Unary functions keep the live host decoder for observable inputs.
Public comparisons reconstruct models because fingerprints can mutate and
getters remain observable; array-identity caching would serve stale data.
Any next retention experiment needs explicit ownership and invalidation, and
must measure the consumer path rather than only a retained comparison kernel.

## Streaming pre-pass trap reporting and metadata snapshots (#8259)

At #8259, metadata snapshots were reduced to populated hash entries instead
of the streaming scan's unused reservation; C4-11b above removes those copies.
The source-backed worker APIs still own a full WASM
source copy; a SharedArrayBuffer view does not avoid wasm-bindgen marshalling.
Model-dependent index fallback and discovery allocations prevent qualifying the
observed large-file crash band. Existing successful large-file loads remain
eligible; OOM-shaped traps after a failed attempt receive actionable context.

Verdict: estimated memory reduction, with no measured end-to-end worker-pool
timing or performance-neutrality claim. Benchmarks were explicitly excluded
from this task. Keep that coverage gap visible; a compact snapshot fixes wasted
capacity but does not establish that a large model fits the browser.

## Retained viewer instancing (#7955 M11-I)

Sharing is confined to byte-equal mapped geometry in the retained viewer.
The existing IFNS pairing verifier checks reconstruction, and small or rejected
groups stay flat. Native and browser witnesses agree on the synthetic mapped
group; the default WASM remains byte-identical to the base. Heavy-model fractions
are report-only comparisons against exact, with rendered occurrences as the
denominator and bounded product windows.

This reduces repeated GPU geometry storage without sharing kernel construction:
every occurrence is still evaluated. No load-time or end-to-end worker-pool
speedup is claimed. Keep the native IFNS axis contract when starting from
Y-up view meshes, and publish each shard with all its product records so Cancel
cannot separate rendered geometry from coverage.

The retained-only viewer timing comparison on `advanced_model` is incomplete.
The base load reached first-visible scheduling but stalled before completion;
the approved bounded replacement timed out in fleet admission before execution.
There is no qualified timing or performance-neutrality verdict. Bound whole
browser operations, including trace reads, rather than relying on a timeout
checked only between awaits. First-visible scheduling is not GPU completion.

## C2-3 mapped admission and drop reporting (#7781)

The ROUTER-13, ROUTER-15 and ROUTER-19 consolidations passed the local native
instruction gate against main at `863501ff76` on Haus, duplex and ISSUE_129.
Geometry counts, ordered mesh bits, serialized output and aggregate diagnostics
matched exactly. The measured implementation is `a95d4f4da3`; source pins,
per-phase comparisons and qualification receipts are in `c2-r2-final-r1.json`
with the coordinator's Rust sweep evidence. This is a native reconciliation
verdict, with no elapsed-time or browser worker-pool claim.

Share mapped-transform resolution and scaling at admission, keeping matrix
capture at its existing consumer boundaries. Both public placement APIs can
reuse the scaled resolver after their existing unit admission and strict
precheck. A shared mapped-drop report boundary must preserve counting policy,
parent truncation, scope restoration and event ordering. Moving a diagnostic
also changes its default tracing target: keep the original targets explicitly.
The full mutation oracle exercises default and observability witnesses and
verifies they pass again after source restoration.

## C2-5 prism directions and shared parity ray (#7781)

The remaining prism clustering caller and shared ray direction passed the local
native instruction gate against main at `169c75f39e` on Haus, duplex and ISSUE_129.
Geometry counts, ordered mesh bits, serialized output and aggregate diagnostics
matched exactly. Source-pinned comparisons and proof receipts are recorded in
`c2-r3-build-r1.json` with the coordinator's Rust sweep evidence. This is a native
reconciliation verdict, with no elapsed-time or browser worker-pool claim.

The prism detector keeps its own strict cosine threshold and already-normalized
vectors. Sharing first-fit clustering must retain unweighted first representatives,
iteration order and the pre-push limit that permits 65 clusters. The box/wall
cosine policy is different: substituting it is caught by the compiled mutation
oracle. Array-to-vector conversion preserves the normal bits and the three-product
dot order; the independent legacy-loop sweep covers threshold neighbors, the cap,
zero and nonfinite normals. Neither normalization nor existing callers changed.

## C2-6 probe wrapper traversal (#7781)

The shared single-chain wrapper driver passed the local native instruction gate
against `93cc587c79` on Haus, duplex and ISSUE_129. Geometry counts, ordered mesh
bits, serialized output and aggregate diagnostics matched exactly. Qualification
receipts and per-phase comparisons are in the coordinator's `c2-6-build-r1.json`.
This is a native reconciliation verdict, with no elapsed-time or browser claim.

A first-item probe is not `NestedMaps::FirstChain`, which follows the first mapped
item after visiting ordinary siblings. Keep probe cardinality, boolean admission,
absent versus identity transforms and the leaf-inclusive depth bound explicit.
Layers retain their uncapped boolean chain and unrotated leaf admission. Sharing
ProductShape selection must also preserve the opening probe's unchecked shape
type and the rectangular probe's narrower body-only filter.

## C2-5b void rays and frames (#7781)

The shared array ray/triangle helper and first-fit face-normal clustering passed
the local native instruction gate against main at `f6961be929` on Haus, duplex
and ISSUE_129. Ordered mesh bits, serialized output, geometry counts and aggregate
diagnostics matched exactly. This qualifies the reconciliation on those fixtures;
it makes no elapsed-time or browser worker-pool claim. Source-pinned counts,
identity witnesses and commands are recorded in `c2-5b-build-r1.json` with the
coordinator's Rust sweep evidence.

Keep each ray caller's determinant floor and barycentric slack, including the
inclusive range check's NaN rejection. Normal clustering must preserve first-fit
order, antiparallel flips, weighted arithmetic and the box classifier's early cap.
Independent legacy-body comparisons cover these distinctions; a compiled mutation
of the ray parameter makes the new parity assertions fail. Cohesive frame and
parity modules fit below the module-size limit without growing the void driver.

## C2-5a void cutter vocabulary (#7781)

The borrowed `Cutter` projections and shared admission helpers passed the local
native instruction gate against the C2 walk-lane base on Haus, duplex and
ISSUE_129. Mesh payload bits, serialized output, counts and aggregate geometry
diagnostics were identical. This qualifies the reconciliation on those fixtures;
it makes no elapsed-time or browser worker-pool claim. The source-pinned counts,
identity witnesses and commands are retained in `c2-5a-rebuild-r1.json` with the
coordinator's Rust sweep evidence.

Preserve each caller's arithmetic when sharing guards: sequential admission and
engulf stay in f32, while the wider paths subtract mesh extents in f32 before
widening. Diagonal world bounds widen before adding the f64 origin; local bounds
omit that origin. Keep the newer execution-owned consumed-host protocol. These
distinctions, rather than a change of strategy or precision, let the vocabulary
move without changing output. Frame-changing mesh rebuilds use a crate-private
helper because `rebuilt_like` retains bounds under an unchanged-extent contract.

## Retained cutter foundation (#7955 CUT-0)

This slice adds conservative bounds and derived cutter construction behind the
retained feature, with no retained product admission or optimization claim.
Default exact output and wasm byte identity are separate acceptance checks;
source-oracle timings are diagnostics, not an end-to-end performance result.

## Symbolic extraction label allocation (#7914, #7779)

Local Callgrind diagnosis of the P2 symbolic extractor on louistrue-pc found
lower extraction instruction counts than its base on Holter and all three
controls. The canonical placement walk saves work overall; its matrix cache,
leaf reads and full-frame composition do not establish the reported wall-time
regression's cause. Common entity scans dominate Holter's extraction.

Borrowing product and representation labels during the walk removes temporary
string allocation, including for products with no symbolic representation.
Emitted primitives still own their labels. This reduces extraction instructions
on Holter, Haus, duplex and ISSUE_129, preserving each P2 payload byte for byte
and Holter's base payload. Placement, projection and refusal semantics stay intact.

A registered paired symbolic wall-time cohort on Pop (hash dispatch in both
arms) was voided by its own host monitor: agent sessions and the T3 server were
active on the host for most of the run. It is recorded as invalid, not as a
pass or a fail. The maintainer accepted P2 on 2026-10-27 on the instruction
evidence: extraction instructions are lower than the base on all four fixtures,
Holter's payload is byte-identical, and pinned local timing pairs show no
regression beyond their noise. This is not a measured wall-time qualification.
Do not replace P2's geometry corrections with approximate identity shortcuts to
chase a wall-time bound. The source-pinned local diagnosis is
`p2-holter-overhead-r1.json`.

One place to answer "where does load time go, and what is the biggest lever?"
for both the **native** Rust pipeline (CLI/server/exporter) and the **WASM**
viewer path. The two run the *same* Rust code (`process_geometry` ->
`produce_element_meshes`), so native profiling finds the algorithmic hotspots
that also dominate in the browser; the WASM-only concerns (per-worker file
re-decode, no threads, memory bandwidth) are orchestration-level and are read
off the viewer's own telemetry (below).

## Official resident-handle diff cohort v4 (#8042)

**Unmeasured: the sole official submission failed in admission.** Pop job
`bbba5197-1036-496f-8e95-344c9a95066f`, storage task
`issue8042-v4-cohort-3ac58cbc`, exhausted the worker's one-hour admission wait
while existing ordinary work drained. The project command never started;
there is no `result.json`, no timing samples, and no cold or warm performance
verdict. The requested execution timeout was 10,800 seconds; that does not
extend the admission deadline. At that stage, no rerun or second submission was made.

The frozen cohort used TS base `a3641a732a63beac0f90718d86d33585409faa33`,
Rust candidate `37d9ff187a38c69d9bafe15f072a76b13f655b13`, and harness
`d6568fa392d463f1f168c296a78b38bcc0aa858a`. Both preparations passed and their
publications verified. Untimed preparation identity passed for demo, Haus and
the frozen large revision across all three option shapes. Those proofs do not
establish measured-cohort identity or performance acceptance.

Lesson: distinguish the execution timeout from the worker admission deadline.
An exact-once cohort can consume its only submission while waiting for active
foreign work; preserve that original failure and report it without fabricating
a verdict or quietly rerunning. See the [issue result](https://github.com/LTplus-AG/ifc-lite/issues/8042)
and the original job receipt in the storage task's verified evidence.

## Authorized resident-handle v4 recovery (#8042)

**Inconclusive: the measured cohort is noisy.** Pop benchmark
`afe5139a-662a-4e37-9e82-a0ed16cc03ef`, task
`issue8042-v4-cohort-r3-3ac58cbc`, completed every cold and resident-handle
endpoint and passed exact output/reference identity for demo, Haus and the
frozen large revision across every option shape. All cold confidence bounds
meet noninferiority and all warm confidence bounds meet their absolute budgets.
Demo's warm candidate spread exceeds the predeclared noise limit, which blocks
a clean pass. Do not advertise performance acceptance or infer a regression
from the report-only warm ratio against TS. No further cohort was submitted.
The table and preserved raw evidence are linked from the [issue result](https://github.com/LTplus-AG/ifc-lite/issues/8042).
Canonical publication failed at vault ingest, and the bounded free-vault wait
expired. The original job remains `evidence_pending`; raw results and a compact
evidence bundle are preserved on Pop and locally. Lifecycle closure is
requested, but workspace release remains blocked until publication verifies.

The new active task used separate admission and output paths while reading the
original verified preparation arms and frozen protocol in place. Both original
lifecycle task locks stayed held through queueing and execution. The original
failed receipts, admission binding and closing task records remained
byte-identical. Exclusive benchmark admission followed the natural host drain;
capacity and idle guards were unchanged.

A preceding authorized recovery (`e9c01af8-b940-4e63-a444-6cec7cd04b4e`)
failed before registration because its task already had a closure request.
A fresh ordinary preparation (`e968e69f-521e-47ad-bc82-87a04cf440cd`)
then failed capacity admission before project execution; its failure evidence
is verified. Neither produced timing samples. The subsequent read-only recovery
reverified the original build attestations, source/path bindings, runtime,
fixtures and untimed identity proofs before its sole submission.

Lesson: an active lifecycle state does not admit a producer after closure is
requested. Use a new owner and protect reused verified inputs for the entire
queue and run. A sub-budget interactive endpoint can still violate the declared
noise rule; preserve that limitation instead of relabelling it as a clean win.

## HiDPI navigation and synchronous capture (#6709, #8089)

**Functional qualification passes; performance is mixed.** The physical NVIDIA
FZK comparison includes DPR1 control, counterbalanced cap-only pairs, transition
frames, exact shared runtime bytes, unchanged geometry and CSS picking, and
full-quality PNGs with navigation/idle restoration. The capped DPR2 arm lowers
GPU queue-completion latency, while median/p95 rAF cadence stays unchanged and
maximum intervals become worse around settling. Do not advertise a frame-rate
gain or hide the transition tail. Queue completion is not isolated GPU time.

The capture repair must copy pixels synchronously after its own render: waiting
for GPU completion or another animation frame can let presentation discard the
WebGPU drawing buffer. An asynchronous reader can recreate that bug despite a
generic synchronous-looking signature, so reject promise-like types/results
and consume refused rejections without poisoning the next capture. A real
lifecycle regression and visible model PNG establish more than dimensions alone.
[Original cohort, compact traces, images and reviewed verdict](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/hidpi-navigation-6709/native-20261023/result-20261024/reviewed-verdict.json)
retain the measured limitation and the collapsed-sidebar scope. This establishes
no loading-regression resolution for #6516.

## One element per rayon task in the element loop (#8094)

**Shipped: the element `par_iter` uses `with_max_len(1)`.** A large void-heavy
model, converted through an embedder's single-chunk export, ended with a long
single-core tail inside the element loop: rayon had handed one thread a range of
several void-heavy elements, which it ran in sequence while the others idled.
Single-element tasks let idle threads take the rest. In `perf_probe` only the
heavy CSG tower (Holter) gains; the large model's win shows only through the
embedder. Output is unchanged at every thread count tested.

Lesson: when cores go idle while a parallel loop is still running, check rayon's
task granularity before the kernel. In a profiled embedder run on `76d38b1243`,
ordering the jobs heavy-first without `with_max_len(1)` did not remove the
tail: rayon packed the heavy jobs into one thread's first range instead.
`perf_probe` and an embedder's export can split the work differently, so
measure the embedder too.

## Native opening counts as a scheduling hint (#13918)

**Rejected. Keep the one-element Rayon tasks from #8094.** On ISSUE_129 the
last two workers spent most of their time on very different products. Slab
`#12381` reaches an expensive final cluster of residual cutters. Wall
`#61300` has just one opening handled on the planar path. Its job also includes
two clip operations and substantial allocations. It takes as long as the slab's.
Counting `IfcRelVoidsElement` relationships misses that wall and promotes
several cheap slabs.

The native experiment let workers pull individual jobs in descending opening
count, writing each result back to its original slot. It left cut-cache groups
alone. Ordered mesh fingerprints and diagnostics matched, but the queue did
not shorten the ISSUE_129 tail reliably. The lower peak RSS on some files
deserves a separate test of how the pass collects meshes. The experiment
changed both scheduling and collection, so it cannot isolate that effect.

On Linux, build `cargo build --profile profiling -p ifc-lite-processing
--example native_memory_probe` and run the example with a model path and
`full`, `batched` or `stream`, each in a fresh process. Compare the last two
to isolate retention at fixed batch size. On advanced_model, peak memory
arrived during geometry and dropped substantially when the sink kept only
per-product hashes. On schependomlaan, more of the peak was already resident
after pre-processing. Check the product digests before comparing memory.
Use `perf_probe` for timings since the memory probe hashes inside the sink.

## Consolidation certificates restore the instruction ratchet (#7943)

**Measured reduction in exact geometry work; unchanged instruction ceilings.**
The scheduled lane reported correctly: a correctness repair had increased work
past its geometry budget. The accepted optimization reuses shared segment
orientation signs, rejects strictly separated boxes before predicates, and
proves zero source-plane height span for already certified singleton or exactly
coplanar f32 partitions. Other surfaces retain the shared rational certificate;
movement, winding, boundary and refusal contracts remain enforced.

The source-pinned native comparison preserves ordered mesh fingerprints and
failure diagnostics on FZK, ISSUE_129 and Holter. Five-pair native and fresh-process
hardware-browser comparisons find a reduction on the void-heavy model; the
house and heavy tower remain within their measured noise. The browser comparison
uses the repository's fixed base-first order and the preceding baseline, so it
retains position bias and does not qualify final-bundle latency after unrelated
upstream export additions. Current-head hosted gates and the actual lowering
workflow on merged main remain separate acceptance checks.

Lesson: profile the retained correctness fix before accepting its cost. Avoiding
repeated exact constructions and predicate evaluation recovered the budget
without changing geometry or raising a ceiling. Integer millisecond phase fields
cannot qualify a sub-millisecond phase: the accepted native experiment captures
existing durations at higher precision on both sides and retains every reporter
and host guard. A stale identical binary, a zero-resolution timing campaign,
missing tooling and a Turbo-restored WASM artifact were rejected and preserved.
Numerical observations, scope, source applicability and evidence references are
in [the qualification record](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/issue-7943/performance.json).

## Independent diff WASM payload (#8042)

**Size verdict: keep diff exports outside the geometry engines.** Embedding
comparison bindings into the shared geometry module exceeded its transfer-size
ratchet. A separate `rust/diff-wasm` target restores the default geometry
bundle below the unchanged ceiling and lets explicit diff initialization load
only the comparison engine. Default and retained geometry modules exclude diff
exports. Actual-WASM tests verify independent memories and that retained diff
models survive geometry initialization. This is a packaging result; full
facade startup, marshaling, and end-to-end timing qualification remain open.

**Timing protocol:** [diff-e2e v3](./diff-e2e.md) replaces the oversized frozen
cohort with six balanced seeded pairs on demo, Haus and the preserved large
controlled revision. Cold lifecycle and retained-input public calls include the
production boundary costs; full identity is a separate hard gate. Pointwise
paired bootstrap intervals use a 1.10 margin and flag spread above 20%. Standard
exclusive idle admission replaces per-process classification. This is protocol
preparation, not a measured performance verdict; record the actual verdict here
before consumer cutover.

## Shared record discovery (C4-5, #7782)

Structural refactor; no wall-clock speedup claimed. The original instruction qualification was invalid: Cargo reused the base
probe for the branch after archive extraction preserved old mtimes. Fresh
branch builds exposed instruction regressions despite identical geometry.
Keeping the record predicate inline and classification lazy for index-only
shards lets the shared discovery owner preserve the existing hot-path work.
The qualification uses the C4-4b identity runner; it is not a browser timing result.

Round-two lesson: carrying the geometry-admission reason through the hot
`Discovery::observe` return changed code generation and regressed the default
instruction gate. Replacing the quick-only name lookup with a resolved-type
predicate also regressed that gate. Retain `Option<IfcType>` and the original
quick-only name lookup: quick metadata pays one additional classification per
admitted job, while the default path avoids carrying a reason tuple.
This is a deliberate scope tradeoff, not a quick-metadata optimization.

Fresh-build verdict: every default pipeline phase meets the exact-base gate
on Haus, duplex and ISSUE_129, with counts, serialized captures, payloads,
diagnostics and per-element data identical. Dispatch span collection only for
classes that can contribute spans, and inline the shared admission/classification
helpers so extraction does not add call overhead. Force source freshness when
switching archived revisions in a shared Cargo target; a fast Cargo success
alone does not prove the branch binary was rebuilt.


## Remote near-plane recovery (#7633)

**Correctness repair; end-to-end browser timings remain within measured noise.**
The current-base interleaved comparison preserves native ordered mesh fingerprints
and complete browser CPU geometry payload hashes on FZK, ISSUE_129 and Holter.
The accepted hardware-browser cohort completes five pairs per fixture with four
workers, qualified idle conditions, and no GPU errors or device losses. Native
phase timings remain descriptive; the worker-pool verdict comes from the browser
report with its unchanged noise thresholds. This establishes no speedup.

The failed software-adapter and Vulkan presentation campaigns remain evidence,
not replacement samples within the accepted cohort. The diagnostic lesson is
that hardware selection and offscreen pixel readback do not establish canvas
presentation: Vulkan external-memory import failed on both model arms despite
an offscreen pass. A canvas-specific reproduction isolated the browser backend
configuration; routing Vulkan through ANGLE fixed it without driver changes.
The separate fresh cohort rejects every uncaptured GPU error. Exact source pins,
artifacts, numerical observations and prior failures are retained in
`tests/evidence/issue-7633/current-performance.json`.

## Supported convex thin patches (#8047)

**Correctness repair; native timing inconclusive.** Interleaved base/branch
probes on FZK, ISSUE_129 and Holter preserve mesh, vertex and triangle counts
(count identity, not a content hash). FZK and Holter baseline spread exceeds
the reporter's noise gate despite an accepted idle-host sample; ISSUE_129's
geometry and total changes remain inside the measured spread. This does not
establish a speedup or performance neutrality. The certificate walk adds work
only on inputs containing needles. Lesson: complete healthy boundary support
alone also retains deliberately cleaned tiny openings; require strictly convex
internal ridges and keep the physical-unit cleanup regression alongside the
thin-floor closure witness.

**Consumer-boundary follow-up (#8057).** Local exact closure is insufficient
when the next consumer deletes the retained faces after conversion to metres.
The Office regression demonstrated that source operand cleanup can undo a
closed rescue before an analytic opening cut. Connected subtractive-operand
rescues now also check the existing cleanup predicate in physical units;
finished void results keep their closed-subgrid contract. The additional copy
and scan are confined to connected-patch candidates. Rejecting a connected
patch must retain the previously certified isolated-cell baseline; removing
both policies also regresses real Office hosts.

Performance verdict: not measured. The exclusive benchmark host was occupied
by foreign WASM validation and PC timing is disabled. No replacement cohort
was submitted and no neutrality or speedup is claimed; the earlier
inconclusive measurements do not qualify this follow-up.

## Geometry platform migration slices (#7955)

**E1 element planning/execution (#8044): mixed phase timing, no measurable
end-to-end change.** An exclusive, interleaved comparison of `1400b53b24` against
`9b68e212de` on ISSUE_129 and Holter left geometry and total time within the
base's timing spread; mesh, vertex and triangle counts matched every round.
Holter's lookup phase was slower beyond the reporter's noise floor. That phase's
source is unchanged by E1; binary layout is a possible explanation, not a proven
cause. Accept this small phase tradeoff for the shared planning/execution seam,
without claiming a speedup or complete timing neutrality. The initial FZK run
was too noisy, and ISSUE_129's lookup phase remained below timer resolution, so
neither report certifies every phase unchanged. CI's instruction/bundle ceilings
and committed-reference geometry parity pass without a ceiling increase. Lesson:
inspect the per-phase results even when an unresolved timer makes the report's
overall verdict inconclusive, and distinguish matching output counts from a
content hash.

**Behaviour-preserving refactor slices; measured neutral.** Each slice is a base-vs-branch
`scripts/perf/ab.sh` run (interleaved, order-balanced, 7 rounds) on the large corpus models
O-S1-BWK-BIM (327 MB), Holter (169 MB), ISSUE_098 (68 MB, georeferenced), ISSUE_068,
schependomlaan and ISSUE_129 (CSG). FZK was dropped from timing: its ~47 ms total sits at timer
noise and made every run "too noisy"; its mesh/vertex/triangle fingerprint still matched.
Lesson: small fixtures cannot certify neutrality for per-element ownership changes; use the
large corpus, and treat a lone single-fixture excursion as a rerun trigger, not a verdict.
A main-vs-main control on the same harness shows no parse bias (−0.8%…0.0%), yet slices that never
touch parsing move the parse phase by about ±2% in both directions (B3 +1.5%, B5 +1.9%, C4 −0.7%, B2 −0.5%):
with LTO and `codegen-units = 1`, editing geometry code shifts the layout of unrelated parse code. Judge a
slice by the phases it changes and by output identity, not by a ±2% move in an untouched phase.

| Slice | Fingerprints (6 models) | TOTAL deltas vs base (noise) | Verdict |
| --- | --- | --- | --- |
| C2 #7969 boolean operand seams | identical | BWK +1.1% (±2), Holter −3.2% (±30), ISSUE_098 +0.7% (±10), ISSUE_068 −3.3% (±15), schependomlaan +2.3% (±4), ISSUE_129 +1.8% (±6) | neutral: no phase outside noise |
| B2 #7960 tessellated plans | identical | BWK 0.0% (±1), Holter −0.1% (±9), ISSUE_098 −2.5% (±8), ISSUE_068 +0.3% (±13), schependomlaan −1.0% (±4), ISSUE_129 +0.2% (±5) | neutral: no phase outside noise |
| A2 #7957 owned element scopes | identical | BWK −0.8% (±5), Holter −3.0% (±10), ISSUE_098 −3.2% (±9), ISSUE_068 0.0% (±14), schependomlaan −0.6% (±4), ISSUE_129 +0.9% (±8) | neutral: no phase outside noise |
| B3 #7961 faceted BRep / surface-model plans | identical | BWK 0.0% (±3), Holter −7.5% (±13), ISSUE_098 +0.9% (±10), ISSUE_068 −3.5% (±15), schependomlaan −0.6% (±6), ISSUE_129 −1.3% (±10); peak RSS unchanged (Holter ~0.90 GB, BWK ~0.77 GB, base = branch within 0.3%) | neutral: no phase outside noise; face buffering adds no peak memory |
| B1 #7963 primitive/extrusion plans | identical | BWK −0.8% (±6), schependomlaan −1.0% (±12), ISSUE_068 −3.5% (±28) (11-round rerun; first 7-round run flagged schependomlaan +4.3%, not reproduced) | neutral: no phase outside noise |
| C4 #7966 material layer slicing | identical | BWK −0.4% (±1), Holter −0.8% (±9), ISSUE_098 −3.1% (±14), ISSUE_068 +1.5% (±21), schependomlaan −1.6% (±6), ISSUE_129 −0.9% (±4) | neutral: no phase outside noise |
| B4 #7964 revolved/swept plans | identical | BWK +2.8% (±2), Holter +1.5% (±12), ISSUE_098 +0.4% (±28), ISSUE_068 −5.7% (±32), schependomlaan +3.2% (±8), ISSUE_129 −1.3% (±6) | neutral: geometry within noise; BWK total is the untouched parse phase (+3.2%, layout jitter) |
| B6 #7965 alignment/sectioned plans | identical | BWK +1.7% (±2), Holter −5.7% (±20), ISSUE_098 +4.8% (±16), ISSUE_068 +2.9% (±18), schependomlaan +1.0% (±6), ISSUE_129 −1.0% (±31) | neutral: geometry within noise; BWK total is the untouched parse phase (+3.2%, layout jitter) |
| B5 #7971 advanced face / spline / structural plans | identical | BWK +1.8% (±1), Holter +2.8% (±17), ISSUE_098 −2.0% (±11), ISSUE_068 −3.7% (±15), schependomlaan −0.3% (±6), ISSUE_129 +0.3% (±6) | neutral: geometry within noise; BWK total is the untouched parse phase (+1.9%, layout jitter) |
| A1 #7956 core execution ownership | identical | 11-round rerun: BWK +1.4% (±4), schependomlaan +1.3% (±6), ISSUE_068 −4.0% (±11); deterministic FZK instruction counts vs main: parse −0.02%, entity-scan −0.06%, total +0.03% | neutral: the only slice touching the decoder; its ±2% parse timing is layout jitter, instruction counts unchanged |
| D1 #7994 execution resource accounts | identical | BWK −1.4% (±3), Holter +3.2% (±19), ISSUE_098 −0.2% (±16), ISSUE_068 +11.8% (±31), schependomlaan +1.9% (±8), ISSUE_129 +1.4% (±6) | neutral: with no account installed the path adds one thread-local read per merge/element; every delta sits inside its noise band, and the ISSUE_068 excursion matches its ±31% spread |
| C3 #7996 boolean/CSG continuation | identical | BWK +0.9% (±4), Holter +1.7% (±22), ISSUE_098 −3.9% (±12), ISSUE_068 −0.9% (±22), schependomlaan +1.3% (±4), ISSUE_129 (CSG) +1.4% (±7) | neutral: heap frames replace native recursion on every boolean/CSG operand; all deltas inside noise, including the CSG-heavy ISSUE_129 |
| C1 #7995 source-free construction graph | identical | BWK +3.2% (±2), Holter −3.6% (±13), ISSUE_098 +0.5% (±11), ISSUE_068 +2.7% (±16), schependomlaan +1.0% (±4), ISSUE_129 +1.0% (±7) | neutral: parse +3–4% on four models is layout jitter (C1 touches no parser code); deterministic FZK instruction counts vs main 92672d1a0a: parse +0.02%, geometry −0.004%, total +0.001%; synthetic 300-wall BrepWithVoids-cutter fixture (480 void subtracts) geometry +0.1% (±5) |
| C5a #7991 opening telemetry transaction | identical | BWK −0.3% (±3), Holter −0.3% (±16), ISSUE_098 −2.1% (±13), ISSUE_068 −0.8% (±19), schependomlaan +0.6% (±7), ISSUE_129 −1.2% (±5) | neutral: the per-event thread-local borrow on the opening paths is below noise on all six models |
| F1a #7992 analytic original-source capture | identical (6 models; meshing path untouched) | meshing A/B within noise; analytic export (`extract_extrusion_definitions` / `extract_analytic_quantity_sources`, 2×7 interleaved): unconditional capture measured +3% to +24%, so capture is now opt-in (`analytic::with_source_capture`); default path +0.7% to +1.1% on every model (IQR 0.4–2.4%) | neutral on the default path after opt-in; a consistent ~1% residual on analytic export remains below the 2% bar |
| F1b swept-disk directrix source | identical (output SHA-256 on 6 models) | analytic export default path (definitions / descriptions / quantity sources, 7 interleaved rounds vs 78d7bd9cf5): worst +0.27%, most −0.2% to −2.3% (IQR 0.3–3.9%) | neutral: capture is opt-in (`with_source_capture`); the default walk records nothing |
| D1b #8002 cache residency ownership and typed resource stops | identical | BWK +1.0% (±3), Holter +0.7% (±30), ISSUE_098 −1.9% (±10), ISSUE_068 +0.5% (±23), schependomlaan +0.6% (±7), ISSUE_129 +0.1% (±4) | neutral: with no account installed, one thread-local read per cache publication/lookup; geometry within ±2% on every model |
| C5b opening source probe/classifier | identical | BWK −1.7% (±3), Holter +2.5% (±18), ISSUE_098 +0.7% (±12), ISSUE_068 −1.5% (±17), schependomlaan −1.6% (±5), ISSUE_129 −1.7% (±5) vs D3 base c282c7bebf | neutral: owned classify/probe on every opening host, all deltas inside noise |
| C5c opening gateway cutover | identical | BWK +1.2% (±8), Holter −0.4% (±9), ISSUE_098 +2.9% (±33), ISSUE_068 −3.1% (±55), schependomlaan +0.3% (±11), ISSUE_129 +1.1% (±14) vs C5b | neutral within noise; fingerprints identical on 6 models and 122/122 corpus models; deterministic FZK instruction ratchet is the strict check |

## Recovering rejected cuts on touching shells (#10512)

Manifold-gated recess cuts can fail when adjoining wall bodies leave internal
faces in the merged host. The retry certifies complete consecutive shells,
unites them without losing volume, and cuts with the original recess depth.
The shell scan runs only on a gate rejection. Builds without the manifold gate
keep the existing void routing.

## Opening unions after element budget exhaustion

**Large speedup and far fewer open edges on the dense opening host; output bit-identical on ordinary models; worker-pool timing inconclusive.**
Against `main` `681c1d9dfee2`, `dense4-4` ran far faster with far fewer open
edges and replaced kernel errors with explicit `OperandTooLarge` fallbacks.
`AC20`, `ISSUE_129`, and `Holter` remained bit-identical; interleaved
worker-pool timing ran on a loaded host and is recorded as inconclusive. A refused slab fusion can spend the element allowance.
Returning that work lets each overlapping cutter split the previous cut's
already torn mesh. A limit on fusion size misses small sets of intricate
outlines. Keep the work charged, stop speculative unions and disjoint
batching once the element is exhausted, and leave each remaining opening
to the existing diagnostics and guarded fallback. A single operation
reaching its own limit still leaves later cuts eligible. Check closure,
failed cuts and mesh identity alongside worker time before claiming a win.

The split-slab refund still applies to ordinary refusals. In particular,
different extensions of through-openings can put the step outside the host.
Depth alone is ambiguous on a wedge. After a stack exhausts the element,
withhold pending refunds only when a contributing cutter cap lies in local
material. Require a closed host, agreeing inside rays and clearance from
the surface at a cap triangle centre. Keep the refund if the bounded search
finds no witness. Compare the wedge, through slab and recess together.

## Exact rectangular opening union (#7941)

**Native attribution complete; browser qualification remains pending.**
Approximate box merging filled authored gaps and steps. Candidate discovery can
retain a broad tolerance, but merging requires exact coincidence on the other
two axes and genuine interval contact. The native base-versus-branch campaign
completed on the small model, void-heavy regression, tower, school and large
architectural model. Each side produced a stable ordered mesh fingerprint;
only the small model retained the same complete output across the pair. The
other changed outputs still require physical accounting. Native timings do not
qualify end-to-end worker-pool behavior.

The separate hardware-GPU browser campaign stopped during base-only controls
after trusted input interfered with loading. Vulkan external-image import errors
were also observed. No branch sample or completed comparison exists for that
campaign. Preserve failed controls separately; use an isolated browser and
retain the real adapter, rendered-frame, asset, payload and stability checks.

## Sloped coincident-sided differences (#7292)

**Restored-O3 frozen-pair qualification complete; workload-dependent cost.**
The [completed evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/issue-7292/final-43ec-qualified-runtime.json)
binds fresh interleaved worker-pool comparisons on the small model, the void-heavy
regression fixture and the larger tower. Exact flat typed fingerprints and
canonical instanced metadata match on the small model and tower. The void-heavy
fixture changes cut outputs and has a measurable runtime cost; passing the
existing coarse regression gate does not establish neutrality. Current-main
native, Clippy, root consumer, actual viewer/WASM and approved size checks retain
their separate execution source and command scopes.

Fixed inherited affinity for owned native Chrome, recorded physical-processor
counters, a user-approved integrated CPU budget and stable same-source controls
made a reproducible comparison possible without stopping other work. This is
not an OS-exclusive reservation or whole-host idle claim. Large-model uploads
use the same canonical file input through native CDP, with the whole staged IFC
verified and cleaned. Complete raw output is exported in bounded chunks after
timing; transmitting JSON text avoids Playwright recursively wrapping every
number. Every actual JS/WASM response and every flat geometry buffer still
requires full verification. Failed attempts remain separate and unused. Lesson:
separate setup/collection cost from the authored worker-pool interval, keep
actual byte coverage, and report correctness costs honestly. The approved engine
ceiling keeps its original relative tolerance; its restored-O3 runtime condition
is now fulfilled for the measured pair.

The following measured Os disposition and attribution limits are historical.
The independent native attribution campaign was incomplete after host admission
refused a later sample. Earlier failed browser attempts and cleanup failures
remain preserved.

The measured branch ships LLVM `Os`, while matched main ships `O3`. The
comparison therefore combines geometry/output changes and build policy. The
trace identifies geometry work and overlapping consumer/frame waiting, but
does not isolate a kernel cause or quantify the optimization-flag effect. Passing
the compressed-transfer gate did not protect runtime cost. Lesson: evaluate size
and end-to-end runtime together; a smaller shipping engine is not evidence of
performance neutrality. The original one-file `O3` restoration fails its original transfer gate and
original generated-types source guard. The generated declaration order is now
committed, and the user conditionally approved a measured engine ceiling with
the same relative tolerance. The fresh restored-O3 official build, types, approved size and root consumers
pass. Fresh functional captures and scoped reporter proof transfers also pass. That historical fresh
end-to-end runtime qualification ended without a verdict: canonical host admission
refuses the campaign after a base-only sample, with no branch sample or completed
pair. The window is released and its authorities revoked. At that stage the performance
condition remained unfulfilled; approval did not erase either original
failure or the measured shipping regression. Native proofs retain their actual
qualification head and only their demonstrated source applicability.

Historical native instruction comparisons improved after short-circuiting proper
crossing tests when an exact zero or same-side orientation proves rejection.
Lookup-only maps and shared projected containment retained emitted ordering.
Those results compared instruction work and mesh counts, not worker-pool time
or full byte identity.

Replacing supported-cell hash collections with wide sorted records increased
the actual compressed engine despite removing hash specializations: new sort
specializations outweighed the removed code. That replacement was reverted.
Do not repeat it on other wide keys without a different mechanism and a real
source-built transfer measurement. Lazy support validation retains conservative
candidate bounds and validates support before constructing an exact point.

Reusing already-read triangle coordinates preserves the classifier's arithmetic
and ordering, but that subsequent historical engine exceeded the transfer
gate. Final artifacts lack usable function names, so a read-only inspection did
not establish that consolidation replay clones large functions. Do not repeat
that attribution or add outlining attributes without evidence. Those historical
finite reporter comparisons passed independently of the preserved browser cleanup
failure; neither proof nor instruction counts supplied a fresh
end-to-end timing verdict.

Replacing paired boundary direction counters with a mask increased the
source-built engine; the prior counters were restored. An isolated build proved
the determinant refactor produced byte-identical WASM, JavaScript and types:
its explicit determinant oracle is called only by tests. Its shared arithmetic
and analytic sign regression are retained without a production-size claim.
Bypassing general-point dispatch at known-explicit plane-weld calls also grew
the engine and was reverted. Fewer source lines, a reused map value type or
simpler dispatch do not establish a compressed-transfer saving.

Earlier coordinated idle windows and safe consumer cleanup did not qualify a complete
interleaved worker-pool cohort under the unchanged host checks. An earlier capture
also exposed a response observer retaining handles across the canonical cold
reload; its correction preserves both navigations and captures setup bytes before
invalidation. Refused campaigns remain separate and provide no timing verdict. On the historical
`80bc1bff69` source, the first browser sample completed its load but could not
complete delivered worker-script byte coverage afterward because a response
handle was unavailable. Installed Playwright code shows worker-session teardown
can invalidate that handle; the failed response URL was not recorded. That
cohort accepts no rows. The separate
native cohort stopped before its first sample when host admission failed. No
retry, missing-body exemption or cached-file substitution qualified either
attempt. That failure required worker-response retention before another accepted
timing campaign; setup-navigation retention alone was insufficient. The historical
completed Os campaign satisfies byte coverage and still records a runtime regression.

Historical untimed native mesh counts and fingerprints match the base for Haus and Holter;
ISSUE_129 changes geometry and reports fewer CSG failures. These fingerprints
exclude instancing, text, material definitions, UVs and textures. Lesson: retain
healthy neighbors in ordinary seam conformance, preserve the baseline replay's
closure checks and budget-failure signals before opening oracle scopes, and
qualify actual worker-pool cost before claiming neutrality.
See the [correctness evidence and performance disposition](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/issue-7292/README.md).

## TL;DR

```bash
# per-phase parse-vs-geometry attribution across the heavy fixtures on disk:
scripts/perf/probe.sh --suite --census

# one fixture, more iterations, JSON for diffing runs:
scripts/perf/probe.sh tests/models/ara3d/schependomlaan.ifc --iters 5 --json > /tmp/a.json

# symbolized flamegraph (opens Firefox profiler) to see WHICH function:
scripts/perf/flame.sh tests/models/ara3d/schependomlaan.ifc

# deterministic per-phase instruction counts (callgrind, single thread):
scripts/perf/instructions.sh tests/models/ara3d/AC20-FZK-Haus.ifc --json
```

Fetch a fixture first if missing: `pnpm fixtures ara3d/schependomlaan.ifc`.

`ab-report.mjs` accepts input rows only with literal `side` values `base` and
`branch`; `--base` and `--branch` set display labels and do not select rows.
It refuses empty, incomplete, or unpaired comparisons before printing a
verdict. Optional phases may be absent for a whole fixture; once supplied in
any sample, they must be present in every base and branch sample for that
fixture. Equal mesh/vertex/triangle counts remain a count check, not proof of
byte identity.

A zero baseline has no defined relative delta or noise floor. Both native and
browser reporters preserve those values as `null`: zero on both sides is inconclusive (below
timer resolution), while an increase from zero blocks a no-regression verdict.
Positive-baseline noise and real-change thresholds are unchanged. The JSON
verdict exposes `inconclusive` and `zeroBaselineIncrease`; each phase records
its direction when the relative delta is defined. Reporter regression tests use
synthetic input, not new performance measurements (#7912).

The browser reporter retains descriptive partial metrics but requires every
sample's metric to be present for a noise-based verdict. A metric absent
everywhere remains optional. Unknown sides, invalid fixture/round/count
identity and invalid supplied timings cannot produce a trusted comparison.
Existing readiness, failed-sample and GPU-loss rules remain binding.

**Instruction ceilings gate kernel and parse work only (#6982).** The
`native-instructions` ratchet (`tests/perf-ratchets/native-instructions*.json`,
0.05% tolerance, FZK-Haus per PR, ISSUE_129 daily) is a blocking check for
per-element kernel, decode and caching changes: callgrind counts follow them
to ~0.1% with run-to-run variance <= 1e-6. It runs `--single-thread` natively,
so it does not see scheduling, threading, WASM or browser-only effects (worker
fan-out, memory bandwidth, GPU); a change in those still needs an end-to-end
A/B (`ab.sh`, the browser rigs below), and a green ratchet is no evidence for it.


## Placement consumer consistency (#7779, #7906)

Historical qualification of the original stack only (through `7cdd67bc3e`):
the recovered stack has changed; its wall-time disposition is under
"Current-main source recovery hold (#7880)" below, and the fresh R-versus-X
result is recorded below. The following verdict is retained as historical
evidence, not a current performance or output-identity claim.

The frozen X3a, R2a and corrective-tail native cohort preserved mesh, vertex,
triangle and per-mesh fingerprint output on Haus, ISSUE_129 and Holter. The
tail stayed within the approved base-relative instruction band in every
measured phase, while R2a exceeded it in duplex preprocessing. Both sides fit
the committed small and large instruction ceilings; that does not erase the
separate base-relative failure. Pool phase timers and wall medians also moved
in different directions, so this is a mixed result with no speedup claim.
The exact source pins, raw sample tables, phase comparisons and limits are in
[#7906](https://github.com/LTplus-AG/ifc-lite/pull/7906).

The separate shared-parent placement harness confirms analytic transforms and
memo reuse through the production resolver and router. It does not measure
throughput. Native instruction counts and this mechanism check do not qualify
WASM worker scheduling or browser load time. Lesson: preserve phase-level
failures and wall-time disagreements even when aggregate instructions and
committed ceilings pass; attribute the retained preprocessing dumps before
changing production work or accepting the regression.

The fresh corrected-X `a806aed` versus R `fde7d3c` native cohort preserves
complete ordered mesh/float/frame/metadata/instance output and all diagnostic
bytes on Haus, ISSUE_129 and heavy Holter. Every timed count and fingerprint
also matches. The stock report flags an adverse Haus parse phase and remains
inconclusive overall; complete-call wall observations have both directions.
Timing neutrality is not established. These are historical, inconclusive
observations for that older pair, not acceptance of a native cost. The exact
current-source performance verdict remains pending, including per-phase
instruction counts and a neutral end-to-end A/B verdict. See the
[retained R comparison](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/placement-7779/recovery-r-native/README.md).

All four original helpers completed, but the original preparation failed its
strict compiler guard when R reused unchanged core from X. A separately reviewed
metadata recovery preserves that failure and distinguishes actual R compiler
commands from transitive X core provenance; the historical core dependency byte
hash was not captured. Fresh witnesses and timing use the retained exact binaries,
not pooled old samples. Lesson: preserve adverse phase evidence and dependency
provenance limitations even when full outputs match. This pair supplies no
standalone-X cost, browser/GPU, speed or neutrality verdict and changes no
acceptance band, baseline or ceiling.

## Generated shader commentary and eager bytes (#7918)

WGSL comments inside generated shader strings survive JavaScript minification
and count against eager viewer bytes. Keep explanations in TypeScript comments
outside the template when they do not need to reach the GPU compiler. Moving
the orthographic visibility explanation out of its generated string restored
the existing bundle allowance without changing any shader operation or raising
a ceiling. The rebuilt viewer and all six GPU witnesses passed. This is a
bundle-size correction, with no model-load or frame-time speed claim.

## Accepted geometry spec parity growth (#11971)

The maintainer approved raising the engine WASM bytes ceiling and the four
FZK-Haus instruction ceilings to the #11971 measurement; values and provenance
are in `tests/perf-ratchets/bundle.json` and `native-instructions.json`. The
WASM growth is the new curved-face trimming, surface meshing, swept-disk joint
and body-tier selection code, the retained face-set warp refusal, and the
#12087 member code merged from main.
The instruction growth is context classification and body-tier prediction in
preprocess, and operand-style and swept-disk work in geometry. Tolerances are
unchanged.

## Native representation context reuse (#12309)

Check the representation type before walking the structural member hierarchy.
Ordinary body shapes then avoid both subtype checks, while mapped, edge, face
and undefined structural shapes retain their routing. Native jobs reuse the
context classification across fresh decoders through the model-scoped worker
guard. The memo follows the exact bytes and index, and invalidation revokes
that job's ability to return it. Reentrant workers use a temporary slot.
Sparse reads retain their miss reporting.

The matched Linux ARM64 instruction probe can show which work the change
removes. The scheduled ceiling was recorded on hosted x86_64, where instruction
mix and code generation differ. Qualify against that ceiling on x86_64 before
treating this change as a repair of the scheduled lane.

The shared-memo span check initially added work to ordinary record decoding,
which exceeded FZK-Haus's lookup allowance. Using the existing span-check
branch for both source bundles and shared memos restored the ordinary call
path. A separate indexed-worker entry reduced duplicate index probes in
geometry but moved enough decoder code to miss both fixture gates.

The geometry-local win came from reusing the quantized vertex ID at repeated
triangle corners during one open-edge count. Interning still follows first
reference order and uses the same quantization grid. The count continues to
include collapsed edges. This removed repeated rounding and hash lookups
without changing the ordered mesh fingerprints. The combined candidate
passed the unchanged FZK-Haus and ISSUE_129 instruction limits on Linux x86_64.

## Accepted eager viewer JS growth (#7759)

The maintainer approved resetting only the eager viewer JS ceiling to the
measurement from [main's ccf60b6bc0 build](https://github.com/LTplus-AG/ifc-lite/actions/runs/38927644281).
The `perf-ratchet-measured` artifact supplies the size and timestamp recorded in
`tests/perf-ratchets/bundle.json`; the independent builds for #7757 and #7758
reproduced the same raw JS sizes. Summing the eager scripts from #7758's hosted
viewer artifact independently reproduced the measurement. The existing tolerance,
entry JS ceiling and approved WASM ceiling stay unchanged.

This accepts accumulated eager-load growth, with no runtime speed claim. Record
acceptance against raw bytes: timestamp-sensitive JS Brotli sizes remain
informational, as documented by the measurer (#7007).

## Accepted engine bundle growth (#7756)

The maintainer approved resetting only the engine WASM transfer-size ceiling to
the measurement from [main's d8c110166a build](https://github.com/LTplus-AG/ifc-lite/actions/runs/38912543766).
That build includes the recent Rust correctness changes; its `perf-ratchet-measured`
artifact supplies the size and timestamp recorded in `tests/perf-ratchets/bundle.json`.
Recompressing the same build's WASM locally with Brotli quality 11 reproduced the
measurement. The existing tolerance and both viewer JS ceilings stay unchanged.
This accepts accumulated bundle growth, with no runtime performance claim.

Treat transfer-size acceptance separately from runtime performance and output
correctness: a size-ceiling update supplies evidence for neither. Future growth
still requires its own measured acceptance or a reduction.

## Published worker asset closure (#7648)

A Node geometry consumer passed while a fresh Vite consumer failed: the geometry
worker pool retained a TypeScript URL absent from its npm tarball. Package build
metadata now uses the same all-module rewrite and independent verification as the
parser; geometry and point-cloud verification checks script targets while their
WASM assets resolve through declared packages. Turbo hashes the shared scripts.

This is a packaging correction, with no runtime speed claim. The baseline browser
artifact cannot bundle, so it supplies no valid browser timing comparison. Real
Node consumer runs before and after produced identical mesh/triangle counts and
byte-identical GLB exports for the committed wall and ArchiCAD FZK fixtures. See
`tests/evidence/packed-workflows/worker-packaging.json`. Keep the external Vite
bundle in acceptance: a Node-only WASM pass cannot prove worker asset closure.

## Oblique partial finishes at a recess floor (#11278)

Deferring a proved partial oblique interface to the exact cut removes the
membrane in the rotated fixture. The source quads must share corners and
the wider projected rectangle must cover the aperture. This keeps the
proof grounded in the source mesh when projected corners differ by f32
rounding.

Meshes matched the base on FZK-Haus, ISSUE_129, Holter, and rvt01.
Timing on the loaded host did not establish a throughput change.

## Several cutting planes: caps and clip cost (#7545)

Browser A/B of `main` against the branch on a real GPU (Chrome 155, NVIDIA Blackwell, WebGPU), production
`vite build` of each side, a **fresh Chrome per sample** on a unique CDP port and throwaway profile, the six
variants (main at 0 and 1 plane, branch at 0, 1, 4 and 8 planes) in a **random order per round** (seeded,
`ab-order.mjs`'s generator), 4 rounds on AC20-FZK-Haus and 3 on a 29 MB heavy fixture of the repo. Each
sample loads the model, sets the planes through the store (Section tool open, 3D cut overlay on), waits for
every cap, then orbits for 370 frames counting what the frame submits.

| model | variant | draws / frame | writeBuffer / frame | submit-to-done median (ms, per sample) | caps ready after (ms) |
| --- | --- | --- | --- | --- | --- |
| AC20 | main, no plane | 26 | 25 | 2.17 (2.26 2.08 2.06 2.44) | - |
| AC20 | branch, no plane | 26 | 25 | 2.44 (2.61 2.42 2.46 2.35) | - |
| AC20 | main, 1 plane | 29 | 26 | 2.54 (2.48 2.03 2.59 2.68) | 40-64 |
| AC20 | branch, 1 plane | 29 | 27 | 2.63 (2.62 2.63 2.66 2.55) | 55-81 |
| AC20 | branch, 4 planes | 39 | 33 | 2.62 (2.86 2.25 2.73 2.51) | 59-119 |
| AC20 | branch, 8 planes | 52 | 42 | 2.71 (3.07 2.60 2.27 2.83) | 107-175 |
| heavy | main, no plane | 302 | 302 | 2.56 (2.56 2.44 2.85) | - |
| heavy | branch, no plane | 302 | 302 | 2.75 (2.75 3.25 1.92) | - |
| heavy | main, 1 plane | 305 | 303 | 2.48 (2.48 2.52 2.43) | 86-122 |
| heavy | branch, 1 plane | 305 | 304 | 2.74 (2.73 3.14 2.74) | 111-164 |
| heavy | branch, 4 planes | 315 | 311 | 3.12 (3.12 3.27 2.31) | 216-265 |
| heavy | branch, 8 planes | 328 | 319 | 2.84 (3.00 2.84 2.64) | 464-712 |

Reading it:

- **No plane and one plane draw exactly what main draws** (draws per frame identical on both models; one more
  `writeBuffer` per frame with a plane). The legacy 96-float uniform block is byte-identical; the per-mesh
  uniform is 128 floats larger, which is the only per-frame cost of the clip with no extra plane.
- Submit-to-done latency (how long the GPU takes after the frame is submitted) is within about 0.1-0.3 ms of
  main at 0 and 1 plane. Branch is at or above main in most pairs; with 3-4 samples per cell, a spread of
  +-0.3 ms inside a cell and a 2-3 ms baseline this is the edge of the noise, so it is recorded as a possible
  small cost of the larger uniform, not as "no change".
- **Each extra plane costs about three more draws per frame** (its cap fill, outline and line passes): 4 planes
  +10 draws, 8 planes +23 on both models, and +0.1-0.4 ms of GPU latency.
- The caps of the planes that are not active are cut on the CPU, off the render path: all caps are ready in
  under 0.2 s on AC20 and 0.5-0.7 s on the heavy fixture with 8 planes.
- What this does NOT measure: frame pacing. The hosted display ran rAF at 30 Hz, so every variant shows a
  33.3 ms frame; only GPU latency and the per-frame counts discriminate. Absolute numbers drift between
  sessions on this machine; only these interleaved pairs compare.

Verdict: no fallback needed. The caps layer ships with every enabled plane capped.

## Printable ASCII STEP escaping (#7363)

Campaign Group worker profiling attributed substantial work to rebuilding
already escaped printable ASCII Names character by character. The canonical
TypeScript escaper now returns its native quote/backslash replacement result
when no control or non-ASCII directive is needed. Shared cross-language vectors
and exact byte/roundtrip controls cover the unchanged directive path. This is
a native authoring/export workload correction, not a browser model-load speed
claim. A worker profile attributes work; isolated native acceptance under the
original deadlines is still required before a qualification verdict.

## Workbench preset controls load on demand (#6926)

The U03 preset controls initially exceeded the eager bundle allowance when
combined with the U02 activity tray, although each branch fit separately.
Loading the sidebar customizer only when opened reduced eager startup code,
but did not by itself clear the combined allowance. The subsequent shared
editor-state chunk separation on main restored headroom for the complete
campaign snapshot without another ceiling increase or tolerance change.
The real activity-bar regression opens the customizer, previews and applies
the coordinator preset, then restores the original layout and keyboard focus.
Reset also retires the saved preset through a small startup gateway instead
of importing the optional preview and placement controls. The mounted
regression reopens customization after Reset and confirms Restore is gone.
This is a bundle-size verdict; it makes no model-load speed claim.
Lesson: measure queued viewer features together, and keep optional editor
surfaces behind their actual entry point.

## Comparison panel loads on demand (#8017)

Comparison filtering initially exceeded the viewer entry allowance. Deferring
only its filter controls did not recover enough headroom. Loading the complete
comparison panel through the shared panel host's existing lazy boundary kept
both raw viewer JavaScript metrics inside their unchanged ceilings. The real
revision-pair browser regression still opens the panel, compares, filters,
frames and reads rendered GPU pixels. This is a bundle-size verdict, with no
model-load or geometry-runtime speed claim. Lesson: defer an optional panel at
its canonical host rather than splitting a small control inside an eager panel.

## Structural counters and long frames per load (#6957)

Sender-side accounting (#6993) now distinguishes actual worker transfer lists
from the host's received-buffer estimate. Both worker trace factories use the
same message meter and publish increments before data messages, so a terminal
transport survives immediate host termination. Parser phase traces also carry
WASM ingress; a successful entity-index handoff avoids that scan. The
[real-model receipt](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/worker-accounting-6993/README.md) records both
the canonical load and a separate actual parser scan. Lesson: receiving an
ArrayBuffer does not prove it was transferred, and flushing before constructing
the terminal message cannot account for that message. This is instrumentation
qualification, with no throughput verdict; GPU count repeatability remains open.

The bounded count cohort (#6993) uses one streaming fragment per mesh, with
mesh-count and index-volume bounds. Actual production FZK/Snowdon pairs
[repeat allocation and static-upload totals](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/count-uploads-6993/README.md)
despite different drain/finalization boundaries. Mutable table writes still
vary, so the shared static-buffer uploader has a distinct counter instead of
classifying all non-uniform writes as structural. Count-mode samples carry a
different workload and are refused by timing/baseline consumers. Lesson:
removing the clock budget does not make arbitrary fragment grouping or mutable
GPU writes structural. This is count qualification, not a throughput win.

The recovery replay qualification (#6993, folded #7164) found a correctness
hole after device replacement: geometry arriving while the device was absent
was never uploaded if the source stopped changing. The streaming hook now
observes the existing recovery epoch and retains a missed stream completion.
The same publication retries queued moves, rotations, colours, removals and
remeshed slots across the extracted renderer drains.
A subsequent normal entity-move allocation refusal exposed a sibling-effect
hole: rebatching was contained, but the annotation line upload still escaped
React and unmounted the viewport. Independent symbolic line/fill/text effects
now use the same upload guard and recovery epoch. Resource owners release
unregistered allocations before propagating failure. This is failure
containment and resource ownership, with no throughput claim.
The [native GPU receipt](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/recovery-replay-6993/README.md) compares the
exact base, healthy control and candidate through the canonical file loader.
The candidate restores the healthy scene's geometry and appearance identity;
the base remains empty after the same controlled loss. Lesson: replacing a
device does not wake source-driven effects by itself. Forced-loss samples
remain contaminated for performance measurement, and this does not explain
the original unforced SwiftShader loss.

Under `?perfTrace=1` and in every benchmark run, each load's span tree also
carries counters (`LoadTraceSnapshot.counters`): full source copies, worker
messages and their clone/transfer/shared bytes per direction, typed-array
bytes handed to wasm per worker and method, GPU buffers and uploaded bytes,
`mergeGeometry` calls and vertices, finalize rebuilds, store writes and
subscriber notifications, the per-append model-index re-spread, and a
LoAF/longtask summary attributed to the innermost open span. The benchmark
pins 4 geometry workers (`VIEWER_BENCHMARK_GEOM_WORKERS`) and records them in
`loadCounters`, split in two. `structural` (copies, messages, wasm ingress)
repeated exactly across runs on FZK and Snowdon, except for a few bytes of
parser diagnostic strings that carry elapsed times, so a diff there means
the load did different work. `scheduling` (GPU uploads and merges, React
commits, store churn) moves with frame timing. `flushPending` slices its
upload queue by a time budget, and SwiftShader loses and re-creates the
device mid-load, which re-uploads everything, so compare those as a spread.
Lesson: the benchmark's old 2D canvas probe could claim the viewport canvas
before the renderer did. After that `getContext('webgpu')` returns null, the
renderer logs "Failed to get WebGPU context", and the run measures no GPU work
at all. The probe now checks only the canvas size, and the counters are read
once they stop moving, not when the load root ends.

React commits per load are the `react.commits` counter, taken from the
DevTools global hook's `onCommitFiberRoot`: React's production build compiles
`<Profiler onRender>` out, so a root Profiler would count zero in the build
the benchmark and users run. `node scripts/perf/hook-census.mjs` counts hook
call sites and `useViewerStore` subscriptions on the viewport, properties,
hierarchy and streaming paths statically (minified component names make a
runtime fiber census unattributable, and mounted counts move with UI state).

## GPU point-pick depth readback qualification (#6881)

The [same-submission GPU oracles](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/bounded-depth-readback-6881/README.md)
qualify single-texel extraction against a full-depth copy on hardware, including
concurrent maps and target replacement. Production family, ID/item/model and georeferenced world-coordinate controls
match the original renderer, and device destruction retires pending picks. The candidate shares ID/depth staging and keeps per-pick inputs immutable.
Four complete interleaved fresh-document public-model viewer pairs retain unchanged geometry and hit provenance, reduced mapped bytes, and mixed interaction timings. One pair has unresolved world-coordinate differences without camera/frame receipts; a fifth attempt lost the native browser. Cold-load provenance remains unverified. At that stage real federated viewer qualification was outstanding and no speedup or shipping verdict was accepted. Lesson: a bounded readback and exact
GPU sample establish neither complete picking parity nor interaction throughput.

The [resumed qualification](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/point-depth-6881-20261025/README.md)
retains successful source-matched builds and a common geometry engine for the
full-copy inverse and production viewer. The exclusive request expired awaiting
existing work before its controller started, yielding no new GPU or timing
samples. The subsequent untimed NVIDIA qualification passes same-render
depth/ID/item/world comparisons across both DPRs, real-model federation,
authored geometry families and stale camera/resize/device-loss controls, with
unchanged geometry. Harness readiness and screenshot-lifetime failures remain
in the evidence alongside the accepted run.

Verdict: accepted improvement. The exclusive hover cohort (`hover-15`) completed
five interleaved pairs for FZK, Building-Architecture and Federation with every
gate satisfied. The candidate maps 256 bytes per pick instead of 3,233,792, and
lowers median pointer-to-hover latency in 15 of 15 pairs (paired ratio
0.72-0.76) and median GPU picker time in 15 of 15 pairs (0.63-0.85). The p95,
the slowest of nine hovers per sample, is lower in 12 of 15 pairs and is not
claimed. No loading-speed claim. Thirteen earlier attempts ended in admission,
host-quiet, operator-input, health and identity gates; each refusal is retained
and no failed sample was replaced. Tolerances, the own-process CPU subtraction,
a bounded quiet-host wait and the probed pick positions were added after
observing those attempts and are disclosed as not blinded.

Lessons: choose cohort pick positions away from coplanar or duplicate surfaces
and verify them with repeated renders before freezing a protocol, and exclude any
point seen to flip across sessions even if a probe calls it stable, because a
one-pixel canvas change can move a texel onto a coplanar boundary; a
cross-session identity gate must tolerate depth-ULP world drift but never an
entity change; measure host CPU excluding the cohort's own process tree, and
wait boundedly for a quiet reading rather than refusing on one sample, since
browser teardown alone produced an 11% spike; a headed browser on a desktop host
receives the operator's real mouse, so keep hands off for the run; the fleet's
fixed one-hour admission limit means submitting only once the host has drained;
check every health gate against recorded samples before a long exclusive wait,
because a strict equality on a float DPR cost an hour of queue time.

Independent Linux qualification adopted the existing readback cleanup repair;
inverse fault controls demonstrate the ownership defects and the repaired paths
release their buffers. Source-matched base/candidate viewer runtimes were built
and pinned. T3 navigation refused before the declared model phase, with the
earlier RAF refusal preserved. The subsequent current-main integration passed
root renderer tests, full serial root typecheck with both postchecks, lint and
source gates. Current real-model comparisons, federation and focused physical
performance remained held at that point; CPU integration and cleanup qualification do not
replace them. No browser or GPU cohort ran for the integration update.

A subsequent normal main integration includes merged #7361 without copying its
classification workaround. Identical actual-main and candidate CPU controls
reproduce obsolete-picker results and delayed standalone teardown cleanup. One
shared pending-readback owner and a picker-installation epoch repair that class;
corrected root tests, full serial typecheck and source gates pass. Diagnostic
method retirement also preserves later owners. These are lifecycle invariants,
not native GPU acceptance. The current app/observer pair must be rebuilt and
frozen before the separate T3 correctness session. Original coordinates,
deadlines and refusals remain recorded; the focused-performance hold stood until the accepted cohort above.

Mounted base and original-draft hover controls also reproduce stale hits and
misses after newer input, pointer exit/cancel, unmount and ownership changes.
The [CPU hover archive](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/bounded-depth-readback-6881/hover-ownership-cpu-20261010.json.gz)
retains those inverses and the corrected shared viewport validity contract.
Selection and hover retain independent request generations. The diagnostic
recorder now retains resolved IFC identity and source provenance; serialization
controls do not establish native picked identities. No additional performance
claim follows from either repair.


## Prepass terminal trace publication (#6993)

The host terminates the prepass worker on its completion event. Draining only
finished spans at that point preserved counters but lost the active scan
span, whose handler had not returned. The worker now completes that named
span before publishing completion, using the shared trace host. Behavioral
controls observe the scan and counters before the terminal event, preserve
unrelated in-flight spans, and reject duplicate publication on handler return.
Verdict: diagnostic correctness, with no model-load speed claim. The disabled
trace returns before scanning active spans, and geometry production is
unchanged. Lesson: flush-before-termination must close the work represented
by the terminal event; a drain alone cannot preserve an open span. Other M2b
transfer, interaction, deterministic-upload and device-loss obligations remain
open.

## Worker warm-up candidate removed (#7036)

**Rejected by the recorded-build acceptance rule; experiment removed.** The
[preserved real-GPU comparison](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/worker-warmup-7036/decision-20261026/README.md)
uses interleaved fresh-browser production builds and the same source-built WASM
binary. First geometry improved on the small house, and full readiness improved
on the structural model, but full metadata/render readiness regressed beyond
the unchanged reporter's noise threshold on the large architectural model. The predeclared rule forbids that regression; the
legacy app-summary total cannot substitute for full readiness. Counts match on
every paired sample, and all samples completed without GPU errors or recovery.
Source pins, worker receipt, per-fixture measurements, phase memory and M2 frame
observations are in the linked evidence, separate from the CI numeric baseline.

The measured candidate combines persistent reset workers and parser-module memo
sharing. The comparison does not attribute the regression to either layer, and
neither proposal is admitted. A parser-only proposal would need evidence for its
own unflagged configuration. The existing main warm-up candidate and its public
experimental APIs are removed under the flag's committed removal condition.
Normal per-load worker construction, shared-module idle compilation, error
recovery and the lower-detail retry notice remain.

Logged WASM/JS phase peaks are not process RSS or idle-pool memory acceptance.
The separate repeat/federation request was refused by the worker guard before
execution. Those outstanding acceptance campaigns are not claimed or repeated
for a candidate that will not ship. Earlier queue/admission and invalid-GPU
attempts are retained as failures, not substituted timing samples.

Lesson: earlier worker readiness and a small-fixture first-paint improvement do
not establish an acceptable end-to-end tradeoff for large-model readiness.
Keep the full-readiness boundary and a decision rule recorded before results;
remove an unsuccessful experiment rather than carrying it indefinitely behind
a disabled flag. The historical [fresh-worker captures](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/worker-warmup-7036/README.md)
remain historical evidence, without a performance or reuse acceptance claim.

## Single-model appends cost O(new meshes) in the viewport (#7021)

**Shipped.** While one model streamed in, `geometryWithModelIndex` copied
every accumulated mesh on each viewport render to stamp `modelIndex`. The
copy gave the merged array a new identity, so the "incremental" type
filter, the type/occurrence scans and `Viewport`'s appearance-source list
started over each time, and that list copied every mesh a second time.
Measured with `loadCounters` (4 pinned workers, viewer-benchmark-ci): on
Holter each JS-side mesh was copied about 13 times, filtered 13 times and
copied 13 more times for appearance sources per load. Fix: a single model
renders its own mesh array, with `modelIndex` stamped in place by
`stampModelIndex`. It remembers per array how far it has stamped, so the
array keeps its identity and the existing incremental scans stay
incremental. One model's appearance list is that same array, and the index
allocator returns one shared map until an assignment changes. After the
fix, `viewer.modelIndexStamp` and `viewer.filterScan` each equal the JS
mesh count, and `viewer.modelIndexRespread` and `viewer.appearanceSource`
are 0 on single-model loads. Mesh and draw counts are unchanged.
`useFederatedGeometry.streaming.test.tsx` guards the per-append cost.

**Kept, deliberately:** the store still clones `models` per append. About
125 selectors read `s.models`, and its identity is how they hear about an
append to a non-active model, so dropping the clone would freeze them. The
clone itself is O(models). The cost was in what rescanned downstream.
**Still open:** several models keep wrapper copies (O(new) per append) and
build the appearance list in O(total) on every `models` change.
`store.notifications` (about 680 subscribers per write) is untouched.
**Lesson:** a cache keyed on array identity is only as incremental as its
least stable upstream producer. Count the visits (`viewer.filterScan`)
instead of trusting the "incremental" comment.

## Federated appearance-source rebuilding candidate (#6537 / #7021)

**Merged in #7369; end-to-end performance held.** The
[real FZK/Snowdon mounted controls](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/federated-appearance-6537/README.md)
demonstrate repeated accumulated/peer mesh visits and ownership wrapper copies
in the remaining multi-model appearance list. Canonical producer stamping and
a retained ordered list remove that repeated source work; replacement, content,
visibility, removal/readdition and CPU-release controls pass with unchanged
ordered geometry. Earlier-model appends still move suffix references to retain
model order, counted separately. No load-time or peak-memory improvement is
accepted: actual worker-pool federation A/B and focused GPU acceptance remain
outstanding. Lesson: borrowing producer objects removes wrapper allocation,
but grouped ordering still has a movement cost; qualify the real federation
journey instead of a single-model cold load.
The [removal gate and idle admission](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/federated-appearance-6537/gate-and-admission-20261010/README.md)
are recorded separately: global Knip failed with unrelated source findings
adjudicated by the campaign root; the timing cohort stopped at actual CPU,
paging and swap admission before any model or probe ran. Lesson: a campaign
reservation does not establish host-wide idle across other project owners.

## Frame-time rigs (#6960)

Two rigs measure viewer frames; neither is a PR gate. Both inject the same
in-page probe (`tests/benchmark/frames/frame-probe.ts`): rAF callback time,
rendered vs idle frames (a frame that called `getCurrentTexture`), and
`GPUQueue.submit` / `draw*` / `writeBuffer` per frame.

- **Deterministic, CI-capable**: `pnpm test:benchmark:frames` (needs a built
  viewer and `pnpm exec playwright install chromium-headless-shell`).
  chrome-headless-shell is driven frame by frame over CDP
  `HeadlessExperimental.beginFrame` on an exact 8.333 ms grid (new-headless
  Chrome lacks that command). Scenarios on FZK and Snowdon: streaming load,
  Home plus scripted orbit, hover sweep. Records main-thread task time per
  frame, frames over budget, missed vsyncs (load only) and rendered vs idle
  frames as `browser-frames` rows in `test-results/browser-frames.json`. GPU
  time is excluded by construction (SwiftShader). Runs nightly in
  `.github/workflows/browser-frames.yml`. Within one build, scripted
  orbit/hover counts repeat, but streaming-load frame, draw and submit counts
  do not, and millisecond metrics move with machine load. Compare spreads,
  not single runs (see "Frame ratchet: only load upload volume repeats" below).
- **Real GPU, local only**: `scripts/perf/frame-gpu-rig.mts` drives Windows
  Chrome from WSL (random CDP port, throwaway profile killed by path and
  deleted), serves a production build same-origin, loads `?model=`, presses
  Home and replays the same orbit and hover at 120 Hz of wall time. Reports
  rAF delta p50/p95/max, submits and draws per rendered frame and
  `onSubmittedWorkDone` latency. Absolute frame time drifts between sessions,
  so pass `--dist-base <base build>` for counterbalanced base/branch pairs and
  read the paired ratio. Serialise timed runs:
  `flock /tmp/ifclite-perf.lock npx tsx scripts/perf/frame-gpu-rig.mts tests/models/ara3d/AC20-FZK-Haus.ifc --pairs 3 --branch-revision <built-revision>`.
  With `--dist-base`, also pass `--base-revision <base-built-revision>`. Both
  revisions must include #6979 and are recorded before host/browser work. This
  checks source ancestry; retain independent build/hash receipts binding each
  dist to its declared revision. Offline `--plan` and `--summarize` need no revisions.
- **Real GPU structural counts, local only (#6993)**:
  `scripts/perf/native-count-driver.mts` reuses the frame rig's Windows
  Chrome lifecycle, host/physical-session admission and static server, and
  `ViewerBenchmarkPage` for the load itself. Two fresh loads each of FZK and
  Snowdon, one fresh owned profile per sample, at exactly
  `?perfTrace=1&geomWorkers=4&meshCache=0&perf.benchmarkUploads=1&perf.batchSizing=%7B%22targetMs%22%3A8000%2C%22minJobs%22%3A64%2C%22maxJobs%22%3A64%7D`,
  through the canonical file input (`useIfcLoader.loadFile`, never `?model=`).
  A sample is healthy only with a finished metadata completion (parser or
  canonical cache), `geometry.streamComplete`, an ended root, a finished
  `scene.finalize`, count-mode flushes, settled counters, the GPU
  allocation/static-upload and sender transfer vectors, zero device loss or
  replacement, zero page errors and every interaction-commit step measured.
  Unhealthy samples are kept, with their refusals. Receipts: fixture, dist
  `index.html` and served WASM SHA-256s, branch revision, Chrome version,
  host admission before/after, per-sample JSON and `summary.json` (exit 0
  only when every sample is healthy and both vectors repeat per fixture):
  `flock /tmp/ifclite-perf.lock npx tsx scripts/perf/native-count-driver.mts --branch-revision <built-revision> --require-host-idle --require-physical-display`.
  `--plan` prints the samples and URL without launching anything. It does NOT
  prove latency or throughput (count uploads are a different workload and are
  refused by timing consumers), CPU mesh byte identity, schedule-independent
  aggregate `gpu.writeBytes`, or device-loss recovery
  (`evidence/recovery-replay-6993` covers that separately); `--branch-revision`
  checks source ancestry only, so the served-file hashes are the build binding.

## Deterministic frame evidence admission (#6975)

The [historical artifact audit](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/gpu-frame-timing-6975/frame-admission/historical-artifact-audit.json)
found changing streaming counts and main-thread totals across actual hosted
runs. Those builds differed, so they do not establish same-build repeatability;
no frame ceiling is justified by this audit. The workflow's former scenario
count also admitted incomplete metrics and retained no GPU-health witness.
The rig now preserves per-fixture completion, page errors and the shared
session-counter/console health classification, and admission requires every
expected metric and healthy completion. Canonical metadata/root/finalization
readiness and health are checked after the original scenario windows. Raw
failed evidence remains uploaded. Enabling trace counters makes this a new
instrumented cohort; its rows must not be pooled with older unobserved runs.
Lesson: scenario coverage alone does not prove complete or uncontaminated
measurements. Physical-display nights and calibrated thresholds remain
outstanding; for which rows now carry ceilings, see the next section.

## Frame ratchet: only load upload volume repeats (#6975)

Verdict: the `browser-frames` ratchet family gates one row, the Snowdon
streaming-load `gpu_write_kib`. All other rows stay informational. The
evidence is [repeatability.json](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/gpu-frame-timing-6975/frame-ratchet/repeatability.json):
hosted runs of two builds (current `main`, which seeds the ceiling, and the
#7601 retry head), with raw per-run values, run ids, artifact sha256s,
per-build stats and a verdict for each of the 96 rows.
`frame-ratchet-evidence.test.mjs` recomputes that verdict. The criteria were
fixed before the `main` runs were downloaded and were not changed afterwards.

- The #6975 expectation was "load counts and main-thread totals repeat". The
  data refutes it. Within ONE build, main-thread totals, percentiles and load
  frame/draw/submit counts move by tens of percent on hosted SwiftShader. Load
  length in frames depends on main-thread speed, and draws and submits follow
  the frames rendered during the load. None of them can hold a ceiling whose
  band means anything.
- Load upload volume is the one row that is close to stable. On Snowdon it
  stays far inside the cap. On FZK it moves with the number of frames rendered
  during the load and lands just over the 1% cap on `main`, so it stays
  informational. Do not loosen the cap after the fact to admit it.
- Orbit/hover render, draw, submit and upload counts were identical in every
  run of each build, but #6975 rules them out: they follow the adaptive render
  throttle, which a slower runner engages with no code change. Note that they
  are sensitive. The FZK orbit upload volume differs between the two builds.
  This is informational only; the two builds are not in an ancestor relation,
  so no regression is claimed. Revisit with physical-GPU nights, not by
  relaxing the rule.
- Contamination is real and handled. On hosted SwiftShader, Dawn sometimes
  loses its instance mid-load (mostly on Snowdon), and the renderer then
  re-uploads the whole scene. Before #7601 that failed the run outright
  (two of the five pre-retry runs in the evidence, Snowdon both times; #7601
  saw about two in six).
  #7601 replaces such an attempt with a fresh browser, at most twice, and
  retains each refusal in `refusedAttempts`. Every post-#7601 run in the
  evidence was admitted. The tally per fixture is in the evidence file. The
  ratchet consumes only admitted artifacts: the measurer re-runs admission and
  refuses rather than evaluating, and the daily lowering reads only the
  latest *successful* `main` run of the lane.
- Not proven: real-GPU frame cost (SwiftShader only), and behaviour on another
  runner image or Chrome version. The pre-#7601 artifacts lack attempt
  receipts, so they are counted for contamination but not admitted.

## Real-GPU nightly trend and alert (#6975)

`frame-gpu-night-trend.mts append` turns one real-GPU rig run directory into
one row of an append-only JSONL trend: the night, the hash of the raw
`runs.jsonl`, the night-profile hash, per-metric medians and a status. A night
is `ok` only when every sample carries the strict admission witnesses the rig
records under `--require-host-idle`, `--require-physical-display` and
`--require-gpu-timing` (quiet host before and after, one physical console
session, held foreground, a hardware adapter, per-pass GPU timing). A run
without them is kept as `failed` and an admission refusal as `refused`, so
both interrupt the seven-night calendar instead of vanishing. Rows are refused
when the run finished more than 24 h before the append, when the receipt is
already present or when the run started before the last row: no backfill.

`evaluate` prints a verdict for one night and, with `--report-issue`, opens
the regression issue or comments on the open one through `gh`. No threshold
ships: without a thresholds file every verdict is `uncalibrated`. A thresholds
file is admitted only when it names seven consecutive `ok` nights of the trend
under one profile and no maximum is below a value those nights measured.
Nothing installs a scheduler; whatever runs a night calls the rig, then
`append`, then `evaluate`. Zero genuine nights are recorded as of this entry.

## Viewer JS is gated on raw bytes, not brotli (#7007)

The viewer build is byte-reproducible apart from `__BUILD_DATE__` (the build
timestamp `vite.config.ts` bakes into the entry chunk and `analytics`). Module
order was NOT the cause: three clean builds of one tree kept all 304 JS files'
raw sizes and, chunk hashes stripped, every file's content except those two;
both CI attempts of one commit kept the entry's raw size and the eager file
order. Brotli-11 of the entry chunk is still noisy, because a
same-length timestamp swap alone is enough to jump it by ~0.5% (bimodal over
48 dates, matching the 4.3 KB CI re-run swing). Pinning the timestamp would
only make one tree repeat; every other edit perturbs the compressor the same
way. **Lesson:** gate the JS on raw bytes, report brotli, and don't try to
make a brotli number on a multi-megabyte JS chunk stable to better than ~0.5%.

## The engine WASM is gated on raw bytes too (2026-11-13)

The engine WASM embeds no timestamp, so it stayed on brotli after #7007. Its
brotli-11 size is just as unsteady. CI's own measurements on `main` (the
`Build packages + WASM` log of every PR and merge-queue run, base by base):
#9756 changed the binary by -9 raw bytes and its brotli size by +1,547; #9883
left the raw size identical (10,383,854 bytes on both bases) and moved brotli
by -1,074. One window shrank raw by 12,762 bytes while brotli grew 1,156.
With `main` 661 bytes under the brotli allowance at the time, those swings
decided which Rust PRs passed. The raw size of one commit's WASM repeats
exactly (every run on one base measured the same number) once it is built at
CI's paths. **Lesson:** gate the WASM on raw bytes at 0.1%, as the viewer
JS is, and keep its brotli size in the report as information. A change that
trades raw for transfer size (the `wasm-opt` entry below) shows there, for a
reviewer to read.

## Instruction counts track kernel and parse work, not scheduling (#6958)

Replay before any gate: `instructions-replay.mjs` rebuilt both sides of 12
ledger entries in throwaway worktrees (every side built and ran on today's pinned
toolchain; none had to be skipped) and counted one single-threaded `process_geometry` call per fixture
under callgrind, 3 runs per side. A direction is read only outside a flat band
of max(0.01%, combined run-to-run spread of the two sides). Raw runs:
`evidence/instruction-replay-6958/results.json`. Inputs, refs and claims:
`candidates.json`.

| entry | ledger end-to-end verdict | fixture (claimed) | Ir delta | flat band | verdict |
|---|---|---|---:|---:|---|
| CDT scan kill (46dcdeec2) | ISSUE_129 geometry 991 -> 651 ms | ISSUE_129 | -47.12% | ±0.011% | tracks |
| #1916 squash (seam conform + CDT) | 979 -> 646 ms | ISSUE_129 | -27.17% | ±0.040% | tracks (output changed) |
| #1568 point-cache hoist | win on shared-point steel models | #1572 shared-point fixture | -3.17% | ±0.017% | tracks |
| #1572 cache across chunks/splits | win on shared-point steel models | #1572 shared-point fixture | -0.34% | ±0.021% | tracks |
| #1184 cheap-hash BREP dedup | win on steel/Tekla | #1572 shared-point fixture | -2.46% | ±0.010% | tracks |
| #1130 content dedup | 20-30% slower net | FZK / ISSUE_129 / shared-point | +9.98% / +0.33% / +87.0% | <= ±0.031% | tracks |
| #1177 dedup off | revert of that loss | FZK / ISSUE_129 / shared-point | -12.31% / -0.51% / -43.45% | <= ±0.017% | tracks |
| #4061 vertex reuse (rejected) | native -1.17% / -1.27%; rejected in the browser | FZK / ISSUE_129 | -0.11% / -1.08% | ±0.010% | tracks the native direction |
| #1909 dedup gate | no corpus fixture crosses the gate; A/B was noise | FZK / ISSUE_129 | +0.22% / +0.03% | ±0.045% / ±0.076% | FZK does not track: real cost |
| #1431 worker sizing (TS only) | -21% peak memory, 0 regression | FZK | +0.01% | ±0.058% | tracks (flat) |
| #1255 threads bundle (feature off) | #1429 dead end | FZK / ISSUE_129 | -0.00% / -0.00% | <= ±0.036% | tracks (flat) |
| #4054 parity BVH (rejected) | no native number recorded | FZK / ISSUE_129 | -0.21% / -5.74% | ±0.010% | no claim to compare |

Not every fixture had a ledger claim; unclaimed ones are recorded as context
in `results.json`. Notable ones: #1184 and #1568 cost +1.3% / -0.12% on FZK,
and #1572 is flat on FZK and ISSUE_129. The #1916 squash costs +1.5% on FZK,
with changed output.

- **Where counts apply.** Every claimed direction for a kernel, decode or
  memoization change came back with the ledger's sign, with one exception:
  #1909 on FZK-Haus, where the ledger expected flat and the count rose +0.22%
  (see below). The agreeing set includes both
  content-dedup flips and the CDT kill, which the ledger measured only by
  instrumented slot counts and wall time. Magnitudes are not wall-clock
  proportional: the CDT kill is -47% Ir against -34% geometry ms, the #1916
  squash -27% against -34%. Use counts to detect and size a change in work, not
  to predict milliseconds.
- **Where they do not.** Scheduling, threading and memory policy are invisible
  by construction: the run is one thread and counts no stalls. #1431 and #1255
  are flat because they do not change the native work, and #1572's multi-thread
  amplification fix shows only its small single-thread part (-0.34%). Browser
  verdicts are invisible too. #4061's native direction tracks, but it was
  rejected on browser readiness and output gates, and #4054's -5.7% on ISSUE_129
  says nothing about the browser screen that rejected it. A count win is not a
  ship verdict.
- **What counts saw that wall-clock missed.** #1909's gate decodes the shell's
  face list for every faceted BREP. On FZK-Haus, where no BREP crosses the
  gate, that is +0.22% work, about 5x outside the band. The wall-clock A/B
  recorded for it swung ±10% with run order.
- **Determinism caveat for history.** Today's code repeats to ~1e-6.
  Historical binaries repeat only to ~1e-3 on a single run, because glibc
  `_int_malloc`/`unlink_chunk` path lengths vary between runs. The first
  single-run replay (`results-single-run.json`) produced false "flat/more" reads
  inside that spread. Always run several times per side and take the band from
  the measured spread.
- **Verdict for #6958.** Counts track kernel and parse work, so per-phase
  FZK-Haus and ISSUE_129 counts are now M4 ceilings (seeded by #6995 for
  #6982, FZK-Haus per PR and ISSUE_129 daily). Scheduling-only and
  browser-only levers still need the end-to-end harnesses.

## Load-trace spans replace console scraping (#6956)

Viewer load milestones are now named spans (`@ifc-lite/load-trace`): one tree
per load across the main thread and the geometry workers, mirrored into User
Timing as `ifc:<name>` and readable as `window.__IFC_LITE_LOAD_TRACE__` under
`?perfTrace=1`. The viewer benchmark reads its timing metrics from that tree
exclusively after the follow-up release (#7005). The transitional console
regexes and agreement comparator have been removed. Mesh/entity counts and
render diagnostics remain available, but no console timing/completion enters
a sample. Use the span tree for any new load-time metric. Tracing off is not a lever: the disabled
trace is a no-op object, about 2 ns per instrumented call in Node, against
roughly 25 calls per load.

## Pending picking survives redundant viewport synchronization (#6882)

Native-GPU navigation qualification exposed a shared correctness defect before
the resolution-cap candidate could receive a performance verdict. A queued pick
was discarded when `Camera.setAspect` repeated its current ratio, although its
projection, camera pose and CSS viewport were unchanged. Preserve that snapshot
with an exact no-op in the aspect setter; do not suppress equal relative-to-eye
frames globally, since scene republication intentionally invalidates picks.

A proportional resize can preserve the aspect while changing pick coordinates.
Check the original CSS-to-texel mapping after every asynchronous picking path,
including rectangle selection and its readback-error fallback. Physical drawing
buffer changes with unchanged CSS mapping remain valid. This is a correctness
prerequisite, not a measured speed improvement or an explanation of the earlier
spontaneous miss. Keep functional qualification separate from timing admission.
[Original actual-GPU observations and compiled qualification](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/redundant-aspect-pick-6882/README.md)
preserve the source identities and evidence boundaries.

## Historical CSG job observations (#6516)

Use the existing ordered CSG census for a small feature-gated diagnostic before
adding geometry hooks or porting newer algorithms into historical releases.
Complete public-model loads preserve the ordinary output within each release,
and individual job replays reproduce their canonical batches. Matching original
source tuples localizes the public slab's changed output and larger later host
operands, consistent with the source's retained-hole correction. This does not
establish the private reported regression's cause or a performance improvement.

Interpret these as positive wrapper observations only. Existing recording can
precede empty checks, silently return empty on a poisoned lock, and retain an
unbounded vector within a call. Do not infer zero work, complete invocation
counts or causal workload ratios. Preserve the earlier validator refusal: the
old streaming helper performs a separate verification load, so its aggregate
log counts cannot be compared directly with a single-load diagnostic. Compare
ordinary logs within the same load boundary. Delivery and private-file output
checks are documented in [stream-diagnostic.md](stream-diagnostic.md).

The isolated Actions bundle also passed complete public-model checks on Linux
and Windows, including the uploaded and downloaded file inventory. Both
platforms preserve the same per-release output and original-job replay results.
Fresh source builds still differ from the published engines and earlier local
builds; the qualified delivery does not establish byte-equivalent engines,
timings or private-model compatibility. Keep those identities separate and
require the same-release output checks on the reporter's model. The committed
[delivery summary](csg-work-delivery-qualification.json) pins the actual run.

## Bundled main-first module sharing: scoped SDK result (#6537)

Bundled initialization removes the second observed WASM request before the
default SDK worker pool. Both completed historical candidates retain equal
CPU-channel output and full unnormalized diagnostics across the fixed public
families, but elapsed observations remain small or mixed with all outliers kept.
They do not establish an all-model win. Separately fresh engines differ in code
and data despite equal captured Rust/build inputs, including absolute checkout
paths; their elapsed differences do not isolate the JavaScript mechanism.

Starting shared acquisition exposes failure semantics that merely joining an
optional promise did not exercise. Preserve original rejection inside canonical
retry, optional callers' null fallback, and the same response for permitted MIME
fallback. Fatal bytes must not cause refetches; successful streaming must not
leave a cloned body. Public glue also returns its initialized engine before
reading options: eager acquisition broke warm-engine offline compatibility.
Prepare lazy public-init options so that only a cold engine acquires a module.
Actual generated-loader controls preserve the predecessor assertion failure,
the intermediate cross-realm harness refusal, and the corrected warm-engine proof.

The corrected lazy source now has its own qualified fresh default-worker SDK
comparison, with equal produced CPU-channel identity and untouched diagnostics,
passing preceding noise controls, resource gates, final freeze and cleanup.
The house and heavy CSG observations consistently improve; the CSG and large
architecture pairs are mixed. Every observation remains, including high baseline
values. The second observed request is removed, but independently fresh engine
bytes still differ, so elapsed results do not isolate JavaScript's contribution.
This is a scoped SDK result, not a universal speed, RSS or full-viewer verdict.
The lesson is to share cold acquisition without breaking public glue's warm
fast path, preserve failure contracts, and qualify actual worker-pool completion
separately from cached-artifact functional proofs. [All raw cohorts, compatibility
failures, corrected proofs and limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/bundled-wasm-init-6537/README.md)
remain available without replacing or pooling earlier evidence.

## Direct vertex packing: do not ship the current candidate (#6537)

The candidate removes an intermediate vertex buffer for eligible quantized
batches. Regression controls establish the allocation reduction and preserve
the original GPU upload bytes, including float rounding and fallback cases.
That resource improvement did not establish an end-to-end speed improvement:
fresh native-GPU worker-pool pairs were slightly slower on the house model,
mostly slower on Holter, and mixed on the larger architectural model. The
Revit cohort was interrupted by detected background activity before its last
pair completed. No replacement sample was inserted and no full-corpus verdict
is claimed. The current candidate stays out of production.

The complete house, Holter and architectural pair groups retain identical CPU
geometry and appearance fingerprints. Heavy-scene GPU batch sizes and images
varied even between baseline loads, so those runs do not prove heavy-scene
GPU byte or pixel identity. Sampled JavaScript heap is not physical peak
memory. The separate admission-scheduling attempt stopped during its first
baseline A/B sample and establishes no candidate comparison.

Lesson: fewer staging bytes are a hypothesis about cost, not a speed verdict.
Measure eligible vertex volume, float-fallback work and renderer completion
before revisiting this candidate. Preserve interrupted runs, their exclusion
reasons and unchanged output witnesses. Source controls, the unshipped patch,
all raw attempts and paired derivations are in
[`evidence/packing-verdict-6537/`](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/packing-verdict-6537/README.md).

## Affinity admission and compact worker packets: defer (#6537)

The sticky-key admission pilot has meaningful pool/recovery and inverse
controls, but both full-load cohorts stopped on detected background work.
They retain their original contaminated rows without substitutes. A later
O-S1 diagnostic explains flat/instance redistribution and preserves occurrence
counts, while reconstructed positions and normals still differ. This does not
qualify byte identity, canonical precision, GPU picking or a complete throughput
verdict. Do not ship the pilot from worker-only or flat-only evidence.

Compact worker source packets remain a feasibility question. The canonical
forward-reference census measures reached record bytes, not every direct,
inverse, setup and recovery access. Original offsets still reach near the file
end. Establish conservative dependency completeness and offset addressability
before introducing any producer; then measure construction, copies and whole
load. A sparse reference list is not a safe packet or physical-memory result.

Lesson: separate scheduling credit, dependency completeness and geometry
representation from the final load metric. Preserve true sticky keys and the
canonical parser; defer mechanisms whose correctness or end-to-end verdict
remains incomplete. [Raw dispositions and prerequisites](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/deferred-worker-mechanisms-6537/README.md)
retain source attribution and the excluded attempts.

## Repeated-key affinity cap (#8451, #9466)

The cap preserves sticky assignment for small keys and reconsiders a hot key's
owner in bounded runs. A fresh-browser comparison with the same WASM on both
revisions showed faster worker-pool completion on the repeated-cube model in
flat and instanced modes. The shared host was under CPU and swap pressure, so
the timings are exploratory. The mixed-model overhead still needs a quiet-host
verdict. Thanks to @ionuting for reporting the bottleneck.
[#9466](https://github.com/LTplus-AG/ifc-lite/pull/9466)

Flat mesh fingerprints matched. The hot key's instanced shard and template
partition changed while reconstructed occurrences, picking IDs and packed
appearance matched. A hardware Metal witness on cubes past the cap matched
entity picks and framebuffer bytes. For a scheduling change, compare the
canonical occurrences and rendered results as well as the raw shard bytes.
Shard-layout changes can follow the new worker partition, so a matching
occurrence count alone cannot establish equivalence.

## Known-explicit orientation: rejected, do not ship (#6537 / #6788)

The private known-explicit helper preserved adaptive arithmetic and passed the
predicate/workspace correctness controls. Earlier default-worker SDK results
showed a scoped ISSUE129 benefit; the separate native comparison remained mixed.
The fresh integrated default-worker SDK comparison retained CPU output identity
and complete diagnostics, but every observed Holter pair was slower. Haus and
O-S1 were mixed. The heavy-family regression blocks shipment under the project's
no-regressions requirement; the orientation implementation is removed. Freshly
built WASM artifacts differ between arms, so this rejects the candidate
combination without isolating dispatch as the cause of the Holter slowdown.

Lesson: a scoped CSG signal cannot justify a regression on a heavy public model.
Instruction attribution and avoided dispatch do not establish consumer benefit.
Stop this candidate, preserve every pair and refusal, and keep the rejected patch
as data so the mechanism is not proposed again without genuinely new evidence.
The [lossless rejection record](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/explicit-orientation-6537/README.md)
retains immutable sources, correctness controls, historical SDK/native cohorts
and the new integrated comparison. No universal, full-viewer, physical-memory or
complete IFC fidelity benefit is claimed.

## Checked-magnitude products: native benefit, SDK mixed (#6537 / #6764)

Bounding provably-fitting checked products by their actual magnitude widths
reduces arithmetic work while preserving the full overflow/fallback paths.
The qualified canonical warm/prepared native comparison improves on the
void-heavy CSG model; Holter remains neutral and the house result is noisy.
Counts and ordered mesh fingerprints agree within the fingerprint's declared
coverage. The separate default-worker SDK cohort remains mixed, and full-viewer
performance is unqualified. This is no universal worker-pool speedup claim.

Lesson: real arithmetic opportunity and native instruction reductions do not
establish browser throughput. Preserve exact overflow, sign and row-carry
oracles, then measure the actual consumer and disclose identity exclusions.
The [lossless native evidence and audit history](
evidence/checked-magnitude-native-6537/README.md) retain all original pairs,
the corrected checker-status refusal, prior instruction/correctness evidence,
and scope limits. Available-memory guards exist in the frozen producer, but
missing numeric readings prevent reconstruction of the admission floor.

## Initial index reservation: no attributable default-pool benefit (#6537)

The PR #6730 source inspection found no changed reservation request in its
four default SDK fixture routes. The house remains below activation; the three
larger models use sharded, prebuilt indexes that bypass the changed constructors.
Their unused prepass staging map already reserves zero on the base revision.
The bounded captures retain equal produced CPU output and complete diagnostics,
including known kernel failures. They establish neither faithful IFC output nor
an affected-path speed or physical-memory verdict. The earlier resource refusal
remains preserved separately from the larger-budget inspection.

Lesson: verify that the default load actually executes the changed allocation
before assigning it an end-to-end benefit. This finite corpus does not rule out
an affected input between cap activation and default sharding, and does not
qualify the candidate for merge. [Source eligibility and complete raw evidence](
evidence/default-pool-reservation-6537/README.md) retain the unshipped attribution.

## Ring neighbour searches: do not infer a general hotspot (#6537)

Opt-in canonical work counts and feature-off output controls do not support
linked-neighbour indices as a broad performance fix. The public slab has little
searching beyond adjacent live vertices; Holter has none. House and Revit CSG
contain additional probes, but no profile establishes time dominance or that
constructing neighbour arrays would pay back. A synthetic collinear ring proves
the quadratic worst case, not its relevance to these models. The diagnostic
preserves the algorithm and its output; it is not an optimization or speed claim.

Lesson: count actual post-weld searches before replacing their representation.
Saved raw-ring lengths cannot reconstruct cleaned-ring work. Preserve exact
sweep order, predicates, coordinates and topology if profiling later warrants
a prototype, then qualify the ordinary end-to-end worker pool.
[Complete native work census, source identities and output controls](
evidence/ring-search-opportunity-6537/README.md) retain the bounded public screen
and its exclusions.

## Opt-in map geometry compatibility export (#6587)

The qualified comparison uses the actual main-based package prerequisite and
the frozen ownership-corrected implementation, before the later mapped-depth
preflight correction. Native loads, real browser worker-pool loads,
and the default asynchronous STEP API retained byte-identical payloads,
including browser instances. Their interleaved timings showed no consistent
regression within the bounded cohort. Fresh tabs used distinct origins in a
shared native browser runtime; DOM visibility was recorded, but physical panel
foreground and cold-process performance were not established. Unrelated user
applications remained open, so this is not a claim of an idle operating system.

Earlier cohorts are retained as diagnostics: a later audit found continuous
GPU work in validation tabs. Those timings are not pooled with the replacement
cohort or used to establish the verdict. Agent-controlled builds, uploads and
GPU evidence work were held during the qualified replacement measurements.

The opt-in export has an explicit cost: it parses the mutation-resolved emitted
model and produces canonical placement/representation patches. Its first call
also imports and initializes the geometry backend. The WASM binary grows to
carry the planner. These measurements establish bounded default-path evidence,
not an optimization or a universal zero-cost claim. Raw witnesses and supported
mutation proofs are under `scripts/perf/evidence/map-normalization-6587/`.

The subsequent opt-in depth correction reserves a mapped wrapper and terminal
leaf before serialization. Its new binary was rebuilt and behaviorally checked,
but was not timed in that frozen cohort. The default mesh-production path is
unchanged; the earlier measurements are evidence for their recorded binaries.

Lesson: benchmark the real export API as well as the untouched load path.
Keep unit conversion separate from physical map scale, reuse the strict Rust
placement resolver, and settle changed entity IDs through the existing export
ledger. Removing strict target-unit validation or reversing affine/placement
order is detected by actual behavioral regressions, rather than merely making
the new API disappear at import time. Audit background render loops before
granting a timing window; stopping new actions alone does not stop old loops.

## Planar conic handedness (#6597)

Interleaved base-versus-branch native full-load runs on the house fixture and
void-heavy ISSUE_129 fixture showed no consistent total-load slowdown beyond
local variation. Both retained byte-identical ordered mesh payloads and counts.
This is a correctness fix: no throughput improvement or browser worker-pool
performance claim is made. The downward-axis synthetic extrusion intentionally
changes shape, with an independent pinned IfcOpenShell oracle confirming its
bounds, surface area and volume.

Lesson: RefDirection gives the local X direction, while Axis determines the
handedness of local Y. Reuse the canonical placement frame rather than adding
another direction decoder, and test both forward conic sampling and Cartesian
trim inversion; either half alone leaves a mirrored or incorrectly trimmed arc.

## In-call geometry heartbeat replaces wall-clock element skips (#4884 follow-up)

Field signature: one mid-size model opened by about ten people stalled for most
of them; when it loaded, the median `total_elapsed_ms` was about 145 s while
first geometry appeared within seconds, and loads with the same mesh roster
reported flat triangle totals varying almost fourfold. 145 s is the hung-call recovery budget:
45 s until a silent multi-job call is replaced, a one-job-per-call replay, then
90 s more until the slow element is skipped. A synthetic file with one wall
carrying 200 tilted circular openings reproduced it exactly in the browser
(143 s, wall skipped, identical on every run), and adding CPU load changed which
calls were replayed and therefore the reported mesh and triangle counts.

The worker could not speak while inside one WASM call, so a slow element and a
hung call looked identical. The kernel now calls `ifc_lite_geometry::progress::tick`
at coarse points of every long path (each boolean, analytic prism cut,
consolidation bucket and region, conform loop, strided CDT and exact-predicate
work). The binding rate-limits that to one JS callback a second, and the worker
forwards it as its existing liveness message only while a batch call runs. A
call that stops reporting is still recovered exactly as before, and every call
keeps an absolute 10-minute bound (`MAX_GEOMETRY_CALL_MS`) however often it
reports: past it the pool recovers the call like a silent one, and with
recovery off it stops counting heartbeats as liveness so the stream watchdog
still fires. With no hook
installed (every native target) a tick is one atomic load; ordered native mesh
fingerprints are unchanged on AC20, ISSUE_129 and Holter.

Coverage was measured, not assumed: a native hook recording the longest gap
between ticks found 7-8 s single-call stretches on the synthetic walls (a
quadratic conform candidate scan and one large constrained triangulation)
before those loops were covered; after, the longest gap is about 1.3 s natively
on the synthetic walls and under 0.5 s on the heavy corpus models. Result on the
synthetic file: 88 s with the wall present instead of 143 s with it skipped, the
same 483 meshes and 548,428 triangles idle and under load, and no recovery.

Lesson: never let a wall-clock budget decide WHAT geometry is produced. A
recovery timer is legitimate for a call that has stopped making progress, but
it needs a progress signal to tell that apart from a slow call. Open follow-ups:
the analytic prism route spends most of such a wall's time before deferring to
the exact kernel, and the flat/instanced split still follows call composition.

## Shared-buffer retries after a WASM trap (#6542)

A compatibility retry must distinguish a rejected shared view from a WASM
runtime trap. Replaying a trapped handle with a materialized file copy adds
memory pressure and can replace the original error. Worker contract tests
verify that streaming prepasses and shard operations stop before that retry;
batch processing retains its existing per-entity recovery. Successful mesh
production is unchanged. No end-to-end throughput measurement or improvement
is claimed. Lesson: restrict copying compatibility fallbacks to non-trap
failures rather than interpreting every WASM exception as a view refusal.

## Caller-supplied rebar precheck (#5797)

On the Revit Snowdon fixture, interleaved base/branch Python schedule calls
produced byte-identical default reports and no measurable runtime change within
local run spread. Interleaved calls on the branch likewise showed no measurable
added cost for the opt-in policy. The policy reuses schedule decoding and exact
directrix metrics, so a worker-pool geometry probe would not exercise it.
Lesson: time the export API that owns an opt-in check and verify default output
identity; a general geometry load number cannot establish its overhead.

## Streaming-time panel refresh (#6411)

On a 127K-element, ~1 GB MEP model, the geometry workers were ~100% busy and
then went idle up to ~10 s before stream completion, while the main thread was
0-3% idle for the whole stream. Cause: the hierarchy tree, the status-bar count
and the model statistics each re-derived whole-model data on every streaming
geometry publish (every 500 ms for files over 300 MB). The hierarchy alone took
45-58% of the main thread for over a minute. Holding their geometry-derived
inputs to a 4 s cadence while streaming (exact at stream end) cut readiness to
0.53-0.62x in interleaved cold-load pairs on a loaded machine. A small-to-
large corpus showed no regression. Lessons:

- Check whether the MAIN thread is the drain before touching workers. Here
  `?geomWorkers=2` beat the default 4 and 8, because more workers only
  queued more batches behind a saturated main thread.
- Main-thread waste costs most when the machine is busy: the same build
  varied 42-116 s with host load, and the gain grew with it.
## Post-stream upload drain slice (#6436)

After a large stream completes, the renderer cannot finalize until the upload
queue drains. The queue drained in the 12 ms per-frame slice that exists for
the worker pump during streaming. Allowing 32 ms once the stream has ended and
nobody navigates cut the drain on a 1 GB MEP model from 5.2-6.3 s to 3.2-4.5 s
in interleaved pairs. The streaming phase is unchanged by construction: the
budget is the default whenever geometry streams. Lesson: a time slice sized
for one phase silently carries into the next. Timestamp phase boundaries
(`Stream complete`, `Streaming ended`, `finalizeStreamingAsync complete`)
before assuming the tail is finalize work.
## One full-source hash per load, beside the critical path (#7022)

The loader awaited the placement identity (SHA-256 in 1 MiB chunks) before the
cache lookup, then hashed the same bytes again for the cache write or for a
warm hit's background revalidation. The identity now starts once the bytes are
in hand and is awaited only by finalize (so a complete model still carries it),
the cache write (which stores it) and the revalidation (which compares against
it). A cache entry holding a bare whole-file hash from an older viewer is a
miss, purged and rewritten by the reparse. Each full-source pass now counts as
`hash.fullSource` in the structural counters.

Interleaved real-GPU pairs (Windows Chrome over CDP, five rounds, FZK, Snowdon,
a 54 MB and a 327 MB model, cold and warm) gave identical mesh counts and
identity values. The cache lookup now starts up to ~0.4 s earlier on the 327 MB
model, but first geometry, first visible and load total stayed within the base
spread on every fixture. The pass was never the gate: engine init (cold) and
the IndexedDB read (warm) end at the same time either way. Verdict: structural
win (one loader pass instead of two, none on the critical path), no end-to-end
speed claim.

Lesson: count passes before timing them. The counter showed a second pass per
primary load that the issue never listed: the drawing-markup restore
(`useDrawing2DPersistence`) re-reads the whole Blob and hashes it, because its
localStorage key is a bare SHA-256. Sharing it needs a key migration, so it is
the next lever, not part of this change. Freeing a span from the critical path
only helps if nothing parallel ends at the same moment; check the next span's
end, not just this one's start.

## Drawing persistence keyed by the load's identity (#7035)

The second full-source pass #7022 found is gone. 2D-drawing persistence
(markup and sheet in localStorage, DXF underlays in IndexedDB) was keyed by a
bare whole-file SHA-256 that `useDrawing2DPersistence` computed by re-reading
the file. It is now keyed by the placement identity already on the model
record, so a primary load makes one `hash.fullSource` pass and the FZK
benchmark pins that at 1.

Entries saved under the old key are moved, not dropped. A bare 64-hex key can
be told from an identity key by its shape, so a load pays for the old hash
only when some old-shaped entry is stored, only after the model has finished
loading, and once per file: an identity that has been checked is remembered.
Activations recheck for newly written legacy entries without rereading a successfully hashed File. Failed byte or IndexedDB reads leave the move unchecked and retryable.
That pass is counted as `hash.drawingLegacyKey`, apart from `hash.fullSource`.
Each move writes under the identity key, reads it back and only then removes
the old entry. When a quota failure prevents that write, restore still uses
the readable merged entry while retaining the original and retrying the move
on the next activation. A cleared sheet is an explicit stored choice, so a
legacy sheet cannot revive it.

Verdict: structural win (one pass per load instead of two), no timing claim.
The removed pass ran beside the load, not in front of it.

Lesson: one key served three stores. The issue named the markup; the same
hash also keyed the sheet and the DXF underlays, and re-keying only the markup
would have kept the whole-file hash alive for the other two. Before removing a
derived value, list every store keyed by it.

Bundle: the key resolver, the legacy-key move and the IndexedDB underlay store
are imported on demand, so the change lowers the eager bytes instead of adding
to them. Two things cost more than the code they moved. A first dynamic import
in a chunk brings a preload table that lists every file the imported chunk
depends on. And the bundler groups modules by the set of entries that reach
them, so an on-demand entry that reaches only part of an eager chunk splits
that chunk: importing the underlay store alone (it reaches
`dxfReferencePlane` but not the rest of the store chunk) cut the store chunk
in two. One entry for both, with the eager functions it needs handed over
rather than imported, left every eager chunk as it was. Lesson: after moving
code behind a dynamic import, compare the per-chunk sizes and the eager file
count against the base build, not just the total.

## Placement identity from memory (#6431)

Before parsing, the loader awaited a full-content SHA-256 identity (1 MiB chunks)
that it computed by re-reading the file through `Blob.slice().arrayBuffer()`,
although the file was already in memory. Hashing the in-memory bytes with the
same chunking gives an identical identity. On a 1 GB file, file-read to
parse-start went from 3.9-5.1 s to 0.9-1.1 s, and the gap shrank on every
corpus model. Lesson: look at the gap BEFORE `loadFile` too. Whole-file work
that runs before parsing delays everything behind it, and a profile window that
starts at "first geometry" never shows it.

## Mixed near/far items keep separate frame parts (#6349)

The single-mesh router path (`process_element`, the void host, opening
cutters, and the `produce_element_meshes` fallback chain) now keeps body
items whose f64 frames lie at least 1 km apart as separate meshes instead of
rounding one of them into a shared f32 buffer. Ordinary products never take
the new branch: over the 120-file fixture corpus, 0 of 138,381 geometric
products or openings produced a second frame part, with the local frame off
and on. `perf_probe --iters 1 --fingerprint` over the same corpus matched
base `67efe572b` byte for byte on every file (261,623 meshes, ordered FNV
per file) in both frame modes.

An interleaved native A/B (`ab.sh`, seven rounds) on AC20, ISSUE_129 and
Holter reported only deltas inside the host's own noise; the shared host was
too noisy for a verdict below that noise. A browser worker-pool comparison
of the stream-complete time on fresh Chromium processes (SwiftShader, so the
harness canvas check fails and the worker-pool time comes from the console
log) gave AC20 medians of 596 ms (base) and 496 ms (branch) over seven pairs.
For ISSUE_129, eleven pairs gave 3,110 ms (base) and 3,053 ms (branch). Mesh
counts were identical. Verdict: no measurable cost and no speedup claim.

The lesson: a guard that only diverges on rare input can be shown to be
output-neutral by counting how often the new branch fires across the corpus
and fingerprinting every file on both sides. The guard itself is one origin
comparison per item, which does not show up in timing.

## Mapped-source items keep separate frame parts too (#6446)

The same 1 km frame rule now applies one level down, inside one
`IfcRepresentationMap`'s own items (`mapped_item.rs`, `textured.rs`). A
multi-frame source is never cached or instanced. Over the 120-file fixture
corpus, 0 of 46,339 representation maps and 0 of 33,809 mapped items produced
a second frame part. `perf_probe --iters 1 --fingerprint` matched base
`216453b4e` byte for byte on every file in both frame modes.

Paired native runs on a shared host (load average about 10 on 24 cores) put
the branch-minus-base median deltas inside each fixture's own spread. With 20
alternating pairs per fixture, ISSUE_129 geometry was +0.9%, AC20 total -11%
and Holter total -4%. Verdict: no measurable cost and no speedup claim. Per
item, the only new work is one `Vec` per mapped or opening item on the
fallback and cutter paths, plus one origin comparison. The cache now clones a
source only when it actually inserts it.

## Instanced RTE deltas: one upload per template (#6393, PR #6399)

On a large MEP model with ~45K GPU-instanced occurrences, a browser run
(interleaved base vs branch, same wasm) showed the frame was bound by
`queue.writeBuffer` COUNT, not by shading or fill. The old path wrote each
occurrence's 32-byte camera-relative delta separately, once per pass. Moving
the deltas into a per-template stream that is packed on the CPU (the f64
contract is unchanged) and uploaded once per template, cached per camera,
brought orbit, pan and wheel zoom to vsync. The screenshot stayed
pixel-identical. The lessons:

- Count queue operations per frame before optimising shaders. On this model,
  switching off AO, edges or dropping DPR moved nothing measurable.
- A per-object `writeBuffer` in a per-frame path is a GPU-process IPC cost
  that the main-thread profile shows only as `(program)` time.

## Renderer colour override table (#6076, PR #6148)

A base-versus-branch browser run on a real Archicad architectural IFC, followed
by a 55-file federation of distinct real IFCs from the same test-model folder,
showed that the colour table removes the overlay draw and allocation cost in
both cases. The coloured images stayed visually consistent with the base.
This is a positive end-to-end verdict for those models; the original larger
55-model federation, alpha/emphasis/X-Ray states, and coloured streaming
still need their own acceptance run. The lesson is to measure both draw calls
and GPU-process private memory after applying a lens: the renderer's resident
geometry counter alone omits the allocation that dominated the old path.
See the [browser evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/color-overrides-6148/README.md).

## Reusable swept-disk source definitions (#5785)

The source/instance API is opt-in. Its bounded walk reuses decoded raw
solids within one extraction; the default mesh pipeline remains separate.
Five alternating fresh-process native AC20-FZK-Haus pairs compared merged
main `80d1ba901` with the #5810 source head `55109fdbd`, each with five
inner iterations and ordered mesh fingerprints. Counts and fingerprints were
identical throughout; parse, geometry, and total timing ranges overlapped.
Verdict: no supported default full-load speed change on this fixture. The
lesson is to measure cache benefits in opt-in extraction and browser worker
pools rather than infer them from a default mesh probe. The PR records the
numeric measurements, binary hashes, and fixture provenance.

## Opt-in swept-disk WASM bridge (#5770)

The geometry bridge exposes a new explicit extraction call; ordinary mesh
loading does not call it. For the #5770 control, native `perf_probe` builds
from base `724674528` and bridge head `6e454b771` were byte-identical
(SHA-256 `b5681610450366214773ddaaf808d4fa8ea8fd00894f9ffec5a81ffdc32c9bb4`).
The base is an ancestor of the PR's main parent `f06d11798`, with no intervening
changes under `rust/core`, `rust/geometry`, or `rust/processing`. Both builds used
`cargo build --profile profiling -p ifc-lite-processing --example perf_probe`.
On AC20-FZK-Haus (fixture SHA-256 `ea6f04eaf92fac4d7ad0038bc3d2dfea4c094dd3f516ecc33c50bf1835ca108d`),
`perf_probe <fixture> --iters 1 --json --fingerprint` returned the same ordered
mesh FNV-1a64 `c4d504b83ff698ea`, 285 meshes, 35,940 vertices, and 20,322
triangles from each binary. Verdict: the normal **native** load executes the
same binary, so a noisy timing comparison of those binaries would add no evidence.
After the checker merged, a new five-pair, balanced fresh-process AC20 control
compared a profiling binary from checker source `cdbefec6e` (Rust/Cargo identical
to merged main `80d1ba901`) with bridge source `b72d706de` (identical native
source to the final comment-only head). Each process ran five iterations with
ordered mesh fingerprints. Every run kept the same mesh counts and ordered FNV;
parse, geometry, and total ranges overlapped. Verdict: the bridge preserves
ordinary native-load output, with no supported default-path speed change.
After #5810 advanced main to `ba85514d3`, those timings remain prior-base
evidence. The bridge's current-base diff has no changes under `rust/core`,
`rust/geometry`, `rust/processing`, Cargo manifests/lockfile, the native probe,
or the fixture manifest. Both sides therefore compile the same native default
path; #5810's own control above preserved the ordered mesh fingerprint. This
source-equivalence check supports no new native-load work from the bridge, but
does not turn the earlier timings into a measurement against `ba85514d3`.
The added WASM export's browser startup and opt-in extraction cost were not
measured; this result does not establish a browser worker-pool speed change.
For an opt-in bridge, prove the default path is unchanged separately from
measuring the new call when a frequent caller exists.

## Extrusion cap storage and repeated normals

**Verdict: no clear end-to-end wall-time difference; peak RSS neutral across all four models.**
Despite lower single-thread instruction counts, matched parent-vs-commit native
worker-pool A-B-B-A probes on Pop!_OS preserved identical counts and ordered
fingerprints across all four models with overlapping timing ranges and flat peak
RSS on the three larger models. A follow-up quiet-host alternating `AC20` repeat
at larger sample size resolved the initial small-sample spread as noise,
confirming neutral `AC20` timing and peak RSS with identical fingerprints. Emit both caps from the original rings and reserve space for
the wall quads of every ring. For a single quadrilateral, reuse the ordered
indices only when the pinned ear clipper's winding and strict turn tests
prove its clip order. Recheck that proof when upgrading the triangulator.
Other profiles keep the guarded triangulation and boundary recovery.

A flat face often repeats the same normal. Reuse the inverse-transpose result
only for adjacent bit-identical inputs within a transform. Measure curved
meshes as well as flat faces, since a stream of distinct normals pays for
the comparison without saving any normalizations.

## Exact extrusion source profiles (#5784)

Five interleaved fresh-process native pairs compared merged #5810 main
`ba85514d3` with the exact-profile branch on AC20-FZK-Haus, using five inner
iterations and ordered mesh fingerprints per process. The default load emitted
identical mesh payloads on both sides; parse timings matched, while geometry
and total ranges overlapped. Verdict: no measurable ordinary-load cost or mesh
change on this fixture. The profile decoder is opt-in; the default-load probe
does not measure its extraction cost. The lesson is to keep the source read
separate from renderer geometry and measure opt-in extraction on authored
profile models when that workflow becomes a performance target. The PR records
the numeric measurements and binary/fixture provenance.

## Arbitrary-profile topology validation (#6316)

Five interleaved fresh-process native pairs compared merged #6263 main with
the topology validator on AC20-FZK-Haus, with five inner iterations and ordered
mesh fingerprints per process. Parse, geometry, and total ranges overlapped;
every run emitted identical mesh counts and ordered mesh fingerprints. Verdict:
no measurable default-load cost or mesh change on this fixture. Validation
runs only for an opt-in analytic read of an arbitrary profile, so the ordinary
mesh probe cannot measure its extraction cost. If nominal-quantity callers make
that read frequent, measure it on authored profiles with many line/arc edges and
holes. Keeping validation outside mesh production preserves the normal load;
the PR records paired timings and binary/fixture provenance.

## Opt-in authored and analytic quantity join (#5787)

The authored/analytic quantity join in #6283 runs only when callers request
quantity analysis; normal mesh production does not enter it. An idle-host
native control compared #6272 parent `3e554e841` with join source
`af84e4d2d` in five balanced, interleaved AC20-FZK-Haus pairs, using fresh
probe processes and five iterations per process. After the shared Cargo lock
updated `smallvec` and `thiserror`, a [GitHub-hosted control](https://github.com/LTplus-AG/ifc-lite/actions/runs/36469927760)
repeated the same paired method on exact current-lock parent `185ccf276` and
join head `f278a70a3`. The later viewer/TypeScript merges left the native
probe inputs unchanged. Both controls retained identical mesh counts and all
ordered mesh fingerprints; parse, geometry and total variation overlapped.
Verdict: no supported default-load speed change or mesh-output difference.
The lesson is that a native load probe cannot establish the opt-in join's
latency; measure that through its caller on representative authored-quantity
models if it becomes material.

## Opt-in reinforcing-bar schedule inputs (#5759)

The schedule reuses bounded analytic source views only when a Rust or Python
caller requests it; ordinary mesh loading does not enter this path. A
[GitHub-hosted current-lock control](https://github.com/LTplus-AG/ifc-lite/actions/runs/36475446893)
compared a synthetic parent containing the reviewed quantity join and mapped
source cache with a patch-identical #5801 child on AC20-FZK-Haus. Five balanced,
interleaved fresh-process pairs used five iterations each. Entity, mesh, vertex,
and triangle counts and every ordered mesh fingerprint were identical, while
paired parse, geometry, and total timings varied within noise. Verdict: no
supported default-load timing or mesh-output change. The native source closure
must still be checked against the eventual parent squashes before treating this
as the exact final-base control. The ordinary load probe cannot measure the
opt-in schedule call; measure that on representative authored bars if needed.
The PR carries the paired numbers and fixture/source provenance.

## Opt-in nominal source quantities (#5787)

Nominal swept-disk and extrusion quantities are computed only when the analytic
source API is requested; ordinary mesh production does not call them. After
the #6319 topology parent, five balanced fresh-process AC20-FZK-Haus pairs
compared source-matched profiling binaries with five iterations per process.
All 50 ordered mesh fingerprints and mesh/triangle counts matched. The child
median total was 2 ms higher (30 to 32 ms), but paired total differences ran
from 2 ms faster to 3 ms slower, with overlapping phase ranges. Verdict: no
meaningful default-load regression or speedup is demonstrated. The default
probe does not measure opt-in quantity extraction or browser worker-pool
latency, which need separate caller-level evidence if they become hot paths.
The PR carries paired results, binary/fixture hashes, and source provenance.

## Opt-in extrusion source definitions (#5784)

The extrusion source/instance walk is requested separately from ordinary mesh
production. The final-parent control compared main `888a9a72` (Rust tree
`0997415df1603d5c802bbf658b1dc12001c39990`) with the #6271 source
(Rust tree `88e3c3a26f1e7e4dde087c65cab81ec7d0e9c046`) in five interleaved,
fresh-process AC20-FZK-Haus pairs with five inner iterations each. All 50
ordered mesh fingerprints, mesh counts, vertex counts, and triangle counts
matched. The paired timings varied in both directions, so no supported
default-load speedup or meaningful regression is demonstrated. This control
does not measure opt-in extraction or browser worker-pool latency; measure
those directly if their caller-visible cost becomes material. Paired results
and source provenance are recorded in [PR #6271](https://github.com/LTplus-AG/ifc-lite/pull/6271);
base/head binary SHA-256 values are `a2f586ce7f5c38d1bcd24275e5f1fef4d00b45fcf3b0041cd6d6492b8d389640`
and `2b20fdad11da01f6c4cc9a531509b921347aaa343736488d3658f184b9f3cf9e`,
and the fixture SHA-256 is `ea6f04eaf92fac4d7ad0038bc3d2dfea4c094dd3f516ecc33c50bf1835ca108d`.

## Derived swept-disk metrics (#5754)

The length/bend calculations run only when an analytic description is
requested or serialized, outside normal mesh production. Verdict: default mesh
output is byte-identical (same ordered mesh hash on both revisions); a
default-load probe cannot measure this code's cost, and timing on a contested
host was unresolved. Measure opt-in analytic extraction on representative
swept-disk models separately from ordinary mesh loading.

## Swept-disk source-geometry checks (#5758)

The checker is opt-in and consumes the analytic description without entering
normal mesh production. After #6265 changed the Rust base, five balanced,
interleaved fresh-process native pairs compared main `0c7481ff6` with checker
source `cdbefec6e`, built with the same `profiling` profile and probed on
AC20-FZK-Haus (`--iters 5 --json --fingerprint`). The later main `41825cb48`
changes only workflow/test-script files, so this is also source-matched to that
base. An earlier pair set measured during concurrent compilation was discarded;
the cited set ran after other builds and browser tests stopped. The host still
had background load; parse medians matched, geometry and total ranges
overlapped, and the small median difference is run variation, not a speed
claim. Every run on both sides emitted 285 meshes, 35,940 vertices and
20,322 triangles with the same ordered mesh FNV-1a64 `c4d504b83ff698ea`.

Verdict: no ordinary-load mesh-output difference or measurable cost from this
opt-in checker. The lesson is to measure the checker through an explicit
extraction call on repeated mapped bars if its own latency becomes important;
the default mesh load cannot measure code it never calls. The earlier single
absolute Snowdon observation is not a base/branch comparison.

## Opt-in swept-disk source descriptions (#5559)

The analytic reader runs only when called explicitly; normal mesh loading does
not traverse a directrix through this path. On AC20-FZK-Haus, five interleaved
base/feature pairs of `perf_probe --iters 5 --json --fingerprint` (base
`337aab4f4`, final feature stack) gave median parse/geometry/pipeline-total
times of 6/20/27 ms versus 7/22/29 ms. The base's pipeline-total samples
spanned 23–34 ms and the feature's 24–31 ms; the machine had other builds
running, so the small median difference is not evidence of a speed change.
Every run on both sides emitted 285 meshes, 35,940 vertices and 20,322
triangles with ordered mesh FNV-1a64 `c4d504b83ff698ea`.

Verdict: no mesh-output regression on this ordinary load, and no reliable
performance claim from the contested host. The opt-in extraction's own cost
needs a caller-level measurement on representative swept-disk models if it
becomes a frequent operation; the default pipeline cannot measure that cost.

## Raw-world RTC before f32 narrowing (#5698)

Every built-in raw-coordinate processor now removes the model RTC offset in
f64 through `process_in_rtc_frame`, and element walkers express that offset in
the item frame. Interleaved native probes on a loaded host showed no stable
timing change on AC20-FZK-Haus, ISSUE_129, ISSUE_098 or Holter: run-to-run
spread exceeded any base-versus-branch difference. Only the output of
`860_solid_stratum` changed across the fetched corpus: its national-grid TIN
now keeps its surveyed vertices instead of a 0.5 m f32 grid. The rebase costs
one extra first-vertex probe per raw-coordinate item on models with an RTC
offset; the f64 coordinate parse runs only for items that are actually rebased.
Measure A/B on a shared host by process CPU time and minima, not wall medians:
wall medians swung 10-20% between identical binaries under load.
Element-frame rebasing must go through the cached item path, keyed by its
offset: a bespoke path silently drops content dedup and instancing.

## LV95 site-local vertices and RTC frames (#5684)

Interleaved base-versus-branch native probes on AC20-FZK-Haus and ISSUE_129
showed no stable timing change across run orders. Both fixtures kept identical
mesh, vertex and triangle counts and ordered mesh fingerprints. A private bridge
IFC reproduced the intended geometry change: a site-local thin
member recovered faces lost when the old path subtracted the national-grid RTC
offset from already-f32 vertices. The lesson is to rebase early only when doing
so reduces object-space coordinate magnitude. For genuine raw-world coordinates
in millimetre files, the guarded subtraction must still precede f32 unit
scaling or a small face can quantize at national-grid magnitude. Items
processed in different RTC frames must receive placement before they are merged.

## LandXML credited-stream acceptance (#5050)

The native, generated-source acceptance harness is deliberately independent of
fixture downloads and browser scheduling:

```bash
cargo test --release --package ifc-lite-landxml \
  --test landxml_streaming_bench_5050 -- --ignored --nocapture
```

It generates and validates four production-shaped documents: a 90,000-point /
178,802-face TIN, 20,000 references to one high-valence vertex, 256 small
surfaces, and a TIN with one boundary plus 24 breaklines and 24 contours. Each
document also has 32 COGO points, so final non-terrain metadata delivery is
part of the measured completion boundary. Shape/count assertions and credited
queue invariants are acceptance checks; there are intentionally no time or
throughput thresholds.

`whole_ms` ends when `parse_landxml_document` returns its complete terrain and
plan document. `stream_ms` ends only after 64 KiB input chunks have received
credit, `finish_cursor` has run, and the final `Metadata::End` event has been
drained. Throughput uses source bytes over those respective walls. `queue_peak`
is the session's actual serialized transport queue (`queued_bytes`), which is
bounded by the **512 KiB** credit cap. It is not a memory measurement.

The three retained columns are portable semantic-payload proxies, not RSS or
allocator high-water marks: `retained_surface_or_event_proxy` is the larger of
the direct parser's largest serialized `LandXmlSurface` and a single streamed
surface payload; `retained_nonterrain_proxy` is the serialized plan document;
and `retained_document_proxy` is the complete direct document. They make the
important distinction between the tiny credited transport queue and retained
surface/document state without claiming portable process-memory precision.

Measured once on 2026-09-22 from `0830cc5b7fbc3139089fb67447fb6fd08bf38581`,
Rust `1.93.0-nightly`, Linux 6.6.87.1 WSL2 x86_64, release profile (warm build
and OS cache; timings are evidence, not a comparison baseline):

| Case | Input | Whole / stream ms | Whole / stream MiB/s | Surfaces / points / faces | Boundary / breakline / contour / COGO | Queue peak | Retained surface-or-event / non-terrain / document proxy |
|---|---:|---:|---:|---:|---:|---:|---:|
| large TIN | 6.28 MiB | 338.943 / 640.688 | 18.52 / 9.80 | 1 / 90,000 / 178,802 | 0 / 0 / 0 / 32 | 3.36 KiB (4 events) | 19.76 MiB / 8.00 KiB / 19.77 MiB |
| high-valence references | 876.20 KiB | 49.869 / 91.681 | 17.16 / 9.33 | 1 / 20,001 / 20,000 | 0 / 0 / 0 / 32 | 3.36 KiB (4 events) | 3.10 MiB / 8.00 KiB / 3.11 MiB |
| many surfaces | 52.13 KiB | 3.206 / 5.975 | 15.88 / 8.52 | 256 / 1,024 / 512 | 0 / 0 / 0 / 32 | 3.36 KiB (4 events) | 954 B / 8.00 KiB / 246.09 KiB |
| boundary/breakline/contour | 5.48 KiB | 0.280 / 0.472 | 19.09 / 11.34 | 1 / 4 / 2 | 1 / 24 / 24 / 32 | 5.92 KiB (4 events) | 19.71 KiB / 8.00 KiB / 28.21 KiB |

### One XML driver (C9a, #7784)

Pull and stream used to be four parsers (terrain, plan, alignment, pipe), each
with its own copy of the loop, the prologue, the text rules and the namespace
and attribute handling; `parse_landxml_document` read the bytes three times and
the wasm `parseLandXmlSourceBytes` four. They are now handlers on one
`xml::Driver` and the source is read once. Measured base (main before the
series) against the series head, interleaved, release, on a loaded shared host
(wall time varied by +-10% run to run, so the verdict uses callgrind instruction
counts, which are deterministic; wall medians of 5 runs agree):

| | pull: `parse_landxml_document` over the 10 golden fixtures | `landxml_streaming_bench_5050` (whole + stream, 4 cases) |
|---|---:|---:|
| base | 72.9M instr, 117 ms | 19.13G instr, whole 523 ms / stream 876 ms (large TIN) |
| series head | 25.3M instr (-65%), 51 ms | 11.37G instr (-41%), whole 189 ms / stream 532 ms |

Lessons: (1) the stream cost was the per-token `VecDeque` traffic, the
per-event attribute decode and the namespace-map clone, each done once per
family (four times); the driver does them once. (2) The memchr-driven scanner
removed the byte-at-a-time preflight. (3) Measure instruction counts for a
refactor of this size; the first wall-clock runs differed by more than the
effect of the small steps.

## Schema-specific crate-private registries (#4203, #4996)

Selecting generated per-schema attribute tables by the source file's schema
showed no measured parse, geometry or end-to-end regression on AC20-FZK-Haus
in an interleaved native base-vs-branch probe; the millisecond-quantized
movement stayed inside the base run's own spread, and mesh, vertex and
triangle counts plus the ordered mesh fingerprint were identical on both
revisions (figures in the PR's validation evidence). The lesson: generated
lookup tables can stay crate-private and be selected by the source schema
without changing emitted geometry or adding a measurable normal-load cost;
keep them out of the public Rust surface so this metadata correction does
not create a semver liability.

## Structural surface members through the face/surface machinery (#4206, #5026)

Measured exact merge-base `6500376a2` against the #5026 head on
AC20-FZK-Haus with the pinned toolchain and `profiling` profile, separate
build directories, five interleaved fresh-process base/branch pairs of
`perf_probe --iters 5 --json --fingerprint` on an otherwise-idle x86_64
Windows box. Median parse/geometry/pipeline-total were 8/8/16 ms (base,
total spread 16-17) and 8/8/17 ms (branch, spread 16-19); median full-call
wall 20.16 ms (base, spread 19.43-23.24) vs 19.78 ms (branch, spread
18.68-23.13). Every run on both revisions produced 285 meshes / 35,940
vertices / 19,456 triangles with ordered mesh FNV-1a64 `25ac885b6ff4ad00`.
Verdict: no observed regression and no speed claim; the fixture holds no
`IfcStructuralSurfaceMember`, so the new `IfcFaceSurface` route is never
entered here and this measures only the router's registration cost. Lesson:
a processor added to the built-in table is free until an element selects it.

## Full supported-schema `IfcType` parsing (#4203)

Extending the generated `IfcType::from_str` match from the canonical IFC4X3
catalog to the distinct names in every supported schema showed no parse or
end-to-end load regression on AC20-FZK-Haus in an interleaved native A/B probe.
The ordered mesh fingerprint and mesh, vertex, and triangle counts were
identical. This qualifies the ordinary IFC4 load path, not the cost of parsing
a legacy-only entity mix. The lesson is that generated exact-name match arms
can preserve the hot parser's performance, but a larger enum still needs an
end-to-end parser probe rather than an assumption based on lookup complexity.

## Bounded quick-metadata tree and reachable placement (#4689, #4743)

Measured exact merge-base `74ba2f24e664b37b96e871620fbfdbab653042f3`
against `9a6c88208079c032e577cfd0dfeb401a51ba6542` on AC20-FZK-Haus,
whose bytes matched the fixture manifest. Both native probes used the pinned
Rust toolchain, the `profiling` profile and separate build directories on
x86_64 Windows (Ryzen 9 9900X3D). Five fresh-process pairs per path ran
interleaved on an otherwise-idle machine, with balanced order from
`ab-order.mjs` seed 4743; the OS file cache was not purged.

The stock `perf_probe --iters 1 --json --fingerprint` leaves the bootstrap
disabled. Its base/branch median parse, geometry and pipeline-total times were
16/16, 19/19 and 35/36 ms; full-call wall time was 36.819/37.348 ms (+1.44%,
inside the base's 7.00% spread). That alone does not measure the new planner.
A source-identical probe on both revisions also called
`process_geometry_streaming_with_options_and_bootstrap` with
`emit_quick_metadata_bootstrap: true` and all other options at their defaults.
It used the stock probe's three preparatory index scans, timed callback entry
before cloning the bootstrap, and fingerprinted the clone and meshes after
the full-call timer stopped. Full-call time therefore includes the clone.

With the bootstrap enabled, median parse, geometry and pipeline-total times
were 16/17, 24/24 and 40/42 ms. Full-call wall time was 42.129/43.717 ms:
an observed **1.59 ms (+3.77%) opt-in cost**, just beyond the base's 3.71%
spread, not a no-regression result. Callback readiness was 13.066/14.562 ms
(+11.45%, inside the base's 13.52% spread). This small native cost is accepted
for bounded stack use and correct placement; it is not a browser worker-pool
speed claim or a scaling qualification for unusually large spatial graphs.

All 20 samples retained 285 meshes, 35,940 vertices and 19,456 triangles, with
ordered mesh FNV-1a64 `25ac885b6ff4ad00`. All ten enabled samples retained the
same 12-node, 12,600-byte serialized bootstrap, FNV-1a64 `2c58a0fc6e20ecec`.
The mesh hash covers the stock probe's payload fields, not text metadata,
material definitions, UVs, textures or instancing. The lesson: qualify the
enabled path as well as ordinary load, and report full-call cost separately
from callback readiness and the quantized pipeline timer. A disabled feature's
unchanged load time cannot establish that its new planning pass is free.

## Boolean operands dispatch from the router's built-in table (#4560)

The boolean operand resolver no longer keeps its own list of meshable operand
types; it falls through to the registry's `builtin_processor` for everything
except the two arms that carry `depth` and the cycle guard (`IfcCsgSolid`,
the boolean types). A processor is still built fresh per operand, exactly as
the hand-written arms did, so the only new work per operand is one `Rc`
allocation. Interleaved native A/B/A/B (5 rounds, `ab.sh`) on AC20-FZK-Haus
and ISSUE_129 resolved no phase beyond the base's own noise floor; mesh,
vertex and triangle counts were identical on every round of both fixtures
(285/35,940/19,456 and 1,402/218,365/132,657), as expected: neither corpus
authors a boolean operand of a type the old list lacked. Output changes only
where a boolean names such an operand — `IfcPolygonalFaceSet` cutters on the
Bonsai wall fixture now cut. This is a correctness fix, not a speedup. The
lesson: a second copy of a dispatch table drifts the moment a processor is
registered in one and not the other, and the drift is invisible because the
loser is an `UnsupportedOperand` record nobody reads; derive the operand set
from the registry instead of maintaining it.

## Consolidation keeps small openings on large faces (#4698, #4744)

Measured exact merge-base `2ecf0f096d0f2d6079963040d3293e5964785486`
against `c7e162d01dc8e59473d8e60ada081eb19abb79ef` on AC20-FZK-Haus and
ISSUE_129, both verified against the fixture manifest. The source-identical
stock `perf_probe` was built separately for each revision with the pinned Rust
toolchain and `profiling` profile on x86_64 Windows (Ryzen 9 9900X3D). Each
fixture ran five interleaved fresh-process pairs on an otherwise-idle machine,
using balanced order from `ab-order.mjs` seed 4744 and
`--iters 1 --json --fingerprint`. The three preparatory index scans and
uncontrolled OS file cache are the stock probe's warm-cache boundary.

Base/branch median milliseconds:

| Fixture | Parse | Geometry | Pipeline total | Full-call wall |
|---|---:|---:|---:|---:|
| AC20-FZK-Haus | 16 / 16 | 19 / 19 | 35 / 35 | 36.935 / 36.908 |
| ISSUE_129 | 33 / 32 | 889 / 896 | 924 / 929 | 932.971 / 938.638 |

AC20 retained 285 meshes, 35,940 vertices and 19,456 triangles in every run,
with ordered mesh FNV-1a64 `25ac885b6ff4ad00` on both revisions. ISSUE_129
retained 1,402 meshes but changed from 218,501 vertices / 132,815 triangles
to 219,858 / 135,749; its hash changed from `5dbcc345761e87a8` to
`9138d2efb799991e`, each stable across all five runs of that revision.
This is intentionally not a byte-identical comparison: the filter keeps real
opening rings that the plane-relative rule filled, and those rings also affect
seam conformance and subsequent triangulation. An untimed per-element hash
comparison found changes only in the seven hosts whose ISSUE_129 census rows
this PR repins: #7526, #32810, #59111, #139364, #149277, #244479 and #333923.
Their net increase is 2,934 triangles; every other element's mesh fingerprint
matched. These hashes cover the stock probe's ordered mesh payload, not text
metadata, material definitions, UVs, textures or instancing.

Verdict: no median timing move exceeded the base's measured spread on either fixture.
On ISSUE_129, geometry increased 0.79% against a 2.81% base spread, pipeline
total 0.54% against 3.03%, and full-call wall 0.61% against 3.01%, despite the
intentional output increase. This qualifies the observed native cost of a
correctness fix, not a like-for-like speedup, browser worker-pool result or
heavy-corpus performance verdict. The lesson: a relative speck filter can erase
real holes as its plane grows; constrain it by an absolute width as well, keep
the share guard for load-bearing thin reveal rings, and attribute changed mesh
bytes before interpreting a timing comparison.

## Qualified PDF dash expansion (#4406)

Dash expansion is reachable only from the explicit PDF annotation planner; it
does not enter ordinary IFC element production. An idle source-matched
AC20-FZK-Haus base/branch probe reported equal best parse, geometry and total
phases across five runs. Every run retained the same ordered mesh fingerprint,
mesh count and triangle count. The verdict is no ordinary-load regression, not
a PDF-page throughput claim. The lesson is to charge each dash advance and each
vertex crossed by a continuing run: a piece cap alone does not bound one long
on-run across attacker-controlled path vertices.

## Canonical appearance provenance (#4243)

Item-identified geometry now retains its canonical triangle-order identity at
WASM extraction. A production-browser worker-load A/B against the same Rust
runtime found a small median increase within the baseline run spread on the
public AC20-FZK-Haus fixture; this is not an optimization or a speedup claim.
All measured geometry/color/UV fingerprints and mesh/triangle counts matched.
The additional metadata reuses existing index arrays, with no extra geometry
buffer or transfer at extraction. Streaming fragments can retain an unsplit
source index array; that memory lifetime still requires explicit downstream
ownership and large-model qualification.

The measurement boundary was completed metadata plus geometry worker output,
with fresh Chromium processes and empty model caches. It did not measure
renderer readiness: the stock combined viewer-readiness experiment encountered
a baseline first-load viewport initialization race. Those failed samples were
retained and excluded, not treated as successful loads. The lesson is to name
and qualify the measured boundary before interpreting small load-time deltas.

## Authored metadata wire validation (#4441)

A shared early authoring guard now refuses free-text spellings that the host
mutation writer interprets as structural tokens. The source-matched idle native
AC20 A/B/A/B probe found matching normal-load geometry/total values and mesh
fingerprints, with quantized parse variation. This is a correctness fix, not a
worker-pool optimization. The lesson is to validate text at the shared authored
boundary using the consumer's exact whitespace/token rules; broad trimming can
both miss reserved inputs and reject ordinary Unicode names.
Evidence: `docs/architecture/evidence/authored-wire-tokens/native-load.json`.

## Manual scan registration foundation (#4381)

The correspondence solver is opt-in, bounded to 256 fitting and 256 held-out
points, with fixed-size matrix decompositions and explicit iteration limits.
It is reachable through the dedicated registration API only; parse, element mesh
production, styling and worker-load paths do not invoke it. An interleaved native
AC20-FZK-Haus base/branch probe found equal reported parse/geometry/total phase
medians and a full-wall median difference within the observed run spread. Every
ordered mesh fingerprint and mesh/vertex/triangle count matched. The verdict is
no material regression observed on that fixture, not a load optimization or a
browser worker-pool speed claim. See the [raw measurement](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/scan-registration/native-load-perf.json).

Independent numerical review also ruled out the specialized small-matrix SVD:
its squared-matrix path lost thin but valid correspondence directions. The
bounded direct decomposition and two retained counterexamples prevent repeating
that failure. Small point-to-plane residuals remain no substitute for spatially
distributed check correspondences, as the CRAS evidence demonstrates.

## Incremental streaming finalize (#5358)

**Won.** `Scene.finalizeStreaming` / `finalizeStreamingAsync` used to dissolve
and rebuild every bucket in the scene, so each streamed federated add re-merged
and re-uploaded the whole federation (O(N²) over N models) and briefly held two
GPU copies of all of it. Finalize now rebuilds only the buckets that received
streamed meshes since the last finalize (plus any key already pending); the
in-place colour re-group it exists for only ever concerns those meshes.

Measured with the real `Scene` streaming + finalize + merge/quantize/upload code
over a byte-counting fake `GPUDevice` (10 synthetic models × 20,000 box pieces,
24 colours, two interleaved base/branch runs): the finalize of the 10th add went
from 645-819 ms to about 53 ms (flat per add; the 1st add is unchanged), and the
transient GPU bytes above the resident set during a finalize went from "the
whole federation" (155.7 MB at the 10th add) to "the new model" (15.6 MB). The
final resident bytes and batch counts are identical. The lesson is that the fake
device measures the CPU half exactly and the GPU half as bytes, not driver time.
The viewer's own federated "Add" currently takes the non-streaming
`appendToBatches` path and never reached this finalize, so the win is for
`@ifc-lite/renderer` hosts that stream federated models, and for any finalize
that runs with other models resident.

## Cross-batch shared shapes on the Parquet stream (#5407)

**Won, opt-in.** `?parquet_layout=shared-shapes&stream_shapes=cross-batch` on
`/parse/parquet-stream` sends each distinct shape once per stream instead of once
per batch. Across five fixtures (office, advanced_model, skolebygg, Holter
Tower, and a 342 MB architectural model), the client payload dropped 2.2x to
6.8x against the batch-local shared stream. It planned exactly the buffered
route's vertex rows, and landed 8-43% above the buffered route's bytes, which is
per-batch Parquet framing (17-132 batches). Peak server RSS stayed within
run-to-run noise of the batch-local stream, and every unchanged mode was
byte-identical to base.

Two lessons, both found by measuring rather than by design:

- **A content-hash registry alone is not enough.** Hash-only sharing across
  batches recovered only a third of the gap on the office model (841k vs 295k
  buffered vertices), because rotated repeats are not bit-identical. Stage 1
  (the rotation-aware collator) had to reach across batches too. That means
  keeping each instanced representation's first emitted mesh, not only
  collator templates: a representation seen once per batch is never collated
  inside any one batch.
- **The stream needs the baked basis before its first batch.** Without it,
  site-rotated models (skolebygg, advanced_model, DigitalHub) matched only the
  buffered route run with no basis, 2-5x worse. The frame is chosen before
  meshing, so `process` announces it through the sink's `on_frame` event then.

## The native probe (`perf_probe`)

`rust/processing/examples/perf_probe.rs`, wrapped by `probe.sh`. It drains the
timings the pipeline already publishes (`ProcessingStats`) plus an isolated
`build_entity_index` scan, best-of-N, and prints the split:

```
  parse (pre-geometry)   <ms>   <%>     <- single-threaded; gates time-to-first-geometry
    - index-scan alone   <ms>   <%>     <- isolated build_entity_index (structural scan)
    - entity_scan        <ms>   <%>     <- scan loop + job/quick-metadata building
    - lookup/styles      <ms>   <%>     <- style/material/void resolution
    - preprocess         <ms>   <%>     <- unit scales, RTC detect, site transforms
  geometry               <ms>   <%>     <- rayon-parallel; CSG-dominated on heavy models
    - faceted-brep       <ms>   <%>     <- only with OBS=1 (features observability)
  brep point-cache       <hits>/<misses> (<rate>% memoized)
  csg census             <subtract/union/intersect/clip> | <operand-tris>
```

Flags: `--suite` (all catalogued heavy fixtures on disk), `--iters N`,
`--census` (CSG op distribution), `--json` (stdout; table stays on stderr),
`--fingerprint` (ordered mesh fingerprint, computed outside the timed interval),
`--single-thread` (one rayon worker on the calling thread; for instruction
counting, its times are not comparable with multi-threaded runs),
`OBS=1` env (build with `observability` to fill `faceted_brep_time_ms`).

JSON `allWallMs` measures each complete `process_geometry` call, including final
metadata assembly after the pipeline's `totalMs` timer stops. Use its median
for full-load comparisons; `allTotalsMs` retains the narrower pipeline timer.
For a cold application load, pass `--cold --iters 1` with exactly one fixture
per process. This skips the isolated index scans and reports `fileReadMs` plus
`fullLoadWallMs` (file reading and the complete processing call);
`indexBuildMs` is `null`. Launch a new process for each sample. This does not
purge the operating system's file cache, so report that limitation explicitly.
With `--fingerprint`, `meshFingerprintsFnv1a64` records exact float bits and
ordered mesh identifiers, geometry, color, transforms and bounds. It does not
cover text metadata, material definitions, UV textures or instancing records;
validate those surfaces separately. Alternate base and branch runs in fresh
processes on an idle machine, with the same measurement harness on both sides.

Why `--profile profiling`: release-grade opt but keeps symbols and
`panic=unwind`, so `samply` gets a symbolized flamegraph and per-element
`catch_unwind` isolation still fires. (Plain `release` strips symbols;
`server-release` keeps unwind but strips.)

### Reading it

- **`parse` large** -> the win is in the **single-threaded** scan/decode path;
  it hits every model and is the time-to-first-geometry gate in the viewer.
- **`geometry` large** -> CSG/brep bound; check `csg census` operand-tris and the
  dead-end ledger below before touching the kernel.
- `index-scan alone` vs `entity_scan`: the gap is job-list + quick-metadata
  building layered on the raw scan.

## Instruction counts (`instructions.sh`, #6958)

`scripts/perf/instructions.sh <fixture> [--json] [--keep <dir>]` builds
`perf_probe` with `--features phase-markers` (into `target/phase-markers`, so it
never swaps the binary under `probe.sh`) and runs it once under
`valgrind --tool=callgrind` with `--single-thread --iters 1`. The feature puts a
never-inlined empty marker call on every `ProcessingStats` timer edge
(`rust/processing/src/processor/phase_marks.rs`); callgrind's
`--dump-before=...::phase_marks::*` writes one dump per edge, and
`instructions-report.mjs` folds them into
`{fixture, commit, phases:{parseIr, entityScanIr, lookupIr, preprocessIr,
geometryIr, totalIr}, outside, processIr, meshes, vertices, triangles}`. Each
phase covers exactly the window its millisecond timer covers; `parseIr`
includes the untimed code between the sub-phases, as `parse_time_ms` does.
Without the feature the markers compile to nothing (mesh fingerprints are
identical with the feature off, on, and with `--single-thread`).

- **Determinism.** Entity scan and lookup are exactly reproducible. Across
  independent runs of one binary (some concurrent, on a loaded machine),
  geometry varied by at most 254 Ir of 367M on FZK-Haus (7e-7) and 8,912 Ir of
  28.7G on ISSUE_129 (3e-7); preprocess varied by at most 31 Ir. The residue
  comes from `std::collections::HashMap` per-process hash seeds (probe lengths
  in `clip_mesh_with_half_space`, `promote_cutter_verts_onto_host_faces`,
  `remove_internal_membrane`, `union_all`, and in preprocess); output is
  unaffected. `--single-thread` runs the one rayon worker on the calling thread
  (`use_current_thread`): with a separate worker thread, idle spinning and
  hand-off added noise of up to ~1e-5. Raw runs:
  `evidence/instruction-replay-6958/determinism.json`.
- **Not wall time.** Counts are immune to machine load and need no quiet
  machine, but they ignore memory stalls, cache misses and parallel
  scheduling. Read them as work, not latency.
- **Cost.** ~60-100x a native run: FZK-Haus ~6 s, ISSUE_129 ~2.5 min.
- `perf stat -e instructions:u` is not wired in: it is unavailable under WSL and
  counts from different tools are not comparable with each other.

For historical commits, which have no markers,
`instructions-replay.mjs` injects `rust/processing/examples/instructions_driver.rs`
(one `process_geometry` call between `--dump-before`/`--dump-after` dumps) into
a throwaway worktree per ref via `build-at-ref.sh`, the same worktree builder
`ab.sh` uses for its base side. It counts whole calls only. See the replay
verdict in the ledger below.

## Flamegraph (`flame.sh`)

`samply record` on the profiling binary, opens the Firefox profiler. Click into
`ifc_lite_processing::...` for parse, `ifc_lite_geometry::kernel::...` for CSG.
Install once: `cargo install samply`.

## The WASM / viewer side

The browser can't use `std::time::Instant` (traps on wasm32), so parse phases
are timed in JS. Diagnose there with:

- **PostHog `ifc_model_loaded`** (project IFClite 199147): per-load milestones
  `file_read_ms, metadata_complete_ms, first_geometry_batch_ms,
  first_visible_geometry_ms, stream_complete_ms, total_elapsed_ms` + mesh/vert/tri
  counts. Emitted in `apps/viewer/src/hooks/useIfcLoader.ts`. This is the
  **user-facing** truth (time-to-first-paint, time-to-complete).
- **Console `[stream]` timeline** (`packages/geometry/src/geometry-parallel.ts`)
  and `[useIfc] TOTAL LOAD TIME` lines: `meta @`, `styles @`, `entity-index @`,
  worker-ready, first-batch. These are diagnostics; CI timing and readiness
  use canonical load-trace spans. Count-only console fields remain available.
- **`?perfMem=1`** -> `memoryAccounting` `[mem-summary]` (JS heap, per-worker WASM
  heap, geometry bytes, transport bytes; `apps/viewer/src/lib/perf/memoryAccounting.ts`).
- **CI viewer benchmark** (`.github/workflows/benchmark.yml`, advisory): 6 load
  milestones vs `tests/benchmark/baseline.json`, flags >50% regressions on a PR.
  Run locally: `pnpm test:benchmark:viewer:ci`; check:
  `node scripts/check-benchmark-regression.js --advisory`.
- **`?geomWorkers=N`** and `window.__ifc_lite_viewer_store__` for live poking.

WASM-specific structural cost (not in the native probe, by design):
- **Per-worker file re-decode**: each of N geometry workers re-decodes the whole
  file + rebuilds its own entity index (`packages/geometry/src/worker-count.ts`),
  the ~5x peak-memory driver. Worker count is memory-clamped, not CPU-bound
  (`SMALL_FILE_MB=24`, >512 MB caps to 3-4). More workers do **not** speed up
  CSG (memory-bandwidth bound) - see ledger.
- **No wasm threads in the live path**: `init_thread_pool` exists only in the
  `threads` bundle (off by default); cross-worker parallelism is the JS pool.

## Large-model browser cold-load A/B (#3978)

`browser-cold-ab.sh` (wrapper) / `browser-cold-ab.mts` (harness) / `browser-ab-report.mjs`
(reporter). Preserves the mechanism behind #3921's private large-model
qualification (11 real IFC models, interleaved fresh-Chrome-process base/branch
pairs) as a repeatable, in-repo tool, instead of that mechanism living only as
one-off private scripts and a set of hardware-specific numbers pasted into a
PR description.

**DELIBERATELY MANUAL — NOT WIRED INTO CI.** `node scripts/check-test-wiring.mjs`
does not require a `package.json`/workflow entry for anything under
`scripts/perf/` (the same carve-out `ab.sh`/`probe.sh` already use); nothing
here runs on a PR. By default it launches a dedicated Chromium process per sample
and is meant to be pointed at private multi-hundred-MB models — neither
belongs on a shared runner. `.github/workflows/benchmark.yml` is the separate,
CI-wired, advisory-only sibling and is unaffected.

```bash
# public-fixture A/B, working tree only (repeatability check / no --base):
scripts/perf/browser-cold-ab.sh --skip-branch-build --iters 5

# real base-vs-branch (builds BASE in a throwaway git worktree):
scripts/perf/browser-cold-ab.sh --base origin/main --iters 5

# add private/large local models (never fetched or committed by this tool):
cp scripts/perf/browser-corpus.example.json scripts/perf/browser-corpus.local.json
# edit browser-corpus.local.json with real absolute paths, then:
scripts/perf/browser-cold-ab.sh --corpus scripts/perf/browser-corpus.local.json
```

Set `IFC_GPU_CDP_URL` (exported by the GPU PC launcher) or pass `--cdp-url` to attach to an existing Chromium. The harness rejects `--browser-executable` and `--headed` in this mode. Each sample uses a fresh browser context. Use `--viewer-origin` for a reachable tunnel or proxy and stage the fixture at a path that Chromium can read. WSL paths are converted before timing, and `fixtureRead` records `9p` for UNC paths and `direct` otherwise. CDP launch flags require Chromium's `--enable-automation`. Reports explain when Chromium withholds the flags.

**Span-only release boundary (#7005):** the migration shipped in v10.4.0;
the follow-up package release at `7eeffbb960596669f1a4cb5e0d01e980999e20f6`
was published by [the original release run](https://github.com/LTplus-AG/ifc-lite/actions/runs/38333269170).
The harness now refuses source revisions older than #6979
(`272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7`). The wrapper checks both sources
before building. Direct frozen-dist runs must pass `--branch-revision <sha>`
and, with `--dist-base`, `--base-revision <sha>`; these resolved identities are
saved in `source-revisions.json`. Fetch the migration's Git history first.
These declarations do not authenticate arbitrary dist bytes: retain the matching
build/hash receipt. Runtime completion still requires valid spans, loader success,
renderer finalization and an allocated canvas. Missing traces cannot fall back
to logs. Console mesh/entity/file-size counts and steady-state render diagnostics
remain; no console timing or completion value is accepted. Legacy timing fields
without a canonical span remain null. This removal makes no speed claim.

**What "cold" means, precisely:** each sample gets a brand-new
`chromium.launch()` (no persistent profile) closed completely before the next
one starts — fresh WASM instantiation, fresh geometry-worker pool startup, and
an empty Cache API/localStorage/IndexedDB every time. It does **not** control
the OS file cache (same caveat #3921's own qualification recorded). Observed metadata/render readiness (`metadataRenderReadyMs`) and "first geometry" (`firstBatchWaitMs`/
`firstVisibleGeometryMs`) are reported as separate rows, never collapsed.

**Repeatability:** samples are interleaved (A, B, A, B, …), and the reporter
only calls a delta "real" once it clears the base side's own round-to-round
spread — the same noise-floor discipline as `ab-report.mjs` for the native
probe. Historical runs in the original PR used the app summary as TOTAL;
that metric could precede metadata completion and does not qualify the new
observed boundary. The existing CI `totalWallClockMs` remains unchanged and is
reported separately; no CI baseline is silently regenerated. Old records without
the new readiness field are refused by this manual reporter.

The observed boundary requires metadata, geometry, renderer-summary and canvas
signals, with finite timeout/error failures. It does not qualify search readiness,
cache-tail memory, properties, spatial paths, GPU picking or Firefox. Those issue
#3978 requirements remain follow-ups in this same harness, not implied coverage.
The retained mesh count alone is not geometry-buffer identity.

**Drift detection:** there is no committed golden here to drift silently —
every invocation prints its own base-vs-branch delta from that run's fresh
samples, so a stale number is never read as current. A `totalMeshes` change
between sides invalidates the timing comparison outright (printed as
`OUTPUT CHANGED`, matching `ab-report.mjs`'s fingerprint rule) rather than
being silently absorbed into "faster".

**Verified detection (harness self-test):** `--fault-inject-ms`/
`--fault-inject-side`/`--fault-inject-pattern` route-delay matching requests
(default `\.wasm(\?|$)`) on one interleaved side, to prove the harness
actually notices a regression rather than always reporting "within noise".
Historical request-delay runs verified the old metric's response to startup
delay; they do not validate the new readiness metric. Deterministic delayed-
metadata tests now exercise premature renderer summaries, delayed paint,
metadata failure and timeout refusal without launching a benchmark. A browser
functional smoke remains required before a new performance claim.

**Failures are archived, never silently retried:** a sample that does not
reach `streamCompleteMs` with `totalMeshes > 0` is recorded as failed (not
retried), with a screenshot + console log + error message written to
`scripts/perf/.browser-cold-ab-results/FAILED-*` (gitignored) — the equivalent
of #3921/#3975's preserved failure evidence for renderer SIGILLs.

**Raw cold IFC load only** — this drives the same `.ifc` parse/geometry path
the viewer's real cold load takes, never a prepared-format reload (Fragments/
XKT/XGF); that stays out of scope per the issue.

## Specialized harnesses (when the probe is too coarse)

| Tool | Question it answers |
|------|--------------------|
| `rust/processing/examples/csg_scaling_bench.rs` (`--features csg-capture`) | Does native CSG scale with cores? (captures + replays the void-cut corpus under 1/2/4/8 threads) |
| `rust/export/examples/glb_export_profile.rs` | GLB export phase split (index / mesh / assemble+serialize) + per-type triangle mass |
| `rust/export/examples/index_vs_scan.rs` | For a whole-file helper: how much is the entity index and how much is the scan? |
| `rust/csg-thread-bench/` (detached crate, `build.sh` + `web/serve.mjs`) | Threaded-WASM CSG: atomics tax + SharedArrayBuffer scaling in the browser |

## Five-avenue cold-load audit (#5331)

The [audit record](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/cold-load-audit-5331/README.md) compares current
source and prior shipped, rejected and parked levers. Sparse spline samples
qualified for native cold load; direct attribute construction was rejected;
multipart mapped parts remain unqualified after correctness verification.
Worker dependency packets have no demonstrated native counterpart, and broader
analytic opening coverage needs a new overlap algorithm rather than a weakened
guard. The opening census is diagnostic opportunity evidence, not saved time.
This audit does not claim five shipped wins or a browser speedup.

## Lever ledger (read before spiking)

### Retained processor registry ownership (#3987)

Built-in processor registrations share immutable setup while each router keeps its own failure state and custom replacement behavior. Own-layer native subset comparisons did not establish a meaningful full-load improvement; the cumulative result must not be attributed to this layer. Constructor profiles identify avoided setup work, not a throughput verdict. Keep custom processors and mutable diagnostics independent. Browser performance is a separate verdict; invalid Firefox cohorts and unrun follow-ups provide no supporting result.

### N-ary repair validation (#3925)

Rebase before measuring geometry. The old direct-router census converted survey
coordinates to f32 before subtracting an origin; its apparent covering regressions
were measurements of already-collapsed inputs. Disabling shared-corner protection
to satisfy that census regressed valid large-model cuts. A raw-first union also
improved a synthetic sweep while damaging those cuts. Both were discarded.

Preserve an accepted production union. For an unusable 3D opening union, try one
coordinate-preserving candidate before sequential subtraction. Roof chains need
their own actual-cut checks and a removed-volume upper bound from clean individual
trials; a bounding box alone cannot detect over-removal. Making every diagnostic
trial reject the original path also lost existing cuts and was discarded.

The census coordinate migration uses a reference generated on pre-regression
code, with one independently checked torn-to-closed row recorded separately.
Neither arbitrary golden updates nor local closure scores establish correctness.
Keep real loader output and independent solid measurements in the comparison.
See [the implementation and reference provenance](../../docs/architecture/nary-union-repair.md).
Correctness-only native and worker-pool full-load comparisons across eleven
models were broadly neutral in time and peak memory; the large target's browser
load improved. Five interleaved fresh-process pairs were used per model and
runtime, with OS file cache uncontrolled. Native geometry was byte-identical
except for the intended CSG129 repair. Browser geometry was identical except for
two already-open walls whose reference comparison is recorded in the linked
note. The performance-only stack is evaluated separately against this corrected
baseline. **Lesson:** qualify the browser's actual detail settings too; native
full-detail identity alone does not establish browser identity.

### Retained transient decoder ownership (#4000)

Reusable output buffers and a validated string projection avoid building discarded attribute trees; one-read metadata avoids filling a cache. Expired native decoder/item caches are disposed in a joined scope while trailing georeferencing runs. Own-layer native and actual Chrome worker-pool subset comparisons did not establish a meaningful full-load improvement. Keep the cumulative result separate, include the disposal join and trailing metadata in timing, and do not treat summed worker allocations as simultaneous memory. No isolated browser gain is established here; invalid Firefox cohorts and unrun follow-ups remain excluded.

### Cold-load validation notes

A geometry-complete event does not imply an interactive viewer: metadata,
renderer finalization and the store's loading state can finish later. Compare
fresh browser processes with the target file loaded first, and stop the load
timer only after all of these finish. Exercise GPU picking, visible property
sets and spatial hierarchy afterwards; exercise section generation on demand
and federation separately. Keep integrity extraction outside the timed interval.

Worker memory summaries can finish before renderer finalization. They are not
whole-load peak-memory measurements. Sample through full readiness and name the
metric precisely: summing Chrome process RSS can double-count shared pages.
Readiness polling quantizes short loads; capture the store's readiness event.
Coarse RSS sampling can miss short-lived peaks, so also inspect OS process
high-water marks and state whether they include browser startup.
Preserve failed loads alongside successful samples. Listen for renderer crashes
as well as JavaScript errors, and stop memory sampling on every exit path.

### Shipped wins
- **Surface-model faces skip their type-only decode (native instruction
  hillclimb, 2026-11-10, #9632):** `surface_model_plan::lower` fully decoded every
  face (`decode_by_id`, about 3.5k instructions each) only to learn whether it
  is an `IfcAdvancedFace`, then re-read its bounds from the raw bytes anyway.
  `EntityDecoder::is_plain_face` proves from the bytes that a record is exactly
  `#n=IFCFACE((#a,...));` (STEP whitespace only, upper-case keyword, `u32`
  ids, not already in the entity memo), which the tokenizer always reads as an
  `IfcFace` and cannot refuse, so that decode is skipped; every other record
  decodes as before. Cold single-thread Callgrind, pipeline instructions:
  advanced_model -12.2% (its 13 face-based surface models are lowered 839
  times through styled mapped occurrences, 555k face reads), Holter -3.0%,
  schependomlaan -0.6%, ISSUE_129 -0.1%, FZK flat; ordered `perf_probe`
  mesh fingerprints identical on all five. **Lesson:** the expensive part was
  not the surface model but a decode whose only consumer was a type check;
  look at what a decode's result is used for before making the decode faster.
  The repeated lowering itself (styled occurrences never hit the mapped-source
  cache) and the per-point `point3` re-reads remain; caching either adds
  per-worker memory and was not attempted. Not a wall-time or browser claim.
- **Surface-model points read once per lowering (#9643, native instruction
  hillclimb, 2026-11-11):** a face-based surface model's faces share their
  CartesianPoints, and each lowering read every point once per face using it
  through `point3` (about 1.74M point reads for advanced_model's 13 models,
  lowered 839 times). `surface_model_plan::lower` now keeps a `PointMemo` for
  the duration of the call, filled only by `EntityDecoder::point3_fast`, the
  pure byte fast path of `point3`; any point that path cannot read still goes
  through `point3` on every use, so values, refusals and their counts are
  unchanged. Independent review bounded it: a loop that a later point rejects
  takes its new entries back out, and insertion stops at 65,536 distinct points
  per lowering (past it, points are read uncached, never refused); the memo is
  dropped with the lowering. Measured against main with #9632/#9635/#9636 in:
  advanced_model -12.0%, Holter -1.8%, schependomlaan -0.8%, ISSUE_129 -0.1%,
  FZK flat; `perf_probe` fingerprints identical on all five. **Lesson:** a
  call-scoped memo with a hard cap removes the repeated work without the
  per-worker cache the round rules forbid; review it for rejected-path
  retention, not only for value identity. Not a wall-time or browser claim.
- **Review startup bundle (#7015):** load the Script panel on demand and keep
  CodeMirror's shared state module in its own chunk. Assistant text-edit planning
  still uses `ChangeSet`, while the editor UI stays outside the eager import
  closure. The production bundle clears the unchanged size ceilings; this is a
  byte-size verdict, not a measured load-time improvement. **Lesson:** inspect
  the complete HTML preload closure, and isolate shared state before assuming a
  dynamic panel import makes its dependencies lazy.
- **STEP reals valued in the grammar walk (native instruction hillclimb,
  2026-11-10):** `read_step_number` walked every literal once to admit it
  (#7779) and then gave it to `fast_float2`, which walked it again. The walk
  now folds digits and exponent as it goes; when the mantissa is at most 2^53
  and the power of ten at most 22 in magnitude, one IEEE multiply or divide
  is correctly rounded and therefore gives `fast_float2`'s bits (Clinger's
  fast path; it also subsumes #7880's `N.` case). Everything else still
  goes to `fast_float2`; integers of up to 18 digits take the walk's
  mantissa. About 99.5% of the REAL literals in the tuning fixtures take the
  exact path. Cold single-thread Callgrind, pipeline instructions:
  advanced_model -5.4%, Holter -1.4%, schependomlaan -0.8%, FZK -0.2%,
  ISSUE_129 -0.2%; ordered `perf_probe` mesh fingerprints identical on all
  five, and a 200k-literal bit-for-bit test against `fast_float2`.
  `parse_step_numeric` (generic, also `f32`) is unchanged: valuing in `f64`
  then narrowing would round twice. Not a wall-time or browser claim.
- **Firefox spatial-publication stall (#3983):** Chrome-only cold-load timing
  missed an engine-dependent entity-cache eviction cost. Georeference discovery
  runs through the property-set index during React rendering. Restarting a Map
  iterator for each eviction repeatedly traversed its deleted prefix in Firefox;
  a live eviction cursor preserves LRU ordering without restarting that walk.
  Prepare the source fingerprint and georeferencing in the parser worker and
  carry them with both store publications, so the first render does not rescan
  the source. Deferred-property parses must wait for their complete index before
  preparing georeferencing. **Lesson:** qualify Firefox as well as Chrome, record
  event-loop gaps and visible hierarchy readiness, and keep profiling runs apart
  from uninstrumented timing. A worker-complete event alone cannot establish that
  publishing its result leaves the UI responsive.
- **Pooled orient/weld maps reset in O(mesh) (native instruction hillclimb,
  2026-11-10):** the mesh orienter's vertex and edge maps and the weld's key
  map are per-worker scratch (#3988), `clear()`ed before every mesh. A
  non-empty `HashMap::clear` rewrites every bucket's control byte, so after one
  large mesh every later mesh paid to wipe the large table: on Holter (109k
  meshes) that memset was about 5% of pipeline instructions.
  `scratch_map::reset_for` keeps a pooled table only while it is within 4x of
  the pass's need and otherwise replaces it with one sized for the pass; the
  maps are only probed and inserted into, never iterated, so capacity cannot
  reach the output. Cold single-thread Callgrind, pipeline instructions:
  Holter -4.7%, schependomlaan -2.4%, FZK -1.5%, advanced_model -1.0%,
  ISSUE_129 -0.7%; ordered `perf_probe` mesh fingerprints identical on all
  five. **Lesson:** pooling scratch turns `clear()` into a cost proportional to
  the worst mesh a worker ever saw; check a pooled map's clear cost, not just
  its allocation count. Not a wall-time or browser claim.
- **Weld and orient keys quantised without libm (#9717, native instruction
  hillclimb, 2026-11-11):** the weld's vertex key rounds five `f32` components
  per vertex (two of them the constant zero UV of an untextured mesh) and the
  orienter's weld grid three `f64` coordinates per unique vertex; on x86_64's
  baseline and on wasm32 every `.round()` is a libm call. `grid::round_i32` /
  `round_i64` give the same half-away-from-zero saturating result inline: below
  2^23 (2^52) `x - trunc(x)` is exact and decides the rounding, above it every
  value is already an integer (sweep tests against libm, bit for bit).
  Measured against main with #9632/#9635/#9636 in: advanced_model -2.2%, Holter
  -2.0%, schependomlaan -1.3%, FZK -1.0%, ISSUE_129 -0.1%; `perf_probe`
  fingerprints identical on all five. Not a wall-time or browser claim.
  An independent review found zero differences against libm over all 2^32
  `f32` inputs through both scaling paths. `facet_weld.rs` still rounds its
  normal key through libm (`.round()`, line 126 at #9717); the same helper
  applies there and is left as a follow-up.
- **Native instruction hillclimb, campaign 2: combined result and what was
  parked (2026-11-11).** Current main plus #9643 and #9717 against main
  `004934fa88`, cold single-thread pipeline instructions: advanced_model
  -29.81%, Holter -12.49%, schependomlaan -6.04%, FZK -2.64%, ISSUE_129 -0.89%
  (#9632, #9635 and #9636 alone account for -18.1%, -9.0%, -4.0%, -1.7% and
  -0.6%; main also carries other lanes' changes since `004934fa88`).
  `perf_probe` fingerprints are identical to `004934fa88` on all five. This is
  an instruction-count result: whether it moves wall-clock load time is decided
  by the campaign's native-cold and browser-cold comparison, not here. Parked
  candidates, with upper bounds measured on main `27ce7fc010` before #9643:
  (a) repeated surface-model lowering (styled mapped occurrences re-lower the
  same model; advanced_model lowers 13 models 839 times) could remove at most
  35.2% of advanced_model's pipeline, about 1% on Holter and schependomlaan,
  and 0 elsewhere. It needs a bounded per-worker plan cache; in the browser
  each of 8 workers would lower each model once, keeping about 88% of the
  bound. (b) `orient_mesh_outward_verdict` re-hashing positions and edges
  that `mesh_weld` just hashed has a hard ceiling of the whole function:
  advanced_model 14.2%, Holter 15.5%, schependomlaan 10.5%, FZK 6.7%,
  ISSUE_129 0.9%. Sharing the hashing would remove only part of that. Both sit
  inside the per-element geometry pass (parallel natively, a per-worker serial
  batch in the browser), not in serial parsing. Not started under the
  diminishing-returns stop rule.
- **Native cold-load working set (#3967):** immutable schema classification replaces
  contended global caches; completed BREP signatures are shared within one
  immutable source; the geometry scan supplies ordered georeferencing candidates
  and discovery reads unrelated property sets without retaining them. Large
  sources with `u32` offsets build compact rows in fixed pages, then select a
  direct-address index only when its allocation fits within compact columns.
  Intermediate rows have a source-based budget; unusually dense record streams
  switch to hash coalescing so duplicate records cannot keep growing staging.
  Sparse IDs keep sorted columns; wider sources and supplied hash indexes retain
  their existing representation. Duplicate IDs still resolve to their last
  authored span. Interleaved fresh-process comparisons covered large MEP,
  architecture, sanitary, CSG, structural and bridge models from multiple
  exporters and schemas, including the small guard fixtures: all full-load
  medians improved and every ordered geometry fingerprint matched. Large-model
  peak RSS fell; small-model RSS ranges overlapped. **Lesson:** measure the
  whole call including final metadata and teardown, and measure the index's
  working set, not just time attributed to the scanner. Bounded parallel typed
  scan windows passed scanner parity but added too little end-to-end benefit
  to retain; the compact-index change produced the material gain.
- **CSG topology diagnostic (#3442): no measurable pipeline regression.** The
  record-not-gate closure audit adds a strict directed-edge hash sweep and only
  runs the hairline sweep when strict closure fails. On `140a6d854` versus the
  branch, five-iteration `perf_probe` runs were flat: FZK-Haus best total 9 ->
  9 ms (geometry 5 -> 4 ms), CSG-heavy ISSUE_129 605 -> 604 ms (geometry 586
  -> 586 ms). Mesh, vertex and triangle counts were identical; the only
  intentional observable delta was ISSUE_129's new CSG diagnostic count, 1 ->
  9. **Lesson:** keep this as an audit of the final result only — auditing
  batch intermediates turns diagnostic volume into workload-dependent noise.
- **Shared void-closure verdict (#4796): supported fixtures did not regress;
  heavy result inconclusive.**
  The closure decisions now reuse one directed-edge map, while strict-only
  callers still avoid the lazy hairline phase. Balanced base/branch runs covered
  FZK-Haus, CSG-heavy ISSUE_129, and the heavy Holter model; ordered geometry
  fingerprints and entity/mesh/triangle counts matched on every iteration.
  Controlled FZK-Haus and ISSUE_129 results were flat within mixed paired runs.
  Holter's pooled full-wall median was slightly slower and three of four paired
  medians favored base, while its spread remained too wide for a confident
  regression verdict; a small heavy-model overhead is therefore not excluded.
  This is a native full-load verdict, not a browser worker-pool or UI speedup
  claim. Unlike
  #3442's final-result diagnostic audit, this change shares the edge calculation
  between the existing closure decisions without making hairline analysis eager.
  Raw samples, executable and source hashes, environment, schedule, and metric
  semantics are in
  [`docs/architecture/evidence/closure-verdict/performance-controlled.json`](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/closure-verdict/performance-controlled.json).
  The superseded uncontrolled run is retained beside it as `performance.json`.
- **Entity indexes built and never read** (`index_vs_scan.rs`): `relationships()`
  built a full parallel index and handed it to the decoder, but every decode in it
  is `decode_at_with_id` over the scanner's own spans and only `decode_by_id`
  consults an index. Dead work, deleted. `extract_georeferencing` does need one, so
  it gained a `_with_index` variant and `process_geometry` now passes the index it
  already holds instead of paying a second scan.
  Measured best-of-3 on the release fixtures, ms: O-S1-BWK 327 MB, parallel index
  58.3, bare type scan 180.8, `relationships()` 234.6, `extract_georeferencing()`
  337.6; schependomlaan 47 MB, 8.5 / 27.3 / 38.1 / 48.5. **Honest size: about 1% of
  a large conversion.** It is worth having because it is free and hits every model,
  not because it is big.
  **Lesson, and the reason this entry exists:** check which decode family a helper
  uses before handing it an index. The scan is the larger half of both of these, so
  "share the index" was never going to be the lever it looked like from a sampled
  profile that folded index build, scan and decode into one bucket.
  **Harness gap, third of its kind:** `probe.sh` cannot see this change at all.
  `ProcessingStats` closes its timers before the metadata block that calls
  georeferencing runs, so the probe table is flat on this diff by construction.
  A flat table here is a control, not a measurement.
- **CDT: kill the three O(T)-per-item scans**: ISSUE_129 geometry 1568 -> 646 ms
  (main, pre-seam-conform, is 979), **byte-identical output** on 8 fixtures incl.
  advanced_model (FNV over every mesh). The quality CDT — not the seam conform —
  was the whole cost of `consolidate_coplanar`; the conform's own work
  (`build_seam_map` + `conform_plans`) measures 20 of 1400 CDT cpu-ms, so
  "the conform is slow" was a mis-frame. What was actually slow, per instrumented
  slot-visit counts on one ISSUE_129 load:
  (1) `insert_steiner` renumbered every triangle to splice each Steiner point in
  below the super vertices — **1.07e9** index touches. Fixed by reserving the
  Steiner budget below the super verts at build time, so ids never move.
  (2) `edge_exists` re-scanned every triangle per constraint probe — **4.7e8**
  slot visits. Fixed by materialising the alive-edge set once in
  `enforce_constraints` and applying the flip delta (drop `u-w`, add `apex-q`).
  (3) `locate` was an O(T) canonical scan per inserted point — **2.2e8** slot
  visits. Fixed by a walk from the previous insertion that only answers when the
  triangle STRICTLY contains the point (unique ⇒ same answer as the scan) and
  falls back to the scan on the on-edge tie-break.
  Two smaller ones with the same shape: the encroachment test scanned all
  constraints per skinny candidate (5.9e7 disk tests -> a CSR grid built once per
  refinement), and `constraints` served millions of membership probes from a
  BTreeSet (now an FxHashSet mirror; the BTreeSet stays for the recovery ORDER,
  which is target-independence-critical).
  **Lesson:** all five are output-identical by construction, so the fix is
  measurement, not risk-taking — but only after instrumenting. The prior
  hypothesis chain (lazy seam map, x-range prune, CDT caching by clone/move) all
  measured ~zero because they targeted the 20 ms, not the 1400.
- **Fast first-geometry** (#1185): ship index/styles/first-wave at scan-complete;
  22s -> 11.8s wall to first paint. Overlap parse + geometry.
- **Faceted-brep dedup** (#1184) + **CartesianPoint cache hoist** (#1568/#1572):
  memoize shared points across parts; big win on steel/Tekla.
- **Local-frame f32 collapse** (#1114): per-element origin removes far-from-origin
  jitter and shrinks coordinates.
- **Worker right-sizing** (#1431): `SMALL_FILE_MB` 64->24, -21% peak, 0 regression.
- **Shared entity-index on the export/native path** (#1516/#1533, #1682): one sorted
  `(id,start,end)` binary-search buffer instead of per-worker FxHashMaps, where a
  *single* consumer builds it (streaming glTF export, binary-search columns). This
  shipped and is a real win; it is NOT the viewer huge-file case below (see dead ends).
- **Vertex weld at faceted-brep source** (#1562): closes the volume-metric gap.
- **Incremental affinity publication** (#4051, PR #4052): publish each existing bulk job
  chunk as soon as that chunk's routing keys are ready, keeping the shared decoder/signature
  memo, first wave, chunk boundaries and exact job order, so routing overlaps geometry instead
  of preceding it. Chrome, five interleaved fresh-process pairs per model: equal-model geomean
  readiness **-2.03%** over five models; large MEP **-9.8%** readiness and **-13.3%** geometry
  for **+3.4%** sampled physical bytes; the other four models moved at most 1.4% either way.
  No native or Firefox gain is established, and the memory cost is real, so this is a targeted
  readiness tradeoff. **Lesson, and the reason this entry exists:** the intended "combined"
  map-cache build never recompiled. Timestamp-preserving source restoration let Cargo reuse
  the affinity-only artifact, and forced Turbo execution plus matching bundled hashes did NOT
  catch it; the build log reported no crate compilation. After restoring a variant, force
  mtimes forward or build into a fresh output directory, and read the log for crate
  compilation. Full per-model table:
  `git show 4fbbe8dd5:scripts/perf/evidence/affinity-publication-2026-09-06/results.json`.
- **Retained cold-load stack** (#3985, #3987, #3993, #4000, #4001, #4003, PR #4008): the
  combined native full-load result is a geomean ratio of **0.845** wall and **0.987** max RSS
  over the fixed 11-model corpus, 5 interleaved fresh-process pairs each. **Read the cohort
  size before the ratio here.** The isolated layers ran on 2 or 3 models, not 11 (A, B and C
  on small-Haus + CSG129; D adds CSG177; E is small-Haus + CSG177), so layer E being SLOWER
  at a 1.036 wall geomean is a two-model statement, not a corpus one; the standalone
  ownership subset was slower too. Chrome, also 11 models x 5 pairs: **0.713** full-readiness
  geomean and lower sampled memory (0.904 RSS), but geometry completion slower on several
  models (1.015 geomean) and small-Haus readiness regressed in every pair (1.138). The
  original Firefox cohort is invalid under its own memory-sampling rule. **Lesson:** a good
  combined number licenses no per-layer percentage and does not erase a standalone cost;
  aggregate by median paired ratio then equal-model geomean, and never multiply separate
  layer ratios together.
  Full bundle: `git show 4fbbe8dd5:scripts/perf/evidence/retained-cold-load-2026-09-06/summaries.jsonl`.
- **Server JSON `float_roundtrip`** (#4064, PR #4065): correctness, not perf. The server's
  cached JSON deserialization moved a finite Haus northing and its transform entry by one
  float step; enabling serde_json's `float_roundtrip` preserves both with no tolerance or
  geometry change. The bounded fresh-process HTTP screen kept exact cold geometry and
  data-model bytes and corrected replay parity. **It claims neither a gain nor neutrality**:
  one pair per fixture is not performance qualification, and a processing-probe gain never
  extrapolates to the shipping HTTP artifact. Screen:
  `git show 4fbbe8dd5:scripts/perf/evidence/server-json-roundtrip-4064/screen.json`.
- **Y-up winding correction** (#4056, PR #4058): correctness, no throughput claim. **The
  IFC-to-viewer map `(x, y, z) -> (x, z, -y)` preserves orientation**, so the flat binding's
  extra triangle reversal was wrong; removing it aligns flat winding with transformed normals
  and the native/IFNS route, and a viewer geometry-output revision stops stale cached winding
  from surviving the fix. Simplification and native Y-up export conversion must use that same
  orientation-preserving convention. Canonical native geometry and its determinism manifests
  are unchanged; converted flat indices intentionally differ. A real WASM boundary contract
  pins it: it fails on the old runtime and passes on the correction. **Lesson:** a canonical
  geometry fingerprint cannot certify downstream coordinate conversion, and adaptive batch
  boundaries can expose a route-specific defect by moving otherwise identical entities between
  flat and instanced transport. Browser qualification:
  `git show 4fbbe8dd5:scripts/perf/evidence/yup-orientation-2026-09-07/browser-qualification.json`.

### Retained mesh bookkeeping and no-op copies (#3988)

Orientation reuses deterministic edge adjacency, triangle filters compact their existing index buffer, and welding/content hashing avoid duplicate map probes. Geometry policy, tolerances and traversal/output order remain unchanged. Own-layer native subset comparisons did not establish a meaningful full-load improvement; sampled leaf CPU and the cumulative result cannot establish a layer-specific gain. Preserve exact output and diagnostic oracles, including invalid/degenerate triangles and reused-buffer capacity. No isolated browser gain is established here; invalid Firefox cohorts and unrun follow-ups remain excluded. Owned-weld, sliver-incidence and alternate meshing experiments are not included.

### Dead ends (do NOT re-spike without a new mechanism)
- **Forced inlining of entity-index dispatch (native instruction hillclimb,
  2026-11-10):** forcing `EntityIndexStore::lookup` inline did not reduce pipeline
  instructions on any of four tuning fixtures and exceeded the campaign's
  regression ceiling on the structural fixture. Reverted. A large attributed
  self-instruction share does not imply removable call overhead; let the compiler
  choose unless a different mechanism is demonstrated. This was a cold,
  single-thread Callgrind screen, not a wall-time or browser result.
- **Early-exit columnar binary search (native instruction hillclimb,
  2026-11-10):** replacing the standard library's fixed-iteration search with an
  exact-match early return increased pipeline instructions on the structural and
  architectural tuning fixtures. Reverted independently of the inlining trial.
  Keep the standard search; fewer iterations are not necessarily fewer executed
  instructions. Both trials failed the tuning gate, so the holdout and subsequent
  identity/test/clippy/WASM acceptance gates were deliberately not run. No runtime
  change survived and no browser speedup is claimed.
- **Frame-invariant routing for plan-rotated voided walls** (#5739, PR #6035):
  the two routing fixes were NOT SHIPPED; both were measured on ISSUE_098 against the merge-base. With
  per-element local frames (the viewer default), the analytic prism cut's route
  decisions (per-opening partition check, hairline emit gate at its 64-edge cap)
  read f32 precision in the frame the vertices are stored in, so one 61° wall
  took a different route than in the world frame and stayed open.
  (1) *Comparison cut*: when the rotated-face analytic cut was not closed as
  emitted, make the same cut in the wall frame and keep the better one. It ran
  377 times and won 29; the losing cuts cost ~13 ms each. Result: +29-33%
  single-thread geometry, +27-54% end to end. No pre-cut signal separated the
  winners (defect count, host closure, opening count, edge length, raw or
  consolidated closure, triangle count).
  (2) *World-route mirroring*: run the analytic cut on the world-coordinate copy
  of host and cutters, so a local-frame wall takes exactly the world route.
  - Cost: pinned single-thread user CPU is at or below base (world 10.18 vs
    10.25 s; local 10.38 vs 12.16 s). But end-to-end local geometry is +22%:
    1376-1508 vs 1103-1285 ms over 8 interleaved rounds, and the ranges do not
    overlap. Three walls (#1691248, #1691510, #1701652) move from a ~40 ms local
    prism cut to the world's ~400-460 ms exact wall-frame route, and they sit on
    the critical path.
  - Quality: local-frame closure regresses to world quality. 179 elements are
    worse across rvt01, ISSUE_098 and ISSUE_129. ISSUE_098 goes from 306 to 353
    torn elements.
  - A cheap world-quantized final gate alone leaves the 61° wall open.

  **Shipped instead (option B, local frame only):** two changes, both scoped
  to hosts stored relative to a per-element origin:
  - the wall-frame closure test judges the cut as emitted;
  - the snap tolerance uses the world magnitude.

  World-frame code and output are unchanged: 33/33 fixture output hashes match
  base, including ISSUE_098 and Holter. An earlier unscoped version cost a
  consistent +1.7-2.7% on ISSUE_098 in the world frame, where it was not
  needed.

  Local frame against merge-base a20989951:
  - Pinned single-thread user CPU, 6 interleaved runs:
    - ISSUE_098: 9.05-9.89 s base vs 8.99-10.74 s branch
    - ISSUE_129: 2.11-2.66 vs 2.12-2.54 s
    - Holter: 3.30-3.89 vs 3.11-3.70 s
    - AC20: 0.03 s both
  - Multi-threaded geometry, median of 8 interleaved rounds:
    - ISSUE_098: 866 vs 854 ms
    - ISSUE_129: 971 vs 1010 ms (overlapping ranges; output identical)
    - Holter: 602 vs 612 ms
    - AC20: 21 vs 22 ms
  - Closure: ISSUE_098 local goes from 306 to 305 torn elements, with none
    worse.
  - The 61° wall stays open in the local frame; it is pinned as a known
    residual.

  **Lessons:**
  - A route decision made at stored precision cannot be made frame-invariant
    without redoing the frame's computation. The world route is not the better
    route on real models: the local frame's prism cut closes more walls, more
    cheaply.
  - Judge perf by the multi-threaded critical path as well as by CPU: moving
    work onto a few heavy hosts can lower total CPU and still lengthen the load.
- **Incircle stages C/D without per-call zeroing: measured, WITHDRAWN on
  provenance (native instruction hillclimb, 2026-11-10, PR #9637 closed).** The
  mechanism is real. #9016 hands what stage B cannot decide to
  `geometry_predicates::incircle`, assuming that is rare, but on ISSUE_129
  43,331 calls take that path, and `incircleadapt` zeroes about 20 KB per call
  (two 1152-entry `fin` expansions only ever read below their written length):
  806M of their 1.03G instructions. Continuing from #9016's own stage-B state
  into stages C/D with reused thread-local `fin` scratch measured, alone against
  main: FZK -4.3%, ISSUE_129 -3.3%, Holter -0.4% pipeline instructions, the
  others flat, `perf_probe` fingerprints identical, and the existing bit-identity
  test passed. It was not landed because that port followed the MIT-licensed
  crate's `incircleadapt` operation for operation, and CLA.md §4(a) admits only
  original work in an ordinary contribution. Note the crate reads past a
  written prefix in two places (length-1 `bct`/`cat`/`abt` defaults; `cxtab`,
  whose shadowed length is read as 8), so only the `fin` buffers can safely be
  reused. **To pursue it: upstream the zeroing fix to `geometry-predicates`, or
  write an original exact-sign stage C/D (the CDT reads only the sign) that
  keeps the crate's results in the underflow and overflow ranges the #9016 test
  covers.** Not a wall-time or browser claim.
- **More geometry workers** -> zero CSG speedup: memory-bandwidth bound, not CPU.
- **Shared entity-index for the VIEWER huge-file path** (#1445): CLOSED, branch
  deleted, REFUTED by an end-to-end 722MB re-measure. The retained-size spike looked
  great (152 vs 354 MB/worker, projected ~600 MB lower peak) but `peakWasm` went *up*
  ~680 MB (3930 vs 3250 MB): peak is set *during* the build, `from_columns`
  double-buffers a transient `Vec<(u32,u32,u32)>` + output `Vec<u8>`, and N workers
  building concurrently spike above the old single-FxHashMap footprint. Third
  isolated-bench-misled case after #1429 and Manifold. Do NOT re-attempt without a
  transient-free in-place build — and even then the index is not the dominant cost
  (the per-worker 1x source copy is). (The single-consumer export/native shared index
  above is a *different* thing and did ship.)
- **Threaded WASM CSG** (#1429): 4.19x CSG-only isolated, but whole-pipeline only
  2.33x @ 4 threads and it REGRESSED at 8 threads (atomics tax + SAB scaling). Second
  isolated-bench-misled case. `init_thread_pool` survives in the off-by-default
  `threads` bundle only; the live path is the JS worker pool.
- **Void-cut dedup** (#1286-P5 / #1571): ~4% eligible on real models (plan-rotated
  walls ineligible AND costliest); world-frame cut can't be byte-identical. PARKED.
- **Content-dedup** (#1130): hash re-decodes the subtree, 20-30% slower net. OFF.
  (It became a NET LOSS once rect_fast made CSG cheap — a "regime rot" example: a
  measured win can flip when the surrounding cost regime changes.)
- **Manifold WASM / BSP kernel**: deleted at M9; pure-Rust exact kernel is the only
  one. C++ accelerator was a dead end.
- **Rect-fast void path**: correct where it fires but barely fires (0 on Revit/Tekla);
  not the lever.
- **CSG exact-arith**: ~15ms/cut floor is the arithmetic cost; the only lever there
  is *doing fewer/cheaper cuts* (analytic bypass), not faster exact CSG.
- **`wasm-opt` for size**: a NET LOSS on the *shipped* (brotli-compressed) bundle —
  it grows the brotli-compressed transfer size even when it shrinks the raw `.wasm`.
  Track raw AND brotli, and gate on brotli (what the user downloads).
- **`bnum` fixed-width bigint** (bnum#74): OBSOLETE post-FixedInt; the -8.9% it once
  bought is now ~0%. Another regime-rot casualty.
- **Component parity BVH filtering** (#4054, PR #4060): conservative per-component BVH
  filtering of the exact parity candidate scan, query endpoint and predicates unchanged.
  A one-pair fresh-process Chrome screen over 27 fixtures established NO corpus cold-load
  gain: one candidate run timed out after 240 s waiting for renderer finalization while its
  baseline passed, both sides of the largest fixture timed out closing Chrome, and two
  completed pairs failed the raw geometry-channel gate. **Lesson:** a classification hotspot
  does not extrapolate to an end-to-end win, and no small-component threshold is justified by
  these observations. Rejected source, the only public copy (the spike commits are not on any
  remote): `git show 4fbbe8dd5:scripts/perf/evidence/component-parity-bvh-rejected-2026-09-07/measured-candidate.patch`,
  applied to public base `96ea5f08e` with `git apply --unidiff-zero`. The test-only extension
  `bdc38d30c` chain-applies after it and is likewise public only here:
  `git show 4fbbe8dd5:scripts/perf/evidence/component-parity-bvh-rejected-2026-09-07/later-tests.patch`.
- **CDT constraint-inventory vertex reuse** (#4055, PR #4061): reusing the constraint
  inventory during refinement. Native full processing call over 27 fixtures x 5 interleaved
  fresh-process pairs: **-1.17%** by ratio of model medians, **-1.27%** by median paired ratio.
  Two estimators, not one result. The corrected-orientation browser screen was **+0.63%
  SLOWER** in complete readiness on the historical 11-model subset, and 3 of 27 pairs were
  rejected on TWO different gates, which the evidence deliberately kept apart: the 511 MB and
  263 MB pairs failed the raw mesh-count, canonical-hash, AABB/volume and spatial-multiset
  gates, while the 1.259 GB pair passed every one of those and failed the browser-close
  watchdog on BOTH arms (nonzero exit plus teardown failure). The close hang is unexplained
  and is not evidence about the candidate's geometry. **Lesson:** exact instrumented producer
  output on one fixture does not waive downstream browser mismatches; do not re-spike this on
  a microbenchmark, a normalized mesh comparison or selected-fixture timing. Rejected source,
  the only public copy:
  `git show 4fbbe8dd5:scripts/perf/evidence/rejected-vertex-reuse-2026-09-07/measured-candidate.patch`,
  applied to public base `e40992485` with `git apply --unidiff-zero`. The test follow-up
  `c0ef3e802` chain-applies after it and is likewise public only here:
  `git show 4fbbe8dd5:scripts/perf/evidence/rejected-vertex-reuse-2026-09-07/test-followup.patch`.
- **Owned server mesh-batch transfer** (#4066, PR #4072): an owned sink in the canonical
  processing loop removed the server bridge's deep mesh-buffer copy, preserving the borrowed
  API, retained output, batching, progress, styling and cancellation. Exact output and
  hash-only cache replay passed; the prespecified actual-HTTP readiness continuation gate did
  not. The small and MEP models were slower in their single pairs, and the largest model's
  modest time improvement came with higher sampled RSS. **Lesson:** removing a real
  source-level copy is not by itself an end-to-end gain; unbounded downstream ownership and
  the rest of the pipeline remain the cost. Rejected source, the only public copy:
  `git show 4fbbe8dd5:scripts/perf/evidence/rejected-owned-batches-2026-09-07/measured-candidate.patch`,
  applied to public base `1b95c6652` with `git apply --unidiff-zero`.
- **Server PGO, both variants** (#4059, PRs #4068/#4069/#4070/#4071): the native `perf_probe`
  full-value profile DID qualify: **-9.81%** aggregate processing-call time over 27 models
  (-9.97% on the 22 held out), with exact ordered geometry fingerprints and counts in all 135
  pairs. But the largest model carried a **+5.27%** median-time penalty and aggregate
  whole-process physical footprint rose **1.39%**. Neither actual-server screen inherited it:
  the counter-only HTTP screen and the full-value HTTP screen both missed their predeclared
  continuation threshold, and both kept a CSG diagnostic mismatch on the 263 MB model that
  exact geometry bytes did not waive: Complete-path CSG failures 195 -> 196 on the
  counter-only screen and 194 -> 196 on the full-value one, mechanism tracked at #4067. The
  census varies WITHIN each arm too (native probe baseline 194, 195, 197, 198; candidate 194,
  195, 196, 197), which is why the mismatch is a limitation to explain rather than a
  difference to average away. **Lesson:** a probe win does not transfer to the shipping
  server, which differs in allocator, features, build-std configuration and target. Never
  reuse a profile between the two artifacts. The flags that decide the result, inline because a
  re-spike gets exactly these wrong:
  - control `RUSTFLAGS` is **empty** on both sides;
  - generation adds `-Cprofile-generate=<fresh raw dir>`, plus (Darwin, **counter-only
    continuous training only**) `-Clink-arg=-Wl,-sectalign,__DATA,__llvm_prf_cnts,0x4000` and
    the same for `__llvm_prf_data` / `__llvm_prf_bits`; full-value training adds neither those
    nor `%c` to `LLVM_PROFILE_FILE`;
  - use adds `-Cprofile-use=<merged.profdata> -Cllvm-args=-pgo-warn-missing-function`, and
    the full-value server build adds `-Cllvm-args=-no-pgo-warn-mismatch-comdat-weak=false` on
    top so weak/comdat mismatches are reported rather than hidden;
  - the server artifact is built `CARGO_UNSTABLE_BUILD_STD=std,panic_abort cargo build
    --release -p ifc-lite-server --target aarch64-apple-darwin`, while the probe is
    `cargo build --profile server-release -p ifc-lite-processing --example perf_probe`, which
    is why their profiles are not interchangeable.

  Driver and full recipe: `git show 4fbbe8dd5:scripts/perf/evidence/server-pgo-darwin-2026-09-07/README.md` and
  `git show 4fbbe8dd5:scripts/perf/evidence/server-pgo-darwin-2026-09-07/reproduce`. The three
  screens:
  `git show 4fbbe8dd5:scripts/perf/evidence/native-pgo-current-2026-09-07/README.md`,
  `git show 4fbbe8dd5:scripts/perf/evidence/server-pgo-counter-http-4059/README.md`,
  `git show 4fbbe8dd5:scripts/perf/evidence/server-pgo-full-value-http-4059/README.md`.
- **Canonical type-ordinal handoff across the worker index** (#4031): rejected, no PR opened.
  A fixed 11-model Chrome cohort ran all 110 predeclared fresh-process runs; 109 succeeded and
  one crashed before readiness (CDP errorCode 4), so the independent audit rejected the
  cohort. Across the ten models with five complete pairs, median paired full-readiness changes
  were small and mixed, spanning **-3.07%** (architecture-343) to **+2.46%** (CSG177), with
  CSG177 and Tekla slower in four of five pairs; CSG177's physical footprint was higher in
  EVERY pair. **Lesson:** metadata improved more than full readiness did, so the removed
  reconstruction work never controlled the end-to-end boundary. Evidence is private and the
  verdict lived only in the issue's closing comment until now; the harness fixes it paid for
  landed separately as PRs #4035 and #4037.

### Cold-start / CSG levers — mixed status (read each label)
- **Viewer drawing demand, property-set discovery and parser scheduling (RETAINED, measured):** a saved
  section-overlay preference does not imply an active drawing consumer. Match
  the renderer's section-tool demand, preserve explicit export generation, and
  refresh inputs when a consumer becomes active again. On large cold loads the
  previous hidden section cut blocked metadata delivery and renderer readiness.
  Sorted parser indexes also need no permutation; association-target discovery
  was dead work once all references were indexed. A conservative resident-byte
  ePSet filter skips only proven negatives, retaining the canonical decoder for
  escaped names and possible matches. Disabling only the DXF caller did not
  help: another required georeference consumer paid the same work later.
  Parser reference arrays can overlap the geometry workers' peak allocation.
  Giving geometry a bounded head start reduces that overlap: hand off the
  already-built shared index when a worker finishes, at stream completion, or
  at a source-size-scaled deadline. Always release it on iterator shutdown too.
  Waiting only for worker completion regressed an architecture model; the
  deadline bounds that tradeoff and avoids the parser's fallback scan timeout.
  Keep smaller sources immediate: deferring a structural fixture increased its
  renderer peak despite faster loading; immediate handoff removed that increase.
  Final fresh-process comparisons across MEP, architecture, sanitary, CSG,
  structural and bridge models improved every full-readiness median, with
  matching geometry digests and real GPU picks, properties and spatial paths.
  The large target reduced whole-browser RSS and renderer peak footprint;
  smaller-model total RSS remained variable, so this is not a universal memory
  reduction claim. Actual section-tool activation produced identical cut
  geometry on small and large models. Single-to-federated loading preserved
  selection, properties and spatial hierarchy; metadata-only input still settled.
  Active drawing requests share one queue: geometry, plane and visibility
  changes keep only the newest pending inputs, and superseded cuts cannot
  publish. Parser-worker-unavailable loads do not retain a deferred handoff.
  An interleaved ablation across MEP, CSG, structural, bridge and small models
  found no material full-load or RSS benefit from retaining WASM batch decoder
  memos, including completed BREP signatures. That extra WASM cache machinery
  was removed; the native shared signature cache remains independently useful.
  Clearing local reference variables and delaying only until the first mesh
  batch did not reliably reduce whole-load memory either.
  Rare Chrome ARM64 renderer SIGILLs occurred during the style pre-pass on
  both the performance candidate and the unoptimized corrected baseline.
  Preserve failed runs alongside successful timing samples; successful replays
  do not establish a fix or equal failure rates. Follow-up #3975 carries the
  crash dumps, reproduction conditions and bounded engine/application diagnosis.
  This change does not claim to fix that shared reliability defect.
  Geometry-only events and truncated worker-memory summaries cannot settle it.
Entries below are tagged individually: CANDIDATE (measured once, not validated end-to-end),
SHIPPED (landed with a PR), or RE-REFUTED / NOT SHIPPABLE. Do not read the section as
"all unshipped".
- **GLB export trailing georeferencing** (PARKED after #5357 spike): export
  still does not consume the returned georeferencing metadata, but the old
  whole-file scan explanation is obsolete: extraction now reuses scan candidates.
  Property-set candidate decoding remains. A suppression prototype preserved the
  tested complete GLBs, including site/RTC behavior; its shared-host timings do
  not establish an end-to-end win. A production opt-out must be export-scoped
  and preserve public options compatibility. See the
  [source, observations and qualification limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/export-delivery-5357/README.md).
- **Bounded GLB geometry replay** (NOT SHIPPED after #5557 screen): recording
  the planning pass's meshes on native scratch and replaying them through the
  existing writer avoided a second meshing pass, with complete artifact identity
  in the controlled native screen. The prototype has no first-party native GLB
  consumer: CLI, MCP and viewer source-byte export use WASM, and the viewer's
  loaded-mesh export uses a different path. A replay cache large enough for the
  heavy fixture would undermine the bounded WASM memory contract. Do not add a
  native-only public API without an actual consumer; a future attempt needs a
  consumer and a portable scratch/error policy, or a separately qualified
  memory-bounded WASM design. No browser or CLI gain is established. See the
  [#5557 screen and archived patches](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/bounded-glb-replay-5557/README.md)
  and the earlier #5357 archive above.
- **Brotli quality 11 on the served bundle** (PARKED after #5357 observation):
  the actual deployed WASM response already negotiates Brotli and compiles in
  Chrome. Recompressing those same decoded bytes locally leaves potential
  transfer savings, but there was no authenticated preview to verify altered
  delivery. Actual response headers, transfer/body sizes and byte-identity checks
  are archived above. No deployed improvement or whole-viewer cold-load win is
  claimed; local compressed size alone still cannot qualify this lever.
- **Parser worker's unused WASM compile** (SHIPPED, PR #1851): NOT the "compile outside
  the shared memo" this was first framed as. Verified: on the streaming cold-load path
  (`waitForEntityIndex`, every file >=2 MB) the parser worker eager-compiled the ~3.9 MB
  scanner and then NEVER USED IT — the geometry pre-pass hands over the entity index and
  `entity-scanner.ts` short-circuits before the wasm scan. So the compile was pure waste
  stealing a core from the concurrent pre-pass. Fix = defer the compile (eager only on
  the no-handoff path; lazy on the timeout fallback). Win = CPU-contention relief on the
  parse<->pre-pass overlap; shows on LOW-CORE devices, so read magnitude off the CI
  viewer benchmark / PostHog, not a fast dev machine. Lesson: the "shared compile memo"
  fix was a mis-frame — verify the code path before building the fix the research names.
- **Threaded WASM CSG — in-instance rayon** (RE-REFUTED end-to-end, measured
  2026-07-23; keep in the dead-end column): a fresh browser A/B on ISSUE_129 (the most
  CSG-heavy public model, 71% CSG) settles the old CONTESTED status against threading.
  The CSG *kernel* really does parallelize in WASM (corpus replay 4152 -> 1724 ms,
  **2.41x**), but the **full pipeline REGRESSED**: plain single-thread 6450 ms vs
  threaded-8T 7383 ms = **0.87x** (byte-identical, fp=1402). The atomics tax on the
  serial parse/decode majority (2298 -> 5659 ms, ~2.5x slower) exceeds the CSG savings.
  ISSUE_129 is the *best* case, so lighter models are worse. This vindicates #1429 and
  supersedes the `docs/architecture/csg-threading-design.md` rung-2 "1.6-1.9x
  end-to-end" numbers, which have regime-rotted (see below). Do NOT wire `pkg-threaded`
  without first defeating the whole-pipeline atomics tax (not just the CSG step).
  Data: `csg-thread-bench` build.sh was itself broken (missing shared-memory link args)
  and never booted the threaded bundle until fixed in this PR.
- **Regime rot: CSG is no longer the universal bottleneck.** Native capture 2026-07-23
  (`csg_scaling_bench`): the *expensive-CSG* corpus has collapsed 10-160x vs the
  threading-doc era as the fast paths (rect_fast, analytic bypass, faceted-brep dedup)
  matured. advanced_model CSG = **4%** of load (13/316 ms; doc: 103 jobs/26 s), dental
  32%, ISSUE_068 33%, ISSUE_129 71%. The dominant cost on the majority of models is now
  the **single-threaded parse/prepass/decode/extrude path** (advanced_model 96% non-CSG),
  which gates time-to-first-geometry and hits every model — that, not CSG threading, is
  where the next real speedup lives.
- **Wide-arithmetic exact-CSG bundle** (re-measured 2026-11-11 on the FixedInt kernel: a SMALL lever).
  The old ~1.7x measured bnum on LLVM 21 and no longer describes the kernel. See "Exact
  arithmetic in wasm (2026-11-11)" below and `docs/architecture/wasm-wide-arithmetic.md`.
  V8 runs it only behind `--wasm-wide-arithmetic` or `--wasm-staging` (Chrome 156, Node 27
  alpha); Firefox 155+ runs it by default.
  Correction (2026-11-14): `--wasm-wide-arithmetic` exists (Node 27 alpha and Chrome 156 accept it; `--wasm-staging` implies it). The `BUILD_WIDE` build path and weekly `wide-arithmetic.yml` tripwire were removed on this date, so the command and workflow described above no longer exist. See `docs/architecture/wasm-wide-arithmetic.md`.

- **Content-dedup signature walk on large single BREPs** (~2.00x traversal, SHIPPED #1909):
  `item_dedup_key` walked every face/bound/loop/point of an `IfcFacetedBrep` to build a
  dedup key — a second full traversal mirroring the mesher's own. On a model that is one
  large BREP with no repeats, that key can never pay off. Gated on
  `FACETED_BREP_DEDUP_FACE_LIMIT` (20,000 faces), measured with a **deterministic counter**
  (`EntityDecoder::point_cache_stats()`), not wall-clock: 5,880,000 accesses with dedup on
  vs 2,940,000 with it off on a synthetic 980k-face BREP — exactly 2.00x — and 1.00x after.
  Post-mesh `get_or_cache_by_hash` and `direct_rep_identity` still run, so genuinely repeated
  large geometry still dedups and still instances (asserted by test).
  **Lesson, and the reason this entry exists:** an end-to-end suite verdict **cannot be
  produced for this lever on the current corpus.** The largest BREP across all 163 fixtures
  is 8,848 faces, so nothing in the suite crosses a 20,000-face gate; a base-vs-branch A/B
  swung -10%/+9%/-7% with the sign tracking run order, i.e. pure noise. Do not spend another
  afternoon on `probe.sh --suite` for a threshold this corpus cannot reach — either add a
  fixture above the gate, or measure with a deterministic counter as above. The 20,000 figure
  is a judgement call (an order of magnitude clear of realistic repeated parts, which run to
  low hundreds of faces), not a measured optimum.

### Retained canonical lexical and schema work (#4001)

Reuse checked ID-prefix accumulation and the scanner's existing ASCII proof; obtain native geometry flags from one immutable classification lookup. Generated type parsing checks canonical names before normalization, and schema detection retains the original match priority. Own-layer native subset comparisons showed a modest full-load improvement, not a corpus-wide or browser result. Keep the cumulative verdict separate and exclude invalid Firefox cohorts and unrun follow-ups. Scalar tokenizer dispatch, scanner dictionaries and ordinal transport are separate experiments, not part of this change.

### Measured feature costs (not levers — recorded so nobody re-measures)
- **Re-meshing an edited wall through the wasm mesher (#6232 WP1, measured
  2026-09-27, real-GPU Windows Chrome over CDP, production `vite build`).**
  Commit → rendered frame for `resizeWall` on a wall hosting a window, 20
  resizes each: demo project p50 64 ms / p95 98 ms; AC20-FZK-Haus p50 74 ms /
  p95 83 ms. The re-mesh itself is a small part of that: serialize the
  subgraph ~1 ms, worker pre-pass + produce ~3-6 ms (`scripts/perf/remesh-latency.mjs`,
  node/wasm, AC20 walls with openings: p50 4.4 ms total). The rest is the
  viewer re-rendering on two store updates: the commit's own mutations (~30 ms
  before the worker's answer is even read) and the geometry replacement
  (~18 ms to the drained frame). That is the design's 50 ms p50 budget missed
  by React work the re-mesh does not add, so the lever is fewer re-renders per
  geometry update, not the mesher. In a dev build the same loop is ~200 ms
  (React dev mode dominates a CPU profile). The first request per model also
  pays a one-time whole-file pre-pass for the style wire (AC20: ~170 ms).

- **Re-mesh commit → frame, render-cost follow-up (#6232, measured
  2026-09-28, same harness, production builds, 5 interleaved rounds of 20
  resizes, fresh tab per run).** Median p50 / p95: demo 71.5 / 82.6 ms →
  45.1 / 59.0 ms; AC20-FZK-Haus 72.9 / 84.1 ms → 47.1 / 63.0 ms (every
  branch round's p50 42-48.5 ms, every base round's 64.8-77.1 ms). The mesher
  was never the cost; the viewer shell was. Counted with a fiber-commit hook in
  a dev build: one resize was 19 store notifications and 6 commits, and three
  of those commits re-rendered `ViewerLayout`, the whole app, because hooks
  mounted there (`useSearchIndex`, `useUnexportedChangesGuard`, and
  `useModelUrlAutoload` via `useIfc()`) select `models`, which every geometry
  update republishes. The levers, in order of effect: those hooks moved to a
  leaf (`ShellStoreEffects`) or off `useIfc()`; the hierarchy reads `models`
  through a selector that keeps its identity while the same ids have geometry
  (a re-mesh), so the panel and its rows stop re-rendering; the file/export
  commands, ribbon and Author tab select primitives or the
  model roster (`useModelRoster`) instead of `useIfc()`; a positional batch is
  one store update (was N + 1); `useModelSelection` and `useLevelDisplayEffect`
  stop writing unchanged state back on every `models` change. Left: the edit
  commit still re-renders what legitimately reacts to `mutationVersion`
  (hierarchy authored rows, undo buttons, change counts), and the placed
  spatial index is rebuilt 200 ms after each edit, off the latency path but
  O(model).

- **Local-frame void-cut origin preservation** (#3446, measured 2026-08-31,
  base = `2edd144329`, arm64 native). This correctness fix keeps a rotated
  local-frame cut's centre and nested origin out of absolute-world `f32`.
  `probe.sh --iters 5 --json` found no performance signal: AC20-FZK-Haus best
  total/geometry was 10/5 -> 9/5 ms (base totals 14,10,10,10,10; branch
  11,10,9,9,9); ISSUE_129 was 623/604 -> 627/608 ms, inside the base's
  623..633 ms spread. Mesh/vertex/triangle counts match on both fixtures
  (AC20 285/35940/19456; ISSUE_129 1402/218346/132673). The branch intentionally
  changes the far-field void corpus, so the pinned native/wasm manifests and
  arm64 determinism harness are the stronger output evidence. Holter was not
  measured: its fixture endpoint repeatedly served a SHA-256 mismatch.

- **Legacy-site georeference negative-zero recovery (#3546 residual): no
  measurable geometry-pipeline regression.** The localized raw-record scan runs
  only while extracting `IfcSite.RefLatitude`/`RefLongitude`; it deliberately
  leaves the shared integer tokenizer untouched. Interleaved five-round native
  `perf_probe` A/B (`3d9ab0e30` -> `e81f41d66`, Apple Silicon) was below the
  harness's noise threshold: FZK-Haus total 10 -> 10 ms (mesh/vertex/triangle
  counts 285/35,940/19,456 on both); CSG-heavy ISSUE_129 total 608 -> 609 ms
  (+0.16%, base spread 2.96%) and geometry 591 -> 592 ms (+0.17%, base spread
  3.38%), with identical 1,402/218,346/132,673 output counts. **Lesson:** this
  compatibility recovery is metadata-only and too rare/small for this coarse
  end-to-end probe to distinguish from run noise; retain the behavioral fixtures
  rather than treating the apparent one-millisecond movement as a regression.
- **Geometry fingerprint pass: world AABB + volume + closure verdict**
  (#1891/#1988, PR #1993, measured 2026-08-02, base = merge-base `8f139a8e`).
  The pass gained a per-triangle tetra determinant and a six-way bounds update.
  Verdict: **hashing OFF is unaffected, hashing ON costs a fraction of a
  percent.** Output byte-identical throughout — mesh/vertex/triangle counts
  unchanged on every fixture, and an FNV-1a over every `geometryHashValues`
  entry is equal base-vs-branch on all three (so the new arrays did not perturb
  the fingerprint they ride with).
  - Native `probe.sh --iters 5`, interleaved rounds, hashing off (the only mode
    the native pipeline has — see the harness gap below): AC20-FZK-Haus
    10 -> 10 ms total; ISSUE_129 median-of-6-rounds +1.4% inside a ±10%
    round-to-round band (per-round minima 683..984 ms on base alone);
    Holter/ISSUE_053 977 -> 967 ms (-1.0%). No signal either way.
  - WASM boundary (`buildPrePassOnce` + `processGeometryBatch` in node, 3
    interleaved rounds), min ms base -> branch: AC20 off 49.0 -> 49.1 (+0.2%),
    on 50.1 -> 50.5 (+0.8%); ISSUE_129 off 1983.9 -> 1987.9 (+0.2%), on
    1989.0 -> 1999.4 (+0.5%); Holter off 3555.7 -> 3600.1 (+1.2%), on
    3790.6 -> 3849.8 (+1.6%).
  - Turning the SWITCH on is the real cost, and it is the same on both sides:
    off -> on is +2.9%/+0.6%/+6.9% on branch versus +2.2%/+0.3%/+6.6% on base,
    i.e. this PR adds ~0.3-0.7 pp to a surcharge that only the diff feature pays.
  - Honest outlier: hashing-off on Holter reads +1.2% at the wasm boundary while
    the native probe on the same fixture reads -1.0%. Nothing in the
    hashing-off path changed — the hasher is `None`, so every new accumulator is
    dead code — and the delta sits inside the base's own 3528..3584 ms spread,
    so read it as the 3.7 KB binary-size / code-layout shift, not added work.
  - **Harness gap, worth fixing before the next hashing change:** `perf_probe`
    CANNOT reach the hashing path. `process_geometry` -> `processor/jobs.rs`
    hardcodes `MeshProductionOptions::default()`, so `geometry_hash` is always
    `None` natively and the fingerprint pass only exists behind
    `IfcAPI::setComputeGeometryHashes`. The hashing-on numbers above therefore
    come from driving the real wasm entry point, not from `probe.sh`.

- **Second harness gap, same shape: `probe.sh` cannot reach the SYMBOLIC path
  either** (found on #2358, 2026-08-11). `perf_probe` drives `process_geometry`,
  which never populates `symbolic_data`; annotation/placement work hangs off a
  separate entry point, `extract_symbolic_data`, called by the wasm binding and
  the server. So a symbolic-only change produces a **flat, identical probe table
  on both sides** — which reads exactly like "no regression" but is a control,
  not a measurement. If the diff is under `rust/processing/src/symbolic/`, say so
  and drive `extract_symbolic_data` directly, rather than pasting a zero.
  The `symbolic_probe` processing example times that public API and reports
  complete symbolic JSON fingerprints outside the timed interval. Build the
  same example at both source pins, then interleave the binaries; pass a fixture
  and `1` for one extraction per fresh process. This supplements the geometry
  worker-pool probe and does not establish browser performance.
  - **And pick the fixture by whether it exercises the branch, not by the default.**
    #2358 only does extra work when a symbolic rep's `ContextOfItems` is a full
    `IfcGeometricRepresentationContext`. The default fixture AC20-FZK-Haus has
    **zero** such reps (all 34 are SubContext) and C20-Institute zero of 316;
    `dental_clinic.ifc` has **1080**. Scan the corpus for the shape your diff
    touches before measuring, or the "canonical" fixture will confirm nothing.
  - Related trap when reading byte-identity on this path: **every WCS in the
    corpus is the identity**, which is precisely why the #2358 bug survived —
    resolving it correctly and never resolving it agree on every shipped fixture.
    Identical output there is evidence about the corpus, not about the change.

### Retained prepass source fingerprint sharing (#3985)

The existing prepass can publish the exact full-byte source key through a fresh per-load shared cell, including malformed tails. The parser uses it only when already ready; prior entry points and unavailable-cell fallback remain compatible without another source copy or worker. Retained cumulative qualification is not an isolated percentage claim. Record actual parser/prepass key origin when diagnosing overlap; an unavailable key can still pay the original parser hash.

### Reading the FIELD telemetry (PostHog) — verdicts and traps

- **A per-model PostHog regression alert is device-mix noise until you control for
  device — and at this traffic level it CANNOT be made to control for device**
  (2026-08-08, alert "Per-model load regression — any model >2x baseline").
  It fired at `x_change = 2.29` on one fingerprint (76.7 MB / 6668 meshes,
  14406 -> 32994 ms median). It is **NOT a regression.**
  - The decisive estimator is the **within-person same-model paired ratio**:
    for every (person, model) cell with loads in both windows, `median(recent) /
    median(baseline)`. Fleet-wide that is **0.927** (IQR 0.852-1.127) over 24
    cells / 16 persons / 97 loads — i.e. slightly *faster*. This holds the device
    constant by construction, which is the only property that matters here.
  - The fingerprint that fired has **zero** paired persons: 11 loads in 90 days by
    10 different people, no person in both windows. Its paired ratio is not
    small, it is **undefined** — there was never a regression estimate, only a
    comparison of one set of laptops against another.
  - **A per-model alert is not salvageable at current volume.** Across the whole
    17-day window, **no** model fingerprint has more than **one** paired person
    (24 fingerprints have exactly 1, 1825 have 0). Any per-model gate strong
    enough to be sound can never fire. Alert **fleet-wide** on the pooled paired
    ratio and keep per-model as a drill-down insight.
  - **Two tempting controls that are circular — do not lean on them.** (1)
    Normalising each load by that person's own median ms/MB *over the full
    window* looks great (it collapses 2.29x to 1.00x) but the divisor is computed
    from inside the suspect window, so a real uniform 2x regression normalises to
    ~1.4x and a person whose only loads are recent cancels out by construction.
    If you normalise, build the divisor from the **baseline window only**.
    (2) "The one person who loaded it on both recent builds got faster" compares
    two *recent* builds to each other and never bridges the windows.
  **Lesson:** the alert's anti-false-positive gates (>=5 loads, >=3 persons per
  window, recent p25 >= baseline median) are all satisfiable by five loads from
  five *different* laptops. Person count is not person *overlap*. This is the
  second retracted field perf claim on this project (see the #2183 "compression
  is worse" retraction) — both died to contaminated measurement, not to bad code.
- **A `total_triangles` change for one file can split WITHIN a single build.**
  On the fingerprint above, build `1aa498e26339` emitted **both** 4423296 (two
  persons) and 4432196 (a third) — same file, same `mesh_count` (6668), same
  `file_size_mb` to 2dp. Because the split is inside one build, every
  commit-range / "which merge changed the mesher" argument is moot, and so is
  fingerprint collision (it would need two files matching to +-5 KB and +-0
  meshes while differing 0.2% in triangles). An identical mesh roster with more
  triangles distributed *within* it means **environment-conditional
  triangulation on a deterministic code path** — most plausibly a CSG void cut
  that failed and fell back under memory pressure on one run. Note the CI
  determinism manifests would **not** catch this (pinned fixtures, controlled
  memory), so if CSG fallback is the mechanism it is known-by-design variance,
  not a latent determinism defect. `total_csg_failures` now rides
  `ifc_model_loaded` so this is answerable from telemetry. Do **not** spend a
  probe on `?geomWorkers=N`: `useIfcLoader.ts` documents that worker count cannot
  affect output (disjoint deterministic element slices), so that probe is
  predicted clean by the codebase itself.
- **`mesh_count` and `total_triangles` count FLAT meshes only, and the flat /
  instanced split is decided per WASM batch call.** An occurrence is instanced
  when its representation repeats often enough *within one call*, so anything
  that changes call composition moves geometry between the flat list and the
  instancing shards without changing what renders: the wall-clock adaptive batch
  sizer, the device-dependent worker count, and a hung-call replay at one job per
  call. Measured on a synthetic heavy model: identical rendered geometry came out
  as 549 meshes / 242,052 flat triangles on an idle host and 683 / 243,660 under
  CPU load. So "the geomWorkers probe is predicted clean" holds for rendered
  geometry, not for these two telemetry fields. A small `mesh_count` delta with a
  LARGE `total_triangles` delta is the other signature: a skipped element (see
  the "In-call geometry heartbeat replaces wall-clock element skips" section near
  the top of this file); read `hung_elements_skipped` first.
- **`total_elapsed_ms` is not pure compute — it contained an unbounded hidden-tab
  stall** (#2385, fixed). `useIfcLoader` awaited a bare `requestAnimationFrame`
  at stream-complete; rAF is never serviced while the document is hidden, so a
  tabbed-away load parked there indefinitely. Field evidence: 30 days of loads
  contain a 25-hour and a 3.4-hour `total_elapsed_ms`, and 20 loads over 60 s of
  post-stream time on models under 5000 meshes — durations no amount of finalize
  work can produce. 5.5% of all loads (420 / 7605) spent over 10 s after
  `stream_complete_ms`. **When mining this event, treat `total_elapsed_ms` minus
  `stream_complete_ms` above ~30 s as a visibility artifact, not compute, on any
  data captured before this fix.** That duration cut is a stopgap and has a real
  cost — it also hides a genuine slow-finalize regression. `ifc_model_loaded` now
  carries **`was_hidden`**; once it has 17 days of history, filter on
  `was_hidden != true` instead, which excludes the artifact without blinding the
  metric.
- **BVH construction no longer sorts every subtree synchronously** (#5252).
  The old `BVH.build` re-sorted each node's index slice and blocked the main
  thread during phase 2. A bounded median selection now builds the same exact
  leaf set with expected O(N log N) work; a heap-sort fallback bounds adversarial
  partitions. The async builder also slices phase 2, yielding through a timer
  while visible so Chromium can paint, and through the existing scheduler while
  hidden so background timer throttling does not stall the load. Keep exact
  query equivalence against brute-force AABB tests as the correctness oracle:
  tree shape and node order may change. A phase-2 microbench cannot establish a
  load win; use interleaved cold browser loads of the same IFC and compare
  spatial readiness, total load, mesh counts and visible-frame progress. The
  initial Holter browser cohort confirmed frame progress and no 14-second load,
  but concurrent host jobs made its small timing delta inconclusive.

#### Field properties on every load and journey (#6961)

`ifc_model_loaded` now carries the same milestones on every load path (wasm
streaming, cache, server, IFCX, GLB, point cloud, LandXML), plus main-thread
health, worker bytes, the journey and the perf-flag arm. Absent always means
"not measured", never 0; a value the load path measured itself always wins.

| property | meaning |
|---|---|
| `first_visible_geometry_ms` | first pixel: the paint after the first geometry append (`geometry.firstVisible`). Was wasm-only; now also cache. |
| `spatial_ready_ms` | spatial tree usable (`parser.spatialReady`; on a cache hit, the store restore `cache.storeReady`). New. |
| `metadata_complete_ms` | properties usable (`parser.complete`; cache: `cache.storeReady`). Was wasm-only. |
| `stream_complete_ms` | last geometry batch appended (`geometry.streamComplete`). Was wasm-only; now also cache. |
| `milestone_source` | `trace`: the four come from the load's streamed milestones. `commit`: a single-step path (server, IFCX, GLB, point cloud, LandXML) committed the model at once, so all four are its `total_elapsed_ms`. Never compare a `commit` row's first pixel with a `trace` row's. |
| `journey` | charter journey: `J1` cold open, `J2` cache hit, `J4` federated add. |
| `cache_tier` | `source`, `mesh-only` or `none` (the cache plan for this load). |
| `worker_count` | geometry workers the pool started (absent on paths without a pool). |
| `main_thread_blocked_ms` | sum of long-animation-frame `blockingDuration` (or long-task time over 50 ms where LoAF is missing) for frames starting between load start and capture. |
| `longest_long_frame_ms`, `long_frame_count` | the longest such frame and how many there were. |
| `long_frame_source` | `loaf` or `longtask`; compare rows of the same source only. All four main-thread fields are absent where the engine has neither (Firefox, Safari). |
| `worker_transfer_bytes` | mesh bytes the geometry workers handed the main thread plus the parser's transport bytes, from `memoryAccounting` (already on every load). 0 when a pool ran and moved nothing; absent when no pool ran (cache, server). It counts payload bytes, not the clone estimate `?perfTrace=1` records per message. |
| `perf_flags` | the M7 arm: `default`, or the non-default flags as sorted `id=value` pairs joined by `,` (read at capture). |
| `load_path` | now actually arrives. The scrubber deleted it until #6961 (the key matches the `path` word); the closed vocabulary `wasm`/`cache`/`server`/`point-cloud`/`landxml` is now kept. Rows before that have no `load_path` and no `journey`, so a pre-#6961 cache hit reads as `J1`: judge `J1` against `J2` only on a baseline captured entirely after this change. |

How it is measured without the tracer. With `?perfTrace=1` off, every load
gets a `FieldLoadTrace` (`apps/viewer/src/lib/perf/fieldLoadTrace.ts`) in place
of the old no-op trace: it records the first time of each milestone and the
load attributes that the instrumented call sites already pass, and nothing
else (spans, records and worker merges stay no-ops). Main-thread health comes
from one `PerformanceObserver` on `long-animation-frame` (and `longtask`),
created when the first load starts and reading back missed frames through its
`buffered` replay; it only fires on frames over 50 ms and keeps at most 2,000.
Both, and the three events below, live in an on-demand chunk
(`lib/perf/fieldTelemetry.ts`), so the entry chunk grows by about 600 raw
bytes. The recording tracer was not an option: it keeps every span, a counter
registry and a 20k-entry frame log, and counting message bytes walks every
worker payload.

Sampled events. All carry `journey`, `perf_flags`, `was_hidden` and, where a model is
loaded, `file_size_mb`/`mesh_count` from the last load (the same model key as
`ifc_model_loaded`); nothing else identifies the model.

| event | journey | what | sample rate, and why |
|---|---|---|---|
| `ifc_inspect` | J5 | `inspect_ms`: viewport click to the paint after the properties panel committed that entity | 10% of selection clicks, at most 10 per page session. Clicks outnumber loads by an order of magnitude; the paired ratio needs a few samples per person per window, not every click. Sent only when the panel is open. |
| `ifc_navigate` | J6 | `frame_p50_ms`, `frame_p95_ms`, `frame_max_ms` over 120 camera-interaction frames (orbit, pan, zoom), excluding each interaction's first frame, frames while geometry streams and hidden-tab frames | once per page session, every session: one row per session is already the cap. Frame intervals include the adaptive render throttle, which is what the user sees. |
| `viewer_boot` | J0 | `drop_target_ms` (navigation to the empty viewer's drop target enabled), `engine_wasm_compiled_ms` (navigation to the prewarmed engine compiled), `engine_wasm_compile_ms` (the prewarm's own fetch + compile), `engine_wasm_compiled` | once per page load, every page load. Sent when both are known, or 30 s after the field chunk loads. `drop_target_ms` is absent when a load started first; `engine_wasm_compile_ms` is absent when a load joined the compile; both are absent when the prewarm was skipped (Save-Data, 2G). |

#### The field verdict (#6961)

`scripts/perf/field-verdict.mjs` applies the paired-ratio method above to one
deployed build: per (event, metric, journey, person, model) cell,
`median(recent) / median(baseline)`, where recent is the judged build's rows
and the divisor comes from the baseline window (the 14 days before that build
first appeared) and from the `default` arm only. A group is one (event, metric,
journey, arm); its ratio is each person's median cell ratio, then the median
across people. Cells are not the unit because one federated batch is dozens of
them: on build `8d3ffe9d1f62` two people owned 28 of 42 cells, so the cell
median read 1.86 while the median person read 0.96. `regressed` needs speed
(1 / ratio) below 0.95 and a 99% person bootstrap interval excluding 1; past the
threshold without that is `inconclusive`. Fewer than 5 paired people is
`insufficient`, the common case at current volume, and is not a pass.
`file_read_ms` and `federated_session_loads` are reported, never judged: the
first barely depends on the app, so the output warns when it moves, and the
second shows when a J4 change comes with bigger batches. `was_hidden = true`
rows and bot traffic are excluded in the query.

```bash
node scripts/perf/field-verdict.mjs --print-sql --build <sha> > verdict.sql   # the HogQL below, filled in
POSTHOG_PERSONAL_API_KEY=... node scripts/perf/field-verdict-fetch.mjs --build <sha> --out result.json
node scripts/perf/field-verdict.mjs result.json --build <sha>                  # markdown; --json for data
POSTHOG_PERSONAL_API_KEY=... node scripts/perf/field-verdict-fetch.mjs --rolling --out rolling.json
node scripts/perf/field-verdict.mjs rolling.json --rolling                     # last 7 days vs the prior 14
```

`.github/workflows/field-verdict.yml` runs this daily at 05:15 UTC, before the
05:45 deploy, against the build production has served since the previous
deploy, and posts the markdown on the PR that build's commit came from (once
per build). It needs one repository secret, `POSTHOG_PERSONAL_API_KEY`: a
PostHog personal API key with only `query:read`, scoped to project 199147
(EU cloud). Without it every run skips with a notice. Each run also writes the
rolling verdict (`--rolling`) to its summary: builds ship about twice a day, so a
single build rarely has enough paired people, and a week does. Opening a thread
when a group regresses is not wired yet; it waits on the rolling verdict staying
quiet for two weeks.

The HogQL the script expects (`__BUILD__` is the 12-character
`app_build_sha`, `__BASELINE_DAYS__` the baseline length; the script reads it
from this block). It already aggregates to one row per (person, model,
journey, arm, metric, window) cell, not per load. `field-verdict-fetch.mjs`
appends one `LIMIT` and fails rather than judge a result that reaches it.
PostHog answers 400 to `OFFSET` on a personal API key, so it cannot page.
`__WINDOW__` and `__SCOPE__` come from `field-verdict.mjs`: per build, recent is
the judged build and baseline the `__BASELINE_DAYS__` days before it first
appeared, among people who used it; `--rolling`, recent is the last 7 days and
baseline the 14 before, among people active in the last 7 days:

<!-- field-verdict-hogql -->
```sql
SELECT
  event,
  journey,
  arm,
  person,
  model,
  metric,
  window,
  quantile(0.5)(value) AS median,
  count() AS n
FROM (
  SELECT
    event,
    -- Rows before #6961 carry no `journey` (and no `load_path`: the scrubber
    -- deleted it), so they fall back to load_target; a pre-#6961 cache hit
    -- therefore reads as J1.
    coalesce(
      toString(properties.journey),
      multiIf(
        event = 'ifc_model_loaded' AND properties.load_target = 'federated', 'J4',
        event = 'ifc_model_loaded' AND properties.load_path = 'cache', 'J2',
        event = 'ifc_model_loaded', 'J1',
        event = 'ifc_inspect', 'J5',
        event = 'ifc_navigate', 'J6',
        'J0'
      )
    ) AS journey,
    coalesce(toString(properties.perf_flags), 'default') AS arm,
    toString(person_id) AS person,
    -- The model is its format plus size to 10 KB: no name ever leaves the browser.
    if(event = 'viewer_boot', '-', concat(coalesce(toString(properties.format), '?'), ':', toString(round(toFloat(properties.file_size_mb), 2)))) AS model,
    __WINDOW__ AS window,
    arrayJoin(arrayFilter(m -> isNotNull(m.2), [
      tuple('total_elapsed_ms', toFloat(properties.total_elapsed_ms)),
      tuple('file_read_ms', toFloat(properties.file_read_ms)),
      -- Bigger batches lengthen J4 timings without any code change.
      tuple('federated_session_loads', if(event = 'ifc_model_loaded' AND properties.load_target = 'federated', toFloat(countIf(event = 'ifc_model_loaded' AND properties.load_target = 'federated') OVER (PARTITION BY properties.$session_id)), NULL)),
      tuple('first_visible_geometry_ms', toFloat(properties.first_visible_geometry_ms)),
      tuple('spatial_ready_ms', toFloat(properties.spatial_ready_ms)),
      tuple('metadata_complete_ms', toFloat(properties.metadata_complete_ms)),
      tuple('stream_complete_ms', toFloat(properties.stream_complete_ms)),
      tuple('main_thread_blocked_ms', toFloat(properties.main_thread_blocked_ms)),
      tuple('inspect_ms', toFloat(properties.inspect_ms)),
      tuple('frame_p95_ms', toFloat(properties.frame_p95_ms)),
      tuple('drop_target_ms', toFloat(properties.drop_target_ms)),
      tuple('engine_wasm_compile_ms', toFloat(properties.engine_wasm_compile_ms))
    ])) AS pair,
    pair.1 AS metric,
    pair.2 AS value
  FROM events
  WHERE event IN ('ifc_model_loaded', 'ifc_inspect', 'ifc_navigate', 'viewer_boot')
    AND __SCOPE__
    -- A load spanning a tab switch timed the user's absence (#2385).
    AND NOT ifNull(toString(properties.was_hidden) = 'true', false)
    AND NOT ifNull(toString(properties.$virt_is_bot) = 'true', false)
)
GROUP BY event, journey, arm, person, model, metric, window
ORDER BY event, journey, metric, person, model, window
```

### Source and buffer ownership during WASM prepass (#3989)

Source-session reuse, binding-owned index adoption and direct transfer of already-owned mesh getter arrays preserve byte-taking compatibility and source-replacement resets. The standalone own-layer native subset was slower in full-load timing, while Holter's measured peak memory fell; the cause remains unestablished and favorable memory does not waive the timing concern. The intended integrated merge parent differs from that standalone comparison, and its proposed comparison remains unrun; results with different parents must not be pooled. Combined native/browser results do not isolate a gain for this layer, and invalid Firefox cohorts provide no throughput evidence. Real WASM contracts verify returned buffers survive handle free, memory growth and transfer, including textures. Establish ownership at the binding: a JavaScript view does not remove the WASM input copy, and borrowed WASM-memory views must not be transferred as owned output.

### Remaining sharded prepass column adoption (#6537)

The [retained source-matched hosted qualification](https://github.com/LTplus-AG/ifc-lite/blob/5081a5efadc3072e6b710fd8e1c3b22aa6aafa9b/scripts/perf/evidence/owned-prepass-columns-6537/README.md) is neutral: every public family had mixed paired elapsed deltas, with no consistent default SDK throughput improvement or measured comparative RSS gain. Complete produced CPU-channel identity and unnormalized diagnostics matched across fresh default-pool samples, with original shard activation logs retained. Historical local refusals remain separate and provide no timing verdict. This is not native, full-viewer, metadata or GPU evidence.

Both sharded prepass bindings adopt numeric columns already copied into WASM by the ABI; geometry-worker index installation already adopts them under #3989. Original-order discovery precedes sorting/deduplication, preserving class alignment, every discovery occurrence and last-occurrence lookup precedence. Actual native pointer and real-WASM controls qualify that ownership contract. On unsorted input, later index construction can overlap existing sort transients with discovered jobs/spans: deleting a clone does not prove a lower physical memory peak or faster loading. The finite hosted result does not isolate that allocation lifetime or an elapsed cause. The durable evidence passed bounded data-only extraction, literal-original comparison and replay controls.

A [separate public GNI correctness inspection](https://github.com/LTplus-AG/ifc-lite/blob/b0a8c2f00091dea356e2a06472b1bb82ef8f2c55/scripts/perf/evidence/public-gni-fullpool-6537/README.md) completed this unchanged source through the default pool under its separately declared correctness resource budget. It is not a paired performance comparison or admission under the timing memory ceiling. Integration and review disposition remain separate.

### Standing constraints
- Geometry is **client-side only** (no server meshing).
- One mesh home: `produce_element_meshes` - a fix in one pipeline diverges the other.
- Parity gates: `mesh_determinism` manifests (x86_64 + arm64 + wasm32),
  `styling_parity`, `exact_predicate_determinism`. A real output change re-pins them.

### Manual browser readiness boundary (#3978)

The manual server matches deployed COOP/COEP (`same-origin` / `credentialless`)
and records `crossOriginIsolated` plus SharedArrayBuffer availability, refusing
samples without them. `--port` selects both server and shared benchmark-page
origin; the default remains 3000 for CI compatibility.

`metadataRenderReadyMs` is the first successful observation from a 100ms polling
loop after file selection: metadata, geometry, renderer-completion logs and a
canvas check. WebGPU falls back to nonzero canvas dimensions, so this is not a
pixel-readback or exact paint timestamp. Screenshots are separate post-boundary
artifacts. Polling and automation latency are included; differences on that
scale cannot establish small-model causal gains. The manual path skips the
legacy fixed one-second pre-observation sleep; CI keeps its original default.

Manual runs default to five interleaved pairs. Fewer pairs remain available for
functional smoke checks, but the reporter withholds noise estimates and performance
verdicts. Any failed sample makes the report exit nonzero, including when other
rounds completed. Renderer readiness requires the successful streaming-finalization
log; the app summary and an allocated canvas do not establish GPU readiness.

For local real-GPU Chrome qualification, pass `--headed --browser-executable
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` to either manual
entrypoint. The record includes the selected executable, browser version, headed
mode and GPU arguments. The default remains bundled Chromium headless, which may
not provide WebGPU on a particular host; renderer failure invalidates that sample.
Never compare different launch modes or browser artifacts as a code A/B.

Headless bundled Chromium has no GPU adapter, so a renderer-readiness smoke needs headed
installed Chrome with cross-origin isolation and SharedArrayBuffer; the first three #3978
attempts are retained as invalid for exactly that reason (PR #4035). Capture and
fixture/runtime hashes: `git show 4fbbe8dd5:scripts/perf/evidence/harness-readiness-3978-2026-09-06/capture.json`.

### Retained column-native metadata preparation (#3985)

Keep pre-scanned numeric entity columns through categorization and reuse equivalent borrowed columns during cache index serialization. The shared validated row walk retains stable duplicates, deferred atoms and complete reference access; generic iterable indexes remain supported. This removes transient reference-object reconstruction without adding another loader or dropping metadata. Retained cumulative qualification does not establish an isolated per-layer percentage.

### Retained cold-load work: search index ownership (#3993)

The viewer shell owns search indexing for the lifetime of each loaded model.
Search interfaces consume the same records, so opening or closing search does
not create another owner or abandon its index. Cleanup releases in-flight
claims, and stale promises cannot replace a newer build. Lifecycle tests cover
StrictMode, unmount and partial/final metadata publications. This removes
redundant work and preserves search availability; no separate cold-load speedup
is attributed to this layer. Final frozen-artifact functional runs exercise actual search, model-ID resolution,
properties and GPU picking with one and multiple models, including cache-hit
reopening. Coverage limits ride the retained cold-load stack bullet under Shipped wins.

### Retained parser publication and receiver ownership (#3985)

Pack immutable type-index publication once and reuse partial columns on complete, retaining legacy transport and shared source access. Terminate the completed parser worker before receiver hydration and use the compact maximum ID during ingestion. Retained as cumulative cold-load work, with no isolated percentage attributed. Qualification must include full property/reference access, federation and memory through cache completion; worker completion alone is not readiness.

### Retained cold-load work: exact LOD keys (#3991)

Bounded LOD cell neighborhoods use exact integer keys containing all three cell
coordinates and the full entity ID. Inputs outside the proved range keep the
existing string representation. The independent tuple oracle checks identical
representatives and triangle order, including range boundaries, subviews,
nonfinite coordinates and full-width entity IDs. This removes per-vertex key
allocation; no isolated end-to-end speedup is attributed to this layer. The
retained cold-load stack must carry its cumulative browser qualification,
including picking and peak-memory observations, before landing.

### Retained cold-load work: bounded cache compression (#4003)

Geometry cache compression can run in one lazy module worker, using the same
codec and bounded chunk window as the workerless writer. The viewer opts in;
SDK callers retain the workerless default. Only fresh serialized chunks transfer,
and worker failures reject the cache write with deterministic disposal. This
moves compression off the interaction thread without removing its CPU or memory
cost. Cumulative qualification must include cache completion, full-lifetime
memory and actual cache reopening; raw IFC timing must not be replaced by a
prepared reload. No isolated throughput gain is attributed to this layer.

Explicit corpus entries are mandatory: missing files, duplicate fixture labels
and colliding filename keys fail before launching a browser. Default outputs use
a fresh per-run directory; existing JSONL/report/screenshot evidence is refused
rather than overwritten. Ref comparisons require a source WASM build and verify
the bundled viewer engine has the same hash after Turbo. They do not fetch a
published engine as a substitute. Without wasm-pack, supply independently frozen
distributions directly to the TypeScript entrypoint and retain their provenance.
`--skip-branch-build` labels its input as supplied distribution, not a verified
current-commit build. The wrapper retains the temporary base through child exit
and then removes it while preserving the child failure status.


### Appearance preview ownership and batch restoration (#4243)

A production-viewer API experiment on normally loaded FZK geometry found that
isolating shared batches for reversible appearance previews left persistent
partitions after cancellation. Exact geometry/bounds and GPU rectangle-picking
results survived, but repeated broad edits would retain extra draw batches.
Cohort-scoped restoration now stages a replacement only for descendants of the
same original batch once all related drafts close. Committed textured owners
remain separate; later Undo can rejoin their flat parts. The actual viewer
returned to the original batch count and primary geometry GPU residency.

This experiment measures synchronous Scene/Renderer preview phases, not IFC
planning, image decoding, end-to-end Apply latency, or GPU completion. The fixture
bounds the result to its eligible non-instanced owners; it does not qualify a
large-model whole-scope workflow. Resource snapshots exclude pick/highlight
caches and do not capture transient staging peaks. Restoration respects original
allocation limits and keeps valid split batches with a reported warning if
replacement allocation fails. The lesson is to check the post-cancel draw
structure as well as geometry and picking: a correct image alone hid persistent
batch fragmentation.

### Appearance Apply composition and unchanged dependency rows (#4243)

A real Convento whole-model Apply profile located synchronous dependency row
serialization and nested atomic snapshots in the click handler. Keep unchanged
non-binding source rows as bounded byte scans and compose appearance edits
inside the command's existing detached transaction; standalone helpers remain
atomic. Three interleaved fresh-browser A/B pairs show a combined reduction in
Apply delay, with identical geometry/UV bytes for all authored parts and intact
Undo/Redo and non-target-model isolation. The remaining frame stall still fails
the intended interaction smoothness bar. This is a development-viewer action
measurement, not cold-load throughput, GPU completion, or an isolated attribution
to either change. Raw samples and artifact hashes are retained in
`docs/architecture/evidence/appearance/appearance-apply-paired-summary.json` and
`appearance-apply-paired-manifest.json`. Preserve transaction ownership and
rollback checks while addressing the remaining work; do not remove them to
make an incomplete commit appear faster.

### Opt-in appearance planning (#4243)

Appearance planning invokes canonical mesh production for the source and planned
styles so preview topology agrees with reopening the exported IFC. It adds no
call to the ordinary load pipeline. Interleaved base/branch native house probes
found unchanged ordered mesh fingerprints and no observed ordinary-load timing
regression. This is a regression verdict, not a browser speedup claim. Keep
projection work in a cancellable worker and bound aggregate output as well as
input: a shared coordinate list can otherwise multiply into many UV arrays.

The planner must also resolve load-time RTC and material-layer context once per
request. Comparing two equally misconfigured routers can falsely certify empty
georeferenced triangles or an unsliced layer-bearing product; topology equality
alone is not proof of agreement with reopening. This context work stays on the
opt-in planner path and does not change ordinary load callers.

Embedded-header preflight reads PNG dimensions directly and walks bounded JPEG
markers through the STEP hex bytes. It neither copies the complete compressed
image nor allocates pixels before the plan budget is checked; ordinary raster
decoding remains unchanged.

### Effective appearance scope catalog (#4243)

The optional Rust catalog shares the planner's bounded effective-source decoder
and returns canonical product classes and type identities; it does not add a
call to ordinary model loading. Exact source-built base and branch WASM
distributions were compared through the actual browser worker pool in fresh,
interleaved processes. Every geometry fingerprint matched and no material
ordinary-load regression was observed within sample variation. This is a
regression check, not a speedup claim or a measurement of catalog latency.
Retain the bounded decode and shared cancellation lifecycle instead of
reimplementing IFC type relationships in the UI. Reproduction provenance and
samples are in `appearance-catalog-load-evidence.json`; the observation ends at
worker-model readiness, not renderer readiness.

### Prepared-overlay comparison ownership (#4243)

Compare a private borrowed overlay descriptor synchronously against the detached
checkpoint. Cloning the live overlay solely to compare it adds allocation while
providing no additional isolation; original/draft/prepared/publication snapshots
remain deep copies. Cyclic escaped values, skip-history edits and rollback
rejection remain covered. A fresh real Convento Apply profile with this change
and the earlier command/dependency changes still locates substantial synchronous
work in dependency scanning and authored-data/history construction plus retained
snapshots. This single sampled run does not establish an isolated improvement
for comparison-only clone removal. Keep ownership guards while investigating
preparation outside the Apply interaction. The profile, timing, summary and
exact source/runtime hashes are in
`docs/architecture/evidence/appearance/appearance-apply-after-comparison-*`.

### Appearance dependency validation: immutable source byte scan (#4243)

The Apply CPU profile identified effective dependency capture and repeated overlay
copies as the dominant main-thread work. Unchanged source rows already use
immutable markers in history checkpoints; decoding, rewriting and re-encoding
large coordinate rows only to extract references therefore adds no validation
information. Read those non-binding rows with the canonical source-byte scanner.
Keep edited, authored, retyped and inverse-binding rows on the effective STEP
writer path, with unchanged byte/reference budgets and compressed-source support.

Three interleaved fresh-browser Convento pairs showed a consistent end-to-end
Apply improvement when combined with removing nested appearance transactions.
This is a combined result, not an isolated speedup for the scanner. Geometry,
UVs, owner identity, Undo/Redo and the untouched federated model were checked;
the remaining main-thread stall still fails the intended smoothness requirement.
Do not treat fewer copies or a faster helper microbenchmark as acceptance: retain
the paired interaction measurement and continue profiling transaction preparation.

### Finite page appearance composition (#4260)

The opt-in page planner bakes topology-preserving PNG charts and retains source
texture density outside the page. It adds a PNG encoder to WASM; ordinary loading
does not invoke the new operation. Source-verified baseline and final runtimes
were compared in fresh interleaved browser workers under identical JS/assets.
All geometry, color, UV and provenance fingerprints matched. A small ordinary
worker-readiness increase was observed with overlapping samples; this is neither
a speedup nor a zero-cost claim. Retain the explicit atlas budgets and source
fidelity floor rather than silently downsampling photos to page resolution.
Exact runtime provenance, samples and deltas are in `pdf-page-load-evidence.json`;
page compositing latency and renderer readiness were not measured by this check.

### Cooperative appearance command preparation (#4336)

The appearance command now consumes owned cooperative entity operations and keeps
its final source, dependency, resource and history checks synchronous. A fresh
real Convento browser interaction confirms that preparation yields, but the
final synchronous phase still produces a visible long task and rendering gaps
remain during preparation. This is an observational integration sample, not an
isolated speedup or smoothness-complete verdict. Do not infer responsiveness from
an async return type or successful cancellation tests. Retain the exact fences
while addressing remaining synchronous dependency work separately. Raw timing,
source/runtime identity and functional Undo/Redo evidence are recorded under
`docs/architecture/evidence/appearance/appearance-cooperative-apply-*`.

### Calibrated image annotation creation (#4308)

The opt-in native annotation planner reuses canonical placement, schema validation and per-element geometry production. A source-matched ordinary worker-load A/B observed a small increase with overlapping samples and identical geometry/provenance; no speedup or zero-cost claim is made. Final JavaScript/assets were identical while the verified IFC WASM was swapped, so this checks runtime size/initialization effects without invoking annotation creation. See [the exact runtime hashes and paired samples](annotation-plane-load-evidence.json). Annotation creation and the downstream Save Into Model UI are outside this load measurement.

### Captured mesh authoring (#4380)

The opt-in captured-surface planner shares annotation authoring's canonical
product path; it does not modify ordinary geometry loading. Interleaved native
ordinary-load probes retained all mesh/vertex/triangle counts, but quantized and
noisy samples were inconclusive. Exclusive machine idleness was not established,
so these are smoke evidence only, not a speedup, regression or browser worker-pool
latency claim. The lesson is to compare triangle-corner geometry and UVs across
capture authoring and normal import: valid canonical welding may change vertex
layout while preserving the surface and seams. [Raw source-matched samples and
limitations](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/captured-mesh/native-load.json)
record the experiment; capture-creation and integrated UI timing remain separate.

### Appearance preparation input scheduling (#4336)

Fresh background tasks allow trusted viewport and Discard input to run during broad
Apply preparation. In the paired real Convento viewer workflow, scheduler.yield
continuations painted frames but delayed trusted input until completion. This is
a different mechanism from timer-clamping or microbenchmark speedups: it trades
slightly longer elapsed preparation for earlier user interaction. The exact final
transaction fence is unchanged and still blocks. Identical runtime and canonical
owner/mesh output were verified across paired runs; cancellation published no IFC
or history changes. Raw evidence, memory caveats and methodology live in
`docs/architecture/evidence/appearance/apply-responsiveness/README.md`.

### Opt-in evaluated occurrence appearance (#4404)

Occurrence-local normalization runs only during an explicit appearance plan;
ordinary loading keeps its existing pipeline. Interleaved AC20 base/branch native
load probes found no resolvable regression at the probe's integer-millisecond
phase precision, with identical ordered mesh fingerprints and geometry counts.
This is native load evidence, not a worker-pool speedup or conversion-latency
claim. Preserve the opt-in boundary and measure broad authoring separately when
its host UI lands. [Raw samples and measurement limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-occurrences/native-load.json)
record the comparison.

The F6 composite-allocation follow-up keeps compaction inside authoring only.
Repeated base/branch AC20 load probes retained identical phase timings at the
probe's measurement precision and identical ordered mesh fingerprints. This
supports no resolvable native-load regression, not an authoring or worker-pool
speedup. Preserve literal-versus-reference schema slots when compacting plans;
never trade semantic fidelity for convenient generic string rewriting.
[Follow-up samples and limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-occurrences/allocation-load.json).

### Evaluated face masks and tessellatable-body policy (#4404)

Face masks and the widened evaluated policy live only inside an explicit
appearance plan; normal loading does not touch them. The interleaved,
order-balanced native AC20 base/branch probe (nine rounds per side, prebuilt
profiling binaries, `scripts/perf/ab-order.mjs` seed 4404) found phase
medians equal or within two milliseconds, every phase inside the reporter's
noise band, and the reporter refused a verdict because the base's own spread
exceeded its 15% threshold on a machine shared with other builds. This is
"no resolvable change", not a speedup or a regression claim, and no browser
worker-pool measurement was made. A separate `--fingerprint` run of both
binaries reports identical mesh, vertex and triangle counts and identical
ordered geometry fingerprints. Tool lesson: at the time of this probe
`scripts/perf/ab-order.mjs`'s CLI guard compared `import.meta.url` with a bare
`file://` prefix and printed nothing on Windows, so `ab.sh` there produced
zero rounds and a vacuous "within noise" verdict; the probe drove `roundOrder`
directly and checked the run count. #4541 fixed the guard with
`pathToFileURL`; always check the round count `ab.sh` reports.
[Raw rounds](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-face-masks/native-load.json) and [fingerprints](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-face-masks/native-fingerprints.json).

The #4550 native/wasm fingerprint-parity follow-up makes the existing
per-element local frame explicit only inside opt-in appearance planning. Fresh
interleaved base/branch and branch/base AC20 normal-load controls resolved no
change at the probe's phase precision, and every run retained identical mesh,
vertex and triangle counts plus ordered geometry fingerprint. The useful lesson
is to select frame policy per router before its caches are populated: a
process-global override would make concurrent native planning unsafe, while
changing the native load default would needlessly disturb deterministic output.
An interleaved release A/B over the real AC20 mapped-member
`plan_appearance` path also retained the same source-index checksum and
fingerprint with no slowdown. The final implementation evaluates the canonical
surface once and shares that mesh between replacement and fingerprinting; a
second identity-only evaluation was measured and removed before review.

### Shared appearance atlas sampling (#4381)

Factoring target appearance preservation, charts and canonical image binding into
an internal sampler retains the finite-page operation and avoids a second atlas
pipeline for scan observations. Interleaved native AC20 base/extraction/transfer
probes found no resolvable ordinary-load regression, with identical geometry
counts and ordered fingerprints. This is a load-path isolation verdict, not a
browser worker-pool speedup or authoring-capacity claim. Keep expensive source
matching opt-in and separately bounded; broad transfer needs its own measured
candidate-reuse work. [Raw probes and limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/shared-atlas/native-load.json)
record the comparison.


The registered mesh-transfer foundation preserves that ordinary-load isolation,
but its aggregate per-texel BVH work cap refuses the complete captured boulder.
A bounded prefix qualifies the surface/UV and unknown-coverage behavior; it does
not establish broad authoring capacity. The next mechanism to evaluate is
conservative candidate reuse across target triangles/tiles, retaining nearest
surface refusal and one atomic result, rather than enlarging the work ceiling.
[Real-surface coverage and refusal evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer/README.md#real-boulder-geometry-conservative-coverage-and-capacity)
keeps that limitation separate from the ordinary-load measurements.

The emitted-texel applicability follow-up separates geometric centroid evidence
from pixels actually sampled into a transfer atlas. Ordinary-load paired probes
show mixed subphase differences at the probe's millisecond precision, with the
same ordered mesh payload fingerprint; no consistently directed change or
worker-pool speedup is claimed. The correctness result is refusing an all-old
atlas despite positive centroid coverage while retaining byte-identical dense
transfer output. [Samples, fingerprints and PNG evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-texel-gate/README.md)
record that distinction.

Canonical occurrence source snapshots reuse the mesh already evaluated by the
opt-in appearance planner. Moving its bounded vectors into the plan avoids
reconstructing IFC geometry from GPU instance transforms. Interleaved exact-base
native AC20 probes found no resolvable ordinary-load change and identical geometry
counts. This establishes load-path isolation, not a browser worker-pool speedup
or conversion throughput claim; the additional authored payload remains governed
by the existing aggregate geometry budget.
[Source-mesh payload probe](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-occurrences/source-mesh-load.json)
records source heads, precision limits and the unchanged census.

Candidate reuse for registered transfer was tested through whole-triangle leaf
caches, exact observation memoization, lazy spatial cells, and conservative
centroid-witness seed bounds. These preserve bounded controls but still exceed
the complete captured-boulder work quota; none was merged. A calculation-only
fresh-worker diagnostic separates actual traversal latency/memory from the work
proxy, without authorizing a larger quota or producing an applicable plan.
Do not repeat those cache mechanisms unchanged or infer broad capacity from a
small target prefix. [Recorded experiments and worker evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-capacity/README.md)
state the remaining gate and the limits of the measurement.


The follow-up nearest-first BVH experiment shrank an exact per-sample search
bound, retained the near-tie band in one traversal, and combined it with bounded
exact observation memoization. It still refused the full selected boulder under
the existing work cap, so the runtime experiment remains unmerged. A tighter
candidate search alone did not establish complete-target capacity; do not
reintroduce this variant as a shipped optimization without new end-to-end
acceptance. [Reproducible refusal](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-capacity/README.md#nearest-first-traversal-follow-up).

### Product-scoped polygonal annotation fills (#4406)

Direct annotation fills reuse canonical placement/triangulation and a lazy
source-owned inverse style index shared across recreated native/batch decoders.
The ordinary AC20 source-matched A/B/A/B probe found identical paired reported
best-of-five phase timings and identical mesh fingerprints/counts; this is a normal-load regression
check, not annotation throughput or worker-pool speedup evidence. Keep style
lookup failures cached and diagnostic, and keep auxiliary type maps excluded.
[Exact inputs and paired runs](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/annotation-fills/native-load.json).

### PDF vector graphics-state preparation (#4406)

The opt-in decoded-state preparation API adds no ordinary IFC geometry processing
step. An idle source-matched native A/B/A/B probe showed small millisecond timing
variation with identical ordered mesh fingerprints and counts. It does not
establish zero overhead, a worker-pool speedup or vector-page preparation
throughput. Keep page operator/path/stack limits distinct from PDF.js decoder
allocation limits; post-decode counting cannot bound the decoder's earlier work.
See [exact source IDs, five-iteration samples and identity evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-vector-state/native-load.json).

## Reference opening semantics (#4433)

An element-aware representation predicate excludes non-subtractive Reference
shapes only for opening elements. Controlled native base/branch probes on AC20
and ISSUE_129 resolved no material normal-load regression; mesh, vertex and
triangle counts stayed identical. This is a correctness change, not a speedup.
The lesson is to preserve the existing type-based rendering predicate for
ordinary products while applying opening-specific semantics consistently to
mesh production and fast void probes. Numeric evidence and source revisions are
in `docs/architecture/evidence/evaluated-openings/performance.json`.

### Reference-only opening host routing (#4440)

A retained Reference-only opening must keep its host on the textured submesh
path. The new predicate inspects representation membership without producing
cutter meshes; unknown or over-budget data retains the existing cutter path.
Two interleaved base/branch native probe pairs on AC20 and ISSUE_129 resolved no
consistent material normal-load regression, with unchanged mesh/vertex/triangle
counts and existing CSG diagnostics. This is a correctness fix, not a browser
worker-pool speedup claim; small overhead below run-to-run variation remains
unresolved. [Exact revisions, probe results and limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-openings/reference-textures.json)
are recorded with the fixture evidence. Do not infer that a nonempty void-index
entry implies actual subtraction: the opening representation identifier matters.

## Shared authored source context (#4406)

Extracting common creator setup resolved no normal-load timing difference in
interleaved exact-source native probes, with identical ordered mesh fingerprints
and counts. Independently rebuilt WASM modules also returned byte-identical
complete plans for the checked annotation/captured controls. This is a reuse
prerequisite, not an optimization or an authoring-throughput claim. Reuse the
canonical source, placement and row author when adding non-image geometry; do
not introduce a dummy texture to access shared setup. See the [raw native
measurements](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/authored-context/native-load.json)
and adjacent plan identity evidence.

### Complete selected-target mesh transfer (#4381)

Nearest-first traversal plus same-chart raster padding avoids source queries
for unobserved padding while retaining exact nearest/ambiguity checks and all
interior unknown appearance. Combined with an explicit aggregate work allowance
increase, the full selected boulder now returns identical applicable plans in
fresh workers and passes the normal viewer transaction/export/reopen journey.
The original quota experiments remain negative; neither this result nor the
quota increase alone retroactively turns them into wins. Scan-owned memory is
still bounded, including padding scratch, and overlapping/dense cases refuse
before publication. Ordinary-load paired probes had a slower first candidate
pair and matching second pair with identical ordered geometry; no consistent
regression or zero-overhead claim follows. This is measured capacity acceptance, not a throughput
speedup. [Worker, independent-reader and refusal evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-full-target/README.md).

### Behind-surface refusal for thin-wall transfer (#4381)

Registered mesh transfer now refuses a same-facing nearest scan surface that
lies deeper than an explicit `maxBehindMetres` behind the IFC face. The
controlled 4 mm partition showed the gap the symmetric distance bound left
open: with a 20 mm bound, a surface 10 mm beyond the wall painted the near face
although both faces were classified correctly against each other. The check is
one closest-point dot product after the existing nearest/ambiguity/normal
refusals, so it adds no BVH work; a coplanar capture is tolerated within f64
rounding under a zero bound because the centroid-only control runs exactly
there. Interleaved native AC20 A/B/A/B probes on a shared host found equal
best totals within run spread and identical ordered geometry fingerprints and
counts; the sampler is not on the load path, so this is only a no-regression
control, not a transfer-throughput claim. The lesson is that nearest-first
matching needs a signed depth bound, not a larger symmetric one: relaxing the
distance bound to reach the opposite face reintroduces every far-side bleed.
See the [controls and raw probe samples](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-surfaces/README.md).

### RGB point-cloud transfer source (#4381)

The registered transfer source became a tagged union and gained an RGB
point-cloud path: a bounded uniform grid (16 bytes/point) instead of a BVH leaf
per point, a least-squares plane per sample, and a target self-occlusion rule
that costs two budgeted BVH ray queries per sample (exact segment for the
nearest point, one thickness probe for the rest of the support) after a first
version that spent one ray per supporting point exhausted the 128 M budget on a
real 25 m² wall. Review then added the nearest-face rule for unoriented
captures inside the solid: a sample whose nearest capture lies deeper inside
than one surface band pays one wider query out to the distance bound to look
for a capture in front, and the support is regathered around the nearest point
whenever it lies farther than half the radius. On the CRAS corridor drywall the
accepted plan used 43.5 M of 128 M units in 376 ms (Node, 465 k points,
64 texels/m); the windowed north wall with both faces scanned was refused at
64 texels/m and accepted at 32 (59.5 M units, 331 ms; 49.0 M before the rule),
so the planner now reports `budget.workUsed` next to coverage. Interleaved
native AC20 A/B/A/B probes on a shared host at the final head: best totals
16/15 ms (base 1996e9281) vs 14/15 ms (branch), identical mesh/vertex/triangle
counts (285 / 35,940 / 19,456) and identical ordered geometry fingerprint
`25ac885b6ff4ad00` in all four runs — no load-path regression, and, as before,
only a control: the sampler is not on the load path. Lesson: for point sources
the per-sample cost is set by point density times the support area, not by the
point count, so the grid cell must follow the support radius and any per-point
occlusion test must be replaced by a per-sample one. See the
[real-pair evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/scan-registration-cras/README.md).

## Qualified PDF fill composition (#4406)

The new explicit creation API leaves ordinary model loading on the existing
path. Interleaved exact-source native probes showed a slower first candidate
pair and matching second-pair timings, with identical ordered mesh fingerprints
and counts. This resolves no consistent normal-load regression and does not
establish zero overhead or browser-worker throughput. The composition budget
precharges pairwise overlay work and separately limits generated contours and
transport; do not tune those caps using unrelated normal-load timings. See
[raw samples and source identity](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-fill-annotations/native-load.json).

## Qualified curved PDF fill boundaries (#4406)

Native normal-load A/B/A/B resolved no consistent regression, with identical
ordered mesh fingerprints and counts. This does not measure curved-page worker
throughput. Subdivision and original-piece hull qualification share the existing
creation budget; finely tessellated holes can still refuse its overlay work cap.
Do not silently coarsen to fit it. A global exact convex-control-polygon check
rejected a real sheared control on tiny near-collinear turns; exact per-piece
hull separation admitted that control without snapping or ignoring features.
Keep finite-chord error bounds: infinite-line flatness incorrectly collapses
backtracking curves. See [source-matched samples](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-curved-fill-annotations/native-load.json)
and the adjacent independently decoded PDF evidence.

### Evaluated post-opening appearance and companion history (#4404)

The authoring evaluator now consumes canonical post-opening source geometry and
carries bounded opening companion meshes for one preview/history transaction.
Controlled native normal-load A/B probes retained equal geometry counts. The
small AC20 fixture showed a slight absolute increase at coarse phase resolution;
the opening-heavy control stayed close across both interleaved pairs. No speedup
or browser worker-pool timing claim is made. See the
[measured source revisions and results](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-openings/authoring-performance.json).
This changes the authoring path, not the normal-load mesh evaluator; future
optimization should measure the explicit conversion workload independently.

## Version-bound closed PDF dashes (#4583, #4406)

Closed-dash interpretation is confined to opt-in PDF preparation and annotation
planning. Independently compiled base/branch then branch/base native-load
controls on AC20-FZK-Haus retained identical ordered mesh fingerprint
`25ac885b6ff4ad00` and counts (285 meshes, 35,940 vertices, 19,456 triangles)
in all 20 iterations. Paired wall-time medians were 14.28/16.03 ms and
14.45/14.65 ms; the second pair nearly converges and the absolute differences
are below the probe's useful phase resolution, so no material ordinary-load
regression is observed. This is not a PDF-planning or browser-worker throughput
measurement. The useful lesson is semantic: the effective PDF version must be
bound before geometry because the compatibility policy caps a PDF 1.x
closed-dash seam while PDF 2.0 explicitly requires a join, and a mature
independent reader may still render the capped form for both. See the
[paired raw runs and reader evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-closed-dash-annotations/README.md).

## Qualified solid straight PDF strokes (#4406)

Fresh exact-source native A/B, A/B, then reverse B/A normal-load controls for
the round-cap/join expansion resolve no regression. The warmed pairs reported
base/branch totals of 9/8 ms, 9/9 ms, then branch/base totals of 8/9 ms, while
mesh, vertex and triangle counts and every ordered mesh fingerprint remained
identical. This isolates the normal IFC load path; it does
not measure opt-in PDF authoring or worker-pool throughput. Stable sagitta
inversion also reduced the independent round controls' bounded planner work and
triangle counts without changing analytic acceptance; the source-specific
oracle carries those measurements. A draft union
of segment rectangles and join wedges was rejected by existing conservative
contact/intersection guards even on ordinary joins; direct offset contours
retain the same guards and avoid manufacturing those internal boundaries.
Collapsed/reversing offsets and unresolved joins refuse rather than repairing
an unqualified stroke arrangement. See the [source-specific raw controls](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-straight-stroke-annotations/native-load.json)
and original PDF/independent IFC evidence alongside them.

## Symbolic fill routing for native annotation meshes (#4459)

Source-specific native A/B/A/B controls retain identical ordered geometry
fingerprints and counts. The candidate's first launch is slightly slower at
coarse phase resolution; the second pair matches. This is normal-load
isolation, not a symbolic-extraction or browser worker-pool performance claim.
The lesson is to carry qualified item provenance once, then filter the 3D
overlay output; deleting the shared drawing primitives would hide the duplicate
at the cost of 2D content. See the [raw runs and immutable binary identities](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/annotation-fill-routing/native-load.json).

## One integer lattice for registered PDF composition (#4458)

Exact-source interleaved normal-load probes resolve no regression; both paired
phase minima and all ordered mesh fingerprints/counts are identical. This does
not measure PDF authoring or worker throughput. The useful mechanism is retaining
integer groups through classification, clipping and paint ordering: repeatedly
creating floating adapters had shifted a shared CropBox edge enough to trigger
a false topology refusal. Source qualification now happens once, and every stage
still checks finite-edge topology. A separate finite-segment separation
certificate avoids treating an unrelated infinite-line side change as an edge
intersection. No tolerance/endpoint guard was replaced by epsilon snapping.
[Source-matched raw samples and original PDF evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-composition-lattice/README.md)
record the control and prevent repeating the float-roundtrip approach.

## Regime-1 coincidence requires near-parallel planes (#4439)

The exact boolean classifier's "sub-triangle lies ON a coincident shared face"
regime now also requires the sub-triangle's own plane to be within 45° of the
candidate face (`coincident_planes`, a sqrt-free `2·d² ≥ |n₁|²|n₂|²` test on
products the classifier already forms). Interleaved native A/B/A/B on AC20 and
ISSUE_129 resolved no phase delta beyond the base's own noise floor; AC20's
ordered mesh fingerprint is identical on every run. ISSUE_129's output changes
on purpose: host #9094 is one of the 17 census hosts the gate reclassifies
(triangle delta of the whole run equals that row's census delta), so its timing
is not a like-for-like comparison and is not claimed either way. This is a
correctness fix, not a speedup. The lesson: a centroid-in-band test locates a
face, it does not establish coincidence — a needle hugging the intersection
line of two transversal faces sits in both planes' bands with no orientation to
agree with, and a `dot > 0` verdict there is a coin flip that can override an
exact ray-cast. Add the angle premise per candidate face rather than gating on
a parent flag (the parent-flag gate was measured to cost 20+ census hosts).
[Raw interleaved runs and fingerprints](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/csg-coincident-planes/native-load.json).
Found while measuring: on Windows `ab.sh` ran ZERO rounds and still printed a
"within noise, counts matched" verdict, because `ab-order.mjs`'s CLI guard
compared `import.meta.url` with a backslash `argv[1]` and never fired. Fixed in
the same PR (`pathToFileURL`, a CLI test, and `ab.sh` now refuses an order file
with fewer lines than `--iters`); the recorded runs replicate the procedure by
hand with the same `roundOrder()` and reporter.

## PDF fidelity report and partial acceptance (#4406)

Bounded graphics-state preparation now interprets forms, groups, annotation
appearances, clips, ExtGState dictionaries, optional content, text, images and
stroke features into a page-level fidelity report, and fill planning records
the accepted verdict in a provenance property set. None of this is on the
parse or element-geometry path. An interleaved base/branch/base/branch native
AC20-FZK-Haus probe (5 iterations each) retained identical ordered mesh
fingerprints and mesh/vertex/triangle counts in all 20 iterations; total-phase
medians were 13 and 20 ms on base against 24 and 19 ms on the branch, so the
base-to-base spread exceeds any base/branch difference and no regression is
observed. The host was shared with other builds during the first branch pair,
which the raw record states. The verdict is no material regression on that
fixture, not a PDF-preparation throughput claim: the report interpreter is
bounded by the existing operation, path-number and save-depth budgets plus a
4,096-entry listed-omission cap with complete summary counts. See the
[raw runs](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/pdf-fidelity-report/native-load.json).

## Mixed planar and residual opening compatibility (#4610)

Interleaved native end-to-end probes show byte-identical AC20 output and no
material phase change. ISSUE_129 intentionally restores the exact mesh,
vertex, and triangle counts from immediately before #4579; its comparison with
the regressed parent is not like-for-like because the parent dropped geometry.
A separate interleaved comparison against that pre-regression commit produced
identical output and timings within run-to-run noise. The discarded topology
fallback was materially slower because it built both the torn hybrid candidate
and the full-context candidate. The useful lesson is to quarantine a known
composition incompatibility before doing either expensive route, while keeping
the public and pure-2D union operation correct; #4617 owns removing that
temporary boundary once mixed routing can preserve both union semantics and
final topology.

## Comment-free STEP point-list scan (#4735)

The record scanner now proves once that a point-list tail contains no STEP
comments before entering its per-item delimiter loop; commented records retain
the original comment-aware path. Source-matched interleaved native probes and
fresh Chromium worker-pool loads of AC20-FZK-Haus retained identical ordered
geometry fingerprints or mesh counts. Their base/branch phase differences all
stayed within run-to-run noise, so the verdict is no material full-load
regression and no demonstrated end-to-end speedup. The useful lesson is that a
tighter inner loop is not itself a user-visible performance claim: retain the
single outer proof, but judge it through the full parser and browser worker
pool, where geometry and startup dominate this small fixture.

## Exact emitted RTC frames for auxiliary geometry (#4799)

The additive frame-aware grid, alignment and symbolic parsers reuse the exact
RTC decision emitted by the mesh pre-pass; standalone callers retain whole-file
detection. Five balanced native AC20-FZK-Haus base/branch rounds against
`3b10435ab117b1fcaf3ad7c47f7d9fdf74e0f2a4` kept the ordered mesh fingerprint
`25ac885b6ff4ad00` and the 285 meshes / 35,940 vertices / 19,456 triangles
identical. Parse and total medians were 7 ms and 17 ms on both sides; geometry
was 9 -> 10 ms inside the base's 11% spread. This is ordinary-load isolation,
not an overlay speedup claim.

Five fresh Chromium pairs on the complete contract plus viewer integration all
used the default eight-worker pool and produced 317 meshes / 44,249 entities.
Base -> branch medians were 538 -> 570 ms first-visible, 511 -> 533 ms stream,
658 -> 712 ms metadata and 782 -> 794 ms observed metadata-plus-render. No
metric exceeded its measured noise, but the base readiness spread was 24.94%,
above the reporter's 20% limit, so the browser cohort is explicitly **too
noisy** and supports neither a regression qualification nor a speedup claim.
The browser harness records mesh/entity counts rather than vertex-payload
identity; the native ordered fingerprint supplies that separate identity
control. Explicit-frame-versus-standalone parser microbenchmarks are only
supplementary mode timings, not full-load evidence.

## Precision-derived RTC gate (#4934)

Lowered `LARGE_COORD_THRESHOLD_METERS` from 10 km to 1 km. Base
(521e8d8e9) vs branch, native `perf_probe` on AC20-FZK-Haus (best-of-5,
interleaved): total 15 ms both sides, parse 7 ms / geometry 7 ms both
sides. Mesh output byte-identical: 285 meshes / 35,940 vertices /
19,456 triangles on both, and this fixture's coordinates sit well under
1 km so the gate's `Small` verdict — and therefore the mesh frame — is
unchanged either side; the lever this PR pulls has no reach into
AC20-sized files. The lesson: a threshold-only change with no new work
in the hot path needs no dedicated perf lever, only a byte-identity
check on a fixture the gate does not touch; the real cost of moving the
line is paid only by files that cross between the old and new bands
(1-10 km), which this fixture is not one of.

## Kernel-plane tags for consolidate's rounding-split fix (#3914)

`kernel::mesh_bridge::tris_to_mesh` now tags every output triangle with its
f64 supporting plane (`Mesh::plane_tags`) and `consolidate_coplanar` validates
each tag (a per-triangle supporting-plane check) and cross-checks adjacent
`POS_QUANT`-bucket pairs against it before merging any of them. On
AC20-FZK-Haus (no CSG cuts in this fixture) output was byte-identical
(285 meshes / 35,940 vertices / 19,456 triangles both sides) and total time
was noise-dominated at this file's scale — nothing in the hot path runs
differently when a mesh carries no tags or a bucket has no rounding-split
neighbour, which is the overwhelming majority case. On the CSG-heavy
ISSUE_129 fixture the new merge pass legitimately fires: output triangle/
vertex counts drop slightly (fewer, correctly-merged coplanar triangles
where a physical plane used to be torn across two buckets), confirmed
non-regressive by the full `triangulation_invariance` census/golden suite
passing (previously two hosts in that suite — `issue_129_mixed_bool2d_
residual_preserves_established_topology` and `issue_4627_candidate_
failures_preserve_prior_analytic_cuts` — caught two earlier, broader
variants of this fix that keyed EVERY bucket by the kernel tag instead of
only merging validated adjacent pairs). Lesson: for a per-triangle
provenance tag meant to correct a narrow rounding edge case, do not let it
become the primary bucketing key everywhere it validates — real models
carry legitimately distinct near-coplanar faces (the #3913 sweep's
deliberate `SNAP_GRID` controls) that a blanket re-key cannot tell apart
from a genuine rounding split; gate the tag's effect to the specific
adjacent-bucket-pair mechanism the defect actually is, with a tolerance
tight against the true-positive margin (~1e-10) and far below the
legitimate-distinct-plane separation (~1.5e-5).

## Deterministic B-spline degree/control-point budget, memoized Cox-de Boor (#4901)

Base `0d84727c5` vs branch, native `perf_probe` (best-of-5): AC20-FZK-Haus
14 ms both sides (285 meshes / 35,940 vertices / 19,456 triangles,
byte-identical); ISSUE_129 CSG fixture 912 -> 910 ms (within noise), 1,402
meshes / 219,860 vertices / 135,749 triangles / 41 CSG failures / 6 degenerate
dropped, identical on both sides. Neither fixture carries a B-spline surface
or curve, so this is an isolation check, not a speedup claim. The fixture that
DOES (`tests/models/issues/472_2222.ifc`, issue #472, 145 B-spline surfaces /
503 B-spline curves) is covered by `geometry_correctness_harness`'s pinned
snapshot instead of a timing probe: 53,479 triangles / 33,069 vertices,
byte-identical base vs branch.

The lever itself: `bspline_basis` (Cox-de Boor recursion,
`rust/geometry/src/processors/advanced_face/bspline.rs`) was called once per
control-point index with no caching between calls, so it re-derived the same
sub-results `O(control points)` times per sample point on top of being
`O(2^degree)` unmemoized — a file-supplied `Degree` in the tens already made a
single face non-terminating in practice, and nothing bounded it. Replaced with
one bottom-up table build per sample point per axis (`bspline_basis_table`,
`O(degree * (n + degree))`, mathematically identical, so legitimate output is
byte-for-bit unchanged — pure caching, not a formula change) plus a
deterministic (not wall-clock) degree cap (`bspline_budget.rs`) so a file that
still exceeds it fails loudly via `GeometryRouter::record_unsupported_item`
instead of hanging.

**Dead end, caught before merge, worth recording:** the first cut also capped
raw `ControlPointsList` size (a flat `n_u * n_v` ceiling calibrated by guessing
"a few hundred is already a dense patch"). `geometry_correctness_harness`'s
pinned snapshot for the #472 fixture caught it immediately — that fixture's
worst surface is a REAL 207x180 (37,260-point) patch, and the flat cap
silently dropped it, losing exactly one tessellated face's 1,152 triangles
(53,479 -> 52,327). Replaced with a bound on the actual cost driver instead:
`(u_segments+1) * (v_segments+1) * n_u * n_v` (`MAX_BSPLINE_SURFACE_SAMPLE_WORK`,
since `evaluate_bspline_surface`'s weighted sum is `O(n_u * n_v)` PER SAMPLE
POINT, not once) — the #472 fixture's worst surface measures ~23.3M against a
500M bound. The lesson, twice over: an unmemoized recursive basis-function
evaluator is an easy trap in geometry code — it reads as "just math," but its
complexity is exponential in a file-controlled parameter, so it needs the same
file-driven-loop scrutiny as an explicit `for` loop over entity references —
AND a breadth cap must bound the same quantity the hot loop actually multiplies
out to (samples x grid, not grid alone), or a real fixture proves the guess
wrong. Always run the correctness harness against a fixture that exercises the
lever before trusting a calibrated constant.

## Wall-local vertical opening classification (#3977)

Exact-source native `perf_probe` comparison of base `6304b8ebc` and branch
`89b93e364` used five balanced, interleaved fresh-process rounds per fixture.
Median parse / geometry / total milliseconds were 8 / 11 / 19 -> 8 / 10 / 19
on AC20-FZK-Haus and 26 / 929 / 955 -> 28 / 930 / 958 on CSG-heavy ISSUE_129.
The heavy Holter control was deliberately included because the classifier runs
once per opening: its medians were 407 / 741 / 1,160 -> 403 / 752 / 1,155 ms.
Holter's geometry samples were noisy on both sides (base 455-774 ms, branch
430-775 ms), so the 1.5% geometry-median difference is not a regression signal;
its total median improved 0.4%. Every round retained identical output counts:
AC20 285 meshes / 35,940 vertices / 19,456 triangles / 0 failures, ISSUE_129
1,402 / 219,848 / 135,737 / 41, and Holter 109,514 / 4,502,946 / 2,882,383 /
0. Verdict: no material full-load regression and no performance claim.

The source-matched browser worker-pool control compared the same base with
`cb7557caa` in five interleaved fresh-Chromium-process pairs per fixture. The
observed metadata-plus-render median was 479 -> 483 ms on AC20 (+0.8%, below
the base's 7% spread), 1,862 -> 1,860 ms on ISSUE_129 (-0.1%, below 5%), and
5,114 -> 5,084 ms on Holter (-0.6%, below 17%). First geometry, first visible,
stream completion, spatial readiness, metadata completion, and the legacy app
total likewise stayed inside their respective noise floors. Every round kept
the same total mesh count between revisions. This qualifies the actual browser
worker path as well as the native phase split; it does not qualify search,
cache-tail memory, properties, picking, or Firefox.

The lesson is to scope authored-depth preservation to the vertical-depth
selector itself. Applying it to the established horizontal-depth route changed
real heavy-model cuts even though small synthetic cases remained green; the
heavy census caught that overreach, and restoring the old horizontal route
removed every branch-caused census delta.

## Flush recesses on inward-wound source shells (#11276)

The inward-wound recess fixture loses its extra membrane when the wider
source face is identified by containment. A side wall at a corner
exclusive to that face must extend beyond the authored cap for either
signed-area group. Containment by itself could select a wider finish.

The manifold-gated retry reorients uniformly inward-wound closed shells
before the union. Mixed winding can represent a cavity and stays outside
that recovery.

Meshes matched the base on FZK-Haus, ISSUE_129, Holter, and rvt01.
Timing on the loaded host did not establish a throughput change.

## Hole-wall winding and host-derived wall frames (#5410)

Correctness change, no performance claim. Extruded profile holes now emit side
walls wound into the void, so a voided host reaches the exact kernel as a
consistently wound solid, and a plan-rotated wall whose cutters author no depth
is cut in its own frame. Native `perf_probe` base `04dd98f96` vs branch, three
interleaved rounds of best-of-3 per fixture, median parse / geometry / total ms:
AC20-FZK-Haus 8 / 28 / 36 -> 9 / 24 / 33 (byte-identical ordered fingerprint),
ISSUE_129 30 / 1,164 / 1,194 -> 30 / 1,157 / 1,182, Holter 463 / 945 / 1,409
-> 465 / 598 / 1,146 (Holter's totals spread 977-1,711 ms on base, so its
geometry delta is noise, not a win). Mesh, vertex, triangle and CSG-failure
counts are identical on all three; ISSUE_129 and Holter fingerprints differ
only in normals of holed extrusions, which the output orienter used to flip and
recompute. The lesson: an extruder's winding is an input contract of the
kernel, not a rendering detail the output orienter may repair afterwards.
After review folded the three side-wall builders onto one shared orientation
helper, a re-run against `ea4cc3718` (eight interleaved rounds) gave AC20 and
ISSUE_129 byte-identical fingerprints to main; ISSUE_129 per-round best totals
spread 1,178-1,951 ms on main and 1,143-1,873 ms on the branch on a loaded
host, so the medians' order (1,391 vs 1,476 ms) is not a signal either way.

## Structural curved/oriented edge rendering, no reach into either fixture (#4206, #5020)

Native `perf_probe` comparison of base `0e8a42175` (merge-base with `origin/main`)
and branch `9a469537b` (this PR merged onto that base), five balanced,
interleaved fresh-process rounds per fixture, `--iters 5 --json --fingerprint`.
Neither in-tree fixture instantiates a standalone `IfcEdge`/`IfcEdgeCurve`/
`IfcOrientedEdge` as a geometry item, so `IfcEdgeProcessor::process` (the only
code this PR touches) never runs on them: this is an isolation check, not a
speedup claim, and the ordered mesh FNV was byte-identical on every one of the
25 runs per fixture per side.

AC20-FZK-Haus: median parse/geometry/total (best-of-5) 8/7/15 ms (base) vs
8/7/16 ms (branch); median full-pipeline wall 18.0 ms (base, spread 16.8-22.4)
vs 18.3 ms (branch, spread 17.1-26.2) — branch sits inside the base's own
spread. Output identical both sides: 285 meshes / 35,940 vertices / 19,456
triangles / 0 CSG failures, fingerprint `25ac885b6ff4ad00` on all 50 runs.

`C20-Institute-Var-2.ifc` (10.3 MB, 147,712 entities): median parse/geometry/
total 44/47/92 ms (base, total spread 89-104) vs 48/51/102 ms (branch, total
spread 86-133); median full-pipeline wall 111.5 ms (base, spread 103.2-145.3)
vs 121.4 ms (branch, spread 98.4-191.9). The branch's one high outlier (a
133 ms total / 191.9 ms wall round, immediately following an unusually fast
89 ms base round in the same interleaved pair) drove most of the median gap;
excluding it drops the branch median to within 4% of base. Both branch median
figures fall inside the base's own measured range, so this is noise from a
10 MB/147k-entity file's larger absolute jitter budget, not a signal: output
was identical on every round, 2,668 meshes / 83,310 vertices / 51,682 triangles
/ 0 CSG failures, fingerprint `3616a1e7d01c6950` on all 50 runs.

Verdict: no measurable full-load regression on either fixture, and none
expected — the new ribbon-mesh path only activates for a structural curve
member's raw edge entities, which neither architectural fixture contains.
Lesson: for a processor gated on IFC types absent from the standard perf
corpus, the correct "perf verdict" is an isolation proof (identical mesh
counts and fingerprint, timing inside noise) rather than a speedup or
regression claim — don't force a delta narrative onto a lever that has no
reach into the fixtures the ledger already tracks.

## Direct attribute construction (#5324, rejected)

A shared STEP grammar with separate token and attribute construction sinks
removed intermediate nested token vectors from full decode. Compaction was
needed to avoid retaining the parser's geometric vector capacity. The final
seven-model alternating native cohort preserved ordered geometry fingerprints,
counts and diagnostics, but did not establish a meaningful complete-load win:
results were mixed, with slower control medians and substantial Holter variation.
The candidate was rejected before browser qualification; no WASM speedup or
memory improvement is established. The lesson is to qualify the whole decode
consumer, including final vector capacity and existing cache fast paths, rather
than infer load improvement from removing an intermediate tree.

[Complete rejected source, measurements and limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/direct-attributes-5324/README.md).

## Surface spline sample reuse (#5321)

Surface evaluation reuses axis samples and removes only exact-zero coefficients,
keeping the order and threshold of the dense weighted sum. A bounded sparse-sample
cache also handles malformed knot vectors with dense support without retaining
all their samples. The existing degree and work-admission budgets stay unchanged.

Five alternating fresh-process native pairs improved full-call load on the real
spline fixture in every pair; the four control-model medians remained within
observed variation. Ordered mesh fingerprints, counts and diagnostics matched in
all samples. Real WASM prepass/batch comparisons also retained exact geometry
payloads at three detail levels. This establishes no browser speedup by itself.
Five alternating fresh-process browser pairs per fixture completed without
load/GPU errors on the same target and controls. Readiness changes were mixed
within run variation and target geometry-streaming was flat: no demonstrated
browser speedup. The adapter was SwiftShader; RSS sampling is a coarse sum of
owned processes through a fixed post-readiness tail, not cache-settled memory.
See [evidence and measurement limits](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/spline-5321/README.md).


## Multipart mapped occurrences: parked (#5328)

An opt-in prototype kept per-source-part identity through canonical production,
WASM shard recovery and the native USD consumer. Fixture-backed workspace tests,
strict clippy, real WASM contracts and independent composed-USD geometry checks
passed. No meaningful complete-load benefit was qualified: native flat Holter
signals reversed across an A/A-controlled follow-up, native export timings were
mixed and later overlapped unrelated host work, and a browser timing attempt was
interrupted for the same contention. Smaller serialized output is not a load
win. Preserve the rejected source, observer failures, completed functional checks
and every timing cohort in [the experiment record](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/multipart-5328/README.md).
No runtime change from this prototype ships.

## Physical summary membership scan (#5477)

The viewer now visits candidate source type buckets when collecting physical
entities, while retaining canonical overlay semantics, and memoizes metadata
panel membership across geometry-only updates. The first two fresh-browser
Holter cohorts were too noisy for a verdict and remain in the evidence. A
third, more isolated alternating cohort cleared the existing base-spread noise
limit, improved every paired browser-readiness comparison, and met the Holter
browser gate on every candidate run. Geometry counts, visible metadata, GPU
picking and selection remained consistent. Three post-result launcher races
left missing method files; pre-load process/variant proofs and complete browser
results survive for every sample. The result measures full model/index/canvas
readiness, not worker geometry alone. AC20 and ISSUE_129 control medians stayed
close to base, with matching output counts and functional checks. The lesson is to profile React
publication work on large entity stores: repeated whole-store scans can
dominate after worker geometry has finished. See the
[sample-level browser evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/physical-summary-5477/README.md).

## Edge-grazing half-space cap repair (#5314)

The cap builder now ignores triangles that collapse after its section-vertex
weld. This reaches edge-grazing `IfcHalfSpaceSolid` cuts; the inline #30 and
Holter #148571 regression tests show a closed section with the analytic prism
volume. Five alternating fresh-process base-vs-branch native
`perf_probe --iters 5 --json --fingerprint` pairs covered AC20-FZK-Haus,
ISSUE_129 and Holter. AC20's ordered mesh fingerprint and counts stayed
byte-identical. ISSUE_129 and Holter emitted more vertices and triangles from
the intended caps, with stable but changed ordered fingerprints on every run.
Parse, geometry and total times varied widely on the shared WSL host; paired
samples crossed in both directions. The run establishes neither a speed gain
nor a regression. The numeric A/B evidence lives in the PR, not this ledger.

The lesson is that a small boundary-accounting guard can repair many reused
Boolean items. Full-load counts and ordered fingerprints reveal its reach
where a single-element test cannot, while variable host timing should not be
sold as a speed verdict.

## Viewer ancestor subscriptions and transient-upload screen (#5555)

A post-summary-fix production profile showed distributed React reconciliation
and renderer staging rather than another dominant metadata panel. Narrowing
subscriptions in the two viewer ancestors improved one interleaved Holter pair
and regressed the other, so the bounded screen did not justify shipping it.
A separate diagnostic retained only the first streaming preview and skipped
later transient uploads before normal finalization; it improved both pairs but
missed the predeclared investment gate for a larger renderer redesign. That
diagnostic deliberately reduces progressive display and must not ship.

Both patches remain unapplied in the [complete screen evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/viewer-ancestor-screen-5555/README.md).
The experiment reused identical frozen WASM with current JavaScript, so it is
an investment screen, not source-matched shipping qualification. All attempts
and provenance are retained. Lesson: a large inclusive React sample bucket does
not establish that removing a framework or a few subscriptions buys the same
wall time; test the actual change, and measure the avoidable upload work before
committing to permanent renderer pages.

## High-coordinate mapped-operator precision (#5792)

Mapped translations beyond the local f32 precision range now stay in the f64
mesh origin through the final world/RTC transform. Normal-size mapped items
retain their prior vertex path. One fresh-process native run per fixture used
`perf_probe --iters 1 --json --fingerprint` to compare exact main base
`382d1190d51750dce28b9f9568392d29c43e579f` with head
`d79ca0fe95c3f75282f0c0b0b3464deaf644ce9d`. AC20 matched at 285 meshes,
20,322 triangles and ordered FNV `c4d504b83ff698ea`; ISSUE_129 matched at
1,402 meshes, 136,807 triangles and ordered FNV `ff42e1a3f7fcf540`. The
hashes cover ordered mesh identifiers, geometry, colours, transforms and bounds.

Five balanced fresh-process base/branch pairs per fixture then ran the same
source-matched native binaries with `--iters 5 --json --fingerprint`. AC20's
median parse/geometry/total times were 6/23/30 ms on both sides; the base
total spread was 46.67%. ISSUE_129's medians were 23/952/976 ms on base and
21/950/972 ms on branch; its base total spread was 4.61%. Every paired run
retained the same counts and ordered fingerprint. Verdict: no meaningful
full-load regression on these two native fixtures and no speedup claim. This
does not measure browser worker-pool performance or rare mapped-item cost.

The lesson is that protecting high-coordinate geometry at the mapped-item
boundary can affect the normal path even when its mesh bytes are unchanged;
qualify the full load on both ordinary and CSG-heavy fixtures, and measure
browser worker-pool cost separately when that claim matters.

## IFC4x3 alignment geometry on Viadotto Acerno (#5327)

Five interleaved native base-versus-branch runs covered AC20-FZK-Haus and the
source-verified Viadotto Acerno fixture. AC20 emitted identical mesh, vertex,
and triangle counts. Its parse, geometry, and total timings all fell within
the wide run-to-run noise. Viadotto emitted additional meshes and triangles
because the branch now generates its sectioned solids; its timing comparison
is therefore not like-for-like. No measurable end-to-end speed verdict follows
from either fixture. The numeric A/B evidence is in the PR.

The incremental clothoid sampler avoids repeatedly integrating from the
origin for each station. A follow-up review found that inverting 3D station
length still rescanned every densely sampled horizontal segment and vertical
profile segment at each integration point; those lookups now use their sorted
station keys. The final interleaved A/B kept AC20's output counts identical
and its phase timings within noise. Viadotto again emitted the intended extra
geometry, so its timing remains non-comparable. The lesson is to check
complete model output before interpreting alignment timings and to trace
the lookup cost inside each repeated station evaluation.

## Analytic mapped-source reuse (#5786)

The analytic source walker now reuses a validated representation-map source,
its immutable item list and parsed MappingOrigin across occurrences in one
extraction. Each MappingTarget and final world transform still resolves for
its own occurrence; the uncached comparison switch exists only in test builds.
The generated many-instance test reduces source loads from 64 to one, and the
real Revit Snowdon model from 1,073 to 128, while cached/uncached descriptions,
definitions, extrusions, quantities, instance order and diagnostics agree.
Nested, reflected and scaled mappings retain their distinct f64 world frames.

Earlier idle-host native AC20 and ISSUE_129 controls kept ordered mesh output
identical and showed overlapping parse, geometry, total-time and peak-RSS
ranges. A [current-lock hosted AC20 control](https://github.com/LTplus-AG/ifc-lite/actions/runs/36474112703)
compared a synthetic parent made from then-current `main` (`c17ee39`) plus
the patch-identical final #6283 source with a clean #6276 merge. Five balanced,
interleaved fresh-process profiling pairs kept the fixture checksum, ordered mesh
fingerprints and entity/mesh/vertex/triangle counts identical; paired phase
timings remained within noise. After #6283 squashed as `d9b05c2f5`, exact
native probe-input comparisons found no differences between that squash and
the synthetic parent or between the restacked #6276 source and the synthetic
child. Only a Python README clarification differed under the broader Rust
tree. The combined Snowdon analytic
JSON was byte-identical across the earlier parent and child.
These ordinary mesh-load probes do not execute the opt-in analytic cache, so
they establish no browser worker-pool speedup or analytic-call memory win.
The lesson is to cache only immutable source facts and to measure opt-in
analytic extraction separately: far fewer source validations need not shorten
the full call.

### Fresh-process analytic cache control (#6442)

The [raw five-pair A/B runs and reproduction commands](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/analytic-cache-6442/README.md)
now measure the combined opt-in analytic call itself, using the `cfg(test)`
uncached control in a separate process for every run. The catalogued Snowdon
IFC yielded 1,073 → 128 source loads and identical ordered analytic JSON
(2,297,028 bytes, SHA-256 `63e64dd4a18a29b5d99abdd5d476032fba53aa43e389c2aff92cde7f3b6adc1d`):
149 swept-disk products/occurrences and 869 extrusion products with 911
occurrences. Cache-minus-control wall deltas were -1.87, -6.27, -5.36, -1.73
and -4.50 ms; medians were 70.66 → 65.04 ms. All five pairs favor caching,
but the two run ranges overlap, so this is a directional Snowdon signal, not
a general speedup claim. Peak RSS ranges also overlap (control 33,408–33,984
KiB; cache 33,600–34,244 KiB), establishing no memory win.

The generated 1,024-occurrence case reduced loads 1,024 → 1 and retained
1,024 ordered occurrences byte-identically; its median moved 3.12 → 2.90 ms,
with one of five pairs slower under caching. The nested reflected/scaled case
reduced loads 6 → 2 and retained four ordered occurrences; its medians were
0.619 → 0.617 ms. These small-call deltas are within run-to-run noise, and
neither fixture showed a consistent peak-RSS reduction. A separate post-call
index-build sample provides parse-cost context, not a parse/extraction split;
the canonical analytic call builds its index internally. The lesson is that
eliminating source validations can lower extraction time on a repeated-source
real model, while absolute memory cost and small-input timing remain dominated
by the surrounding walk and process variation. This result says nothing about
ordinary mesh loading or browser worker-pool throughput.

## Shared trimmed line and circle decoding (#6402)

The final decoder was measured against its parent in alternating,
fresh-process native pairs on AC20 and the real Snowdon structural IFC.
Every ordered mesh fingerprint and mesh, vertex, and triangle count matched;
separate source-verified builds had distinct binary hashes. The timing shifts
overlap normal run-to-run noise, so this change has no measured native pipeline
regression or speedup on these fixtures. This does not measure browser
worker-pool cost. The final-head timings and paired deltas are in the PR.

An [earlier hosted run](https://github.com/LTplus-AG/ifc-lite/actions/runs/36485574030)
recorded raw phase timings and passed native mesh-determinism and quick
committed-reference IfcOpenShell parity checks. Later review fixes changed the
decoder, so its timing result is not the final-head measurement above.

The lesson is that sharing trim-select decoding need not perturb common mesh
output: keep strict IFC validation for analytic curves separate from the mesh
recovery policy, and test malformed circular spans as well as valid trims.

## Rejected original-host retention after a batch miss (#6516)

A public release-regression witness reached a conforming unchanged opening
group, then repeated its individual subtractions. Skipping those singles and
keeping the original host removed real work, but also skipped their topology
consolidation. The public witness itself had fewer unmatched edges; broader
validation disproved the safety of that shortcut. A source-matched full census
passed on the base and regressed under the candidate, and normal WASM output
reopened previously closed material-layer parts in the real Revit `rvt01` model.
The candidate was rejected before any browser speedup claim or golden update.

The lesson is that an unchanged solid classification does not make its
retessellation disposable. Any reuse must preserve validated topology repair
as well as cuts, welded-operand identity, and budget rejection. A small volume
delta or close sampled surfaces cannot excuse reopening a closed mesh.
[Evidence and release provenance](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/opening-work-6516/README.md) also
distinguish accepted-open-output telemetry from actual kernel rejection; those
diagnostic labels alone do not identify which work can be removed.


## Retain validated group misses; qualify the whole load (#6516)

The conforming batch miss already contains a completed arrangement. The private
void-group path can retain its consolidated, validated retessellation when the
welded operands exactly match the sequential kernel operands. Keeping the
retessellation, rather than the original host, preserves the repair that the
rejected shortcut lost. Uncertain misses, altered operands, same-count misses,
multi-chunk groups, budget rejection and the existing retention floor keep their
fallback behavior; genuine cuts retain their existing gates.

Source-matched counters confirm that the public witness avoids repeated single
arrangements. Full-corpus and heavy-fixture topology checks pass, with only
independently reviewed precision changes to volume fingerprints. Fresh browser
pairs show a target worker-stream signal, but full readiness and the broader
controls remain unqualified because the observed spread is too large. A noisy
same-build control was retained, and its bounded recheck did not justify a broad
performance claim. Native phase results are attribution, not a substitute.

The lesson is to separate removed work, topology preservation, and whole-load
performance qualification. The published release comparison also locates a
separate output increase at the small-hole retention policy; do not delete
corrective geometry to recover a former triangle count. The private reporter's
complete slowdown remains unresolved. [All samples, identities, limits and
reproduction commands](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/opening-work-6516/README.md) are retained together.


## Optional per-face geometry export colors (#6601)

Color-aware analysis exports keep material indices attached to triangles through
welding. The legacy builder still accumulates its original element map directly;
only the opt-in builder adds a lazy palette sidecar. An initial implementation
converted a second map even for legacy callers; that unnecessary allocation was
removed before acceptance. Interleaved actual export-API runs retain byte-identical
legacy JSON on both reference models. Small-model timing varied between pairs and
the larger fixture's legacy total remained within the observed spread. The opt-in
metadata adds bounded work and output bytes; no speedup is claimed.

Native whole-load controls retain identical ordered mesh fingerprints and counts.
A repeat showed a small positive timing shift on the larger fixture, with mixed
paired deltas. The export API is not called by that probe, and a code-generation
audit found no changed hot-path arithmetic or branches. This supports isolating
export overhead, not claiming zero runtime variation or browser worker throughput.
The PR records both native runs and the actual API timings. The lesson is to
measure the consuming API, preserve the old accumulation path, and allocate
optional metadata only when a distinct material requires it.

## Canonical alignment sampling (#6600)

The new retained alignment evaluator and bounded Python sampling API are opt-in;
ordinary mesh production and the existing WASM alignment line sampler continue
using the original permissive curve policy. An otherwise-idle, interleaved
base-versus-branch native worker-pool probe on the default Haus fixture found
unchanged median parse, geometry and total time, with identical ordered mesh
fingerprints and mesh/vertex/triangle counts. Verdict: no measured regression
in the existing full-load path; this is an isolation result, not a speed win.

The real OIP infrastructure fixture was also timed through the installed Python
binding, including Rust parsing/evaluation and Python result conversion. That
cost belongs to the newly requested sampling feature, not ordinary mesh loads.
Lesson: retain canonical f64 evaluators for station queries, report curve
approximations and refused fallback geometry, and charge failed frames to the
model sampling budget. Per-axis output limits alone do not bound model-wide
sampling work or diagnostic output.

## Material views after an edit (#15259)

The material tree and the material totals read a copy of the model with the pending edits written in: a STEP export plus a parse on the main thread, again after every edit. Most edits are properties, which neither view reads. `editsCanReachMaterials` lets those keep the store of the file; quantities, classes, types, relationships, materials, added and deleted elements still take the copy.

Quantities are compared as read, not through `getEffectiveChanges()`, which leaves out an edit that keeps the number and changes the kind or unit.

**Lesson:** ask what a derived copy is read for before making it cheaper to build. The other callers of `materializeEffectiveIfcStore` (compare, checks) do read properties and keep it.

## LCA shares after an edit (#15259)

**Measured win on loaded models, CPU time of `collectShares`, no browser run.** The LCA panel read the materials and quantities of every element again when it was opened and after every edit. The shares of the file are now kept per model, weakly. While `editsCanReachMaterials` is false, only the edited elements are read again; any other edit reads its own model in full, and the other models of a federation keep theirs. An edit that can reach materials, and the first opening, cost what they did. So does a bulk edit: checking and reading a large part of the elements next to the file costs more than one full read, so above a limit (`fewEdited`) the old read is used.

**Lesson:** a check that was proven for one reader does not hold for the next. This check compares quantities as shown, where a missing volume and a volume set to zero look the same; `extractMaterialVolumes` tells them apart. Reading the edited elements again closes that gap for any reader, without a longer list of conditions. What is kept is read without edits, or a pending one would outlive its undo. Measure a short path with every element edited as well: the first version lost there.

## First LCA assessment (#15259)

**Responsiveness win in the mounted panel under Node, with a cached synthetic edition.** The first assessment now pauses between element reads. The longest gap between timer callbacks fell substantially on Schependomlaan. The same pass runs synchronously for the agent tools and for edits once the table is visible. Only a complete file read enters the cache. The panel checks the model, view, edit revision and replaceable store inputs before resuming and publishing.

**Lesson:** measure the time to the first total as well as the longest gap. Starting a timer after each slice added that delay to the whole action. Start it before reading, so its delay overlaps the work. The slice budget cannot interrupt a single parser call, conversion to shares, calculation or rendering. The timer measures opportunities to run other tasks. Browser frame times remain unmeasured.

## Opt-in alignment section worker (#6603)

The retained WASM axis handle and dedicated evaluator worker are opened only by
explicit alignment selection. Ordinary loading retains the existing worker-pool
pipeline. Five interleaved fresh-browser pairs against the shared-core parent
showed matching flat geometry payloads and canonical geometry hashes, including
instanced entity coverage. Measured phases stayed within the observed variation;
this is no observed default-load regression, not a speed improvement.

The control used matching frozen JavaScript/WASM bundles and first-load Haus
samples. Background Chrome contention and an earlier baseline-only renderer
completion timeout limit the inference; the evidence preserves qualification
failures rather than discarding them. The lesson is to measure the actual default
worker pool even for opt-in APIs, and to separate post-timing byte witnesses from
the completion boundary. See [the evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/alignment-sections-6603/README.md).

### Checked direct-record prepass projection screen (#6537)

The [canonical-parser census](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/prepass-projection-6537/README.md) found
no unused nested attribute containers in the screened direct prepass record
families across the small, CSG, heavy and large public controls. The separate Revit
medical capture had no covered void/fill records. Snowdon's covered pairs had
no unused nested void/fill containers. Other unused fields are not classified
by that screen. The dominant
styled-item population's unused name field had no string payload. Do not
prototype removing unused nested value trees on this evidence or revisit the
rejected general constructor. A different worker capture must first establish
substantial unused materialization on the critical path. This native opportunity
screen is not a browser speedup or a measurement of indirect style decoding.

## Opening cutters that fill a profile hole: weld guard and corner reconcile (#6940)

A correctness fix in two places, not a lever. In the kernel, the subtract weld
no longer moves an opening-cutter vertex off a host face it is exactly on and
onto a separate host face lying within the same band. In the void router,
before analytic prism extraction or exact-kernel cutter extension, a cutter
vertex one snap-grid step from a host vertex is given that host vertex's
coordinates through the same helper. The guard
adds one scratch list per cutter vertex and, only when the nearest in-band
face coincides with one of those, a walk over the host faces joined to it.
The reconcile adds, per cutter preparation, one pass over the host's vertices
with a bounding-box reject in front of a hash of the few that survive it.

Interleaved native A/B, `perf_probe --iters 1 --json --fingerprint` as fresh
processes, seven rounds in the balanced order `ab-order.mjs` produced. Each
side was built by `build-at-ref.sh` in its own fresh worktree and its own
target directory: base `upstream/main` at `385b61baa`, branch the commit that
carries both rules. Same pinned toolchain and `profiling` profile on both
sides, Apple M4 Pro. The machine was not idle during the rounds, so those timings do not qualify
the end-to-end cost.

The original native rounds on the busy machine, including further S_Office
rounds with reversed median ordering, do not establish a stable timing effect
or its cause. Detailed raw timing observations remain in PR #7024 rather than
being duplicated here. Historical native A/B at geometry head `276a36e1c710a63d1ed9105e15a7ee5d90514fa2` on a dedicated idle
runner puts unchanged-output controls within their measured spread. Ordered
geometry-payload hashes match for FZK, ISSUE_129 and Holter; MiniBIM output
changes intentionally, so its shorter runtime is not an optimization claim.
The deterministic instruction counter does identify a small additional FZK
cost above the existing ratchet tolerance. That check remains failing; the
ceiling has not been raised.

Three historical browser worker-pool comparisons of that geometry head retained every sample and
all failed: ANGLE on ARM, Vulkan/SwiftShader on ARM, and the same Vulkan flags
on x86. The ARM runs lost WebGPU instances before geometry upload. The x86 run
retained an incomplete baseline ISSUE_129 timeout; that timeout does not
establish GPU loss. Failures occur on both base and candidate across the runs. Adapter
preflight alone passes and is insufficient. The browser performance verdict
is unqualified, not neutral or faster. PR #7024 carries the complete source
provenance and artifacts; #7164 tracks investigation of the GPU failure on
both architectures. Do not repeat samples until green or use native timing
to waive the missing worker-pool qualification.

The router regression now checks closure at the kernel snap-grid precision in
both vertex frames. Its former 1 mm edge keys hid seams in analytic prism
cases, even when the exact-kernel reconciliation closed the same inputs. Both
paths now use that reconciliation, including axis-aligned bounds. Bounds that
move are checked as an actual prism rather than replaced with a new AABB;
unchanged bounds retain their original f64 precision. General public kernel
subtraction keeps its pre-existing operand weld; only opening-specific entry
points select the guard. At the historical geometry head above, the correction passed the synthetic
cases and retained the full real-fixture census against the prior golden;
no further bless was needed. These runs do not qualify the takeover source.

The `a4c5b0b9` takeover's hosted PR merge `802b027a` still failed the
unchanged geometry instruction ceiling; total instructions were within their
separate allowance. A source-only continuation restores the plain weld for
public batched subtraction and avoids constructing claim/move maps when corner
reconciliation finds no neighbouring target. It strengthens the remaining
1 mm closure oracles to kernel-grid precision. These changes are unmeasured
and untested pending a fresh bounded cohort; no ratchet or worker-pool verdict
is inferred. Final-source functional, corpus, WASM and worker-pool acceptance
remain required.

Output. The first four fixtures kept their mesh, vertex and triangle counts
and their ordered mesh FNV-1a64 on every run of both sides (`c4d504b83ff698ea`,
`ff42e1a3f7fcf540`, `e54ef15fc7702c2f`, `52d69b2909024f56`). MiniBIM kept 3,946
meshes and changed from 336,553 vertices / 182,848 triangles
(`3ba0b4b5a565879b`) to 336,437 / 183,311 (`6d1d09c823d7720f`), each stable
across the seven runs of its side. An untimed per-mesh comparison of the
native pipeline's output over all 122 `.ifc` fixtures on disk (296,025 meshes
on the base) found 120 fixtures identical mesh for mesh. MiniBIM differs in
exactly the nine floor-slab hosts whose census rows this change repins.
ISSUE_098 differs in two walls, both from the weld guard (one and two cutter
vertices refused, each exactly on one host face with the refused target one
grid step away) and neither from the reconcile: torn on the base and torn on
the branch, 85 to 79 and 166 to 165 unmatched edges. The same comparison with
per-element local frames forced on (`IFC_LITE_LOCAL_FRAME=1`) found 121
identical and the same nine slabs. These comparisons cover positions, normals,
indices and origins per mesh, not text metadata, materials, UVs or instancing.

Verdict: correctness improves, but a timing verdict remains unqualified. The
original native observations had overlapping ranges on fixtures with unchanged
output. MiniBIM's output changes, and which downstream work stopped running was
not traced. The final shared analytic/exact correction still needs an idle,
interleaved browser worker-pool comparison against its base.

Two lessons, both about the instrument.

The first version of the guard sat in the weld every kernel subtract shares,
and the watertightness census, which walks void hosts only, showed one
non-slab row moving. The per-mesh fingerprint over the producer's whole output
showed 21 elements in two models changing through the operand of an
`IfcBooleanResult` DIFFERENCE, 20 of them with no openings and so invisible to
the census, 7 of them for the worse. Scoping the guard to opening cutters
removed all 21. For a kernel change, diff the producer's per-mesh fingerprints
over the corpus before trusting a census delta as the whole output delta.

A target directory shared between worktrees hands one worktree's binary to
another. Cargo keys the artefact by package and features, not by checkout
path, and decides freshness by source mtime: `cargo build` in this worktree,
run a minute after `build-at-ref.sh` had built the base into the same
directory, finished in 0.10 s and the "branch" binary was byte-identical to
the base's. An A/B run that way compares a commit with itself. Give each side
its own target directory, and compare the two binaries' hashes before timing
anything.

## Activity tray startup budget (#6952, U02)

The maintainer approved the measured eager-JavaScript ceiling for U02 while
keeping its existing tolerance. Job recording, the running badge and completion
announcements must work before the detail tray opens; detail rows remain lazy.
Deferring popup initialization and journal restoration increased eager bytes in
the production bundle and was discarded. The verdict is a deliberately approved
startup cost, not a speed improvement. Measure the complete eager chunk graph:
extracting a module can increase shared imports even when its entry chunk shrinks.

### Viewer preferences editor imports (P20, #6924)

A hook used by the Assistant must live separately from the optional preferences editor: importing the hook from the editor makes its dynamic import ineffective. Keep the live project/model hook in a small module and load the form through its native lazy boundary. The combined production measurement showed no meaningful size improvement from the hook split. The remaining content-library registration and recipe run state still participate in startup; keep the split for the lazy editor boundary, without claiming a bundle reduction.

## Federated CPU alias release correctness (#6584, #6537)

Main's single-model array stamping supersedes the old general owner-cache
prototype, whose measurements remain historical. Current-main mounted controls
still reproduce CPU buffers stranded in retained federation copies, including
an earlier immutable recolour that array-revision refresh misses. Canonical
release now follows weak aliases at the existing shallow-copy/provenance seam,
clearing only shared fields and preserving independent updates, retained counts,
GPU content version and the global streaming prefix.

The [retained controls and earlier negative measurements](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/owner-cache-6537/README.md)
prove reference removal and collectability; they do not measure OS peak memory
or establish a current end-to-end speedup. Lesson: invalidate shared CPU owners
at release rather than repairing only the current rendering cache.

Follow-up review of the bounded CPU release fix found that canonical frame restoration replaces source allocations before release, leaving prior registered copies alive. The release helper now remembers historical source allocation identities weakly and clears them alongside current shared fields while preserving independent replacements. Actual frame-restore regression and backing-allocation collection controls qualify this correction; no native speed or resident-memory improvement is claimed. See `evidence/owner-cache-6537/source-frame-replacement/`.

A second bounded-release follow-up showed that immutable recolouring after frame restoration also needs to carry historical ownership. Flat pruned weak snapshots now transfer only across complete shared allocation domains; snapshots remain independent so derived replacements cannot pollute original ownership. Actual canonical recolour regressions and collection controls qualify this correction. The evidence retains the separate WASM identities observed before and after Turbo typecheck rather than relabeling a functional run. See `evidence/owner-cache-6537/immutable-history-carry/`; no native performance claim is made.

## Opening-repair evidence and recording checker (#6940)

**Unmerged geometry stack: browser performance UNQUALIFIED; geometry merge hold.** The
five-layer stack adds opening corner reconciliation, certified independent plane
fits, closed-original-operand finite-wall protection and locally unrepresentable
cap repair. Recorded source-matched MiniBIM native/WASM/viewer parity and complete
per-arm normalized FZK/ISSUE129/Holter CPU transfers support bounded correctness.
Explained changed outputs retain strict cross-arm identity FAIL.

Both source-matched Holter recordings qualify functional recording feasibility.
The original October 15 finite interleaved browser cohort (plan `fdd4b255…`) fails: the first completed load fails its
unchanged POST cadence gate, the next planned load exhausts canonical host
refusals, and the remaining planned samples are unlaunched. Every failed attempt
and missing sample is retained. No throughput, neutral-performance or speed claim
is supported. Lesson: classify full consumer output in its actual frame/context,
then qualify the unchanged complete worker-pool cohort; repaired geometry and a
successful functional recording cannot substitute for those gates.
Before selecting a cohort, verify the live HTTPS state and collector rather than
trusting a cached preview page. A scheduled opportunity stopped before timing
when the benchmark server and its forwarding route were missing; restoring them
does not turn that unlaunched cohort into performance evidence.
The three October 16 opportunities are distinct failed cohorts, not replacement
samples for that original report; the [evidence index](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/opening-tears-6940/README.md)
identifies each plan and disposition. Their local receipts are not included in
the original published packet. All scheduled opportunities are exhausted.
Lesson: retain cohort identity through PR summaries and stop at the original
admission budget; later host quietness cannot qualify a refused case.
The [V6 supplemental join](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/opening-tears-6940/recording-checker-v6/README.md)
now uses the reviewed first-frame clock contract in both cadence and markers,
and reads finalized sidecars at their actual case paths. Lesson: verify final
checker contracts and receipt discovery against retained real captures before
spending another capture window. This integration fix grants no timing verdict.


## Recovered frame and placement validation: mixed, held (#7779)

**Performance acceptance and merging remain held.** The single admitted,
matched idle cohort compared the ordered tail/currentmain base with the recovered
private integration using already-built source-pinned binaries. Haus wall time,
public Viadotto planner time and public Duplex symbolic extraction time increased;
the symbolic increase and the Haus increase are acceptance barriers, not dismissed
as noise. Other worker-pool fixtures improved in that cohort; Holter is only a
sanity sample. This is neither a blanket win nor an accepted correctness cost.

All four worker-pool fixture mesh payload hashes and counts matched, and the
complete Viadotto planner payload matched. Symbolic Duplex output has the separately
qualified, sampling-order-only pair of near-zero float changes; its full JSON is
not identical. Mesh hashing does not cover every exported appearance or auxiliary
payload. Native single-thread phase instruction counts were flat or lower and both
arms passed the unchanged canonical ceilings. Those phases do not execute the
public symbolic API and cannot explain its measured slowdown.

The [source identities and lossless reports](https://github.com/LTplus-AG/ifc-lite/blob/4c6534a7050f77f6cd2fbc734b40d14893d5071a/scripts/perf/evidence/f3b-recovered-7779/README.md)
retain the balanced order, raw samples, CLI, fixture and manifest identities,
all binary/tool/source checks before and after, numerical deltas and limits.
Private integrated measurements do not substitute for raw support qualification.
Root Turbo, source-matched Python wheel/parity and fresh WASM consumers have
separate states and must not be called ready from native instruction results.
Lesson: preserve full frames for correctness, retain every negative measurement,
and attribute public API work separately before any performance acceptance.
No new profile, rerun, optimization, repin, publication, merge or issue closure is
authorized by this evidence.

### Raw symbolic takeover qualification (#7914)

The [raw-layer qualification packet](https://github.com/LTplus-AG/ifc-lite/blob/4c6534a7050f77f6cd2fbc734b40d14893d5071a/tests/evidence/f3b-recovered-symbolic-7779/takeover-42fa/README.md)
records a separate, exclusively admitted paired comparison of the ordered parent
and corrected symbolic source. Its verdict is **mixed, held**: some fixture wall
medians increased and others decreased; this is no overall win or neutral result.
It does not waive the distinct private integration regressions or the upstream
instruction-budget hold. Full native mesh counts and hashes matched; full symbolic
payloads needed their own comparison because the native probe does not execute
the public symbolic API. The larger real-model coordinate changes are corrected
negative-Z placement projection, independently checked using IfcOpenShell
placements and authored curve equations, then the actual browser WASM boundary.

Lesson: check executable provenance before timing. Cargo's shared relocation
cache reused a baseline artifact during the first branch preparation despite a
clean, correctly pinned checkout. That pair was rejected before measurements;
fresh workspace compilation, embedded source paths and frozen executable hashes
established the replacement pair. Keep source correctness, complete output
identity and performance acceptance as separate evidence questions.

The later [placement-stack reconciliation](https://github.com/LTplus-AG/ifc-lite/blob/4c6534a7050f77f6cd2fbc734b40d14893d5071a/tests/evidence/f3b-recovered-symbolic-7779/reconciliation-6fa/README.md)
has separate native correctness and Clippy qualification. These earlier paired
measurements do not qualify that combined source's performance or consumers.

## Engine transfer ceiling acceptance (#8000, #8003)

The maintainer accepted the accumulated engine transfer cost measured on main
`141285f828`. The [hosted measurement](https://github.com/LTplus-AG/ifc-lite/actions/runs/39490083745)
supplies the value and exact timestamp in the bundle ratchet provenance. Its
retained `perf-ratchet-measured/bundle.json` artifact has SHA-256
`5376ae3b2ef9af8fdebc7832419abf93b2269a1aeb21b600cfe7f0b18712723a`.
The observed engine transfer measurement was 2,365,134 bytes; the maintainer
set the ceiling to that same value, retaining the existing relative tolerance.
These identify the accepted measurement rather than a performance claim. The
earlier execution-ownership slice (#7956) was already incorporated in the old
ceiling; this decision does not count that growth again. Only the engine ceiling
was reset, with its relative tolerance unchanged. No speed improvement is claimed.

The accepted code supports bounded resource accounts, source-free construction,
transactional opening diagnostics, explicit CSG continuations and canonical
analytic source capture. Browser extrusion-definition bindings consume shared
analytic extraction, but the new opt-in original-source capture has no production
caller at the measured commit. Individual compressed-byte contributions have
not been isolated.

Runtime opt-in is not evidence of a measured linked-byte reduction. Excluding
capture-only code from WASM remains proposed, unimplemented and unmeasured;
no proven main-byte reduction is claimed here. Accept this measured cost
explicitly, retain the current build policy and automatic lowering, and require
a new measurement and maintainer decision for any later increase. Source-matched
performance acceptance and transfer-size acceptance remain separate decisions.

## Saving an edited STEP file (#15259)

In paired Node runs on Schependomlaan and advanced_model, yielding between
batches sharply reduced the longest event-loop pause. Median elapsed time
for the first save also fell in each case. Most of the work still runs on
the same thread, so the main gain is responsiveness. Under load, IFC2X3
record indexing still caused the longest pause in the batch rename.
These timings predate the replay of empty property set deletions and the
fix that captures the quantity refresh setting. We did not repeat the
timings after those changes or measure browser download time.

A rename can give an untouched building and storey separate placements.
The edit list alone cannot tell the writer which source records it can copy.
Keep the synchronous and asynchronous writers on the same record passes,
give the event loop a turn between batches, and keep the snapshot and ID
allocation local to each save. Measure the longest pause alongside total
elapsed time to see whether batching helps.

## Section-clipped IFC export (#7711)

Section clipping is an opt-in export operation after the normal mutation-resolved
STEP serialization. It reuses canonical meshing and the exact intersection kernel;
ordinary loading and ordinary STEP export do not invoke it. The WASM and geometry
bridge changes expose that operation without changing the load pipeline.
Palette fragments are rejoined by source representation item and f64 origin
before choosing solid clipping; appearance partitioning cannot decide whether a
cut is capped, and a repeated leaf cannot collapse distant occurrences into one
f32 clip frame. Strict export additionally requests per-product processing
receipts and validates source references. Ordinary processing sinks do not
request or allocate those receipts. These export-only integrity checks and the
conservative diagnostic/texture refusals require separately attributed load-cost
and real-model qualification, recorded below.
Retained face colours use bounded BVH attribution after the exact topology cut.

The [historical export cohort](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/section-export-7711/README.md) retains
its original source attribution and operation timings. Its identical native
controls do not qualify changed native code; the fresh comparison below does.

The recovered backend `de3c774` was measured against authenticated main
`141285f` in a fresh native worker-pool cohort. Six untimed full-payload calls
preserve ordered mesh output, raw float bits, frames/metadata/instances and all
diagnostic bytes on Haus, ISSUE_129 and heavy Holter. All timed counts and
fingerprints match. The stock phase report identifies no real change but remains
inconclusive; complete-load observations include small adverse changes. No speed
or neutrality claim follows.

Disposition: accept the disclosed ordinary native cost for the section-export
capability demonstrated by the separate fresh Haus real-WASM crop and external
IfcOpenShell/OCC witness. Ordinary sinks allocate no audit receipts, but the
changed diagnostic drain order and unsupported-map key cloning therefore required this
full-load measurement. The [retained native evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/section-export-7711/recovery-native-load/README.md)
separates that cost from the requested crop operation. It establishes no browser,
GPU, crop-throughput or opt-in-audit throughput verdict. Existing native-instruction,
bundle, parity and required CI gates remain binding; no baseline or ceiling was
changed. Lesson: measure the default path even when its new consumer is opt-in,
and keep actual crop behavior proof separate from load-cost acceptance.

## Standalone placement refusal reconciliation (#7877)

The standalone native comparison preserves ordered mesh payloads, exact float/frame/metadata identity and complete diagnostic bytes on the catalog corpus. The stock reporter remains inconclusive; all-sample block summaries are retained beside the stock selected-row report, including the adverse parse observations and geometry offsets. The maintainer accepts the observed native cost for consistently refusing unreadable authored local, linear and grid placements while retaining absent-placement identity and readable degenerate-direction repair. This is a correctness tradeoff, not a speedup or statistical-neutrality claim. This is a maintainer judgment, not a statistical test result. The evidence does not waive browser/WASM qualification, WASM size budgets or required gates, and the later combined placement/memo measurements must not be relabelled as this standalone result.

[Retained native observations](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/placement-refusal-7877-recovery/README.md) bind the exact standalone source. Keep strict malformed-placement reporting and output preservation separate from claims about native speed or the browser pipeline.

The separate [historical recovery cohort](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tests/evidence/placement-7779/native-5a834675-to-2f53f794/README.md)
binds its own frozen base and candidate, with matching complete declared payload
and diagnostic witnesses. Its stock report is inconclusive; faster entity-scan
flags coexist with adverse geometry and complete-call observations. Raw block
medians and stock best-of-five rows remain separate. Verdict: Class X guard
correctness with disclosed native timing observations, without a speedup,
neutrality or new cost-acceptance claim. Lesson: preserve each arm's original
protocol/compiler/receipt identity and retain adverse phases when publishing a
mixed report. The packet is prepared as a document-only descendant of the
actual published measured candidate, with baseline source entries unchanged.
It does not measure the previous private integration or a new document head.
Supported reduced plain-file publication completed and was verified: 82 artifacts
(81 unique original payloads plus alias inventory), representing 108 original
paths with 47 omissions explained. All four receipt/output links and all 155
unchanged local originals were verified. The packet's normalized verification
manifest binds that scope. Full-155 vault/archive completion remains unproven;
the tar bundle stays PREPARED_NOT_PUBLISHED under its unchanged archive guard.
Three earlier publication failures remain preserved. One owner closure attempt
was refused by safety.idle (“benchmark queued or active”); the task remains
ACTIVE under the closure hold, rather than evidence pending for this selection.
Inherited main holds and required hosted/oracle qualification remain outstanding.

### Missing polygonal-face records (#7911)

Correctness change, with no performance improvement or neutrality claim. The
original native cohort retained ordered mesh identity on Haus, ISSUE_129 and
Holter, but its phase and complete-sample timing results were inconclusive.
That original evidence remains historical rather than qualifying the recovery.

The recovered runtime source `e8d7a7e595` was compared with main `141285f828`
using separately built frozen binaries and five fixed interleaved rounds.
Complete ordered mesh payloads, float fields, frames/metadata and diagnostic
bytes match on all three controls. The new timing report is also noisy and
inconclusive; no browser worker-pool or speed result follows from it.

Controlled corruption of the committed Bonsai polygonal-cutter fixture confirms
that the recovery retains the same geometry as removing only the absent face
reference. The old source drops the face set; the recovery reports the missing
face while retaining its valid neighbors. The first verifier failed because it
read a snake_case diagnostic key rather than the serialized camelCase contract.
A separate strict-schema reconciliation of the retained outputs passed; the
original failed result and raw bytes remain unchanged, with no probe rerun.

Lesson: keep missing-face refusal local, distinguish output identity from
inconclusive timing, and reject unknown diagnostic schemas instead of treating
missing fields as zero. The wider Rust charter obligations remain separate.

The final recovery `f05119b6d92a` also excludes absent-face polygonal sets from
opt-in extra dedup, retaining healthy cache reuse and a refusal on every fresh
router. Removing only that exclusion fails the second-router report assertion;
exact restoration passes. Its source-specific native workspace and strict
clippy qualification passed.

The fixed final-source timing cohort against the retained, authenticated main
arm preserves all mesh fingerprints, counts and failure counters. Its report
remains noisy and inconclusive overall, but flags the Haus parse phase as
slower; complete-load wall medians also increase on all controls. Preserve that
adverse result rather than substituting the earlier recovery's timing or calling
this neutral. Causal attribution remains unproven. This
default-off dedup/native cohort establishes no opt-in or browser performance
claim.

The separate final-source full-payload witness passes on the same frozen arms:
the control models preserve ordered meshes, exact float payloads, frame/metadata
and diagnostic bytes. Controlled damage again preserves the reference-removed
geometry and adds the missing-face refusal. Its first preflight failed before
any model call because a negative parser control caught the wrong exception
type. A separately reviewed derivative corrects only that control and binds both
the original verifier and its own reviewed bytes; all model calls then pass.
The original failure remains preserved. Correctness and timing are separate
verdicts: output identity does not establish performance neutrality.

Disposition: accept the disclosed native cost for this localized Class X
correctness change, which preserves valid neighboring geometry with a counted
refusal. Independent adversarial review approves its source and correctness
evidence. The charter requires a performance verdict for this class; this is an
adverse verdict, with causal attribution still unproven, rather than a neutrality
claim. Existing native-instruction, bundle, parity and required CI ceilings stay
binding. No benchmark rerun, baseline, acceptance band or pin change is made.


### Canonical placement consumer own-layer native verdict (#7880)

The fresh standalone03 `03e2ad` versus corrected-X `a806aed` native worker-pool
cohort preserves complete ordered mesh/float/frame/metadata/instance output and
all diagnostic bytes on Haus, ISSUE_129 and heavy Holter. Every timed count and
fingerprint also matches. The stock report identifies no real phase change but
remains inconclusive; complete-load observations are modestly adverse on all
three controls. No speed or neutrality claim follows.

Disposition: accept the disclosed native cost for canonical placement/direction
consumer fixes with exact preserved geometry/refusal output. This is an accepted
cost, not a required-gate waiver. The [own-layer evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/placement-7779/recovery-x-native/README.md)
retains every phase/sample and distinguishes the stock selected report from
all-inner outer-block statistics. Both actual selected sources retain original
core/geometry/processing and example compiler proof; the original X preparation's
later R-guard failure remains failed. No prior timing observations are pooled or
subtracted. Lesson: qualify the actual layer against its own base and preserve
small adverse results even when full output matches and the stock report is
inconclusive. Browser/WASM and other required CI/ratchet gates remain separate;
no baseline, ceiling, acceptance band or pin changes.

### Current-main source recovery hold (#7880)

The public `e219be91b220` history is recovered onto actual merged main
`c7d3855296fc` without replacing its ancestry. The type-map origin reader uses
the current GeometryProgram controller, and the omitted derived-Axis1 repair
and parsed Axis2 regression are carried as source. Lower-layer placement
policy, resource accounting and diagnostics retain current-main authority.

Historical (superseded by the disposition below): qualification remained
**HOLD for X3a behavioral/oracle evidence, the required performance verdict
and applicable gates**. Charter #7779 assigns X3a to #7880;
Class R neutrality belongs to the later R2a layer (#7896). This source-only
recovery ran no build, native test, browser/WASM campaign or performance measurement. Historical native observations above and the private
75-test qualification do not qualify the recovered source. Root review and
source-matched fleet qualification remain required; no output pin, baseline,
ceiling or acceptance band is changed.

**Disposition (2026-10-24): wall-time PASS by maintainer decision.** The
90-pair wall-time cohort (job `313e11ca`, source `48f1c6c0` against base
`61bfa85b`, 45 BC / 45 CB) was accepted as passing under non-inferiority:
every fixture's 90% upper bound on the C/B ratio is below 1.02 (FZK-Haus
[0.977, 1.003], ISSUE_129 [0.985, 1.008], ISSUE_053 [1.005, 1.013]). ISSUE_053
is slightly slower but inside the band; the verdict is non-inferiority, not
"no change". The HOLD paragraph above is retained as history. No baseline,
ceiling, acceptance band or output pin is changed by this disposition.

## Allplan polyline full-path compatibility (#7983)

The [original native comparison](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/allplan-polyline-7983/summary.json)
against the branch base passed its pre-timing idle guard, but the unchanged
reporter rejected the timing spread. Parse medians were unchanged; geometry
and total medians increased within that wide spread. The verdict is unqualified,
with no speedup, neutrality or browser worker-pool performance claim. Mesh,
vertex and triangle counts match; payload byte identity was not measured.
The timed candidate precedes the final replacement of literal attribute
positions with typed slots, so this is not a final-source timing result.

Lesson: an idle preflight and matching output counts do not qualify noisy
timing or establish byte identity. Preserve the original adverse observations
and their source identity rather than treating a successful probe exit as
performance acceptance.

The [sole final-source comparison](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/allplan-polyline-7983/final-891152455a/README.md)
measures the merged candidate against its matching main parent under exclusive
Pop admission. The unchanged reporter again rejects the timing spread. Ordered
mesh payload fingerprints match on every sample, with the fingerprint's declared
metadata/texture/instancing exclusions. No speedup, neutrality or browser
worker-pool verdict follows. Both the original adverse observations and this
final-source rejection remain evidence; neither is replaced by a passing probe
exit. Sample telemetry excludes cgroup quota throttling but does not prove the
remaining noise's cause. Lesson: short-model timing can remain unqualified after
exclusive admission and a passing idle guard; preserve that limit rather than
changing acceptance or running replacement cohorts.

### Element presentation source admission (E1b, #7955, #8049)

The source-admission and decoder-free assembly refactor was measured against
its landed E1 parent using an exclusive native cohort with interleaved rounds
on FZK, ISSUE_129 and Holter. Mesh, vertex and triangle counts match across
both arms on every model; these counts do not establish byte identity.

The overall timing verdict is noisy and inconclusive: FZK's total spread fails
the reporter's noise bound, and ISSUE_129's lookup phase is below timer
resolution. Total and geometry timing changes on the two large models remain
inside their measured noise. Holter's parse and entity-scan phases nevertheless
show a slowdown beyond their phase noise; preserve that adverse observation.
Those source paths are unchanged, but binary layout as a cause is unproven.
No whole-pipeline neutrality, speedup or browser worker-pool claim follows.

CI also detects a small geometry instruction increase over E1. The geometry
ceiling alone is raised to the measured value under the approved per-slice
policy, with its tolerance unchanged and exact measured merge provenance.
Other instruction and bundle ceilings stay unchanged. The disclosed phase
cost is accepted for the source/numerical boundary; it is not an optimization.

Lesson: a sub-millisecond phase and a noisy small control can prevent a global
verdict while a larger model still exposes an adverse phase signal. Keep
output-count equivalence, phase timing and deterministic instruction cost as
separate evidence, and do not label an architectural refactor performance-neutral.

### Owned immutable production contexts (E2a, #7955, #8059)

The [source-qualified comparison](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/model-context-e2a/summary.json)
preserves ordered geometry fingerprints and counts on FZK, ISSUE_129 and Holter
in both default and local frames. The fingerprint excludes text, material
definitions, UVs, textures and instancing; historical full-payload and WASM
comparisons retain their earlier source attribution.

Native wall-clock performance remains inconclusive: the unchanged reporter
rejects the small control's spread. The larger models' geometry and total
changes remain within their measured spread. Current CI instruction cost is
unchanged or slightly lower against the exact synthetic merge parent; this
establishes no speedup. The earlier dedicated evaluated-appearance measurement
retains its matching plan payload and phase-noise verdict. No end-to-end browser
worker-pool neutrality or hardware-GPU result is claimed.

Disposition: accept this bounded ownership refactor for infrastructure review
under the existing per-slice policy, preserving the inconclusive timing verdict
and using the agreed deterministic CI tiebreaker. Default native/browser mesh
production is unchanged; the migrated appearance path still calls the canonical
producer. Retained activation and its complete release qualification remain
separate. No performance ceiling, tolerance or pin is changed.

Lesson: a clean checkout receipt can accompany a stale cross-checkout Cargo
executable. Verify the executable and its new-module dependencies before timing.
The first preparation failed that check and its queued measurement was cancelled
before execution. Checksum freshness forced a genuine rebuild for the corrected
cohort. Preserve source qualification, output identity and timing as separate
verdicts. Software-GPU upload and capability-probe stalls also explain why
worker chunk durations cannot stand in for browser load time.

### Current-source wrapper deletion qualification hold (#7896)

The R2a source sequence was rebuilt at `eeba1e4a21` on the landed #7880
source `a0720da42c` and continues through `5db3809a`. That sequence incorporated the `cf892ea4` integration and was then merged
with main `760206a3` as `86184f2e`. The former
public heads `1c2393e0114a` and `46cc72ff79ad`, X3a parent `abaab36312f7`, and
integration `453af4305df8` are superseded historical heads, not ancestors of
this integration; their results do not qualify this source. This ancestry does
not claim that #7906 merged. The canonical placement readers replace the
deleted wrappers; GeometryProgram and MappingControl retain current rendering
and type-map origin authority. The lower X2 resource, finite-grid, refusal and
WASM contracts and the X3a authored Axis2 / derived-Axis1 correction remain
prerequisites.

Qualification is **HOLD**: Class R requires a neutral base-versus-branch
performance verdict for this recovered source, plus source-matched behavioral
and oracle evidence and applicable gates. External Rust consumer qualification
includes export's `step_map_rigid`, geometry tests/examples, PyO3 and the
separate csg-thread-bench crate; the latter two are not covered by workspace
checks. The six removed exports need Rust-only break #14 (Cargo 24.6.2 with
npm 10.6.2): break #13 (#7955/#8120) shipped in 23.6.1, and the current
published ifc-lite-geometry is 23.6.1
(ifc-lite-core is at 23.6.2). The migration guide is in `docs/api/rust.md`.
The earlier cargo-semver-checks 0.50.0 comparison against 22.6.0 (receipt
`295e65a4`, six expected `function_missing` findings) and the eight-crate gate
on `5db3809a` / `86184f2e` are historical and bind those sources only; the
comparison against geometry 23.6.1 for this head, and runtime, oracle and performance
gates, remain
pending. No additional waiver is introduced.

This restack is source-only. Historical native observations above, private
`75bf`/R75 qualifications and inherited WASM results bind their original sources
and do not qualify this head. No new runtime, oracle or performance result is
claimed, and no output pin, digest/floor protection, baseline, ceiling or
acceptance band is changed. Root independent review and qualification remain
required before publication or landing.

### Current-main R2a integration (#7896)

The R2a source sequence from `eeba1e4a21` through `5db3809a` was rebuilt on
landed #7880 (`a0720da42c`), retaining main's version where #7880 changed the
same reads (the mandatory `ExtrudedDirection` and deleted
`get_direction_by_id`). The sequence incorporated the `cf892ea4` integration;
`5db3809a` was then merged with main `760206a3` as `86184f2e`. The former
`46cc72ff79ad`, `abaab36312f7` and
`453af4305df8` heads are not ancestors of this integration; their results do
not bind this source. Historical results above remain bound to their original
commits. The adjacent-layer comparison, complete output identity, external
consumer checks, oracle qualification and independent review remain pending.

The review-fix integration merged main `cf892ea4c`, whose break #13
(#7955/#8120) has since shipped in 23.6.1. The landing head merges main
`15efd4ff5c` and records the six public-reader removals as their own break
#14; archived break #12 remains unchanged.
New exact-head qualification compares with this merged
main base, not the historical cohorts.

R2a closes only its assigned reader deletions. The remaining hand-rolled
`curve_segment.rs::read_placement` belongs to downstream X3b; the Rust reader
guidance in `rust/AGENTS.md` belongs to downstream G3. Neither is closed by
this layer, and neither is changed here.

### Current-main validator integration preparation (#7915)

The F3b leaves integration applies the P4/E1 source layer `ecb3b32308` after
approved R2a and the P2t terminal layer, excluding the deferred P2 frame changes
and the stale `current-parent-64430` evidence packet. Historical measurements
above remain tied to their original source pins. This local source integration
has no runtime, oracle or performance qualification; all acceptance holds remain.

### Native/browser run snapshots (E2b, #7955)

The [source-qualified evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/scripts/perf/evidence/run-snapshot-e2b/summary.json) records
matching native flat/instanced payload fingerprints and actual source-built
WASM getter fingerprints. These scopes exclude complete result serialization
and separate native material definitions.

The five-pair native cohort remains inconclusive: the large opening fixture's
lookup phase is below timer resolution. The small control's geometry and total
medians are slower within their measured spread; both larger models are slightly
faster within theirs. Preserve every phase result. Source-qualified probes and
stable geometry counts do not establish performance neutrality or a speedup.
The exact-parent CI instruction-count tiebreaker shows slightly lower geometry
and total cost, with small parse and entity-scan increases. Accept the bounded
snapshot infrastructure for final review under the per-slice policy, retaining
the inconclusive timing verdict. No ceiling or tolerance changes; required
checks and semantic review still gate merging, and retained release remains separate.

Lesson: a zero-duration phase can invalidate the whole timing verdict even when
all pairs finish and artifact provenance holds. Preserve that verdict and the
adverse small-control observations; do not rerun until green or substitute
count equality for full output identity or browser worker-pool performance.

### Canonical product protocol (E3, #7955)

The [final-source evidence](https://github.com/LTplus-AG/ifc-lite/blob/e8068c4aa310f2263b571ffc7928723c1438059b/scripts/perf/evidence/product-state-e3-final/summary.json)
compares the canonical product protocol with its landed E2b parent. Native
result fingerprints and source-built WASM getter fingerprints match within
the documented corpus and normalization scope. Workspace tests, strict Clippy
and the three independent protocol, publication and retry-stop mutations pass
their required controls. The [earlier evidence](https://github.com/LTplus-AG/ifc-lite/blob/41efcf427d46aa604384c014bd6f0fdef4448de1/scripts/perf/evidence/product-state-e3/summary.json)
retains its earlier-source attribution.

Verdict: disclosed correctness cost, with no speedup or performance-neutrality
claim. The final native cohort flags slower geometry and total time on the
small control; its aggregate qualification also remains inconclusive because
one opening-fixture phase is below timer resolution. Holter is slower in every
native pair even though the stock reporter does not flag that change. These
observations remain adverse results. Instruction attribution measures a much
smaller increase in work and does not explain the elapsed-time penalty. Fixed
processor-placement diagnostics neither replace the original cohort nor prove
its cause.

The completed physical-GPU browser worker-pool cohort flags a slower first
geometry batch on the small control. Complete metadata/render readiness stays
within observed spread on all three models. All samples retain healthy GPU
counters and matching mesh counts; representative screenshots show the actual
models. That scope does not qualify interaction latency, long-lived memory,
other browsers or retained execution.

The landing tradeoff is the measured cost for source-bound, once-only work and
correct interruption/report isolation. Keep the original failed native verdict
and browser first-batch flag visible; no ceiling or tolerance changes are made
by this evidence update. Final semantic review and current required checks
remain mandatory. The full retained platform and release gates remain open.

Lesson: a successful measurement process is not a no-regression verdict, and
low instruction overhead cannot waive an elapsed-time regression. Report the
complete paired observations and the accepted correctness tradeoff instead of
replacing samples until the headline turns green.
## Section-export measured engine budget decision

The human approved retaining the section-export stack at its measured local
engine budget, with the inherited tolerance and viewer budgets unchanged.
The [decision evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/section-export-budget/README.md)
binds the source, runtime custody, original size failure and completed consumer
proof. Accepting this budget does not establish isolated feature cost or browser
runtime cost. Preserve the original failures and unknown consumer attempt;
hosted/parity and current performance remain holds, and merge is not approved.

### F3b leaf-reader instruction diagnosis (#7779, #8045)

A local Callgrind comparison on louistrue-pc of R2a `1cd8066df9` and leaves
`f4015a55b6` attributes Haus's regression to parsing profile points again
after eager reference-list decoding. Reusing those decoded records through the
same counted leaf rule repairs Haus, but alone leaves duplex over the ceiling:
its BREP loops also pay for the stricter byte reader. Exact uppercase keyword
comparison before case folding, inlined coordinate reads, and removing duplicate
trivia/finite checks repair that path without changing numeric admission or
fallback refusals. The shared number reader already admits finite REALs; its
unrepresentable variant still falls through to the counted decoder.

The combined change meets the unchanged per-phase instruction ceiling on Haus,
ISSUE_129 and duplex. Preserve eager list decoding: interleaving decode and leaf
validation changes which malformed record is counted when a later decode fails.
These are single-run instruction diagnostics, not elapsed-time or browser
worker-pool speedup evidence. The local diagnosis packet is
`f3b-leaves-ir-diagnosis-r1.json`; earlier unsuccessful candidates remain in it.

### IfcType keyword perfect-hash lookup (#8119)

Replacing the generated linear IfcType name dispatch with a minimal perfect
hash (exact spelling still required on every occupied slot) is accepted on
instruction counts. Parse instructions drop on Haus, ISSUE_129 and duplex, and
total instructions drop on all three, with matching mesh, vertex and triangle
counts. The paired native wall-time cohort was protocol-inconclusive, not a
pass: the small fixtures run in tens of milliseconds, so a millisecond timer
cannot resolve a parse-phase gain, and two ISSUE_129 phases measured zero on
both sides. The large-fixture total moved the same way as the instructions.
The maintainer accepted the change on that evidence (2026-10-27).

Lesson: a parse-only optimisation needs fixtures whose parse phase runs well
above the timer resolution before a wall-time cohort can say anything; on small
models the instruction comparison is the meaningful measurement. Numbers and
the cohort report live in the PR and its evidence, not here.

## Right-sized public diff qualification (#8042, protocol v3)

**Performance verdict: inconclusive; benchmark command never started.** The
right-sized harness is carried onto the refreshed stack in #8113. Its behavioral
suite passes all checks. Fresh ordinary Pop preparations succeeded for the
public TypeScript source `a3641a732a` and public Rust source `a3cb13ddf2`, using
the latter's identical harness bytes for both arms. Their original receipts are
`8a810dc7-9b3b-4689-b010-aa499e7ed79d` and
`9714c623-c725-4f54-8514-e7bf98748d26`. Comparing the preserved preparation
proofs confirms identical fingerprints and full output/reference-identity proofs
for demo, Haus and the frozen large revision pair across all option shapes.
Those ordinary proofs do not constitute an exclusive timing cohort.

The single benchmark submission,
`d3327c91-b32e-4812-9a18-f5af16f25bb1`, failed at storage job-open before project
execution (`processExitCode: null`, `projectStarted: false`). Preparation evidence
publication had left the owning storage task pending after a canonical-ingest
error. No endpoint has samples, a median ratio or a confidence interval; no
large-case cohort duration exists to compare with the planning projection.
No second cohort was submitted, and performance acceptance remains open.

Lesson: successful build exits and valid artifact hashes do not establish that
the storage task is ready for the next producer. Reconcile evidence publication
and check the owning task's lifecycle state before requesting benchmark admission.
Recover the original receipts rather than replaying builds or silently retrying
a failed cohort. Preserve the fixed protocol and seek coordinator approval
before another measurement attempt.

### C2 remaining structural consumers (#7781)

The Reference-only opening guard, routing-key identity read and RTC Items
enumeration now share crate-private structural entries in `representation`.
The native Callgrind comparison on Haus, duplex and ISSUE_129 meets the unchanged
per-phase instruction ceiling, with identical mesh counts, serialized output,
diagnostics and ordered mesh fingerprints. This establishes instruction and
output preservation; wall-clock and browser performance were not measured.
The source pins and comparisons are recorded in `c2-r1-build-r1.json`.

Lesson: shared structural access must retain the caller's decoding boundary.
Opening admission checks the list bound before decoding members, routing can
use its signature memo from an ID alone, and RTC probes raw points before
decoding an item and stops at the first hit.

### C2 bounded representation admission instruction repair (#7781)

Local Callgrind profiles attributed the admission lane's overhead to repeated
stop checks, decoded-entity copies, allocation, and moving budget-bearing reply
envelopes. Reuse flat admitted member vectors, keep cold admission failures out
of executing controls, batch plain iterative-walk tasks, and carry speculative
logical debits only on source replies. Inline traversal storage and the ordinary
unscoped stop check remove overhead without bypassing source cancellation or
the typed, latched stop path. Acceptance still commits debits; mapped members
still pay before decode, including retained and cached paths.

The resulting native instruction cohort meets the unchanged per-phase ceiling
on Haus, duplex, and ISSUE_129 with matching mesh, vertex, and triangle counts.
This is instruction evidence only; no wall-clock or browser performance claim
is made. Exact results, source attribution, and validation are recorded in
`c2-walk-lane-perf-r1.json`. The subsequent owner repair follows main's
`ExecutionIdentity::same_instance` check for synchronous admission consumption:
replacing an owner refuses with the existing `WrongOwner` protocol error, while
reached maintenance on that instance preserves admitted roots. The synchronous
product driver validates inside the source and publication action arms; this
avoids a second action dispatch on numerical/transfer steps. The shared execute
path keeps validation before annotation and texture work. Pending tickets,
leases, and retained caches keep their existing generation checks. The full
library and integration suites cover this distinction; the owner repair's
validation and instruction comparison are in `c2-walk-lane-owner-r1.json`.

Lesson: reducing a plan's allocations in isolation can enlarge every enclosing
program move or perturb allocator size classes. Whole-plan boxing, inline root
representation headers, exact small reservations, and a bounded empty-header
pool all lost in the complete pipeline and were removed. Keep the successful
plan small and measure the whole driver after each storage change. Unchanged
parser sources and equal keyword call counts also produced small instruction
deltas in libc comparisons, so distinguish layout-sensitive comparison costs
from extra decoding before changing the parser.

### Retained opening cuts (M3-A, #7955)

Retained hosts subtract each cutter in order and keep every intermediate
tessellation for certified emptiness. Real SDK source-oracle checks and
native/Node/browser parity pass. Per-cut timings describe the cost of those
invocations; they do not establish browser worker-pool performance.

Verdict: default exact OBJ goldens and ordered native geometry fingerprints
remain identical on Haus and ISSUE_129, the default WASM bytes are identical,
and the default instruction gate stays within its unchanged ceilings. The
final paired native wall-time cohort is unqualified because ISSUE_129 has
phases below timer resolution. Haus medians are unchanged; ISSUE_129's geometry
and total medians are slower within measured spread. An earlier source cohort
also exceeded the Haus spread limit. Preserve both observations; neither
establishes a speedup or performance-neutrality claim.

Lesson: a successful chained kernel operation does not prove publication.
Whole-model parity caught a browser receipt that held a sealed mesh but did
not expose it through the publication trait. Keep both boundary and model
checks, and measure the complete worker pool before changing cut grouping,
bounds pruning or intermediate tessellation.

Feature isolation also applies to data layout. Adding retained-only fields or
enum variants to default-compiled types changed the default WASM bytes even
when their operations were unreachable. Gate the state as well as its entry
points, and qualify fresh base/branch builds at the same source path; preserved
archive mtimes can otherwise make Cargo reuse the wrong side of a comparison.

### Native diff allocations and explicit retention (#8042)

The boundary transport alone left native fingerprint projection and comparison
slower than the TypeScript oracle. Ordinary Pop profiles identified eager JSON
construction in sort comparators, repeated UTF-16/string conversions, duplicate
canonical projections, map unions, and serialization of already-built result
documents. Make tiebreak projection lazy, share immutable UTF-16 storage, stream
canonical JSON into the existing hasher, reuse the paired projection, and move
owned documents and decoded strings instead of round-tripping through serde.
Preserve UTF-16 ordering, sparse length-check order, first-key semantics and the
original output wire; the optimization does not change the canonical format.

Verdict: native slice diagnostics improved substantially. Bounded dense transport
puts LARGE fingerprinting inside the requested diagnostic comparison band; Haus
fingerprinting and retained warm comparison on both fixtures still miss the
target. Explicit internal model owners remove pack/construct/free from repeated
comparisons. These ordinary runs are diagnostic evidence, not exclusive-host
acceptance or a worker-pool geometry performance claim. Public one-shot calls still pay setup;
there is no hidden identity cache. CLI and viewer callers currently compare each
fresh fingerprint pair once, so retention is exercised by repeated-call consumers
and the diagnostic harness rather than imposed on those one-shot lifetimes.

Lesson: count projection, native compute, wire encoding, JS decoding and lifetime
cost separately. A large native-only win does not establish end-to-end parity.
The remaining full-path deficit needs further profiling and a separate bounded
follow-up; do not replace the independent oracle or relax parity to meet a timing
target. When profiling archived revisions with a shared Cargo target, refresh
copied source mtimes and verify recompilation for every arm: one early diagnostic
reused a stale library and was discarded before repeating the comparison.

The full-model profiler then exposed GC and large transport dictionaries beyond
native compute. An interleaved diagnostic kept the complete adapter snapshot but
sent bounded dense chunks to the same native batch function. This reduced
packing and native live-memory costs while preserving row order and hashes;
sparse inputs retain whole-document validation and host length-check order.
Final timings must not retain the temporary DTO capture used to export native
profile slices: that capture extends a large graph's lifetime into the next call
and can inflate GC cost. Use the non-capturing production-lifetime harness for
end-to-end conclusions, and the slice harness only for native investigation.

### Warm-call transport follow-up (#8042, 2026-10-28)

Ordinary diagnostics only; measured code `625b2beb8f`, starting point
`70847c1ccc`. Typed dictionary decoding, streamed compact result records,
construction-time key snapshots, fused reference/Map restoration, omitted
destination-owned native indexes and bounded component-map reservations preserve
canonical outputs and original references. No hidden public input cache was added.

With the protocol's options, conditioned public calls improved from 2.207 to
1.258 ms on Haus and 29.994 to 18.091 ms on a changed 2,000-row LARGE slice.
Final phase medians (Haus / slice, ms): pack 0.384 / 6.425; construct
0.186 / 2.664; WASM compare plus encoding 0.224 / 4.425; JS decode
0.015 / 0.169; fused restoration plus Map 0.020 / 0.191; model free
0.128 / 1.358. Phase medians are not additive; checkpoint effects are combined,
not isolated commit measurements.

Separate full-model data-scope diagnostics: TS / Rust public / Rust retained
were 0.185 / 0.928 / 0.195 ms on Haus and 30.786 / 144.575 / 36.012 ms
on LARGE (17,010 rows per side). Canonical hashes matched exactly. Final-source
validation passed native tests (129), strict workspace clippy, a WASM-inclusive
root build, root typecheck, diff tests (527), independent-oracle raw WASM (70)
and leak tests (12), real-fixture parity (10/10, zero skips), and API snapshot.
Native/clippy/build receipt: `90d2cef7-219e-48ff-a52f-6aa6506d9e41`
(later wrapper failure); remaining checks and profiles:
`a133ce2e-3950-4496-96db-daab45598bcb` (exit 0, verified publication recovered).

The user intentionally cancelled the official v3 cohort before submission:
public warm parity remains unmet, and Pop time is reserved for a later v4
explicit-handle protocol. There is no v3 acceptance verdict or cohort job.
Lesson: removing result graphs helps, but retained JavaScript inputs still pay
packing, construction and release on every public call. Explicit internal model
retention is a different lifetime contract and cannot qualify that endpoint.

## C4-9 browser colour resolver consolidation (#7782)

The browser's flat colour-map adapter now delegates to processing's canonical
style-source walk. This is a code-ownership change, not a native optimisation:
the native caller already used that walk. Base/branch Callgrind qualification
on Haus, duplex and ISSUE_129 found unchanged ordered mesh fingerprints and
instruction counts within the existing run-to-run variation. Browser old/new
resolver comparisons cover the moved wrapper regressions, mapped cycles and
five styling-prepass fixtures. No wall-time speedup is claimed.

Qualification lesson: switching a shared profiling target from an archived base
to a branch can reuse a dependency set that predates a newly added module.
Check the rebuilt executable's dependency file for the new module, not just
Cargo's success status. The initial cached branch run was rejected; processing
was rebuilt and the branch measurements repeated before accepting the result.

### Retained bounded halfspaces (M6, #7955)

Verdict: fresh CUT-0/M6 builds at the same source path produce identical default
WASM bytes and exact mesh fingerprints. The opt-in path constructs one bounded
prism per clip and performs each Difference separately. Its real-SDK per-clip
observations describe invocation cost under qualification load; they do not
establish worker-pool throughput or a performance-neutrality claim. No grouping
or exact-path optimization is part of this change.

Lesson: feature-gating a helper does not preserve binary identity if inserting
it moves existing source spans. Append the helper or isolate it in a gated
module, and compare fresh same-path binaries. For source qualification, linear
section areas are polynomial between topology events; repeatedly seeking
relative convergence on adjacent floating-point events can exhaust work even
when the integral is available directly. Prove disjoint source opening caps
before expanding triangle tuples, while preserving the fixed work budget.

### Retained material bands and admission reuse (M4, #7955)

Material-layer usage lookup belongs to the model snapshot. Build the element-to-usage
index once, then admit each product once and carry that result through opening
preparation and execution. Repeating an entity scan in each of those consumers makes
source admission grow with both model size and layered-product count; a shared lookup
removes that repeated walk without changing the kernel operation sequence.

Verdict: per-product census times are report-only diagnostics, not a worker-pool
speedup claim. No kernel grouping, tolerance or performance ceiling changes accompany
this admission change. Default exact output and default WASM identity are qualified
separately; retained bands, cap removal and presentation remain opt-in.

Lesson: fault accounting is also a shared resource. Band transport retirements need
their own bounded allowance so they cannot prevent subsequent ordinary products from
publishing. Keep stable CLI reports free of timing and snap diagnostics; comparison
summaries retain those observations without making artifact bytes depend on a run.

### Presentation-layer classification references (#9272, #9383)

Verdict: reference-decode counts and complete row digests qualify reusing a decoded
classification reference across products. Memoize by store, source identity and
view revision, and return independent objects and path arrays so consumers cannot
mutate the cached result. Replacing source bytes or editing the view invalidates it.

The flat-mode product walk, geometry targeting, sorting and row emission retain
main's behavior. Grouping adds a mode check and fixed per-store resolver setup;
classification extraction runs only for classification groups. Exact flat-row
expectations and main/branch row digests establish output compatibility, not a
measured latency-equivalence claim.

Lesson: compare all grouping modes against a revision that actually implements
them. Main supplies only the flat-mode control. Decode counts can establish
reference reuse when host noise prevents timing qualification; keep rejected
cohorts separate and never relax the timing guards. This tree-construction probe
does not establish end-to-end model-loading or rendering performance.

## The app-start task: no top-level-await wrapper on the app build

On a production build the app-start task (module evaluation, before a model is
read) was far longer than on the dev server, because only the build ran
`vite-plugin-top-level-await`. The plugin wraps every chunk that has a dynamic
`import()` in one `async` arrow function. Chrome compiles a module's top level
while the script streams in, off the main thread, but a nested function only
when it first runs, on the main thread, so each wrapped chunk was parsed whole
inside the task. The build target is `esnext`, so the app build now emits
native top-level await; the worker build keeps the plugin.
`@ifc-lite/flow-nodes`' `xlsx-io.ts` also imported `exceljs` statically through
the package barrel, which ran all of it at start; it is now loaded on first use.

Lessons:
- Measure start-up on a production build: the dev server skips build-only
  plugins and under-reports this task.
- A CPU profile shows lazy compilation as `(program)` with no script;
  `--js-flags=--log-function-events` gives each `parse-function` with its
  script id, offsets and duration.
- `scripts/check-tla-chunk-await.mjs` now fails if a chunk the page evaluates
  at start (`index.html`'s module scripts and their static imports) is wrapped.

### Retained finish join shares the candidate scan (#7955, #8415)

The retained browser session now joins styled-item spans against its existing SourceBundle decoder.
Allocation checks and finish equality checks support removing the duplicate index; the measurements
are finish-join attribution, not end-to-end worker-pool throughput. No speedup or performance-neutrality
claim is established. The exact default path does not call the new join. Preserve the shared scan
rather than rebuilding a whole-file entity index to resolve a small styled subset.

## Modelling session scale (`modelling-session.mjs`, #9296)

Build the CLI and dependencies first (`pnpm install --frozen-lockfile`,
`pnpm build:wasm:fetch`, `pnpm turbo build --filter=@ifc-lite/cli...`) through
fleet admission. Run `nice -n 10 node scripts/perf/modelling-session.mjs` under local ordinary admission
for **diagnostic timings**, recording the shared host load rather than claiming
benchmark evidence. No product code is changed. Each target (1K, 10K, 50K) starts
with a new CLI headless context and uses public `bim.store` authoring throughout.
The default hard budget is nine minutes per target, at most 27 minutes overall;
`--budget-ms` can reduce it. The first 75% is available to fill with columns.
The remainder samples at the reached size, reported as failure if below target.
A parent deadline also stops synchronous SDK calls and preserves checkpoints.

The session has ten storeys, a 50-element typical floor (40 columns, nine walls, one slab) and a host wall. Fill
columns span the ten storeys. Each of five interleaved sample rounds adds a wall,
column, slab and hosted window; joins a fresh wall pair; copies the typical floor
to one storey; plans and applies alternating floor-height edits; and exports IFC4.
Counts mean authored architectural elements, excluding storeys, opening voids
and representation records. Sampling grows the session: each raw sample records
its before/after counts. Export includes the whole current session. There is no
warm-up subtraction or private overlay injection. Quantiles use nearest rank;
with five samples p95 is the maximum. Missing/unfinished operations stay absent.
Heap/RSS peaks are sampled between operations (lower bounds, not V8 allocation
high-water marks). Node version, CPU, host, load before/after, command, source
commit and dirty state are retained with results.

`PARITY_OUT` defaults to `tests/modelling-parity/.out/l3`; the runner writes a
contract JSON array and Markdown table there. The committed baseline and
round-1 targets live in `tests/perf-ratchets/modelling-session.json`. These noisy
diagnostics deliberately do not join daily automatic ceiling lowering.
`node scripts/perf/modelling-session.mjs --check --input <results.json> --f5-result <F5.json>` checks the
round-1 goals without re-running: complete sizes, both latency quantiles growing
strictly less than 2× from 1K to 50K, and a passing F5 exercise result whose
`metrics.ms` is strictly below 60 seconds. The F5 time comes from the exercise
lane, not a substitute tower here. Missing sizes or F5 evidence fail the check.
The baseline is a description of current main, not an accepted round-1 result
or a speedup claim. Historical round-zero evidence completed the 1K
population; the larger populations were censored at their reached counts, and
F5 was unmeasured. Diagnostic samples at those reached counts cannot establish
growth at the requested populations. A complete checkpoint and separate passing
F5 evidence remain necessary; this clarification changes no acceptance limit. Export is output-proportional work, and a storey edit in this historical
protocol affects that storey's growing contents. Their retained totals are not
fixed-work timings and do not establish normalized growth; the ratchet remains
unchanged.

### Load hillclimb stage instrumentation (#9605)

Measurement only; no scheduling or geometry changes and no measured speedup claimed.
With `?perfTrace=1`, warm loads additionally record `cache.entityIndex`
(cached-column or source-scan rebuild), `cache.onDemandMaps` (relationship maps),
and `cache.spatial` (spatial rebuild, including elevation and height extraction).
`cache.chunkDecode` records each geometry chunk with a `chunk` index on primary,
snapshot and federated hits. Primary hits decode chunks one at a time, so their
spans sum to decode time. Snapshot and federated hits start every chunk at once:
each span is that chunk's latency (inflate, then main-thread record decode,
including the wait behind other chunks' decodes), so do not sum them; use
`cache.geometry` (federated) or the first-start to last-end interval instead.
`scene.snapshotHydrate` times attachment to adopted batches;
`scene.snapshotHydrate.refused` counts attachment refusals.

`geometry.workerReady` records every ready receipt with `worker`, so the earliest
and latest give first/last readiness. `geometry.shardScanReceived` marks each
entity-index scan shard's arrival on the main thread (`worker`, `shard`), nested
under the existing `geometry.shardScan`; it is not a geometry batch. `prepass.sharded` distinguishes the sharded
worker handler from `prepass.scan`; the existing `styles.finalize` remains the
style-finalization handler span. Worker sub-stages are `worker.sourceInstall`
(the source-to-wasm copy), `worker.batch.wasm` (batch geometry call),
`worker.batch.collect` (copy-out/collection, one per batch, including the
partitioned shard take), and `worker.batch.post` (synchronous batch postMessage).
While tracing, the worker's postMessage is the accounting wrapper, so
`worker.batch.post` also contains the clone-size estimate walk and the span/counter
flush message; treat it as an upper bound on production post cost.
`msg.worker.out.transferObjects` (new) and the existing byte counters measure
transfer lists.
`cache.miss` marks a lookup that did not serve (no entry, rejected hit, or failed
hit decode); loads that skip the lookup (no cache tier for the file's size,
retained kernel, textured `.ifcZIP`) record neither `cache.lookup` nor `cache.miss`. The interval
from the existing `cache.lookup` end to `geometry.pool` start measures the full
miss preparation gap (server attempt, engine initialization and source copy).
No pool means a different load path, not a missing duration.

### Viewer eager panel boundaries (#9634; 2026-11-11; measured and validated)

BCF, Data validation and Lens load through dynamic imports at the shared
workspace-panel router. The welcome screen and first-model loader do not need
their authoring UI. Docked, floating, pop-out and mobile hosts, shortcuts and
panel deep links retain the same router. Model gates and eager Lens evaluation
stay in place; a translated loading/error shell keeps title and Close usable
on every layout and contains failures to the affected panel.

The final controlled pair after #9616 confirms a substantial raw and Brotli
eager-JS reduction against the exact main base, with comfortable absolute
headroom. This remains useful independently of #9590 relieving the ceiling
pressure, at a small increase in total emitted JavaScript from extra chunks.
The PR carries source-qualified numeric evidence, separately from shared-base
drift. Exact-head build, emitted-graph assertion, retained-free, typecheck,
lint, review regression tests and pre-handoff passed. A new owner-decided
validation passed the full four-shard viewer suite, with explicit skips for
optional external services, credentials and opt-in fixtures. The older
reboot-orphaned request remains unknown and is not acceptance evidence.
Recommend landing the shared boundary. There is no cold-boot timing claim.

The opt-in VITE_BUNDLE_ANALYSIS build and audit-viewer-eager tool inspect the
complete HTML preload plus recursive static-import closure. Emitted chunk
bytes establish the gain; rendered module lengths only attribute it. The
--expect-lazy assertion is wired into the bundle-build/ratchet workflow and
checks actual emitted ownership for the three panels and BCFDraftsDialog.
Lesson: a dynamic panel import alone does not prove its shared dependencies
left startup; isolate shared state and inspect the rebuilt closure (#7015).

#9590 already deferred BCFDraftsDialog inside BCFDraftsControl; #9634 adds only
the outer BCFPanel boundary. #9616's earlier drafts hunk was removed and its
merged change loads only the profiles dialog. Neither introduces a reusable
loading helper or changes manual chunk groups. MapLibre was already imported
dynamically; #9623's minimap construction work is independent.

Imperative panel tests must wait for real feature controls. An absence check
must first prove that the actual panel mounted. Registry identity tests must
look through transparent deferred hosts to compare the lazy children, keeping
their fall-through invariant. Production Assistant evidence adapters capture
eager store state rather than driving panel DOM; artifact-open requests persist
in state for mount. Tours await the shared module factories before starting
the anchor deadline. Offline chunk failures surface without automatic
navigation or spending reload budget.

Leave byte ceilings to the sanctioned daily main-only lowering process after
merge; never stamp branch or attribution-only measurements as main provenance.
Retry of a cached React.lazy rejection and loading flash/focus polish remain
app-wide follow-ups. This ledger entry is consolidated here so code PR #9634
can merge without another shared README conflict.

## Implicit wall joins use maintained endpoint membership (#9406)

Candidate discovery uses rounded endpoints partitioned by parent placement and
elevation. Ordinary additions stage index entries until their owning publication
and history transaction succeeds. Other edits invalidate the cache.

Public raw creation also maintains the index when each complete wall record
arrives. Otherwise the first ordinary addition after a raw-authored session
would rebuild all wall endpoints. Incomplete forward-reference graphs discard
the cache, so later creation reads the completed graph. Raw appends never mask
an intervening placement edit. The regression checks unrelated payload reads
at two session sizes and then joins against a moved raw-created wall.

Earlier measurements, before session-scale publication (#9411), grew with the
whole overlay on both main and branch. Those results do not qualify the rebased
code. Finite schema-name snapshots separately bound registry-key work to one
signature per operation while keeping definitions live. The paired public SDK
cohort reports cold and warm calls independently, verifies that the walls do
not join, and compares reopened geometry. The timing verdict is reported on
#9406; an operation counter alone is not timing qualification.

The final exclusive paired cohort on the session-scale base passed both the
non-joining cold/warm overhead gate and the session-growth gate, with identical
reopened geometry. Incremental raw creation removed the cold rebuild; skipping
candidate-key work for an empty staged index brought the warm path within the
same acceptance gate. Keep both checks: fixing cold scaling alone had left a
warm-call regression.

## Whole-tab memory worker budget (huge-file stage 1, #9659)

The tab, not the worker, is the unit of memory. All dedicated workers share the page's renderer process, and every wasm
instance (the pre-pass worker and each geometry worker) holds a full copy of the source plus its own index. The old
per-worker cap (`1.5·F` per worker, `2.5·F` for the main thread, no pre-pass term) under-counted: a 1.03 GB replica
peaked at ~9 × F of summed Chrome PSS at 4 workers, ~97 % of it in one renderer process. `worker-count.ts` now lowers the
cores tier to the largest N whose conservative estimate fits 75 % of `deviceMemory`. That estimate is
`tab-memory-budget.ts`: `300 MiB + 4.36·F + (N+1)·(170 MiB + 0.86·F)`, a fitted planning estimate with a
measured margin, **not a guaranteed upper bound**. It sits at or above the 13 geometry-dominated cold loads it was
calibrated on (synthetic 1.03–2.09 GB replicas at 1–4 workers; real 2–343 MB models at 8 workers). A later run on the
frozen head measured 4.9 % above it (1.74 GB replica at 1 worker: 11,230 MiB vs 10,704), and a second identical run
measured 10,413 MiB, an ≈ 8 % spread between identical runs on a loaded host. An under-estimate costs at most a
worker count one too high near a boundary. Refusal uses a separate strict lower bound: the full source copies of the path that will run.

Lessons:
- **Calibrate against run-to-run spread, not one sample per cell.** The refit covered every calibration load, but
  the next identical run of one cell came in 4.9 % above it. A margin chosen from single samples on a busy host is
  not a margin. Repeat the worst cells on a quiet host and fit to their maximum (follow-up to #9659).
- **Check a fitted slope at a second worker count, and against real files.** A first fit on synthetic replicas at
  4 and 8 workers only (`3.4·F`, `1.12·F` per instance) under-estimated the replica's 1-worker peak by 9 %. Refit on the
  synthetic points alone (±1.3 %), it then under-estimated a real 177 MB model at 8 workers by 15 %. That model is denser
  and heavier per byte than the sparse replicas. A size-only estimate must over-predict sparse files to cover dense ones.
  This one does so by +1–5 % on the huge replicas, +13 % at 343 MB and up to +110 % on a 2 MB model, and it costs a
  worker in places: 1.74 GB on a 16 GB device plans 1 worker, where a measured 2 would have fit.
- **The geometry phase is not the whole load.** On the real 343 / 177 MB models at 1/2/4/8 forced workers the peaks were
  3,237/3,015/3,363/5,120 and 2,931/3,081/3,338/3,834 MiB. At 1–2 workers the peak comes after geometry (~2.9–3.4 GiB),
  does not depend on N, and is not proportional to F. One worker saved nothing on the 343 MB file and cost 2.5× the load
  time on the 177 MB one. So up to 512 MiB the budget keeps two workers whenever they fit the whole device (≥ 4 GiB).
  Above that, the 1.03 GB replica's geometry phase (9.2 GiB) dwarfed its later peak (3.35 GiB), so the trade is real there.
- **Refuse only on a bound the model cannot get wrong.** An earlier version refused when the 1-worker planning estimate
  exceeded the device. That claimed impossibility from a fit, ignored the serial fallback (no pool, no per-worker copies)
  and let a `?perf.geomMemoryGB` link refuse every load. Now the refusal needs 3 × F (pool: source + pre-pass + one worker)
  or 2 × F (serial) above the reading's ceiling, which is far below every measured load. Retry tries anyway. On a reading of
  4 GB it never fires below 2 GiB.
- **Counts that already fit do not move.** Against main's policy over 179,456 (file size × cores × deviceMemory) cases
  the count never rises, and it changes only where main's count exceeds the new budget. The 10-core "clamped 8 means
  ≥ 16" lift stays on the cores tiers; only the budget is capped by the ceiling.
- **Never refuse on a value that can be clamped.** Chrome reports the nearest power of two, clamped to 2–32 on desktop
  and 1–8 on Android and older builds; Firefox and Safari report nothing. An unclamped reading v allows at most 1.5 v.
  8, 32 and absent values budget the load but never refuse it.
- **Keep old meanings for remembered settings.** A plain `workerCountOverride` (and a `geomWorkers` value remembered in
  localStorage) is still clipped by the budget, as it always was. Only `?geomWorkers=N` in the current URL
  (`{ count, beyondBudget: true }`) may use the headroom, and never more than the whole device. A sticky 8 would
  otherwise plan ~26 GiB for a 2 GB file. `?perf.geomMemoryGB=N` only lowers the planning memory.
- **The flat/instanced split is not an identity check across worker counts**: see the `mesh_count` entry above.
  The stage-1 evidence compares per-entity geometry hashes (flat meshes plus `instancedGeometryHashes`) instead.

## Exact arithmetic in wasm: wide arithmetic, small operands, interner identity (2026-11-11)
- **Count the exact path before tuning it.** An instrumented native run over the ara3d corpus
  (29 models) found:
  - BigRational is never reached.
  - 12 models do no implicit-point exact work at all.
  - On CSG-heavy models, 25-50% of implicit predicates fall past the interval filter, and
    76-95% of those are exact zeros: degenerate by construction, which no float filter can
    resolve.
  - Exact integer arithmetic is therefore only about 5-10% of wasm geometry time. That caps
    every arithmetic lever, wide arithmetic included.
- **A target-feature build does not change `cfg(target_arch)` code.** The wide bundle kept
  the u32-digit multiply, so `checked_mul_limbs` contained no `i64.mul_wide_u`. Count wide
  ops in the hot function, not in the whole module. Gating on
  `not(target_feature = "wide-arithmetic")` fixes it (branch `perf/wide-arithmetic-u64-digits`,
  parked unmerged); the default bundle stays byte-identical.
- **Wide arithmetic: +2-6% geometry on CSG-heavy models, 0 elsewhere, and about half of that
  is the compiler.**
  - The same code on the wide toolchain (LLVM 23) without the feature gives about half the
    gain, and is 2.7% slower on ISSUE_098.
  - End to end in Chrome with the flag: no significant difference.
  - Not worth a second engine bundle until it is default-on in V8. Separate the toolchain
    from the feature before crediting either.
- **Operand size decides the multiply strategy.** 94-100% of fitting products have both
  operands at or below 128 bits, and 36-53% of calls have a zero operand.
  - The u32-digit core's fixed cost (zeroed 64-digit scratch arrays, K-limb pack/unpack)
    dominated.
  - A scratch-free two-limb path (branch `perf/fixedint-small-operand-mul`, parked) is 1.3-2.3x on the kernel and +1-2% on geometry, in
    every engine.
  - Karatsuba, SIMD i64x2 and FMA filters have nothing to work on at one or two limbs.
- **Dead end: interner identical-construction shortcut** (branch `perf/interner-identical-construction`). A third to over half of the
  interner's interval misses compare a point with a bit-identical construction of itself.
  Answering those with `Zero` before the I512 compare kept output identical on 29 models,
  but geometry time moved 0.0%: the compares were cheap. A high miss count is not a high
  cost; time it before building on it.

## CLI geometry export is 12-19x slower than the native core (un-shipped lever, 2026-11-11)

- **Measured gap (untimed, shared host, n=3):** `ifc-lite export --format glb` takes 15.0 s on
  Holter (177 MB) against a 1.25 s native `perf_probe` full load (32 threads). On advanced_model
  it takes 4.3 s against 0.22 s. The CLI runs a full TypeScript `parseColumnar` first (Holter
  ~4.0 s), then one single-threaded wasm `exportGlb` (Holter 8.9 s). Inputs of 64 MB or more
  take the bounded GLB assembler, which meshes the model twice because the wasm binding fixes
  `single_pass_budget_bytes` at 0. Python, FFI and server already run the native rayon core.
- **Option A, inside the current wasm path:** skip the TS parse for unfiltered obj/glb/usd
  exports and set a single-pass budget for the bounded assembler. Both are byte-identical by
  construction. Estimate: Holter ~6-7 s, advanced ~3 s. Effort S-M.
- **Option B, native addon:** a napi-rs crate over `ifc-lite-export`/`ifc-lite-processing`
  (not over the FFI, which only returns JSON meshes), shipped per platform with a wasm
  fallback. Estimate: Holter ~2 s, advanced ~0.8 s. It needs a distribution decision by the
  maintainer. It also needs an identity decision: local-frame storage defaults on in wasm and
  off natively, and the documented libm trig gap means native normals can differ.
- **Not recommended: a Node `worker_threads` wasm pool.** The browser pool is Web Worker-only
  and does not feed the GLB assembler. Staying byte-identical needs a new Rust shard/merge API,
  and that lands at ~4-6 s on Holter.

## CLI export of whole models needs no TypeScript parse

An unfiltered `ifc-lite export` parsed the model in TypeScript, listed all elements and started the core WASM module, and then passed the unchanged bytes to the Rust exporter. It now checks the bytes and passes them on.

**Lesson:** the parse was also where a user heard about damaged records, a draft schema or a refused filter. Repeating those messages on the short path missed cases in every review round. The short path therefore takes only a model the parser would accept without a word, and gives every other model to the parser.

## MCP lookups by GlobalId (#15260)

Every tool call that names an element by GlobalId scanned all entities of the file. The session now keeps an index per model revision, and analysis results that were computed again for each page are kept with it.

**Lesson:** a server that answers many small questions about one model pays for a scan each time, however cheap one scan is. What the index must keep is which of several elements with one GlobalId is found, and what session edits hide.

## Merging layers with deleted elements (#15261)

One deleted element in a layer's history turned the fast comparison of two layers off, so merge, compare and revert read every element. Deleted elements are now part of the fast path.

## Review the entry dominators before deferring more UI (#9742)

**Measured: entry and complete eager JavaScript both shrink; boot observations pending.** Lists authoring/results, the Gantt schedule UI and Extensions management were static imports of the shared panel router. The entry-specific module graph exposed those three exclusive import subtrees; reusing the existing deferred-panel boundary removes their UI from the entry and complete HTML preload closure while the eager extension host and shared feature state retain their lifecycle. Pending authoring/deep-link requests survive until mount, and tours share the same asynchronous module factories.

Lesson: trace imports from the actual entry and verify emitted module ownership, rather than treating a large source file or separate manual chunk as guaranteed savings. Cold-feature tests should drive real controls after readiness; their pending-shell witness must also remain runnable when production code is reverted. The full emitted-graph lazy assertion is already a CI gate. Bundle measurements, total-JS cost and boot observations belong in the PR evidence.

## Viewer panels read what they show (#15275)

Selecting many elements built a number formatter for every number, read a name for every element although 50 are listed, and read and formatted the sets of 500 elements before asking which values they share. Clash filtering compared every clash with every exclusion rule. Formatters are kept by locale and options, a property is dropped as soon as one element lacks it, and rules are looked up by kind and key.

**Lesson:** building an `Intl` formatter cost more than all other work of the panel. Decide what is shown first, then read and format. Walls gain only about half, because they really share their sets and every one has to be read. Quantity reads must go on when a session view exists even if nothing is left to share, because the panel lists every refused read.

## Symbolic spatial keys share the mutation-view binding (#9621)

**Untimed attribution; final scheduling qualification pending.** Historical
cold and cached diagnostics identified repeated spatial-key work caused by
different mutation-view bindings in markup restore and viewport overlays. This
change makes those readers share the binding.
The default annotation/grid parse still runs. Candidate parsing must start
while the localStorage hash is pending, as on main; only the restore writes wait
for its precedence decision. Serialising those operations broke the parse-first
consumer and is not an acceptable optimisation. This model also still publishes a
mutation view: the conservative source preflight admits uncertain encoded input,
so no registration reduction is claimed for it. Provably blank sources avoid the
restore registration in a separate functional invariant.

The spatial snapshot cache held one binding per store. Restore registered a view
then read without it, alternating that slot with the viewport's view-bound reads
and repeatedly copying, sorting and digesting the same maps. Passing the same
binding removes those alternations; numeric FNV preserves the old digest while
removing per-character BigInt arithmetic. The source preflight runs outside
render and never rejects pending overlay edits or uncertain STEP escapes.

Lesson: verify which consumer invalidates a cache, and measure repeated work on
the actual default path. A conditional restore does not imply that another
visible overlay stops parsing. Operation-count attribution and digest-equivalence
tests establish this mechanism; the exclusive load scoreboard remains the
acceptance source for end-to-end timing.

## Skip the per-piece placement copy on a cache hit's hydrate (reopen candidate 3, sized and rejected, 2026-11-12)

**Rejected before building: skipping `ModelTranslations.placeMesh`'s per-piece copy for an untranslated model would save about 5-12 ms on a Holter reopen, not the 50-60 ms the traced profile suggested, and skipping it safely needs a riskier change.**

**Sizing.**
- The estimate came from a traced (CPU-profiled) Holter snapshot reopen of main 52c82a099d + #9782 + #9785. There, `placeMesh` under `scene.snapshotHydrate` read 63 ms.
- Running the real `ModelTranslations.placeMesh` over 56,874 Holter-shaped meshes in Node (median of 7) gives a different picture:

| part | ms |
|---|---:|
| `placeMesh`, all meshes | 29.6 |
| the shallow copy (`{ ...source }`) | 5.1 |
| the two map writes per mesh | 7.0 |
| origin and bounds arrays | 2.1 |

**Why the copy must stay.**
- `translateSceneModel` re-places the pieces held in `scene.pieces` by calling `placeMesh(piece)`. That finds the placed copy's entry and updates it in place.
- Without a copy, a later model move would either write into the source mesh, losing the source coordinates that export and re-alignment rely on, or create a copy that no holder references.
- Saving the whole ~30 ms means skipping placement entirely when the model has no translation. The copies would then be created on the model's first move and swapped into every holder: `scene.pieces`, `bucket.meshData`, `meshDataBucket` and the mesh registry. That was judged too risky for ~30 ms.

**Lesson.** A traced profile inflates small, call-heavy JavaScript the most. The profiler more than doubled this path (63 vs 29.6 ms). Size every candidate from untraced spans, or from an untraced micro-benchmark of the real code, before ranking it. The same correction cut the expectation for the chunk-decode-on-workers step (#9925) from 150-200 ms traced to an untraced estimate of about 75-110 ms on Holter's reopens.

## SDK queries: counts, pages and filters

`bim.query()` walked every record of the file for a count or a page of rows, and a filter for one property set decoded all sets of every element. Classes that cannot be objects are now skipped, rows are built only for the asked page, and the name of a set is read before its members.

**Lesson:** make the shared step cheap before adding a second way around it. A separate count and a separate storey lookup on the backend were faster still, by a few milliseconds, and gave other answers for a wrapped backend, for a record number declared twice and after a direct change of a table. Making the shared lookup of related elements read one direction only gave most of the gain without them.

**Keep:** a host may replace `getProperties` and `getQuantities` on a store, so the reader by name is only used while both are the parser's own. After a class change the full walk stays, because it decides place and number of rows.

## Parser store publish gate after the geometry tail (#9830, closed)

**Rejected: holding the parser worker's store publications until the geometry
tail (upload drain and renderer finalize) ends. With #9855 on main, the gate reduces
Holter cold interactive time by about 4.2% (3,605 to 3,452 ms), under the 6.3%
bar, and the hierarchy panel's first rows appear about 380 ms later. No variant keeps the panel's
timing and still gains.** The same lane's #9855 (whole-model UI values computed
after the load settles) carries the reopen gain on its own and landed.

Untimed, quiet-gated medians [min-max] on Pop, Holter cold, n=5, all arms on
main `1cd3deb6d8` (with #9855):

| arm | first hierarchy rows (painted) | interactive |
|---|---|---|
| main | 3,070 [2,989-3,119] | 3,605 [3,493-3,737] |
| + #9830 (holds the partial and the full store) | 3,452 [3,425-3,505] | 3,452 [3,425-3,505] |
| + variant: the partial passes on arrival, only the full store is held | 3,045 [2,975-3,189] | 3,641 [3,500-3,743] |

In timed slots on different bases, the pair #9830 + #9855 measured Holter cold
+8.5% and #9855 alone +7.0%, which also puts the gate's own increment near 3%.
On the grid/annotation fixture all arms were within a few tens of ms.

**Why no variant works:**
- On Holter the partial (spatial-ready) store arrives inside the tail, during
  the drain (spatial-ready ~2,870-3,100 ms; stream complete ~2,760-2,840 ms, traced).
- Publishing it there displaces about 120 ms of drain and finalize. The renderer
  gets ~30 ms of work done in the [partial, full] window when the partial passes,
  against ~150 ms when it is held.
- The gate's gain came from keeping that publication out of the tail, but the
  hierarchy panel draws its first rows from that same store. Passing it gives
  the gain back, and the held full store then commits after the tail. That
  variant was 36 ms slower than main.

**What the partial publication costs.** Sourcemapped CPU profiles of that window
show ~240 ms of main-thread time per run:
- ~76 ms hydrates the arriving full store, on arrival in every arm, held or not;
- the partial publication's own ~60 ms is mostly the hierarchy panel itself: the
  React commit ~25 ms, the virtualised tree ~12 ms, the product tree ~2 ms,
  DOM attributes ~4 ms.

So publishing only what the panel needs would still render the panel inside the
tail and save at most ~15-20 ms.

**Lesson:**
- Measure the variant before building it. The trace settled the design question
  in one untimed run.
- A gate can only win back main-thread time it keeps out of the tail. When the
  data the user sees first is the very publication that costs the time, the
  trade cannot be removed by reshaping the gate.
- The hydration of the arriving full store (~76 ms inside Holter's tail) is
  the remaining candidate; it belongs to the cold-finalize lane.

## Fast-path pool hold after the pick (follow-up to #9900, not opened)

**Not pursued: posting the small-file fast path's geometry run in the task after
the pick, so its worker pool does not overlap the pick task's interface reset.
The expected gain (~45 ms on FZK cold, about 9%) is about a quarter of what an
n=20 sample can resolve on Pop, so no PR was opened.** Branch
`perf/fast-path-hold-pool` (5d9c4f2ad4 on #9900 0b9c02685d) keeps the change and
its test (which fails with the change reverted).

Timed unit on Pop, 13 Nov 2026 16:07-16:31Z, harness f7fb7486bd: an A/A of
main-with-#9900 (bf5a8079c6, with #10012's settled hook) against itself, n=20 a
side, interleaved. The A/B against the hold was planned for the same unit but
skipped, because the unit's 29-minute cap left 466 s (< 600 s needed).

| fixture | lane | A/A median (ms) | A/A delta | own floor | 2x floor |
|---|---|---:|---:|---:|---:|
| FZK | cold | 498 | -3.5% | 17.9% | 35.8% (~178 ms) |
| FZK | warm1 | 459 | -5.6% | 21.4% | 42.8% |
| FZK | warm | 498 | +4.6% | 22.3% | 44.6% |
| duplex | cold | 608 | +1.6% | 21.7% | 43.4% |
| Office_A | cold | 636 | -4.1% | 22.4% | 44.8% |

Per-element output matched in every cell (40 samples each). One FZK base sample
and one Office_A sample per side overlapped a host watchdog pass. All 200
samples ran thermally throttled (package 100 C).

**Lesson:** at FZK's scale, Pop's n=20 floor is about 18%, so a change worth
less than ~180 ms on a 0.5 s load cannot be accepted by a timed A/B. Size the
expected gain against the A/A floor before spending a slot, and give a unit's
cap room for every arm it plans to run.

## LandXML terrain in pieces

A LandXML surface is drawn in pieces, and every piece read all points of the surface again. On the direct path the whole geometry was also built twice, once only to measure it. Each surface now has one index of its points for all its pieces, and the direct path measures while it builds.

**Keep:** the two passes when a file is read as a stream. They limit the memory, and joining them would hold the whole surface at once.

**Lesson:** of two points with one id, the last gives the position, and both stay in the list of corners in file order. An index has to keep all places of an id, not only the last one.

## Rejected: extras WASM compiled for speed

The lazy bundle for exports, clash and 2D tools is compiled for size. Compiling its engine crates for speed made the download about a fifth larger, and clash detection became slower, not faster. Also compiling the clash crate for speed only brought clash back to where it was. Exports gained too little on a small model to pay for that. The output was the same in all variants. Larger models were not measured.

## Camera-fit bounds folded as streamed meshes commit (#9948, closed)

**Rejected: no gain.** The stream-end camera refit scanned every streamed vertex
in one task (~40-66 ms of main-thread time on Holter and BWK in traced cold
loads). #9948 folded each commit's meshes into the robust-fit accumulator as they
arrived, so the refit only sorted and trimmed. The corpus refit was identical,
and per-element output matched in every timed sample. The work moved, but it
moved inside the streaming window, where Pop's main thread is already saturated
from ~1.75 s to interactive. The total main-thread work did not shrink, so
interactive did not move.

Capped timed unit (SLOT-RULES "Capped timing"), Pop, 14 Nov 2026 03:5x-04:36
CET, harness #10138 dcbb5ee797, one exclusive admission. Interleaved n=10 per side,
browser-cold, CPU trace on, every sample inside its cap window, none flagged.
Base main@65083544b0; branch 811cf0aeac (main merged). An A/A of main against
itself ran in the same admission.

| fixture | metric | base | branch | gain | own floor | same-admission A/A floor | verdict |
|---|---|---:|---:|---:|---:|---:|---|
| Holter | interactive ms | 3,336 | 3,344 | -0.3% | 2.4% | 2.6% | n.s. |
| BWK | interactive ms | 3,267 | 3,255 | +0.4% | 2.9% | 3.7% | n.s. |
| Holter | CPU total ms | 19,647 | 19,610 | +0.2% | 1.1% | | n.s. |
| BWK | CPU total ms | 17,981 | 17,833 | +0.8% | 1.9% | | n.s. |

**Lesson:** on a saturated main thread, moving work from the tail into the
streaming window is not a saving. Only work removed from the main thread
altogether moves interactive: for example, the pool's batch deserialization
(#10175) and the main-thread merge and quantize (#10164).

## Workers encode streamed meshes' GPU vertex records (M2, #10164, closed)

**Rejected: slower.** The geometry workers encoded each streamed mesh's 12-byte
quantized vertex records in JavaScript, and the main thread concatenated them
into fragments instead of merging, quantizing and running the collapse check
itself. A frame was shared through a SharedArrayBuffer cell. Records covered
97.3% of Holter's meshes, 93.6% of BWK's, 92.3% of skolebygg's and 76.8% of
advanced_model's. Identity was exact: per-element output IDENTICAL, corpus
batch counts equal to the full rebuild, and renderer suite 2,795/0.

The main-thread side worked: `scene.finalize` CPU on Holter fell from 589 to
222 ms. But the workers paid more than the main thread saved. Worker CPU rose
1.57 s on Holter (+14%) and 1.25 s on BWK, and the geometry pool is on the
critical path (stage share ~58%). So interactive got later.

Capped timed unit, Pop, 14 Nov 2026 04:36-05:02 CET, harness #10138 dcbb5ee797,
one exclusive admission. Interleaved n=10 per side, browser-cold, CPU trace on,
every sample inside its cap window, none flagged. Base main@65083544b0, branch
4021111b8d. A/A of main in the same admission.

| fixture | metric | base | branch | gain | own floor | same-admission A/A floor | wall verdict | CPU total |
|---|---|---:|---:|---:|---:|---:|---|---|
| Holter | interactive ms | 3,393 | 3,573 | -5.3% | 2.8% | 1.7% | n.s. (2x floor 5.6%) | -16.8%, regression |
| BWK | interactive ms | 3,272 | 3,392 | -3.7% | 2.1% | 3.5% | n.s. (4.2%) | -15.5%, regression |
| advanced_model | interactive ms | 1,391 | 1,443 | -3.7% | 4.3% | 4.6% | n.s. (8.7%) | -11.7%, regression |

**Lesson:** moving main-thread work into the workers only pays when the workers
have slack. In browser cold loads they do not: the geometry pool runs until
~2.5 s on Holter, on the critical path. A worker-side encoding has to be cheaper
than the main-thread work it replaces, for example written in Rust inside the
meshing pass instead of as a second JavaScript pass over every vertex. Removing
work outright (#10175, batch deserialization) is the better lever.

## Flat-batch metadata in typed columns (#10199, on #10175; closed untimed)

**Rejected before a timed slot: the main thread did more work, not less.** The
follow-up to #10175 sent each mesh's usual metadata (colour, origin, local bounds,
transform, ids, hash, box, volume) as slots in typed columns and rebuilt
identical objects on the main thread. Keys, key order and values were the same;
the browser identity check was IDENTICAL on all 7 corpus fixtures. It looked like
the best ratio of main-thread ms removed per worker ms added (synthetic
microbenchmark: 76 -> 45 ms).

Untimed traces on Pop (sourcemapped, cold, 3 each; r0 ran under load 6-10, so the
medians of r1/r2 are compared against #10175's traces at the same load):

| ms, median of r1/r2 | Holter #10175 | Holter + columns | BWK #10175 | BWK + columns |
|---|---:|---:|---:|---:|
| `geometry-parallel.ts` self (pool `onmessage`) | 168 | 240 | 97 | 139 |
| pool `onmessage` inclusive | 241 | 317 | 186 | 223 |
| `scene-precision.ts` self | | +15 | | +25 |
| rebuild (`flat-batch-meta.ts`) self | | 8-58 | | 5 |

The rebuilt objects get their vertex fields as `undefined` first and typed
arrays later, and their shape differs from the deserialized objects. Both the
rebuild and every later property access in the renderer (`topologySafeBatchOrigin`,
`preserves`) got slower, and the column decode did not win back the
deserialization it saved. Slot 90 was withdrawn before submission.

**Lesson:** a synthetic benchmark that measures only receive cost misses what the
rebuilt objects cost the consumers. On V8, structured-clone deserialization
produces objects the renderer's hot paths already handle well; a JS rebuild has
to match their shape (one literal with every field set) before it can save
anything. Measure the consumers in a real trace before trusting a receive-side
microbenchmark.

### Lazy hydration indexes and CSR target reads (#8450, #9467)

Defer StringTable lookup-map construction until lookup or interning is needed,
keep only two full-key maps while building relationship CSR, and read target
columns directly instead of materializing Edge objects. Hydrated string indices,
first-occurrence lookup, relationship ordering and shadowed-edge semantics stay
unchanged. Credit to @ionuting for the original report and profiling.

Verdict: the exclusive cold browser comparison on the public FZK, Holter and
O-S1 models found no end-to-end gain or regression beyond the measured noise
floor. Paired A/A calibration passed first under the same bounded CPU-cap
conditions, then complete interleaved base/branch units passed the original
noise, output-identity, GPU-health and process-retirement gates. Limits were
restored and verified between every short unit. The earlier uncapped/noisy and
thermally refused attempts remain unqualified; their successful subsets were
not promoted into a verdict.

The remaining million-rooted-element acceptance case is now qualified separately.
The original reporter's unchanged generator was recovered and its plain and
property-heavy fixture hashes matched the originals. Fresh A/A calibration and
interleaved A/B on the original measured base and implementation passed the
unchanged noise gate in the same post-reboot power regime. Every timed row
matched the complete source-bound hydrated store: entity/string columns, CSR
ordering and shadowed relationships, hierarchy, lazy property-owner references,
and representative decoded property values. All bounded CPU-cap windows were
restored and verified; failed or cancelled earlier attempts contributed no rows.

Verdict for those metadata-only fixtures: spatial and metadata readiness improve
in both cases, and observed metadata-plus-render readiness improves in the
property-heavy case. Other whole-load metrics remain within noise, so this does
not extend the earlier neutral real-model result into a universal speedup claim.
The generated cases contain no geometry and make no first-paint claim. The fresh
power regime was calibrated independently; earlier power-regime timings were
neither pooled nor used as the baseline. This closes the residual acceptance
scope of #8450 without changing the implementation already merged in #9467.

Lesson: removing eager indexing work need not move whole-load readiness when
other metadata and renderer stages dominate. Keep the mechanism claim separate
from a speedup claim, and qualify browser hydration with complete worker-pool
loads and reconstructed output, rather than a native kernel microbenchmark.

## Streaming entity scan while the file arrives (spike, branch spike/streaming-scan; no PR, not built)

**Rejected at the spike: the entity index arrives much earlier, but only about a third of the gain reaches interactive. The build bar was not met.**

The spike ran behind a flag, `?streamScan=a|ab` (one build; the flag picks the arm), on plain .ifc files of 16 MiB and up.

- **(a) early start.** At the pick, compute the source fingerprint from Blob slices and spawn the geometry pool, which the load adopts. Read and scan are unchanged.
- **(b) streaming scan, on top of (a).**
  - A reader worker streams the File into a SharedArrayBuffer and publishes a byte watermark.
  - The pool scans fixed 8 MiB ranges as their bytes land. Only each slice is copied into wasm, and its offsets are corrected in JS.
  - A slice that ends before its handoff record is rescanned after the read.
  - The load adopts the finished shards and skips its own shard scan.

Files under 16 MiB were untouched, including #9900's small-file fast path (< 10 MiB).

The stitched entity index was bit-identical in all arms, with 0 rescans in every sample. FNV digest over ids, starts and lengths:

- Holter: e264d53f, 2,807,815 entities
- BWK: 42b35c10, 4,411,807 entities

Method: capped timing on Pop, in one shared drain admission (slots 97-parser-bundle-a/-aa/-ab, 2026-11-14 13:18-13:31 CET), with three units:

1. off vs a
2. off vs off: the A/A, so the floor comes from the same admission
3. off vs ab

Each unit covered Holter and BWK browser-cold, 8 rounds per side. All 96 samples were inside the cap window and none was flagged. The harness was main + quiet-cpu-time (#10138). The build bar was fixed before the run: entity index at least ~300 ms earlier AND Holter interactive at least ~230 ms earlier.

Paired medians, branch vs off. A/A floor = median |paired delta| from the off-vs-off unit; 2x the floor is the significance bar.

| cell | A/A floor | (a) early start | (b) streaming scan |
|---|---:|---:|---:|
| Holter index-ready | 1.8% | 576 -> 559 ms (-15, n.s.) | 576 -> 340 ms (-233, -40%, gain) |
| Holter interactive | 2.6% | 3,343 -> 3,319 ms (-14, n.s.) | 3,412 -> 3,322 ms (-77, -2.2%, n.s.) |
| BWK index-ready | 8.3% | 872 -> 862 ms (-17, n.s.) | 949 -> 546 ms (-412, -43%, gain) |
| BWK interactive | 3.9% | 3,277 -> 3,292 ms (-9, n.s.) | 3,350 -> 3,169 ms (-187, -5.6%, n.s.: 2x floor 7.7%) |

Where (b)'s gain goes. Side medians, off -> ab, in ms from the pick:

| milestone | Holter | BWK |
|---|---:|---:|
| entity index | 576 -> 340 (-236) | 949 -> 546 (-403) |
| prepass styles | 759 -> 677 (-82) | 1,161 -> 999 (-162) |
| first batch | 911 -> 880 (-31) | 1,332 -> 1,280 (-52) |
| prepass complete | 1,622 -> 1,458 (-164) | 1,908 -> 1,602 (-306) |
| parser complete | 3,140 -> 3,021 (-119) | 3,227 -> 3,049 (-178) |

Between the index and the prepass styles the gap grows by about 150 ms on Holter and 240 ms on BWK, so a stage after the index absorbs most of the gain. This is not attributed: no trace was taken. The most likely candidate is the per-worker full-source install (`setSourceBytes`, 90-200 ms per worker), which moved from inside the shard scan to after the read.

(a) alone had no measurable effect on any cell: worker spawn and the fingerprint were not on the critical path.

**Lesson:** an earlier entity index does not shorten a cold load by itself. The stages after it (source install, prepass styles, first batch) have their own bounds. Before streaming the read again:

1. Attribute the index-to-styles gap in a trace.
2. Remove what fills it, for example with an incremental wasm source install.
3. Re-measure.

The spike's read-overlap pieces are kept on branch spike/streaming-scan: reader worker + watermark, slice scan with offset correction, and pool adoption.

## Size optimization for the main WASM engine's export crate (#10707)

The structural carriers exceeded the engine bundle ceiling even after the two
STEP writers shared their conversion prepass. Compiling only the export crate
for size recovers the space with byte-identical STEP and GLB output on the
ArchiCAD FZK-Haus sample. STEP conversion trades some throughput for the
smaller bundle. GLB export timing was comparable and native builds retain
their existing optimization level.

## Collaboration rooms: many saved updates (#15274)

A room was loaded from S3 one update per request, and updates were merged with one `Y.mergeUpdates` call whose time grows with the square of their number. Loads now share a small number of requests, and merges go in groups of 64.

**Lesson:** keep the order snapshot, log listing, log entries. Listing first loses an update that arrives before the snapshot is read, because the close of the room then deletes it.

**Rejected:** reading the snapshot again when a listed entry is gone, because another server compacted the room meanwhile. Taking only the new snapshot loses what that server never saw, and taking both mixes a deleted room with its successor. A load skips such an entry, as before; a correct answer needs a mark that says which log a snapshot holds.

**Rejected:** retries for throttled requests. A second listing during a compaction sees updates that came after the merge and deletes them, and a failed load kept its requests open. The AWS SDK retries single requests already. Writing the audit log in batches is not worth its failure handling: it only helps with file sync on and hundreds of entries at once.

## iOverlay 9 upgrade (#10834)

The paired native probe found no phase change beyond the existing timing
thresholds on FZK-Haus, ISSUE_129 and Holter. Mesh, vertex and triangle counts
matched in every round. The export audit records the mesh payload changes
that came with the upgrade.

Use one integer grid for the precursor and correction steps of mixed planar
openings. Independent grids created slivers on the ISSUE_129 slab and sent
it through a full opening retry. Keep the shared-grid witness and verify
topology before refreshing export goldens. The precise probe and matching
physical CPU affinity made the short phases measurable. An isolated FZK-Haus
timing spike still invalidated the first comparison. Retain that run and
qualify a separate quiet window against the same thresholds.

The upgrade exceeded the main WASM engine's size ceiling. Compiling only the
embedded JPEG decoder for size in that bundle cleared the ceiling and kept
the embedded texture output byte-identical. The stricter size setting slowed
the larger texture decode beyond the accepted limit. Use an identical-engine
control before comparing cold texture loads. Batching independent fresh loads
made the short decode cases repeatable without warming the decoder.

## IDS rules without an entity type (#15276)

A rule that selects by property, material, classification or part-of checked every entity of the file, geometry records included. Relationships and property maps now give a set that holds every possible match, and the check itself still decides.

**Lesson:** three things make a tempting shortcut wrong. The reader accepts property sets at the sixth attribute of any record, so the set must include them. The order of the full search is part of the report. And an entity that is left out can hide an error: a pattern the checker refuses, or a property lookup that throws, so those rules are narrowed by entity type only. Do not build these sets for a rule that names an entity type: its own list is short, and reading every record costs more than checking the few entities, many times more on compressed bytes.

## Shared STEP attribute masks (#11664)

The mutation-log writer uses enum, string and schema-specific REAL masks to
serialize named edits. Most entity types share a mask layout. Referencing a
static layout per type reduced the engine WASM below its existing allowance
with the same release profile. Interleaved FZK-Haus IFC4 STEP exports retained
baseline throughput and produced byte-identical output.

## Generated IFC entity cloning and debug formatting

The public `IfcType` enum has unit variants for known entities and an owned
keyword for an unknown entity. The release WASM contained several copies of
the derived clone's large dispatch table. A temporary fieldless enum lets
LLVM copy the known tag directly. The unknown branch clones its owned keyword.
Debug formatting reuses the existing EXPRESS name lookup and retains the
tuple formatter for unknown keywords.

The pinned full-engine build shrank enough for the capped section exporter
in #11604 to fit the existing size allowance. Both engines passed the public
WASM contract suite. The capped build reproduced the viewer meshes, placements
and audited STEP sections. Applying size optimization to the entire bindings
crate increased the full engine size.

## BCF archives: one pass over the listing (#15272)

Reading an archive walked the whole listing again for every topic, and every automatic save encoded all snapshots again. The viewpoint files of all topics are now collected in one pass, and the encoded text of an image is kept as long as the image, checked by its length and two checksums.

**Rejected:** yielding to the event loop during the read. The longest pause did not get shorter, because one large archive entry is one step. A second copy of the project format that skips the check on read-back was also dropped: it saved little and could keep a damaged project.

## Authored IFC finish in glTF (#12436)

The exporters opt into the native finish join when they read IFC bytes.
Paired worker-pool probes of AC20-FZK-Haus preserved the ordered mesh payload
fingerprint and showed no measurable change in default-load time. Resolving
finish data at export keeps that work out of the ordinary native load.

## Filter option lists after an edit (#15259)

Every edit made the search filter read all elements again for its name and value lists. One scan now counts how many elements give each name and value, and an edit is counted off and on for its own element (`filter-schema-counts.ts`). Counts are the size of the lists; keeping every element's reads was as fast and held many times the memory. Edits that other elements can show, full lists and equal-sorting names go to the scan. So does a view with a reader of its own, and an on-demand map changed in place starts new counts: its keys and targets are hashed at every opening.

**Rejected:** reading unedited elements from the file instead of through the edit view. Once the records are kept (#15357) both cost the same. **Also rejected:** one shared pass for names and values, for a small gain.

## One boolean cut per group of identical voided hosts (#11865)

**Default on (`IFC_LITE_CUT_CACHE=off` disables it).** Repeated voided
elements (perforated plates, windowed wall panels) used to run the same
boolean once per copy. A native pre-pass groups at least three hosts whose
bodies and ordered openings are structurally identical, with every opening
placed directly relative to its host. The lowest id in each group supplies
the cut after its own job completes. Copies reuse a successful cut under a
rigid move. After a partial result or fallback, copies cut afresh and preserve each
host's diagnostics. A successful cut that consumes the host can be reused.

The cache has no worker-to-worker wait. Within a geometry chunk, the
representative runs before that group's copies. Independent jobs and groups
can run concurrently, and the output retains the scheduler's delivery order.
A copy that arrives in a chunk before its representative takes the fresh
path. The grouping key preserves the openings' cut order, because it can
affect the resulting mesh. FZK-Haus and ISSUE_129 have no groups of three
or more and retain byte-identical output with the cache on and off. Holter
has reusable groups and retains its topology and counts, with rounding
differences in a subset of copies. The native default-worker comparison
reduced geometry time for synthetic plates in both one-group and
multi-group models. Mesh and triangle counts matched, representatives were
byte-identical, and triangulation and floating-point positions could
differ for copies.

Structural members get no key, because their body reads the member's
`Thickness` and `Axis`. A copy whose output reaches one entity through two
occurrence chains is not moved, because one id pairing cannot tell its two
look-alike entities apart.

## IFC2X3 placement pass holds its DATA section once (#9209 follow-up)

The #9209 pass held an IFC2X3 output's whole DATA section in `Body`, built a record table of all of it before knowing whether any placement or styled item needed adapting, then copied the held bytes into the writer. For an output the pass does not change, that roughly doubled peak memory.

`schema_ifc2x3_users` now reads who names each placement, and which styles each styled item names, from the held chunks at finish, a chunk at a time. The record table is built only when there is work. For an IFC2X3 output, `Body` holds the section in 64 MiB chunks. Each chunk is cut right after the last record the scanner read before any malformed one. When nothing is deferred or pruned and the pass has no work, the chunks are written out one at a time. A deferred pass, a held rewrite, or a prune joins the chunks and runs as before. A section with a malformed record, a record longer than a chunk, or a run the scanner reads no record in is held whole from there on. Nothing written to `Body` carries a HEADER, so every chunk, the first included, is read from byte 0. The conversion checks report whether any deferred pass may rewrite the section, each through the guard its own finish uses.

Peak memory dropped on every IFC2X3 output measured, each one the pass leaves alone, with byte-identical output (figures in the PR). A section with placement work is scanned twice more by `users` before the table is built.

**Lesson:** a pass that may change nothing should find that out in a streaming read before it builds a whole-file index. A buffer that is held and then copied counts twice: hold it in pieces you can let go of. Chunk scans equal the whole-file scan only if each chunk starts where the whole scan stands: `EntityScanner::new` skips to past a `DATA` marker in its header window and re-hunts after a truncated record, so text with no HEADER needs `new_at(.., 0)` and a cut must come before the first malformed record. A `DATA(...)` record in a header-less section once hid every record before it from the pass. A rewrite added to the pass later (styled items, #10879) must be added to its work check too.

### Worldwide context import (#13091, implementation batch)

Performance verdict: unmeasured, with no IFC throughput or neutrality claim.
CityJSON/CityGML/height-grid decode lives in a feature-gated Rust module and adds
to the full WASM artifact; metadata property-table decode has a separate tiny
WASM boundary for standalone tiles users. Extruded massing has one roof range and
one wall range per building, and both index the same vertex array. Context admission accounts known buffers
and conservative upload allowances, not worker RSS or derived renderer caches.
End-to-end base/branch IFC worker-pool measurement and fixed-device context limits
remain release gates; native decode timing is not a substitute.

## EXPRESS string width counting (#14268)

The FZK-Haus `validateStepText` comparison kept identical reports after excluding elapsed time. Ten alternating warm runs showed similar timings. The change removes the temporary array used to count code points; the end-to-end measurement does not establish a speedup.

## CSV export of a large model runs in a worker (#15259)

**Measured win for the longest main-thread stop, in Node with the real worker script; no browser run.** The export is one synchronous wasm call, so the page stood still for all of it. It now runs in a worker that is ended after the job (`apps/viewer/src/lib/export/csv.ts`). A first export takes about as long as before. A repeated one takes longer: every new worker starts its engine and runs it unoptimised at first, while the main thread kept its warm engine and the wasm memory.

**Lesson:** the worker gets a copy of an `ArrayBuffer` source, never the source. `materialize()` can return the buffer the loaded model reads from, and the fallback on the main thread needs the bytes again. The copy costs a few milliseconds. A `SharedArrayBuffer` source is not copied: posting it takes nothing away from the page, and both sides only read it. Let the worker decode the text: the page takes over a finished string faster than it decodes the bytes. Small files stay on the main thread, because the engine start costs more than their export.

## GLB export in the viewer

**Measured improvement in main-thread responsiveness, with higher total time and CPU use.** In Node, running the real WASM writers in a one-shot worker shortened the longest pause for both STEP re-meshing and assembly from resident meshes. The full GLB bytes matched in both paths. Starting a fresh engine each time makes repeated exports more expensive. Small jobs stay local.

The mesh writer reads only part of each record. Copying the selected views into a single transferable buffer was cheaper on the large mesh case than posting every mesh with all its backing storage and appearance data. Transferring the originals would detach live geometry and break a retry. Selection, edited STEP serialization and geometry readback still run on the page. Browser timing remains unverified.

## Elements chart of an edited model (#15259)

**Measured win on loaded models, CPU time of the dataset, no browser run.** With one pending edit, the Elements dataset asked for the attribute names of a class once per element and built the containment maps of the whole change list once per element. Both answers are the same for every row of one synchronous scan, so the scan now keeps the names per class and makes one storey resolver per model.

**Lesson:** look at the edited path apart from the untouched one. One edit switches a whole scan to readers that were written for a single element. Keep such a cache inside the scan: the chunked field scan yields between rows, so it still looks the names up each time.

## Crossings of cut lines on one triangle skip pairs that lie apart (#14931)

`split_crossings` compared every pair of cut lines on a triangle. A cutter with 24,576 arc segments puts 12,289 of them on one host triangle: 75,503,616 pairs, and only then did the budget (#1109) run out, in the step after it. From 65 cut lines on, the loop now takes its pairs from the same box tree as that step (`mixed_broadphase.rs`): 12,288 pairs. The boxes compare the two projected axes only, because a point welded onto the plane may lie a little off it.

A check of the budget inside the loop does not help here: the loop of this cut spends none of it. Pieces of one straight line do spend it, one exact check per pair (31,653 checks before, 1,028 after, for a side in 100 pieces). A cut that was refused for those checks alone can now be accepted.

**Open:** finding the triangle pairs is now the largest part of this refusal. It grows with the number of segments and spends no budget.

## One write to the viewer store enumerated 1,700 keys

The viewer state has over 1,700 own keys, about 1,090 of them actions. V8 cannot keep that many as fast properties (the limit is 1,020 per object), so the state is a dictionary, and zustand's `Object.assign({}, state, patch)` collects and sorts its keys on every write. That was about three quarters of the copy. Copying by a remembered key list (`apps/viewer/src/store/state-copy.ts`) removes it and commits the same plain object.

**Rejected:** actions on a prototype. The gain is the same, but about 18 places in the viewer spread the whole state and some call an action on the copy, which type checks and then fails at run time. A `Proxy` that hides the split makes a write cheaper still, but every read of the state and every spread dearer.

**Open:** with the whole layout mounted, most of what is left of one write is its subscribers' selectors, not the copy.

## Model inspector updates during multi-selection (#15259)

The Model inspector subscribed to the entire viewer store. Moving the pointer or setting an absolute camera rotation made it resolve every selected element and render the list again. Subscribing to selection, models, mutation views and their revision removed that work in the mounted panel. Live orbit already uses callbacks outside the store. A click that replaces the selection still has to render the new inspector.

Keep the permission check live. A readable, editable selection belongs to a single model, so the selector can check that model once on each notification. A role or write lock can change without replacing the model or selected IDs. Measure notifications separately from commits to distinguish those checks from rebuilding the list.

## Plan handles on a selected element (#15259)

**Measured win on first entry to edit mode.** Checking whether the selection
fills an opening built the entire source inverse, including geometry and
properties. Scan only the requested relationship class for fills, voids and
wall joins. The compact index can skip unrelated source bytes directly from
its type column. Keep every record of a matching ID in scan order because
point lookups lose earlier duplicates. Reuse the existing live override and
creation checks, and keep the complete scan when retypes can bring other
classes into the result. Ownership checks still need every class that can hold
the record (see the next section). Measure with a fresh store and a selection
because reopening hides this cost.

## First move of an element (#15459)

**Measured win, not the whole cost.** Copy-on-write placements (#15403) ask who
else uses the placement, its axis, point and directions. The first question built
the inverse of the whole file. The schema already says which classes can name such
a record, so property, quantity, face and material records are never read. Classes
missing from the schema tables are still read, which keeps vendor records safe.
Only placement records are narrowed: a check on any other shared record, such as a
wall axis on resize, still reads the whole file once per model.

**Lesson:** the viewer keeps sources from 32 MiB in compressed blocks, and there
the number of block inflations counts, not only the bytes read. One scan per target
class read few records but inflated the file three times, because the block cache is
smaller than the file. One scan for the whole placement chain inflates it once.

**Rejected:** reusing one ref array and replacing the per-record `Set` in the scan.
Repeated runs showed no gain.

**Open:** placements stand all over a file, so nearly every block is still inflated
once. Going lower needs the placement references kept from the parse.

## Refused opening unions no longer spend the exact cuts' budget (#14136)

The coaxial opening union (#1815) tries to merge overlapping openings and leaves a refused cluster to the exact cuts. Both run on one per-element exact-work budget. The sloped-surface fix (#7607) made each boolean count more exact work, so on a voided slab part the refused unions alone could reach the cap. Every later cut then tripped and became a #635 box: fast, and wrong. Refused work is now returned to the element, at most one allowance per element.

This does not make the pass cheaper. On the reduced file from #14136 the union pass costs about 60 times the rest of the load, in `plane_weld` work that no budget counts, and that is unchanged. 269 cuts still fail there on the incidence-traversal guard, which is not refunded. With only that guard lifted (and the union off) one cut fails, but the load goes from 28 G to 439 G instructions.

Models whose elements stay under the cap keep byte-identical output. An element that used to trip costs more, because its openings are really cut: compare it with the cost of a correct cut, not with the tripped run.

Follow-up: the union pass now estimates its alignment work (operands x triangles) and skips a cluster above 2^21. A first limit of 2^18 was too low: eight synthetic slabs lost a merge that works, and seven of them were no longer closed. The largest needs 2.04 million. The figures below were measured with 2^18. On the reduced file one call aligned 3133 prisms with 37,636 triangles and was then discarded. Skipping it takes the load from 1312 G to 27 G instructions, with the same 269 failed cuts. Footprint snapping took most of what the pass still cost: it compared every vertex with every earlier contour. It now skips contours out of reach, which changes no coordinate, and the load is at 22 G (20.6 G with the pass off). The largest fuse any local model keeps needs about 2,400, and all 164 local models stay byte-identical. A refused cluster also no longer leaves its own failure on record, so failure counts can drop without a geometry change.

**Lesson:** a speculative pass that promises to be "never worse than exact" must not draw on the budget of the path it falls back to. A drop in geometry time that comes with `OperandTooLarge` failures is lost work, not a win.

## GLB/glTF unused scan phases and bulk binary encoding

The bounded single-GLB and multi-buffer glTF assemblers previously drove the
streaming processor with space/zone property resolution and presentation-layer
assignment enabled, even though glTF/GLB export never reads either field.
Streamed passes now disable unused properties and presentation layers on all
targets while keeping default chunking unchanged so cut-cache representative
eligibility across chunk boundaries remains identical.

Across the bounded, in-memory, from-meshes, and multi-buffer assemblers, binary
attribute writing now uses bulk slice copies and stack-batched `bytemuck` writes
instead of per-scalar byte loops and per-vertex `Vec::extend_from_slice` calls,
skips copying triangle indices through `YUpScratch` (a proper rotation leaves
indices unchanged), skips normal and index conversion during multi-buffer
first-pass bounds collection, hoists the model-wide instancing conjugation basis
out of per-occurrence loops, replaces per-node `serde_json::Value` maps with
typed `NodeExtras` and `AssetExtras` structs using interned `Arc<str>` fields,
and pre-sizes node lists and the JSON serialization buffer. Output bytes are unchanged across both default and `parquet-bos` modes. Five
interleaved rounds on PC WSL measured faster bounded and multi-buffer exports
across `AC20`, `Holter`, and `O-S1`, with a small overhead on tiny `AC20`
in-memory export.
