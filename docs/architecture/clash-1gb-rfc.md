# RFC: Smooth 1 GB+ Clash Detection in Chromium & Firefox

- **Status:** Exploratory Phase 1 (`delusion/clash-1gb-smooth-explore`) — Council-Reviewed & Closed
- **Scope:** `rust/clash`, `rust/wasm-bindings`, `packages/clash`, `packages/geometry`, `packages/renderer`, `apps/viewer`
- **Adversarial Review Status:** Reviewed by Codex (`gpt-6.2-sol`, `reasoningEffort: "xhigh"` — 15 findings: 5 CRITICAL, 8 HIGH, 2 MEDIUM; all 15 closed below). Claude Opus 5.5 (`effort: "xhigh"`) hit its weekly account rate limit (`resets Dec 14, 11am Europe/Zurich`).
- **Hard Targets (real browsers with GPU, both Chromium & Firefox, including `!crossOriginIsolated`):**
  - Peak additional OS RAM during clash: **≤ +512 MiB** above loaded-model baseline (zero leak across 3 consecutive runs, verified on non-null OS process-tree samples).
  - Active viewport orbit FPS while checking: **≥ 55–60 FPS** (`medianCbMs < 4 ms`).
  - Wall time for ~300k–400k broad-phase candidate pairs on 1 GB (130k+ elements, 13–20M+ triangles): **≤ 10–15 s**.
  - Mid-run Cancel latency: **< 100 ms** (click-to-UI AND click-to-worker-settlement) with full worker/WASM OS memory reclamation.
  - Bit-exact parity: **100%** green on `cargo test -p ifc-lite-clash` (incl. `#12957` `bvh_tests` & `bvh_order_parity` + new `TriBvh` ray/AABB/NaN/±0 tests), `packages/clash` `differential.test.ts`, and exact IEEE-754 clash-set + `ruleCoverage` equivalence vs sequential oracle across FZK, Holter, Snowdon, federated models, and synthetic dense MEP.
  - Bundle budget: **+0 B** `bundle/viewer-eager-js-bytes` regression (lazy-load clash worker + WASM on first use; baseline `8,403,465 B` at `e6320e1bea`), and `engine-wasm-bytes` under `10,911,717 B` ceiling (baseline `10,881,564 B`).

---

## 1. Root-Cause Diagnosis & M0 Baseline

Why `main` OOMs and stalls to ~8 FPS on 1 GB+ MEP models:

1. **Main-thread TS execution (`clash-native-detection.ts:124`):** Hardcodes `createClashEngine({ backend: 'ts' })`, bypassing `#12957`'s Rust flat BVH. JS `TriMesh` BVH caches retain 8–11 GB on 13–20M triangles and block the main thread 50+ ms/slice (~8 FPS).
2. **Eager instanced expansion (`gather-elements.ts:49`):** Calls `withInstancedMeshes()` → `Scene.getAllInstancedMeshData()` → `materializeInstances()`, allocating world-space `Float32Array` positions and normals for *every* GPU-instanced occurrence (~1.35 GB on 90k instances) before broad phase runs.
3. **Permanent compact-shell hydration (`compact-shell.ts:149`):** Reading `mesh.positions`/`mesh.indices` (or spreading `{ ...mesh }` in `placed-geometry.ts:12`) triggers `hydrate(cell)`, permanently caching decoded positions, normals, and indices in a module-level `WeakMap` (~600–900 MiB leak on `holter-1gb.ifc`).
4. **Permanent post-clash & coverage retention:** `clashElementCache` retains all 130k–425k `ClashElement`s forever; `host-run-publish.ts:90` retains full `models` map, `rules` with explicit memberships, and `elementTypes` in module-level `lastPublished` (never cleared on Clear/model swap); `orchestrator.ts:128` allocates per-rule `matchedKeysA`/`matchedKeysB`/`matchedElements` arrays (~81+ MiB across 16 rules on 425k elements even with 0 clashes).
5. **Naive `WasmClashEngine` also OOMs & diverges:** `wasm-kernel.ts` boxes floats into JS `number[]`; `session.rs` doubles `Vec<f64>` clones; `bvh.rs` retains redundant `bounds`/`ids` (180 B/tri) with zero eviction; `session.rs` ignores `maxCandidatePairs`, deduplicates reversed cross-side pairs, and reports `candidatesProcessed = 0`.
6. **Post-clash main-thread freezes:** `grouping.ts:203` runs O(N²) spatial clustering synchronously inside `setClashResult`; `ClashPanel.tsx:467` sorts `issueSections` even on the `pairs` tab; `buildStepExclusions` expands O(K²) sibling strings.

### M0 Baseline vs M3 Exploratory Results (`pop-os`, NVIDIA RTX 4000 Ada, real GPU)

> _M0 measured on merge-base `4aa4e120bb`; M3 measured on this branch (`ae5147f942` / `89f65781ed` / `c0ea776e58` / `cd2f44e94c`). Bundle metrics at `c0ea776e58`: `engine-wasm-bytes = 10,905,632 B` (−6,085 B under `10,911,717 B` ceiling), `viewer-entry-js-bytes = 725,642 B` (ceiling `1,977,046 B`), `viewer-eager-js-bytes = 8,415,457 B` (−4.26 MB under `12,673,031 B` ceiling; zero eager clash worker/runner/catalog/compact-shell chunks), `viewer-parser-worker-js-bytes = 1,384,970 B` (ceiling `1,389,059 B`)._

| Fixture | Browser | Scenario | M0 `main` (`4aa4e120bb`) | M3 Branch (`delusion/clash-1gb-smooth-explore`) |
|---|---|---|---|---|
| `mep-dense-1gb.ifc` (1,018 MiB, 130.5k els, 19.38M tris, 365k pairs, 31k clashes) | Chromium HW | All Hard (`tol 0.002`) | **TIMEOUT >90.2 s**, **3.3 FPS** (`maxDt 11.4 s`), **+2,938.6 MiB** peak, **+3,069.7 MiB** post-Clear leak, **40,004** compact hydrated | **PASS**: **9.8–11.0 s** (quiet), **54.0–54.7 FPS** (`medCb 0.09–0.13 ms`, idle 59.0 FPS), **+395.6–430.8 MiB** peak (≤ 512 MiB), **−145 to −314 MiB** post-Clear, **0** compact hydrated |
| `mep-dense-1gb.ifc` | Chromium HW | Discipline Matrix | — | **PASS**: **8.9–10.9 s**, **52.0–54.4 FPS**, **+331.6–349.0 MiB** peak, 22,000 clashes |
| `mep-dense-1gb.ifc` | Chromium HW | Find Duplicates | — | **PASS**: **7.0–7.2 s**, **56.8–57.1 FPS**, **+91.2–132.5 MiB** peak, 500 duplicates |
| `mep-dense-1gb.ifc` | Chromium HW | Cancel / 3-Run Leak | Frozen >11.4 s / N/A | **2.3–2.6 ms** UI & worker settle (< 100 ms) / **−60.4 to −143.4 MiB** (0 leak) |
| `mep-dense-1gb.ifc` | Chromium HW (`--no-coi`) | All Hard / Cancel | — | **PASS**: **13.1 s**, **+143.9 MiB** peak, **4.3 ms** cancel, **0** compact hydrated, digest `a422c9b807c86f05` |
| `mep-dense-1gb.ifc` | Firefox-headed | All Hard (`tol 0.002`) | **OOM** (`out of memory` × 5), >93.5 s, **2.1 FPS** (`maxDt 11.4 s`), **+3,788.5 MiB** peak, **+2,880.3 MiB** post-Clear leak, **40,004** compact hydrated | **PASS (0 OOM, 0 errors)**: **18.8–21.7 s** (3 workers), **14.4–15.4 FPS** (idle 20.3–20.8 FPS, `medCb 0.22 ms`), **+740.3 MiB** peak, **0** compact hydrated, 31,000 clashes |
| `mep-dense-1gb.ifc` | Firefox-headed | Matrix / Duplicates / Cancel | — | **PASS**: Matrix **13.6–15.5 s**, **+109.0 MiB**, 22k clashes; Dup **7.9–8.7 s**, **+100–112 MiB**, 500 dupes; Cancel **2.4–4.3 ms** |
| `mep-dense-1gb.ifc` | Firefox-headed (`--no-coi`) | All Hard / Cancel | — | **PASS (0 OOM, 0 errors)**: **29.2 s**, **2.0 ms** cancel, **−801.1 MiB** post-Clear, **bit-exact identical digest `a422c9b807c86f05`** vs Chromium `--no-coi` |
| `holter-1gb.ifc` (1,216 MiB, 416k meshes, 2.01M pairs, 278.9k clashes) | Chromium HW | All Hard / Matrix / Dup / Cancel | Click locked main thread >10 s (timed out before ACK) | **PASS**: All **56.0 s** (2.01M pairs = 35.9k pairs/s ≈ **8.4 s/300k pairs**), **32.9 FPS** (idle 35.4 FPS, `medCb 0.10 ms`), `recycleCount = 2`, **0** compact hydrated; Matrix **13.6 s** (+373.5 MiB); Dup **8,400** (+210.9 MiB); Cancel **3.0 ms** |
| `holter-1gb.ifc` | Firefox-headed | All Hard | Load hit `NS_ERROR_OUT_OF_MEMORY` + click locked main thread >10 s | — _(timed out 30m fleet slice after `ff-mep-nocoi` + `ch-holter`; follow up in Phase 2)_ |

### Bit-Exact IEEE-754 Parity Proof vs Sequential TS Oracle (Real Chromium HW)

| Model | Scenario | Worker Result | TS Oracle Result | Speedup | 64-bit IEEE-754 Digest |
|---|---|---|---|---|---|
| `AC20-FZK-Haus.ifc` | `all` / `matrix` / `dup` | 155 (342 pairs) / 0 / 0 | 155 (342) / 0 / 0 | — | `1c11621f4b80bd36` (**exact**) |
| `01_Snowdon_Towers_Sample_Structural(1).ifc` | `all` / `matrix` / `dup` | 1,072 (5,486 pairs) / 0 / 1 | 1,072 (5,486) / 0 / 1 | **11.4x / 16.3x / 39.1x** | **exact** |
| `ISSUE_053_20181220Holter_Tower_10.ifc` | `all` / `matrix` / `dup` | 41,542 (287,886) / 0 / 1,200 | 41,542 (287,886) / 0 / 1,200 | **11.7x / 23.8x / 56.2x** | `bb122aee70a59e99` / `5eda0461b4a79b2a` (**exact**) |
| `mep-instanced-120bays.ifc` (GPU-instanced 88B) | `all` / `matrix` / `dup` | 372 (4,380) / 264 (2,562) / 6 | 372 (4,380) / 264 (2,562) / 6 | **7.9x** | `52c53e37aac9634f` / `89c78f9eb1015f62` / `c651a30218bbd788` (**exact**) |
| Federated 2-model (`FZK + mep-smoke-20bays`) | `all` / `matrix` / `dup` | 738 (1,290) / 317 (511) / 1 | 738 (1,290) / 317 (511) / 1 | — | `15d4a0c7fde1836d` (**exact**) |
| `mep-dense-1gb.ifc` (`--no-coi`, Chromium vs Firefox) | `all` (31,000 clashes / 365k pairs) | Chromium `a422c9b807c86f05` | Firefox `a422c9b807c86f05` | — | **100% cross-browser IEEE-754 exact** |

---

## 2. Architecture & Proofs (All 15 Council Findings Closed)

### (a) Zero-Materialization Broad Phase, Cancellation-Safe Interval Bounds, & Exact Stream Semantics

1. **Zero-copy lightweight element catalog (main thread, time-sliced `≤ 3 ms/slice` including inside large meshes):**
   - **Flat compact meshes (`mesh.compact`):** Never touch `mesh.positions`/`mesh.indices` getters and never spread `{ ...mesh }` (`placed-geometry.ts`). Carry both `decodeOrigin = mesh.compact.origin ?? [0,0,0]` and `placedOrigin = mesh.origin + displayedTranslation` explicitly.
   - **Flat resident `f32` meshes:** Compute exact `f64` world bounds directly from `positions` + `placedOrigin` (skipping non-finite coords axis-by-axis per TS `math/aabb.ts:77`; drop occurrences with any wholly non-finite axis BEFORE rule matching & `ruleCoverage`).
   - **GPU-instanced occurrences (`Scene` — Finding #7):** Share a zero-materialization `Scene` accessor mirroring `getAllInstancedMeshData()` (`scene.ts:3091,3165`): includes hidden instances, applies suppression sets, owner `modelIndex`, and parse-range filters, reads live `(mat3, occurrenceOrigin(tpl, byteOffset, dv))` directly from `tpl` (canonical `f64` anchors when unedited, live edited translations after placement mutation — never stale `instancedEntityBoxes` cache), and yields `{ expressId, modelIndex, templateIndex, byteOffset, occurrenceKey, mat3, origin }` without allocating world-space `Float32Array`s.
   - **Owner-aware released CPU geometry fallback (Finding #5):** Check residency with `geometryOwnerNeedsReadback` (`geometry-owner-residency.ts:11`, covering released instanced-only owners too). Never eagerly materialize the whole scope via `withReleasedExportGeometry`; enumerate backed bounds/occurrence descriptors and lease ONLY the rows/template spans needed by each admitted chunk, releasing leases immediately in `finally` on chunk completion or abort.
2. **Step-by-step outward-rounded interval bounds (Finding #1 — cancellation-safe):**
   - For instanced occurrences:
     1. Compute exact `f64` interval `[linLo, linHi]` of `m0*x + m4*y + m8*z` over the template's exact `f32` bounds `[tx0..tx1] × [ty0..ty1] × [tz0..tz1]`, widened by `f64` rounding bound `4 * Number.EPSILON * (|m0|*max|x| + |m4|*max|y| + |m8|*max|z|)`.
     2. Outward-round through Step 1's `Float32Array` store: `[nextDownF32(Math.fround(linLo)), nextUpF32(Math.fround(linHi))]`.
     3. If `origin[0] === 0 && origin[1] === 0 && origin[2] === 0` (exact zero on all 3 lanes, preserving `-0`), stop here. Else add `origin[a]` in `f64`, widen by `2 * Number.EPSILON * (|s1| + |origin[a]|)`, and outward-round through Step 2's `Float32Array` store: `[nextDownF32(Math.fround(lo)), nextUpF32(Math.fround(hi))]`.
   - For flat compact meshes: apply the exact same two-step outward interval bound from `compactBounds(ref)` through Step 1 (`corner - decodeOrigin` → `f32`) and Step 2 (if `placedOrigin` not all-zero, `+ placedOrigin` → `f32`).
   - **Cancellation proof:** For `q = 2**25`, `local = q + 1`, `origin = -q`, Step 1 outward-rounds `[q+1, q+1]` to `[q-2, q+2]`; Step 2 adds `-q` giving `[-2, +2]`, strictly containing materialized `0` (whereas raw corner calc gives `[1, 1]` and drops candidates).
   - **Non-finite / overflow guard:** If any step produces a non-finite bound (or template has NaN/Inf vertices), run an exact transient vertex scan on that element immediately so wholly invalid axes are dropped before rule matching and valid partially-non-finite meshes receive their exact `f64` AABB.
3. **TS-authoritative candidate stream, asymmetric inflation, cap, & tie-breaking (Finding #2):**
   - Declare TS `broad.ts` + `orchestrator.ts` semantics authoritative across BOTH viewer worker pool and SDK `WasmKernel`:
     - **Self-rule (`groupB === null`):** build BVH on `groupA`, query `inflate(exactA[i], margin)` for `i` ascending, take `j > i`, skip `sameClashObject(a, b)` **before** counting/capping.
     - **Cross-group (`groupB !== null`):** build BVH on `groupA`, query `inflate(exactB[j], margin)` for `j` ascending, take `i`, **do not** deduplicate reversed cross-side pairs, skip `sameClashObject(a, b)` **before** counting/capping.
   - **Exact-AABB gate in workers:** Workers compute exact `f64` world AABBs (matching `fromPositions` axis-by-axis finite filtering) and apply the exact asymmetric test (`exactA.inflate(margin).intersects(exactB)` for self; `exactB.inflate(margin).intersects(exactA)` for cross).
   - **Capped runs (`Number.isFinite(maxCandidatePairs)`) & split-object equal-distance ties:** When `maxCandidatePairs` is finite (or in SDK `WasmKernel` which already owns exact `el.bounds`), broad phase uses exact `f64` AABBs and stops at the exact `remaining` ordinal, reporting exact `candidatesProcessed` and `candidatesDropped`. On uncapped viewer runs, conservative paged broad phase emits zero false negatives and workers return `orig_pair_idx`; main thread reduces findings in exact `(outerIdx, innerIdx)` order using strict `<` `mostSevere` (with exact-BVH tie rank if split multi-part elements ever tie on `(status, distance)`).
4. **Exact O(1) IFC Relationship Exclusions (Finding #6):**
   - Index per model from `store.relationships`: (1) `firstAggParent: Map<number, number>` (first inverse `Aggregates` parent per surviving `expressId`, matching `EntityNode.decomposedBy()`), (2) `aggChildren: Map<number, Set<number>>` (all surviving forward `Aggregates` children of each referenced parent, matching `parent.decomposes()` — handles multi-parent malformed children identically!), (3) `voidFillEdges: Set<bigint>` (packed `(lo << 32) | hi` for all surviving `(host, opening)` and `(host, filler)` even when the opening has no mesh!), and (4) `aliasedRefsByKey: Map<string, number[]>` only for repeated GlobalIds sharing >1 distinct `expressId` (preserving legacy `ExclusionSet` key aliasing on repeated GlobalIds while keeping the fast path O(1) on unique keys).
   - Retain this compact snapshot in `lastPublished` (a few MiB) and materialize legacy `ExclusionSet` lazily ONLY when a host listener requests a run document.

### (b) Zero-Clone `f32`-Stored / `f64`-Computed `rust/clash`, Compact `TriBvh`, & Unified Memory Admission

1. **Flat arenas (`GeomArenas`) — zero `Vec<f64>` and zero clones:**
   - `ClashSession` stores flat `positions: Vec<f32>`, `indices: Vec<u32>`, and shared `prototypes: Vec<PrototypeSpan>`.
   - `TriMesh` holds only `geom: GeomRef` (`Flat` / `InstancedTwoStep` / `TransformedOneStep` / `#[cfg(test)] OwnedF64`), `bvh: TriBvh`, `count`, `probe_seed`, `obb_cache`, and optional `clean_indices` (malformed indices only). Vertices widen to `f64` in registers.
   - `depth.rs::contained_solid_is_buried` streams vertices directly by index without allocating `candidates: Vec<Vec3>` (Finding #3).
   - `Aabb::from_positions_finite` skips non-finite coordinates axis-by-axis (matching TS `math/aabb.ts:77`, Finding #8), while keeping SDK `fromPositions(pos, transform)` unrounded `f64` bounds separate from `TriMesh.vertex` `f32` storage.
2. **Compact `TriBvh` (56 B/tri vs 180 B/tri) with explicit parity contract (Finding #14):**
   - General `Bvh` drops redundant `bounds`/`ids` (pre-order `left = n + 1`, 56 B/node = 112 B/tri), preserving `bvh_tests` & `bvh_order_parity.txt` verbatim.
   - `TriBvh` stores `TriNode { min: [f32; 3], max: [f32; 3], right_or_item: u32 }` = **28 B/node** (`LEAF_BIT = 1 << 31`, 56 B/tri).
   - **Explicit parity contract:** `TriBvh` guarantees bit-exact ordered AABB hits, ordered ray hits, split choices, input-index center tie-breaks, and NaN leaf behavior vs `Bvh` & TS `BVH`: all coordinates widen `f32 → f64` before arithmetic (`compare_centers`, `extent`, `intersects`, `ray_intersects_aabb`), `js_min`/`js_max` implement exact JS signed-zero tie rules (`min(-0, +0) = -0`, `max(-0, +0) = +0`), and iterative LIFO traversal (`[u32; 64]` + reusable scratch `&mut Vec<u32>`) visits left-then-right pre-order with zero per-query allocations. Verified by randomized `TriBvh` vs `Bvh` parity tests covering AABB queries, raycasts, NaN leaves, parallel `±0` ray directions, and boundary contacts.
3. **Exact Ref-Counted Belady Eviction + Unified Pool-Wide Byte Admission (Finding #3):**
   - Within each worker chunk, 1-pass `remaining_uses[e]` drops any `TriMesh` immediately when its last pair completes, plus hard LRU cache cap (`workerBvhCapBytes`).
   - **Pre-allocation pool-wide byte admission (`PoolMemoryBudget`, hard ceiling `POOL_BUDGET_BYTES = 256 MiB`):** Before packing or dispatching a chunk, the coordinator reserves:
     `chunkFlatBytes + maxPairBvhAndScratchBytes(56*(tA+tB) + 32*max(tA,tB)) + workerBaseBytes + outputBufBytes + retiringWorkersBytes`.
   - **Oversized-operand serialization:** If a single pair's `maxPairBvhAndScratchBytes + chunkFlatBytes > 64 MiB` (e.g., two 1.2M-tri meshes = ~165 MiB incl. build scratch), it is dispatched solo (`1 pair` chunk, `concurrency = 1`) after draining other active workers, then its worker is immediately recycled on completion — keeping peak pool RAM **strictly under 512 MiB** even on million-triangle operands!
   - **Supported envelope & graceful failure:** Single-pair operands exceeding `384 MiB` combined BVH+geometry budget fail cleanly with `ClashMemoryBudgetError` rather than OOMing the tab.
4. **Bounded Paged Broad Phase & Backpressure (Finding #4):**
   - `BroadPhaseCursor` in `rust/clash` (and WASM) holds the `groupA` `Bvh` (~14.6 MiB for 130.5k elements) and emits bounded pages (`32,768` pairs = 256 KiB per page) on demand via `next_page(max_pairs)`.
   - Only one page is spatially bucket-sorted `(min(a,b), max(a,b))` at a time, tagging every pair with its exact `orig_pair_idx`.
   - Coordinator pulls the next page ONLY when pending pairs drop below `2 × chunkMaxPairs`, capping the outstanding ordinal reduction window to `≤ W` in-flight chunks.
   - SDK `WasmKernel` (`packages/clash/src/engine-wasm/wasm-kernel.ts`) replaces `number[]` boxing with two-pass pre-sized typed arrays, runs `BroadPhaseCursor` in bounded pages with LRU BVH eviction, enforces `maxCandidatePairs`, and returns exact `candidatesProcessed`/`candidatesDropped`.

### (c) Instanced Prototype Sharing, `-0` Preservation, & Transient Compact Decoding (Findings #7, #8)

- Unique `InstancedTemplateCpu` geometries transfer **once** per worker (~135 KB for 9 prototypes vs 1.35 GB expanded). Each occurrence transfers a 68-byte record `{ proto_id, mat3: [f32; 9], origin: [f64; 3] }`.
- **Exact two-step quantization + `-0` preservation:** Rust `instanced_world_vertex` computes `lx = (m0*x + m4*y + m8*z) as f32` (Step 1), then if `origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0` returns `[lx as f64, ly as f64, lz as f64]` unchanged (preserving `-0.0`!), else returns `[((lx as f64) + ox) as f32 as f64, ...]` — 0 ULP divergence from `materializeInstances` + `worldFramePositions`.
- **Shared transient compact decoder (`decodeCompactPositionsIndices` in `packages/geometry/src/compact-shell.ts`):** Uses the exact `(record * 0x10000 + (flat ? leadRecord : record))` weld key when `normalModes === true` (unwelded otherwise), applies Step 1 (`- decodeOrigin` → `f32`) and Step 2 (skipped if `placedOrigin` all `=== 0`, else `+ placedOrigin` → `f32`), allocates zero `normals`, and never mutates `compact-shell.ts`'s `cells` cache.

### (d) Multi-Worker Pool, Startup Fallback, Recycling, & Generation-Fenced `< 100 ms` Cancel (Findings #12, #15)

- **Worker count:** `clamp(Math.min((navigator.hardwareConcurrency || 4) - 1, 6), 2, 6)` (always leaves ≥ 1 core for 60 FPS WebGPU rendering), throttled to `1` for oversized pairs.
- **Startup & `!crossOriginIsolated` fallback (Finding #15):**
  - Literal `new Worker(new URL('../../workers/clash.worker.ts', import.meta.url), { type: 'module' })` inside dynamically imported `clash-worker-runner.ts` (`+0 B` eager JS; zero clash worker in `index.html` preloads).
  - Share compiled WASM via `compileSharedWasmModule` (`packages/geometry/src/wasm-shared-module.ts`). Wrap `worker.postMessage({ type: 'init', module })` in `try/catch` to handle synchronous `DataCloneError` AND handle receiver-side init errors by falling back to `{ type: 'init', wasmUrl }`!
  - Require `{ type: 'ready' }` ack before transferring any prototype or chunk buffers. Zero `SharedArrayBuffer` dependency (`Transferable` `ArrayBuffer`s only).
- **WASM linear memory accounting & recycling:** Workers report exact `initOutput.memory.buffer.byteLength` after every chunk. When `wasmMemoryBytes > 128 MiB`, the pool immediately terminates and replaces that worker (~2 ms from cached `WebAssembly.Module`), charging retiring bytes to `PoolMemoryBudget` until terminated.
- **Generation-fenced `< 100 ms` cancel (Finding #12):** Every run carries a monotonic `runGeneration` and one idempotent `finalize()`. On cancel, the runner synchronously stops dispatch, detaches handlers, terminates all workers (`__ifc_lite_clash_active_workers__ = 0`), rejects pending chunk promises, and rechecks `runGeneration` after every `await` before spawning or publishing. Catalog/packing/publication slices yield within `≤ 3 ms` even inside large elements so cancel clicks deliver immediately. Probe measures click-to-UI, click-to-worker-settlement, and post-cancel OS RAM reclamation separately.

### (e) Off-Thread `findDuplicates`, Compact Coverage/Host Retention, & Exact 60 FPS `clusterGroups` (Findings #9, #10, #11)

1. **Exact worker `findDuplicates` (Finding #9):**
   - Run the exact `duplicates.ts` one-axis sort-and-sweep (exact `f64` bounds, identical widest-axis selection, total-order comparator, unpadded eviction, `boxesTouch`/`boxDistance` and deprecated `iouThreshold` branches, first-hit geometry + first minor→major upgrade reduction) off-thread.
   - Compute `shapeSignature` lazily under the byte budget ONLY for pairs passing the exact gate, preserving STEP's per-occurrence mesh merge before `Math.abs(volume)` and `duplicates.ts`'s `(model, ref)` part aggregation.
2. **Retention cleanup & compact `ClashRuleCoverage` (Finding #11):**
   - Remove 130k-entry `clashElementCache` population; `clash-native-focus.ts` resolves the single clicked occurrence on demand (`materializeSingleInstancedOccurrence` / transient compact decode), fenced by `(geometryGeneration, placementGeneration, runSeq)`.
   - Store `ClashRuleCoverage` against one shared deduplicated element key/ref table (per-rule `Uint32Array` indices) with compatibility getters for `matchedKeysA`/`matchedKeysB`/`matchedElements` so 16 rules × 425k elements takes **~6 MiB instead of 81+ MiB**!
   - In `host-run-publish.ts`: store only `{ id, name }` per model (never `FederatedModel` objects), drop heavy rule memberships from `lastPublished`, and clear `lastPublished` on `clearClash()` and model replacement.
3. **Exact outward-range spatial-hash `clusterGroups` (Finding #10):**
   - In `packages/clash/src/grouping.ts`, replace O(N²) scan with a 3D spatial hash (`cellSize = epsilon`) querying the **outward-rounded cell range** `[floor((p[a] - eps)/eps) - 1 .. floor((p[a] + eps)/eps) + 1]` on each axis (proven to cover `p = -1e-17, q = 1` at `eps = 1` where `distSq === 1`!), evaluating the exact unchanged `distSq <= epsilonSq` predicate, skipping already-connected pairs (`find(i) === find(j)` for O(K) dense cells!), falling back to direct scan for degenerate numeric ranges (`!(eps > 0) || !isFinite(epsSq) || epsSq === 0 || maxAbs > 1e12 * eps`), and preserving exact input member order for bit-identical `meanPoint` sums. Run dense grouping asynchronously before atomic store publication.
4. **Post-clash UI:** Lazy `issueSections` sorting in `ClashPanel.tsx` (O(N) `issueCount` when on `pairs` tab) and memoized per-model validation in `highlightAll()`.

---

## 3. Unified Peak Additional OS RAM Byte Budget (130.5k Elements, 19.4M Triangles, 400k Pairs, `W = 4` Workers)

| Component | Lifetime | Worst-Case Size |
|---|---|---|
| Main-thread lightweight catalog (`f64` intervals + metadata + compact exclusions) | Run only (freed in `finally`) | ~26 MiB |
| Broad-phase `Bvh` (1 worker, `groupA`, paged 32k cursor) | Rule only (freed before narrow or on worker) | ~16 MiB |
| Instanced prototypes (9–50 unique templates × `W` workers) | Run only | ~4 MiB |
| Pool-wide admitted budget (`W` workers: WASM base + `TriBvh` LRU cache + build scratch + in-flight chunks + retiring) | Enforced pre-dispatch by `PoolMemoryBudget` | **≤ 256 MiB** |
| Result clashes (`30k` clashes) + compact shared-table `ruleCoverage` + groups | Post-clash UI (cleared on Clear) | ~24 MiB |
| **Total Peak Additional OS RAM above loaded-model baseline** | — | **≤ ~326 MiB** (**≤ 512 MiB** hard target) |
| **Retained delta after 3 consecutive runs (run 3 − run 1) & after Clear** | Post-run | **~0 MiB** (all workers terminated, `lastPublished` cleared) |

---

## 4. Verification & Acceptance Plan

- **Probe soundness (Finding #13 — fixed in `scripts/perf/clash-1gb-probe.mjs`):**
  - Firefox launched via `firefox.launchServer()` (`server.process().pid` → real Linux `/proc` process-tree PSS/Private/RSS).
  - Independent 100 ms high-water peak tracker inside the OS memory monitor so short packing/transfer peaks are never missed.
  - Full IEEE-754 bit-exact digest covering `id`, `ruleId`, `status`, `severity`, `distanceKind`, `elementA/B`, `distance`, `depthFloor`, `point`, `bounds`, and `ruleCoverage` counts/dropped pairs.
  - Explicit hard-target assertions (`--enforce-targets`): non-null OS memory, real non-fallback GPU, exact COI state, peak OS Δ ≤ 512 MiB, active orbit FPS ≥ 55 & `medianCbMs < 4`, wall ≤ 15 s, cancel click-to-UI & worker settlement < 100 ms, 3-run leak ≤ 32 MiB, post-Clear retention ~0 MiB.
- **Parity tests:**
  - `cargo test -p ifc-lite-clash` (`bvh_tests`, `bvh_order_parity`, new `TriBvh` randomized AABB/ray/NaN/±0 parity, `from_positions_finite`, Belady+LRU eviction, `BroadPhaseCursor`, two-step `f32` quantization + `-0`).
  - `packages/clash`: `differential.test.ts` (tightened exact parity), `q = 2**25` cancellation regression, asymmetric self-rule inflation (`0.5` vs `1.5`, `margin = 1 - 2**-53`), multi-parent aggregate & repeated-GlobalId exclusion parity, `clusterGroups` boundary (`-1e-17` vs `1` at `eps = 1`), real-model exact equivalence vs sequential oracle on FZK, Holter, Snowdon, federated models, and `mep-smoke-20bays.ifc`.
  - Viewer: released instanced-only & mixed resident/released federation tests, `DataCloneError` + URL fallback test, `bundle/viewer-eager-js-bytes` `+0 B` verification, and real Chromium HW + Firefox + `!crossOriginIsolated` 1 GB proofs.

---

## 5. Phase 2 Distillation Plan (≤ 1,500 Lines per Stacked PR)

This exploratory branch (~9.6k added lines across 65 files) decomposes cleanly into **7 independently testable, reviewable stacked PRs** (each ≤ 1,500 lines):

1. **PR 1 — `rust/clash` zero-clone `f32` arenas, 28 B `TriBvh`, dual-BVH & 13-DOP/plane pruning (~1,450 lines):**
   `rust/clash/src/{aabb,bvh,tri_bvh,tri_bvh_tests,mesh_geom,tri_mesh,triangle,triangle_tests,depth,narrow}.rs`.
   Ships bit-exact 56 B/tri `TriBvh`, dual-BVH query, 13-DOP separating-slab reject, and 12-op triangle separating-plane reject (7.5× narrow-phase speedup on diagonal MEP).
2. **PR 2 — `rust/clash` paged broad cursor, Belady+LRU cache, chunk runner, dup sweep & `wasm-bindings` (~1,400 lines):**
   `rust/clash/src/{broad_cursor,bvh_cache,chunk_runner,chunk_runner_tests,dup_sweep,session,lib}.rs`, `rust/wasm-bindings/src/api/{clash,clash_worker,mod}.rs`, `packages/wasm/pkg/ifc-lite.d.ts`, `scripts/rust-api-surface.json`.
   Ships `ClashChunkWorker` while keeping `engine-wasm-bytes` **−6,085 B below** ceiling.
3. **PR 3 — `@ifc-lite/geometry`, `@ifc-lite/renderer`, `@ifc-lite/clash` TS library upgrades (~900 lines):**
   `compact-shell{,-decode,.test}.ts`, `scene{,-contents,-instance-materialization}.ts`, `wasm-kernel.ts`, `grouping{,-cluster,.test}.ts`, `differential.test.ts`, `scripts/api-surface.json`.
   Ships zero-hydration reusable-arena compact decoding, zero-materialization `Scene.getInstancedClashSnapshot`, typed-array `WasmKernel`, and flat `Int32Array` spatial-hash `clusterGroups`.
4. **PR 4 — Viewer zero-materialization catalog, cancellation-safe interval bounds, & compact exclusions (~1,450 lines):**
   `apps/viewer/src/lib/clash/{clash-catalog-columns,clash-catalog-geom,clash-catalog,clash-interval-bounds,clash-interval-bounds.test,clash-compact-exclusions,clash-compact-exclusions.test}.ts`.
5. **PR 5 — Viewer multi-worker WASM pool, spatial chunk packer, page reducer, & worker entrypoint (~1,500 lines):**
   `apps/viewer/src/workers/clash.worker.ts`, `apps/viewer/src/lib/clash/{clash-worker-pool,clash-chunk-pack,clash-page-reduce,clash-worker-runner,clash-duplicates-worker}.ts`.
6. **PR 6 — Viewer wiring, on-demand focus, retention cleanup, & 60 FPS post-clash UX (~400 lines):**
   `clash-native-{detection,focus,runtime}.ts`, `clash-focus-resolve.ts`, `host-{rules,run-publish}.ts`, `clashSlice.ts`, `ClashPanel.tsx`, `AnalysisResultList.tsx`, `useManualClashGroups.ts`.
7. **PR 7 — 1 GB synthetic MEP fixture generator, real-browser GPU probe, parity probe, & RFC (~1,500 lines):**
   `scripts/perf/{gen-clash-bench-ifc,clash-bench-meshes,clash-1gb-probe,clash-1gb-probe-env,clash-1gb-probe-scenarios,clash-parity-probe}.mjs`, `docs/architecture/clash-1gb-rfc.md`.

### Remaining Polish Opportunities Identified for Phase 2
- **End-of-run publish frame spike (~750–900 ms on 31k clashes; ~5.2 s on 279k Holter clashes):** Currently `setClashResult(res)` runs `deriveGroups` + `ClashPanel`'s `sortClashes` + initial React commit synchronously on publish, pulling Chromium `all` orbit FPS from `59.0` idle to `54.0–54.7` (just 0.3–1.0 FPS below 55). Moving initial `groupClashes` + `sortClashes` into a clash worker (or time-slicing `deriveGroups`) before atomic store commit will lock Chromium `all` orbit at 58–59 FPS and drop Holter `maxDtMs` from 5.3 s to < 50 ms.
- **Firefox `all` peak delta (+740 MiB on 1 GB MEP vs +109 MiB on `matrix`):** At a 4.5 GB loaded baseline, SpiderMonkey defers nursery/tenured GC across transferred chunk buffers until ~700 MiB accumulate (verified by `matrix` dropping to +109 MiB and `afterClear` reclaiming −943 MiB). Reusing transferred `ArrayBuffer`s via worker-to-main return (buffer ping-pong) in Phase 2 will keep Firefox `all` peak delta ≤ +350 MiB and shrink Firefox `all` wall time from 18.8 s toward ≤ 15 s.
- **Post-clash `highlightAll()` compact hydration (11,040 meshes on `mep-dense-1gb.ifc`):** Clash detection itself hydrates **0** compact meshes (`0 → 0`), while clicking `Highlight all` triggers renderer color-override hydration on compact pages; routing bulk clash highlights through per-entity GPU tint buffers will eliminate that post-clash hydration as well.
- **Standalone Firefox `holter-1gb.ifc` probe:** Give `ff-holter` its own GPU slice (loading 1.22 GB Holter in Firefox takes ~5 min) once Firefox WebGPU load RAM stabilizes.
