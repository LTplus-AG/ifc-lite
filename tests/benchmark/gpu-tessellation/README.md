# GPU tessellation corpus gate

Build the checkout's WASM runtime and workspace dependencies with `pnpm build:wasm`
and `pnpm build` before running the gate. Install a Playwright Chromium browser if
running on Linux without `GPU_CHROME`. On the IFC-Lite PC, run the browser check
through the fleet's documented GPU helper, which sets `IFC_GPU_CDP_URL` for
Windows Chrome. The gate requires a hardware adapter by default.

```sh
node tests/benchmark/gpu-tessellation/run.mjs --fixtures
node tests/benchmark/gpu-tessellation/run.mjs --corpus --json /tmp/gpu-corpus.json
node tests/benchmark/gpu-tessellation/run.mjs --corpus --gate /tmp/rollout-thresholds.json --json /tmp/gpu-gate.json
```

The runner sends the production WASM prepass jobs through the flat
`processGeometryBatchFromSource` route with GPU emission enabled. It decodes the
real IFGP payload, uses the viewer's color-bucket packing and dispatch, and reads
the production buffers and shader flags back. For emitted products it repeats
the same WASM jobs with emission disabled. Both meshes are compared in the
post-RTC Y-up frame. The bbox tolerance uses the diagonal of the CPU model, and
the volume tolerance is 0.1%. The gate requires closed GPU spans and checks that
the welded CPU and GPU products have equal open and non-manifold edge counts.
It also checks signed-volume orientation and area-weighted normal agreement. It retains every failing product
express ID and criterion with numerical details.

The coverage denominator counts unique product IDs per IFC solid class. A
STEP representation inventory includes solids behind maps or booleans, even
for products missing from the WASM prepass job list. The decoded IFGP kinds
determine the classes of emitted products. A product can count in multiple
classes. Extrusion descriptor kinds are broken out in the JSON. The report
identifies missing jobs, lack of WASM descriptors, and viewer packing or dispatch
failure as fallback stages. A fallback without a CPU mesh is counted separately.
Main's viewer adopts flagged dispatches, so shader flags fail equivalence and
retain their numeric value. Each descriptor span is also checked for usable
geometry and outward winding before the product-wide comparison.

`--corpus` requires each path in the checked-in 114-model inventory. Pass IFC
files or directories as positional arguments for a custom run. `--fixtures`
uses the checked-in threshold file. For a corpus rollout gate,
supply the same JSON shape with the classes to enforce and their minimum
accepted counts and coverage percentages. Each selected class must have 100%
equivalence among GPU-accepted products. Unselected classes remain visible with
eligibility unevaluated. An empty GPU workload, incomplete model run or failed model is a
gate failure even in reporting mode.

CI runs the committed box, bent disk and cut-wall subset with
`node --test tests/benchmark/gpu-tessellation/corpus-contracts.test.mjs`. It verifies WASM admission, CPU fallback, IFGP decoding and packing,
the CPU mesh metrics, and the gate's score accounting. WGSL execution, shader
flags, hardware buffer readback and full GPU/CPU equivalence require the browser
run. `--software` permits a software adapter for debugging the browser harness.

Use `--measure` under exclusive fleet benchmark admission. The five alternating
CPU/GPU pairs use the same equivalent product jobs from the correctness run, with
separate timing groups for products containing multiple IFC solid classes.
CPU time covers the WASM batch and mesh array extraction. GPU time covers WASM
IFGP extraction, decoding, packing, dispatch and readback. File loading,
prepass, correctness measurements and rendering are outside the timings. These
are serialized batch timings including the readback used by the gate. The
report's product counts identify the timed cohort. Classes with no equivalent
GPU products have no paired sample.
