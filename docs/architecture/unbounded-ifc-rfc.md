# RFC: Unbounded Local IFC Streaming (`?perf.unbounded=1`) — 100 GB in O(1) RAM & VRAM

**Status:** Phase 1 Exploratory Architecture (M1 — Revised Post-Adversarial Council)  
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
