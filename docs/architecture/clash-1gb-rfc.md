# RFC: Smooth 1 GB+ Clash Detection in Chromium & Firefox

**Status:** The implementation merged in #13203, #13222, #13223, #13226, #13263 and #13286. The probes and this RFC complete the stack in #13287. The targets for hardware Chromium and Firefox, including the non-isolated route, are at most 512 MiB additional process memory, at least 55 FPS during orbit, median callback below 4 ms, at most 15 seconds per dense scan and cancellation under 100 ms. Compare complete results and rule coverage with the sequential oracle. Keep eager viewer bytes flat and use the current [engine WASM budget](https://github.com/LTplus-AG/ifc-lite/blob/main/tests/perf-ratchets/bundle.json) for the lazy engine.

## 1. Root-Cause Diagnosis & Real-GPU Measurements

The original viewer ran TypeScript clash detection on the main thread. Expanding instances, hydrating compact meshes and retaining triangle BVHs exhausted memory on dense models. Synchronous grouping and highlighting also stalled the viewport after detection.

### Historical GPU measurements (`pop-os`, NVIDIA RTX 4000 Ada)

These runs compared the original implementation with the worker stack during development. They predate the corrections to IFC4 product attributes, box winding and parity checks. Historical digests omit participant tags. The three-run check allows 32 MiB of sampling variation and cannot establish zero leakage.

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

## 2. Geometry and scheduling

The catalog uses the live instance snapshot and compact mesh metadata. It avoids materializing world-space vertices for every occurrence. The broad phase rounds intervals outward at both f32 conversion steps, falling back to transient exact bounds on overflow. Paged queries preserve ordering and apply object and IFC exclusions before counting candidates.

Workers widen shared f32 coordinates to f64 for calculation. Each 28-byte flat BVH node holds bounds and a child or triangle index. Remaining-use counts release meshes after their last pair in a chunk. A byte-budgeted LRU limits retained trees across chunks. Oversized pairs run alone and workers recycle above 128 MiB of linear memory.

A JavaScript worker sweeps duplicate candidates. The host refines shape signatures per occurrence and prepares the results, targeting 2 ms between yields. Dense groups can exceed that interval. The synchronous Highlight all fixture hydrated zero additional compact meshes. The full Chromium run went from 1 to 121 (+120).

## 3. Memory estimate

For 130,500 elements and four workers, the listed components total about 326 MiB. This includes 26 MiB for the catalog, 16 MiB for the broad phase, 4 MiB for prototypes, a 256 MiB pool budget and 24 MiB for 30,000 results. Browser overhead and transient allocations can increase OS usage. Measure the process tree against the loaded baseline.
