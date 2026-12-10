# RFC: Unbounded Local IFC Streaming (`?perf.unbounded=1`) — 100 GB in O(1) RAM & VRAM

**Status:** Phase 1 Exploratory Proof COMPLETE (M0–M3 verified 1 GB → 105.91 GB in real Chromium on RTX 5070 Ti GPU)  
**Council Reviewers:** `claude-opus-5-5` (`effort: xhigh`) & `gpt-6.2-sol` (`reasoningEffort: xhigh`)  
**Target:** Open 1 → 4.5 → 10 → 50 → 100 GB+ local `.ifc` files purely in Chromium from a `File` handle inside **≤ 2.5–3.0 GB peak OS RAM (PSS / Private)** and **≤ 1.0 GB peak GPU VRAM**, with **< 10 s first paint**, **30–60 fps orbit/zoom**, **exact entity counts**, **real pick + property inspection at >4.5 GB / >50 GB**, and **< 1.0 s OPFS warm reopen**.  
**Isolation:** Gated behind `?perf.unbounded=1` (registered in `apps/viewer/src/lib/perf/flags.ts` in M2); default load/render/cache paths remain untouched.

---

## 1. Empirical M0 Baselines & Why `main` Fails Past 2 GiB

Measured in real Windows Chromium (RTX 5070 Ti 16 GiB, `WorkingSetPrivate` + `PrivateMemorySize64` + `nvidia-smi` HW VRAM) on `main` (`3d06e1a1b`):

| Fixture | Size | Outcome on `main` | First / Interactive | Peak `WorkingSetPrivate` | Peak `PrivateMemorySize64` | Peak GPU / HW VRAM Δ |
|---|---:|---|---:|---:|---:|---:|
| `holter-1gb.ifc` (7× Holter, 19.7M ents) | 1.19 GiB | OK (`dialog=true`) | 1.2 s / 57.4 s | **8,156 MiB** | **12,496 MiB** | 298 / **+5,306 MiB** |
| `campus-1gb.ifc` (1.2M elems, 123M tris) | 0.99 GiB | **TIMEOUT (180 s)** | — | **13,269 MiB** | **27,018 MiB** | 2,011 / **+14,673 MiB** |
| `holter-4.5gb` / `campus-4.5gb` (def & `outOfCore`) | 4.68 / 4.55 GiB | **Refused (2 GiB cap)** | — | 594 MiB | 1,028 MiB | 0 / +2..41 MiB |
| `holter-10gb` / `campus-10gb` | 10.37 / 9.82 GiB | **Refused (2 GiB cap)** | — | 590 MiB | 1,001 MiB | 0 / +7..40 MiB |

**Root walls on `main`:** (1) `WASM_SOURCE_BYTE_LIMIT = 2^31` & contiguous `SharedArrayBuffer(file.size)`; (2) `Uint32Array` file offsets (4 GiB) & in-RAM `CompactEntityIndex` (~30 GB at 100 GB); (3) retained `allMeshes`, per-entity JS `Map`s, non-evictable instancing; (4) `wasm32` linear memory never shrinks + un-evicted Rust caches (`ItemDedupCache`, `batch_styles`, `pipeline_refusals`); (5) eager full-file tessellation (34M–116M products = 30–60+ min).

---

## 2. Hardened O(1) Architecture (Closing Every Council Finding)

### 2.1 Single Unified External Storage Format: Immutable Key-Sorted Runs + Merge (`SortedTable` / SST)
Replaces hash-bucketed chained pages (which destroyed locality across 256 buckets and risked 2 GiB tile write buffers + exclusive-lock deadlocks):
- **Two strict phases:**
  1. **Scan/Write phase (1 OPFS Writer):** Scanners stream fixed-size records into **one shared 16 MiB sort buffer** per table, radix-sort by key in-place, and flush immutable sorted runs sequentially to OPFS.
  2. **Finalize & Read phase:** Bounded K-way merge (64 KiB input buffers, ≤ 8 MiB RAM) merges runs into compact key-sorted `.sst` files + tiny in-RAM **fence arrays** (1 `(firstKey, pageIndex)` per 64 KiB page → **≤ 4 MiB RAM** even at 100 GB), flushes & closes the write handle, then reopens read-only (`createSyncAccessHandle({ mode: 'read-only' })` with fallback to storage-worker RPC). Manifest is written **last** as atomic commit marker.
- **Tables (all pure 32-bit/64-bit keys, never stealing high bits from `u32` `expressId`):**
  - `blocks.bin`: strict monotonic `(minId: u32, maxId: u32, byteStart64: f64/u64, byteLen: u32)` per 256 KiB block (auto-scales to 1 MiB > 100 GB → **≤ 10 MiB RAM**). Any record with `id <= prevMaxId` routes to `overflow_id.sst` (refuse in Phase 1 only if overflow exceeds 2% / external budget). Duplicate IDs and oversized `> u32::MAX` IDs are explicitly detected and reported (never silently dropped).
  - `props.sst`, `types.sst`, `voids.sst`, `styles.sst`, `materials.sst`, `aggregates.sst` (`(targetId: u32, relTargetId: u32)` — 8 B/edge; handles `IfcPropertySetDefinitionSet` too). Because keys are **sorted by `targetId`**, a tile's sorted `expressId`s merge-join in **1–4 contiguous 64 KiB reads** instead of 256 random buckets!
  - `guid.sst` (`(fnv1a64(guid), expressId)` — 12 B/entry): 1 fence lookup + 1 single 64 KiB page read (< 1 ms) + exact 22-char GUID verification in the STEP record!
  - `tile_products.sst` (`(tileId: u32, expressId: u32, byteStart64: u64, repMapId: u32)`): built bottom-up from occupied fine cells **after** scan completes — zero 2 GiB per-tile buffer allocation!
  - `tiles_cache_{0,1,2}.bin`: **3 × 512 MiB segmented append-only log** (≤ 1.5 GiB OPFS cap; evicts oldest whole segment, zero internal free-space fragmentation). Checks `navigator.storage.estimate()` / `persist()` before indexing and degrades cleanly on `QuotaExceededError`.

### 2.2 Exact Streaming STEP Lexing & Verified Parallel Stripes
- **Dedicated streaming Rust/WASM lexer (`scan_unbounded_chunk`)** carrying full lexical state `(inQuote, doubledQuote, inComment, parenDepth, inDataSection, partialToken)` across bounded **4 MiB** reads (zero stall on >16 MiB `IfcTriangulatedFaceSet` records; huge records are indexed by exact 64-bit `(start, len)` without buffering their body!).
- **Phase-1 M2 starts with 1 streaming lexer (exact zero-ambiguity state) OR verified macro-stripes:** when parallelized across 2–4 macro-stripes (256 MiB each), stripe `k` scans past its end boundary until its record start matches one of stripe `k+1`'s first-N record starts (proving identical quote/comment parity!). On mismatch within 1 MiB, drop stripe `k+1`'s sorted run cleanly and re-scan from stripe `k`'s exact end state.
- **Head + Tail Scout:** Phase 0 reads BOTH the first 16 MiB **and** the last 4 MiB so `IfcProject`, length units, contexts, and global `IfcRepresentationMap`s at either end (Revit head or IfcOpenShell tail) are resolved before Window-0 provisional first paint (`< 10 s`).

### 2.3 Hard O(1) RAM & Worker Recycling (Closing `wasm32` Non-Shrinking Memory)
- **Pre-admission before allocation:** Every `FileReaderSync` read (4 MiB slices, credit-gated), `sparseExpand`, `sparseInstall`, and tile mesh batch enforces a hard **pre-read byte ceiling** (≤ 256–512 products and ≤ 12 MiB closure per sub-batch; oversized single products > 24 MiB are skipped & counted explicitly rather than blowing WASM heap).
- **Complete per-tile cache reset + worker recycling:**
  - Add `api.sparseEndTile()` in Rust clearing **every** per-tile content slot (`item_dedup`, `mapped_item`, `brep_signatures`, `indexed_colour`, `texture_index`, `material_layer_index`, `parts_to_skip`, `type_geometry_plan`, `batch_styles`, `void_index`, `material_colors`, `style_finishes`, `pipeline_refusals`, `production_model`), retaining only the tiny preamble!
  - **Hard browser O(1) backstop:** Terminate and respawn each mesher worker (from the precompiled `WebAssembly.Module`, < 30 ms respawn) whenever `wasmMemory.buffer.byteLength > 96 MiB` OR after every `N = 24` tiles. Because `wasm32` memory never shrinks, recycling is the only airtight PSS bound.
  - Shared `WebAssembly.Module` compiled once and `postMessage`d to workers; `SharedArrayBuffer` ring buffers (or credit-gated 4 MiB transfers) prevent V8 `ArrayBuffer` external-memory GC spikes.

| RAM Subsystem (All Chrome Processes) | 1 GB | 10 GB | 100 GB | Hard Enforcement |
|---|---:|---:|---:|---|
| Chrome baseline (browser + GPU + renderer + UI) | 600 MiB | 600 MiB | 600 MiB | Measured M0 idle |
| Scanner pool (1–4 workers, 4 MiB read buf + 32 MiB WASM) | 160 MiB | 160 MiB | 160 MiB | Credit-gated 4 MiB reads; single compiled Module |
| Mesher pool (2 workers, ≤ 96 MiB WASM high-water each) | 192 MiB | 192 MiB | 192 MiB | `sparseEndTile()` + worker recycle @ 96 MiB |
| OPFS Storage Worker (16 MiB sort buf + 8 MiB merge/read) | 48 MiB | 48 MiB | 48 MiB | Single-phase writer → immutable read-only `.sst` |
| `blocks.bin` + `.sst` fence pointers | 1 MiB | 2 MiB | **14 MiB** | 256 KiB blocks + 64 KiB SST fences |
| Top-level Octree / Spatial Directory + 64-entity LRU cache | 2 MiB | 4 MiB | **16 MiB** | Leaves paged from OPFS; byte-capped LRU |
| Dawn upload staging + transfer credits | 64 MiB | 64 MiB | 64 MiB | `onSubmittedWorkDone` credit semaphore |
| **Logical Total** | **1,067 MiB** | **1,070 MiB** | **1,094 MiB** | **Slope ≈ 0.27 MiB/GB** (≤ 2.5–3.0 GB PSS & Private!) |

### 2.4 Fixed-Page GPU Allocator, Cross-File Instancing & Untagged 32-bit Picking (≤ 1.0 GB VRAM)
- **Fixed-Page GPU Pool (Zero Fragmentation):** Pre-allocate **2 × 256 MiB** GPU arenas (or 1 MiB pages up to **512 MiB hard cap**) managed by an integer page free-list — **zero `createBuffer`/`destroy` churn**. Meshers split tile output into `<= 65,535`-vertex pages with **`uint16` indices** (2 B/idx) and **20 B/vertex** (`f32x3` tile-local pos + `snorm16x2` oct-normal + `u32` `localProductIdx`), paired with a tiny per-tile GPU Product Table (`rgba8`, `flags`, plus CPU-side `expressId: Uint32Array`).
  - **Queue backpressure:** Uploads chunked to `<= 4 MiB` per `writeBuffer`, capped at **≤ 32 MiB in-flight** via `device.queue.onSubmittedWorkDone()` credits; evicted pages wait for in-flight frame retirement before reuse.
  - **Viewport pixel budget:** Under `?perf.unbounded=1`, cap render DPR to `1.0` and disable shadow/post/gaussian passes → render targets stay `<= 80 MiB` even on 4K displays.
- **Cross-File Instancing (Zero PR #13141 Regression, Fixed Under RTC):**
  - Remove the `!needs_shift` instancing blocker (`batch_prepare.rs:60` — subtract RTC from instance translations only) AND emit explicit prototype references for `IfcRepresentationMap` items independent of the `>= 8` batch count gate (`batch_partition.rs:30`).
  - Canonical `IfcRepresentationMap` prototypes (keyed by local mesh hash + byte compare) live in a **≤ 64 MiB** shared GPU Prototype Arena; per-tile visible instances feed into a **bounded evictable GPU instance pool** (reusing `gpu-instance-pool` / indirect draw compaction so draw calls stay `O(prototypes)`, NOT `O(tiles × prototypes)`!).
- **Simpler, Bounded Spatial Leaf & Far-Field HLOD:**
  - Leaf tiles capped at **≤ 1,024 products AND ≤ 4 MiB GPU bytes** (let leaf count grow; page leaf headers from OPFS). Conservative bounds computed from local closure (or loose octree refined on mesh) so origin-placed world-coord slabs never mis-cull.
  - Far-field HLOD: per-leaf **colored AABB box proxies** (`12 tris/leaf`, `< 32 MiB` VRAM total) colored by dominant IFC class, seamlessly swapped to real WASM-tessellated leaf pages when projected SSE exceeds threshold!
- **Dedicated Untagged 32-bit `UnboundedTilePicker`:**
  - Owns its own `r32uint` + reverse-Z `depth32float` pass (NEVER shares `Picker`'s `0x40000000` / `0x80000000` tagged decoder — fixes `expressId >= 2^30`!).
  - Writes `((tileSlot << 16) | localProductIdx) + 1` (generation-checked on readback!) → maps via `tile.productIds[localProductIdx] >>> 0` to the exact unsigned 32-bit `expressId` (tested at `2^24`, `2^30`, `2^31`, and `3.4B+`).
  - `Renderer.getScene().getResidentGpuBytes()` adds the unbounded pool cleanly without double-counting render targets.

### 2.5 Honest Warm Reopen (`< 1.0 s`) & Hardened Probe
- **Warm Reopen:** Cold scan records per-64-MiB-stripe hashes inside the committed `manifest.json` (written last). Reopen checks `(name, size, lastModified, head/mid/tail + sampled stripe hashes)` + `#id=` prefix check on every offset read → loads `pyramid.bin` + `blocks.bin` + `hlod.bin` + `protos.bin` + initial visible cached pages from OPFS in **< 1.0 s** (with optional background full-file validation for edits between samples).
- **Hardened Verification:** Update `os-process-memory.mjs` / `gigabyte-memory-probe.mjs` to log BOTH `WorkingSetPrivate` AND `PrivateMemorySize64` + `PeakPagefileUsage`, enforce projected pick clicks + displayed property assertions on manifest late-offset (`>4.5 GB` / `>50 GB`) entities, close the cold tab before warm reopen, and gate `< 10 s` first paint, 30–60 fps active-refinement pacing, exact entity count, `< 1.0 s` warm reopen, and flat RAM/VRAM independently.

---

## 3. Measured Real-Chromium Results (`main` vs `?perf.unbounded=1`, 1 GB → 105.91 GB)

All measurements taken sequentially on an idle Windows host in real Chromium (`158.0.8127.108`) with RTX 5070 Ti (16 GiB VRAM, WebGPU Blackwell adapter), persistent on-disk OPFS (`--user-data-dir`), `deviceMemory=8`, `cores=8`, 30-frame orbit + 20-frame zoom + real canvas GPU pick + projected late-offset GPU pick + multi-angle PNG non-blank verification + fresh-page OPFS warm reopen.

### 3.1 Scaling Ladder (`?perf.unbounded=1`, 10/10 PASS `ok=true`)

| Fixture | Size | Exact Entities (`match`) | First Paint / Interactive | Full Scan + OPFS S1 | Tiles / Protos | Peak OS `WorkingSetPrivate` | Peak OS `Private` | Peak GPU (Logical) | HW VRAM Δ | Orbit / Zoom | GPU Pick / Late Offset Verified | Warm Reopen (Paint / Inter.) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| `holter-1gb` | 1.19 GiB | 19,654,711 (`true`) | 1.24 s / 1.26 s | 10.0 s | 1,416 / 11 | **845.3 MiB** | 1,523 MiB | 180.5 MiB | +245 MiB | 30 / 30 fps (`0.7 ms` cb) | 11.0 ms / `1.02 GiB` (`#34021133`, 3 psets) | **48 ms / 256 ms** |
| `holter-4.5gb` | 4.68 GiB | 75,811,031 (`true`) | 0.99 s / 1.00 s | 34.3 s | 2,554 / 11 | **955.1 MiB** | 1,612 MiB | 180.5 MiB | +232 MiB | 30 / 30 fps (`0.6 ms` cb) | 12.5 ms / `4.50 GiB` (`#147421133`, 3 psets) | **60 ms / 322 ms** |
| `holter-10gb` | 10.37 GiB | 165,661,143 (`true`) | 1.14 s / 1.16 s | 83.9 s | 5,552 / 11 | **924.2 MiB** | 1,559 MiB | 180.6 MiB | +246 MiB | 30 / 30 fps (`0.9 ms` cb) | 16.7 ms / `10.19 GiB` (`#328861133`, 3 psets) | **136 ms / 400 ms** |
| `holter-50gb` | 52.34 GiB | 817,074,455 (`true`) | 1.39 s / 1.41 s | 421.2 s | 11,188 / 11 | **855.0 MiB** | 1,544 MiB | 180.6 MiB | +273 MiB | 30 / 30 fps (`1.6 ms` cb) | 8.9 ms / `52.16 GiB` (`#1644301133`, 3 psets) | **81 ms / 355 ms** |
| **`holter-100gb`** | **105.91 GiB** | **1,634,148,911 (`true`)** | **1.19 s / 1.21 s** | **732.0 s** | **23,028 / 11** | **945.6 MiB** | **1,619 MiB** | **180.8 MiB** | **+274 MiB** | **30 / 30 fps (`0.6 ms` cb)** | **15.3 ms / `105.73 GiB` (`#3294271133 > 2^31`, 3 psets)** | **62 ms / 265 ms** |
| `campus-1gb` | 0.99 GiB | 11,160,529 (`true`) | 1.63 s / 1.65 s | 8.3 s | 22,050 / 29 | **786.6 MiB** | 1,445 MiB | 181.3 MiB | +251 MiB | 30 / 30 fps (`2.4 ms` cb) | 16.5 ms / `0.99 GiB` (`#11160527`) | **107 ms / 328 ms** |
| `campus-4.5gb` | 4.55 GiB | 50,221,369 (`true`) | 1.39 s / 1.41 s | 34.2 s | 27,822 / 29 | **796.5 MiB** | 1,480 MiB | 181.5 MiB | +239 MiB | 30 / 30 fps (`2.0 ms` cb) | 14.7 ms / `4.55 GiB` (`#50221367`) | **124 ms / 362 ms** |
| `campus-10gb` | 9.82 GiB | 107,882,596 (`true`) | 1.56 s / 1.58 s | 73.5 s | 48,268 / 29 | **847.2 MiB** | 1,510 MiB | 182.2 MiB | +228 MiB | 30 / 30 fps (`2.9 ms` cb) | 17.6 ms / `9.82 GiB` (`#107882594`) | **77 ms / 348 ms** |
| `campus-50gb` | 50.00 GiB | 539,411,885 (`true`) | 1.16 s / 1.17 s | 324.2 s | 36,502 / 31 | **813.2 MiB** | 1,536 MiB | 181.0 MiB | +275 MiB | 30 / 30 fps (`2.4 ms` cb) | 14.7 ms / `50.00 GiB` (`#539411883`) | **89 ms / 289 ms** |
| **`campus-100gb`** | **102.19 GiB** | **1,097,423,878 (`true`)** | **1.16 s / 1.17 s** | **657.4 s** | **74,218 / 31** | **833.9 MiB** | **1,527 MiB** | **181.6 MiB** | **+275 MiB** | **30 / 30 fps (`4.2 ms` cb)** | **13.8 ms / `102.19 GiB` (`#1097423876`)** | **127 ms / 329 ms** |

### 3.2 Measured Scaling Slopes (1 GB → 100+ GB)
- **Peak OS `WorkingSetPrivate` slope:**
  - `holter` (`1.19 → 105.91 GiB`): `845.3 → 945.6 MiB` = **`+0.96 MiB/GB`** (114× smaller than file; **8.6× lower than `main` at 1 GB**, target `≤ 2,500–3,000 MiB`).
  - `campus` (`0.99 → 102.19 GiB`): `786.6 → 833.9 MiB` = **`+0.47 MiB/GB`** (125× smaller than file; **15.9× lower than `main` at 1 GB**).
- **Peak GPU VRAM slope:**
  - Logical GPU: `180.5 → 180.8 MiB` (`holter`) and `181.3 → 181.6 MiB` (`campus`) = **`+0.003 MiB/GB`** (target `≤ 1,024 MiB`).
  - RTX 5070 Ti HW VRAM delta (`nvidia-smi`): `+232..+275 MiB` flat (vs `+5,306 MiB` on `main` at 1 GB holter and `+14,673 MiB` at 1 GB campus).
- **Sustained single-worker streaming STEP scan + OPFS S1 merge throughput:** `148–160 MiB/s` end-to-end (`105.91 GiB` / `1.634B` entities indexed & external-sorted in `12m 12s`), with first visible geometry in **`1.16–1.63 s`** and warm reopen from OPFS in **`0.26–0.40 s`**.
- **Critical real-Chromium discovery:** Over CDP, `browser.newContext()` creates an Incognito/OTR context where Chromium backs OPFS in `browser.exe` RAM (`+78 MiB/GB` at 10 GB). Reusing the persistent `--user-data-dir` default context (`browser.contexts()[0]`) moves OPFS onto real NVMe disk and keeps `browser.exe` flat at `48–77 MiB` through `105.91 GiB`.

---

## 4. Phase 2 Distillation Roadmap (Small Mergeable PRs)

This exploratory branch (`delusion/unbounded-ifc-explore`) proves the full end-to-end architecture behind `?perf.unbounded=1`. Phase 2 should distill it into 6 focused, independently testable PRs:

1. **PR 1 — Benchmark & Tiler >4 GiB Scaling (`scripts/perf/`)**: Bijective 128-bit GUIDs + template-compiled `tile-real-ifc.mjs` (`>200 MiB/s`), `VERIFY_PROPERTIES_ASYNC`, per-role Windows/Linux OS memory attribution, persistent on-disk CDP context, multi-angle non-blank PNG check, and warm-reopen probe.
2. **PR 2 — Rust Stateful Streaming STEP Scanner & Sparse Tile Mesher (`rust/wasm-bindings/`)**: `UnboundedStreamScanner` (64-bit offsets, cross-chunk lexical state, zero-buffer giant records), `api.sparseEndTile()` full cache reset, and `meshUnboundedTileSparse` (20 B/vert flat pages + 56 B/inst cross-file `IfcRepresentationMap` prototypes).
3. **PR 3 — External OPFS S1 Storage & 64-Bit Entity Block Index (`apps/viewer/src/lib/unbounded/`)**: `EntityBlockIndex`, `SortedU32PairTable` / `SortedGuidTable` external K-way run-merge over `FileSystemSyncAccessHandle`, `SegmentedTileCacheRing`, `step-record-decode.ts`, and `UnboundedDataStore` O(1) async hydration + `PropertiesPanel` hook.
4. **PR 4 — Pluggable O(1)-VRAM `ExternalTileLayer` & Untagged 32-bit Picker (`packages/renderer/`)**: `ExternalTileLayer` interface on `Renderer`, `UnboundedGpuPagePool` (64 KiB pages, zero `createBuffer` churn, `onSubmittedWorkDone` backpressure), `UnboundedHlodBoxes`, and dedicated `r32uint` `UnboundedTilePicker` supporting full `u32` IDs `> 2^31`.
5. **PR 5 — Unbounded Streaming Coordinator & Demand Tile Scheduler (`apps/viewer/src/lib/unbounded/` + `useIfcLoader.ts`)**: `?perf.unbounded=1` intercept before 2 GiB admission/SAB, Window-0 scout `< 2 s` first paint, adaptive spatial cell tiling (`<= 40,000` active cells), recycling mesher worker pool, and `< 0.4 s` warm reopen.
6. **PR 6 — Phase 2 Follow-up Polish (Not Blocking Phase 1)**: Parallel verified macro-stripe scanning (`2–4×` faster background full-scan), background full-file digest revalidation on warm reopen, multi-level octree HLOD merging for ultra-dense close-ups, and optional UI spatial-tree paging over `IfcRelAggregates` SST.
