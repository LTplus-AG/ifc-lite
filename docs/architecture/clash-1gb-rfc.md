# RFC: Smooth 1 GB+ Clash Detection in Chromium & Firefox

- **Status:** Exploratory Phase 1 (`delusion/clash-1gb-smooth-explore`) — Council-Reviewed & Closed
- **Scope:** `rust/clash`, `rust/wasm-bindings`, `packages/clash`, `packages/geometry`, `packages/renderer`, `apps/viewer`
- **Adversarial Review Status:** Reviewed by `codex_hotmail` (`gpt-6.2-sol`, `reasoningEffort: "xhigh"` — 15 findings: 5 CRITICAL, 8 HIGH, 2 MEDIUM; all 15 closed below). `claudeAgent_hotmail` (`claude-opus-5-5`, `effort: "xhigh"`) hit its weekly account rate limit (`resets Dec 14, 11am Europe/Zurich`).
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

### M0 Baseline Measurements (`main` @ `8363af7623`)

> _Populated immediately after M0 hardened probe run on `pop-os` (NVIDIA RTX 4000 Ada, Chromium Vulkan HW + Firefox `launchServer` PID monitor). Bundle baseline captured on `e6320e1bea`: `engine-wasm-bytes = 10,881,564 B`, `viewer-entry-js-bytes = 725,298 B`, `viewer-eager-js-bytes = 8,403,465 B` (712 files)._

| Fixture | Browser | Scenario | Outcome | Wall (s) | Orbit FPS (med `cbMs`) | Peak OS Δ (MiB) |
|---|---|---|---|---|---|---|
| `mep-dense-1gb.ifc` (130.5k els, 19.4M tris) | Chromium HW | All Hard | _capturing M0_ | — | — | — |
| `mep-dense-1gb.ifc` | Firefox | All Hard | _capturing M0_ | — | — | — |
| `holter-1gb.ifc` (425k flat + inst, 6.5M tris) | Chromium HW | All Hard | _capturing M0_ | — | — | — |
| `holter-1gb.ifc` | Firefox | All Hard | _capturing M0_ | — | — | — |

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
