# RFC: Smooth 1 GB+ Clash Detection in Chromium & Firefox

- **Status:** The implementation merged in #13203, #13222, #13223, #13226, #13263 and #13286. The probes and this RFC complete the stack in #13287.
- **Scope:** `rust/clash`, `rust/wasm-bindings`, `packages/clash`, `packages/geometry`, `packages/renderer`, `apps/viewer`
- **Hard Targets (real browsers with GPU, Chromium & Firefox, including `!crossOriginIsolated`):**
  - Peak additional OS RAM during clash: **≤ +512 MiB** above loaded-model baseline (zero leak across 3 consecutive runs, verified on non-null OS process-tree samples).
  - Active viewport orbit FPS while checking: **≥ 55–60 FPS** (`medianCbMs < 4 ms`).
  - Wall time for ~300k–400k broad-phase candidate pairs on 1 GB (130k+ elements, 13–20M+ triangles): **≤ 10–15 s**.
  - Mid-run Cancel latency: **< 100 ms** (click-to-UI and click-to-worker-settlement) with full worker/WASM OS memory reclamation.
  - Bit-exact parity: **100%** green on `cargo test -p ifc-lite-clash` (incl. `bvh_tests`, `bvh_order_parity`, and `TriBvh` ray/AABB/NaN/±0 tests), `packages/clash` `differential.test.ts`, and exact IEEE-754 clash-set + `ruleCoverage` equivalence vs sequential oracle across FZK, Holter, Snowdon, federated models, and synthetic dense MEP.
  - Bundle budget: **+0 B** `bundle/viewer-eager-js-bytes` regression (lazy-load clash worker + WASM on first use), and `engine-wasm-bytes` under the `10,911,717 B` ratchet ceiling (`10,922,628 B` allowed).

## 1. Root-Cause Diagnosis & Real-GPU Measurements

The original viewer ran TypeScript clash detection on the main thread. Expanding instances, hydrating compact meshes and retaining triangle BVHs exhausted memory on dense models. Synchronous grouping and highlighting also stalled the viewport after detection.

### Historical GPU measurements (`pop-os`, NVIDIA RTX 4000 Ada)

These runs compared the original implementation with the worker stack during development. They describe the measured builds only. The three-run check allows 32 MiB of sampling variation and cannot establish zero leakage.

Firefox completed the dense All Hard scan without an OOM. It missed all three targets with +720.3 MiB peak growth (limit +512 MiB), 17.5 FPS (minimum 55) and 21.5 s elapsed (limit 15 s).

| Fixture | Browser | Scenario | Original baseline | Worker stack at measurement time |
|---|---|---|---|---|
| `mep-dense-1gb.ifc` (1,018 MiB, 130.5k els, 19.38M tris, 365k pairs, 31k clashes) | Chromium HW | All Hard (`tol 0.002`) | **TIMEOUT >90.2 s**, **3.3 FPS** (`maxDt 11.4 s`), **+2,938.6 MiB** peak, **40,004** compact hydrated | **PASS**: **12.0 s**, **56.7 FPS** (`medCb 0.07 ms`, idle 59.1), **+428.4 MiB** peak, **−304.7 MiB** after Clear, **+0** compact hydrated during clash (**+120** post-`highlightAll`, −99%) |
| `mep-dense-1gb.ifc` | Chromium HW | Matrix / Duplicates / Cancel | Frozen >11.4 s | **PASS**: Matrix **10.5 s / 55.1 FPS / +427.1 MiB** (22k); Dup **6.2 s / 56.4 FPS / +113.3 MiB** (500); Cancel **2.3 ms** (`< 100 ms`) |
| `mep-dense-1gb.ifc` | Chromium HW (`--no-coi`) | All Hard / Cancel | — | **ALL TARGET CHECKS PASS**: **11.2 s**, **55.4 FPS**, **+205.2 MiB**, **2.3 ms** cancel, **0 → 0 → 0** compact hydrated |
| `mep-dense-1gb.ifc` | Firefox-headed | All Hard (`tol 0.002`) | **OOM** (`out of memory` × 5), >93.5 s, **2.1 FPS**, **+3,788.5 MiB** peak | **Completed without OOM or errors. Memory, FPS and time missed their targets.** **21.5 s**, **17.5 FPS** (idle 20.6, `medCb 0.22 ms`), **+720.3 MiB** peak, **−687.3 MiB** after Clear, **+0** compact during clash |
| `mep-dense-1gb.ifc` | Firefox-headed | Matrix / Duplicates / Cancel | — | Matrix **15.3 s / 29.3 FPS** (22k, missed time and FPS targets); Dup **8.2 s / +56.0 MiB** (pure-JS, 500); Cancel **3.5 ms** |
| `ISSUE_053_20181220Holter_Tower_10.ifc` (57k meshes, 287.9k pairs, 41.5k clashes) | Chromium HW | All Hard / Dup / Cancel | Click locked main thread >10 s | All **5.9 s**, **54.6 FPS** (below 55 FPS, `maxDt 516 ms`, −10×), **+205.4 MiB** peak, **+0** compact during clash; Dup **1.1 s / +38.8 MiB** (1,200); Cancel **3.7 ms** |

### Historical IEEE-754 comparisons with the sequential TypeScript oracle in Chromium

| Model | Scenario | Worker Result | TS Oracle Result | 64-bit IEEE-754 Digest |
|---|---|---|---|---|
| `AC20-FZK-Haus.ifc` | `all` / `matrix` / `dup` | 155 (342 pairs) / 0 / 0 | 155 (342) / 0 / 0 | `12ceb3fd21f0fe63` (**exact**) |
| `01_Snowdon_Towers_Sample_Structural(1).ifc` | `all` / `matrix` / `dup` | 1,072 (5,486 pairs) / 0 / 1 | 1,072 (5,486) / 0 / 1 | **exact** |
| `ISSUE_053_20181220Holter_Tower_10.ifc` | `all` / `matrix` / `dup` | 41,542 (287,886) / 0 / 1,200 | 41,542 (287,886) / 0 / 1,200 | **exact** |
| Federated 2-model (`FZK + mep-smoke-20bays`) | `all` / `matrix` / `dup` | 738 (1,290) / 317 (511) / 1 | 738 (1,290) / 317 (511) / 1 | `75ac537986b75a0f` / `984c5f348afe83d6` (**exact**) |

## 2. Architecture & Correctness Invariants

### (a) Zero-Materialization Broad Phase, Outward Interval Bounds & Compact Exclusions

1. **Zero-copy element catalog (`<= 3 ms/slice`):**
   - **Flat compact meshes (`mesh.compact`):** Never read `mesh.positions`/`mesh.indices` getters or spread `{ ...mesh }`. Carry `decodeOrigin = mesh.compact.origin ?? [0,0,0]` and `placedOrigin = mesh.origin + displayedTranslation` explicitly.
   - **Flat resident `f32` meshes:** Compute exact `f64` world bounds skipping non-finite coordinates axis-by-axis; drop occurrences with any wholly non-finite axis before rule matching.
   - **GPU-instanced occurrences (`Scene.getInstancedClashSnapshot`):** Mirrors `getAllInstancedMeshData()` (hidden instances, suppression sets, owner `modelIndex`, parse ranges), reading live `(mat3, origin)` directly from template buffers without materializing world-space `Float32Array`s.
   - **Released CPU geometry fallback:** Uses `geometryOwnerNeedsReadback` and leases only rows/template spans needed by each admitted chunk, releasing in `finally`.
2. **Cancellation-safe two-step outward interval bounds:**
   - Compute exact `f64` interval `[linLo, linHi]` of `m0*x + m4*y + m8*z` widened by `4 * EPS * (|m0|*max|x| + |m4|*max|y| + |m8|*max|z|)`, outward-round through Step 1 `f32` (`[nextDownF32, nextUpF32]`), then if `origin` is not all exact zero, add `origin[a]` widened by `2 * EPS * (|s1| + |origin[a]|)` and outward-round through Step 2 `f32`.
   - Non-finite/overflow bounds fall back to an exact transient vertex scan before rule matching.
3. **Exact candidate stream & O(1) IFC exclusions:**
   - Self-rule (`groupB === null`) queries `inflate(exactA[i], margin)` for `j > i`; cross-group (`groupB !== null`) queries `inflate(exactB[j], margin)` for `i`, skipping `sameClashObject(a, b)` before counting/capping. Workers compute exact `f64` world AABBs and apply the exact asymmetric gate.
   - `CompactExclusions` indexes per-model `firstAggParent`, `aggChildren`, packed `voidFillEdges`, and `aliasedRefsByKey` for repeated GlobalIds, retaining only a compact snapshot in `lastPublished`.

### (b) Zero-Clone `f32`-Stored / `f64`-Computed `rust/clash`, 28 B `TriBvh` & Memory Admission

1. **Flat arenas & 28 B `TriBvh` (56 B/tri):** `TriMesh` references shared `f32` arenas (`Flat`, `InstancedTwoStep`, `TransformedOneStep`) and widens vertices to `f64` in registers. `TriBvh` packs `TriNode { min: [f32; 3], max: [f32; 3], right_or_item: u32 }` (28 B/node, `LEAF_BIT = 1 << 31`), preserving exact ordered AABB/ray hits, signed-zero rules (`js_min`/`js_max`), and iterative zero-allocation traversal. Dual-BVH queries plus 13-DOP slab and 12-op triangle separating-plane pruning accelerate diagonal MEP narrow phase ~7.5×.
2. **Belady + soft-budget LRU cache & `PoolMemoryBudget`:** Within each chunk, exact `remaining_uses[e]` drops `TriMesh`es immediately on their last pair; cross-chunk entries obey a soft `max_bvh_bytes` LRU budget (minimum residency: current pair's two meshes). Coordinator reserves `PoolMemoryBudget` (`256 MiB` ceiling) pre-dispatch, serializing oversized operands (`> 64 MiB`) solo and recycling workers above `128 MiB` linear memory.
3. **Bounded paged broad phase (`BroadPhaseCursor`):** Holds the `groupA` `Bvh` (~15 MiB for 130.5k elements) and streams `32,768`-pair pages on demand with zero dedup table allocation for disjoint groups and `O(N)` packed `b_pos` dedup for overlapping cross-groups. All packed WASM boundaries validate header/body lengths and missing/OOB slots loudly.

### (c) Instanced Prototypes, Multi-Worker Pool & Phase 2 Smoothness Polish

1. **Instanced prototype sharing & transient compact decoding:** Unique `InstancedTemplateCpu` geometries transfer once per worker; each occurrence transfers a 68-byte record. `instanced_world_vertex` reproduces exact two-step `f32` quantization and `-0.0` preservation. `decodeCompactPositionsIndices` decodes into reusable scratch arenas without mutating `compact-shell`'s hydration cache.
2. **Worker pool, `!crossOriginIsolated` fallback & buffer ping-pong:** Uses `clamp(min(cores - 1, 6), 2, 6)` workers, zero `SharedArrayBuffer`, `DataCloneError` + URL fallback, generation-fenced `< 100 ms` cancel, and `ChunkBufferPool` worker-to-main `ArrayBuffer` ping-pong to prevent SpiderMonkey GC accumulation on large runs.
3. **Duplicate detection and publication.** A JavaScript worker runs the candidate sweep in `clash-dup-sweep.ts` without loading WASM. On the host, `clash-duplicates-worker.ts` applies exclusions and refines exact candidates using per-occurrence shape signatures. Before the store update, `clash-publish-prep.ts` filters, groups and sorts results. Its cooperative yield checks target 2 ms slices. Work between checks can take longer, especially in dense groups.
4. **Highlight all.** The synchronous `highlightAll()` action routes tints through `clashHighlightColors` and `pendingColorUpdates`. The loaded compact fixture hydrated zero additional meshes during the action. In the full Chromium run, the count rose from 1 to 121 (+120) after Highlight all.

## 3. Estimated Memory by Component (130.5k Elements, 19.4M Tris, 400k Pairs, `W = 4`)

| Component | Lifetime | Estimated size |
|---|---|---|
| Main-thread lightweight catalog (`f64` intervals + metadata + compact exclusions) | Run only (freed in `finally`) | ~26 MiB |
| Broad-phase `Bvh` (1 worker, `groupA`, paged 32k cursor) | Rule only | ~16 MiB |
| Instanced prototypes (9–50 unique templates × `W` workers) | Run only | ~4 MiB |
| Pool-wide admitted budget (`W` workers: WASM base + `TriBvh` LRU + scratch + ping-pong chunks) | Enforced pre-dispatch by `PoolMemoryBudget` | **≤ 256 MiB** |
| Result clashes (`30k` clashes) + compact shared-table `ruleCoverage` + groups | Post-clash UI (cleared on Clear) | ~24 MiB |
| **Sum of listed components** | Four-worker example | **~326 MiB** |

The component estimate excludes browser overhead and transient allocations. It cannot bound OS process-tree memory. Use measured peak growth over the loaded baseline to evaluate the +512 MiB target.
