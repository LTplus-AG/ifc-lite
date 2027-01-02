# @ifc-lite/geometry

## 12.2.0

### Minor Changes

- [#16111](https://github.com/LTplus-AG/ifc-lite/pull/16111) [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659) Thanks [@louistrue](https://github.com/louistrue)! - Report unusable IFC length units on the main thread and in worker loads. When other projects remain usable, the warning includes the number of scheduled products skipped during meshing and up to ten express IDs.
  
  Loads keep their existing results. If an unusable length unit affects scheduled products, streams emit `unitRefused` once. The event sets `partial: true` when other projects have usable units. Workers send it with the first affected jobs, which can be later than `rtcOffset`. A small adaptive load with scheduled products and no usable unit now finishes without an empty `batch`.
  
  If no products are scheduled and the entire file has unusable units, the main-thread stream and worker pool still emit `unitRefused` after `rtcOffset` and before `complete`. The small-file path through `processAdaptive()` keeps its empty batch without a refusal event.
  
  If only some projects have unusable units and none of their products are scheduled, streams no longer emit a false alarm. The engine can schedule products with no shape. A valid empty DATA section with usable units stays quiet.
  
  A jobless geometry scan now warns about empty bytes, ZIP archives and non-STEP input with guidance on what to supply.
  
  Large browser loads now explain main-thread processing or private worker copies once and link to worker setup guidance.

### Patch Changes

- [#16256](https://github.com/LTplus-AG/ifc-lite/pull/16256) [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7) Thanks [@louistrue](https://github.com/louistrue)! - Surface merged `complete.diagnostics` on main-thread `processStreaming()` and small-file `processAdaptive()` loads, and log worker-pool load summaries when representation items are dropped or refused by a safety budget even without CSG failures.

- [#16226](https://github.com/LTplus-AG/ifc-lite/pull/16226) [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f) Thanks [@louistrue](https://github.com/louistrue)! - Clarify how to convert mesh vertices to IFC world coordinates using the per-mesh origin and both model shifts.

- [#16230](https://github.com/LTplus-AG/ifc-lite/pull/16230) [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057) Thanks [@louistrue](https://github.com/louistrue)! - When Vite's dependency optimizer leaves the geometry worker or WASM file behind, report the settings to add to `vite.config.ts` and preserve the original error as the cause.

- [#16121](https://github.com/LTplus-AG/ifc-lite/pull/16121) [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05) Thanks [@louistrue](https://github.com/louistrue)! - The READMEs no longer recommend `@ifc-lite/wasm/core` as a smaller download: the normal `@ifc-lite/wasm` is the smallest engine for pages that only need shapes. To go back from `/core`, remove the alias and, in the same step, a `wasmUrls.wasm` that points at the core file.
- Updated dependencies [[`355a83e`](https://github.com/LTplus-AG/ifc-lite/commit/355a83eb2a10e01f2dc309fc71aac06aab44556b), [`6445e50`](https://github.com/LTplus-AG/ifc-lite/commit/6445e50363a87033bdcc0735e7b2d2ab01fb01f0), [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8), [`fa7e86f`](https://github.com/LTplus-AG/ifc-lite/commit/fa7e86ff30524bebac14e32f75b2102733bc039c), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05)]:
  - @ifc-lite/wasm@20.1.1

## 12.1.4

### Patch Changes

- [#16086](https://github.com/LTplus-AG/ifc-lite/pull/16086) [`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5) Thanks [@louistrue](https://github.com/louistrue)! - An element with an embedded picture (`IfcBlobTexture`) keeps the picture when it is re-meshed after an edit: the re-mesh worker waits for the PNG/JPEG decoder, which now loads on demand. The console warning tells a decoder that is still loading from one that is not available.

- [#16105](https://github.com/LTplus-AG/ifc-lite/pull/16105) [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b) Thanks [@louistrue](https://github.com/louistrue)! - Correct the first examples in the READMEs: they now receive every part of the model (`enableInstancing: false`) and leave out type geometry, the shapes of IFC type objects that have no place in the building.

- [#16077](https://github.com/LTplus-AG/ifc-lite/pull/16077) [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3) Thanks [@louistrue](https://github.com/louistrue)! - Deployments that copy only `pkg/ifc-lite_bg.wasm` continue to open all models without errors, but must also deploy `pkg-extras/ifc-lite-extras_bg.wasm` (loaded lazily via `initExtras()`) to render embedded `IfcBlobTexture` PNG/JPEG textures in browsers. If `pkg-extras` cannot be loaded (offline, CSP, or omitted), the model still opens with identical geometry, without the embedded texture, and logs a console warning.
  
  Move `IfcBlobTexture` PNG/JPEG raster decoding out of the cold-start browser core WASM binary (`pkg/ifc-lite_bg.wasm`) into the lazily loaded `@ifc-lite/wasm/extras` bundle (`pkg-extras/ifc-lite-extras_bg.wasm`).
  
  - **Bit-identical pixels:** When a model contains `IfcBlobTexture`, the core bundle delegates PNG/JPEG bytes to the exact same Rust `png`/`jpeg-decoder` code inside `pkg-extras` (no browser image-decoder drift). Native targets, `@ifc-lite/wasm/core`, `@ifc-lite/wasm/retained`, and threaded builds keep built-in decoding enabled.
  - **No extra scan or requests on other models:** `IFCBLOBTEXTURE` is detected during the existing single entity scan (case-insensitively, including late-in-file records), so models without `IfcBlobTexture` never fetch or initialize `pkg-extras`.
  - **Public API:** No public function signatures change on `@ifc-lite/wasm`, `@ifc-lite/wasm/extras`, or `@ifc-lite/geometry`.

- [#16039](https://github.com/LTplus-AG/ifc-lite/pull/16039) [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units, far from the origin, are drawn whole and beside their grid lines. The browser pre-pass and the grid, alignment and symbol overlays now read each project's coordinates, and those of its site, in that project's own units when they pick the local origin of the file, as the native pipeline does. A streamed file whose second project appears after the 50th element reports a corrected `meta` event before its first job. Files with one project are unchanged.

- [#15961](https://github.com/LTplus-AG/ifc-lite/pull/15961) [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04) Thanks [@louistrue](https://github.com/louistrue)! - Resolve per-project length and plane-angle units in multi-project IFC files across WASM pre-pass, batch caches, and overlay extraction, and split `@ifc-lite/geometry` job batches by owning `IfcProject` unit class when the pre-pass reports mixed project units (`projectUnits`). Single-project files take the existing unsplit fast path.
- Updated dependencies [[`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ca1d2ba`](https://github.com/LTplus-AG/ifc-lite/commit/ca1d2baa8182cd5f5e2584ef13b1afce8a422ab0), [`3705139`](https://github.com/LTplus-AG/ifc-lite/commit/3705139f2165e9c16b9ee1fc78e623692d6afd12), [`ff3329e`](https://github.com/LTplus-AG/ifc-lite/commit/ff3329e0d91341e6779e94ba6caa89d029b65d5f), [`c7af50b`](https://github.com/LTplus-AG/ifc-lite/commit/c7af50b1c7dd58a31ce6430bdbed80c37296da56), [`2d66614`](https://github.com/LTplus-AG/ifc-lite/commit/2d6661483be51b586cbf62bc76450a07df09fe77), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`1de5762`](https://github.com/LTplus-AG/ifc-lite/commit/1de5762829525e4891f6f00231edcee706040da7), [`9a71542`](https://github.com/LTplus-AG/ifc-lite/commit/9a71542cbc2e358cbcce01bbf5e2bc6da83f35f4), [`4d01c58`](https://github.com/LTplus-AG/ifc-lite/commit/4d01c58028e5e7fa7b3286f188b1cde244ffb8c4), [`dd822ac`](https://github.com/LTplus-AG/ifc-lite/commit/dd822ace61ecd65b0e8d8f108d8c075942d275aa), [`5015ecc`](https://github.com/LTplus-AG/ifc-lite/commit/5015ecc04499bf1bf5e34449221ef511c02d6bcc), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`dba7f5f`](https://github.com/LTplus-AG/ifc-lite/commit/dba7f5ffbb063258bb64cfb411b0c308b97352ee), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`1c63484`](https://github.com/LTplus-AG/ifc-lite/commit/1c63484344f2651c5b6f1ecc6206e1634bc362a7), [`4a446d8`](https://github.com/LTplus-AG/ifc-lite/commit/4a446d8ed8cb28e8a8566e17a488338c0ab33d6d), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`5e863a8`](https://github.com/LTplus-AG/ifc-lite/commit/5e863a857b83eee694bfe5718d007104a8105d71), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`53cdabf`](https://github.com/LTplus-AG/ifc-lite/commit/53cdabf78f9a21e202144cfe8a3fe33c8c1f819c), [`47a8f21`](https://github.com/LTplus-AG/ifc-lite/commit/47a8f216071fa422551aedca68606581c1e2e203), [`2b4a0f4`](https://github.com/LTplus-AG/ifc-lite/commit/2b4a0f465ed2d9fda341c3c27d87a70a711e3aaa), [`415fddc`](https://github.com/LTplus-AG/ifc-lite/commit/415fddc1564bcd6cf69e576f22b6f395b848b2ff), [`849fbe2`](https://github.com/LTplus-AG/ifc-lite/commit/849fbe292624097cf249c1fc46986bc80ad50999), [`3609b4e`](https://github.com/LTplus-AG/ifc-lite/commit/3609b4e650a86af5a5cd375f2639f9d9d3c3ee25), [`41e1202`](https://github.com/LTplus-AG/ifc-lite/commit/41e120227c4a8928f7ac9ea76f59c5cf36ed3829), [`98155fe`](https://github.com/LTplus-AG/ifc-lite/commit/98155fea1143a407825c65c7127bb24573e70bf9), [`b8aeffb`](https://github.com/LTplus-AG/ifc-lite/commit/b8aeffba62f855d0def51d4f34913b1dbf8a32df), [`d852a63`](https://github.com/LTplus-AG/ifc-lite/commit/d852a639e3e53cfd4328cc7d26b7c8bf4f87a279), [`9ba5663`](https://github.com/LTplus-AG/ifc-lite/commit/9ba5663ea54b3e36ddd15b89d19d6311099815e2), [`17b699c`](https://github.com/LTplus-AG/ifc-lite/commit/17b699cbd1312cc6d86edf3a1f9ca35fe92e967d), [`c830733`](https://github.com/LTplus-AG/ifc-lite/commit/c8307334b77b89c53875d63855cbdca5b8bbd469), [`781b19a`](https://github.com/LTplus-AG/ifc-lite/commit/781b19a86b7a17c1fdd585dedd85b51fb5dde15b), [`f2cfeec`](https://github.com/LTplus-AG/ifc-lite/commit/f2cfeecac8b43be7319a810cde069a0aea332abc), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`c24b060`](https://github.com/LTplus-AG/ifc-lite/commit/c24b0604d3542818f722e7f42ef3edd8d3bfb255), [`e59763b`](https://github.com/LTplus-AG/ifc-lite/commit/e59763ba6838628d404c892c0112529e5ccdc345), [`af91365`](https://github.com/LTplus-AG/ifc-lite/commit/af913652f18c7f9cc35982d9956d0ff06b566e03), [`3d82582`](https://github.com/LTplus-AG/ifc-lite/commit/3d825823c83f5f37e72de63f01e88202065472d2), [`c75eb81`](https://github.com/LTplus-AG/ifc-lite/commit/c75eb815fb0e10334c5819d3bf12787e968d2d3b), [`7cab5a5`](https://github.com/LTplus-AG/ifc-lite/commit/7cab5a54fcc72268b211605704042ea22d22b633)]:
  - @ifc-lite/wasm@20.1.0
  - @ifc-lite/data@7.6.1

## 12.1.3

### Patch Changes

- Updated dependencies [[`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`681c1d9`](https://github.com/LTplus-AG/ifc-lite/commit/681c1d9dfee260ef6ee95ba1d4fc217bac484ded), [`bbc961c`](https://github.com/LTplus-AG/ifc-lite/commit/bbc961c9b2ae11c5c3bd26504625816a4f5dd482), [`ae521cc`](https://github.com/LTplus-AG/ifc-lite/commit/ae521cc3e6d3dccc21f8e86355d08e8a04bed4e3), [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4), [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f), [`1d40742`](https://github.com/LTplus-AG/ifc-lite/commit/1d40742efc4a271bc77aeb7607b497ca86694b3a), [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a), [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988)]:
  - @ifc-lite/wasm@20.0.0

## 12.1.2

### Patch Changes

- [#15794](https://github.com/LTplus-AG/ifc-lite/pull/15794) [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952) Thanks [@louistrue](https://github.com/louistrue)! - Improve browser parallel geometry throughput and cold-load startup bundle size:
  
  - Enable demand-driven work-stealing slice dispatch on multi-worker whole-file geometry loads so fast workers dynamically steal unique-job slices around CSG stragglers while keeping repeated affinity keys sticky per worker.
  - Transfer owned typed-array buffers zero-copy across pre-pass streaming events, sharded style finalization replies, style finalize support spans, and global instance-plan column broadcasts.
  - Keep guided tour definitions, controller, demo-kit loaders, IFCX demo stack, and section alignment controller off the viewer eager startup bundle until activated.

- [#15846](https://github.com/LTplus-AG/ifc-lite/pull/15846) [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775) Thanks [@louistrue](https://github.com/louistrue)! - Stop yielding queued mesh batches and progress events when a parallel geometry load is aborted between consumer reads.

- [#15756](https://github.com/LTplus-AG/ifc-lite/pull/15756) [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a) Thanks [@louistrue](https://github.com/louistrue)! - Copy consecutive style rows together when merging geometry worker results to reduce temporary allocations while preserving the first colour and finish for each ID.

- [#15816](https://github.com/LTplus-AG/ifc-lite/pull/15816) [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db) Thanks [@louistrue](https://github.com/louistrue)! - Speed up large-model streaming, bounds scanning, compact mesh decoding, instanced shard codecs, and sharded index assembly with zero-allocation typed-array fast paths while preserving exact numerical and behavioral parity.

- [#15704](https://github.com/LTplus-AG/ifc-lite/pull/15704) [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753) Thanks [@louistrue](https://github.com/louistrue)! - Elements far from the origin keep their exact shape when the model is moved to the origin; thin parts no longer collapse. `CoordinateHandler.processMeshesIncremental` now counts a mesh's own origin when it decides whether a model without a reported coordinate frame lies far away. A second load on the same `GeometryProcessor` can no longer move a model that is still streaming: it is refused until the stream ends. A batch that is run again after an engine failure no longer adds elements twice, a large file whose records cannot be read now reports an error instead of loading empty, and the engine is rebuilt after it fails while streaming.
- Updated dependencies [[`8d399b4`](https://github.com/LTplus-AG/ifc-lite/commit/8d399b4ee263c9c7bb76988a591fe4dde37a0215), [`ddd8d7c`](https://github.com/LTplus-AG/ifc-lite/commit/ddd8d7c97e7b4892d0952ba89aac7bd5c1fcc337), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633), [`8cb191f`](https://github.com/LTplus-AG/ifc-lite/commit/8cb191f02c8059cecb31c8b3ff73c4904a95b645), [`d835738`](https://github.com/LTplus-AG/ifc-lite/commit/d835738106d626fdd151690699b2c559efac7afa), [`b61cbd0`](https://github.com/LTplus-AG/ifc-lite/commit/b61cbd0fe907ae734778d44f122642cdd24c6941), [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb), [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b), [`acba378`](https://github.com/LTplus-AG/ifc-lite/commit/acba378dd3610d36c85c571f6e7f14467c3a518d), [`4ea2e00`](https://github.com/LTplus-AG/ifc-lite/commit/4ea2e00873702dc025b67c4417c332d6c0682e8a), [`80ad353`](https://github.com/LTplus-AG/ifc-lite/commit/80ad353ac9a21ce2fcb3f45a3e571b03f266ce77), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`9d0f943`](https://github.com/LTplus-AG/ifc-lite/commit/9d0f943112a08e7f5de5af95822886ee8b5af071), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c179423`](https://github.com/LTplus-AG/ifc-lite/commit/c1794239a5a0743b3e537de478a089e825f0ba42), [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb), [`3e77566`](https://github.com/LTplus-AG/ifc-lite/commit/3e7756676bb2e6381554985a4203ab9380215a3b), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`51c33c3`](https://github.com/LTplus-AG/ifc-lite/commit/51c33c37334ab4ad172272e263958d80b8209017), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`f820040`](https://github.com/LTplus-AG/ifc-lite/commit/f820040bd8eb9fdc3783fad1c1ab529ea6912d34), [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7), [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834), [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c), [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`08fd0c3`](https://github.com/LTplus-AG/ifc-lite/commit/08fd0c3e5b8e6dbc2864e75c7f4ca22a13022da7), [`c455f64`](https://github.com/LTplus-AG/ifc-lite/commit/c455f64ee986e270fad83bc8d0326527ddc4360d), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33), [`a168cfb`](https://github.com/LTplus-AG/ifc-lite/commit/a168cfb9e1b7083db6b322402bfb5e49fb90bf78), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`4abf804`](https://github.com/LTplus-AG/ifc-lite/commit/4abf8049be202d35d1c9a661f39dba5d07959bd3), [`ffb68df`](https://github.com/LTplus-AG/ifc-lite/commit/ffb68df71f99fb84aabccf61eeb93c41455be835), [`9e6e6ce`](https://github.com/LTplus-AG/ifc-lite/commit/9e6e6cec72502d21a85144671228d5c1177bae56), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57), [`6a16d1d`](https://github.com/LTplus-AG/ifc-lite/commit/6a16d1de7bf99102bdbf98e349c64b82f7a7bef0), [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8), [`789e4f8`](https://github.com/LTplus-AG/ifc-lite/commit/789e4f8ba039e37df249ac693748d3416bc7a728), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`285921e`](https://github.com/LTplus-AG/ifc-lite/commit/285921eff886e3127c8454fd0f7ba05c3a680e43), [`75c6dad`](https://github.com/LTplus-AG/ifc-lite/commit/75c6dad9ceb5d2ca213dab0430d8efa4b067f7a2), [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019), [`8258591`](https://github.com/LTplus-AG/ifc-lite/commit/82585918b0ddbb89a49420c973188ecf3ff9b1bf), [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de), [`d2ea5ef`](https://github.com/LTplus-AG/ifc-lite/commit/d2ea5ef9881290029f08809c30e661f63691e223), [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93), [`ada8dc3`](https://github.com/LTplus-AG/ifc-lite/commit/ada8dc35db4ea9910fc6edc4ce777f0826d6d0b0), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/wasm@19.2.0
  - @ifc-lite/data@7.6.0

## 12.1.1

### Patch Changes

- [#15433](https://github.com/LTplus-AG/ifc-lite/pull/15433) [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations in geometry workers by queuing vertex buffers for transfer only when a mesh travels outside the packed batch streams.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42), [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283), [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95), [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/wasm@19.1.1

## 12.1.0

### Minor Changes

- [#15050](https://github.com/LTplus-AG/ifc-lite/pull/15050) [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c) Thanks [@louistrue](https://github.com/louistrue)! - A grid axis is drawn along its curve. An arc was drawn as its chord, an axis of several segments as one straight line, and an axis on a trimmed or composite curve was missing, in 3D, in plan and section drawings, and in the SVG and DXF exports. Each axis is limited to 4,096 points. `GridAxis` and `GridAxisJs` have a new `points` with the whole course; `start` and `end` stay its ends, and `parseGridLines` gives a curved axis several segments. `GridAxisWorld` and `GridSymbol` have an optional `via` with the points between the ends, and `gridSymbolPath` gives the whole path.
  
  In the viewer, modeling tools snap to straight axes only and now say how many axes of the storey they leave out. A grid placed this session is listed in By Class with its axes, and hiding it there takes its lines off the screen.

- [#15097](https://github.com/LTplus-AG/ifc-lite/pull/15097) [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068) Thanks [@louistrue](https://github.com/louistrue)! - The scene, the photoreal view and the GLB reader now turn the normals of a repeated shape with the same code: the new entry point `@ifc-lite/geometry/linear-map` with `normalMap`, `transformNormals` and `linearDeterminant`. `instanceNormalMatrix` of `@ifc-lite/renderer` is that `normalMap`. Tests write unevenly stretched and mirrored copies as GLB, read them back and check every normal.

- [#15097](https://github.com/LTplus-AG/ifc-lite/pull/15097) [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068) Thanks [@louistrue](https://github.com/louistrue)! - Mirrored copies of a repeated shape no longer come out inside out where the viewer works from the meshes it holds: in the IFCX, GLB and KMZ exports, the world view and the photoreal view. Solar analysis reads from the order of the triangles which faces look up, so it could take the wrong side of such a copy.
  
  The engine now hands over every repeated shape in the order of the shape itself and says so with a mark at the end of the instanced shard. A mirrored copy is turned over when that mark is present. A copy squeezed so flat that its stored matrix no longer says whether it mirrors is handed over as a mesh of its own. Models stored in the browser by an earlier version have no mark and behave as before until they are read from the file again.
  
  `decodeInstancedShard` reports the mark as `ownOrder`, and `encodeInstancedShard` writes it with `{ ownOrder: true }`. `Scene.iterateInstancedPieces()` yields `indices` in the order of the occurrence. `@ifc-lite/geometry/linear-map` also has `reverseTriangles`.

- [#15003](https://github.com/LTplus-AG/ifc-lite/pull/15003) [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0) Thanks [@louistrue](https://github.com/louistrue)! - A decoded instance can carry an `offset`, a move that is added to its placement in double precision. The renderer draws and reads back the instance at the moved place, also for moves of a centimetre at national-grid coordinates.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Saving edits through the Rust writer now says which whole numbers it changed, with the same lines as `StepExporter`.
  
  `exportStepWithWarnings` takes the arguments of `exportStep` and returns `{ content, warnings }`. The warnings name every value rounded because its property, quantity or attribute holds whole numbers only, and every property left without a value for that reason. `exportStep` itself still returns the file alone.
  
  A fraction set by name or by position in an attribute that holds whole numbers only is now rounded here too, also inside a list such as `RefLatitude` of `IfcSite` or `CoordIndex` of a face set. It used to be written as it was, which is not valid there.
  
  In Rust, `export_step_json_with_warnings` returns the same warnings. `export_merged_models_with_logs` lists the rounded values that are in the merged file, and now also passes on every other warning about the edits of a model, with the id of the model in front, each once. The lines about records left out of the file now write the class in the IFC spelling, such as `IfcRelAggregates`, as `StepExporter` does.

### Patch Changes

- [#15005](https://github.com/LTplus-AG/ifc-lite/pull/15005) [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79) Thanks [@louistrue](https://github.com/louistrue)! - A file with a damaged record now loads with a warning when the geometry workers index it, whole or in pieces. The engine reported the damage, but the host read two fields the engine does not send, so the record was left out of the model without a word. `onEntityIndex` now gets `malformedRecordCount` 1 for such a file and 0 for a sound one.

- [#14936](https://github.com/LTplus-AG/ifc-lite/pull/14936) [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68) Thanks [@louistrue](https://github.com/louistrue)! - An engine file that answers 404 is recognised as missing again. The current engine glue reports it as "failed to fetch Wasm: 404 …", which `isWasmAssetUnavailableError` did not know, so no `ifclite:wasm-asset-unavailable` event was sent for it.

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - With out-of-core loading switched on, a file with an unknown SI prefix is reported once per load. The units are read again whenever that load still needs more of the file, and each read repeated the warning in the browser console.

- [#14478](https://github.com/LTplus-AG/ifc-lite/pull/14478) [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f) Thanks [@louistrue](https://github.com/louistrue)! - The bounds in a model's own coordinates no longer depend on which geometry batch arrives first. They now cover all vertices within the limits and every GPU-instanced element, so BCF viewpoints, camera fits and section ranges use the model's full extent. In a model moved to the origin, vertices 100 km or more out count as stray and are left out in every batch, unless the whole model lies out there; roads and railways of some tens of kilometres are kept whole.

- [#15114](https://github.com/LTplus-AG/ifc-lite/pull/15114) [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e) Thanks [@louistrue](https://github.com/louistrue)! - Repeated parts no longer stand about 10 km away from the rest of a model. This happened when most of a model lies near zero and some of it more than about 20 km away: the walls were shifted to the middle, and repeated parts such as identical columns were not. `CoordinateHandler.processInstancedShards` now shifts the occurrences in place, and the new `processGpuParametricBlobs` does the same for GPU-parametric items.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`8f224c9`](https://github.com/LTplus-AG/ifc-lite/commit/8f224c927bee6e777538318f7ea97ffa8fc72df4), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962), [`137d2c4`](https://github.com/LTplus-AG/ifc-lite/commit/137d2c4c73d24351f67b5921aa9f02845edce7eb), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`865816a`](https://github.com/LTplus-AG/ifc-lite/commit/865816a51cf0cce2382e4cc6841c639f0c9d38cf), [`cbdf4fc`](https://github.com/LTplus-AG/ifc-lite/commit/cbdf4fc1fb6e258e37048441b788ec6dd4a5c1f6), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7d03fe1`](https://github.com/LTplus-AG/ifc-lite/commit/7d03fe1415dd7d304dd0618413ef7f04abe1be16), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d470be0`](https://github.com/LTplus-AG/ifc-lite/commit/d470be08b2351ad1e5ddd93b40c5a6e417ecfbcb), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`af735f2`](https://github.com/LTplus-AG/ifc-lite/commit/af735f246752947fc81b971eecac8bafbe383ffd), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`43efe71`](https://github.com/LTplus-AG/ifc-lite/commit/43efe717016e8ff8bcef7ef1aa5a744c9969aae6), [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`16c03bb`](https://github.com/LTplus-AG/ifc-lite/commit/16c03bbe6469228e8827ed43e9e67cd0ca739086), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7), [`5eadd13`](https://github.com/LTplus-AG/ifc-lite/commit/5eadd1368101e92f0a94975296b94f55f1bfd1bb), [`f7a7189`](https://github.com/LTplus-AG/ifc-lite/commit/f7a7189dadbdeea4989f741cbc19a2639f688ecd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a), [`646bcf0`](https://github.com/LTplus-AG/ifc-lite/commit/646bcf01f3f5a3132d00b87473df4e6ff7479a9f), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/wasm@19.1.0

## 12.0.1

### Patch Changes

- [#14616](https://github.com/LTplus-AG/ifc-lite/pull/14616) [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1) Thanks [@louistrue](https://github.com/louistrue)! - The instanced geometry reader now refuses a shard whose templates together read more data than the shard holds.
- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d), [`3323af9`](https://github.com/LTplus-AG/ifc-lite/commit/3323af9283564b8355b33d81c4c63366fc873886), [`0dcf3fb`](https://github.com/LTplus-AG/ifc-lite/commit/0dcf3fb5310375f1f0309543cab599305fe72667)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/wasm@19.0.1

## 12.0.0

### Major Changes

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that holds values in another plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. A model without such values still merges into one project, since nothing in it can be misread; in doubt a unit counts as used. An already merged model now merges only if every one of its projects fits, and `normalize` rescales it only if its projects share their units. A unit whose definition leads back to itself is unreadable instead of blocking the merge. Rounded conversion factors, such as a degree written as `1.745E-2`, count as the same unit. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model with values in another plane angle unit apart. The merged file then has more than one `IfcProject`, which strict validators reject, and is correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. Other units, such as mass, flow, pressure or currency, still do not keep a model apart and their values are still not converted, but the merge now warns and names the units that differ. A repeated GlobalId no longer unifies onto a copy in such a separate project.
  
  Breaking: by default, a later model in the first model's length unit that holds values in another plane angle, area or volume unit is no longer merged into the first model's `IfcProject` but kept as its own, and `normalize` now keeps any model with values in another plane angle unit apart. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. If all models share one length unit, `unitReconciliation: 'assume-shared'` (`--unit-reconciliation assume-shared` in the CLI, `unit_reconciliation` in the MCP tool `model_merge`) still merges them into one project as before, without a conversion or a unit warning. `exportMerged` in `@ifc-lite/wasm` and `@ifc-lite/geometry` has no option for that.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models puts fewer elements on the wrong floor or in the wrong building. A storey of a later model is matched to one of the first model only inside the building its own building was matched to, so two buildings that both have an "EG" keep their storeys apart. All storey names are matched before any elevation. Where a building repeats a name, equally close storeys pair up from the lowest, not in file order. By elevation, a storey goes to the nearest one, at most 0.5 m away in any length unit, instead of the first one within 0.5 model units or 1 % of its elevation, which was a floor too low at absolute heights. Where the storey names of the later model are shifted, such as "Level 0" to "Level 2" against "Level 1" to "Level 3", elevations decide if they match more storeys than the names do, whatever order the storeys and files are listed in. Names and elevations alone cannot always tell a shifted name from another height zero, so the merge now warns about storeys that joined one at another height and names them. A site, building or storey that repeats a GlobalId of the first model is matched to it, unless one model uses the GlobalId twice, or the GlobalId contradicts a storey's name and height and another storey fits both (with `by-name`, the name alone); such a container is now written on its own with a new GlobalId, unless its name or height matches it. Buildings that share a name are matched in file order; before, the first of them went to the last one of the first model. Storeys in IFC4X3 facilities stay in their own facility. The TypeScript merge reads elevations with the shared STEP number reader, so `1.E400` is no height instead of one that matches every storey. A storey whose building is kept apart, or with two equally near storeys, is now written on its own.
  
  Breaking: storeys of a later model can now join a different storey of the first model than before, or be written on their own. Unless a repeated GlobalId matches it, a storey only matches inside its own building and, by elevation, only the nearest storey at most 0.5 m away. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. `mergeStoreys` (`--merge-storeys` in the CLI, `merge_storeys` in the MCP tool `model_merge`) still chooses between names and elevations, but every mode follows the new rules, and no option in any package restores the old matching.

- [#14619](https://github.com/LTplus-AG/ifc-lite/pull/14619) [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5) Thanks [@louistrue](https://github.com/louistrue)! - Breaking: a section export now throws for some files that used to return a result. This affects `GeometryProcessor.planSectionExport` in `@ifc-lite/geometry` and `exportSectionedStep` in `@ifc-lite/export`, which pass on the error from `@ifc-lite/wasm`. `@ifc-lite/wasm` 19 refuses more elements and records, and one refused element or record stops the section export of the whole file. These cases are known:
  
  - a cylindrical face with a zero, negative or missing radius, or a missing or unresolved position ([#14118](https://github.com/LTplus-AG/ifc-lite/issues/14118))
  - an extruded solid with a zero, negative or non-finite `Depth`, or a tapered solid whose two composite profiles together exceed 4,096 areas or 65,536 outline points ([#14107](https://github.com/LTplus-AG/ifc-lite/issues/14107))
  - a placement coordinate, or a colour component of a surface style, beyond about 3.4e38, such as `1.E39` ([#14498](https://github.com/LTplus-AG/ifc-lite/issues/14498))
  - a STEP record with more than 256 attributes, or more than 16,777,216 values ([#13610](https://github.com/LTplus-AG/ifc-lite/issues/13610))
  
  Handle the error where you call either function. `exportSectionedStep` without planes still returns the file unchanged.

### Patch Changes

- [#14495](https://github.com/LTplus-AG/ifc-lite/pull/14495) [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57) Thanks [@louistrue](https://github.com/louistrue)! - `GeometryDiagnostics.schemaVersion` moves from 6 to 7 and the `getPipelineDiagnostics()` report from 2 to 3. `totalCsgFailures` and `failuresByReason` now count a failed boolean item once for every product that uses it, and `productsWithFailures` counts those products, so numbers from earlier versions can be lower for the same model. A product placed from an `IfcMappedItem` source or instanced template that another product meshed does not repeat the failures inside it, and a failed boolean inside an `IfcCsgSolid` raises the totals only. No field is added, renamed or removed ([#4083](https://github.com/LTplus-AG/ifc-lite/issues/4083), [#14192](https://github.com/LTplus-AG/ifc-lite/issues/14192), [#14193](https://github.com/LTplus-AG/ifc-lite/issues/14193)).
- Updated dependencies [[`dc41e85`](https://github.com/LTplus-AG/ifc-lite/commit/dc41e85bae53e80737bd45190633a53acbc4aae8), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`9fd9aba`](https://github.com/LTplus-AG/ifc-lite/commit/9fd9aba2a44db61622bea127b233b0ac9f693a28), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`270b781`](https://github.com/LTplus-AG/ifc-lite/commit/270b781d1b8eb750ef6c140fab0dd1139156297a), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`280a069`](https://github.com/LTplus-AG/ifc-lite/commit/280a069714eee73ddf516ed859f0a19619f82012), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`d960252`](https://github.com/LTplus-AG/ifc-lite/commit/d960252e35ed29f043750f6c4754c55f1e913ed9), [`6b538bc`](https://github.com/LTplus-AG/ifc-lite/commit/6b538bc7f6bf435e3d57e931301706924899ac23), [`63f8864`](https://github.com/LTplus-AG/ifc-lite/commit/63f88646c1b75ef19b83da4d3e2e40f310ca6ec8), [`6652023`](https://github.com/LTplus-AG/ifc-lite/commit/665202326fb2bc4f297aa6a487e58314238b0c3b), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`e1443da`](https://github.com/LTplus-AG/ifc-lite/commit/e1443da35ab5caa5e03da9ed51c546a4b7b0a8b9), [`7c52c65`](https://github.com/LTplus-AG/ifc-lite/commit/7c52c6577a5d7ff961ce2ebda51046a088340070), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`95d81c4`](https://github.com/LTplus-AG/ifc-lite/commit/95d81c4c9422668f5570bca58f2c75c5b90594fd), [`7890713`](https://github.com/LTplus-AG/ifc-lite/commit/789071373a038d2a1f1bf813aa56d1cfee113a68), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`7c7dbd9`](https://github.com/LTplus-AG/ifc-lite/commit/7c7dbd96d6f47367873faca5e094a2b65f88e02b), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`d84c8c1`](https://github.com/LTplus-AG/ifc-lite/commit/d84c8c1a783bc2c9f6afc24cb4fc86043f37faa1), [`cb59525`](https://github.com/LTplus-AG/ifc-lite/commit/cb59525d3102c4d2b34841f6d132f34db86f1287), [`b429d4e`](https://github.com/LTplus-AG/ifc-lite/commit/b429d4e4d635b32057d394de094b73080ddeabf8)]:
  - @ifc-lite/wasm@19.0.0
  - @ifc-lite/data@7.4.1

## 11.3.0

### Minor Changes

- [#14160](https://github.com/LTplus-AG/ifc-lite/pull/14160) [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c) Thanks [@louistrue](https://github.com/louistrue)! - When a WASM call traps, the `free()` that follows no longer replaces the original error with "attempted to take ownership of Rust value while it was borrowed". `IfcLiteBridge.dispose()` no longer throws when the engine handle cannot be freed; it leaves a `console.debug` line instead. `@ifc-lite/geometry` exports `freeWasmInstanceQuietly` for callers that own an engine handle.

### Patch Changes

- [#14438](https://github.com/LTplus-AG/ifc-lite/pull/14438) [`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c) Thanks [@louistrue](https://github.com/louistrue)! - Describe the events yielded by `processAdaptive`.

- [#14083](https://github.com/LTplus-AG/ifc-lite/pull/14083) [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f) Thanks [@louistrue](https://github.com/louistrue)! - Separate per-load geometry job routing from index, style and pre-pass setup.

- [#14078](https://github.com/LTplus-AG/ifc-lite/pull/14078) [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a) Thanks [@louistrue](https://github.com/louistrue)! - Separate worker pre-pass source handling and mesh session accounting while preserving streamed geometry and retry behavior.

- [#14283](https://github.com/LTplus-AG/ifc-lite/pull/14283) [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669) Thanks [@louistrue](https://github.com/louistrue)! - Isolate pre-pass and geometry worker event handling while preserving ordered delivery and teardown.

- [#14064](https://github.com/LTplus-AG/ifc-lite/pull/14064) [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d) Thanks [@louistrue](https://github.com/louistrue)! - Extract `GeometryProcessorCore` lifecycle, settings, and synchronous processing from `packages/geometry/src/index.ts`.

- [#14069](https://github.com/LTplus-AG/ifc-lite/pull/14069) [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59) Thanks [@louistrue](https://github.com/louistrue)! - Decompose remaining `GeometryProcessor` streaming and export/query layers out of `packages/geometry/src/index.ts` into focused submodules.

- [#14357](https://github.com/LTplus-AG/ifc-lite/pull/14357) [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab) Thanks [@louistrue](https://github.com/louistrue)! - Report stored IFCX bake digest failures while retaining the layer. Keep mismatched meshes visible for inspection and separate from geometry available to analysis and export.
  
  Breaking change for IFCX readers. The `meshes` array no longer includes stored geometry that fails its output digest check. To display all geometry, render `displayOnlyMeshes ?? []` alongside `meshes` and use `paramDiagnostics` to warn about affected objects. Keep analysis and export on `meshes` alone.

- [#14399](https://github.com/LTplus-AG/ifc-lite/pull/14399) [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933) Thanks [@louistrue](https://github.com/louistrue)! - Clarify mesh grouping, winding, shading and view selection. Keep the parser's data type exports available under their existing names.

- [#14355](https://github.com/LTplus-AG/ifc-lite/pull/14355) [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356) Thanks [@louistrue](https://github.com/louistrue)! - Optimize File-backed out-of-core sparse streaming with 16 KiB LZ4 blocks, bounded single-pass mapped-item affinity routing, uniform per-worker backpressure, and deferred blocked-source handoff; add automatic per-template recovery when `GpuInstancePool` compute-pipeline validation fails.

- [#14385](https://github.com/LTplus-AG/ifc-lite/pull/14385) [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d) Thanks [@louistrue](https://github.com/louistrue)! - Resolve emitted worker URLs with query strings and fragments while preserving examples embedded in JavaScript strings and comments.

- [#14503](https://github.com/LTplus-AG/ifc-lite/pull/14503) [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c) Thanks [@louistrue](https://github.com/louistrue)! - A large file loaded in the browser through the sharded pre-pass now colours an element from its type's material when the element has no material of its own, the same as every other load path. `finalizePrepassStyles` and `finalizePrepassStylesFromSource` take the `IfcRelDefinesByType` spans as a new optional last argument, `definesByTypeSpans`; without it they behave as before.

- [#14323](https://github.com/LTplus-AG/ifc-lite/pull/14323) [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the original mesh read error when releasing a WASM mesh, collection, or partition also throws.
- Updated dependencies [[`f60c21e`](https://github.com/LTplus-AG/ifc-lite/commit/f60c21ef9b995940e30858d62977807ce9570121), [`bbef76c`](https://github.com/LTplus-AG/ifc-lite/commit/bbef76cb07ec6bab6c6938be9ffadd22a4d25443), [`7bc37f0`](https://github.com/LTplus-AG/ifc-lite/commit/7bc37f0f5cdc23d5cf7f9468544be2bfae305e9b), [`c11c5d7`](https://github.com/LTplus-AG/ifc-lite/commit/c11c5d79ba7e87f6d34b0dd356436f05af36fe14), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`96771b4`](https://github.com/LTplus-AG/ifc-lite/commit/96771b487088fbb666ba8978aa930e50097edbc4), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`af2d064`](https://github.com/LTplus-AG/ifc-lite/commit/af2d0645c6d243f554e562301215f1012ca8d3b9), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb), [`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`e6beae0`](https://github.com/LTplus-AG/ifc-lite/commit/e6beae0d423ab3136bb78e40fd59718dabb44134), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`062185f`](https://github.com/LTplus-AG/ifc-lite/commit/062185faacfab981e22084506e4ed0a79799c47c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`fd8eb9b`](https://github.com/LTplus-AG/ifc-lite/commit/fd8eb9b2a2816e0b436e02f64f54c3641c54f9b4), [`0929b98`](https://github.com/LTplus-AG/ifc-lite/commit/0929b981e46b212780cb4856a7a3ecd6ca26c0ea), [`fc285f1`](https://github.com/LTplus-AG/ifc-lite/commit/fc285f1268b6c574b339b4240279d0ceb75ddb2f), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031), [`23cd2b6`](https://github.com/LTplus-AG/ifc-lite/commit/23cd2b6cab06c305f235d36c223f4105a2cbf6d2), [`4c623fc`](https://github.com/LTplus-AG/ifc-lite/commit/4c623fc7db825b71f27dec7901be6a2652710323), [`853884d`](https://github.com/LTplus-AG/ifc-lite/commit/853884d4e86e4a4de78400ae62838b1c18e8d8b1), [`3658eee`](https://github.com/LTplus-AG/ifc-lite/commit/3658eee4b8b5ed4ba0e1630d2304686f30cf7e5c), [`824abc3`](https://github.com/LTplus-AG/ifc-lite/commit/824abc37b7bbaaf46705ba4cb28b5efb010c55d8), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`6b77815`](https://github.com/LTplus-AG/ifc-lite/commit/6b77815e57c0a7c44bd852276324c7b080f7d428), [`9ffd4db`](https://github.com/LTplus-AG/ifc-lite/commit/9ffd4dbc69df6560832a7cb30816605afd557330), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`7500cd3`](https://github.com/LTplus-AG/ifc-lite/commit/7500cd3d18beecbb981d19183b21ca87fe78a6ba), [`c6d1200`](https://github.com/LTplus-AG/ifc-lite/commit/c6d12004286af228f8b85fabd097852af4ea5317), [`57504c7`](https://github.com/LTplus-AG/ifc-lite/commit/57504c7aeb78650c2727de1da1b9af4d1fedba19), [`c64e524`](https://github.com/LTplus-AG/ifc-lite/commit/c64e5243e39d3afc85873f0af69d89ef59ca8d66), [`05d3576`](https://github.com/LTplus-AG/ifc-lite/commit/05d357677065e403dc92c579b102082e7222d5a0), [`1673e5a`](https://github.com/LTplus-AG/ifc-lite/commit/1673e5a3641ce800f9da1824467c6b95a117d9ff), [`c951ba5`](https://github.com/LTplus-AG/ifc-lite/commit/c951ba5ebb3e2cb3727feb788e6a268f11e2dc09), [`fb5e526`](https://github.com/LTplus-AG/ifc-lite/commit/fb5e52602dd869230e4eafa87bd3841b08eccfe7), [`a60d349`](https://github.com/LTplus-AG/ifc-lite/commit/a60d349896118887c3c18b6f23774c2ca4a9b46e), [`0dc8362`](https://github.com/LTplus-AG/ifc-lite/commit/0dc8362623ad0fa850f79c8421a9f31b283d4125), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4dbcf08`](https://github.com/LTplus-AG/ifc-lite/commit/4dbcf08ec078d028fb864b8af5cfb6df996de46d), [`ba57690`](https://github.com/LTplus-AG/ifc-lite/commit/ba57690444941fa691dae91342b10597191bb9ee), [`a20e344`](https://github.com/LTplus-AG/ifc-lite/commit/a20e344fc968cd8b175ed60d891c81f850f1f379), [`8a6f8dc`](https://github.com/LTplus-AG/ifc-lite/commit/8a6f8dc01860315e59a19a66b06cc000c5da2f0f), [`5c5ff9a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5ff9ab166af4ef950bbf8598440c4a76fd7e08), [`a616b5f`](https://github.com/LTplus-AG/ifc-lite/commit/a616b5fccfa944565b5c9b628cb46391ace8d6ad), [`0a35847`](https://github.com/LTplus-AG/ifc-lite/commit/0a35847b386ac645712a2082f15683b23a11b317), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`6988fce`](https://github.com/LTplus-AG/ifc-lite/commit/6988fcecd12a1ac4f47701692c7df04a9bd1a2ce), [`0fc28aa`](https://github.com/LTplus-AG/ifc-lite/commit/0fc28aaa561e008341d0855542174659f38c83e7), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`696c409`](https://github.com/LTplus-AG/ifc-lite/commit/696c409348e254603d92625bf90889c78e35383b), [`3550b53`](https://github.com/LTplus-AG/ifc-lite/commit/3550b5322daba3bf69ca67b1fd93aadf35116306), [`5f5ecf4`](https://github.com/LTplus-AG/ifc-lite/commit/5f5ecf49e821c6f03dcd99c5673eb49978b32d2c)]:
  - @ifc-lite/wasm@18.0.0
  - @ifc-lite/data@7.4.0

## 11.2.0

### Minor Changes

- [#14038](https://github.com/LTplus-AG/ifc-lite/pull/14038) [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580) Thanks [@louistrue](https://github.com/louistrue)! - Run parallel geometry on pages without shared memory. Hosts can supply classic workers and WASM bytes or a compiled module. Custom pools can share a single structured-cloneable geometry pre-pass.

### Patch Changes

- [#13966](https://github.com/LTplus-AG/ifc-lite/pull/13966) [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40) Thanks [@louistrue](https://github.com/louistrue)! - Group symbolic, alignment and grid parsing on the same bridge engine while preserving frame selection and recovery after a WebAssembly trap.
- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1)]:
  - @ifc-lite/data@7.3.1

## 11.1.0

### Minor Changes

- [#13589](https://github.com/LTplus-AG/ifc-lite/pull/13589) [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d) Thanks [@louistrue](https://github.com/louistrue)! - Support per-solid GPU tessellation flag readback during compute and GPU-side removal of rejected entities' index ranges before scene adoption.
  
  Accept an IFGP class mask at load time. Products with a solid outside the mask stay in the CPU meshing pipeline.

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13790](https://github.com/LTplus-AG/ifc-lite/pull/13790) [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998) Thanks [@louistrue](https://github.com/louistrue)! - Internal: split `IfcLiteBridge` into an engine base and the parse and export operations. Public methods are unchanged. `IfcLiteBridge` now extends an unexported `IfcLiteBridgeEngine` base, which keeps the handle private and gives subclasses a read-only `protected` `ifcApi` getter plus `protected` `isWasmRuntimeError` and `recordWasmRuntimeTrap`, where they were `private` before.

- [#13770](https://github.com/LTplus-AG/ifc-lite/pull/13770) [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20) Thanks [@louistrue](https://github.com/louistrue)! - Replace the package's last five `as unknown as` casts with checked reads and real types: host broadcasts check for `dispatchEvent` and `CustomEvent` in one shared helper, worker posts go through one `self.postMessage` helper, and the flat-batch packer clears packed meshes through a type that admits the cleared arrays. Successful posts and broadcasts are unchanged. A worker realm without `self.postMessage` now fails with one named error instead of a native TypeError.

- [#13813](https://github.com/LTplus-AG/ifc-lite/pull/13813) [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3) Thanks [@louistrue](https://github.com/louistrue)! - Move the geometry worker's IfcAPI state replay (engine switches, entity index and pre-pass columns) into an internal module. Worker behaviour is unchanged.

- [#13825](https://github.com/LTplus-AG/ifc-lite/pull/13825) [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1) Thanks [@louistrue](https://github.com/louistrue)! - Keep shard scanning, style resolution and their timeout fallbacks together for each parallel geometry load. Cancel each phase timer when its work finishes.
- Updated dependencies [[`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30)]:
  - @ifc-lite/data@7.3.0
  - @ifc-lite/wasm@17.1.0

## 11.0.0

### Major Changes

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

### Minor Changes

- [#13223](https://github.com/LTplus-AG/ifc-lite/pull/13223) [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04) Thanks [@louistrue](https://github.com/louistrue)! - Add zero-hydration compact-shell position/index decoding and exact-bounds accumulation (`@ifc-lite/geometry/compact-shell`), zero-materialization `Scene.getInstancedClashSnapshot()` (`@ifc-lite/renderer`), spatial-hash clash clustering, and `ClashChunkWorker`-backed `WasmKernel` (`@ifc-lite/clash`).

- [#12962](https://github.com/LTplus-AG/ifc-lite/pull/12962) [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8) Thanks [@louistrue](https://github.com/louistrue)! - Speed up click-to-first-visible-geometry across cold loads, warm reloads, and large models:
  
  - `@ifc-lite/geometry`: add `@ifc-lite/geometry/scout` subpath (`prewarmGeometryWorkers`, `releaseWarmGeometryWorkers`, `startPrefixGeometryScout`), opt-in `GeometryProcessorOptions.deferMainThreadInit` to skip eager main-thread WASM init on parallel worker-pool loads, standby worker handoff in `processParallel`, and HTML boot `WebAssembly.Module` adoption in `compileSharedWasmModule`.
  - `@ifc-lite/renderer`: add opt-in `prewarmAdapterWithTimeout` GPUDevice prewarm, initialize secondary pipelines/overlays/picker lazily, hoist and layout-mask `DrawStream` pipelines across model swaps, and support `RenderOptions.deferPostPasses` to skip speculative shader compiles while loading.
  - `@ifc-lite/viewer`: add HTML boot WASM `compileStreaming` prewarm plugin, synchronous single-`.ifc` pick routing, speculative prefix scout with direct GPU upload and clean authoritative/cache handoff, deferred WebGL context teardown during loads, and targeted store selectors in `ViewportContainer`.

- [#13000](https://github.com/LTplus-AG/ifc-lite/pull/13000) [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140) Thanks [@louistrue](https://github.com/louistrue)! - Add out-of-core geometry primitives (pure-JS LZ4 block codec `lz4-block`, random-access block-compressed `ByteSource` `blocked-source`, 1 MiB-aligned streaming file-shard scanner `shard-file-scan`, SAB radix-sorted index stitching `shard-stitch-index`, packed multi-record `installSparseIds` and monotonic skip-sort in `out-of-core`, bounded-arena OOC worker sizing in `worker-count`, and a 96 MiB default arena for out-of-core loads of 512 MiB or more). Out-of-core ingest stays off unless `outOfCore`, `?perf.ooc=1` or `__IFC_LITE_OOC = 1` arms it.

- [#13015](https://github.com/LTplus-AG/ifc-lite/pull/13015) [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b) Thanks [@louistrue](https://github.com/louistrue)! - Export `readOutOfCoreBudgetBytes`, `planLoadWorkerCount`, and `BlockedSourceTransfer`, and forward `file` / `onBlockedSource` options through `GeometryProcessor.processAdaptive` and `processParallel`.

- [#13138](https://github.com/LTplus-AG/ifc-lite/pull/13138) [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb) Thanks [@louistrue](https://github.com/louistrue)! - Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass plans content keys only for models with at most 200,000 occurrence jobs. Key hashing runs serially on the pre-pass worker and each plan stage dispatches only once hashed, so a very large model of small elements streamed at hashing speed instead of meshing speed. Past the cap the pre-pass emits its jobs exactly as with key planning off (no `global-key-plan` events, no `planIndex`), and its `prepass-columns` event carries the new optional `globalPlanSkipped: 'job-cap'` field. The geometry pool then leaves the plan unarmed (mapped-item counts included), reports it as not applied, records a `prepass.keyPlanSkipped` trace milestone, and adds the reason as `globalPlanSkipped` to its `complete` event.

- [#13182](https://github.com/LTplus-AG/ifc-lite/pull/13182) [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6) Thanks [@louistrue](https://github.com/louistrue)! - Add lazy IFGP v1 binary decoding, on-demand GPU batch CPU readback (`readbackGpuBatchesAsMeshData`), `Scene.removeGpuTessellatedModel`/`getGpuTessellatedBatches`/`getGpuTessellatedEntityIds`, worker/main-thread `gpuParametric` forwarding in `@ifc-lite/geometry`, and end-to-end viewer streaming/picking/recovery/export integration behind `PERF_FLAGS['gpuTessellation']`.

### Patch Changes

- [#13275](https://github.com/LTplus-AG/ifc-lite/pull/13275) [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed) Thanks [@louistrue](https://github.com/louistrue)! - Extract shared single-read WASM mesh/texture reader (`wasm-mesh-reader`) with atomic batch staging, fix duplicate WASM texture getter reads and `repeatS`/`repeatT` preservation in `worker-mesh-texture`, and tighten typing in `geometry-coordinate`, `geometry.worker`, `node-wasm-bytes`, `worker-trace`, and `ifc-lite-bridge` with no public API change.

- [#13277](https://github.com/LTplus-AG/ifc-lite/pull/13277) [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa) Thanks [@louistrue](https://github.com/louistrue)! - Extract geometry worker message protocol types (`geometry-worker-protocol`) from `geometry.worker` and mesh-simplification/KMZ packing helpers (`mesh-simplify-kmz`) from `GeometryProcessor`, eliminating remaining `as unknown as` / `any` escape hatches and an unused static field with no public API change.

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13126](https://github.com/LTplus-AG/ifc-lite/pull/13126) [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140) Thanks [@louistrue](https://github.com/louistrue)! - `processAdaptive` records a `geometry.noWorkerPool` milestone on its `trace` when a load takes a route without the geometry worker pool (small files, or no worker pool available). Loads without a trace are unchanged.

- [#13010](https://github.com/LTplus-AG/ifc-lite/pull/13010) [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26) Thanks [@louistrue](https://github.com/louistrue)! - Wire sparse-arena pre-pass, compressed file-shard out-of-core streaming, and demand-driven locality chunk dispatch in the parallel geometry pool.

- [#12447](https://github.com/LTplus-AG/ifc-lite/pull/12447) [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC metallic and roughness in GLB exports, including exports from the viewer's loaded meshes.

- [#13121](https://github.com/LTplus-AG/ifc-lite/pull/13121) [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84) Thanks [@louistrue](https://github.com/louistrue)! - Behind `perf.globalInstancing`: the first frame no longer waits for the global instance plan. The streaming pre-pass used to hash the content key of every job before it dispatched the first one. It now plans in doubling stages: the first 1024 jobs are hashed, planned from their own keys and dispatched at once, and each later stage is hashed while the workers mesh the one before. A key is planned from the stage at which its count reaches the gate, and it keeps its index. Members in earlier stages stay flat (fewer than eight per key). The plan still depends only on the file. The documented event order holds: `global-key-plan` still precedes the first `jobs` event, now with the first wave's (provisional) counts, and a new `global-key-plan-complete` event (`keys`, `plannedJobs`, `firstWaveMs`, `planMs`) closes the staged plan after the last planned `jobs` event (unplanned type-geometry jobs may follow); `planIndex` on each `jobs` event is unchanged (`docs/api/wasm.md`). A held pool (a source of at least 512 MiB meshed by one worker, [#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)) still delivers its first jobs only after the whole pre-pass, so its first frame still waits for the full plan. An exact load under the plan whose first arrivals are instanced only now publishes a first frame and frames the camera while it streams, as the retained kernel does; flat geometry that follows keeps that camera (and any move the user made), and the completion refit frames both unless the user moved the camera (then it updates the bounds only). Before, an all-instanced scene showed nothing framed until its stream ended.

- [#13507](https://github.com/LTplus-AG/ifc-lite/pull/13507) [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f) Thanks [@louistrue](https://github.com/louistrue)! - Extract stateless AABB bounds and vertex shifting helpers from `coordinate-handler.ts` into `coordinate-bounds.ts`.

- [#13516](https://github.com/LTplus-AG/ifc-lite/pull/13516) [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63) Thanks [@louistrue](https://github.com/louistrue)! - Extract Tauri streaming and packed-shard orchestration from `native-bridge.ts` into `native-bridge-streaming.ts` and remove its `as unknown as` cast.

- [#13550](https://github.com/LTplus-AG/ifc-lite/pull/13550) [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f) Thanks [@louistrue](https://github.com/louistrue)! - Extract main-thread WASM pre-pass/streaming helpers into `geometry-wasm-streaming.ts` and `StreamingGeometryEvent` types into `geometry-processor-events.ts`.

- [#13192](https://github.com/LTplus-AG/ifc-lite/pull/13192) [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617) Thanks [@louistrue](https://github.com/louistrue)! - Carry the IFC appearance style through flat and instanced meshes so Render can apply authored transmission and reflection.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0), [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b), [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb), [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011), [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9), [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a), [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a), [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16), [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0), [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d), [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4), [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4), [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07), [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9)]:
  - @ifc-lite/wasm@17.0.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/wasm-lifecycle@0.3.1
  - @ifc-lite/load-trace@0.4.1

## 10.1.0

### Minor Changes

- [#12759](https://github.com/LTplus-AG/ifc-lite/pull/12759) [`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded) Thanks [@louistrue](https://github.com/louistrue)! - Compact-geometry loads now write the warm-reopen cache. They write the scene snapshot under the rules every snapshot follows, such as an untextured scene with a zero model translation. One of those rules, that the stream put meshes into buckets, is one a compact load can fail: an all-paged load puts none there. One rule is new: the compact pages must have settled by the finalize. A reopen draws the meshes the cold load kept on compact pages from compact pages again, without decoding them to f32; meshes the cold load moved into buckets come back in the snapshot's bucket batches, as before.
  
  - `@ifc-lite/cache` format v29: a geometry chunk that holds a compact mesh carries the new `GeometryChunkFlags.CompactRows` and stores each compact mesh as its GPU records (12-byte quantized vertices and u16 indices), read back as a compact mesh. Every other chunk is laid out as in v28. The viewer's cache key carries the format version, so it never opens an older entry and caches a fresh v29 one; this release does not make `BinaryCacheReader` refuse older formats.
  - `@ifc-lite/renderer`: a finished-scene snapshot can now be captured from a scene that draws compact pages. Beyond the existing capture conditions, which include bucket pieces from the stream, nothing may still be queued for or leaving the pages at the finalize. It holds the bucket batches only. A hydrating reopen queues its compact meshes for pages again, keeping the verdicts the cold load reached.
  - `@ifc-lite/renderer` (breaking): `SceneSnapshot` has a new required `paged` field and `SceneSnapshotBatch` a new required `pieceIndexCounts` field, and the snapshot format moves to revision 4. Hydration now matches the reopen's meshes to the snapshot by structure, not just by count: compact meshes by their sorted `[expressId, vertexCount, indexCount]`, and bucket pieces by entity at each position plus each piece's index count. It refuses on any mismatch. Contents are not compared, so a caller must hydrate a snapshot only with the meshes it was captured from. The viewer does: it attaches a snapshot only to the cache write it was captured with (compare-and-set on that write's `createdAt` and `fullSourceHash`), and a reopen decodes its meshes from that same record. Older snapshots are refused, and a reopen of one falls back to the mesh cache.
    Migration: code that builds a `SceneSnapshot` itself adds `paged` (sorted `[expressId, vertexCount, indexCount]` triples of the compact meshes left on pages; `new Uint32Array(0)` when there are none) and, per batch, `pieceIndexCounts` (each piece's index count, parallel to `expressIds`). Snapshots captured by `Scene` already carry both.
  - `@ifc-lite/viewer`: a compact load is cacheable and keyed apart (`-cg`), so a load with compact geometry off never reads its entry.
  - `@ifc-lite/viewer`: after a scene-snapshot reopen, Home frames the box the original load framed (type-hidden elements left out) instead of the full scene box, so it matches a fresh load.
  - `@ifc-lite/geometry/compact`: `compactDecodedArrays(mesh)` reports the f32 arrays a compact shell has decoded and keeps, without decoding it, so a memory budget can count them.

- [#12570](https://github.com/LTplus-AG/ifc-lite/pull/12570) [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in sampled room occupancy, shared-wall inference, and stair and ramp endpoints. Spatial routing can traverse eligible vertical connectors alongside hosted doors.

### Patch Changes

- [#12686](https://github.com/LTplus-AG/ifc-lite/pull/12686) [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db) Thanks [@louistrue](https://github.com/louistrue)! - The 2D plan symbol extraction now reads a representation in a `Plan` context, or of type `Annotation2D`, whatever its identifier. Bonsai writes a window's plan symbol as `'Body'` / `Annotation2D` in a Plan subcontext, so those symbols were skipped and the windows drew no authored symbol. Representations identified Plan, Annotation, FootPrint or Axis are read as before.
- Updated dependencies [[`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3)]:
  - @ifc-lite/wasm@16.0.0

## 10.0.0

### Major Changes

- [#12387](https://github.com/LTplus-AG/ifc-lite/pull/12387) [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7) Thanks [@louistrue](https://github.com/louistrue)! - The LandXML terrain export (`exportLandXmlTerrain`) no longer merges terrains whose coordinate systems disagree. It used to write one `CoordinateSystem` whenever their `IfcProjectedCRS` had the same `Name`, `GeodeticDatum` and `VerticalDatum`, so two UTM zones under one name, or compound CRSs that differ only in their height code (`EPSG:2056+5728` and `EPSG:2056+5703` in `Description`), were written as one and one terrain landed in the wrong frame.
  
  The declaration is now compared exactly on `Name`, `GeodeticDatum`, `VerticalDatum`, `MapProjection`, `MapZone`, and the IFC4X3 `IfcWellKnownText` (one terrain having one and the other none also counts). `MapUnit` is compared as the resolved unit, so an omitted `MapUnit` (which IFC reads as the project unit) and an explicit metre in a metre project still merge. `Description` is free text and counts only when both state a compound as their whole value (`EPSG:<h>+<v>`, `EPSG:<h>+EPSG:<v>` or the OGC compound URN) and the codes differ. Any difference refuses the export with `TERRAIN_REFUSED`, naming both terrains and the attribute. The error quotes both values, except when two WKT definitions differ: it then names the terrains but not the WKT text. A single terrain is written exactly as before.
  
  **Migration:** a selection that exported before can now fail if its terrains' CRS declarations differ in any of those attributes. Export each terrain on its own (one `exportLandXmlTerrain` call per product id, or one per group of terrains with the same declaration). If the declarations mean the same CRS, make them identical in the IFC.

### Minor Changes

- [#12569](https://github.com/LTplus-AG/ifc-lite/pull/12569) [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767) Thanks [@louistrue](https://github.com/louistrue)! - Expose hosted door topology and minimum-door routes from IFC STEP models. Door evidence includes inferred rooms and authored boundary references, and route queries exclude disputed pairs. Routing requires clear passage through the host, and found and missing routes report whether the door analysis reached its work limit.

- [#12506](https://github.com/LTplus-AG/ifc-lite/pull/12506) [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632) Thanks [@louistrue](https://github.com/louistrue)! - Expose `canRunWorkerPool()` so hosts can use the same worker capability check as adaptive geometry processing.

### Patch Changes

- Updated dependencies [[`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`63b0cef`](https://github.com/LTplus-AG/ifc-lite/commit/63b0cef669d38ea692e49db9d21bd16734caa2c3), [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767)]:
  - @ifc-lite/wasm@15.0.0

## 9.1.0

### Minor Changes

- [#12231](https://github.com/LTplus-AG/ifc-lite/pull/12231) [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export <file> --format geoparquet --out footprints.parquet` writes a GeoParquet 1.1
  file: one row per entity with its plan footprint as WKB (`Footprint`) and `FootprintBbox`, in map
  coordinates when the model's `IfcMapConversion` resolves to an EPSG CRS, else IFC world metres.
  The CRS, or a warning saying why there is none, goes to stderr. A model with no footprint is
  refused. The writer is the Rust BOS footprint exporter, shipped as its own on-demand wasm
  (`@ifc-lite/wasm/geoparquet`, `exportGeoParquet`) and exposed as `exportGeoParquet` in
  `@ifc-lite/geometry`; the default engine and the `@ifc-lite/wasm/rhino` export payload are
  unchanged.

### Patch Changes

- [#12284](https://github.com/LTplus-AG/ifc-lite/pull/12284) [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/data` now exports the one way to yield to the event loop:
  `yieldForPaint()` (a `setTimeout(0)` timer while the tab is visible or there
  is no document, `yieldToTask` while hidden), `yieldToEventLoop()`
  (`scheduler.yield()` where available, else a MessageChannel task or the
  fallback passed in), `yieldToTask()` (a MessageChannel task
  that lets queued React renders run first) and `yieldToTimer()` (a plain
  `setTimeout(0)`, for steps that must run after a queued timer). The local
  copies and inline `setTimeout(0)` yields across these packages now call them.
  
  Yields that used `setTimeout(0)` and now call `yieldForPaint` behave as before
  in a visible tab, in Node and in workers, but no longer slow to one yield per
  second in a hidden tab. The clash kernel and the viewer's model-open check keep
  a plain timer (`yieldToTimer`) because they depend on timer order, so their
  hidden-tab pace is unchanged. The native geometry stream and
  `buildSpatialIndexAsync` keep their exact previous yields (the stream still
  falls back to a timer where `scheduler.yield` is missing, as in WebKit Tauri
  shells). The native Tauri bridge no longer leaks a MessagePort per yield.
  `@ifc-lite/rules`' `yieldToEventLoop` export is now a re-export of the shared
  helper; in Node it uses a MessageChannel instead of `setImmediate`.
- Updated dependencies [[`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`f961878`](https://github.com/LTplus-AG/ifc-lite/commit/f96187893032cea9f8dd5ff9e4d05d64f742dae8), [`8fc9e9f`](https://github.com/LTplus-AG/ifc-lite/commit/8fc9e9ff3efeb1a5aa2f4929211afadeeaa9ba71), [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895), [`8a195ae`](https://github.com/LTplus-AG/ifc-lite/commit/8a195ae3c5839a8ed7aec300fe168032c8088488)]:
  - @ifc-lite/wasm@14.2.0
  - @ifc-lite/data@7.2.0

## 9.0.1

### Patch Changes

- [#11907](https://github.com/LTplus-AG/ifc-lite/pull/11907) [`a217848`](https://github.com/LTplus-AG/ifc-lite/commit/a217848a4dc9870299308f78f7cde98caa06d0db) Thanks [@louistrue](https://github.com/louistrue)! - A compact mesh decoded back to f32 (a page group moved to the bucket path, or a consumer reading its arrays) shares a vertex between corners that read the same record and the same normal, instead of returning three vertices per triangle. Positions and normals are unchanged, so it shades and picks the same, but it no longer takes more memory than its f32 source did. Records from encoders without orientation modes still decode unwelded.
- Updated dependencies [[`a217848`](https://github.com/LTplus-AG/ifc-lite/commit/a217848a4dc9870299308f78f7cde98caa06d0db)]:
  - @ifc-lite/wasm@14.0.1

## 9.0.0

### Major Changes

- [#11579](https://github.com/LTplus-AG/ifc-lite/pull/11579) [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9) Thanks [@louistrue](https://github.com/louistrue)! - `?compactGeom` (off by default) comes much closer to what the f32 load draws, and keeps its memory win. It still differs where buckets draw LOD1 (compact pages have none yet) and where the f32 path keeps a whole batch exact ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)):
  
  - Quantized bucket batches now place their frame origin on the 2^-9 m lattice, so a vertex lands on the same 2^-10 m node whether it is drawn from a bucket or from a compact page. Before, the bucket lattice was offset by an arbitrary sub-step, which moved edges and flipped near-coplanar faces between the two paths.
  - A thin solid whose entire thickness would round to one lattice node stays f32 in ordinary buckets. Compact pages try a finer lattice for the same solid.
  - Compact meshes that arrive while the renderer is still probing its quantized pipelines wait, still compact, instead of being decoded to the bucket path for good. Paging no longer depends on how fast that probe finishes.
  - The spatial index and the symbolic-annotation fill lookup read a compact mesh's row (its box, its counts) instead of its arrays, which decoded every compact mesh of a load and kept the decode.
    The new `compactMeshBounds` export from `@ifc-lite/geometry/compact` reads the bounds without materializing the mesh.
    Callers that construct `CompactPayload.table` directly must append the source vertex count as the seventh value of every row. Regenerate stored six-column payloads before passing them to `compactRow`.
  - The wasm compact encoder writes each mesh's source vertex count, so the camera fit weighs a compact mesh as the f32 load weighs it, and the outlier trim drops the same far meshes.
    The WASM compact table grows from six to seven columns. Upgrade the geometry worker alongside WASM. Earlier workers assume a six-column stride and misread multi-mesh batches with the new encoder.

### Minor Changes

- [#11529](https://github.com/LTplus-AG/ifc-lite/pull/11529) [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595) Thanks [@louistrue](https://github.com/louistrue)! - The global instance plan (`perf.globalInstancing`, off by default) can be ramped. A host can set `GeometryProcessor.globalInstancing` to its own decision for the plan (for example a staged rollout) and hear each worker-pool load's decision through `onGlobalInstancingDecision`; `globalInstancingApplies` is exported. The worker pool decides the plan once per load, so a flag that changes mid-load cannot split the pre-pass request from its columns. The viewer resolves the flag for its own load processor (global, URL param, then the `perf-global-instancing` PostHog flag), reports the pool's decision as the telemetry arm, and still joins the keyed records of a snapshot cached under the plan for a user outside the ramp.

- [#11861](https://github.com/LTplus-AG/ifc-lite/pull/11861) [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092) Thanks [@louistrue](https://github.com/louistrue)! - Server-processed models keep their instancing in the viewer. The server already sends each repeated shape once (`parquet_layout=shared-shapes`, and `stream_shapes=cross-batch` on the stream), but the client copied that shape into one flat mesh per occurrence, so a processed model reached the GPU with several times the triangles of a local parse of the same file.
  
  - `@ifc-lite/server-client`: a new decode-only `sharedShapes` option on `parseParquet` and `parseParquetStream` returns rows that share a vertex block as `shared_shapes` (one block and its occurrences, each with its `origin` and rotation) instead of copies in `meshes`. Off by default; `decodeParquetGeometryShapes` is the blob-level entry point. Payloads without shared blocks, such as `-parquet-v5` caches, decode to the same flat meshes as before.
  - `@ifc-lite/geometry`: `encodeInstancedShard` writes the IFNS instanced-shard format from TypeScript (the same bytes and version rules as the Rust encoder).
  - Viewer: shared shapes become IFNS shards on the same queue a local parse feeds, under the local partition's rules (opaque, occurrence geometry, not a class with a whole-class toggle, at least 8 occurrences model-wide). Everything else is drawn flat as before. Like a local parse's, `totalTriangles` and `totalVertices` of a processed or server-parsed model now count flat meshes only, so a host reading them (for example the embed's `GET_MODEL_INFO` triangle count) sees lower numbers for models with repeated shapes.
  
  A processed model that now carries GPU instancing is refused by federation RTC convergence (`convergeGeometryOntoRtcAnchor`), exactly as a local parse with instancing already is: its instanced occurrences are renderer-owned and cannot be moved with the flat meshes, so such a model stays in its own frame and is reported as not converged. A processed model with no repeated shapes converges as before.

### Patch Changes

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): each encoded row carries its first source vertex (`anchors`), where the f32 load takes a mesh's spatial chunk, so pages group meshes by the same buckets even within half a lattice step of a chunk plane. Payloads from an older wasm build, without anchors, keep working (the first record decides, as before).

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): pages take the decisions of the bucket batches they stand in for. At the end of a stream each page is rewritten bucket by bucket and gets a LOD1 range per bucket, clustered from its own records with the bucket's cell size. The draw loop culls each part and picks its LOD on the bucket's box. Meshes whose bucket would stay exact f32 ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068), or wider than the lattice range) move to buckets. Nothing changes with compact geometry off.
  
  Compact LOD1 uses the authored corner normals retained by the encoder. Older payloads keep full detail. A stream reconciles each bucket that receives f32 meshes, including when an edit moves another mesh during the same stream.

- [#11889](https://github.com/LTplus-AG/ifc-lite/pull/11889) [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default) shades faces on the same side as the f32 path, across hard edges too. A welded vertex used to store the sum of its corners' normals. The renderer orients a face by that normal wherever its screen-space derivatives are unreliable, so faces next to a hard edge could light from the wrong side. Each record now stores one authored corner normal, and its low bit says whether the triangles that vertex leads take that normal alone or interpolate it. Triangles keep their corner order, so depth ties between coincident faces fall as on the f32 path, and each triangle's first corner leads it. When that corner's shared vertex cannot lead a flat triangle, the corner draws from a vertex of its own. Smooth corners weld only with corners that store the same normal.
  
  **Breaking (`@ifc-lite/wasm`):** `MeshCollection.encodeCompact(cellSize)` without the new `format` argument now returns an empty batch instead of encoded meshes; pass `format` 2 to get records in the new layout (see docs/api/wasm.md, "Compact LOD normals"). Payloads from this encoder carry `normalModes`. Pages of older payloads keep reading their records as welded sums. `MeshCollection.encodeCompact(cellSize, format)` writes records only for a caller that asks for this format (2): a call without it, as an older `@ifc-lite/geometry` makes, now returns an empty batch and leaves the meshes on the f32 path instead of handing it records it would misread. A host that turns compact geometry on needs `@ifc-lite/renderer` and `@ifc-lite/geometry` from this release together. Nothing changes with compact geometry off: only full-detail draws of pages with `normalModes` pass first instance 1, which is the signal the shader reads.

- [#11541](https://github.com/LTplus-AG/ifc-lite/pull/11541) [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d) Thanks [@louistrue](https://github.com/louistrue)! - Out-of-core geometry ingest can be ramped through PostHog (`perf-ooc`) and stays off by default. `GeometryProcessor` and `processParallel` take the host's decision for one load (`outOfCore`; unset, the explicit `?perf.ooc` / `__IFC_LITE_OOC`) and report whether that load's pool meshed out of core (`onOutOfCoreDecision`). The viewer hands the ramp to the first attempt of its own primary load only (a federated add and a resource retry follow the explicit flag alone), and the `perf_flags` telemetry arm reports what the current primary load's pool ran: a small file, a cache or server load, or a file the arena cannot serve reports off.

- [#11596](https://github.com/LTplus-AG/ifc-lite/pull/11596) [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a) Thanks [@louistrue](https://github.com/louistrue)! - Out-of-core geometry ingest (`?perf.ooc`, off by default) keeps the parallel sharded pre-pass instead of falling back to the single-worker scan, so its first frame is no longer later than the whole-file path's. Each shard scan copies only its own byte range plus a margin of at most 64 MiB into the worker, instead of the whole file into every worker (on a file of a few tens of MiB that window can reach the end of the file for one worker), the sharded pre-pass emits the sparse facts, its sorted entity index and the styles itself, and out-of-core ingest now applies only past the small-file tier (10 MiB), where the workers' file copies it removes are worth it.
- Updated dependencies [[`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`74b0c13`](https://github.com/LTplus-AG/ifc-lite/commit/74b0c13f5ee7c94c991b14c3f649c0a76d28f7a6), [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16)]:
  - @ifc-lite/wasm@14.0.0
  - @ifc-lite/data@7.1.0

## 8.4.0

### Minor Changes

- [#11424](https://github.com/LTplus-AG/ifc-lite/pull/11424) [`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104) Thanks [@louistrue](https://github.com/louistrue)! - Compact GPU records, end to end and off by default. With `ProcessParallelOptions.compactCellSize` (or `GeometryProcessor.compactCellSize`) set, the geometry workers encode eligible flat meshes as final 12-byte quantized vertices and such a mesh arrives with `MeshData.compact`; its `positions`, `normals` and `indices` decode from the records on first read, so existing consumers keep working. The new `@ifc-lite/geometry/compact` subpath holds the small helpers for these meshes and `loadCompactGeometry()`, which fetches the record decoder on demand; a host awaits it, and the renderer's `loadCompactPages()` for its page code, before asking for compact records, so neither is in a bundle's eager path. The renderer uploads compact meshes into u16 pages without reading a vertex where that is exactly what its bucket path would draw, and moves them back to buckets before any edit, move, recolour or release. `BatchedMesh.indexFormat` names a batch's index width. Nothing changes unless a host passes a cell size.

- [#11390](https://github.com/LTplus-AG/ifc-lite/pull/11390) [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9) Thanks [@louistrue](https://github.com/louistrue)! - Add the opt-in global instance plan (`?perf.globalInstancing=1`, off by default). With the flag on, the worker pool asks the pre-pass to plan repeated geometry once per model and arms each worker with that plan, re-arming it after an engine rebuild. The instanced-shard decoder reads the `IFNL` key trailer (`DecodedInstancedShard.templateKeys`). The renderer joins records that share a key into one growable template per model, so each repeated geometry is one template and one draw. A keyed slot only opens while its model sits at the identity pose. It is sealed to an ordinary template before the model moves or the device is recovered; later records of that model upload per shard as before. With the flag off nothing changes.

- [#11470](https://github.com/LTplus-AG/ifc-lite/pull/11470) [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011) Thanks [@louistrue](https://github.com/louistrue)! - The global instance plan (`?perf.globalInstancing=1`) now applies only to sources of at least `GLOBAL_INSTANCING_MIN_BYTES` (10 MiB, the viewer's uncached small-file tier). Smaller files keep the per-batch instancing decision on every path, so the flag no longer turns off the viewer's small-file fast path. The renderer joins keyed instanced records by default, because only the plan writes them. Before, only the viewer's shard drain turned the join on, so a warm reopen that adopted a scene snapshot drew one template per record instead of the cold load's joined templates. Every upload path now draws keyed shards alike. Setting `scene.keyedInstancing.enabled = false` opts out (the viewer does so on an explicit `?perf.globalInstancing=0`), and `Scene.hasKeyedTemplates()` reports whether a model in the scene received keyed shards.

- [#11478](https://github.com/LTplus-AG/ifc-lite/pull/11478) [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6) Thanks [@louistrue](https://github.com/louistrue)! - Out-of-core geometry ingest, off by default. With `?perf.ooc=1` (or `globalThis.__IFC_LITE_OOC = 1`) a geometry worker holds neither the source file nor an entity index of its own: it keeps a bounded sparse arena inside wasm and, before each batch, reads the byte ranges of the records that batch's reference closure needs from the shared source buffer, resolved against the one shared index. Each worker then holds an arena that is dropped once a batch leaves it over budget (`?perf.oocBudgetMb`, 192 MiB by default) instead of a copy of the file plus an index. A load stays on the whole-file path where the arena could not give the same output (`mergeLayers`, the global instance plan, a file with annotation fill areas or reused entity ids). Meshes and instancing shards are byte-identical to the whole-file path. `@ifc-lite/wasm` gains the sparse-source API this drives (`sparseBegin`, `sparseExpand`, `sparseInstall`, `sparseMarkAbsent`, `sparseTakeMisses`, `sparseSetInverseEdges`, `sparseInvalidateDerived`, `sparseReset`, `sparseStats`, `sparseEnd`), `processGeometryBatchSparse`, `processGeometryBatchPartitionedSparse`, and `setEmitSparseFacts` for the pre-pass `sparse-facts` event. Nothing changes unless the flag is set.

- [#11161](https://github.com/LTplus-AG/ifc-lite/pull/11161) [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `Drawing2DGenerator.generate`, and with it `generateFloorPlan` and `generateSection`, no longer cuts type-library geometry: `IfcWallType`, `IfcDoorType` and other representation maps meshed at the origin (`geometryClass` 1 and 2) are left out by the rule the viewer's Model view applies. A file with no placed elements still draws its orphan type geometry. The rule now lives in `@ifc-lite/geometry/geometry-class` as `selectModelMeshes` and `isModelViewGeometryClass`, and the viewer uses it from there.

### Patch Changes

- Updated dependencies [[`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`a9483ae`](https://github.com/LTplus-AG/ifc-lite/commit/a9483ae86580d34d0cdc3cc1f67484736a7c1a8a), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`bc0ed4e`](https://github.com/LTplus-AG/ifc-lite/commit/bc0ed4ea86766bd88806f4f1bc448591bde74613), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a)]:
  - @ifc-lite/wasm@13.1.0

## 8.3.0

### Minor Changes

- [#10736](https://github.com/LTplus-AG/ifc-lite/pull/10736) [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e) Thanks [@louistrue](https://github.com/louistrue)! - Version geometry diagnostics as schema 6 when silent rectangular cuts are measured by surface area and volume. Older payloads retain their triangle-count semantics. When a browser load combines diagnostic batches from both versions, only measured batches contribute to the schema 6 count. The WASM pipeline diagnostics report publishes the same measured count as schema 2.

### Patch Changes

- [#9466](https://github.com/LTplus-AG/ifc-lite/pull/9466) [`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20) Thanks [@louistrue](https://github.com/louistrue)! - Bound how long one worker owns a heavily repeated geometry key. After a run of 4,096 jobs, route the key to the worker with the fewest assigned affinity jobs; retain sticky routing and round-robin assignment for smaller keys. This prevents one repeated geometry from pinning almost an entire model to one worker.

- [#9386](https://github.com/LTplus-AG/ifc-lite/pull/9386) [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef) Thanks [@louistrue](https://github.com/louistrue)! - Report representation work-budget refusals separately from unsupported or failed geometry, including the budget, limit, demand and affected product/source identity.
- Updated dependencies [[`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca)]:
  - @ifc-lite/wasm@13.0.0

## 8.2.0

### Minor Changes

- [#10388](https://github.com/LTplus-AG/ifc-lite/pull/10388) [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d) Thanks [@louistrue](https://github.com/louistrue)! - Export a model's buildings as CityJSON 2.0 or CityJSONSeq, the first GIS-native export. Each `IfcBuilding` becomes a `Building` (an `IfcBuilding` decomposing another becomes a `BuildingPart`). It gets an LoD0 footprint, the exact outline of its elements' vertical projection, and an LoD1 block extruded from it, a closed `Solid` with ground, roof and wall semantics. Storeys become `BuildingStorey`, spaces `BuildingRoom`, and elements `BuildingConstructiveElement`, `BuildingInstallation` or `BuildingFurniture`; rooms and elements carry their IFC body geometry at LoD3. Attributes carry `GlobalId`, `Name`, the IFC class, common property sets, `measuredHeight`, `yearOfConstruction`, and Swiss `EGID` / `EGRID` identifiers when a property set holds them.
  
  With one `IfcMapConversion` to an EPSG-named `IfcProjectedCRS`, coordinates are written in that CRS through the full conversion (offsets, rotation, scale, IFC4X3 per-axis factors), and `metadata.referenceSystem` names it. Otherwise the model is written in local metres with a warning and no reference system. Vertices are integers on a millimetre grid by default. A model without an `IfcBuilding` is refused with `CITYJSON_REFUSED:`.
  
  All lengths (coordinates, `measuredHeight`, storey `Elevation`) are in the output CRS's unit. Same-named property sets on one object are merged, with a warning on a conflicting property. A footprint ring that touches itself is split into valid rings instead of dropped. A millimetre project with a metre map unit and no `IfcMapConversion.Scale` stays local, and the warning (shared with the LandXML terrain export) names both units and the `Scale` to set.
  
  The writer ships in the separate export payload (`@ifc-lite/wasm/rhino`, loaded on first use like the Rhino scene builder), so the default engine wasm does not grow. The whole document is built in memory; very large models (around 10 million triangles) will not export.
  
  New: `exportCityJson(bytes, { scale, elementGeometry, sequence })` in `@ifc-lite/geometry` and on `@ifc-lite/wasm/rhino`, `CITYJSON_REFUSED`, `cityJsonRefusalReason`, the `CityJsonExport` and `CityJsonExportOptions` types, and `ifc-lite export --format cityjson|cityjsonseq [--scale STEP] [--blocks-only]`.

- [#9377](https://github.com/LTplus-AG/ifc-lite/pull/9377) [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3) Thanks [@louistrue](https://github.com/louistrue)! - A smaller engine for pages that only mesh IFC. `@ifc-lite/wasm/core` is the engine built without the exporters, LandXML, clash detection, point-cloud scan operations and PDF underlays; parsing, mesh streaming, styles and the 2D helpers are the same code, and every fixture meshes to identical bytes. Swap it in with an exact bundler alias of `@ifc-lite/wasm` to `@ifc-lite/wasm/core` (Vite: `{ find: /^@ifc-lite\/wasm$/, replacement: '@ifc-lite/wasm/core' }`); see the Geometry Processing guide. Both engine glues now export `ENGINE_BINARY_URL` (`null` for the full engine), and `@ifc-lite/geometry` compiles that binary for its shared module, so the aliased core glue is never handed the full binary. Without the alias nothing changes.

- [#9530](https://github.com/LTplus-AG/ifc-lite/pull/9530) [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73) Thanks [@louistrue](https://github.com/louistrue)! - A georeferenced model whose IfcSite placement repeats the map anchor in map units now gets its height corrected too, not just its horizontal position ([#9480](https://github.com/LTplus-AG/ifc-lite/issues/9480)). The site of a Vectorworks 2026 Update 7 export sits at 14 mm instead of 14 m, which used to leave the model 14 m low in the World view. The WASM pre-pass now publishes the IfcSite's world origin as a new optional `CoordinateInfo.siteOrigin` (IFC Z-up metres, before any RTC shift), and `CoordinateHandler.setWasmMetadata` takes it as an optional fourth argument. When ifc-lite detects the unit slip, the slipped part of the site's Z is added to the height, so the model lands at its authored elevation. The Georeferencing panel says whether the height was corrected. The cache format moves to v27 to carry `siteOrigin`, and older caches are rebuilt on load.

- [#9027](https://github.com/LTplus-AG/ifc-lite/pull/9027) [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5) Thanks [@louistrue](https://github.com/louistrue)! - GLB export can name element nodes by `GlobalId` ([#9011](https://github.com/LTplus-AG/ifc-lite/issues/9011)). With the new opt-in option, each IFC element becomes one node directly under the scene, named by its `GlobalId`, with that element's mesh parts as its children. A window's frame and glass, or a layered wall, are then one named node instead of several unrelated siblings, so tools that identify objects by node name (as IfcConvert's `--use-element-guids` output allows) can map a picked or loaded object back to its element. Each element node carries a copy of the scene root's translation and site rotation, so every part lands exactly where it does without the option, and geometry, accessors, materials and the binary chunk are unchanged. An element without a usable `GlobalId` keeps its own node, unnamed.
  
  The option is off by default, and output without it is unchanged. Turn it on with `ifc-lite export model.ifc --format glb --name-by-global-id --out model.glb`, the new trailing `nameByGlobalId` parameter of `GeometryProcessor.exportGlb`, the new wasm method `exportGlbNamedByGlobalId` (same parameters as `exportGlb`, whose signature is unchanged), or `GltfOptions::with_name_by_global_id(true)` in Rust. It applies to the in-memory GLB, the bounded large-model GLB and the multi-buffer `.gltf` alike.
  
  The glTF guide's metadata example no longer shows a node `name`: before this option, exported nodes never carried one.

- [#10120](https://github.com/LTplus-AG/ifc-lite/pull/10120) [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a) Thanks [@louistrue](https://github.com/louistrue)! - Inline point clouds can carry a double-precision origin ([#10029](https://github.com/LTplus-AG/ifc-lite/issues/10029)). `PointCloudAsset` has a new optional `origin` with the same contract as `MeshData.origin`: point i sits at `origin + chunk.positions[3i..3i+3]`, and `chunk.bbox` is relative to it. Absolute float32 positions put a cloud at national-grid coordinates (x = 2,600,000 m in Swiss LV95) on a 0.25 m grid; a producer that sets `origin` avoids that. The renderer uses the origin as the cloud's float64 placement, the path a streamed scan's decode origin already takes, so drawing, picking, snapping and fit-to-view keep millimetres. A cloud whose origin is not finite is skipped with a warning by `setPointClouds` and `addPointClouds` instead of failing the batch.
  
  Inline clouds now move with their model's meshes: the viewer's federation RTC re-base moves them through `origin` (including a model that holds only inline clouds), georeference alignment moves them same-CRS and cross-CRS, and a realign rollback restores them. A moved cloud gets `origin` set even if it had none. A missing (NaN) point stays missing and does not block the model's alignment; streamed scan descriptors are never moved. The 2D scan section places clouds through their origin too. Otherwise a cloud without an origin behaves as before. No reader sets `origin` yet: the IFCX reader narrows to float32 before an origin could be split off, so IFCX clouds load with absolute positions, and the Rhino `.3dm` adapter will adopt it in a follow-up.

- [#9419](https://github.com/LTplus-AG/ifc-lite/pull/9419) [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6) Thanks [@louistrue](https://github.com/louistrue)! - Add the `@ifc-lite/geometry/rhino-export` subpath so a worker can load `exportRhinoScene` without the package root.

- [#9482](https://github.com/LTplus-AG/ifc-lite/pull/9482) [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b) Thanks [@louistrue](https://github.com/louistrue)! - Export Rhino .3dm from the CLI (`--format 3dm`) and MCP (`export_3dm`). The scene builder ships as the separate `@ifc-lite/wasm/rhino` payload, loaded by `@ifc-lite/geometry`'s `exportRhinoScene` on first use, so the default engine wasm does not grow.

- [#8876](https://github.com/LTplus-AG/ifc-lite/pull/8876) [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in skipVoids geometry generation for gross hosts, preserving authored booleans and filling meshes.

- [#9535](https://github.com/LTplus-AG/ifc-lite/pull/9535) [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b) Thanks [@louistrue](https://github.com/louistrue)! - Add `createLifetime` to `@ifc-lite/wasm-lifecycle`: single-flight init with `idle`, `initializing`, `ready`, `failed` and `disposed` states and a generation. Concurrent `init()` calls share one attempt, a failed one is retried, and a `dispose()` makes an in-flight attempt stale, so its success is released instead of resurrecting the resource and its failure never touches the attempt that replaced it. `IfcLiteBridge` and the clash wasm init now use it.
  
  `GeometryProcessor` on the native (Tauri) path no longer builds a new platform bridge on every `init()` call: concurrent and repeated calls share one, `dispose()` now releases it (through the new optional `IPlatformBridge.dispose()`), an `init()` overtaken by `dispose()` rejects instead of installing its bridge, and a failed init is retried.

- [#9900](https://github.com/LTplus-AG/ifc-lite/pull/9900) [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1) Thanks [@louistrue](https://github.com/louistrue)! - Small `.ifc` files open without the set-up a large file needs. While the page is idle the viewer prepares one spare parser worker, used by the next parse of any size, and one spare geometry worker. An eligible pick hands that worker the file before the interface resets. The load uses the run only if it meshes with the same settings, and otherwise meshes as before. `?perf.fastPath=0` turns it off.
  
  - `@ifc-lite/geometry`: `GeometryProcessor.meshingSettings()` returns the settings a processor meshes with (`GeometryMeshingSettings`); the worker pool forwards exactly these. `compileSharedWasmModule` is exported.
  - `@ifc-lite/parser/browser`: `prepareSpareParser`, `hasSpareParserWorker` and `releaseSpareParserWorker` manage one spare parser worker that the next `WorkerParser` without a custom `workerUrl` takes.

- [#10392](https://github.com/LTplus-AG/ifc-lite/pull/10392) [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/geometry/rtc-rebase` exports `rtcConvergeAction`, which says whether the RTC re-base leaves, refuses or moves a geometry. The federation re-base now uses it before withdrawing spatial indexes, so a streamed scan, which the re-base never moves, keeps its spatial index ([#10094](https://github.com/LTplus-AG/ifc-lite/issues/10094)).

- [#9483](https://github.com/LTplus-AG/ifc-lite/pull/9483) [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432) Thanks [@louistrue](https://github.com/louistrue)! - Worker RPC clients no longer hang when their worker dies. The point-cloud decode worker session now rejects every pending open/next/COPC request on a worker `error` or `messageerror`, terminates the worker, and is evicted from the shared cache so the next load spawns a fresh one; a throwing `postMessage` rejects only its own request. `RemeshClient.create()` now rejects (and terminates the worker) on a `messageerror` during start or when the engine does not report ready within the new `startTimeoutMs` option (default 120 s, separate from `requestTimeoutMs`), and a request whose post throws no longer leaves a deadline behind that later kills the client under unrelated requests. Both `startTimeoutMs` and `requestTimeoutMs` are clamped to 2^31-1 ms (a larger value or `Infinity` used to make `setTimeout` fire almost at once), and `0`, a negative number, `NaN` or `Infinity` now means no deadline.

### Patch Changes

- [#9897](https://github.com/LTplus-AG/ifc-lite/pull/9897) [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c) Thanks [@louistrue](https://github.com/louistrue)! - Carry effective material appearances into remesh subgraphs and refresh their colour wire after material assignment.

- [#8896](https://github.com/LTplus-AG/ifc-lite/pull/8896) [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e) Thanks [@louistrue](https://github.com/louistrue)! - Correct colour metadata documentation: apparent colour uses SurfaceColour and numeric diffuse factors; shadingColor carries a distinct authored RGB DiffuseColour. Runtime processing and cache encoding are unchanged.

- [#9500](https://github.com/LTplus-AG/ifc-lite/pull/9500) [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3) Thanks [@louistrue](https://github.com/louistrue)! - `IfcLiteBridge.init()` (and so `GeometryProcessor.init()` on the WASM path) is now single-flight: overlapping `init()` calls share one attempt and build one `IfcAPI` handle instead of leaking the first. A `dispose()` that lands while `init()` is in flight now makes that `init()` reject ("superseded by dispose()") without building a handle, instead of leaving the bridge initialized after it was disposed, so a fire-and-forget `init()` followed by `dispose()` needs a `.catch()`. An overtaken attempt that later fails no longer frees or supersedes the `init()` that replaced it. `dispose()` is not terminal: a later `init()` rebuilds the handle as before, even when `free()` threw during `dispose()`. A failed `init()` stays retryable, and recovery after a WASM trap ([#1898](https://github.com/LTplus-AG/ifc-lite/issues/1898)) is unchanged.

- [#9605](https://github.com/LTplus-AG/ifc-lite/pull/9605) [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca) Thanks [@louistrue](https://github.com/louistrue)! - Expose synchronous worker trace sub-stages and measure source installation, batch processing, collection, posting, pool readiness and sharded prepass work when load tracing is enabled.

- [#9536](https://github.com/LTplus-AG/ifc-lite/pull/9536) [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331) Thanks [@louistrue](https://github.com/louistrue)! - `NativeBridge.processGeometryStreaming` now tags each stream with a `jobId` (passed to `get_geometry_streaming`) and ignores a `geometry-batch`, `geometry-packed-batch` or `geometry-color-update` event tagged for another stream, so two concurrent native streams no longer receive each other's batches. Events without a `jobId` are still accepted for shells that do not send one yet. If registering one of the stream's event listeners fails, the listeners already registered are released instead of staying attached for the life of the app, and `onError` is called. A listener whose release throws is logged and no longer stops the other releases or replaces the stream's result.

- [#10175](https://github.com/LTplus-AG/ifc-lite/pull/10175) [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00) Thanks [@louistrue](https://github.com/louistrue)! - Geometry workers send a flat batch's positions, normals and indices as one buffer per stream instead of three buffers per mesh. The main thread gives each mesh views of them, so the pool's message handler deserializes a few buffers per batch instead of about 1,200 typed arrays and buffers. Every other mesh field travels as before, and the delivered `MeshData` keeps its shape and values. A mesh whose arrays are referenced elsewhere (`entityIds`, a non-identity `appearanceSource`) still travels whole.

- [#10384](https://github.com/LTplus-AG/ifc-lite/pull/10384) [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b) Thanks [@louistrue](https://github.com/louistrue)! - Large IFC files (512 MiB and up) loaded with a single geometry worker now have a much lower memory peak before geometry ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)). On those loads the geometry worker receives its setup and first jobs only after the pre-pass has finished and its worker has been terminated, which removes most of the overlap between the pre-pass heap and the worker's source copy and entity index. The pre-pass worker's heap is released asynchronously after `terminate()`, so a small overlap can remain. Measured on a 1.2 GB entity-heavy file with one worker, the peak before geometry went from about 6.9 GB to about 5.3–5.5 GB (three runs each side). Geometry output is unchanged. Loads planned with two or more geometry workers, and all smaller files, keep the current path. Worker-count plans are unchanged.

- [#9534](https://github.com/LTplus-AG/ifc-lite/pull/9534) [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4) Thanks [@louistrue](https://github.com/louistrue)! - Add `createWorkerRpc` to `@ifc-lite/wasm-lifecycle`: one request/response client with a dead latch (the first worker `error`, `messageerror`, missed deadline, failed start or `dispose()` rejects everything pending and every later call), cleanup when a `postMessage` throws, clamped deadlines, abort support and an init handshake. The point-cloud decode worker, the re-mesh client, the IDS agent's worker model bridge and the embed SDK now use it instead of their own copies.
  
  `createWorkerModelBridge` no longer leaves a call made after `dispose()` waiting forever: it rejects at once. Its new `watchErrors` option makes a worker crash or an unreadable message reject every pending and later call. A model-bridge or embed command whose `postMessage` throws no longer leaves a timer and a pending entry behind.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`575b0c3`](https://github.com/LTplus-AG/ifc-lite/commit/575b0c34f4175b257d21ec69beae02fd0a7e610a), [`428b14c`](https://github.com/LTplus-AG/ifc-lite/commit/428b14cbc58781b065e647076bc420f2c0ed8b27), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`16008fa`](https://github.com/LTplus-AG/ifc-lite/commit/16008fa91b391bad93b2b3920b290ac0193a7b50), [`61ada75`](https://github.com/LTplus-AG/ifc-lite/commit/61ada754aaac4adfbacbfd541f63e9b99d34a1c3)]:
  - @ifc-lite/data@7.0.0
  - @ifc-lite/wasm@12.3.0
  - @ifc-lite/load-trace@0.4.0
  - @ifc-lite/wasm-lifecycle@0.3.0

## 8.1.0

### Minor Changes

- [#8365](https://github.com/LTplus-AG/ifc-lite/pull/8365) [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0) Thanks [@louistrue](https://github.com/louistrue)! - The streaming geometry `complete` event gains an optional `omittedTypeRecords` count: the type records whose type geometry the prepass left out because they could not be decoded. It is read from the WASM instance that ran the prepass (on the prepass worker it travels on the prepass `complete` event) and is absent, not 0, when the WASM build cannot report it. The viewer tells the user in a load notice and in the Load report, for example "3 type definitions could not be read, so their type geometry was left out", and shows nothing when the count is 0 or unknown.

### Patch Changes

- [#8411](https://github.com/LTplus-AG/ifc-lite/pull/8411) [`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2) Thanks [@louistrue](https://github.com/louistrue)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry.

- [#8402](https://github.com/LTplus-AG/ifc-lite/pull/8402) [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31) Thanks [@louistrue](https://github.com/louistrue)! - An opening that could not be used to cut its host left no trace in the geometry diagnostics: when its id did not decode, or its own body failed to mesh or meshed empty, the host was kept whole and nothing said why. Such an opening is now counted as one dropped item in `unsupportedItemsByType`, under the opening's type (for example `IfcOpeningElement`), or under `IfcFeatureElementSubtraction` when the id itself could not be read. It is counted once per opening per geometry router, so the CLI `diagnose-geometry` report and the viewer's load report now answer "why didn't this window get cut".
  
  Because `totalUnsupportedItems` / `unsupportedItemsByType` now count more than they did, `GeometryDiagnostics.schemaVersion` moves from 3 to 4 (count-semantics change). No field is added or renamed, and mesh output is unchanged.
- Updated dependencies [[`fc6eceb`](https://github.com/LTplus-AG/ifc-lite/commit/fc6eceba53a538b826bc05073c2b55bb1a2fef73), [`be22560`](https://github.com/LTplus-AG/ifc-lite/commit/be22560cb4c4c260fb08de8a960990b9f106feee), [`1a3d4a8`](https://github.com/LTplus-AG/ifc-lite/commit/1a3d4a83a79bdad791125eebc64a6a69776c7b42), [`32f8544`](https://github.com/LTplus-AG/ifc-lite/commit/32f8544d1de26a0191d75251313c2d860d910f23), [`b85f83d`](https://github.com/LTplus-AG/ifc-lite/commit/b85f83d63b54a8c9c48094f1892e1f4821f0eaf0), [`0684ccc`](https://github.com/LTplus-AG/ifc-lite/commit/0684ccc3fa758b75ef6d8fe9deb8b24e825b5983), [`5585ccc`](https://github.com/LTplus-AG/ifc-lite/commit/5585ccc95bcc9289ae8be4c3355323e926366f79), [`83ef670`](https://github.com/LTplus-AG/ifc-lite/commit/83ef670305f048f2a236d447a55291606d18d470), [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243), [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7), [`0d38459`](https://github.com/LTplus-AG/ifc-lite/commit/0d38459eae8f8c7f4a286992597d2db7ec52ffe1), [`c7ddb2b`](https://github.com/LTplus-AG/ifc-lite/commit/c7ddb2b9a0aa071d6c67048dfbdf3ba32035e87c), [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399), [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a), [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19), [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659), [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491), [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13), [`2aa7abf`](https://github.com/LTplus-AG/ifc-lite/commit/2aa7abf2e4032783ac9d88fe31339e21013d048b), [`255876e`](https://github.com/LTplus-AG/ifc-lite/commit/255876e0b9ea5e147c3cc19225445bcc40eb03c1), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`d8f3e69`](https://github.com/LTplus-AG/ifc-lite/commit/d8f3e69228ea51820938f540baf26db9789adbc6)]:
  - @ifc-lite/wasm@12.2.0

## 8.0.2

### Patch Changes

- [#8320](https://github.com/LTplus-AG/ifc-lite/pull/8320) [`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af) Thanks [@louistrue](https://github.com/louistrue)! - Reset derived geometry caches and installed style finishes when a reused IfcAPI starts a new prepass or installs an entity index. Preserve source/index install ordering, staged sharded finalize finishes, diagnostics after cleanup, and persistent settings. The geometry worker re-sends style finishes after every content install, because the reset clears them.
- Updated dependencies [[`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d3eb48a`](https://github.com/LTplus-AG/ifc-lite/commit/d3eb48a12d3b5982603e023961e0709c5933429d), [`2b62959`](https://github.com/LTplus-AG/ifc-lite/commit/2b629592f6c47cfe8958adc128b5309c0bfcf4e0), [`774052a`](https://github.com/LTplus-AG/ifc-lite/commit/774052abc729411e8b9ba8512aeaada61d9e4cb2), [`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af), [`0ace993`](https://github.com/LTplus-AG/ifc-lite/commit/0ace993cc37265019ad3b3241f863caeb8179de9), [`8a7d4ff`](https://github.com/LTplus-AG/ifc-lite/commit/8a7d4ff5bc5d095668d4e9f70cc4e8021176289f), [`ae8a763`](https://github.com/LTplus-AG/ifc-lite/commit/ae8a76355e8cbc167b6c6decc72b4f26a67e6ce9), [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d6363d7`](https://github.com/LTplus-AG/ifc-lite/commit/d6363d7d5377b2f12620eb7ab9ddfc46a739cb58), [`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af), [`8303762`](https://github.com/LTplus-AG/ifc-lite/commit/83037622abbc521cbce5764036fb33c44cbdb856), [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1), [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba), [`2f028bb`](https://github.com/LTplus-AG/ifc-lite/commit/2f028bb080e8e5a1a0fb89539480de404e425400)]:
  - @ifc-lite/wasm@12.1.0

## 8.0.1

### Patch Changes

- [#8261](https://github.com/LTplus-AG/ifc-lite/pull/8261) [`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196) Thanks [@louistrue](https://github.com/louistrue)! - Report OOM-shaped streaming pre-pass and shard-scan traps on IFC sources of at least 1 GB with an actionable out of memory error while preserving the underlying trap. Keep large files eligible to load, and compact metadata index snapshots to avoid copying unused scan capacity.
- Updated dependencies [[`91664f0`](https://github.com/LTplus-AG/ifc-lite/commit/91664f0d0efbdea31b6c537631431c58a974d512), [`704aa7e`](https://github.com/LTplus-AG/ifc-lite/commit/704aa7e7e108de83e001eeea0e3104ab339c34fe), [`fd67a97`](https://github.com/LTplus-AG/ifc-lite/commit/fd67a97aa9bb4f5019f6430e6795d327fb91b613), [`8d3ffe9`](https://github.com/LTplus-AG/ifc-lite/commit/8d3ffe9d1f6220e1fcf54201a551e94b454c03c0), [`853d7c9`](https://github.com/LTplus-AG/ifc-lite/commit/853d7c9781b34fb41c83425d38de58c39141fc69), [`80b18cb`](https://github.com/LTplus-AG/ifc-lite/commit/80b18cbb72f63c4a0d52b23e4c129b70c6c3e054), [`a74ba25`](https://github.com/LTplus-AG/ifc-lite/commit/a74ba259ba0bdf634e7ea3509a1a0b4891651988), [`f713740`](https://github.com/LTplus-AG/ifc-lite/commit/f713740fb5b20dfef563fe99bac28be41f318998), [`8a268b6`](https://github.com/LTplus-AG/ifc-lite/commit/8a268b6750ed97823654492b708e2d7c801981d5), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`e62a506`](https://github.com/LTplus-AG/ifc-lite/commit/e62a506dd6cacec073c6d4e2f1268141784d3445), [`2b8dd0f`](https://github.com/LTplus-AG/ifc-lite/commit/2b8dd0ff13722c15f19bb720e12df3e5b358ece9), [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257), [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62), [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400), [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8), [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051), [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26), [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1), [`62ae255`](https://github.com/LTplus-AG/ifc-lite/commit/62ae255524a275cf6abc6f931829e1fadc8c6cdf), [`921bceb`](https://github.com/LTplus-AG/ifc-lite/commit/921bceb16a8844f1186355564af894e29c979320), [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2), [`8821987`](https://github.com/LTplus-AG/ifc-lite/commit/882198715d5e1a700147c441b0758c174772c217), [`8134e00`](https://github.com/LTplus-AG/ifc-lite/commit/8134e00214d63f4214cb2532f6610666c0859aa8), [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4)]:
  - @ifc-lite/wasm@12.0.0
  - @ifc-lite/data@6.4.0

## 8.0.0

### Major Changes

- [#8172](https://github.com/LTplus-AG/ifc-lite/pull/8172) [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76) Thanks [@louistrue](https://github.com/louistrue)! - Remove the unaccepted opt-in worker warm-up experiment after its recorded-build comparison failed the full-readiness acceptance rule. Remove prewarmMainThreadEngine, prewarmGeometryWorkers, releaseWarmGeometryWorkers, warmGeometryWorkerPoolStats, GeometryWorkerPoolStats and the ProcessParallelOptions.workerPool option. Normal per-load workers and shared-module idle compilation remain.

### Minor Changes

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Add section-clipped IFC export using the canonical Rust geometry pipeline and exact kernel. Preserve product identity and semantic relationships, support multiple half-spaces and whole-element mode, and expose the clipping planner through WASM.

### Patch Changes

- Updated dependencies [[`b40187e`](https://github.com/LTplus-AG/ifc-lite/commit/b40187ee85e2a72ed772072b06a22f22594963fe), [`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`97abc5b`](https://github.com/LTplus-AG/ifc-lite/commit/97abc5bc0124ee3f13b50c3c5ac2d544245d6196), [`ce55b3d`](https://github.com/LTplus-AG/ifc-lite/commit/ce55b3d3df7839acd1986e5d862a39cfa4a1f187), [`1d6aa49`](https://github.com/LTplus-AG/ifc-lite/commit/1d6aa494af31ae62f9ad33611cacdfc1e7483796), [`2d7ccb7`](https://github.com/LTplus-AG/ifc-lite/commit/2d7ccb7a4bd947dd0485c15de4bbbf2a552d892d), [`86d818c`](https://github.com/LTplus-AG/ifc-lite/commit/86d818cbb3d417f541948d0569099b221c330313), [`eaf210f`](https://github.com/LTplus-AG/ifc-lite/commit/eaf210fe63caa9a96f5a2c7869833b6feef78aa7), [`a656bff`](https://github.com/LTplus-AG/ifc-lite/commit/a656bff6863b177d3fe63a43d8faeb480030aae8), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/wasm@11.0.0
  - @ifc-lite/data@6.3.1

## 7.9.0

### Minor Changes

- [#7804](https://github.com/LTplus-AG/ifc-lite/pull/7804) [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241) Thanks [@louistrue](https://github.com/louistrue)! - GLB, LOD1, Parquet and IFC5 exports of a georeferenced model now land at the model's world position instead of in the viewer's shifted render frame.
  
  The viewer shifts a large-coordinate model toward the origin (an RTC offset) so the GPU keeps its f32 precision. Exports built from those shifted meshes dropped the shift, so the file came out kilometres from where the same model lands through the from-bytes exporters.
  
  - **GLB (`exportGlbFromMeshes`):** takes an optional `worldMatrix`, the column-major 4x4 that carries the baked frame back to IFC world (a rigid transform). The GLB root carries it, as the from-bytes export already does. `renderFrameWorldMatrix(coordinateInfo)` in `@ifc-lite/geometry/world-frame` builds it. The viewer's GLB export and LOD1 pass it. A matrix that is not 16 finite numbers, or not a rotation plus a translation, throws `MALFORMED_MESH_INPUT`.
  - **Parquet (.bos):** vertices stay in the render frame. `Metadata.json` now records `meshCoordinateSpace`, `vertexAxes` and `worldTransform` (`world = M * [x, y, z, 1]`), the keys the Rust BOS writer already uses.
  - **IFC5:** the mesh points are written in IFC world, in f64.
  - **Server models in the viewer:** the server's `origin_shift` is in IFC Z-up axes but was read as Y-up, so the reconstructed `originalBounds` of an RTC model mixed axes. It is converted at the boundary now.
  - **KMZ altitude:** the KML altitude now folds back the whole render-frame offset (the Y-up `originShift` as well as the wasm RTC Z), so a server-loaded RTC model exported with "True elevation" is no longer placed at its shifted height.

- [#7620](https://github.com/LTplus-AG/ifc-lite/pull/7620) [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092) Thanks [@louistrue](https://github.com/louistrue)! - The LandXML (terrain) export gets options, matching the other export dialogs ([#7618](https://github.com/LTplus-AG/ifc-lite/issues/7618)).
  - **Units:** metres, international feet or US survey feet. US survey feet write heights in international feet, because LandXML 1.2 has no US-survey-foot elevation unit; both units are declared in `<Units>`.
  - **Decimal places:** 3, 4 or 6.
  - **Surface name:** editable per surface.
  
  The dialog adds an Output row, a Units select, a Decimal places select and an editable name per surface. The options apply when you export, and the selection check is not repeated.
  
  `IfcAPI.exportLandXmlTerrain(content, productIds, options)` now takes one typed options object `{ date, time, linearUnit?, decimals?, surfaceNames? }`. `GeometryProcessor.exportLandXmlTerrain(bytes, productIds, options?)` takes `LandXmlTerrainExportOptions`, with `now` moved into the options. Both replace the unreleased [#7600](https://github.com/LTplus-AG/ifc-lite/issues/7600) signatures. Defaults are unchanged: metres, 6 decimals and the IFC names.

- [#7606](https://github.com/LTplus-AG/ifc-lite/pull/7606) [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365) Thanks [@louistrue](https://github.com/louistrue)! - Export an IFC terrain as a LandXML 1.2 TIN surface ([#7600](https://github.com/LTplus-AG/ifc-lite/issues/7600)). `IfcAPI.exportLandXmlTerrain`, wrapped as `GeometryProcessor.exportLandXmlTerrain(bytes, productIds, now?)`, writes one `<Surface>` for each selected `IfcGeographicElement` or `IfcSite` whose representation holds exactly one `IfcTriangulatedFaceSet`. An `IfcTriangulatedIrregularNetwork` is accepted only when every `Flags` value is 0. The authored `CoordIndex` is written as `<Faces>` without re-triangulation, with `PnIndex` resolved. Vertices go through the product placement and then the `IfcMapConversion` (or `IfcMapConversionScaled`) of the representation's context, and are written as northing, easting, elevation in metres at micrometre resolution. The `CoordinateSystem` carries the `IfcProjectedCRS` name, plus `epsgCode` for an `EPSG:<n>` name and its geodetic and vertical datums. Surface names are made unique and `OID` is the `GlobalId`.
  
  Missing or ambiguous georeferencing refuses the export instead of guessing. This covers no map conversion or more than one, a non-identity `WorldCoordinateSystem`, `Scale` omitted across a unit change, a unit that cannot be converted to metres, and terrains in different coordinate systems. The error is `TERRAIN_REFUSED:`, followed by the product or attribute at fault. New `@ifc-lite/geometry` exports: `TERRAIN_REFUSED`, `terrainRefusalReason`, and the `LandXmlTerrainExport` and `LandXmlTerrainSurface` types. The viewer adds a **LandXML (terrain)** export that checks the selection with the same exporter and downloads `<model>_terrain.xml`.
  
  KMZ export now writes an XML 1.0-forbidden control character in the document name as U+FFFD. Before, such a name produced a KML document that XML parsers reject.

### Patch Changes

- [#7760](https://github.com/LTplus-AG/ifc-lite/pull/7760) [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235) Thanks [@louistrue](https://github.com/louistrue)! - OBJ and USD exports of a model with nothing to draw now fail instead of writing an empty file. This is how GLB export already behaved.
  
  A model with no render geometry, or one whose filters hide every mesh, used to export as a header-only OBJ or a USD stage with no meshes. Both were reported as successful. `exportObj` and `exportUsd` now throw an `Error` whose message starts with `NO_RENDER_GEOMETRY`, the same error `exportGlb` throws, so `isNoRenderGeometryError` matches all three. The rest of the stack handles the error:
  
  - **CLI:** `ifc-lite export --format obj|usd` exits with "produced 0 vertices" or "produced 0 meshes" and writes no file.
  - **MCP:** the `export_obj` and `export_usd` tools return that message as a tool error.
  - **Viewer:** the USD dialog shows that message instead of the raw engine error.
  
  Data formats are unchanged. CSV, JSON, JSON-LD, IFCX, STEP, HBJSON and DFJSON still export a model without geometry, because an empty table or graph is still a valid document.
  
  `@ifc-lite/export` adds `countUsdMeshes`, the USD counterpart of `countObjVertices` and `countGlbMeshes`.
  
  In the Rust crate, `export_gltf_streaming`, `export_gltf_streaming_with_index`, `export_obj`, `export_obj_with_stats` and `export_usd` now return `Result<_, ExportError>`.

- [#7806](https://github.com/LTplus-AG/ifc-lite/pull/7806) [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0) Thanks [@louistrue](https://github.com/louistrue)! - A typed `NO_RENDER_GEOMETRY` export refusal is no longer logged as "Failed to exportUsd/exportGlb": it is the exporter's verdict on its input, like a terrain refusal, and is still reported to the caller and rethrown.

- [#7820](https://github.com/LTplus-AG/ifc-lite/pull/7820) [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92) Thanks [@louistrue](https://github.com/louistrue)! - A model whose length unit is unusable (zero, negative or non-numeric factor) no longer streams as a silent empty model. The geometry stream now emits a `unitRefused` event right after `rtcOffset`, and the viewer shows an error naming the file. Server `ModelMetadata` reports the refusal as `length_unit_refused` (the offending unit's express id) and omits `length_unit_scale` instead of reporting `1`.

- [#7648](https://github.com/LTplus-AG/ifc-lite/pull/7648) [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af) Thanks [@louistrue](https://github.com/louistrue)! - Share emitted worker URL rewriting and verification across worker packages. Inspect every emitted module so new callers such as the geometry worker pool resolve shipped JavaScript workers in npm installations. Preserve parser all-asset verification and verify script assets separately where WASM is supplied by another package.

- [#7905](https://github.com/LTplus-AG/ifc-lite/pull/7905) [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the canonical IFC property class in JSON-LD for enumerated, list, bounded, table, reference and complex properties. Single-value primitives and other export formats stay unchanged.
- Updated dependencies [[`bdfbde5`](https://github.com/LTplus-AG/ifc-lite/commit/bdfbde52b870c6835ff2284da986e199cc51c608), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`9ecc3a5`](https://github.com/LTplus-AG/ifc-lite/commit/9ecc3a5f4d66bfb12023e17e10b10130bb332caf), [`27a3469`](https://github.com/LTplus-AG/ifc-lite/commit/27a3469735ffd6523fb911b3dda4781bdcb5f78f), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`9c26c31`](https://github.com/LTplus-AG/ifc-lite/commit/9c26c3134175d61efd68fa536e89ecff0bd13ca6), [`d8c1101`](https://github.com/LTplus-AG/ifc-lite/commit/d8c110166a07e494be45e509e31db2c614b31217), [`25a5ca2`](https://github.com/LTplus-AG/ifc-lite/commit/25a5ca28cc5837489015ed82cd6591e126fa595a), [`df73d74`](https://github.com/LTplus-AG/ifc-lite/commit/df73d74cabd968c56251fb92936b7ed7aebc6990), [`38b4254`](https://github.com/LTplus-AG/ifc-lite/commit/38b4254c4643608d2a707a0f985c15494234d670), [`be5c740`](https://github.com/LTplus-AG/ifc-lite/commit/be5c740cb9f1c57e4d1531ed574e2708839996be), [`cf5bc29`](https://github.com/LTplus-AG/ifc-lite/commit/cf5bc292eac4c854e303703d70e6274e6d5e4516), [`377be5c`](https://github.com/LTplus-AG/ifc-lite/commit/377be5c5c31ef136eb963959a6385c435d59049c), [`61bfa85`](https://github.com/LTplus-AG/ifc-lite/commit/61bfa85b235abda0acc9746131b78434b198e059), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`2fbeee8`](https://github.com/LTplus-AG/ifc-lite/commit/2fbeee85d6264e1bf68c5ccbedc26e72a7cbf6bd), [`da8050f`](https://github.com/LTplus-AG/ifc-lite/commit/da8050f03cda78c1a40bd82f71bc30cf48151e0e), [`a25c706`](https://github.com/LTplus-AG/ifc-lite/commit/a25c70603dc6596d1248ed86afadcfaeb0f6e954), [`e143b95`](https://github.com/LTplus-AG/ifc-lite/commit/e143b95daac9a95198184f72f86582cde71e7d64), [`2cded81`](https://github.com/LTplus-AG/ifc-lite/commit/2cded81961ac7cf61402cee8253081a89b5e9b8c), [`ccf60b6`](https://github.com/LTplus-AG/ifc-lite/commit/ccf60b6bc018d3f9aefd901a5702ab5c0ecf0ee5), [`8f4b790`](https://github.com/LTplus-AG/ifc-lite/commit/8f4b79057704211d1c35d33619229630df3ba310), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`890652f`](https://github.com/LTplus-AG/ifc-lite/commit/890652f68009c51865934ba701b1425c16431400), [`590c1bc`](https://github.com/LTplus-AG/ifc-lite/commit/590c1bc7c2d0ba45d8145929741f56dc63af4686), [`73d4160`](https://github.com/LTplus-AG/ifc-lite/commit/73d41608d43994845427036240f097d9e3f70393), [`44814de`](https://github.com/LTplus-AG/ifc-lite/commit/44814de7b69ed19da383b522a2d5fbfad09d82a5), [`5b730c6`](https://github.com/LTplus-AG/ifc-lite/commit/5b730c6fdb9b8f12de89e772347ece03929ad28c), [`495634f`](https://github.com/LTplus-AG/ifc-lite/commit/495634fa4ca5f9e967beecdbfa552d9057d732fd), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`7d6dea0`](https://github.com/LTplus-AG/ifc-lite/commit/7d6dea0a6d0cde8d3ef7cd3859017574f0fa83af), [`76d38b1`](https://github.com/LTplus-AG/ifc-lite/commit/76d38b12439a6116e66a582a41c23c7d06d7af6d), [`f127294`](https://github.com/LTplus-AG/ifc-lite/commit/f12729447e1fb8727daabea8df6736e845b9f15d), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`30c2e62`](https://github.com/LTplus-AG/ifc-lite/commit/30c2e62df1b10b971b4bacb75e421b4ee25ed251), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`bf1a4d2`](https://github.com/LTplus-AG/ifc-lite/commit/bf1a4d2a144e5d3af28b94b621f1c5340e14cb90), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`dbf11ee`](https://github.com/LTplus-AG/ifc-lite/commit/dbf11ee5344ad40ebfd3f0e87d46f3e18b6b96ad), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`65379de`](https://github.com/LTplus-AG/ifc-lite/commit/65379de4fb28d0896e144ff95b62f836627b3c6b), [`53f067f`](https://github.com/LTplus-AG/ifc-lite/commit/53f067f0ff5f8ee8e690f3debbc192f27316e3b9), [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2), [`2d5333f`](https://github.com/LTplus-AG/ifc-lite/commit/2d5333ff92026401fea57bc9ba47a60f734f6c97), [`d4e162f`](https://github.com/LTplus-AG/ifc-lite/commit/d4e162f4b64a9755e16eca25265a4698fdca2432)]:
  - @ifc-lite/wasm@10.5.0
  - @ifc-lite/data@6.3.0

## 7.8.1

### Patch Changes

- [#7478](https://github.com/LTplus-AG/ifc-lite/pull/7478) [`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e) Thanks [@louistrue](https://github.com/louistrue)! - Count worker output transfers at the sender and publish terminal counters before worker shutdown; include parser WASM ingress in traced loads.

- [#7488](https://github.com/LTplus-AG/ifc-lite/pull/7488) [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry. Refresh happy-dom development dependencies in @ifc-lite/bcf, @ifc-lite/embed-sdk and @ifc-lite/ids, and the @anthropic-ai/sdk development dependency in @ifc-lite/ids-agent.
- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e)]:
  - @ifc-lite/load-trace@0.3.0

## 7.8.0

### Minor Changes

- [#6977](https://github.com/LTplus-AG/ifc-lite/pull/6977) [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde) Thanks [@louistrue](https://github.com/louistrue)! - Load-trace spans ([#6956](https://github.com/LTplus-AG/ifc-lite/issues/6956)). New `@ifc-lite/load-trace` package: a per-load span tree spanning the main thread and its workers (worker spans are aligned by `performance.timeOrigin`), mirrored into User Timing as `ifc:<name>` measures and exportable as Chrome-trace JSON; disabled tracing is a no-op. `@ifc-lite/geometry` accepts a `trace` option on `processAdaptive` / `processParallel` and records the worker pool, first batch, shard scan/stitch and pre-pass phases on it, with worker-side spans for init, shard scans, the pre-pass, style slices and the first geometry chunk. The viewer records the cold-open and cache-hit milestones under `?perfTrace=1` and exposes them on `window.__IFC_LITE_LOAD_TRACE__`; console logs are unchanged.

- [#6971](https://github.com/LTplus-AG/ifc-lite/pull/6971) [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e) Thanks [@louistrue](https://github.com/louistrue)! - Central perf-flag registry ([#6962](https://github.com/LTplus-AG/ifc-lite/issues/6962)). Every runtime perf toggle is declared once in the viewer's `PERF_FLAGS` registry with an owner, a removal condition and its bindings. The existing `__IFC_LITE_*` globals, URL params and sticky keys keep working unchanged; each global-backed flag also accepts a `?perf.<id>=` URL param when the global is unset (for example `?perf.chunks=0`). `@ifc-lite/data` adds the shared `readPerfFlagRaw` reader and `@ifc-lite/geometry` exports `GEOMETRY_PERF_FLAG_BINDINGS`, the bindings of the three flags its host thread reads.

- [#6878](https://github.com/LTplus-AG/ifc-lite/pull/6878) [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7) Thanks [@louistrue](https://github.com/louistrue)! - Scan segmentation also detects cylinders ([#6870](https://github.com/LTplus-AG/ifc-lite/issues/6870)), such as columns and pipes. They are sought among the voxels clear of every plane: a seeded RANSAC from point and normal pairs per smoothly connected group, then a least-squares refit. Spheres, flat facets meeting at an angle, inside-corner creases cut by their walls, fragments whose arcs disagree from height to height, loose fits, narrow arcs, short pieces and radii under two voxels are refused; a surface found twice is reported once, and coaxial pieces separated by a short band without points are joined. Every refusal is counted in `stats`. Each cylinder reports its axis, radius, length, height range, arc coverage and inliers. The new options (`detectCylinders`, the radius, fraction, arc and length bounds, the draw, sample and group budgets) are typed in `@ifc-lite/geometry/scan-segmentation`.

- [#6903](https://github.com/LTplus-AG/ifc-lite/pull/6903) [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59) Thanks [@louistrue](https://github.com/louistrue)! - Scan-to-BIM element proposals ([#6894](https://github.com/LTplus-AG/ifc-lite/issues/6894)). `IfcAPI.proposeScanElements`, typed as `proposeScanElements` in the new `@ifc-lite/geometry/scan-proposals` entry, turns a scan segmentation report into proposed `IfcWall`, `IfcSlab`, `IfcColumn` and pipe (`IfcPipeSegment`, or `IfcFlowSegment` for IFC2X3) elements in the IFC model frame. Opposite parallel wall faces pair into walls of measured thickness; single faces get a stated default thickness behind their scanned side. Horizontal planes become floors or ceilings, a ceiling and the floor above pair into one slab, and wall and column ends snap to them. A `scanToModel` similarity maps a Y-up, decode-relative or georeferenced scan frame into the model frame. Each proposal carries a confidence, its source detections and their fit statistics.

- [#6876](https://github.com/LTplus-AG/ifc-lite/pull/6876) [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657) Thanks [@louistrue](https://github.com/louistrue)! - Detect planes in point clouds ([#6870](https://github.com/LTplus-AG/ifc-lite/issues/6870)). `IfcAPI.segmentScanPoints(positions, optionsJson)` averages the points into voxels with exact integer sums, so the result does not depend on point order. It then estimates PCA normals, grows regions from the flattest voxels, refits each region with a median/MAD trim and merges coplanar neighbours. For each plane it reports the equation, centroid, inlier count, area, in-plane extent, a horizontal/vertical/sloped hint and, when a scanner position is given, the scanned side. `@ifc-lite/geometry/scan-segmentation` exports the typed `segmentScan` wrapper (named for the whole segmentation, not only planes), which also accepts a reservoir sample with a `count`.

- [#6937](https://github.com/LTplus-AG/ifc-lite/pull/6937) [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa) Thanks [@louistrue](https://github.com/louistrue)! - Scan segmentation recovers wide round and polygonal columns ([#6893](https://github.com/LTplus-AG/ifc-lite/issues/6893)). Region growing claims a round column wider than about 0.8 m as vertical strip planes, and a polygonal column as one plane per face; rings of adjacent vertical planes about a common axis are now searched as a round column first, then tested as a regular polygon of six or more faces. A polygonal column is reported in `cylinders` with `faceted: { faces, faceNormal, apothem }` and its circumradius as `radius` (`ScanFacets` in `@ifc-lite/geometry/scan-segmentation`); round cylinders carry `faceted: null`. A column takes precedence over the planes it is made of: strips and faces leave `planes`, so a surface is reported once. Rings with a scanned floor inside (bays, niches, apses seen from the room) stay planes, as do rectangular columns and wall corners. On fine, noisy voxels the seed gate rises to the flattest 5 % of voxels, so planes and columns are found at a 2 cm voxel with 8 mm noise. `maxCylinderRadiusMetres` now defaults to 2 m (was 1.5). New stats: `seedCurvature`, `planeRings`, `planeRingsRejectedAsIrregular`, `planeRingsRejectedAsHollow`, `planesAbsorbedIntoCylinders`.

- [#7048](https://github.com/LTplus-AG/ifc-lite/pull/7048) [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344) Thanks [@louistrue](https://github.com/louistrue)! - The opt-in `?perf.warmPool=1` experiment starts the main-thread engine and the load's geometry and pre-pass workers while an IFC file is being read. It defaults off pending performance acceptance. The load takes these prewarmed workers rather than spawning its own, and still terminates every worker it used when it ends. Unused prewarmed workers expire after a minute without repeated cache hits extending their lifetime. A resource-limit retry releases them at once and does not refill the pool. New exports: `prewarmGeometryWorkers`, `prewarmMainThreadEngine`, `releaseWarmGeometryWorkers` and `warmGeometryWorkerPoolStats`.

### Patch Changes

- [#7114](https://github.com/LTplus-AG/ifc-lite/pull/7114) [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3) Thanks [@louistrue](https://github.com/louistrue)! - Allow worker trace hosts to complete a named span when flushing before a terminal event. Publish geometry prepass scan spans before the host terminates the worker, preserving the measured scan duration and pending counters without duplicate spans.

- [#7019](https://github.com/LTplus-AG/ifc-lite/pull/7019) [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573) Thanks [@louistrue](https://github.com/louistrue)! - `prewarmSharedWasmModule` now returns a promise that resolves `true` once the engine module has compiled (`false` when it could not), so a host can time the prewarm. It still never rejects, and callers that ignore the result behave as before.

- [#6991](https://github.com/LTplus-AG/ifc-lite/pull/6991) [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3) Thanks [@louistrue](https://github.com/louistrue)! - Main-thread health and structural counters ([#6957](https://github.com/LTplus-AG/ifc-lite/issues/6957)), all off unless load tracing is on (`?perfTrace=1`, benchmark runs). `@ifc-lite/load-trace` adds a realm-wide counter registry (`perfCounters`, `perfCount`, `perfTally`, `countCopy`) whose per-load deltas, plus every counter a worker posts back, land on `LoadTraceSnapshot.counters` / `.workerCounters`; a `long-animation-frame` / `longtask` monitor (`startFrameMonitor`) summarised per load and per innermost span as `.mainThread`; `accountWorkerMessages`, one wrapper counting a worker's messages, estimated structured-clone bytes, transferred and shared bytes per direction; and `meterTypedArrayArgs`, which counts the typed-array bytes handed to a wasm API object. The geometry pool, parser, scan and cache-compression workers go through that wrapper, geometry workers meter their wasm ingress and flush counters before the pre-pass worker is terminated, the renderer counts GPU buffer creations, uploaded bytes, `mergeGeometry` calls and finalize rebuilds, and the viewer counts store writes and notifications, full source copies and the per-append model-index re-spread. With tracing off each call site is one boolean test and every wrapper returns its target unchanged.

- [#6776](https://github.com/LTplus-AG/ifc-lite/pull/6776) [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454) Thanks [@louistrue](https://github.com/louistrue)! - Reuse the shared WASM module when bundled browser geometry initialization precedes worker-pool startup. Preserve ordinary package asset resolution and Node initialization. Preserve the existing main-loader failure classification and delayed retry; MIME fallback reuses the fetched response.

- [#6727](https://github.com/LTplus-AG/ifc-lite/pull/6727) [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6) Thanks [@louistrue](https://github.com/louistrue)! - Geometry workers now report progress from inside a long batch call, so a slow element (for example a wall with hundreds of curved openings) is no longer mistaken for a hung call. Previously the pool replaced such a worker after 45 s and skipped the element after another 90 s, so whether the element loaded depended on the user's CPU speed and the replay added up to two minutes. The kernel emits coarse progress points; `@ifc-lite/wasm` adds `setGeometryProgressCallback`, rate-limited to one call a second. Geometry output is unchanged; calls that stop reporting are still recovered as before, and any single call is still bounded at 10 minutes even while it reports progress.
- Updated dependencies [[`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`97cb49c`](https://github.com/LTplus-AG/ifc-lite/commit/97cb49c1408e8661db35e914d1a71c2909f1a1dc), [`1ea1c40`](https://github.com/LTplus-AG/ifc-lite/commit/1ea1c4084c53dc941906ac7ed2d2debfa819787a), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`caf0c30`](https://github.com/LTplus-AG/ifc-lite/commit/caf0c3077bf3b132fc60a6805eb849580d6fd5db), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`f4d37ab`](https://github.com/LTplus-AG/ifc-lite/commit/f4d37abcd7c4fa6f41c82daf81f8f62eb8fd4ae0), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`ffa9be8`](https://github.com/LTplus-AG/ifc-lite/commit/ffa9be8e4164ef0d2e54806ff2a923e0fe52cef9), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/load-trace@0.2.0
  - @ifc-lite/wasm@10.4.0
  - @ifc-lite/data@6.2.0

## 7.7.0

### Minor Changes

- [#6634](https://github.com/LTplus-AG/ifc-lite/pull/6634) [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in asynchronous STEP map rotation/scale normalization through a canonical Rust entity-patch planner. Preserve authored project/property units and edited attributes, with atomic warnings for unsupported coordinate consumers. Ordinary exports retain their coordinate structure.

### Patch Changes

- [#6562](https://github.com/LTplus-AG/ifc-lite/pull/6562) [`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b) Thanks [@louistrue](https://github.com/louistrue)! - Preserve remeshing panic source locations across the worker boundary ([#6555](https://github.com/LTplus-AG/ifc-lite/issues/6555)), including when cleanup also traps. Consume cleanup locations so a later request cannot inherit them. Forward only Rust source location and timestamp, without model-derived panic text.
  
  Rebuild the handle after any failed remesh or style-wire request, including an ordinary primary error followed by a cleanup trap. Preserve the primary failure and prevent reuse of partially cleaned state.

- [#6561](https://github.com/LTplus-AG/ifc-lite/pull/6561) [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887) Thanks [@louistrue](https://github.com/louistrue)! - Stop shared-buffer compatibility retries after a WASM runtime trap ([#6542](https://github.com/LTplus-AG/ifc-lite/issues/6542)). Preserve the first failure instead of replaying a failed instance with a full file copy. Keep non-trap compatibility retries and existing per-entity batch recovery, and direct large-model failures to smaller inputs or the native CLI/server.
  
  Performance verdict: successful mesh production is unchanged; no end-to-end throughput improvement is claimed. Worker contract tests verify that traps avoid the copying retry.
- Updated dependencies [[`89be760`](https://github.com/LTplus-AG/ifc-lite/commit/89be760d4eb8adba93e9f5660f6e4ceda0c507d5), [`dd8e27c`](https://github.com/LTplus-AG/ifc-lite/commit/dd8e27cccbfd27cc6c16f09d66542c1c9bd17075), [`526a91b`](https://github.com/LTplus-AG/ifc-lite/commit/526a91bdf33e2be2d6167df95a68db343b5337c0), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0)]:
  - @ifc-lite/wasm@10.3.0

## 7.6.0

### Minor Changes

- [#6312](https://github.com/LTplus-AG/ifc-lite/pull/6312) [`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e) Thanks [@louistrue](https://github.com/louistrue)! - Expose exact `IfcExtrudedAreaSolid` source definitions and placed occurrences through `IfcLiteBridge.extractExtrusionDefinitions` and `GeometryProcessor.extractExtrusionDefinitions`, with a public type sourced from the generated WASM binding ([#6306](https://github.com/LTplus-AG/ifc-lite/issues/6306)).

- [#6381](https://github.com/LTplus-AG/ifc-lite/pull/6381) [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb) Thanks [@louistrue](https://github.com/louistrue)! - The IFC-authored specular finish ([#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582)) now reaches instanced and textured meshes, and finishes authored at type level ([#5984](https://github.com/LTplus-AG/ifc-lite/issues/5984)).
  
  - **Instanced (IFNS) shard.** Trailing field 2, `[metallic, roughness]` (f32, NaN = unauthored), written as shard v3 (stride 100) only when an occurrence in the shard authors a finish. Every other shard stays byte-identical. Older decoders already skip unknown trailing fields, and `@ifc-lite/geometry`'s decoder exposes the new field as `DecodedInstance.metallic` / `.roughness` (plus `carriesFinishes`). The renderer packs each occurrence's finish into spare bits of its instance flags lane, so the instanced record, vertex layout, picker and shadow passes are unchanged. On `AC20-FZK-Haus.ifc` this covers the 42 instanced `IfcMember` 'Kiefer' pieces (roughness 0.9).
  - **Textured meshes** take `MeshData.material` as `TexturedMesh.finish`, which the textured draw prefers.
  - **Type-level finishes.** The wasm batch now joins finishes through `ifc_lite_processing::style::MeshFinishJoin`, so a mesh takes the finish of the style its colour came from. That includes [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) type geometry and occurrences styled on their `IfcMappedItem`.
  - `@ifc-lite/cache` `FORMAT_VERSION` 22 → 23, so entries cached without these finishes re-parse once.

- [#5665](https://github.com/LTplus-AG/ifc-lite/pull/5665) [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21) Thanks [@louistrue](https://github.com/louistrue)! - Extract IFC-authored specular finish and carry it through to the viewer ([#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582)). `ifc_lite_processing::style::extract_surface_style_specular` reads `IfcSurfaceStyleRendering`'s `SpecularColour` / `SpecularHighlight` / `ReflectanceMethod` and maps them to a metallic/roughness pair:
  
  - `ReflectanceMethod` of `METAL`/`MIRROR`, or a chromatic (tinted) `SpecularColour` `IfcColourRgb` (a conductor's Fresnel is wavelength-dependent; a dielectric's is not), sets `metallic = 1.0`.
  - `SpecularHighlight`, when authored, sets roughness directly: an `IfcSpecularRoughness` factor (already 0..1) is used as-is; an `IfcSpecularExponent` (Phong) converts via the standard Karis Phong-to-GGX approximation `roughness = sqrt(2 / (n + 2))`.
  - Otherwise a `SpecularColour` factor (or the luminance of a `SpecularColour` `IfcColourRgb`) sets `roughness = 1 - factor` — the common case for BIM exporters, which populate this factor and nothing else.
  - A non-finite authored value (malformed or overflowed STEP real) is treated as unauthored.
  
  Verified against `AC20-FZK-Haus.ifc`: 'Glas' (`SpecularColour` 1.0) carries an authored roughness of exactly 0.0 with no metal evidence (the shader's `MIN_SPECULAR_ROUGHNESS` guard, not the extractor, keeps its highlight finite); 'Kiefer, glänzend' (glossy pine, 0.75) maps to roughness 0.25, and the plain 'Kiefer' style (factor 0.1) to 0.9.
  
  **How it reaches the viewer, additively.** `ifc-lite-processing`'s public structs are unchanged. `prepass::resolve_geometry_finishes` builds a per-geometry-item finish index over the same styled items (and the same first-wins, same-style choice) as the colour index. Every browser prepass result carries a `styleFinishes` array beside `styleColors`. `@ifc-lite/wasm`'s new `setStyleFinishes` hands it to each instance, and the batch stamps each mesh's `metallic`/`roughness` by its `geometry_item_id`. `@ifc-lite/geometry` exposes it as `MeshData.material`, and the renderer feeds it to `packMeshMaterial` ([#5386](https://github.com/LTplus-AG/ifc-lite/issues/5386)) through the new optional `Mesh.finish` / `BatchedMesh.finish` (`MeshFinish`). `Mesh.material` keeps its `Material` type, and `packMeshMaterial` prefers `finish` over a caller-supplied `Mesh.material`.
  
  The renderer's batch colour key folds the finish in (`chunk-grid.ts`'s `colorKey`, 1/1000 resolution), so two pieces sharing a colour but authoring visibly different finishes never merge into one batch. A batch draws with a single material row.
  
  `@ifc-lite/cache` format v22 stores each mesh's finish (NaN = absent), so a cache-restored mesh keeps its authored gloss and lands in the same batch-key bucket it was evicted from. The viewer's cache key includes the format version, so v21 entries re-parse once.
  
  Not covered yet, tracked in [#5984](https://github.com/LTplus-AG/ifc-lite/issues/5984): server REST and Parquet transports, finishes authored only on a type's `IfcRepresentationMap`, and textured meshes.

- [#6245](https://github.com/LTplus-AG/ifc-lite/pull/6245) [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/geometry/remesh` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)): `RemeshClient` runs one long-lived wasm worker that re-meshes edited elements from a subgraph buffer (`serializeEntitySubgraph` in `@ifc-lite/export`). Each request goes through the load path's own calls, `buildPrePassOnce`, then `processGeometryBatch` over only the target jobs, then `convertMeshCollectionToBatch`. It uses the model's saved RTC frame and load-time style wire, and the pre-pass cache is released on every exit. `RemeshConfig` carries the toggles that change mesh output (merge layers, tessellation quality, small-cut skip, rectangular-opening fast path), so re-meshed geometry matches the load. `dispose()` terminates the worker and rejects requests still in flight. `filterStyleWire` narrows the style wire to a subgraph's ids. The load path itself is unchanged.

- [#6297](https://github.com/LTplus-AG/ifc-lite/pull/6297) [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64) Thanks [@louistrue](https://github.com/louistrue)! - Resizing a wall now rebuilds its 3D shape with the same wasm mesher the model was loaded with, so the wall is cut by its openings and its windows and doors move with it ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). Undo and redo rebuild it again. The rebuilt mesh lands in the model's own coordinate frame, including georeferenced and federated models, which also corrects the position of walls authored in the viewer on models whose storeys are not at the origin. When a shape can't be rebuilt, a notice says why and the edit is kept. That happens for a model not loaded from IFC, or one whose mesh is shared with other elements. `RemeshClient` gains `styleWire(source)` for capturing a model's style colours once, and marks itself dead when its worker fails or a request times out, so later requests reject instead of hanging.

- [#6269](https://github.com/LTplus-AG/ifc-lite/pull/6269) [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180) Thanks [@louistrue](https://github.com/louistrue)! - Expose shared Rust `IfcSweptDiskSolid` analytic descriptions and centreline measurements through the WASM engine and `GeometryProcessor`. Results preserve exact line and arc definitions in IFC Z-up absolute-world metres, with optional product STEP ID filtering and explicit unsupported diagnostics.

### Patch Changes

- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`443e013`](https://github.com/LTplus-AG/ifc-lite/commit/443e013ac6c1b5664a43c9b5df2e5600219c706b), [`d3d2d6f`](https://github.com/LTplus-AG/ifc-lite/commit/d3d2d6fd64ef66ffb6dc4f117c188661ecfa05a5), [`c2b72b7`](https://github.com/LTplus-AG/ifc-lite/commit/c2b72b78ac6da3830267eec5f32cc6baf22055d8), [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f), [`509a65e`](https://github.com/LTplus-AG/ifc-lite/commit/509a65e267ea45a4f5e8285a1e34b9b54fa70dbb), [`9bd4d3c`](https://github.com/LTplus-AG/ifc-lite/commit/9bd4d3c88336de33eb20d3d405989c1f2d8297cf), [`88b454a`](https://github.com/LTplus-AG/ifc-lite/commit/88b454a10da0f27b90799cbc1469fccf9d70a2c7), [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`773a54f`](https://github.com/LTplus-AG/ifc-lite/commit/773a54ff450d872bc6cd49ec7e0a1108b965cf96), [`da22190`](https://github.com/LTplus-AG/ifc-lite/commit/da22190245789a7e3240b8dbb6de5717415ac448), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180), [`673cb3f`](https://github.com/LTplus-AG/ifc-lite/commit/673cb3f38c1eea117c2176565b6937538c3dfaa5), [`0ae5784`](https://github.com/LTplus-AG/ifc-lite/commit/0ae5784d8251134aab778e9c86e787f2f77286cd)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/wasm@10.2.0

## 7.5.2

### Patch Changes

- Updated dependencies [[`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c), [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90), [`975c430`](https://github.com/LTplus-AG/ifc-lite/commit/975c43086065cc7eaaf841d18f6f5ecbe626f0bd), [`b218ab4`](https://github.com/LTplus-AG/ifc-lite/commit/b218ab440fc09011c6bb1d39524525120e119cb1), [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9), [`6bf4181`](https://github.com/LTplus-AG/ifc-lite/commit/6bf418103e872f13666037ae4868e03468e3840c), [`d2cfb9e`](https://github.com/LTplus-AG/ifc-lite/commit/d2cfb9e66affc2674d6de5da44ecdc5d8a76b59e), [`477c1d5`](https://github.com/LTplus-AG/ifc-lite/commit/477c1d5ef5bb5057ff12f9d074270ec2359b39e1), [`db7f991`](https://github.com/LTplus-AG/ifc-lite/commit/db7f991eb63998c65389a28e7331ac984a5448ad)]:
  - @ifc-lite/wasm@10.1.1
  - @ifc-lite/data@6.0.0

## 7.5.1

### Patch Changes

- [#5257](https://github.com/LTplus-AG/ifc-lite/pull/5257) [`8d45322`](https://github.com/LTplus-AG/ifc-lite/commit/8d45322f544ba1c3a6352303dfb048cc5d3836a6) Thanks [@louistrue](https://github.com/louistrue)! - Fix model bounds staying poisoned for the rest of a load after one corrupted vertex ([#5210](https://github.com/LTplus-AG/ifc-lite/issues/5210)). The sampling bounds path (the default for WASM-streamed models) skipped the per-vertex validity filter, so a single garbage vertex widened the accumulated bounds permanently. Each sampled batch result is now checked once; a batch with a bound beyond the 10,000 km sanity limit is recomputed through the filtered path, which drops only the garbage vertex. The recovery is counted in the new optional `CoordinateInfo.boundsRecoveryFallbackCount`, reported by `getCurrentCoordinateInfo()` and `getFinalCoordinateInfo()`.
- Updated dependencies [[`2523acc`](https://github.com/LTplus-AG/ifc-lite/commit/2523acc5881252316439de2f69f7fab4266d559f), [`5909977`](https://github.com/LTplus-AG/ifc-lite/commit/5909977e0631cc242c421b5ded6c887acadd92ba), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c), [`c8fcbfb`](https://github.com/LTplus-AG/ifc-lite/commit/c8fcbfbfcc8e45526ef93c84ee8a254df586c10b), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`3166183`](https://github.com/LTplus-AG/ifc-lite/commit/31661831c8137f31aa6c3b0da286832ed6e16a7b), [`87d62bc`](https://github.com/LTplus-AG/ifc-lite/commit/87d62bca61704029b92882f2dd280dd497a77bd7), [`be636b4`](https://github.com/LTplus-AG/ifc-lite/commit/be636b414c11e7c5b77c2b98d0e916822ac39d09), [`e6f46cb`](https://github.com/LTplus-AG/ifc-lite/commit/e6f46cbaf7d2ea515296f40497556b2b31bc5bd2), [`76d1119`](https://github.com/LTplus-AG/ifc-lite/commit/76d1119fb1573ef81f50d03c04026be3c83674ce), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`897eb6c`](https://github.com/LTplus-AG/ifc-lite/commit/897eb6c15342ad20a032b40fcb803559bf1a10f7), [`177f6d1`](https://github.com/LTplus-AG/ifc-lite/commit/177f6d18decd296ab6c25e7ec1d8200e461ceda0)]:
  - @ifc-lite/wasm@10.0.0
  - @ifc-lite/data@5.1.0

## 7.5.0

### Minor Changes

- [#5112](https://github.com/LTplus-AG/ifc-lite/pull/5112) [`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7) Thanks [@louistrue](https://github.com/louistrue)! - Add format-neutral, immutable spatial-reference and f64 placement primitives
  for federation and source-format adapters.

### Patch Changes

- Updated dependencies [[`a11c090`](https://github.com/LTplus-AG/ifc-lite/commit/a11c090d0c86a9241bb67ce42822be5b6a631196), [`51c36ec`](https://github.com/LTplus-AG/ifc-lite/commit/51c36ecd9051769be7762d711bff705ef76866aa), [`3b0c496`](https://github.com/LTplus-AG/ifc-lite/commit/3b0c496bc2789c56812bfce40021e2beb2eb830e), [`3eaf48c`](https://github.com/LTplus-AG/ifc-lite/commit/3eaf48cd8cf10ee117be4086f78224a21e4960c8), [`9b910f4`](https://github.com/LTplus-AG/ifc-lite/commit/9b910f4ad0a187addead0f578b81e332287f0ea3), [`30984b4`](https://github.com/LTplus-AG/ifc-lite/commit/30984b4abecb838c132e5823ad51455a6ee0c15a), [`bde27c5`](https://github.com/LTplus-AG/ifc-lite/commit/bde27c581e242f8479147e865b17a5ff6a0dc436), [`b6ac473`](https://github.com/LTplus-AG/ifc-lite/commit/b6ac4730babff9ba78fa06bae8f98c14958c0cea), [`b9d0ff6`](https://github.com/LTplus-AG/ifc-lite/commit/b9d0ff6eab8dca015497c6e8e0598b81ee81a43d), [`86ffd75`](https://github.com/LTplus-AG/ifc-lite/commit/86ffd751cc783dfc4ee7a9b55508d5c75b844178), [`829b566`](https://github.com/LTplus-AG/ifc-lite/commit/829b566988aabe0ed3676b7df6082d3169df8830), [`18833c8`](https://github.com/LTplus-AG/ifc-lite/commit/18833c86af7d8ff9699970c4440d90b2235ef2f7), [`816114a`](https://github.com/LTplus-AG/ifc-lite/commit/816114ad21120e3bd84394e080c44e6679ae959d), [`3be90af`](https://github.com/LTplus-AG/ifc-lite/commit/3be90af6fa5b0446f6077ddff92873f68b58a7c0)]:
  - @ifc-lite/wasm@9.3.0

## 7.4.0

### Minor Changes

- [#4979](https://github.com/LTplus-AG/ifc-lite/pull/4979) [`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0) Thanks [@louistrue](https://github.com/louistrue)! - Every pre-worker geometry phase that could wait on a single worker's reply forever now has a bound. `GeometryProcessor.processParallel` accepts a new opt-in `stallPhaseHandle` (`StallPhaseHandle`, `{}`), filled in synchronously with a `getStallPhase(): StallPhase` reader over the pool's own gate state (`'prepass' | 'shard-scan' | 'styles-gate' | 'entity-index-gate' | 'workers'`) — pass it to know which phase a "Geometry stream stalled" watchdog was actually waiting on, instead of guessing. `GeometryProcessor.processAdaptive` forwards the handle only when it selects that parallel worker-pool path; small-file and no-worker serial paths leave it unset. A silent `scan-shard` reply now falls back to the serial pre-pass; a silent `resolve-styles-shard` slice is treated as empty and the load proceeds with the slices that answered; a silent `finalize-styles` reply drains every held chunk with default colours. Each bound scales with file size and records a typed `failuresByReason` entry (`shard-scan-timeout` / `style-slice-timeout` / `styles-finalize-timeout`) in `GeometryDiagnostics` — the happy path where nothing hangs is byte-identical and emits none of them ([#4902](https://github.com/LTplus-AG/ifc-lite/issues/4902)).

### Patch Changes

- Updated dependencies [[`faadbb4`](https://github.com/LTplus-AG/ifc-lite/commit/faadbb409bc67bb5ace32757db050dd0ed83814f), [`531246a`](https://github.com/LTplus-AG/ifc-lite/commit/531246a1a9f53ea6b66f7f1d140c7df268adc242), [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`dce19f5`](https://github.com/LTplus-AG/ifc-lite/commit/dce19f57399b9e75901fa5c4283adf781681301e), [`0e8a421`](https://github.com/LTplus-AG/ifc-lite/commit/0e8a4217514dcfacc7c488a230de244288428e1b), [`86dafce`](https://github.com/LTplus-AG/ifc-lite/commit/86dafced6e166889514a8514a23419659d0e7ce6), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`bab4e30`](https://github.com/LTplus-AG/ifc-lite/commit/bab4e30f438ac0bb585ea00a62a1a98a8221bede), [`24b2416`](https://github.com/LTplus-AG/ifc-lite/commit/24b24167e7213ed8f8c8d92211ec38c7221b9a11), [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f), [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325), [`3a47a0c`](https://github.com/LTplus-AG/ifc-lite/commit/3a47a0c2bb70966741882f8a0bae996823b9881f), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c), [`50c23d4`](https://github.com/LTplus-AG/ifc-lite/commit/50c23d4321252a2fafff41e085e64e351c2cdb31)]:
  - @ifc-lite/wasm@9.2.0
  - @ifc-lite/data@5.0.0

## 7.3.0

### Minor Changes

- [#4906](https://github.com/LTplus-AG/ifc-lite/pull/4906) [`8ccfa05`](https://github.com/LTplus-AG/ifc-lite/commit/8ccfa0573331dc2ecc602b74945f8cc54229829b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A federation no longer renders a different scene depending on which model loaded first. Previously, loading a small-coordinate model (no RTC offset) before a large-coordinate one left the small model in the raw frame while the large model used its own anchor, and `federationFrameInfo` reported a frame the large model was not drawn in. Now, after every federated load settles, the viewer converges every loaded model onto one anchor: the earliest-loaded model with a `wasmRtcOffset`. It reads the final set of loaded models, so loads that overlap and finish in either order end in the same scene. `federationFrameInfo` applies the same rule, so a near-origin model or a raw point cloud loaded first no longer defines the reported frame.
  
  The new `@ifc-lite/geometry/rtc-rebase` module (`convergeGeometryOntoRtcAnchor`) moves a model by translating each mesh's double-precision `origin` and its `coordinateInfo` (`wasmRtcOffset`, `wasmRtcFrame`, `originalBounds`, `shiftedBounds`). The float32 vertex `positions` never change, so millimetre detail survives map-coordinate anchors, where one float32 step is 0.25 to 0.5 m. The absolute-world `geometryAabb` and `localToWorld` fields are RTC-invariant and are left alone. The viewer withdraws a moved model's spatial index before rebuilding it.
  
  Point clouds are never moved, because they never join the RTC frame. A model with GPU-instanced geometry cannot be moved after load: the viewer names it in a warning and still converges every other model.

- [#4888](https://github.com/LTplus-AG/ifc-lite/pull/4888) [`6a9fc13`](https://github.com/LTplus-AG/ifc-lite/commit/6a9fc132731132bbbec2d9241242ae99e063a27e) Thanks [@louistrue](https://github.com/louistrue)! - A single element whose geometry never finishes no longer has to fail the whole load with "Geometry stream stalled". `processAdaptive` and `processParallel` accept a new opt-in `hungJobTimeoutMs` (use `DEFAULT_HUNG_JOB_TIMEOUT_MS`, 45 s). With it, the parallel pool replaces a worker stuck inside one geometry call, re-runs that call one element at a time, and skips only an element that stays silent for twice the budget. It reports those elements on `complete.skippedHungElements` (express ids and counts by IFC type) and keeps the replaced worker's diagnostics. Recovery is off unless requested, so a consumer that does not read `skippedHungElements` never receives a partial model. A new `signal` option terminates the worker pool when a consumer abandons the stream, which `return()` alone could not do while the stream waited on a silent worker. The viewer opts in, tells the user which element types were left out, never caches a partial model, and aborts the pool when it closes a stream.

### Patch Changes

- [#4920](https://github.com/LTplus-AG/ifc-lite/pull/4920) [`603d987`](https://github.com/LTplus-AG/ifc-lite/commit/603d9872bef5d340cccfc76fe0708f2feaafad49) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Correct the `hasLargeCoordinates` docstring on `CoordinateInfo`: it only
  tracks whether the JS-side `originShift` fired, and stays `false` when the
  WASM mesh pass already re-based the model onto `wasmRtcOffset` instead.
  Neither field alone is a general "was this model shifted?" flag; use
  `hasLargeCoordinates || wasmRtcOffset !== undefined`. No behaviour change.
- Updated dependencies [[`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/data@4.5.0

## 7.2.0

### Minor Changes

- [#4880](https://github.com/LTplus-AG/ifc-lite/pull/4880) [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744) Thanks [@louistrue](https://github.com/louistrue)! - BCF viewpoints are written in IFC world coordinates outside the viewer too ([#4879](https://github.com/LTplus-AG/ifc-lite/issues/4879)). `ifc-lite clash --bcf`, the MCP playground's `clash_bcf_export` and `bim.bcf.createViewpoint({ camera: bim.viewer.getCamera() })` wrote render-frame (origin-shifted, RTC-local) cameras, so other BCF tools put the camera hundreds of kilometres from a georeferenced building. A new `@ifc-lite/geometry/world-frame` entry point holds the one render frame <-> world conversion (`renderFrameWorldOffset`, `totalYupOffset`, `ifcToViewerAxes`, `viewerToIfcAxes`, `federationFrameInfo`), which the viewer, CLI, playground and SDK all use. `@ifc-lite/bcf` adds `viewpointFromWorld`, the inverse of `translateViewpoint` that keeps viewpoints written by ifc-lite before [#4806](https://github.com/LTplus-AG/ifc-lite/issues/4806) in place. In the SDK, `ViewerBackendMethods` gains an optional `getRenderFrameOffset()`; when a backend provides it (the viewer does), `bim.bcf.createViewpoint()` adds it and `bim.bcf.extractViewpointState()` subtracts it, so viewpoints are world coordinates and extracted cameras are ready for `bim.viewer.setCamera()`. Backends without it, and `new BCFNamespace()` with no backend, behave as before.

## 7.1.0

### Minor Changes

- [#4842](https://github.com/LTplus-AG/ifc-lite/pull/4842) [`12482c5`](https://github.com/LTplus-AG/ifc-lite/commit/12482c5f64c1298782508d536af65c4b30c342b2) Thanks [@louistrue](https://github.com/louistrue)! - Expose the mesh producer's exact RTC frame, persist it in cache format v20, and let grid, alignment, and symbolic overlay extraction use that frame instead of independently voting on coordinate shifting.

### Patch Changes

- [#4839](https://github.com/LTplus-AG/ifc-lite/pull/4839) [`3b10435`](https://github.com/LTplus-AG/ifc-lite/commit/3b10435ab117b1fcaf3ad7c47f7d9fdf74e0f2a4) Thanks [@louistrue](https://github.com/louistrue)! - Use the WASM pre-pass RTC decision for incremental mesh processing while retaining coordinate inference only for native producers without frame metadata.
- Updated dependencies [[`12482c5`](https://github.com/LTplus-AG/ifc-lite/commit/12482c5f64c1298782508d536af65c4b30c342b2)]:
  - @ifc-lite/wasm@9.1.0

## 7.0.2

### Patch Changes

- [#4823](https://github.com/LTplus-AG/ifc-lite/pull/4823) [`d65019b`](https://github.com/LTplus-AG/ifc-lite/commit/d65019bf483643d287f5eba517fc6934c82e862d) Thanks [@louistrue](https://github.com/louistrue)! - Clean analytic prism cuts before their final ulp weld so removable slivers cannot choose a surviving seam coordinate, while preserving the audited pre-clean result when hygiene would open the surface.

## 7.0.1

### Patch Changes

- [#4753](https://github.com/LTplus-AG/ifc-lite/pull/4753) [`f55d749`](https://github.com/LTplus-AG/ifc-lite/commit/f55d7492893406a59d86a6cba4b41a80aa2589d9) Thanks [@louistrue](https://github.com/louistrue)! - `CoordinateHandler` now decides at the exported `NORMAL_COORD_THRESHOLD_M` instead of a private copy of its value, and the federation RTC override (a caller-supplied shared offset wins over the model's own detected offset, and forces the shift) is resolved by one function for all three WASM mesh paths. No behaviour change: every copy held the same rule, which is what made the drift invisible. The viewer's map-absolute detection radius now imports that same constant instead of repeating its value; the radius is unchanged at 10 km.
- Updated dependencies [[`0635737`](https://github.com/LTplus-AG/ifc-lite/commit/06357376a7badddf9359e0663999964948504e6e), [`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76), [`6fa3d14`](https://github.com/LTplus-AG/ifc-lite/commit/6fa3d1425a822c5dcc3f0e811b809791eea163da), [`be17583`](https://github.com/LTplus-AG/ifc-lite/commit/be175830fb938af4dde6c1f6990b1faa194c8771)]:
  - @ifc-lite/wasm@9.0.1

## 7.0.0

### Major Changes

- [#4650](https://github.com/LTplus-AG/ifc-lite/pull/4650) [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b) Thanks [@louistrue](https://github.com/louistrue)! - Remove `exportKmz`, which wrapped GLB bytes in a KMZ that Google Earth cannot load. Use `exportKmzFromMeshes`, which embeds the supported COLLADA model format.

- [#4642](https://github.com/LTplus-AG/ifc-lite/pull/4642) [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7) Thanks [@louistrue](https://github.com/louistrue)! - `setEntityIndex`, `finalizePrepassStyles` and `buildPrePassStreamingSharded` now throw when their parallel column arguments disagree in length, instead of trapping the worker instance (`panic=abort`) or silently doing nothing. A rejected `setEntityIndex` also drops the previous file's index, content caches and pipeline diagnostics before it throws, so a worker reused across loads no longer resolves the next file's references through the previous file's byte offsets. Calling `setEntityIndex` with empty columns now clears the index, and the next batch scans its bytes. The geometry worker no longer replays a rejected entity index when it re-initialises its IfcAPI.
  
  **Migration:** callers must be ready for `setEntityIndex`, `finalizePrepassStyles` and `buildPrePassStreamingSharded` to throw on columns of unequal length (`finalizePrepassStyles` needs exactly four colour floats per id). A caller that used `setEntityIndex` with empty columns as a no-op that kept the current index must stop doing so: it now clears the index.

### Patch Changes

- [#4664](https://github.com/LTplus-AG/ifc-lite/pull/4664) [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix JSON-LD and STEP export silently exporting the whole model when an active isolation filter matches zero entities — the last two formats still carrying the null-vs-empty collapse that [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) removed for GLB and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) for OBJ.
  
  Measured on `hello-wall.ifc` before the fix: a zero-match `jsonld` export was byte-identical to a whole-model one (1491 bytes, 9 `@graph` nodes both ways), as was `step` (79580 bytes, 1045 entities both ways), while a real `IfcWall` filter narrowed correctly to 1 node / 46 entities. The two calls were in fact indistinguishable, because the signature could not express the difference.
  
  The `exportJsonld` / `exportStep` wasm bindings took a bare slice and mapped an empty one back to "no filter." Both bindings now use `Option<Vec<u32>>` (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), exposed as `Uint32Array | undefined` in `GeometryProcessor` and `IfcLiteBridge`. JSON-LD's stable Rust `JsonLdOptions::included: Vec<u32>` field keeps its existing shape and behavior for downstream callers; the additive `export_jsonld_with_filter` entry point carries the explicit optional filter used by wasm. An active-but-empty filter now yields an empty `@graph` and a header-only STEP file instead of the whole model. `ifc_lite_export::export_step_json` already took an `Option` and needed no change; only the binding above it did.
  
  Mirroring the same-PR follow-up [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) each needed: `ifc-lite export --format jsonld|step` (`packages/cli/src/commands/export-rust-formats.ts`) used to pass an explicit empty `Uint32Array` whenever no `--type`/`--storey`/`--where`/`--limit` filter was requested, which under the new convention would read as "isolation active, matches nothing" and fail-close every unfiltered export. Both branches now pass `undefined` when their filter is inactive. There is no MCP or viewer caller to update: the MCP server exposes no JSON-LD or STEP export tool, and the viewer's STEP path is the TypeScript `StepExporter`, not this binding.
  
  Also closes the guard asymmetry these two formats had with their siblings. `obj` and `gltf`/`glb` each carry a second, independent check on the produced artifact, so neutering the CLI's shared zero-match guard still leaves them failing closed; `jsonld` and `step` had that guard and nothing else. `@ifc-lite/export` gains `countJsonldNodes` and `countStepEntities` (`packages/export/src/zero-content.ts`) — both writers emit a valid, non-zero-byte document even when every entity is filtered out (JSON-LD keeps its `@context`, the STEP writer regenerates its ISO-10303-21 header), so a byte-length check cannot see an empty export and node/entity count is the content signal. The CLI's `jsonld` and `step` branches now `fatal()` when either comes back 0.
  
  That second check is reachable on its own, not only behind the zero-match guard: `ifc-lite export --format jsonld --type IfcProject` matches an entity but produces no `@graph` node, and used to write that empty document as a reported success.
- Updated dependencies [[`d03e3ce`](https://github.com/LTplus-AG/ifc-lite/commit/d03e3ce4a01dffb60d8951a3ac13f17db37c3415), [`b1a22d7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a22d721e4873883badbdb637630ea0ff88ea82), [`aef7203`](https://github.com/LTplus-AG/ifc-lite/commit/aef7203665f5374f2e867aa4bd43f26ef517c578), [`2343871`](https://github.com/LTplus-AG/ifc-lite/commit/2343871ceed4f42503e770c0a4e593e8827e9f91), [`5f3a915`](https://github.com/LTplus-AG/ifc-lite/commit/5f3a915bc061d4155fb80a6f195b845f4a147a6b), [`8d6df23`](https://github.com/LTplus-AG/ifc-lite/commit/8d6df23e670fbdd771643631d8960db6af99c6da), [`d731f16`](https://github.com/LTplus-AG/ifc-lite/commit/d731f16988996bcba5f5ef01283cdf1c8ab041ba), [`b5920f3`](https://github.com/LTplus-AG/ifc-lite/commit/b5920f316c6dd27030f8b2390deb803a0b9deef8), [`74ba2f2`](https://github.com/LTplus-AG/ifc-lite/commit/74ba2f24e664b37b96e871620fbfdbab653042f3), [`c53b946`](https://github.com/LTplus-AG/ifc-lite/commit/c53b946b5411d613fb5316f48fd03949cf656f75), [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`9f32c63`](https://github.com/LTplus-AG/ifc-lite/commit/9f32c63083c9341871adac1d645c533c7afcac87), [`eb1b2b1`](https://github.com/LTplus-AG/ifc-lite/commit/eb1b2b1704d0ad5c8a0ee546871e8a266eb53955), [`4091265`](https://github.com/LTplus-AG/ifc-lite/commit/4091265e59279c87444d13f1d25537c00a430797), [`ec446fd`](https://github.com/LTplus-AG/ifc-lite/commit/ec446fd10b5e09724d88be75400119c1456afe6a), [`5ae670d`](https://github.com/LTplus-AG/ifc-lite/commit/5ae670d9701623b98414aafbedc3e8606db9bfa3), [`bbedaf6`](https://github.com/LTplus-AG/ifc-lite/commit/bbedaf629c635e102a3f65e2f7ba3feb77300d98), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`a4e04e7`](https://github.com/LTplus-AG/ifc-lite/commit/a4e04e7868d6950e0139145319265788699d0afd), [`1f0f2ad`](https://github.com/LTplus-AG/ifc-lite/commit/1f0f2ad8fd3476cb705b0d32e00d07f874705088), [`c3492d1`](https://github.com/LTplus-AG/ifc-lite/commit/c3492d188d9353778dcb62e491cc8b1987d93767), [`7f31b01`](https://github.com/LTplus-AG/ifc-lite/commit/7f31b014f917ac038a316867673528810d9ba46a), [`9df0f93`](https://github.com/LTplus-AG/ifc-lite/commit/9df0f936e291c509c5914a8418535b1dae505517), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7), [`56cc096`](https://github.com/LTplus-AG/ifc-lite/commit/56cc09672219d33e094b81d419d360ca3ec6e26e), [`478b5fb`](https://github.com/LTplus-AG/ifc-lite/commit/478b5fba37108dd0cf19cd2f71d71158e204f42f), [`6f5e74b`](https://github.com/LTplus-AG/ifc-lite/commit/6f5e74b028d4e8a2b94b05ead18163dd0c46ce9a), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/wasm@9.0.0
  - @ifc-lite/data@4.4.0

## 6.0.0

### Major Changes

- [#4628](https://github.com/LTplus-AG/ifc-lite/pull/4628) [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798) Thanks [@louistrue](https://github.com/louistrue)! - Keep the public geometry bridge and downloadable server binary aligned with the implementations they expose.
  
  - `@ifc-lite/geometry`: `GeometryProcessor.getApi()` and `IfcLiteBridge.getApi()` expose the concrete `@ifc-lite/wasm` `IfcAPI`, so the breaking PDF-fidelity and scan-transfer JSON migrations in WASM 8 are also breaking for callers that obtain the API through Geometry. Geometry therefore advances to 6.0.0 instead of accepting only a dependency patch.
  - `@ifc-lite/server-bin`: publish fresh binaries containing the server-release unwinding profile, the bounded stalled-stream permit timeout, and bounded cache-invalidation walks. The previous 1.17.0 package resolves the older September 4 binary release and cannot contain those fixes.

### Patch Changes

- Updated dependencies [[`0bd9521`](https://github.com/LTplus-AG/ifc-lite/commit/0bd9521554b616c101ab61425d6dc46beb3e904d), [`7562e5b`](https://github.com/LTplus-AG/ifc-lite/commit/7562e5b3f62ec57ca49cd412e35489bbf9e2ee6e), [`9a7710c`](https://github.com/LTplus-AG/ifc-lite/commit/9a7710c9c66e2285aeb215aec5600dfbce1b070e), [`624bfa3`](https://github.com/LTplus-AG/ifc-lite/commit/624bfa3b7d1d636a6142af984613eb5bd79c09b4), [`535055e`](https://github.com/LTplus-AG/ifc-lite/commit/535055ed47af49a22bc04788a1ff7e5755a54933), [`4eef3be`](https://github.com/LTplus-AG/ifc-lite/commit/4eef3be61bcc6fea16fb1a4376a7d7340ab5dc69), [`94074df`](https://github.com/LTplus-AG/ifc-lite/commit/94074df5c7e53557e45dd838ce22990c19544df8), [`ad4672f`](https://github.com/LTplus-AG/ifc-lite/commit/ad4672fc9007f8ac86076f123a1e6020b04af7b6), [`6295f8b`](https://github.com/LTplus-AG/ifc-lite/commit/6295f8b58ee5f85be27470463e4f333f5aa11b35), [`0d8c5da`](https://github.com/LTplus-AG/ifc-lite/commit/0d8c5dac6175255d12ce758fe69c177af849dd03), [`6cc1b43`](https://github.com/LTplus-AG/ifc-lite/commit/6cc1b4362ed7ab2e909b81995bd7d4d99bc268d0), [`f7ea57f`](https://github.com/LTplus-AG/ifc-lite/commit/f7ea57f0555ca77695e28e41cfcfb0e9e7e3a2bb), [`a3aaaf0`](https://github.com/LTplus-AG/ifc-lite/commit/a3aaaf0832b0924237841075f37e76391ef200a2)]:
  - @ifc-lite/wasm@8.0.0

## 5.0.0

### Major Changes

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix GLB export silently exporting the whole model when an active isolation filter matches zero elements (reachable through "Export Visible Only" after filtering the hierarchy panel's Class tab to a type present only in a federated model's other member — the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario, for the GLB exporter specifically).
  
  `GltfOptions::isolated` (Rust) and `GeometryProcessor.exportGlb`'s `isolated` parameter (TS, across the wasm boundary) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value, so both read as "export everything". They now distinguish the two the way `packages/export/src/reference-collector.ts` and `packages/renderer/src/entity-visibility.ts` already do: `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing). `GLBExportDialog.tsx`'s two assemblers (from-meshes and the from-bytes/wasm fast path) both preserve this distinction end to end instead of collapsing it back to a boolean.
  
  Same-PR follow-up: `ifc-lite export --format glb`/`gltf` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_glb` tool (`packages/mcp/src/tools/export.ts`) both pass an explicit empty `Uint32Array` to `exportGlb` whenever no `--type`/`type` filter is requested — under the new convention that reads as "isolation active, matches nothing" and made every unfiltered GLB export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix OBJ export silently exporting the whole model when an active isolation filter matches zero elements — the OBJ twin of the GLB fix in [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) (itself the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario: filtering the hierarchy panel's Class tab to a type present only in a federated model's other member, then exporting "Visible Only").
  
  `ObjOptions::isolated` (Rust, `rust/export/src/obj.rs`) and the wasm `exportObj` binding (`rust/wasm-bindings/src/api/export_obj.rs`) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value via `Vec::is_empty()`, so both read as "export everything". They now distinguish the two the same way `GltfOptions::isolated` does after [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364): `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing) — `GeometryProcessor.exportObj` / `IfcLiteBridge.exportObj` in `packages/geometry/src`.
  
  Same-PR follow-up, mirroring the one [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) needed for GLB: `ifc-lite export --format obj` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_obj` tool (`packages/mcp/src/tools/export.ts`) both used to pass an explicit empty `Uint32Array` to `exportObj` whenever no `--type`/`type` filter was requested — under the new convention that reads as "isolation active, matches nothing" and would have made every unfiltered OBJ export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.
  
  Also adds a zero-output guard to the CLI's OBJ export path, closing the asymmetry with GLB's `countGlbMeshes` defense-in-depth check: unlike `exportGlb`, the Rust OBJ exporter has no "no render geometry" error signal — it always returns a string, even a header-only one with zero vertices. `@ifc-lite/export` gains `countObjVertices` (`packages/export/src/obj.ts`), and `export-rust-formats.ts`'s OBJ branch now `fatal()`s when it comes back 0 rather than writing that small-but-non-zero-byte file as a reported success.
  
  `packages/geometry/src/index.ts`'s two isolation-semantics doc comments (added for `exportObj`, already present for `exportGlb`-adjacent code) are folded into the existing exporter docblock rather than left as a second block, to stay under `check-module-size.mjs`'s ratchet once `main`'s current budget for this file applies — no information lost, just consolidated.

### Patch Changes

- Updated dependencies [[`6fe4fc8`](https://github.com/LTplus-AG/ifc-lite/commit/6fe4fc8ddac8cbc18f3556fa7bfa778bf6115928), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7)]:
  - @ifc-lite/wasm@7.0.0
  - @ifc-lite/data@4.2.0

## 4.4.0

### Minor Changes

- [#4276](https://github.com/LTplus-AG/ifc-lite/pull/4276) [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966) Thanks [@louistrue](https://github.com/louistrue)! - Preserve canonical triangle provenance on item-identified meshes extracted from WASM, allowing appearance tools to validate UV mapping against the actual source topology without copying geometry buffers.

### Patch Changes

- [#4217](https://github.com/LTplus-AG/ifc-lite/pull/4217) [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65) Thanks [@louistrue](https://github.com/louistrue)! - Add the missing MPL-2.0 file headers these packages ship without ([#4087](https://github.com/LTplus-AG/ifc-lite/issues/4087)).
  
  `packages/renderer/src/{bvh,raycaster,snap-detector}.ts`, `packages/geometry/src/huge-file-error.ts` and three test files carried no license notice at all. `scripts/add-license-headers.mjs --check` now runs in CI, so the omission cannot recur. No behaviour, API surface or output changes: every edit is a four-line comment at the top of a file.

- [#4306](https://github.com/LTplus-AG/ifc-lite/pull/4306) [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - New `@ifc-lite/wasm-lifecycle` package: extracts the WASM engine load-retry classification (`initWasmWithRetry`, `isTransientWasmLoadError`) and the cross-realm panic-location forwarder (`takeWasmPanicStash`, `restashWasmPanicLocation`) that `@ifc-lite/geometry` and `@ifc-lite/parser` each carried as an independently-editable "twin" copy, with nothing enforcing the two stayed in sync ([#4247](https://github.com/LTplus-AG/ifc-lite/issues/4247)).
  
  `@ifc-lite/wasm` — the one package both consumers already depend on — was deliberately not used as the shared home: it ships only the wasm-pack build output with no TypeScript build step, so a hand-written module there would gate every geometry/parser test run on a full Rust→wasm rebuild. `@ifc-lite/wasm-lifecycle` is a plain TypeScript package (its own `tsc` build, same shape as `@ifc-lite/regex-guard`) with no wasm dependency of its own, so it avoids that cost.
  
  `@ifc-lite/geometry` and `@ifc-lite/parser` now each re-export the shared module from their own `wasm-init-retry.ts` / `wasm-panic-forward.ts`, so existing imports are unchanged. No behavior change in either package.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`069020f`](https://github.com/LTplus-AG/ifc-lite/commit/069020f0ef51e8908c6fe86e6c3da011418d42d8), [`c5e583e`](https://github.com/LTplus-AG/ifc-lite/commit/c5e583e3c25349753dc415184359eba08db9c8ae), [`8ccd02d`](https://github.com/LTplus-AG/ifc-lite/commit/8ccd02dfa431b9194d7936b8966b5aabf4c34694), [`e776543`](https://github.com/LTplus-AG/ifc-lite/commit/e77654353eba7281429a2dbe7c7d973b3bbf0d9f), [`934d4e8`](https://github.com/LTplus-AG/ifc-lite/commit/934d4e819a0399b8f0b7d99b9c056e595e55cca5), [`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`32429a1`](https://github.com/LTplus-AG/ifc-lite/commit/32429a1e460fc4efee4c334037ac49a8738a5e0f), [`e844910`](https://github.com/LTplus-AG/ifc-lite/commit/e844910ce1b09db412687aa1a864649b8d77e4f6), [`cd0e214`](https://github.com/LTplus-AG/ifc-lite/commit/cd0e214cccbf81787a0b9c07735982cb101bad62), [`d4648ad`](https://github.com/LTplus-AG/ifc-lite/commit/d4648adb76466633733236087e527ff3e3780d81), [`35fa016`](https://github.com/LTplus-AG/ifc-lite/commit/35fa016128b1c660ff822e6638d3274da68ebe09), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`be64c7c`](https://github.com/LTplus-AG/ifc-lite/commit/be64c7c3e0a8895869c459a798c2d1163f23c1b9), [`37f44ac`](https://github.com/LTplus-AG/ifc-lite/commit/37f44ac632f54322b89c7813723cad7e8e2b1ba5), [`c80a6cc`](https://github.com/LTplus-AG/ifc-lite/commit/c80a6cc2450252293761bf00174703e2bfd2483f), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`994cf95`](https://github.com/LTplus-AG/ifc-lite/commit/994cf950ab7a09613460f68f9ad16196b0bb64e1), [`a1d41d8`](https://github.com/LTplus-AG/ifc-lite/commit/a1d41d8187e564606d556e46c9a96a8022797234), [`5268ba3`](https://github.com/LTplus-AG/ifc-lite/commit/5268ba33f60577d0707ac5dcfdf3ab45a16e9bd0), [`68a6af8`](https://github.com/LTplus-AG/ifc-lite/commit/68a6af8c58f27895327ca0cf2b218ea15bd14050), [`f55a14e`](https://github.com/LTplus-AG/ifc-lite/commit/f55a14ec02d5a08e22bbd06dd960edc057aa9877), [`2ab5f15`](https://github.com/LTplus-AG/ifc-lite/commit/2ab5f15a60f22cb1ed8f066ff2f41b37e4f76698), [`6ff9efa`](https://github.com/LTplus-AG/ifc-lite/commit/6ff9efaf184d466639516c2728024aa23a2f6b33), [`d39d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/d39d9a499a3fbc81650bfab7562b6d89df4a53f8), [`52532e0`](https://github.com/LTplus-AG/ifc-lite/commit/52532e01ed9513cd49144f935fd282c19158339d), [`8f8b017`](https://github.com/LTplus-AG/ifc-lite/commit/8f8b0179be76fea8cb7f21b34bb6408084e410af), [`a88027b`](https://github.com/LTplus-AG/ifc-lite/commit/a88027b9ae642da850a3515d8eef83d750b655b3), [`8198c44`](https://github.com/LTplus-AG/ifc-lite/commit/8198c44e0297657f7775a3ee6bd10855bd23c132), [`7934571`](https://github.com/LTplus-AG/ifc-lite/commit/7934571755febaae5287cc4a876bcf2c8b8b2463), [`d4e7b99`](https://github.com/LTplus-AG/ifc-lite/commit/d4e7b99baa4349f1ae096fc2f194e46a8049ccb9), [`227a93c`](https://github.com/LTplus-AG/ifc-lite/commit/227a93cd166376b76c9feaa74e7f7fad27f5c941), [`379852a`](https://github.com/LTplus-AG/ifc-lite/commit/379852a658bae039f312dcb8547629703891d2f9), [`ae85338`](https://github.com/LTplus-AG/ifc-lite/commit/ae8533851faa4fe9508d36cfb1a2ca99c240ec7b), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`6138db1`](https://github.com/LTplus-AG/ifc-lite/commit/6138db1220bd148f8226c922255441a2047d2c6b)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/wasm@6.5.0
  - @ifc-lite/wasm-lifecycle@0.2.0

## 4.3.0

### Minor Changes

- [#4014](https://github.com/LTplus-AG/ifc-lite/pull/4014) [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b) Thanks [@louistrue](https://github.com/louistrue)! - Share an exact full-source fingerprint from the existing prepass through a fresh optional per-load cell. Preserve previous Rust and JavaScript methods, worker scheduling, parser fallback and partial/final source identity.

### Patch Changes

- [#4009](https://github.com/LTplus-AG/ifc-lite/pull/4009) [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10) Thanks [@louistrue](https://github.com/louistrue)! - Add installed-source shard scanning and style resolution methods. Reuse matching load-session source bytes and binding-owned index columns, preserve the borrowed Rust index API, and transfer already-owned mesh getter buffers without redundant copies.
- Updated dependencies [[`58504e7`](https://github.com/LTplus-AG/ifc-lite/commit/58504e7ad1cb5377e2ab48fe212a5d14998fccf9), [`9dd8ba1`](https://github.com/LTplus-AG/ifc-lite/commit/9dd8ba133f4d261b3ebc9d37fbf8962a63890b8c), [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`85089b1`](https://github.com/LTplus-AG/ifc-lite/commit/85089b1ccbf43d7d9982cd8a2f7c31de8e2207df), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`e409924`](https://github.com/LTplus-AG/ifc-lite/commit/e40992485dd2a0c845225be237c65fd12603d689), [`96ea5f0`](https://github.com/LTplus-AG/ifc-lite/commit/96ea5f08e4872cb50fe9eac7a9878ff607eb3f4a)]:
  - @ifc-lite/wasm@6.4.0

## 4.2.0

### Minor Changes

- [#3678](https://github.com/LTplus-AG/ifc-lite/pull/3678) [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - HBJSON export could silently drop `IfcSpace` volumes with malformed footprints, holes, or non-extrusion bodies and still report success, with no way for a caller to tell. The Rust exporter already computed the coverage stats (`spaces` seen, `rooms` emitted, `skipped`) but they never crossed the wasm boundary — `GeometryProcessor.exportHbjson` / `IfcLiteBridge.exportHbjson` only ever returned the raw bytes.
  
  Added `GeometryProcessor.exportHbjsonWithStats(buffer, name)` and `IfcLiteBridge.exportHbjsonWithStats(content, name)`, returning `{ content: Uint8Array; stats: HbjsonStats }` alongside the existing byte-only methods (unchanged, still supported). `HbjsonStats` (also exported) carries `spaces`, `rooms`, `skipped`, `apertures`, `doors`, `shades`, `constructions`, and `interiorAdjacencies`, mirroring the Rust `ifc_lite_export::HbjsonStats` contract.

- [#3528](https://github.com/LTplus-AG/ifc-lite/pull/3528) [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c) Thanks [@louistrue](https://github.com/louistrue)! - Carry the originating `IfcRepresentationItem` id on GPU-instanced occurrences, so a host can drill from a rendered instanced piece back to the entity in the IFC source ([#2985](https://github.com/LTplus-AG/ifc-lite/discussions/2985)).
  
  The instancing path has always been per representation item — `collect_submeshes_from_item_inner` emits one sub-mesh per item and tags it with that item's express id, which is why a two-solid `IfcRepresentationMap` instanced N times produces two templates rather than one. The id was computed at every step and then dropped: `RawInstanceOccurrence` had no field for it even though the colour lookup one line up already read `sub.geometry_id`, and the `InstanceMeshRef` the browser batch hands the encoder had none either, which lost it for the template as well as for its occurrences. A flat mesh reported `geometryItemId`; the same geometry, instanced, reported nothing — and "no item id" is indistinguishable from "this geometry has no item", so the loss was silent.
  
  The IFNS wire format goes to version 2 to carry it. Header word 7, written as a literal `0` and read by nobody in v1, becomes the instance record STRIDE IN BYTES: 88 for the base record (templateIndex, entityId, colour, transform), 92 when it also carries the trailing `itemId` u32. The stride is now DERIVED from that word in one place per language rather than repeated as a literal in four, and the encoder derives it from the DATA — a model whose producer names no representation item writes 88-byte records rather than 4 bytes of zeros per occurrence (~800 KB on a 200k-occurrence model, written, cached verbatim and re-read on every load).
  
  A stride rather than a flags word, because per-instance fields are APPEND-ONLY in a fixed canonical order and the stride is what tells a reader how many trailing fields are present. A decoder must REJECT a flag bit it does not know — an unknown bit changes the stride unknowably — so flags buy no forward compatibility over the version word they duplicate. A stride the decoder READS buys exactly that, and both suites prove it against bytes rather than prose: a synthesised version-3 shard at stride 96 (base + itemId + 4 bytes of a field that does not exist yet) decodes here with every known field intact and the unknown tail stepped over.
  
  Both decoders became PERMISSIVE on version: v1 (stride 88, no trailing fields) and any version at or above 2 whose declared stride is readable and valid. So the v1 shards already sitting in browser caches still load, reporting no item id rather than failing. The strictness moved to where it belongs — the stride: below the 88-byte base record, not a multiple of 4, or too large for the instance table it implies to fit the buffer, is refused, because a mis-strided read yields plausible garbage instead of an error. Version 0 is refused. The claim is tested against bytes rather than asserted: a real v1 shard, frozen in both the Rust and the TypeScript suite and never regenerated, is decoded by the current decoders and round-tripped through the cache section.
  
  The alignment rule is there because the two statements of the format have to refuse the same shards. The TypeScript decoder views the pooled data as `Float32Array` over the shard buffer, so an odd stride pushes that offset off a 4-byte multiple (stride 90 with one template and one instance lands on 170) and the view constructor throws an opaque `RangeError`; Rust reads the identical bytes through byte slices and decoded every base field happily. On a shard the permissive-version rule promises to read, one side used to succeed and the other to fail with the wrong error.
  
  **ONE CACHE INVALIDATION, DELIBERATELY.** `@ifc-lite/cache`'s `FORMAT_VERSION` moves 15 → 16, so the viewer's cache key (`ifc-<bytes>-<fingerprint>-v<FORMAT_VERSION>…`) moves with it and every existing entry misses once and re-meshes. That cost buys a closed deploy-skew window. The InstancedShards section stores shard bytes VERBATIM and never re-encodes, so a v2 shard this build writes into IndexedDB would otherwise sit under a key an OLDER bundle also matches — a tab opened before the deploy, an edge still serving the previous build, a rollback. That bundle's decoder is a strict `version !== 1` throw, and `useGeometryStreaming` swallows it with a `console.warn`: every instanced occurrence disappears while the flat geometry keeps drawing, so it reads as missing geometry rather than as a version error. The bump splits the keyspace instead — the old bundle looks for v15, misses, re-parses, and writes v1 shards it can read; this build looks for v16. No shared key.
  
  Belt and braces beside that key, because shard bytes travel by more routes than one key: the encoder writes **version 1** whenever the derived stride is the bare 88-byte base record, with header word 7 at the literal `0` v1 wrote there. Such a shard carries no trailing field, so it IS a v1 shard byte for byte and a pre-[#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985) decoder reads it. Only a widened 92-byte record claims v2.
  
  The stride predicate is read off the occurrences the encoder actually WRITES — the collated template occurrences plus the flat singletons — not off the input mesh slice. `collate_refs` drops members (an empty non-instanceable mesh, an all-empty representation group), so a batch whose only id-bearing entry was a dropped one used to declare 92 and then write `0` into every record it emitted: the zero-filled widened record the data-derived stride exists to prevent, and a `carriesItemIds: true` that lied to the consumer.
  
  Two smaller gaps on the same terrain close with it, neither needing a wire change. A sub-threshold occurrence that recovers FLAT (`recover_flat` in the browser batch, `recover_orphan_occurrences` in the native finalize) never reaches the shard at all, so its id rides the recovered `MeshData` through `with_style_metadata` instead. And `Scene.getInstancedMeshDataPieces` now stamps `geometryItemId` on each materialized piece, so an exporter or a source-navigation consumer reading instanced geometry is not worse off than one reading flat geometry.
  
  The id stays CPU-side. It is deliberately absent from the GPU per-instance vertex buffer, whose 88-byte layout is packed identically by the instanced pipeline, the shadow pass and the picker: this is host-query data ("which entity produced this piece"), not shading data.
  
  New surface: `DecodedInstance.itemId?` and `DecodedInstancedShard.carriesItemIds` (`@ifc-lite/geometry`), `InstancedRenderTemplate.itemIds?` (`@ifc-lite/renderer`), `item_id` fields on `InstanceMeshRef` / `DecodedInstance` / `RawInstanceOccurrence` / `InstanceRecord` and `MeshData::style_geometry_item_id` / `recover_occurrences_flat` in the Rust crates. Minor rather than patch: the wire version moved and every one of those is an addition to a public surface. `carriesItemIds` is REQUIRED, not optional, and that is the one thing here breaking for a TypeScript consumer who constructs a `DecodedInstancedShard` by hand rather than receiving it from `decodeInstancedShard` (only tests in this repo do). It is required on purpose: it is what a consumer keys the per-occurrence id column off, so an omitted flag would read as "no ids" and drop them silently — absence looking exactly like success, which is the defect this whole change is about.
  
  BREAKING FOR THE RUST CRATES, and this changeset cannot express it. `ifc-lite-geometry` and `ifc-lite-processing` are published to crates.io, and four `pub` structs that callers construct literally gain a `pub` field: `InstanceMeshRef.item_id` and `DecodedInstance.item_id` in geometry, `RawInstanceOccurrence.geometry_item_id` and `InstanceRecord.geometry_item_id` in processing. None is `#[non_exhaustive]`, so any downstream exhaustive struct literal stops compiling — and both breaks are demonstrated in-repo, since the field additions broke the literals in `rust/export/src/gltf.rs`, `rust/export/src/usd/tests.rs` and three `rust/processing/tests/` files. Measured against the published 7.1.1 with `cargo +stable semver-checks check-release -p <crate> --baseline-version 7.1.1 --release-type minor`: both report `constructible_struct_adds_field` and "semver requires new major version" (196 checks, 195 pass, 1 fail). `scripts/sync-versions.js` derives the Cargo version from the highest npm package version, so a `minor` here would ship 7.1.1 → 7.2.0 and break anyone pinned to `ifc-lite-geometry = "7"` on an ordinary `cargo update`. The remedy this repo provides is `rust-major-offset.json`, and this PR APPLIES it: `majorOffset` goes from 1 to 2, in its own commit, with the re-synced Cargo manifests and `Cargo.lock` beside it — the shape [#3326](https://github.com/LTplus-AG/ifc-lite/issues/3326) established for the 0 → 1 move. `[workspace.package] version` moves 7.1.1 → 8.1.1 as a result, so the crates publish as a major while the npm packages stay on a minor. `node scripts/check-rust-major-offset.mjs` is green on the branch: "Rust crate version 8.1.1: crates run 2 major(s) ahead of npm 6.1.1. 14 internal dependency literal(s) across 8 manifest(s) agree, over 48 workspace package(s) scanned." `scripts/check-rust-semver.mjs` stays the backstop, and it now has something to compare: its "nothing to gate" line appears only when every crate is already on crates.io at the workspace version, and 8.1.1 is not published.

- [#3420](https://github.com/LTplus-AG/ifc-lite/pull/3420) [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096) Thanks [@louistrue](https://github.com/louistrue)! - Report a refused oversized express id on every load path, not just one ([#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395)).
  
  Refusing a record whose instance name does not fit `u32` is only half a guard; the other half is saying so. The first version of this fix wired the report into one TypeScript path and one wasm entry point, which left every other consumer returning a model that was quietly short — a missing bound corrupts, a missing report returns a truncated success, and the second failure is the harder one to notice because a load with nothing to refuse looks identical.
  
  **The canonical viewer path.** For a file at or above 2 MB the geometry pre-pass has already scanned it and hands the parser worker its entity-index columns, so `scanIfcEntities` never scans at all. A refused record is absent from those columns by construction, so nothing downstream can recount it. The refusal now travels with them: the pre-pass `entity-index` event carries `oversizedIdCount`, `processParallel`'s `onEntityIndex` callback receives it as a fourth argument, `WorkerParser.setEntityIndex` takes it as an optional fourth parameter, and `PreScannedEntityIndex.oversizedIdCount` feeds it into the existing `console.warn` + `onDiagnostic` report. `EntityScanResult.oversizedIdCount` is therefore trustworthy on the `pre-scanned` path now, where its own documentation previously had to warn that a zero proved nothing.
  
  **A shard hands back offsets, not a count, and does not report.** `scanEntityIndexShard` returns `oversizedIdStarts`, the global start byte of each record that shard refused. A shard begins at an arbitrary byte, so it can start inside a quoted value, and `EntityScanner` has no quote context — its only guard is the shape `#<digits>[ws]*=`, which a string literal containing `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)=IFCWALL(` satisfies. A shard therefore refuses records the file never declared, arbitrarily many of them, and a per-shard report would warn "skipped N records" about a file that is fine. The main-thread stitch keeps only the offsets at or after the boundary it validated for that shard — the same boundary its records are cut at — and reports once per load. Native does the same: `build_entity_index_parallel` reports after its stitch, and `ifc_lite_processing::scan_shard_with_refusals` / `scan_shard_classified_with_refusals` hand the offsets to whoever stitches them.
  
  **The native and second-wasm paths.** `ifc_lite_core::report_oversized_ids` is the one place Rust words this report; `build_entity_index`, `ColumnarEntityIndex::from_scan`, `build_entity_index_parallel`, the streaming processor scan and both wasm scan entry points call it, so the CLI, server and Python wheel no longer return a model silently missing the record. It goes to stderr by default, and the wasm bindings point it at the browser console from `#[wasm_bindgen(start)] init()`, which runs when the module loads, because `wasm32` has no stderr to write to.
  
  A refusal stays a **diagnostic, not an error**: `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)` is a legal ISO 10303-21 instance name, so failing the load would turn one lost record into a lost file that is otherwise fine, and would make native refuse a file the browser still opens.
  
  The `@ifc-lite/geometry` and `@ifc-lite/wasm` additions are optional or additive, so their
  callers compile and behave unchanged. `@ifc-lite/parser` is NOT: `EntityScanResult` gains a
  REQUIRED `oversizedIdCount`, so anything constructing that shape must supply it. See the
  `parser-express-id-u32-bound` entry for the breaking notice and migration.

- [#3442](https://github.com/LTplus-AG/ifc-lite/pull/3442) [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Step 1 of [#3440](https://github.com/LTplus-AG/ifc-lite/issues/3440): report the boolean results that come back torn.
  
  Every boolean op's accept path validated its kernel output through `validate_mesh`, which checks position/normal finiteness and index bounds and nothing else, so a result with a hole in it was accepted silently and left no trace anywhere. The kernel's boolean entry points (`subtract_mesh`, `subtract_mesh_many`, `union_mesh`, `union_meshes`, `intersection_mesh`) now also run the closure audit the analytic prism-cut path rejects on — `directed_closed`, or failing that the hairline tolerance `closed_or_hairline` — over the mesh each op is about to return, and record a failure through the same channel the CSG diagnostics already report through. The hairline half is not decoration: without it every T-junction subdivision mismatch would be recorded, and tessellated hosts routinely carry those; the analytic path accepts them at every one of its own gates, so a census that counted them could not be read.
  
  This records, it does not gate. `validate_mesh` returns exactly what it returned before, and every op still returns the mesh it returned before. A hard gate here would silently reroute every currently-torn host onto its fallback path across difference, union and intersection at once, and nothing today can say whether those hosts would land better or worse. That measurement is what this diagnostic exists to produce, not something to assume in the same change that adds the check.
  
  Each op audits the mesh it hands back, once. `subtract_mesh_many` audits after the last chunk rather than per chunk, and `union_meshes` audits the union it returns rather than each pairwise intermediate the caller never sees — a record about a mesh nobody receives is noise the per-host count cannot correct for. A group the batched path rejects returns the host un-cut before the audit runs, so it still records nothing, as its contract says.
  
  What changes for you: hosts that previously loaded with no CSG failure recorded can now report one, which moves `totalCsgFailures`, `failuresByReason`, `worstHosts` and `silentNoOps` on the `complete` event's `diagnostics`, and trips the "N CSG failure(s)" console warning. No export is added, removed or renamed and the geometry handed to callers is unchanged, so nothing here forces a code change on your side. The level is `minor` rather than `patch` as a judgement call: a package that starts reporting a new class of diagnostic is doing something new, not correcting what it already reported.
  
  That console warning's wording is corrected in the same change. It claimed "some openings/voids may be left uncut", which was never true of every reason it counted — `CutterUnionUnavailable` and `PolygonalBoundedHalfSpaceFallback` both leave the cut applied — and is not true of the new record at all, where the cut is applied and only the tessellation is not closed. It now points at `diagnostics.failuresByReason` for which reason it actually is.
  
  Cost: one hash sweep over the returned triangles per accepted boolean op, plus the hairline sweep only when the strict audit fails. Measured base (`140a6d854`) versus this branch with `scripts/perf/probe.sh --iters 5`: FZK-Haus stayed at 9 ms best total (geometry 5 -> 4 ms), and the CSG-heavy ISSUE_129 stayed effectively flat at 605 -> 604 ms best total (geometry 586 -> 586 ms). Mesh, vertex and triangle counts were byte-for-byte identical in both runs; ISSUE_129's diagnostic count rose 1 -> 9, which is the intentional new observation rather than a geometry change.

- [#3691](https://github.com/LTplus-AG/ifc-lite/pull/3691) [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface representation items dropped from the mesh output (unsupported IFC type, or the registered processor errored) via new `GeometryDiagnostics.totalUnsupportedItems` / `unsupportedItemsByType` fields. Previously two of these drop sites logged only behind a debug/observability build flag and the other three logged nothing at all, so no build had a signal an element's geometry was missing or incomplete. The viewer now warns in the console when a load drops items; `ifc-lite diagnose-geometry` and `export --diagnostics` print a "Dropped representation items" section.
  
  Only items under a Body representation count. A 2D 'FootPrint' or 'Annotation' representation map, which Revit and ArchiCAD routinely attach to a type, carries `IfcAnnotationFillArea` / `IfcGeometricCurveSet` items that have no processor and are correctly absent from a 3D view; counting those would make a clean model report hundreds of dropped items. A clean model produces no warning.
  
  The count is a lower bound on affected types, not a count of sources or elements: a representation map's dropped item is counted once per walking router, and the native pass builds one router per element while the browser builds one per batch.

- [#3544](https://github.com/LTplus-AG/ifc-lite/pull/3544) [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The viewer's PostHog noise gate for auto-recovered wasm version skew ([#1363](https://github.com/LTplus-AG/ifc-lite/issues/1363)) only matched the wasm-binary MIME/404 message text, so a worker-SCRIPT skew (classified separately, by `kind`, since [#1680](https://github.com/LTplus-AG/ifc-lite/issues/1680)) reloaded correctly but was still captured to error tracking as if unhandled ([#3533](https://github.com/LTplus-AG/ifc-lite/issues/3533)). `@ifc-lite/geometry` now exports `isWorkerScriptSkewMessage` for the worker-script wrapper signature (`"…worker script failed to load (possibly a stale deployment)"`), and the viewer's `shouldSuppressWasmSkewNoise` matches on it alongside the existing wasm-MIME matcher. Every other pre-pass/worker failure is still captured unchanged.

### Patch Changes

- [#3431](https://github.com/LTplus-AG/ifc-lite/pull/3431) [`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f) Thanks [@louistrue](https://github.com/louistrue)! - Stop widening every window when the authoring tool already cut the hole into the wall.
  
  `extend_opening_mesh_through_host` pushes an opening cutter's cap past a coincident host facet so a flush interface becomes a clean transversal crossing rather than a coplanar graze (issue [#1007](https://github.com/LTplus-AG/ifc-lite/issues/1007), host [#1112](https://github.com/LTplus-AG/ifc-lite/issues/1112)). It qualified a cap on coincidence alone. On a host whose Brep already carries the hole, an Archicad wall exported with "Material Preservation: Explode where necessary", where the wall body lives on aggregated `IfcBuildingElementPart` layers and every layer's Brep has its own window, the cutter's side planes coincide with the hole's jambs, so both jambs read as caps and each was pushed 30% of the opening's span into the pier beside it. Every window came out scaled by exactly 1.600 with its centre unmoved, and the piers between them were eaten; on issue [#3219](https://github.com/LTplus-AG/ifc-lite/issues/3219)'s model that removed 19% to 27% of each wall layer that no authored opening ever occupied.
  
  A cap now has three states rather than two, and the third is the one that makes this shippable. `Free` means no host facet is coincident, so the cutter already crosses cleanly and is left exactly as authored. `Exit` means the opening genuinely leaves the host there, and keeps the identical clearance push [#1007](https://github.com/LTplus-AG/ifc-lite/issues/1007) depends on. `Jamb` means the host continues past the cap, so pushing would eat the pier.
  
  A jamb is not merely left alone. Leaving it exactly coplanar with the jamb face is a touching-operand graze, and that tears: measured on the corpus, declining the push without moving the cap cost one host 488 additional open edges on its own. On a host that already carries the hole the cutter is redundant, because the correct subtraction removes nothing, so a jamb cap is pulled one coincidence band INTO the existing void. The subtraction then removes nothing by construction rather than by cancellation, and no host face is touched. That pull is bounded by a quarter of the cutter's own span, not only by the coincidence band: the band is floored at 1 mm so a sub-metre opening keeps a usable tolerance, and reusing a tolerance floor as a move distance collapsed a 2 mm cutter to zero width. A quarter is the same fraction that selects which vertices move with a cap, so the move and the selection stay on one scale and cannot be tuned apart. That is a scale bound rather than an ordering guarantee, and the code says so where the constant is defined.
  
  Qualification is unchanged from before this fix: parallel to the cap and lying on its plane, with no footprint filter and an unfiltered record of where the host surface sits. That is deliberate and was verified by construction: with the veto disabled the whole 1170-host census reproduces the previous golden byte for byte, so every difference this change makes is a positive "the push would remove host material" verdict that can be audited one call at a time.
  
  Whether the host continues past a cap is decided by ray parity, not by facet winding. IFC winding is not reliably outward and the host is not oriented until after the cut, so a signed-normal test mis-reads real bodies; an area-weighted winding vote was measured cancelling to exactly zero on the doubled skin an exploded-layer host produces, which silently declined the push. Parity is read from two independent ray directions and believed only when they agree, because a torn shell answers differently depending on where the ray goes.
  
  The veto is suppressed entirely at georeferenced magnitudes. `Mesh` stores positions as f32, so representable positions thin out with magnitude (half a metre apart at 8.2e6) until parity is answering about a shape quantized past recognition, where two ray directions can agree and both be wrong. The existing large-coordinate threshold sits well below where that bites, which is the right side to err on: suppressing the veto falls back to the previous behaviour, which the corpus is already blessed against. The same guard on qualification would be unsound, because declining to qualify cannot restore a push, only withhold one.
  
  Verified against ifcopenshell 0.8.2 and manifold3d on the reporter's model, where the correct subtraction removes zero volume because the holes are already present: the four affected wall layers go from -18.8%, -18.6%, -27.0% and -8.3% volume error to within 0.1%. On the 1170-host watertightness census the change is a net improvement rather than a trade, 20348 unmatched edges against 20453 before, with the two over-cut hosts on the reporter-class model recovering 48 and 94 triangles of material.
  
  The golden moves on 15 hosts, each inspected before blessing: five improve, three are re-tessellations that are smaller and less torn, and seven are flagged regressed. Five of those seven are `Tessellation` open shells where the census will not credit a falling boundary count as repair because a shell's boundary edges are structural. Of the remaining two, one gains two open edges while recovering 90 triangles, and one halves its open edges (104 to 55) while gaining a single snap-collapsed triangle, which is the one place this change is not strictly better.
  
  Two thin `IfcCovering` layers on the same model stay wrong for an unrelated reason (multi-opening cuts tear thin shells open, independent of this pad and unchanged by it) and are tracked separately.

- [#3462](https://github.com/LTplus-AG/ifc-lite/pull/3462) [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The synchronous WASM mesh path (`processAdaptive`'s <2MB branch, via `collectMeshesViaPrePass`) now honours a caller-supplied `sharedRtcOffset` for federation alignment, matching the parallel and streaming paths (`geometry-parallel.ts`'s `useSharedRtc`).
  
  Previously only the parallel and streaming WASM paths threaded a caller-supplied `sharedRtcOffset` through to the mesh pass; the sync path silently ignored it and always used the model's own detected RTC offset, so a small (<2MB) federated model rendered at its own origin instead of the shared federation origin its siblings use. `applyPrePassMetadata` and `collectMeshesViaPrePass` now accept an optional `sharedRtcOffset` and, when present, use it (with `needsShift` forced `true`) in place of the pre-pass's own detected offset — the same rule already applied by the parallel/streaming paths.
  
  With [#3455](https://github.com/LTplus-AG/ifc-lite/issues/3455) having done the same for the single-threaded streaming fallback, all three WASM branches of `processAdaptive` now honour the federation origin; the native/Tauri path (`geometry-native.ts`) still does not.
  
  No performance impact: same code path runs either way, only which RTC offset value is selected changes.

- [#3716](https://github.com/LTplus-AG/ifc-lite/pull/3716) [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `collate_refs` (GPU-instancing collation) trusted a shared `rep_identity` outright: every occurrence in a group was assumed to bake from the same canonical geometry, so its per-instance transform was computed from placement metadata alone, with no check that the assumption actually held. A run over a large multi-model merge measured a `rep_identity` collision between two unrelated occurrences from different source models (same vertex/index counts, genuinely different geometry) that reconstructed up to 2m away from where it actually was, with nothing erroring or warning anywhere on the path. The occurrence still rendered; it was simply in the wrong place ([#3666](https://github.com/LTplus-AG/ifc-lite/issues/3666)).
  
  `collate_refs` now reconstructs each exact-tier occurrence from `(template, rel)` and verifies it against that occurrence's OWN baked vertices before trusting the pairing, at a tolerance scaled to the vertex's own coordinate magnitude (an f32-ULP-scale relative term, floored at a micrometre near the origin; a fixed epsilon is meaningless at survey-scale coordinates, and a genuine collision's residual clears it by orders of magnitude regardless of scale). A group with any member that fails reconstruction falls back to the flat (unshared) path in its ENTIRETY, not just the failing member: once one pairing is wrong the template itself is in doubt, so keeping members that happen to agree would leave the rest silently exposed to the same failure mode. The RIGID tier (congruent-but-not-bit-identical occurrences, `InstanceMeta::canonical_transform`) is unaffected: its members can legitimately carry a different raw vertex count than the template by design, and its congruence is established upstream of collation.
  
  This trades a small amount of instancing (a colliding or malformed group now renders flat instead of sharing a template) for the guarantee that a consumer of `collate_refs` (the in-memory GLB exporter, the WASM viewer, the Parquet routes) does not ship a mis-grouped occurrence. **Scope:** the BOUNDED GLB export (`export_glb_streaming_bounded`, the path for models too large to hold resident) does not call `collate_refs`: it reimplements the same rep-identity grouping over a plan that deliberately keeps no vertex data, so it cannot run this reconstruction check and is NOT covered by it. Its own guard remains vertex/index counts only, exactly as before this change. On an ordinary model with no collisions the reuse ratio is unchanged. The bounded path's gap is now reported at its own seam rather than only in a source comment: `GltfStats` carries `unverified_instance_groups`, the number of distinct rep identities instanced on the count guard alone (always 0 from the in-memory assembler, non-zero from the bounded one), and `export_glb_streaming_bounded`'s doc says so.
  
  **Fix (this update):** the GLB exporter's in-memory assembler converts every visible mesh's baked vertices from IFC's native Z-up to glTF's Y-up BEFORE calling into `collate_refs`, while `InstanceMeta.transform` (and the `rel` derived from it) stays Z-up throughout; the per-occurrence node matrix is independently recomposed and Y-up-conjugated further downstream, never reading `collate_refs`'s own `rel` back. The reconstruction check above compared that Z-up `rel` directly against the already-Y-up baked vertices, which reads as a `rep_identity` collision for nearly every rotated group on a real model (a wrong-axis reconstruction lands many orders of magnitude outside tolerance, at any coordinate scale), collapsing GLB instancing from most repeated geometry down to a handful of translation-only groups. `collate_refs` gained `collate_refs_verified_in`, an opt-in variant that conjugates `rel` into a caller-supplied basis before the reconstruction check only (the `rel` returned per occurrence, and every other caller of plain `collate_refs`, is unaffected); the GLB exporter passes its Z-up to Y-up basis. A genuine `rep_identity` collision ([#3666](https://github.com/LTplus-AG/ifc-lite/issues/3666)) still falls back to flat under the conjugated check: its residual clears the tolerance by the same orders of magnitude regardless of basis.
  
  **Review fixes (this update):** the GLB exporter's basis is `S_YUP . T(-rtc_zup)`, not `S_YUP` alone. It hands the collator `rtc = [0,0,0]` (it applies its own RTC conjugation downstream), so the `rel` the check sees is pre-RTC while the baked vertices are post-RTC, leaving a residual of `(R_rel - I) . rtc`. That is zero for a translated-only sibling and hundreds of kilometres for a rotated one on a georeferenced model, so rotated groups on such models were still falling back to flat. The check now also fails closed on a non-finite transform or position (NaN loses every comparison, so `err > tolerance` was false and a NaN passed unexamined) and on a singular `verify_basis` (which used to degrade to comparing an unconjugated `rel`, the one comparison the parameter exists to prevent). The rigid-tier exemption from both checks is decided per member rather than per group, where one rigid member switched them off for every exact-tier sibling; the GLB exporter's own instanced/flat partition is now per member too, so a MIXED group (exact-tier members alongside a rigid one) instances its exact members, verified, and flattens only the rigid ones instead of losing the shared mesh for the whole group. A refused group is also counted (`Collated::verification_rejections`) and routed differently by the WASM batch partition: the IFNS encoder emits every `flat_indices` entry as a ONE-INSTANCE template, so a refused group of N would have arrived in the shard as N singleton templates, which is the orbit-FPS regression `INSTANCE_MIN_OCCURRENCES` exists to prevent; the partition now takes those members back into its flat MeshCollection, where they are consolidated and frustum-culled as before. Finally, a failing group keeps its [#1623](https://github.com/LTplus-AG/ifc-lite/issues/1623) don't-bake placeholders instanced against the template instead of dropping them: they carry no geometry of their own, so the flat path is not somewhere they can go, and they were vanishing from the output entirely.

- [#3446](https://github.com/LTplus-AG/ifc-lite/pull/3446) [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c) Thanks [@louistrue](https://github.com/louistrue)! - Stop a wall layer's cut geometry collapsing when the wall sits far from the project origin.
  
  `try_cut_wall_local_frame` rotates a wall into its own frame so the boolean runs at small coordinates, which is the entire reason that path exists. It then returned through `mesh_from_frame`, which computed `center + axes * local` in f64 and cast it into **absolute world f32** while leaving `Mesh::origin` at zero. The translation the frame existed to avoid was baked straight back into the coordinates, and the precision the local frame bought was spent at the last step.
  
  The damage lands on thin geometry far from the origin. On the reporter's Archicad model an `IfcBuildingElementPart` 3.3 mm thick, centred at (199, 213, 77), cut correctly to **+3.650545 m3** in its own frame and came back measuring **-94.58 m3** once the centre was folded into f32: one f32 ULP there is ~15 µm, so the cut's sliver triangles cross. The uncut mesh survives the same round trip because its triangles are coarse, which is why the defect only ever showed on cut walls and why comparing the cut against the uncut solid looked clean.
  
  `mesh_from_frame` is deleted. The behaviour it should have had already existed beside it as `rotate_mesh_from_frame`, which returns rotation-only positions with the frame centre in `Mesh::origin` and whose doc already gave the reason ("keeping positions small is what makes the cut survive f32 storage at building/national-grid magnitude"). The local-frame cut now returns through that, so there is one such transform rather than two that disagree. The relativizing branch also **composes** the inner cut's origin instead of assigning over it, which previously discarded any translation the inner cut produced.
  
  Measured on the four `IfcBuildingElementPart` layers of the reporter's wall, against ifcopenshell 0.8.2. It never applies the parent wall's `IfcRelVoidsElement` to its aggregated parts, so its numbers are the authored solids:
  
  | part | before | after | ifcopenshell |
  |---|---|---|---|
  | [#412188](https://github.com/LTplus-AG/ifc-lite/issues/412188) | 42.214 | 41.6701 | 41.6703 |
  | [#412196](https://github.com/LTplus-AG/ifc-lite/issues/412196) | 60.621 | 60.2801 | 60.2805 |
  | [#412191](https://github.com/LTplus-AG/ifc-lite/issues/412191) | -94.582 | 3.6506 | 3.6533 |
  | [#412193](https://github.com/LTplus-AG/ifc-lite/issues/412193) | 41.961 | 43.8307 | 43.8307 |
  
  All four land within 0.07%, from errors of +1.3%, +0.56%, -2688% and -4.3%.
  
  Corpus-wide the change is large. Unmatched edges fall **20348 to 17863** (-2485), triangles rise **137757 to 141799** (+4042), and the far-field host count drops **164 to 32**. The golden moves on 132 rows and was audited before blessing: none added, none removed, and every one of the 132 carries the same single cause, the `far` flag flipping 1 to 0 as a host's coordinates stop being world-absolute. 120 rows gain triangles and **none loses any**. 111 rows shed open edges; the 4 that gain them each gained far more geometry first (one goes 174 to 293 triangles), so the extra boundary is material that now survives rather than new tearing.
  
  Two golden-derived corpus ceilings move with it, stated here because a bless loosens them permanently. Closed-but-not-watertight solids go **46 to 105**: that one is the reclassification, since the reading is gated on `!far` and a host leaving far-field joins the population whose tearing is counted at all. Hosts with snap-collapsed triangles go **51 to 66**, and that is NOT a reclassification — `coll` is counted for every host regardless of `far`. All 16 hosts that gained it also gained triangles (55 to 131, 174 to 293, and so on), so the finer geometry that now survives f32 includes triangles below the 1 mm snap. Neither ceiling is new tearing, both are now permitted without a red build, and both should be ratcheted back separately.
  
  Two in-repo guards compared a cut mesh's `bounds()` against a world-absolute host without folding `Mesh::origin`, so they read two different frames once the cut stopped being world-absolute. Both now fold it on each side; both still fail when the centre is double-counted, so the guard is intact and only its frame was corrected.

- [#3863](https://github.com/LTplus-AG/ifc-lite/pull/3863) [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f) Thanks [@louistrue](https://github.com/louistrue)! - Type-only fix: `ParseResponse.geometry_diagnostics` no longer points at a stale copy of `GeometryDiagnostics`. The copy had missed `schemaVersion`, `worstHosts.bbox`, `worstHosts.triangleCount` and `oversizedRefDrops`, all of which the Rust server serialises, so reading one meant a type error and a cast. A compile-time contract test now compares the client's copy with the canonical type in `@ifc-lite/geometry` field for field, so the two cannot drift again.
  
  `@ifc-lite/server-client` keeps its empty `dependencies` map: no dependency on `@ifc-lite/geometry` was added, and the runtime is untouched.
  
  `@ifc-lite/geometry` gains `GeometryDiagnostics.oversizedRefDrops` (optional) and sums it in `mergeGeometryDiagnostics`. The Rust pass has emitted the counter since [#3752](https://github.com/LTplus-AG/ifc-lite/issues/3752); no TypeScript consumer could read it, and the merge dropped it on every fold.
  
  The client copy also declares `totalUnsupportedItems` / `unsupportedItemsByType` ahead of the canonical type so that PR [#3691](https://github.com/LTplus-AG/ifc-lite/issues/3691), which adds those two fields in `@ifc-lite/geometry`, does not collide with this change. The contract test allowlists exactly those names and fails once [#3691](https://github.com/LTplus-AG/ifc-lite/issues/3691) lands, which is the signal to delete the allowlist entry.
  
  The Rust producer now omits `worstHosts.firstFailureLabel`, `worstHosts.bbox` and `worstHosts.triangleCount` from the JSON when they are `None`, instead of writing an explicit `null`. The TypeScript mirrors declare them as `field?: T`, which means the key is absent; the wasm boundary already matched that because `serde_wasm_bindgen` writes `None` as `undefined`, but the server response goes through `serde_json`, which wrote `null`. A consumer guarding with `!== undefined` typechecked and then threw. Deserialisation is unchanged: a missing key and an explicit `null` both read back as `None`, so older payloads still parse.

- [#3540](https://github.com/LTplus-AG/ifc-lite/pull/3540) [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Re-home `MeshData.materialId` — the `IfcMaterial` express id a material-layer mesh slices ([#3199](https://github.com/LTplus-AG/ifc-lite/issues/3199)) — by the federation id offset, alongside `expressId` and `geometryItemId` ([#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985)/[#1781](https://github.com/LTplus-AG/ifc-lite/issues/1781)).
  
  `materialId` was the one source id `applyFederationOffsetToMesh` left unshifted, by explicit exclusion ([#3199](https://github.com/LTplus-AG/ifc-lite/issues/3199)/[#3525](https://github.com/LTplus-AG/ifc-lite/issues/3525)): whether to move it depended on which id space its consumers expected, and offsetting a field a consumer indexed by local id would have been a regression rather than a fix.
  
  Census of every TS-side reader of `MeshData.materialId` (`packages/geometry/src/geometry.worker.ts`, `geometry-coordinate.ts`, the binary cache round trip in `packages/cache/src/sections/geometry.ts`, `apps/viewer/src/utils/serverMesh.ts`) found none that index a store by the raw value or otherwise depend on it being model-local — every one only copies the field through. The five style-lookup sites [#3211](https://github.com/LTplus-AG/ifc-lite/issues/3211) found reading a material id as a representation item (`ctx.geometry_style_index` and siblings in `rust/processing/src/element.rs`) are a same-named but unrelated id: they run inside per-model Rust geometry production, before a federation offset exists at all.
  
  With no settled consumer expecting local space, leaving `materialId` unshifted beside an already-global `expressId` on the same mesh reproduced the exact "resolves to a real entity in the wrong model" defect [#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985) fixed for `geometryItemId` — worse than a miss, because it looks like an answer. `applyFederationOffsetToMesh` now shifts `materialId` the same way, with the same absence and `0`-is-not-absent guards as the other ids on the mesh.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3356](https://github.com/LTplus-AG/ifc-lite/pull/3356) [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7) Thanks [@louistrue](https://github.com/louistrue)! - Stop the exact CSG kernel deleting a face of the host when the cutter sits outside it.
  
  `point_inside` decides inside/outside by counting exact ray crossings along a segment from the query point to `p + dir * far_l`. `far_l` came from `operand_extent` of the OTHER operand, sized from that operand's own coordinates, while the query point is a centroid of THIS one. When the query point sat outside the other solid on the low-corner side of the ray direction, the segment ended INSIDE that solid: it counted the entry crossing, never reached the exit, and odd parity reported an outside point as inside. In a difference that drops the triangle, so a whole face of the host disappeared and the result came back as an open shell.
  
  Because the shell is open its signed volume is not a volume, which is how this hid: one reported case read as "1.0 m3 removed" when in truth a single 1.28 m2 face was missing and nothing had been cut at all.
  
  The segment's far endpoint is now guaranteed to clear the target's bounding box, walking out to the first escaping face plus a margin when the default endpoint would land inside. It is lengthened only in that case, which is exactly the state where the old parity was meaningless. A query whose endpoint was already outside the box keeps a byte-identical segment. That is deliberately narrower than "every previously-correct query is untouched", which is false: on a non-convex operand a point can sit inside the bounding box and outside the solid, where the old answer was already right and the segment does change. Both endpoints are outside the solid, so both parities agree. The escape face is chosen per axis by the ray direction's sign rather than assuming the direction is all-positive, and that is pinned by a test: the previous form silently depended on it, and negating one component made the endpoint land back inside the box.
  
  This is not about touching or coplanar operands, which is where the investigation started. A purely disjoint pair fails the same way. Measured against an independent analytic oracle over axis-aligned box operands, the predicate reports 454 wrong verdicts in 120,000 queries before this change and 0 after, with no new false-outside verdicts. That is the committed gate, so the figure is reproducible by reverting the change and running it.
  
  Gated by nine pinned end-to-end cases that each fail on the previous code, and by a differential of the predicate against the analytic oracle, which is the gate for the class rather than for the reported symptom.
  
  Booleans do not stop tearing altogether. A separate pre-existing family survives this fix, concentrated in overlapping and rotated operands, and is tracked on its own.

- [#3386](https://github.com/LTplus-AG/ifc-lite/pull/3386) [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `point_inside`'s exact ray-cast parity check rescanning its target mesh's bounding box on every query.
  
  `point_inside` (`kernel/arrangement/classify.rs`) computed `tris_aabb(tris)` — an O(N) scan of every triangle — on each call, purely to size its far ray endpoint. Every caller already holds a box that contains the same triangles: `BComponents::inside` its cached, padding-inflated per-component box; `boolean_vids_components`'s regime-2 probe the BVH's already-computed root box; `union_all` each mesh's box, now hoisted out of its per-probe loop instead of being recomputed on every other mesh's boundary triangle. `point_inside` now takes that box as a parameter instead of rescanning.
  
  Passing a box that is a superset of the triangles' true bounds (the exact box, or one padded outward) cannot change the parity verdict: the far endpoint is only ever extended to clear whichever box it is handed, and clearing a bigger box means clearing the real one too, past which there are no more triangles left to cross. All three call sites pass a genuine superset — two are the exact box, one is the exact box padded outward — so this is a pure elimination of redundant scanning, not a behavior change. Pinned by a test that checks both halves: a superset box gives a byte-identical verdict to the exact box, and (so that check is not vacuous) a box shrunk to no longer contain the mesh does flip a verdict for a deliberately constructed query.
  
  This change was not benchmarked; disk constraints in the environment it was made in prevented a reliable release-mode timing run. Treat it as a redundant-computation removal with an unmeasured effect on wall time, not as a measured speedup.

- [#3868](https://github.com/LTplus-AG/ifc-lite/pull/3868) [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d) Thanks [@louistrue](https://github.com/louistrue)! - The geometry pre-pass hands the parser a finished entity index, and on that path the parser never scans the file, so anything the pre-pass dropped is invisible on the parser side. [#3695](https://github.com/LTplus-AG/ifc-lite/issues/3695) made a malformed-record stop (a quoted string or block comment that opened and never closed) reportable on the paths that do their own scanning, but the pre-scanned path had no field to carry it, and the sharded stitch could not tell a scan that stopped from a scan that reached the end of the entities. Both arrive as `handoff === -1`, the merge loop breaks either way, and every later record is dropped with nothing said. That is the load path a large model takes in a browser.
  
  `ShardColumns` now carries `malformedStart` and `stitchShards` returns `malformedRecordCount`, attributed against the boundary each shard's records are cut at. That is the rule `oversizedIdStarts` already uses, because a shard starting inside a quoted value reports a stop the file does not contain. The flag travels on through `onEntityIndex`, `WorkerParser.setEntityIndex` and `PreScannedEntityIndex.malformedRecordCount` to `EntityScanResult.malformedRecordCount`, where the existing `onDiagnostic` message fires as it does on every other path.
  
  Absence is carried as absence, not as zero. A shard can only report a stop, never "I reached the end cleanly", so `stitchShards` returns `undefined` when no shard reported one and nothing on the way through coerces it to `0`. Otherwise "nothing reported" and "scanned clean" would be the same value to every consumer, which is the shape of the bug this fixes.
  
  No producer sets `malformedStart` yet: the Rust sharded scan has no malformed-stop offset to return until [#3699](https://github.com/LTplus-AG/ifc-lite/issues/3699) lands, so today the field is always absent. This is the wiring, ready for that offset to arrive.

- [#3455](https://github.com/LTplus-AG/ifc-lite/pull/3455) [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Thread a federated `sharedRtcOffset` through the single-threaded WASM streaming fallback, so it stops misaligning a model that lands there.
  
  `processAdaptive` picks a `sharedRtcOffset` from the earliest-loaded model so every federated model renders in one coordinate space, and threads it correctly through `processParallel` (`sendStreamStartIfReady`'s `useSharedRtc` override). `GeometryProcessor.processStreaming` accepted the same parameter but silently dropped it: `processStreamingBytes` always used the pre-pass's own per-model RTC detection instead, contradicting the very comment beside its call site ("Infrastructure models with large coordinates are always >2MB and use the parallel/streaming paths where shared RTC is properly threaded" — the single-threaded streaming path is one of those "properly threaded" paths in name only).
  
  This path is not a corner case: `processAdaptive` falls back to it for any file at or above the 2MB threshold whenever `useParallel` is false — no `SharedArrayBuffer`/`Worker` support, or `navigator.hardwareConcurrency <= 1` — which includes any deployment missing cross-origin-isolation headers. A federated model that happened to load through that fallback would compute its own RTC origin and render offset from the rest of the federation instead of aligning with it.
  
  `processStreamingBytes` now mirrors `processParallel`'s override exactly: a caller-supplied `sharedRtcOffset` replaces the pre-pass's `rtcX`/`rtcY`/`rtcZ` and forces `needsShift`, in the `processGeometryBatch` calls, the emitted `rtcOffset` event, and the coordinate handler's metadata. The synchronous `<2MB` path (`processAdaptive`'s sync branch, `collectMeshesViaPrePass`) is unaffected — it remains a documented, separate limitation.

- [#3705](https://github.com/LTplus-AG/ifc-lite/pull/3705) [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a WASM trap ("memory access out of bounds") when subtracting three or more `IfcVoidingFeature` voids with conflicting rotation axes from one host.
  
  `try_cut_wall_local_frame` rotates a plan-rotated wall into its own axis-aligned frame and recurses into `apply_void_context_inner` to run the exact cut there. Its doc comment claimed the recursion was self-limiting because "in the frame every opening's depth is +Z" — true only when every opening reclassifies as frame-aligned. An opening that stays `NonRectangular` keeps its own depth direction re-expressed in the new frame, and that direction can itself be non-axis-aligned, so `try_cut_wall_local_frame` fires again and seeds a second frame from a different opening. With enough openings disagreeing on rotation axis this recurses without bound: a Rust stack overflow natively, and in WASM (no stack guard page — the overrun runs into linear memory instead) the reported `RuntimeError: memory access out of bounds`, which corrupts the module so every later operation traps too.
  
  `apply_void_context_inner` now takes an explicit `allow_local_frame` flag, `true` only on the outer call and forced `false` on the recursive call `try_cut_wall_local_frame` makes — capping the local-frame rotation at one per host. A later, differently-oriented opening still gets subtracted, just via the same exact/world-path kernel `NonRectangular` openings already use, instead of a second rotation.
- Updated dependencies [[`f283c62`](https://github.com/LTplus-AG/ifc-lite/commit/f283c62da53d672d590322edd3351e7b71724757), [`8904273`](https://github.com/LTplus-AG/ifc-lite/commit/890427360361fba5232bef614371fe69d9528e47), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`7b79a93`](https://github.com/LTplus-AG/ifc-lite/commit/7b79a93f80afe104ebe3e20ae742af26b48b21a2), [`55b69fb`](https://github.com/LTplus-AG/ifc-lite/commit/55b69fbac09155f4cc9c8b2eecba17fd84067c32), [`59fae4c`](https://github.com/LTplus-AG/ifc-lite/commit/59fae4cb4c4841b27cbe26a618648407d74d2326), [`9f945d1`](https://github.com/LTplus-AG/ifc-lite/commit/9f945d1e2193cb27e5471f5272496b2791975ede), [`3d11231`](https://github.com/LTplus-AG/ifc-lite/commit/3d11231806fec3047c9ed32b9d095be3abe60c2f), [`7160b73`](https://github.com/LTplus-AG/ifc-lite/commit/7160b73d573e276e390f62c065b66eb80862c1c5), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`74d76bb`](https://github.com/LTplus-AG/ifc-lite/commit/74d76bb52d03397734022855c9cbcd6bdef38632), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`456d189`](https://github.com/LTplus-AG/ifc-lite/commit/456d1898cdfdc1e31b145777b0f33bad203cc62a), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`ce8ca9f`](https://github.com/LTplus-AG/ifc-lite/commit/ce8ca9f3b8fd51ed89a9c21a275f00d63c240875), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`4b043d4`](https://github.com/LTplus-AG/ifc-lite/commit/4b043d4e77345e77532c328ddd62d58c39b6bbe8), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`0b13e2d`](https://github.com/LTplus-AG/ifc-lite/commit/0b13e2d89b51608c2be3425ba2e5c95bfb8c0e5e), [`c4dafbf`](https://github.com/LTplus-AG/ifc-lite/commit/c4dafbf418810c519d49d5739bfedb2da41651b0), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2a2c73f`](https://github.com/LTplus-AG/ifc-lite/commit/2a2c73fc95044c5e6823f0dbc55f5e2c7a87a948), [`2213431`](https://github.com/LTplus-AG/ifc-lite/commit/22134312e50d7f2dbe5d45928740eef5f6ffa241), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c)]:
  - @ifc-lite/wasm@6.2.0
  - @ifc-lite/data@4.0.0

## 4.1.0

### Minor Changes

- [#3210](https://github.com/LTplus-AG/ifc-lite/pull/3210) [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d) Thanks [@louistrue](https://github.com/louistrue)! - Carry representation-item identity across the wasm boundary, and stop delivering material ids in the same field.
  
  `MeshData` gains two DISJOINT fields. `geometryItemId` is always the `IfcRepresentationItem` a mesh was tessellated from, so a host can drill from a rendered piece into an `IfcWindow`'s pane or frame and navigate to that entity in source. `materialId` is always the `IfcMaterial` whose layer a mesh slices. Never both — a consumer that ignores the distinction still cannot read one as the other.
  
  The router already kept each item's STEP id and it already reached the server REST payload; `MeshDataJs::from_mesh_data` did not copy it, so the browser never saw it. And for material-layered walls and slabs the same field carried the layer's `IfcMaterial` id, so following it to source landed on the wrong entity with nothing to warn the caller.
  
  `geometryClass === 3` cannot discriminate the two: it is stamped from a static material-index check made before the geometry runs, while the layered path can bail at runtime and emit representation-item submeshes under that class. The discriminator therefore lives on `SubMeshCollection`, set where the layered slabs are built.
  
  Neither field is ever `0`. `IfcMaterialLayer.Material` is optional, so an air gap reaches the mesher as `material_id 0` — that is the decoder's "no reference" sentinel, not an entity, and STEP instance names start at `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`. Twelve slabs of `duplex.ifc` reported `IfcMaterial #0` before this was filtered at the setter. An air-gap slab is still meshed; it simply reports no material.
  
  Both fields cross the boundary, both wasm converters carry them, the REST wire shape and `convertServerMesh` carry them, and the cache format gains them at v14 — without that, a cache-restored session silently lost the identity.
  
  BREAKING FOR THE RUST CRATE, and this changeset cannot express it. `ifc-lite-processing` is published to crates.io (`scripts/release-crates.mjs`), `MeshData` gains a public field, and `with_style_metadata(self, material_name, geometry_item_id)` becomes `with_style_metadata(self, material_name, source_id, id_is_material)` — two caller-supplied arguments to three. Both break downstream, and both are demonstrated in-repo: the added field broke the `MeshData` struct literal in `rust/export/src/usd/tests.rs`, and the new argument broke the call in `rust/processing/src/element.rs`. `scripts/sync-versions.js` derives the Cargo workspace version from the highest npm package version, so a `minor` here ships 6.0.1 → 6.1.0 and a consumer pinned to `ifc-lite-processing = "6"` breaks on `cargo update`. This was ungated when the paragraph was written and is not any more. `scripts/check-rust-semver.mjs` ([#3216](https://github.com/LTplus-AG/ifc-lite/issues/3216)) asks `cargo-semver-checks` what bump each crate's API change requires, compares it with the bump the derived version actually carries over the crate's latest crates.io release, and fails when the version is the smaller of the two — and its lint set recognises BOTH breaks named above, a field added to a `pub` struct that callers construct literally and a changed argument count. It runs as the `Rust crate semver` lane on PRs and again before the crates.io publish. The remedy it leaves for a break like this one is `rust-major-offset.json`, which advances the Rust major without inventing an npm major.

### Patch Changes

- [#3247](https://github.com/LTplus-AG/ifc-lite/pull/3247) [`5e236e2`](https://github.com/LTplus-AG/ifc-lite/commit/5e236e26a33bfc5e41d82ccd742351e743131293) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Quick metadata: stop severing marine facilities and common facility parts from the spatial tree.
  
  `is_quick_spatial_type_ci` in `ifc-lite-processing` decides which scanned entities become nodes of the quick-metadata spatial tree (`MetadataBootstrap.spatialTree`). It was a hand-written list of 14 keywords, and it had drifted from the schema it implements: `IFCMARINEFACILITY`, `IFCMARINEPART` and `IFCFACILITYPARTCOMMON` were absent, while their siblings `IFCBRIDGE`/`IFCBRIDGEPART`, `IFCROAD`/`IFCROADPART` and `IFCRAILWAY`/`IFCRAILWAYPART` were all present.
  
  The cost is not one missing node. Tree assembly skips an `IfcRelAggregates` edge whose parent OR child is not a known spatial node, so an unrecognised facility severs the edge above it and every edge below it: a port, quay or lock model rooted at `IfcMarineFacility` lost its whole subtree — storeys, spaces and the elements contained in them — from the bootstrap hierarchy, and any element contained directly in the facility was dropped rather than reparented.
  
  The predicate now covers exactly the rule it always meant: `IfcProject`, plus the `IfcSpatialElement` branch minus the external-spatial (air volume) sub-branch, which stays excluded. A new test derives that set from the generated `IFC_TYPES` and compares it against the predicate in both directions, with an anti-vacuity floor and a control fixture, so a future schema addition cannot slip past the list again. The predicate is also now a length-keyed dispatch: at most three case-insensitive comparisons per scanned entity instead of up to fourteen.
- Updated dependencies [[`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`da266c1`](https://github.com/LTplus-AG/ifc-lite/commit/da266c1138767208f193083eb8b39d48e34b9a5d), [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`8dd8a9d`](https://github.com/LTplus-AG/ifc-lite/commit/8dd8a9db10a2b2388a4e92f92f0835468ee58a69), [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737), [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d), [`24c7abc`](https://github.com/LTplus-AG/ifc-lite/commit/24c7abc6510f2e469992c0e76554471bf1cfe296), [`d470d76`](https://github.com/LTplus-AG/ifc-lite/commit/d470d768cea3eb18dbb9c1138e128bc23ebfca68), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665), [`ffe80a7`](https://github.com/LTplus-AG/ifc-lite/commit/ffe80a76ab269b6ce8abe52a9ebc7bd16c184db5)]:
  - @ifc-lite/data@3.5.0
  - @ifc-lite/wasm@6.1.0

## 4.0.1

### Patch Changes

- [#3176](https://github.com/LTplus-AG/ifc-lite/pull/3176) [`66923ee`](https://github.com/LTplus-AG/ifc-lite/commit/66923eefb514e66bff637f43b44d2151723ffb4b) Thanks [@louistrue](https://github.com/louistrue)! - Correct the call-site count in `geometry-class.ts`'s docblock and its test's: six files across three packages compared `geometryClass` against bare integers before the module existed, not five.
  
  The sixth is `apps/viewer/src/components/viewer/ViewportContainer.tsx:819`, which read `(meshes[i].geometryClass ?? 0) !== 0` and now goes through `meshIsNonOccurrence`. It was converted on [#3161](https://github.com/LTplus-AG/ifc-lite/issues/3161) and named in that PR's changeset and merge subject, but the two doc comments kept the pre-audit number — and they are what a reader lands on when opening the module. Comment-only; the enumeration now lists all six.
- Updated dependencies [[`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5), [`cf84055`](https://github.com/LTplus-AG/ifc-lite/commit/cf840556aa529ba220ee1121a4c943ce05c3713b), [`cf0ad86`](https://github.com/LTplus-AG/ifc-lite/commit/cf0ad86deae6e7411dde42806be424c218d2e76c), [`5b89621`](https://github.com/LTplus-AG/ifc-lite/commit/5b89621c048e1a6bd1e121038ea2f14e82938372)]:
  - @ifc-lite/wasm@6.0.1

## 4.0.0

### Major Changes

- [#3057](https://github.com/LTplus-AG/ifc-lite/pull/3057) [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Remove two advertised-but-unread option surfaces, and with them the `--quality`
  CLI flag. Both were found by the issue [#2731](https://github.com/LTplus-AG/ifc-lite/issues/2731) audit; an earlier changeset marked
  the audit's inert *fields* `@deprecated` and deliberately left these two out,
  because each carries a behaviour decision rather than only a doc fix. This is
  that decision, taken as removal.
  
  **`DynamicBatchConfig.initialBatchSize` / `.maxBatchSize` (`geometry`,
  breaking).** The interface promised a ramp-up — small first batches for a fast
  first frame, larger ones later. No ramp-up exists.
  `getStreamingBatchSize` reads `fileSizeMB` alone (falling back to the buffer's
  own length when it is absent or zero) and returns a fixed value off a size
  ladder; the two size fields were never read on any path. `DynamicBatchConfig`
  is now `{ fileSizeMB?: number }`. Streaming behaviour is unchanged for every
  caller — the values were already ignored — but an object literal that still
  sets either field is now an excess-property error. Delete the fields; the
  resulting batch sizes are identical.
  
  **`GeometryProcessorOptions.quality` and the `GeometryQuality` enum
  (`geometry`, breaking).** The constructor discarded the value (`void
  options.quality;`) and nothing downstream consulted it, so `Fast`, `Balanced`
  and `High` selected exactly the same geometry. The field and the exported
  `GeometryQuality` enum are both gone. Callers wanting a real detail-level
  control want `tessellationQuality` (`'lowest' | 'low' | 'medium' | 'high' |
  'highest'`), which is honoured by the WASM pipeline.
  
  **`GenerateLod1Options.quality` (`export`, breaking).** It existed only to
  forward into the discard above. Removed.
  
  **`ifc-lite lod --quality` (`cli`, user-visible removal).** The flag accepted
  `low | medium | high | fast | balanced`, validated the value, rejected anything
  else with a non-zero exit — and then fed the result into the discarded field.
  Every accepted value produced byte-identical LOD1 output. The flag is removed
  rather than left validating into nothing: a command that still fails on
  `--quality gorgeous` while ignoring `--quality low` misleads more than an
  unknown-flag path does. Scripts passing it need the flag dropped; the generated
  GLB and metadata are unchanged.
  
  `geometry` and `export` take `major` because a public export is removed and
  optional fields disappear from published types — the repo's own API-surface
  guard puts a removed export at `major` for a package at or past 1.0. `cli` is
  `0.x` and takes `minor` for the flag removal.

### Minor Changes

- [#3161](https://github.com/LTplus-AG/ifc-lite/pull/3161) [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Name the `geometryClass` ordinals once, in a new `@ifc-lite/geometry/geometry-class` entry point.
  
  Every mesh carries a `geometryClass` tag decided in Rust and read here: 0 occurrence, 1 orphan type, 2 instanced type, 3 material-layer slice. It crosses the WASM boundary as a bare `u8`, so nothing in the type system connects the two sides — and until now the TypeScript half compared against bare integers in six files across three packages (`type-view-visibility.ts`, `kmz-exporter.ts`, `GLBExportDialog.tsx`, `ViewportContainer.tsx`, `demesh-session.ts` and `geometry/src/index.ts`). Renumbering a class meant finding all six, and missing one was silent: geometry is reclassified, not rejected, so a layered wall drops out of Model view or a type-library duplicate renders as real building geometry with nothing thrown.
  
  The new module exports the four ordinals, a `geometryClassOf(mesh)` reader carrying the `?? 0` default every call site already applied, and the two predicates the visibility rule is built from. All six call sites now go through it, with no behaviour change — the comparisons are the same, spelled differently.
  
  Both halves of the contract are now pinned. The TypeScript side asserts the ordinals are distinct and that placed / type-library partition them, and `scripts/test-wasm-contract.mjs` asserts what Rust **actually emits** across the WASM boundary — a layered-wall fixture must produce class 3 alongside class 0, so the ordinals cannot be renumbered on the Rust side without a test failing.
  
  That second half matters because the script's existing `geometryClass` read lives inside `meshFingerprint()`, comparing two code paths against each other — satisfied by any value provided both sides agree, which is a self-round-trip rather than a pin. The occurrence-class assertion is there so that a build tagging *everything* 3 would fail too, instead of passing the layer-slice check.

- [#3086](https://github.com/LTplus-AG/ifc-lite/pull/3086) [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the 10 km "normal coordinate" ceiling one exported constant (`NORMAL_COORD_THRESHOLD_M`) instead of four unlinked copies of the literal. `CoordinateHandler`'s `NORMAL_COORD_THRESHOLD` is the validation threshold once WASM RTC has shifted the model; the viewer keyed three separate `MAX_VALID_COORD = 10000` off the same rule — `localParsingUtils.updateBoundsFromPositions`, `viewportUtils.isValidCoord` and `useGeometryStreaming.computeBounds` — two of them carrying a comment that they "match CoordinateHandler's NORMAL_COORD_THRESHOLD". Nothing enforced that: raising all three viewer copies 25x, to 250 km, left the entire viewer suite (5751 tests) green. The three now import the constant, so a change to the ceiling moves every consumer at once. Behaviour is unchanged — the value is still 10000. One agreement remains unshareable and is now pinned by a test instead: `rust/geometry/tests/issue_859_railway_renders_in_view.rs` declares its own `MAX_VALID_COORD: f32 = 10_000.0` and asserts welded railway geometry lands inside "the JS-side renderer's" threshold, so a new test fails if the TypeScript side moves away from 10 km without that fixture being updated too.

### Patch Changes

- [#2975](https://github.com/LTplus-AG/ifc-lite/pull/2975) [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Seven public option fields that nothing reads are now marked `@deprecated`,
  with JSDoc that says what actually happens instead of what the old comment
  promised. No behaviour changes and no export is removed or renamed — the
  values were already ignored at runtime; only the type-level documentation
  changes, so editors now warn at the point a caller sets one.
  
  - `SVGExportOptions.units` (`drawing-2d`) — `export()` never destructures it;
    the exporter emits no dimension annotations and always sizes the sheet in
    millimetres.
  - `OpeningFilterOptions.keepBoundarySegments` (`drawing-2d`) — merged into the
    filter's options object but never consulted; `tolerance` is the only field
    that governs how segments near an opening edge are treated.
  - `DoorSymbolConfig.showThreshold` (`drawing-2d`) — no threshold-rendering code
    exists, so `true` and `false` produce identical geometry.
  - `SnapOptions.snapRadius` (`renderer`) — documented as a world-units snap
    distance, but every proximity check reads `screenSnapRadius` (pixels).
    Snapping is screen-space and zoom-dependent; set `screenSnapRadius` instead.
  - `SectionPlaneRenderOptions.flipped` (`renderer`) — the gizmo renderer never
    reads it. The GPU clip plane flips correctly through separate state, so
    cutting behaviour is unaffected; only the gizmo option is inert.
  - `RenderOptions.enableDepthTest` (`renderer`) — dead on both ends: nothing
    sets it and nothing reads it. Depth comparison is fixed per pipeline at
    construction time and is not configurable through `RenderOptions`.
  - `StreamingOptions.onMetadataBootstrap` (`geometry`) — an unfinished stub. Its
    siblings `onBatch`, `onColorUpdate`, `onComplete` and `onError` are all
    dispatched by the bridge; this one never is, so a callback passed here is
    never called.
  
  Deprecating rather than deleting is deliberate: removing an optional field an
  embedder already passes converts a silent no-op into a TypeScript compile
  error, which is a worse first contact with the problem than a deprecation
  warning that explains it. Removal is left as a separate, explicitly versioned
  decision. See issue [#2731](https://github.com/LTplus-AG/ifc-lite/issues/2731) for the full audit; the findings that carry a
  behaviour decision (the streaming batch ramp-up, `GeometryQuality`, and the
  scale-bar / north-arrow renderer divergence) are deliberately untouched here.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A Boolean/CSG operand cycle no longer aborts the process.
  `IfcCsgSolid.TreeRootExpression` may be an `IfcBooleanResult` whose operands
  may in turn be `IfcCsgSolid`, so the two recurse into each other over
  file-supplied references. The `IfcCsgSolid` arm built a fresh
  `BooleanClippingProcessor`, resetting both the depth counter and the cycle
  guard, so three entities were enough to recurse forever with depth never
  passing 1. The result was `fatal runtime error: stack overflow, aborting` —
  an abort, not a catchable panic, so nothing downstream could report it. Both
  entity types appear in the Body representations of ordinary files, so an
  exporter bug is enough to trigger it.
  
  A path-scoped visited set is now threaded through the whole operand path,
  inserted on the way in and removed on the way out, so an operand legitimately
  reached from two branches of an acyclic tree is still processed both times.
  Its length is the current nesting depth, which also bounds chain length:
  `MAX_OPERAND_PATH_NODES = 64`. That sits well clear of `MAX_BOOLEAN_DEPTH`
  (10), so it cannot make that cap's job harder. The 42-node `DIFFERENCE` chains
  real exporters produce are FirstOperand spine nodes, walked iteratively, and
  never reach this guard.
  
  Unlike the sibling fixes in this series, this one reports: hitting either bound
  returns a catchable geometry error naming the entity — `Cyclic boolean/CSG
  operand reference at #N` or `Boolean/CSG operand chain exceeds 64 nested nodes
  at #N`. The offending element is dropped with that error; the rest of the file
  loads.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Layer slicing no longer aborts the process on a self-referential
  `IfcBooleanResult`. `item_has_identity_position` chased
  `IfcBooleanResult.FirstOperand` recursively, and that reference comes from the
  file, so a single entity referring to itself
  (`[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCBOOLEANRESULT(.DIFFERENCE.,[#10](https://github.com/LTplus-AG/ifc-lite/issues/10),[#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`) overflowed the stack. A Rust
  stack overflow aborts the process rather than raising a catchable panic, so no
  caller could turn it into a load error — the whole load died on raw uploaded
  bytes.
  
  The chase is now an iterative walk with a visited set that stops at the first
  repeated node. There is deliberately no length cap: Revit exports chains up to
  42 `DIFFERENCE` nodes deep, and a cap would drop layer slicing on files that
  render correctly today.
  
  Note what happens at the guard, because nothing catchable surfaces. On a
  repeat the probe returns `false`, so `element_is_single_unshifted_item` returns
  `false` and the element renders as a single un-sliced mesh with one material
  instead of per-layer sub-meshes. That is a visible loss of layer materials for
  the offending element. It is not unreported: the router records a
  `skip:not-single-unshifted-item` diagnostic, which the viewer's batch path
  drains into a `console.warn` naming the element id and that reason. But a
  console warning is not an error a caller can handle, so no downstream code can
  react to it. The rest of the file loads normally.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A self-referential `IfcTrimmedCurve` no longer aborts the process.
  `sample_curve_polyline` followed `IfcTrimmedCurve.BasisCurve` recursively, and
  that reference comes from the file, so one entity naming itself as its own
  basis overflowed the stack — an abort rather than a catchable panic, so nothing
  downstream could turn it into a load error. The sampler is reached by any
  `IfcAdvancedBrep` with a composite edge curve and by the surface-of-revolution
  generator profile, so ordinary geometry paths were exposed.
  
  Two guards now, because they bound different things: a visited set stops cycles
  (and any fan-out a later change introduces — the single tail call here has none
  today, but nothing enforces that), and `MAX_BASIS_CURVE_DEPTH = 32` stops a
  long acyclic chain, where every id is distinct so the set never fires and the
  recursion aborts on stack depth alone. Real trimming nests one or two levels.
  
  At either bound the sampler returns an empty polyline rather than an error, so
  the offending curve contributes no points and the edge or face built from it is
  missing from the mesh. Legitimate trimmed-on-trimmed chains ending at a real
  curve are still sampled in full.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Composite-curve profiles on `IfcSurfaceOfLinearExtrusion` produce geometry
  again, and can no longer abort the process.
  
  The silent half: `extract_composite_curve_points` handed each segment's
  `ParentCurve` id to the profile dispatcher, which reads attribute 2 as "the
  profile's curve". An `IfcPolyline` has no attribute 2, so every segment
  errored, the caller swallowed it, and the function returned an empty point set
  as `Ok` — indistinguishable from a legitimately empty profile. Every
  `IfcSurfaceOfLinearExtrusion` with a composite-curve profile lost its geometry
  this way. Curve dispatch is now separate from profile dispatch, so a
  `ParentCurve` is sampled as the curve it is. Two further defects that only
  became observable once points started flowing are fixed with it:
  `IfcCompositeCurveSegment.SameSense = .F.` now reverses the segment as the
  schema requires, and the joint point between segments is dropped only when it
  actually coincides, so a `.DISCONTINUOUS.` joint or a real gap keeps the point
  it used to lose.
  
  The fatal half: a composite curve whose segment's `ParentCurve` is that same
  composite curve re-entered the sampler and overflowed the stack — an abort, not
  a catchable panic. Three bounds now travel together, each blind to what the
  others catch: a path-scoped visited set for cycles, a nesting cap of 32 for a
  long acyclic chain where every insert succeeds, and a budget of 100,000 curve
  visits for an acyclic DAG that doubles its work per level while nothing is
  cyclic and nothing exceeds the depth cap.
  
  The two kinds of bound behave differently, deliberately. A cycle or the depth
  cap yields no points for that nested curve and reports nothing. Budget
  exhaustion returns a catchable error (`Curve traversal exceeded 100000 nested
  curves`) rather than a truncated point list, because a short profile returned
  as if it were complete is a wrong shape; the element is dropped instead.

- [#2990](https://github.com/LTplus-AG/ifc-lite/pull/2990) [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix: `exportGlbFromMeshes` (the viewer's from-meshes GLB path, e.g. exporting
  the current selection) now fails closed with `NO_RENDER_GEOMETRY` when the
  visible mesh set is empty, instead of returning a "successful" GLB.
  
  That GLB was structurally invalid per the glTF 2.0 schema: `accessors`,
  `bufferViews`, `meshes` and `nodes` were emitted as empty arrays (the schema
  requires `minItems: 1` on each when present) and the single buffer's
  `byteLength` was `0` (schema `minimum: 1`) — confirmed against the reference
  `gltf-validator`. A consumer that enforces the schema (many glTF tools do)
  rejected the file outright.
  
  `exportGlb` (the from-bytes path) already guarded this case
  (`NO_RENDER_GEOMETRY`, [#1438](https://github.com/LTplus-AG/ifc-lite/issues/1438)/[#1516](https://github.com/LTplus-AG/ifc-lite/issues/1516)); `exportGlbFromMeshes` was the one
  sibling entry point that did not, and it is reachable directly from the
  viewer whenever a caller's filtered mesh list — or a filtered list where
  every mesh fails the minimum-geometry check (fewer than 3 vertices, or no
  indices) — comes back empty.

- [#2969](https://github.com/LTplus-AG/ifc-lite/pull/2969) [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Raise the mesh path's `IfcLocalPlacement.PlacementRelTo` depth cap from 32 to 100, matching the 2D drawing path, and make the two share one constant (`ifc_lite_core::limits::MAX_PLACEMENT_DEPTH`). The two walks follow the same attribute of the same entity and both return the IDENTITY on exceeding their cap, so an element on a 33-to-101-link placement chain was composed in full by the 2D profile extractor and flattened by the router — the same element drawn in two different places, with no error from either side. The cap's stated basis for 32 ("keep low for WASM — each frame uses ~2KB+ of stack") does not hold against the linked stack budget: every wasm bundle is built with `-zstack-size=8388608`, and the walk's frames measure ~1KB in an unoptimised native build, so the deeper cap's worst case is around 1% of the 8MiB stack; `PlacementRelTo` is a single reference, so the walk has fan-out 1 and costs O(depth). Chains beyond the cap are still truncated silently, exactly as before — only the depth at which that happens changes, and it now happens at the same depth on both paths. No file in the `tests/models` corpus has a chain deeper than 7 links, so no fixture's geometry moves. New tests pin each site's cap to the shared constant and require both walks to return the same transform for a chain past it.

- [#3043](https://github.com/LTplus-AG/ifc-lite/pull/3043) [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop the placement-transform memo from caching a depth-truncated result. The router's `PlacementRelTo` walk returns the identity for a node above `MAX_PLACEMENT_DEPTH`, so the node sitting AT the cap composed `identity * local` — a partial chain — and wrote it to the per-decoder memo, as did every node above it. A later query for one of those placements was served that partial value instead of walking its own chain, which fits the cap comfortably. On a 120-link chain the node at the cap resolved to X = 21 from a fresh decoder and X = 1 from one that had resolved the leaf first: the same placement, the same file, two positions, decided by traversal order, with the wrong answer sticky. The walk now carries a `truncated` flag that propagates upward through the `IfcLocalPlacement`, `IfcLinearPlacement` and `IfcGridPlacement` branches, and only untruncated results are memoised; the truncated transform is still returned to its caller, exactly as before, so nothing that resolves within the cap changes. Recording the truncation in the entry was the alternative the issue offered: it was not taken because a truncated entry is not servable to anyone — what it composed depends on the depth the walk was entered at, not on the placement id — so a reader would have to recompute anyway, and the memo's value type is hoisted across workers through the public `take/set_placement_transform_cache` API. No corpus file has a chain deeper than 7 links against a cap of 100, so no fixture's geometry moves. The comment claiming a truncated result could never reach a cache write is gone; it was false when written.
  
  The memo lookup now runs BEFORE the depth guard rather than after it. The guard was refusing a node whose complete transform was already in the memo, throwing that value away and handing back a shorter chain in its place: on a 109-placement chain, warming the decoder at the node the walk reaches at `MAX_PLACEMENT_DEPTH + 1` left the leaf still reporting the truncated 101 links, when the cached value was in hand and would have carried it to the full 109. A memo hit returns instead of recursing, so it replaces the rejected frame rather than adding one and costs no stack — an atomic max-depth probe over that chain measures the same maximum recursion depth, 101, cold and warm. This does not make over-cap chains order-independent in general: a warm ancestor lets a walk compose past the cap, so the same leaf can legitimately report 101 or 109 depending on what was resolved first, and both are legal under a cap that stops rather than one that promises an answer. What is excluded is the narrower and worse case — a short answer served from the memo as though it were whole.
- Updated dependencies [[`0ea7167`](https://github.com/LTplus-AG/ifc-lite/commit/0ea7167a6bd96d5b5e12e7e5a8c5615ab0b7c3b2), [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`5781e5c`](https://github.com/LTplus-AG/ifc-lite/commit/5781e5c2998111926683419d27f8efa3519de7c6), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`78d85dc`](https://github.com/LTplus-AG/ifc-lite/commit/78d85dcd4c59ee5b3b3b7857a454113c4911bc36), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`bea50bd`](https://github.com/LTplus-AG/ifc-lite/commit/bea50bd7bca7fdf69f01076ebb96a31b8e797a46), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`e43582b`](https://github.com/LTplus-AG/ifc-lite/commit/e43582b069007c6c2c932f6981743a80630fe217)]:
  - @ifc-lite/wasm@6.0.0
  - @ifc-lite/data@3.4.1

## 3.8.4

### Patch Changes

- [#2923](https://github.com/LTplus-AG/ifc-lite/pull/2923) [`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `intersection_solid`'s trust gate now projects each operand's extent onto the same axis the overlap thickness is measured along, instead of sizing the required band from the max coordinate magnitude over all three axes. An operand pair offset far from the origin on an axis the measured thickness never touches no longer inflates the trust band and wrongly withholds a genuine near-origin-scale overlap as `BelowKernelResolution`.

- [#2905](https://github.com/LTplus-AG/ifc-lite/pull/2905) [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcExtrudedAreaSolidTapered` (lofted extrusion) hole side walls shading with inverted normals. `create_lofted_side_walls` applied a `winding_sign` correction (matching `create_side_walls`'s convention, which already leaves a CW-authored hole's walls facing into the solid, away from the void) and then flipped the normal a second time for `is_hole`, undoing that and pointing hole side walls into the void instead of into the solid — any tapered element with an opening (a tapered wall or column with a window/duct penetration) would shade its opening reveal inside-out. Removed the redundant second flip; a new regression test compares the untapered (`start == end`) lofted case directly against uniform `extrude_profile`'s hole normal and requires them to agree.

- [#2720](https://github.com/LTplus-AG/ifc-lite/pull/2720) [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Harden three Rust fixtures that could not observe the property they asserted.
  
  Test-only; no production code changed. Each of the three was verified by
  mutating production, confirming the old fixture still passed, and confirming
  the new one fails.
  
  - `rust/processing/src/simplify_session_tests.rs` — the only `y_up: true` test
    passed `origin: [0.0; 3]`, and `yup_to_zup` of zero is zero, so
    `simplify_element`'s `yup_to_zup(rec.origin)` branch was unobservable:
    replacing it with `let origin = rec.origin;` kept the crate green. The
    record now carries a Z-up origin of (1, 2, 3), fed in as the boundary's Y-up
    swap, and both the local and render extents are pinned at min and max.
  
  - `rust/ffi/src/tests.rs` — `normalize_to_site_local`'s guard skips the shift
    only when all three site-translation components are inside
    `LARGE_COORD_THRESHOLD`, but the only fixture exercising it put all three
    past 1 km, so rewriting `&&` as `||` still shifted. The fixture now uses a
    realistic georeferenced placement (large easting and northing, a 2 m
    elevation), and a second test brackets the constant itself, which the
    previous 1.0-vs-123456.0 pair left free anywhere in between.
  
  - `rust/geometry/src/router/voids/bool2d_path_tests.rs` — `hm_inv()` returned
    the identity and was the argument to every `opening_solid_footprint` call in
    the crate, so production's `let to_host = hm_inv * op.m;` was
    indistinguishable from `let to_host = op.m;`. The host is now placed at
    (3, -2, 5) rotated about Z, `hm_inv()` is its real inverse, and opening
    placements are given in world space as `host_m() * (host-local placement)`.
  
  Scope: these three fixtures only. The sweep that found them did not cover most
  of `rust/export`, about 40 files under `rust/processing/tests/`, or the 90-plus
  files under `rust/geometry/tests/`; nothing is claimed about those.

- [#2822](https://github.com/LTplus-AG/ifc-lite/pull/2822) [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Two Web Worker resource leaks, same shape as the confirmed `collab`/`collab-server`
  leaks: a `Worker` is spawned, a fallible step runs right after it (a
  `postMessage` structured-clone), and the failure path had no handle to the
  worker it had already created.
  
  `packages/geometry/src/geometry-parallel.ts`: the process-worker pool's
  init loop (spawn, then `postMessage({type:'init', ...})` and five more
  `set-*` messages per worker) ran before the function's own try/finally, so
  a `postMessage` throw partway through the loop (a `wasmModule`
  structured-clone failure is the realistic trigger — the same class of
  error `dispatchJobsChunkInternal` already guards against) left every
  worker spawned so far un-terminated; the finally that owns teardown for
  the rest of the pipeline never saw the throw. The loop now has its own
  try/catch that terminates every worker pushed to `workers` so far before
  rethrowing.
  
  `packages/parser/src/scan-worker-inline.ts`: `scanEntitiesInWorker`
  declared its `Worker` with `const` inside the try that also calls
  `postMessage`, so the catch block — which only had `reject(err)` — could
  not reach it if `postMessage` threw after construction (a detached-buffer
  or memory-pressure clone failure). The `worker` binding now lives outside
  the try so the catch can terminate it before rejecting.
- Updated dependencies [[`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`0ed2582`](https://github.com/LTplus-AG/ifc-lite/commit/0ed2582b71973fa6d16307999ed2ea59f7a2db3f), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/data@3.4.0
  - @ifc-lite/wasm@5.0.0

## 3.8.3

### Patch Changes

- [#2611](https://github.com/LTplus-AG/ifc-lite/pull/2611) [`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `weld_near_coplanar_facets` failing to weld authored-coplanar facets on hosts at ordinary site coordinates (hundreds to thousands of metres from the origin).

  The plane offset used to gate the weld was computed as `n·v` at the facet's raw world-frame vertex. A per-facet normal-direction error of the same tiny scale the weld already exists to correct — independent f32 re-quantisation between adjacent faces — was amplified by the vertex's absolute position magnitude, turning a sub-tolerance offset gap into one that blew through `MAX_OFFSET_JITTER`. Only coordinates beyond 10,000 m trigger recentring upstream, so this left ordinary site coordinates fully exposed: authored-coplanar facets stayed fragmented, reintroducing the far-corner sliver fan the weld was written to remove ([#1007](https://github.com/LTplus-AG/ifc-lite/issues/1007), host [#1112](https://github.com/LTplus-AG/ifc-lite/issues/1112)).

  The fix anchors the normal and offset computation to a local frame: subtract a whole-mesh anchor before the plane math and add it back before returning positions, so the dot product multiplies a mesh-extent magnitude instead of the world-frame position. The anchor is the bounding-box MINIMUM CORNER taken over all canonical vertices, which makes it a function of the vertex set rather than of visit order, so a different triangulation cannot change the weld. Anchoring engages only when the mesh's maximum absolute raw coordinate reaches ANCHOR_ENGAGE_METERS (100 m); meshes below that keep the pre-anchor formulation unchanged. Existing tolerances (`MAX_OFFSET_JITTER`, `MAX_VERTEX_MOVE`, `POSITION_DEDUP_GRID`) are unchanged. Near-origin output is bit-identical (verified against `mesh_welding_calibration.rs`'s duplex M_Fixed window fixture, hash-for-hash).

  Two separate, pre-existing limitations at these magnitudes are not addressed here and are reported, not silently patched: `POSITION_DEDUP_GRID` (1e-4 m) becomes finer than `f32`'s own storage ULP beyond roughly 840 m, so Step 1's vertex dedup can miss genuinely-coincident corners; and the anchoring fix bounds the residual offset gap to the anchor-to-cluster distance (mesh scale) rather than fully to zero, for a host whose bounding-box corner sits far from the cluster being welded.

- [#2628](https://github.com/LTplus-AG/ifc-lite/pull/2628) [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix KMZ export placing the model 90° off true orientation in Google Earth.

  `ifc_angle_to_kml_heading` (`rust/export/src/kmz.rs`) converted the `IfcMapConversion` X-axis (grid-north) into a KML `<Model><Orientation><heading>` by computing the axis's compass **bearing** (`90 - angle_from_east_ccw`, clockwise from north). KML's `heading` is not a bearing: it's a clockwise **rotation** applied to a model whose local X-axis starts pointing east (heading `0`), so a model whose X-axis should point at true bearing `B` needs `heading = B - 90`, not `B`. Every KMZ export with a rotated `IfcMapConversion` X-axis (i.e. every model whose grid north differs from true north) was placed 90° off in Google Earth.

  Fix: `heading = -angle_from_east_ccw` (mod 360), equivalently `(360 - angle_from_east_ccw) mod 360`, instead of `90 - angle_from_east_ccw`. A negative-zero result (X-axis exactly on east, angle `0`) is folded back to `+0.0` so it doesn't render as `<heading>-0</heading>`.

  No KMZ/KML importer exists anywhere in this repo, so there was no compensating inverse conversion — previously-exported KMZ files with a non-identity grid-north axis are genuinely off by 90° in Google Earth and should be re-exported.

- Updated dependencies [[`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f)]:
  - @ifc-lite/wasm@4.6.0

## 3.8.2

### Patch Changes

- [#2539](https://github.com/LTplus-AG/ifc-lite/pull/2539) [`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Forward a geometry/parser worker's wasm panic-location stash to the main thread.

  A follow-up to the wasm-trap source-location attribution: the Rust panic hook stashes
  `{ location, at }` on whichever realm's JS global it runs in, but a panic inside a geometry
  process worker or the parser worker left that stash stranded in the worker's own realm, invisible
  to the main thread's `attachWasmPanicLocation` gate — so "Geometry worker error: unreachable" (and
  the equivalent parser-worker error) still arrived without a location.

  Both workers now read + consume their own realm's stash on the `{type:'error'}` message they post
  back, and the main-thread pools (`geometry-parallel.ts`'s process-worker pool AND its streaming
  pre-pass worker, `worker-parser.ts`) re-plant it on the main realm's global before the load error
  propagates — so the existing consume-once, TTL-guarded attachment gate in the viewer picks a worker
  trap up exactly as it would a main-thread one. The re-plant only happens when the accompanying error
  message itself looks wasm-trap-shaped, so a stash forwarded alongside an ordinary, non-trap worker
  error (the worker always forwards whatever it has, regardless of the error that triggered it) can't
  sit on the main realm's global and mislabel an unrelated later trap. Location only, never the panic
  message, matching the existing privacy contract.

- [#2260](https://github.com/LTplus-AG/ifc-lite/pull/2260) [`b85b2be`](https://github.com/LTplus-AG/ifc-lite/commit/b85b2be4dd79045f1dd02ed344d102f27ecc2594) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `cap_half_space_clip` reporting `capped: true` while a boundary edge was left open.

  The boundary chain walk dropped a dead-ended chain (no continuation back to
  its start) and could also fold an unclosed chain into an already-visited
  vertex, treating it as if it were a closed loop. Neither case affected
  `outer_count`/`outer_filled`, the two counters the return value was computed
  from, so an open edge from a dead-ended or merged chain never showed up in
  the verdict.

  On a non-watertight host — a routine input to
  `BooleanClippingProcessor::clip_mesh_with_half_space` — this could report
  `capped: true` with open boundary edges still present, contradicting the
  function's own contract ("a boundary that does not close bails") and the
  per-piece "was the cut closed" signal [#1810](https://github.com/LTplus-AG/ifc-lite/issues/1810) zone splitting depends on for a
  trustworthy quoted volume.

  The walk now tracks whether any chain failed to close, and that flag is
  ANDed into the returned verdict alongside the existing counters.

  The merge-into-an-already-visited-vertex arm had a second bug beyond the
  verdict: it set the flag and `break`, matching the code comment ("do NOT
  push it as if it were a closed loop"), but never cleared the partial walk
  first, so the un-closed chain was still `>= 3` vertices long and got pushed
  into `loops`, triangulated, and appended to the mesh — garbage cap geometry
  landing in the output even on a call that correctly reported
  `capped: false`. The merge arm now clears the partial walk before breaking,
  matching its sibling dead-end arm.

  Scope note: `capped` only measures whether the ON-PLANE cut section closed.
  A host with pre-existing OPEN boundary edges off the cut plane still reports
  `capped: true` — the boundary walk is filtered to on-plane endpoints by
  design, so it never re-examines unrelated openness elsewhere on the mesh.

  Also adds `kernel::mesh_volume`, a public, closedness-UNGATED divergence-
  theorem volume reading for a `Mesh` (delegates to the crate's one
  divergence-sum implementation, `signed_volume6`). It is a raw primitive, not
  a replacement for `geom_closure::GeometryHasher::volume` — that one stays
  the crate's closedness-gated, per-entity volume and requires the hasher's
  accumulated state; `mesh_volume` is for a bare `Mesh` (e.g. a future
  zone-split piece) that never went through it. Callers of `mesh_volume` must
  establish closedness themselves first; see its doc for the exact
  translation-stability guarantee (stable up to a documented quantization
  noise floor, not exact).

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d)]:
  - @ifc-lite/wasm@4.5.1

## 3.8.1

### Patch Changes

- [#2534](https://github.com/LTplus-AG/ifc-lite/pull/2534) [`0ab480d`](https://github.com/LTplus-AG/ifc-lite/commit/0ab480dd78fbce9f8159b6248579356cfa25bfaa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface `wasmRtcOffset` / `lengthUnitScale` on the batch `processMeshes` path, not just the incremental one.

  `CoordinateHandler.processMeshes` — the path behind the synchronous `GeometryProcessor.process()` — returned its `CoordinateInfo` without the wasm metadata that `setWasmMetadata` had recorded, while the incremental/streaming path attached it. For a model whose placement the wasm pre-pass re-based (coordinates >10 km from the origin, e.g. a Vectorworks export with the IfcSite at absolute EPSG:25833 map coordinates, issue [#2526](https://github.com/LTplus-AG/ifc-lite/issues/2526)), every sync-path consumer then read the re-based bounds as if they were absolute: the site offset — including its elevation — silently vanished from georeferencing math. All `processMeshes` returns (empty, no-shift, and shifted) now attach the same metadata the incremental path reports, via one shared helper.

- [#2537](https://github.com/LTplus-AG/ifc-lite/pull/2537) [`c532d6a`](https://github.com/LTplus-AG/ifc-lite/commit/c532d6a9cb9397a24e718bcfe09f1c515067852d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixes to the STEP/IFC exporters' shared `FILE_SCHEMA` detection and header re-serialization, reached from `exportMerged` and the STEP re-export path (`ifc-lite-bridge.ts` defaults `schema` to `''`, which resolves to auto-detect on both):

  - `detect_schema` now scans the whole HEADER section instead of only the first 4096 bytes, so a long earlier header field (e.g. a lengthy `FILE_DESCRIPTION`) no longer pushes `FILE_SCHEMA` out of range and silently defaults the output to IFC4.
  - The `FILE_SCHEMA` search — and the HEADER-section boundary scan that bounds it — are now quote-aware, so a header string value that happens to contain the literal text `FILE_SCHEMA` or `ENDSEC;` is no longer mistaken for the real entry.
  - `detect_schema` un-doubles a `\\` in the detected label before it is re-escaped on write, so a schema label carrying a literal `\` (synthetic, but reachable through the same code path as the labels above) round-trips instead of compounding.
  - `exportMerged`'s `#`-reference rewriter now copies non-`#`-reference bytes through unchanged instead of widening each byte to a `char`, which corrupted every non-ASCII (UTF-8 multi-byte) character in a merged model's string literals.
  - `exportMerged`'s header-string escaping now maps every ASCII control byte (not just `\n`/`\r`/`\t`) to a space, matching the STEP exporter and ISO 10303-21's basic graphic range.

  `merged.rs`'s private forks of `detect_schema` and `escape` are removed; it now shares the hardened primitives in `step_text.rs` with the STEP exporter.

- Updated dependencies []:
  - @ifc-lite/data@3.2.4

## 3.8.0

### Minor Changes

- [#1344](https://github.com/LTplus-AG/ifc-lite/pull/1344) [`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831) Thanks [@louistrue](https://github.com/louistrue)! - Add DFJSON (Dragonfly) energy-model export alongside HBJSON. Each `IfcSpace` becomes an extruded `Room2D` (floor polygon + floor-to-ceiling height) grouped into stories — the simpler Ladybug Tools target for mostly-vertical-wall models. Surfaces:

  - `GeometryProcessor.exportDfjson(buffer, name)` (`@ifc-lite/geometry`)
  - `bim.export.dfjson({ name, filename })` + `ExportDfjsonOptions` (`@ifc-lite/sdk`)
  - `ifc-lite export <file> --format dfjson` (`@ifc-lite/cli`)

  The Rust source of truth is `ifc-lite-export::export_dfjson`, reusing the same analytic floor-footprint extraction as HBJSON, so the two exports agree on where a footprint lands.

  They do not cover the same set of spaces, by design: each builder applies its own admissibility rules downstream of that shared extraction. A `Room2D` is a floor polygon swept straight up, so DFJSON reports a space as `skipped` when it cannot be represented that way — a zero-height extrusion, an extrusion that leans more than ~2° off vertical, or a sloped floor ring — where HBJSON still emits a solid. Emitting those as vertical plates anyway would land the floor correctly and every wall wrongly, with nothing in the stats to say so. Conversely DFJSON keeps a space that HBJSON's watertightness gate rejects, since a 2D plate has nothing to fail. On real models that runs in both directions — 19 HBJSON rooms vs 17 DFJSON on one file, 46 vs 47 on another.

  A model carrying duplicated `IfcSpace` geometry (Revit does this) runs the same `dedupe_colliding` pass HBJSON uses, so overlapping plates drop the same copies rather than double-counting floor area.

  The `Building` → `Story` → `Room2D` nesting comes from the file's own `IfcBuilding` / `IfcBuildingStorey` / `IfcSpace` containment, and both carry their IFC `Name` into `display_name` — the point of the format for an IFC-shaped model, and the thing HBJSON's flat `rooms` array drops. Grouping by floor elevation instead would only approximate the partition the file already states: on `Office_A_20110811.ifc` a 1 m elevation band splits the model's two populated storeys into three stories. That heuristic survives as the fallback for spaces the file places nowhere, and for models that declare no spatial structure at all.

  Known v1 limitation: `Room2D.display_name` is still `R{expressId}` rather than the `IfcSpace` `Name` — the same as HBJSON's rooms today, so the two stay in step.

  Both energy exports apply the mutation view, so entities authored in-session (drawn spaces, in particular) are visible to the analytic exporter rather than silently missing — the DFJSON half of [#1908](https://github.com/LTplus-AG/ifc-lite/issues/1908). Regeneration through `StepExporter` happens only when the overlay actually carries edits (`hasPendingChanges()`), so an unedited model still hands its retained source bytes straight to the exporter. The gate, the byte resolution and the WASM handle lifecycle are shared between the two formats rather than written twice.

### Patch Changes

- [#2391](https://github.com/LTplus-AG/ifc-lite/pull/2391) [`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a WASM handle leak in `IfcLiteBridge.init()`: the `IfcAPI` handle is constructed at `new IfcAPI()` and then four cached settings (`applyMergeLayers`, `applyComputeGeometryHashes`, `applyTessellationQuality`, `applySkipSmallCuts`) are replayed onto it before `init()` marks itself ready. If any of those four throws, the `catch` block called `reset()`, which only nulled the JS reference — it never called `free()` on the handle that had just been built, so the wasm-bindgen pointer leaked for the life of the document (no later `dispose()` can reach a `null` handle).

  `init()`'s failure path now best-effort frees the handle before dropping the reference, on both the ordinary-error and the fatal WASM-runtime-trap branches — the same "drop (and free) the handle, propagate the error unchanged" contract every other WASM-calling method in this file already follows via `recordWasmRuntimeTrap`. The free is wrapped so a secondary failure from `free()` itself (the runtime can re-trap while freeing) can never replace or mask the original `init()` error reaching the caller.

  Not changed: what happens when the WASM trap occurs before the handle exists (during module instantiation) — there is nothing to free in that case, and the fatal error/reload-advisory behavior for that path is unchanged.

- [#2391](https://github.com/LTplus-AG/ifc-lite/pull/2391) [`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `IfcLiteBridge.disposeBestEffort()`'s recovery `catch` — reached when `free()` itself throws or traps while cleaning up after a primary WASM failure — silently dropped the secondary error, unlike every other catch site in `ifc-lite-bridge.ts`, which reports what it recovered from via `log.error`. It now does the same, so a `free()` failure during recovery leaves a trace instead of vanishing.

  This is diagnostics only: `reset()` still runs unconditionally and `disposeBestEffort()` still never throws, so the original error the caller is already unwinding with (including the fatal `isWasmRuntimeError` path in `init()`) is unaffected — the `log.error` call is itself wrapped so a throwing logger cannot defeat that guarantee.

- [#2408](https://github.com/LTplus-AG/ifc-lite/pull/2408) [`8bddeca`](https://github.com/LTplus-AG/ifc-lite/commit/8bddeca78313c6a2575e46975471055982389f12) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportMerged` now doubles a literal reverse solidus (`\`) inside STEP string literals, matching the apostrophe doubling it already did. ISO 10303-21 requires both `'` and `\` to be doubled in a string literal; only the apostrophe was, so the FILE_SCHEMA label was written as an under-escaped, non-conformant literal whenever it contained a `\`. `exportMerged`'s `schema` parameter is the only header field the wasm binding exposes to JS callers — the underlying `MergedOptions` also lets `description` and `application` be overridden, but the wasm binding always passes their fixed, special-character-free defaults — so this only changes output for schema labels containing `'` or `\`. Strings with no `'` or `\` are emitted byte-identically, as before.

- [#2405](https://github.com/LTplus-AG/ifc-lite/pull/2405) [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportStep` now doubles a literal reverse solidus (`\`) inside STEP string literals, matching the apostrophe doubling it already did. ISO 10303-21 requires both `'` and `\` to be doubled in a string literal; only the apostrophe was, so a property or pset name containing a Windows path or a regex (e.g. `C:\temp`, `Pset_MyProps\Sub`) was written as an under-escaped, non-conformant literal. Values that are already STEP-serialized (`AttrMutation.value` / `PropMutation.value`) are untouched — only the property/pset name and header fields that flow through this exporter's own `escape()` are affected. Strings with no `'` or `\` are emitted byte-identically, as before.

  Also closes a related gap in the same `escape()` function: it already mapped `\n`, `\r`, and `\t` to a space, but left every other ASCII control character (NUL, vertical tab, unit separator, DEL, etc.) unchanged. ISO 10303-21 restricts a string literal's plain-text bytes to the basic graphic range 32-126, so those bytes were not legal literal content — a property or pset name containing one of them was written as a raw, non-conformant control byte instead of the space every other control character already gets. All ASCII control characters (the C0 range and DEL) now map to a space, consistently.

- [#2405](https://github.com/LTplus-AG/ifc-lite/pull/2405) [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportStep`'s source-schema detection (`detect_schema`) used to scan only the first 4096 bytes of a STEP file looking for `FILE_SCHEMA`. A real HEADER section can push `FILE_SCHEMA` past that fixed cutoff when an earlier header field (e.g. a long `FILE_DESCRIPTION`) carries enough text, silently falling back to the `IFC4` default and applying the wrong schema conversion to the export. Schema detection now scans through the HEADER section's closing `ENDSEC;` instead of a fixed byte budget.

- [#2405](https://github.com/LTplus-AG/ifc-lite/pull/2405) [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportStep`'s source-schema detection (`detect_schema`) located the HEADER section's closing `ENDSEC;` and the `FILE_SCHEMA` entry with a raw byte search that did not know about STEP string literals. A header field whose string value happened to contain the literal text `ENDSEC;` or `FILE_SCHEMA` (e.g. inside a `FILE_DESCRIPTION`) could therefore produce a false match and detect the wrong schema. The scan is now quote-aware, tracking whether it is inside a single-quoted string (including the `''`-doubled-apostrophe escape) so text inside a string value can no longer be mistaken for header structure.

- Updated dependencies [[`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/wasm@4.4.0
  - @ifc-lite/data@3.2.3

## 3.7.1

### Patch Changes

- [#2322](https://github.com/LTplus-AG/ifc-lite/pull/2322) [`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bounds-check each mesh's declared positions/normals/indices range against the shared data pool when decoding packed geometry batches, so a malformed or corrupted offset/length pair throws a diagnosable error instead of being silently accepted.

  `decodePackedGeometryCacheShard` (the binary `packed-cache-shard` reader used by the desktop native cache path) and `convertPackedNativeBatch` (the Tauri-native packed-mesh-array conversion) both sliced each mesh's vertex/normal/index data out of a shared pool via `TypedArray.subarray(offset, offset + length)` with no check that `offset + length` stayed inside the pool. `subarray` saturates rather than throwing on an out-of-range end, so a mesh whose declared length ran past its pool silently received truncated data — or, when the overrun reached into a neighbouring mesh's range, silently absorbed that mesh's vertices instead. Either way the result renders as plausible-looking geometry with no error anywhere on the read path. The sibling instanced-shard decoder (`packed-instanced-decoder.ts`) already carried this exact guard; these two were missing it.

  `decodePackedGeometryCacheShard` also now rejects a payload truncated below the header size or inside the data section, matching the truncation check the instanced decoder already had.

  `convertPackedNativeBatch` additionally requires each offset and length to be a non-negative integer, which the binary decoder gets for free: its values come from `getUint32`, while these arrive as plain JS numbers on an IPC payload. An upper-bound comparison alone does not cover that — `NaN + length > poolLength` is false, so a NaN offset would pass and `subarray(NaN, NaN)` returns an empty view, reporting a successfully converted mesh that carries no geometry at all; a negative offset likewise passes and makes `subarray` count from the end of the pool.

  No change to well-formed input; all of these are purely defensive checks on malformed/truncated/corrupted data.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6)]:
  - @ifc-lite/data@3.2.2

## 3.7.0

### Minor Changes

- [#2052](https://github.com/LTplus-AG/ifc-lite/pull/2052) [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenUSD ASCII (`.usda`) export — a real Z-up USD stage, distinct from the existing IFCX (USD-flavored JSON) export.

  The stage mirrors the IFC spatial hierarchy as `Xform` prims with `UsdGeomMesh` geometry, `UsdPreviewSurface` materials, and IFC metadata (`ifc:class`, `ifc:GlobalId`, property/quantity sets) as custom attributes; it opens in usdview / Blender / Omniverse. Geometry outside the spatial tree (opening elements, type-product meshes) is placed under a synthetic `Unassigned` prim rather than dropped, and each mesh carries its placement as a `double3 xformOp:translate` so georeferenced models keep full precision.

  - `@ifc-lite/geometry`: `GeometryProcessor.exportUsd(bytes)` (and `IfcLiteBridge.exportUsd`) returning the `.usda` bytes.
  - `@ifc-lite/cli`: `ifc-lite export --format usd` (whole-model; entity filters do not apply).
  - `@ifc-lite/mcp`: the `export_usd` tool.

### Patch Changes

- [#2082](https://github.com/LTplus-AG/ifc-lite/pull/2082) [`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop the native geometry streaming loop from hanging on — or silently completing after — a failed stream, and report the failures the geometry package used to swallow.

  Auditing the silent `catch {}` blocks in `packages/geometry` surfaced two real defects in the native (Tauri desktop) streaming drain loop, which existed in two near-identical copies — `streamNativeGeometry` and an inline one in `GeometryProcessor.processStreaming`, only the first of which had tests. The two are now a single loop, so both fixes and their tests apply to every native route:

  - **A stream failure that never reached `onError` hung the load forever.** The loop only ends when `onError`/`onComplete` sets `completed`, so a bridge promise that simply _rejected_ left it parked on a wake promise nothing resolved — no error, no `complete`, just a load that never finishes, with the reason visible only as an unhandled rejection. That is reachable today: `NativeBridge.processGeometryStreamingPath` has no `try/catch` at all, so its missing-cache-key throw and every failure of the packed-shard stream it delegates to — including the Rust-reported `failed` status and the 60-second stall guard — reject straight out, and even the siblings that do route through `onError` can reject from the `init()`/`listen()` calls preceding their `try`. A rejected stream promise is now treated as a stream error, without shadowing a richer message an `onError` already reported.
  - **A stream failure that _did_ reach `onError` was dropped.** The `if (streamError) throw` check sat inside the drain loop's body, but `onError` both sets `completed` and leaves the queue empty — so the wake it triggers exits the loop past that check, and the generator reported `complete` for a stream that had failed. The check is now repeated on the way out.

  Both are behaviour changes on failing loads: a failure that previously hung or was reported as a successful `complete` now throws the underlying error.

  A load is only failed while the stream is still running, though. `NativeBridge.processGeometryStreaming` runs its three `unlisten()` calls in a `finally` — i.e. _after_ `onComplete` — so a throwing `unlisten` rejects the promise of a load that fully succeeded. Treating that as a stream failure would retro-fail a finished load and discard every mesh already delivered, and whether it did so depended on whether the rejection landed on the microtask queue or a turn later. A rejection that only ever reaches the detached `.catch()` after `onComplete`/`onError` has already settled the stream is therefore logged as teardown fallout and does not change the load's outcome.

  A `streamError` set by `onError` is a different signal, and is never gated on `completed` for exactly that reason: `onError` reporting a genuine failure must win no matter when it arrives. Both existing exit-guard checks only run while the drain loop still has a reason to spin or right as it exits, so an `onError` that fires later — while this generator is inside the teardown `finally`, awaiting the same `streamingPromise` — was recorded but never read again, and the caller still got `complete`. That gap is now closed by a third check after the `finally`, immediately before the `complete` yield.

  Collapsing the duplicate loop also changes three smaller things on `GeometryProcessor.processStreaming`'s native path, all of which bring it into line with the path- and cache-based native routes: its `complete` event now carries the native CSG/opening `diagnostics` when the bridge reports them; the pre-processing yield uses `scheduler.yield()` where the host provides it instead of always `setTimeout(0)`; and the `native-streaming` console timer is closed in a `finally`, so a failed load no longer leaves the label open for the next one. Queue coalescing and coordinate handling on that route are deliberately unchanged, passed through as explicit options.

  Newly logged rather than swallowed, at levels matching the surrounding code: a wasm-bindgen `free()` that throws while the geometry worker recovers from a failed batch (which means the abandoned engine instance keeps its file-sized source copy in the worker's never-shrinking wasm heap — logged once per worker, because the per-entity recovery path can run thousands of times in one load); a failed wasm heap-size read at session end; a `WebAssembly.compileStreaming` rejection that forces the shared-module compile onto the buffer path, and with it a second download of the engine binary; a worker `terminate()` that threw during pool teardown; and a failure to broadcast the `wasm-asset-unavailable` / `wasm-runtime-unrecoverable` events, which are the only way a host hears that the engine is gone.

  The parallel (multi-worker) streaming path had the same shape of gap at its own stream-end, in `processParallel`'s `sendStreamEnd`: a pool worker's `complete` is posted only in response to `stream-end` (`geometry.worker.ts`'s `emitSessionEnd`, called only from its `stream-end` handler), and the drain loop's completion barrier waits for a `complete` from every worker. A `stream-end` `postMessage` that failed for one worker was previously only logged — leaving that worker's `complete` never sent, so the barrier never closed and the load hung forever rather than erroring or falsely succeeding. It now sets the same load-failure state a worker crash does and terminates the unreachable worker, so the load throws instead of hanging.

- [#2134](https://github.com/LTplus-AG/ifc-lite/pull/2134) [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Extract the streaming `complete` event's diagnostics payload builder (`geometry.worker.ts`'s `emitSessionEnd`) into a standalone `buildGeometryWorkerCompleteMessage` in `diagnostics.ts`, and have the worker call it instead of inlining the conditional spread. No behaviour change: the emitted payload is identical (diagnostics still omitted entirely, not sent as `undefined`, on a clean load). This lets `diagnostics.test.ts` exercise the real production logic directly — the worker module cannot be imported under vitest (it assigns `self.onmessage` at module load time), so the payload shape is now factored out where a plain unit test can reach it.

- [#2100](https://github.com/LTplus-AG/ifc-lite/pull/2100) [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop four package-level failures from being reported as ordinary results.

  - `@ifc-lite/data` / `@ifc-lite/cache`: a List-typed property with no value
    came back as `[]` — a real empty list — because the NULL string sentinel
    resolved to `''` and the resulting `JSON.parse` throw was swallowed. NULL
    now reads as `null`, matching the string branch beside it, and a genuinely
    unparseable list value logs once (latched) before falling back to `[]`.
  - `@ifc-lite/create`: `extractWallSegmentsForStorey` silently defaulted to a
    metre length-unit scale when unit extraction threw, mis-scaling every
    extracted wall segment on a millimetre model. It now warns with the error,
    matching `resolveSpatialAnchor` / `resolveDuplicateSource`.
  - `@ifc-lite/cli`: `ifc-lite schema` printed a reduced built-in schema as if
    it were the full SDK surface when `@ifc-lite/sandbox/schema` could not be
    loaded; it now says so on stderr and exits non-zero (stdout is still pure
    JSON, unchanged shape), so a piping caller that discards stderr still sees
    the failure. `--version` no longer reports a hard-coded `0.4.0` when
    `package.json` is unreadable — it reports `0.0.0-unknown` and explains why
    on stderr.
  - `@ifc-lite/geometry`: the shard and finalise paths that fall back from a
    SharedArrayBuffer view to a materialised (file-sized) copy now say so once
    per worker, matching the streaming-prepass path that already did.

- [#2072](https://github.com/LTplus-AG/ifc-lite/pull/2072) [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Mask the prepass class byte before comparing it on the host ([#2065](https://github.com/LTplus-AG/ifc-lite/issues/2065)).

  `rust/processing/src/shard_classes.rs` defines the per-record prepass class byte as a named code in the low bits (`PREPASS_CLASS_CODE_MASK` = `0x3F`) with flag bits composed on top (`PREPASS_CLASS_FLAG_GEOMETRY_JOB` = `0x80`, `PREPASS_CLASS_FLAG_TYPE_CANDIDATE` = `0x40`). The Rust consumer masks before matching (`gpu_meshes/prepass_discovery.rs`); the sharded-scan span-list rebuild in `geometry-parallel.ts` compared the whole byte against bare literals `4..10`.

  No output changes today: `classify_type_name` returns the named codes early, and the one later flag OR-in (`classify_type_name_with_content`) is gated on a spatial-container predicate that none of those keywords satisfy, so classes 4–10 never carry a flag bit as the classification rules stand. The failure mode if that ever changed was silent and total for the affected record — a flagged byte such as `0x80 | 4 = 132` is an out-of-bounds `Uint32Array` write (discarded without error) and misses the span-list map entirely, so the styled item, void, fill or aggregate would simply never appear.

  The span-list rebuild now lives in an exported, unit-tested `extractPrepassSpanLists()` that masks both comparisons, sizes its count table by the code mask rather than by the highest class the host consumes (so a class added on the Rust side can no longer write out of bounds), and names the codes as constants instead of restating them in a comment. A test pins those constants to the Rust source of truth.

- Updated dependencies [[`d85ef9b`](https://github.com/LTplus-AG/ifc-lite/commit/d85ef9bb725843f682463496e7a8f2d2ab9b83f1), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47)]:
  - @ifc-lite/wasm@4.3.1
  - @ifc-lite/data@3.2.1

## 3.6.0

### Minor Changes

- [#2015](https://github.com/LTplus-AG/ifc-lite/pull/2015) [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f) Thanks [@louistrue](https://github.com/louistrue)! - Carry the per-entity **proved enclosed volume** out of wasm, so the diff engine can weigh one element against several (issue [#1891](https://github.com/LTplus-AG/ifc-lite/issues/1891)).

  `MeshCollection.geometryVolumeValues` shipped in [#1993](https://github.com/LTplus-AG/ifc-lite/issues/1993) and had no TypeScript consumer; [#2005](https://github.com/LTplus-AG/ifc-lite/issues/2005) plumbed the world AABB and deliberately left the volume behind, because carrying an array nothing reads is dead weight on every batch. The split/merge detector reads it, so it is plumbed now, along exactly the same three paths the box takes:

  - `MeshData.geometryVolume`, off the shared extractor in `geometry-fingerprints.ts`, gated by the same `enableGeometryHashes()` switch as the hash it travels with.
  - the worker boundary, as a transferable `Float64Array` with one value per hashed id — the same index-parallel layout the wasm getter uses, `NaN` reserving the slot of an entity whose volume was not proved rather than shortening the array.
  - `GeometryResult.instancedGeometryVolumes`, the instanced-only side-channel. Not an afterthought: an element is GPU-instanced precisely because it is one of many identical copies, and a precast slab field is exactly the population a split claim is made of.

  `geometryVolumeAt` is exported alongside `geometryAabbAt` for consumers decoding that side-channel off the streaming `batch` event.

  **Absent means NOT PROVED.** A value exists only where the meshed geometry was provably a single closed, orientable, single-component solid; measured coverage on a real corpus is 71.4% (24,073 of 33,701 elements). The `NaN` sentinel is resolved to `undefined` at the wasm boundary — as is a zero or a negative, which is a degenerate or inside-out solid rather than a small one — so nothing downstream ever holds a number it cannot believe. It is the volume of what was actually meshed, after opening cuts, so it is not an IFC `BaseQuantities` `GrossVolume` and must not be compared against one.

- [#2005](https://github.com/LTplus-AG/ifc-lite/pull/2005) [`263c3ef`](https://github.com/LTplus-AG/ifc-lite/commit/263c3efba5baf503f192700ba7f70ce08a1dafc8) Thanks [@louistrue](https://github.com/louistrue)! - Carry the per-entity world AABB out of WASM: `MeshData.geometryAabb`, `GeometryResult.instancedGeometryAabbs`, `geometryAabbAt`.

  Additive public API. `MeshCollection.geometryAabbValues` has existed since the WASM side shipped it, but nothing on this side of the FFI boundary read it, so the box had no consumers at all.

  - `MeshData.geometryAabb` — the whole-entity box, alongside `geometryHash` and populated by the same `GeometryProcessor.enableGeometryHashes()` switch. Every submesh of one entity carries the same box, exactly as it carries the same hash.
  - `GeometryResult.instancedGeometryAabbs` — the same boxes for entities whose entire geometry went to the GPU-instanced shard and therefore never appears in `meshes`. Keyed by express id, like the existing `instancedGeometryHashes`. Without this the boxes would be missing for precisely the repeated components a positional diff exists to pair.
  - `geometryAabbAt(values, index)` — the reader for the six-values-per-id layout, exported because that layout also crosses the geometry-worker boundary as the `batch` event's `instancedGeometryAabbValues`.

  Frame: **absolute world in the renderer's WebGL Y-up frame**, with the file's RTC offset and the per-element `origin` already folded in by the producer. Do not add `origin` to it, and do not substitute a box folded from `positions` — those are RTC- and origin-relative, so an element that moved would measure as stationary.

  The WASM side writes six `NaN`s for an entity it could not box, so the arrays stay index-parallel. That sentinel is resolved to `undefined` at this boundary: a `geometryAabb` you hold is always a real box, never a NaN-bearing one. A WASM build predating the getter degrades to hashes only, as before.

  `geometryVolumeValues` and `geometryClosureFlags` are deliberately NOT plumbed. Volume is groundwork for the split/merge detector, which is a later change; carrying an array nothing reads would be dead weight on every batch.

### Patch Changes

- Updated dependencies [[`59792cc`](https://github.com/LTplus-AG/ifc-lite/commit/59792cc7d15bba68708a88475861f499f7b15647), [`40e9c59`](https://github.com/LTplus-AG/ifc-lite/commit/40e9c5931fab27b0de05655e08804562dd794389), [`af869bd`](https://github.com/LTplus-AG/ifc-lite/commit/af869bd6c8133d8d13c9d62edecf04c37baa0245), [`e4782e8`](https://github.com/LTplus-AG/ifc-lite/commit/e4782e8362c0899d0df1070d5eafb70ef18481b6), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`c868444`](https://github.com/LTplus-AG/ifc-lite/commit/c868444e94348a34cbea2b130968a6c7affc474e), [`8967a03`](https://github.com/LTplus-AG/ifc-lite/commit/8967a033704a7edbb03140291df7a8536d3dd892)]:
  - @ifc-lite/wasm@4.3.0
  - @ifc-lite/data@3.2.0

## 3.5.0

### Minor Changes

- [#1920](https://github.com/LTplus-AG/ifc-lite/pull/1920) [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609) Thanks [@louistrue](https://github.com/louistrue)! - A WebAssembly runtime trap no longer bricks every geometry consumer in the document.

  `IfcLiteBridge` used to store one `Error` in a module-level global the first time any operation trapped, and then throw that same object from every subsequent `init()` for the rest of the page's life. Because the global is per-realm, a trap in one consumer (a GLB export, say) disabled every other main-thread consumer — the next model load, the grid and drawing meshers, all the other exporters — even though the trap could only ever have damaged the engine handle that took it. The stored object also carried the stack of the call that first trapped, so the error reported later, from an unrelated call, was undiagnosable.

  Now:

  - A trap taken by an _operation_ drops (and `free()`s — it used to leak) only the `IfcAPI` handle that took it, and propagates unchanged to the caller. Any later `init()`, on that bridge or another, builds a fresh handle and works.
  - A trap taken while _initializing_ is the one unrecoverable case: this realm has no working engine, and neither half is retryable in practice (a trap in `new IfcAPI()` leaves the module singleton already built, a trap in instantiation is deterministic). It is reported as a freshly constructed error whose message carries the stable `WASM_RUNTIME_UNRECOVERABLE` marker and the underlying trap verbatim, with the trap as `cause`, and it dispatches `WASM_RUNTIME_UNRECOVERABLE_EVENT` on `globalThis` so the host can offer the user a reload. The library never reloads the page itself.

  New exports: `isWasmRuntimeTrap`, `isWasmRuntimeUnrecoverableError`, `WASM_RUNTIME_UNRECOVERABLE_CODE`, `WASM_RUNTIME_UNRECOVERABLE_EVENT`.

### Patch Changes

- [#1921](https://github.com/LTplus-AG/ifc-lite/pull/1921) [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336) Thanks [@louistrue](https://github.com/louistrue)! - The WASM engine binary (`ifc-lite_bg.wasm`) is now downloaded resiliently and identifiably from every entry point.

  `IfcLiteBridge.init()` — the main-thread initialisation, and the only self-fetching `init()` in the codebase that still lacked one — now runs through `initWasmWithRetry`, the same one-shot retry both the geometry and parser workers have used since [#1363](https://github.com/LTplus-AG/ifc-lite/issues/1363). A single blip on the ~1.3 MB engine download no longer fails the whole model load; a first-time visitor pulling the binary cold is the case this protects.

  `initWasmWithRetry` also names the binary when the final failure names nothing. A network-level rejection propagates raw out of wasm-bindgen's loader — WebKit words it `TypeError: Load failed`, Chromium `TypeError: Failed to fetch` — with an empty stack, so neither the user-facing message nor error tracking could tell what had failed to load. Such a failure is now rethrown as `Failed to load the WASM engine binary (ifc-lite_bg.wasm) in <label>: <original>`, with the original preserved as `.cause`. Messages that already identify themselves (any `wasm` / `WebAssembly` phrasing, and failed module imports) are passed through byte-for-byte so the stale-deployment matchers keep working.

  No public API surface changed.

- Updated dependencies [[`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`35c157d`](https://github.com/LTplus-AG/ifc-lite/commit/35c157d9a0513f368e83c4884465b5ad162c6ba0), [`401ab18`](https://github.com/LTplus-AG/ifc-lite/commit/401ab1842662c4e8ca26eae01b879f0290962b6d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`b716fd7`](https://github.com/LTplus-AG/ifc-lite/commit/b716fd7b045c918dc1bd2ecc1da6fed21e59f110)]:
  - @ifc-lite/wasm@4.2.0
  - @ifc-lite/data@3.0.0

## 3.4.0

### Minor Changes

- [#1830](https://github.com/LTplus-AG/ifc-lite/pull/1830) [`52d16e1`](https://github.com/LTplus-AG/ifc-lite/commit/52d16e17817ffcacfec2f58bc592cec252f324b8) Thanks [@louistrue](https://github.com/louistrue)! - Add `prewarmSharedWasmModule` so hosts can start the engine binary's fetch + compile before a file is opened.

  The ~3.9 MB wasm (~1.3 MB brotli) was fetched lazily by `processParallel`, putting the entire download between "user picks a file" and "first geometry". On a ~4 Mbit link that measured 2535 ms of dead wait for a 225 KB model. The compile is memoised per resolved binary URL, so a prewarmed module is simply awaited by the subsequent load, and a failed prewarm degrades to today's behaviour.

### Patch Changes

- Updated dependencies [[`62f0d4f`](https://github.com/LTplus-AG/ifc-lite/commit/62f0d4fe8178af6eb09f0a0efc7486da8725a8d0)]:
  - @ifc-lite/wasm@4.1.4

## 3.3.1

### Patch Changes

- [#1818](https://github.com/LTplus-AG/ifc-lite/pull/1818) [`fb99bda`](https://github.com/LTplus-AG/ifc-lite/commit/fb99bda31397cff2fce7077a8553d2247c2dd151) Thanks [@louistrue](https://github.com/louistrue)! - fix(viewer): share compiled wasm module across workers to kill cold-start wait

  Compile the geometry engine's `WebAssembly.Module` ONCE on the main thread and structured-clone that single compiled module to every geometry + pre-pass worker, which then `initSync` it (cheap) instead of each independently fetching and compiling the ~3.9 MB binary. Previously all N geometry workers plus the pre-pass worker called wasm-bindgen `init()`, so 4-5 parallel cold compiles of a multi-MB module contended on the CPU on a user's first load — producing a multi-second "WASM ready" stagger before any geometry appeared, and on large files enough startup latency to trip the geometry-stream stall watchdog. The worker already accepted a shared module but the path was dead code: it called `initSync({ module_or_path })` while wasm-bindgen's glue destructures `.module`, so it would have thrown `new WebAssembly.Module(undefined)` — and the host never sent a module. Uses `compileStreaming` (compile-while-download), caches the module for the session (federation/reload reuse it), and falls back to per-worker `init()` when the URL can't be resolved or compilation fails, so non-Vite consumers are unaffected. Geometry output is unchanged.

- Updated dependencies [[`74b9cd2`](https://github.com/LTplus-AG/ifc-lite/commit/74b9cd2ae0c8bd7888536c882baf809dd4f9e5d8)]:
  - @ifc-lite/wasm@4.1.3

## 3.3.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

- [#1793](https://github.com/LTplus-AG/ifc-lite/pull/1793) [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4 `IfcImageTexture` surface textures from `.ifcZIP` containers ([#1781](https://github.com/LTplus-AG/ifc-lite/issues/1781)).

  - parser: new `unwrapIfcZipWithResources` surfaces sibling raster images (the files `IfcImageTexture.URLReference` points at) alongside the model entry, keyed by lowercased basename; `unwrapIfcZip` is unchanged.
  - geometry/wasm: `IfcImageTexture` now resolves to a lightweight reference (`textureId` = the `IfcSurfaceTexture` express id, URL, repeat flags) instead of being dropped — the host decodes the image once per id, so a 4096² JPEG shared by dozens of face sets is decoded and uploaded exactly once. `IfcIndexedTriangleTextureMap` with a null `TexCoordIndex` (the SketchUp IFC Manager export shape) now maps UVs 1:1 with the face set's coordinates per spec. Textured face sets on ORDINARY occurrences (direct `Body` items, not just type-product representation maps) now carry UVs + texture through the sub-mesh path, and blob/pixel texture decodes are Arc-shared instead of cloned per face set.
  - renderer: textured meshes with an external image reference render through the existing WebGPU textured pipeline via a refcounted shared-texture registry (one GPU texture per `textureId`, uploaded from the viewer-decoded `ImageBitmap`); per-mesh [#961](https://github.com/LTplus-AG/ifc-lite/issues/961) blob/pixel uploads are unchanged.
  - viewer: `.ifcZIP` loads decode sibling images with `createImageBitmap` and attach them to arriving meshes; textured models skip the binary geometry cache (which cannot persist textures yet) instead of silently losing textures on the second open.

### Patch Changes

- [#1792](https://github.com/LTplus-AG/ifc-lite/pull/1792) [`90522d2`](https://github.com/LTplus-AG/ifc-lite/commit/90522d218d5a9c4df0760349b5bfc60916a23f8f) Thanks [@louistrue](https://github.com/louistrue)! - Docs-only: refresh the package description and README performance claim. The old "1.9x faster than web-ifc" figure predates both web-ifc 0.0.77 (which substantially improved its geometry speed) and ifc-lite's exact-arithmetic CSG kernel; the package now describes what is actually differentiating - exact boolean cuts verified element-by-element against IfcOpenShell.

- [#1784](https://github.com/LTplus-AG/ifc-lite/pull/1784) [`502bdbf`](https://github.com/LTplus-AG/ifc-lite/commit/502bdbf5c4c4c86999f4e662b71ee5b0b16307ae) Thanks [@louistrue](https://github.com/louistrue)! - Fix `GeometryProcessor.process()` throwing `RangeError: Maximum call stack size exceeded` on models with more than ~65k meshes (e.g. 169MB Holter tower, ~110k meshes). The synchronous collect path spread the whole mesh batch into a single `Array.push(...)` call, which passes one argument per mesh and blows V8's argument ceiling; it now appends in a loop. The streaming path was never affected.

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90)]:
  - @ifc-lite/wasm@4.1.0
  - @ifc-lite/data@2.7.0

## 3.2.1

### Patch Changes

- [#1771](https://github.com/LTplus-AG/ifc-lite/pull/1771) [`a42b8a9`](https://github.com/LTplus-AG/ifc-lite/commit/a42b8a9cfc559781575dde893b2116a5dc493732) Thanks [@louistrue](https://github.com/louistrue)! - Cold-load main-thread work reduction in the parallel geometry stream: the sharded pre-pass now stitches the entity-index columns directly into exact-size SharedArrayBuffer-backed storage (two-phase stitch), so index delivery to the geometry workers, the parser worker, and the sharded pre-pass is zero-copy instead of three full-column copies on the critical path that gates job dispatch. The worker batch handler also stops re-allocating a wrapper object per mesh (~110k per large load) and passes the structured-clone mesh objects straight through. Render parity is exact (verified mesh-count identical on 177MB and 883MB models).

- Updated dependencies [[`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`2d2a2fb`](https://github.com/LTplus-AG/ifc-lite/commit/2d2a2fb672bba182bc57e3f59c2da4909583fa49), [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`2cd5f43`](https://github.com/LTplus-AG/ifc-lite/commit/2cd5f439d202894fde34961cc4b3bfbe9ad2d140)]:
  - @ifc-lite/data@2.6.0
  - @ifc-lite/wasm@4.0.1

## 3.2.0

### Minor Changes

- [#1720](https://github.com/LTplus-AG/ifc-lite/pull/1720) [`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440) Thanks [@louistrue](https://github.com/louistrue)! - Sharded pre-pass: parallel entity-index scan + parallel styles resolution for large fresh loads (`__IFC_LITE_SHARD_SCAN`).

  Idle geometry workers scan byte shards of the file (`scanEntityIndexShard`, wrapping the byte-identical `scan_shard` primitive plus a per-record prepass-class column), the host stitches the full entity index in under a second on a 19M-entity model, styled-item spans resolve as parallel slices on the workers (`resolveStyledItemsShard`, first-wins merge in file order), support spans come from the class column, and the canonical flatten (`finalizePrepassStyles`) seeds the merged styled maps BEFORE the material-chain resolution so output matches the serial resolver. The pre-pass itself starts after the stitch with the prebuilt index (`buildPrePassStreamingSharded`): no inline index build, full-index RTC resolution, no redundant index export. Stream-end defers while job chunks are queued behind the asynchronously finalized styles event.

  Measured on an 883 MB / 19.1M-entity CATIA model (3 workers): first visible geometry 14.3s -> 10.4s (-28%), stream complete 22.4s -> 15.4s (-31%), with identical final render stats. Flag off = the serial path, byte-for-byte.

- [#1722](https://github.com/LTplus-AG/ifc-lite/pull/1722) [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978) Thanks [@louistrue](https://github.com/louistrue)! - Sharded pre-pass stage 2: columns-driven discovery + column-based styles flatten.

  The shard scan now classifies every record (geometry job, type candidate, project/site, all support-span kinds), so the pre-pass fills its collectors from the stitched class columns in ~100ms and never byte-scans the file — meta and ALL job chunks arrive right after the stitch instead of behind a multi-second scan. The styles finalize keeps the shard-merged geometry styles as columns end to end (`flat_styles_rgba8_from_geometry_columns`): no 4M-entry hashmap seed, no hashmap rebuild in the flatten, byte-identical wire output. Same flag (`__IFC_LITE_SHARD_SCAN`), same serial fallback. BREAKING (@ifc-lite/wasm): `buildPrePassStreamingSharded` gains a required `index_classes` parameter (the class column is what makes columns discovery possible).

### Patch Changes

- [#1724](https://github.com/LTplus-AG/ifc-lite/pull/1724) [`a1bbd6c`](https://github.com/LTplus-AG/ifc-lite/commit/a1bbd6c209ded2da1405a8d1c816a193601ae625) Thanks [@louistrue](https://github.com/louistrue)! - Sharded pre-pass stage 3: two style slices per worker, dispatched round-robin. The styles tail is set by the slowest worker, and the OS occasionally schedules one onto a slow core — halving the slice size halves the damage, and the smaller slices interleave better with the concurrent pre-pass/parser work. Measured on an 883 MB CATIA model: styles 9.7-10.2s -> 5.5-5.8s, first visible geometry 9.9s -> ~7s (serial baseline: 14.3s). Slice order stays file order and the merge is by slice index, so first-wins precedence is unchanged.

- Updated dependencies [[`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440), [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978)]:
  - @ifc-lite/wasm@4.0.0

## 3.1.5

### Patch Changes

- [#1293](https://github.com/LTplus-AG/ifc-lite/pull/1293) [`7432dd4`](https://github.com/LTplus-AG/ifc-lite/commit/7432dd47b235c9258950ae6ab1f02191b32f774e) Thanks [@louistrue](https://github.com/louistrue)! - Geometry content-dedup: drop the per-occurrence `rep_identity` re-hash and add an
  opt-in extra-type gate.

  On a content-dedup cache hit the item mesh was cloned and its full 128-bit
  `compute_mesh_hash_full` was re-run for instancing `rep_identity` on every
  occurrence (tens of thousands of times on repeated steel). The cache now stores
  the `rep_identity` beside the mesh, so a hit stamps it as a `u128` copy instead of
  re-hashing. Byte-identical output.

  Also adds `IFC_LITE_DEDUP_EXTRA` (default OFF) which extends content-dedup to
  `IfcPolygonalFaceSet` / `IfcTriangulatedFaceSet` / `IfcShellBasedSurfaceModel` /
  `IfcFaceBasedSurfaceModel` (their structural signature is already complete);
  gated so low-reuse models never pay the hash for no payback.

  Note: the public Rust `ItemDedupCache` value type changes from `Arc<Mesh>` to
  `Arc<(Mesh, Option<u128>)>`. The alias is an opaque handle outside the workspace
  (keys come from private `item_dedup_key`); this is an intentional 0.x source
  break for any external Rust code that constructed map entries by hand.

- Updated dependencies [[`c953b98`](https://github.com/LTplus-AG/ifc-lite/commit/c953b9835bdcd59398d57f800721ab8c9b09753a)]:
  - @ifc-lite/wasm@3.0.15

## 3.1.4

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- [#1430](https://github.com/LTplus-AG/ifc-lite/pull/1430) [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f) Thanks [@louistrue](https://github.com/louistrue)! - Make the Google Earth **Pro** (KMZ) export actually load and render correctly, and add
  it to the export menu ([#1427](https://github.com/LTplus-AG/ifc-lite/issues/1427)).

  > Note: KMZ 3D models (`<Model>`) only render in Google Earth **Pro** (desktop). Google
  > Earth on the web does not support `<Model>` — for the web, export GLB and use the web
  > app's "Import 3D model". The dialog and menu say so.

  **It now loads in Pro.** Google Earth's KML `<Model>` only accepts **COLLADA** — a
  glTF/GLB model fails with "Unsupported element: Model". The KMZ now embeds a COLLADA
  `.dae` (new `exportKmzFromMeshes` / `export_collada_from_meshes`, schema-validated against
  the COLLADA 1.4.1 XSD) instead of a GLB. Large models are split into multiple `<geometry>`
  chunks bounded by 60k vertices / 20k triangles (Google Earth's 64K-vertex / 21,845-triangle
  per-mesh limits) and vertices are deduplicated, so big structural models render in Pro.

  **It's no longer dark or floating.** COLLADA materials set `<emission>` to the element
  colour (Google Earth has no ambient/IBL and a single hard sun, so plain diffuse renders
  near-black) and are flagged `double_sided` for IFC's unreliable winding. By default the
  model is placed `clampToGround` so it rests on the terrain instead of floating at its MSL
  `OrthogonalHeight`. Vertices are emitted in the IFC-native Z-up frame so the building
  stands upright.

  **Placement is now a choice.** The KMZ export dialog adds a "Placement" toggle: "Rest on
  ground" (default, `clampToGround`) or "True elevation (MSL)" (`absolute`, honouring the
  model's `OrthogonalHeight`). The choice threads through `exportKmzFromMeshes`
  (`altitudeMode` argument) and the `exportKmz` / `exportKmzFromMeshes` wasm bindings
  (optional `altitude_mode`, defaulting to `clampToGround` so existing callers are
  unchanged). The Location panel's one-click Google Earth button stays ground-clamped.

  **It's in the menu.** A new "Export KMZ (Google Earth Pro)" entry sits alongside Export
  GLB / IFC / HBJSON, using the same model-name file-stem scheme (`<name>.kmz`); it reports
  a clear message when a model isn't georeferenced.

  Also adds a general `emissive` option to the GLB exporter (`exportGlb` /
  `exportGlbFromMeshes`) — `emissiveFactor = base colour` for renderers without ambient/IBL.

- [#1684](https://github.com/LTplus-AG/ifc-lite/pull/1684) [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b) Thanks [@louistrue](https://github.com/louistrue)! - Clamp the 16-core worker tier for huge files (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682)). The `cores >= 16` tier was the only one without the `>512MB` file-size clamp, so a 16-core desktop spawned `cores/2 = 8` geometry workers on an 883MB model - each a private wasm realm holding a full source copy plus its own entity index (~1.3GB per worker, ~10.6GB total), producing 16GB memory peaks. Huge-file geometry is memory-bandwidth bound (a 5th/6th worker gives no measured speedup), so the tier now caps at 4 workers above 512MB, matching the 12-core tier. `?geomWorkers=N` still overrides per host.

- [#1680](https://github.com/LTplus-AG/ifc-lite/pull/1680) [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243) Thanks [@louistrue](https://github.com/louistrue)! - Harden huge-file loads against stale deployments and the wasm32 ceiling. (1) A geometry or pre-pass worker whose SCRIPT fails to load (a redeploy rotated the hashed asset; the 404 is served as text/plain and the browser blocks the worker with an empty-message onerror) now dispatches the existing version-skew recovery event so the viewer reloads once onto the current deployment, instead of dying with "Pre-pass worker failed: undefined". (2) The parser skips the byte-level WASM entity scan for sources over 2.5GB: the buffer copy plus entity index cannot fit in wasm32's 4GB address space, so the scan always trapped with `unreachable executed` before the JS tokeniser fallback ran anyway.

- Updated dependencies [[`41794cd`](https://github.com/LTplus-AG/ifc-lite/commit/41794cde27d31904773bf2042eb0a0331aadf770), [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`633882f`](https://github.com/LTplus-AG/ifc-lite/commit/633882fa15940f5faddb9dcb32031fcf3f38e287), [`40ac0a8`](https://github.com/LTplus-AG/ifc-lite/commit/40ac0a85d5aaac1b6fed9ad96b3e2f9d0378d65b), [`47bf759`](https://github.com/LTplus-AG/ifc-lite/commit/47bf759b1b801d44f6a0ba7408f65d368096cb04)]:
  - @ifc-lite/wasm@3.0.14
  - @ifc-lite/data@2.5.2

## 3.1.3

### Patch Changes

- [#1651](https://github.com/LTplus-AG/ifc-lite/pull/1651) [`52d861c`](https://github.com/LTplus-AG/ifc-lite/commit/52d861cdace765965dc79953916403b3ab0e3da6) Thanks [@louistrue](https://github.com/louistrue)! - Surface the rect-fast `deferTooManyOpenings` counter in the geometry diagnostics. The Rust `RectFastSummary` already emits it (the opening-count DoS cap, [#1649](https://github.com/LTplus-AG/ifc-lite/issues/1649)); the `GeometryDiagnostics.rectFast` and server-client types now include it (optional, defaulted to 0 when absent so older payloads merge cleanly), `mergeGeometryDiagnostics` sums it, and the CLI geometry report renders it in the rect_fast defer breakdown.

- Updated dependencies [[`5e1fe56`](https://github.com/LTplus-AG/ifc-lite/commit/5e1fe568b007f5f434db5f585e90551979f32aae)]:
  - @ifc-lite/wasm@3.0.12

## 3.1.2

### Patch Changes

- [#1630](https://github.com/LTplus-AG/ifc-lite/pull/1630) [`a1748d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1748d120fe3d33035db268131678a3a0ef74dde) Thanks [@louistrue](https://github.com/louistrue)! - Fail gracefully on models that exceed the browser's WebAssembly memory ceiling instead of a bare `unreachable executed` crash. The streaming prepass copies the whole file into wasm linear memory and builds the entity index alongside it; on wasm32 (4GB address space) a ~3GB+ model can't fit, so the allocator aborted with an opaque trap. Two changes: (1) cap the entity-index up-front reservation (`content.len() / 50` reserved ~1GB of hash slots for a ~4GB file, on top of the resident file — that alone blew the budget before the scan; now capped, a rare huge model grows the map via rehash instead of aborting), which lifts the practical browser ceiling and lowers peak memory for every large model; (2) when the prepass still traps on a very large file, surface an actionable error ("This model is X GB, which exceeds the browser's ~3GB WebAssembly ceiling — open it in the desktop app") rather than the cryptic wasm trap. Ordinary (<2GB) models are unaffected (their reservation stays under the cap; the error helper never fires).

- Updated dependencies [[`729ea8b`](https://github.com/LTplus-AG/ifc-lite/commit/729ea8b75e60677d152c07438c29ede1b2d60a9d), [`a1748d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1748d120fe3d33035db268131678a3a0ef74dde), [`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d)]:
  - @ifc-lite/wasm@3.0.10
  - @ifc-lite/data@2.5.0

## 3.1.1

### Patch Changes

- [#1615](https://github.com/LTplus-AG/ifc-lite/pull/1615) [`4c179e0`](https://github.com/LTplus-AG/ifc-lite/commit/4c179e0706168efee5232c9a5e013826757a4345) Thanks [@louistrue](https://github.com/louistrue)! - Hoist the per-worker prepass builds onto the cold-load critical path. On a streaming load each of the N geometry workers independently re-walked the whole 200-340MB file on its first batch to build the `MaterialLayerIndex` (fires on the default Model view for layered architectural models), the referenced-`IfcRepresentationMap` set, and the instantiated-type set ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)) — 3xN concurrent full-file walks, the mechanism behind the per-worker warmup that anti-scales the pool. These are now computed ONCE from spans in the prepass's single existing scan (no extra walk) and shipped to workers via new `setReferencedRepmaps` / `setInstantiatedTypeIds` / `setMaterialLayerIndex` setters, exactly like the entity index. Byte-identical: `MaterialLayerIndex::from_spans` feeds the identical spans through the shared insert step (order-sensitive Sliceable rule preserved) and the id-sets are membership-only; proven by a `from_content == from_spans == from_flat(from_spans.to_flat())` test and the mesh-determinism manifest (no re-pin). The lazy per-worker build remains as a fallback when the injected columns are absent (native + non-streaming paths unchanged). The per-triangle indexed-colour-map is deliberately NOT hoisted (its payload scales with triangle count, so shipping it would add bandwidth on the colour-mapped files it targets).

- Updated dependencies [[`aee7a41`](https://github.com/LTplus-AG/ifc-lite/commit/aee7a41f2aff94c60bfe3db40a2fe2ead4ca5cff), [`4c179e0`](https://github.com/LTplus-AG/ifc-lite/commit/4c179e0706168efee5232c9a5e013826757a4345), [`84dfd17`](https://github.com/LTplus-AG/ifc-lite/commit/84dfd17a6d3eaeb62a78bdac97a88479a47503e7)]:
  - @ifc-lite/wasm@3.0.8

## 3.1.0

### Minor Changes

- [#1564](https://github.com/LTplus-AG/ifc-lite/pull/1564) [`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd) Thanks [@louistrue](https://github.com/louistrue)! - `diagnose-geometry` gains `--product <expressId|GlobalId>` and `--type <IfcType>` flags to narrow the worst-failing-hosts detail list to a single product or IFC type. Worst-failing hosts now also report a world-space bounding box and final triangle count when a void cut captured them, surfaced in both `--json` and the human-readable report.

  Fixed `--quiet`/`--verbose` on `diagnose-geometry`: its status line ("Wrote diagnostics to...") now routes through the leveled logger like every other command, so `--quiet` actually silences it instead of always printing to stdout via a raw `console.log`. The JSON/report payload itself is unaffected by verbosity, same as every other command.

- [#1563](https://github.com/LTplus-AG/ifc-lite/pull/1563) [`b157b48`](https://github.com/LTplus-AG/ifc-lite/commit/b157b4841bfa795f8a937a9be20c21b645757fbe) Thanks [@louistrue](https://github.com/louistrue)! - `GeometryProcessor` now implements `[Symbol.dispose]()`, so `using processor = new GeometryProcessor(...)` frees the underlying WASM `IfcAPI` handle deterministically at scope exit. `dispose()` is no longer a no-op: it delegates to the same cleanup (`IfcLiteBridge.dispose()` -> `IfcAPI.free()`), fixing a real per-processor WASM handle leak on every one-shot export path (CSV/GLB/KMZ) that already called `dispose()` in a `finally` block expecting it to release the handle. Both paths are idempotent -- calling `dispose()` more than once, or combining an explicit call with the `using` scope exit, never double-frees the wasm-bindgen pointer.

### Patch Changes

- [#1562](https://github.com/LTplus-AG/ifc-lite/pull/1562) [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db) Thanks [@louistrue](https://github.com/louistrue)! - Weld per-face-duplicated faceted-brep vertices at the mesh SOURCE instead of per export. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicates every shared corner once per incident face (~3-6x). That collapse now happens once, at the single per-element mesh funnel (`build_mesh_data` in `produce_element_meshes`), so every element -- render, GLB/OBJ export, and analysis -- arrives welded in its `MeshData`, and the previously separate per-export welds (from-bytes `to_yup` and the viewer's from-meshes GLB path) are removed as redundant. The weld keys on the exact position plus a quantized normal, so creases (a cube corner shared by three faces with distinct normals) stay split and flat/crease shading is preserved; world triangles, winding, and the world AABB are unchanged. It is deterministic and byte-identical cross-arch (native == wasm32, positions and topology identical, only the documented libm-trig normals differ), and closes the volume/watertightness gap for non-voided faceted breps on the render path (voided elements already welded via the coplanar-facet pass). The mesh-output determinism manifests are re-pinned for the one affected battery element (the round column [#500](https://github.com/LTplus-AG/ifc-lite/issues/500), an extruded circular profile: 216 -> 144 vertices, triangle count unchanged).

- Updated dependencies [[`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db)]:
  - @ifc-lite/wasm@3.0.4

## 3.0.3

### Patch Changes

- [#1553](https://github.com/LTplus-AG/ifc-lite/pull/1553) [`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d) Thanks [@louistrue](https://github.com/louistrue)! - Shrink GLB exports by welding per-face-duplicated vertices. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicated every shared corner once per incident face (~3-6x) -- the direct cause of the ~8x-larger GLBs seen on structural (faceted-brep-heavy) models versus reference extractors. Exports now collapse vertices that share an identical position and coinciding normal at the single glTF write funnel, then remap indices. World triangles, the world AABB, and flat/crease shading are preserved exactly (creases keep distinct normals and stay split); the weld is deterministic and cross-arch, applies to every GLB path (in-memory, streaming, bounded, and the viewer's from-meshes export), and leaves `process_geometry` output and the mesh-output determinism manifests untouched.

- Updated dependencies [[`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d)]:
  - @ifc-lite/wasm@3.0.3

## 3.0.2

### Patch Changes

- [#1541](https://github.com/LTplus-AG/ifc-lite/pull/1541) [`e8997ea`](https://github.com/LTplus-AG/ifc-lite/commit/e8997ea79a473c443e524151fea4ad9470a4f42d) Thanks [@louistrue](https://github.com/louistrue)! - Fix shredded geometry in georeferenced IFC4.3 infrastructure models (e.g. Quadri/Trimble road exports). RTC-offset detection sampled a bogus `(0,0,0)` world position for origin-placed, curve-only entities such as `IfcAlignmentSegment` (their only representation is an axis curve, so no body vertex could be read). Those spurious origin votes outnumbered the handful of large-coordinate solids and dragged the detected re-basing offset to zero, so vertices at national-grid magnitudes (~166 km) were cast to f32 with ~16 mm quantization and small features (signals, kerbs) rendered mangled. Curve/axis-only elements now abstain from the RTC sample when they have no meshable body representation, letting the real solids anchor the offset; body elements at the origin still cast their "no shift" vote. Fixes [#1526](https://github.com/LTplus-AG/ifc-lite/issues/1526).

- Updated dependencies [[`e8997ea`](https://github.com/LTplus-AG/ifc-lite/commit/e8997ea79a473c443e524151fea4ad9470a4f42d)]:
  - @ifc-lite/wasm@3.0.2

## 3.0.1

### Patch Changes

- [#1531](https://github.com/LTplus-AG/ifc-lite/pull/1531) [`307e56f`](https://github.com/LTplus-AG/ifc-lite/commit/307e56f71ec869e648c15075ce0144235e231ec6) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` solids. Round HVAC duct elbows — a circular profile swept along a trimmed circular-arc directrix, how Revit exports IFC4.3 duct bends — had no geometry processor registered and were silently dropped from the model. They now mesh as swept tubes (a rotation-minimising frame carries the section along the directrix, exact for the circular cross-sections these fittings use). Fixes [#1485](https://github.com/LTplus-AG/ifc-lite/issues/1485).

- Updated dependencies [[`307e56f`](https://github.com/LTplus-AG/ifc-lite/commit/307e56f71ec869e648c15075ce0144235e231ec6)]:
  - @ifc-lite/wasm@3.0.1

## 3.0.0

### Major Changes

- [#1491](https://github.com/LTplus-AG/ifc-lite/pull/1491) [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53) Thanks [@louistrue](https://github.com/louistrue)! - feat(export): large-model GLB reliability - bounded memory, fail-closed, byte returns

  Three related hardening changes on the export surface:

  - **Bounded-memory GLB.** Inputs at or above 64 MB (native override
    `IFC_LITE_GLB_STREAM_THRESHOLD_MB`, `0` disables) are exported through a
    two-pass streaming assembler: pass 1 records per-mesh metadata only, pass 2
    re-streams and bakes vertex bytes directly into an exactly-preallocated GLB.
    Peak memory is the final artifact plus one mesh batch instead of the whole
    model's meshes plus multiple full-buffer copies - this fixes the wasm
    `RuntimeError: unreachable` / OOM on large in-browser exports. Models without
    instanceable groups produce byte-identical output; instanced models keep
    identical world geometry (rep-identity instancing is skipped above the
    threshold, content-hash dedup is kept).

  - **Fail-closed empty GLB at the boundary.** `exportGlb` now throws a typed
    `Error` whose message starts with `NO_RENDER_GEOMETRY` when the visible mesh
    set is empty, instead of returning a structurally valid but empty GLB.
    `@ifc-lite/geometry` exports `NO_RENDER_GEOMETRY` and
    `isNoRenderGeometryError(err)` to match it; the CLI and MCP map it to their
    existing tailored messages.

  - **BREAKING: sibling exporters return bytes.** `exportObj`, `exportCsv`,
    `exportJson`, `exportJsonld`, `exportIfcx`, `exportStep`, `exportMerged` and
    `exportHbjson` (wasm boundary, `IfcLiteBridge`, and `GeometryProcessor`) now
    return `Uint8Array` (UTF-8) instead of `string`, so output is no longer capped
    by the V8 max-string ceiling (~512 MB) - the same escape GLB already had.
    Decode with `TextDecoder` where a string is genuinely needed; file writers
    should write the bytes directly.

### Minor Changes

- [#1486](https://github.com/LTplus-AG/ifc-lite/pull/1486) [`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(renderer): expose per-element local (object-space) bounding box + placement transform

  Recovering an element's TRUE oriented dimensions (length/width/height for a
  rotated/tilted member) previously required an expensive client-side vertex
  scan + PCA, since `Scene.getEntityBoundingBox` only returns a world-space
  (axis-aligned-to-world) AABB. The geometry pipeline already resolves each
  element's placement and briefly holds its pre-placement, object-space extent —
  this surfaces both instead of discarding them (issue [#1474](https://github.com/LTplus-AG/ifc-lite/issues/1474)):

  - `Scene.getEntityLocalBounds(expressId)` — the element's local (pre-placement)
    AABB, O(1) lookup. Unions across a multi-piece entity's mesh pieces (material
    layers, CSG parts) — all pieces of one element share a local frame, so no
    reconciliation is needed. For a GPU-instanced entity, returns the shared
    template's local box.
  - `Scene.getEntityTransform(expressId)` — the resolved `IfcLocalPlacement`
    chain, row-major 4×4, Y-up metres. For an instanced entity, returns the
    specific occurrence's transform.
  - `MeshData` gains `localBounds`/`localToWorld` (optional, session-only — not
    persisted to the disk/IndexedDB geometry cache, recomputed fresh each load
    like GPU-instancing metadata).

  Both return `null` for a container/assembly with no mesh (e.g.
  `IfcElementAssembly`) or when not captured (older cached geometry). Consumers
  can pair the two to reconstruct an oriented bounding box, or use it as a
  fallback when `Qto_*` `Length`/`Width`/`Height` quantities are absent.

- [#1493](https://github.com/LTplus-AG/ifc-lite/pull/1493) [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079) Thanks [@louistrue](https://github.com/louistrue)! - Flip the PARAMETRIC rectangular-opening fast path (`IFC_LITE_RECT_PARAM`) to
  DEFAULT ON. The path subtracts rectangular openings as exact parametric boxes
  in the host wall's own placement frame (rotated walls included), producing a
  watertight, analytically exact cut and deferring any non-clean case (non-rect
  host or opening, frame mismatch, mesh/parametric disagreement, overlap,
  engulfing redundant void) to the exact kernel unchanged.

  Corpus-validated before the flip with a new A/B harness
  (`rust/geometry/tests/rect_param_validate.rs`, run over AC20-FZK-Haus,
  dental_clinic, advanced_model, ISSUE_068 and ISSUE_129): every element where
  the path does not fire is byte-identical ON vs OFF (24,345 of 24,744 jobs;
  the rest fired), and every fired host (399 across the corpus) is watertight
  and matches the analytic box-minus-boxes ground truth within 0.5%. On firing
  hosts the output is MORE correct than the exact kernel on engulfing-opening
  walls (the kernel's documented 9-34% over-cut), so fired geometry is not
  byte-equal to the old kernel output by design.

  `IFC_LITE_RECT_PARAM=0` (native) and `setRectParamFastPath(false)` (wasm)
  remain as opt-out escape hatches for the parametric path alone, and
  `IFC_LITE_RECT_FAST=0` stays the global rect-fast kill switch: it disables the
  legacy AND the parametric path, so that single flag still forces every
  rectangular opening through the exact kernel (parity debugging / bisection).
  wasm reads no env, so both targets default ON in lockstep and the native==wasm
  byte contract is preserved.

### Patch Changes

- [#1492](https://github.com/LTplus-AG/ifc-lite/pull/1492) [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489) Thanks [@louistrue](https://github.com/louistrue)! - Enforce and harden mesh-output determinism (pinned cross-target manifest).

  `consolidate_coplanar` emitted CSG-cut meshes in FxHashMap plane-bucket
  iteration order, which differs between 64-bit native and 32-bit wasm32
  (FxHasher mixes usize-wide chunks): the same cut produced the same triangles
  in a different order per target. The buckets are now a BTreeMap, making
  every cut mesh byte-identical native == wasm32 (order-only change; the
  triangle set is untouched).

  The prepass flat wire arrays (`flat_voids`, `flat_material_colors`,
  `flat_styles_rgba8`) are now emitted sorted by id (u32 ascending) - an
  explicit wire-order contract instead of an implicit hash-order artifact.
  Consumers rebuild maps from these arrays, so behaviour is unchanged.

  A new mesh-output determinism manifest
  (`rust/processing/tests/manifests/mesh_determinism.json` + wasm32 pair) pins
  the full pipeline's emitted bytes at Medium tessellation across x86_64,
  arm64 and wasm32, wired into the determinism CI workflow. Contract:
  `docs/architecture/mesh-determinism.md`.

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`66f31ac`](https://github.com/LTplus-AG/ifc-lite/commit/66f31acb761209f7cf78e83ef01c02a1ec3dc13a), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`6a515ba`](https://github.com/LTplus-AG/ifc-lite/commit/6a515ba31bbe31bb6f018f7476cc9616e4691448), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/wasm@3.0.0
  - @ifc-lite/data@2.3.0

## 2.13.1

### Patch Changes

- 1b148c1: Fix walls being sliced flat at a height (gable/roof top removed, windows left
  floating) after #1440. The malformed-void-cutter detector (`opening_obb_if_malformed`)
  flagged ANY cutter with a vertex >4 m beyond its near vertex cluster as "garbage".
  A legitimate roof/gable cut — a watertight prism authored to reach far up (e.g.
  ~900 m) to clip a wall down to the roofline — trips that test on its structural
  top vertices, so the real cut was skipped and replaced by a horizontal slab,
  slicing every roof-capped wall flat.

  Gate the detector on a closed-manifold check: a cutter that welds (by position)
  to a closed 2-manifold is a VALID SOLID and is never reshaped, so roof/gable
  prisms and clean opening boxes are spared. Only genuinely broken cutters
  (self-intersecting / fin-laden tessellated voids, which leave boundary or
  non-manifold edges) still get the #1440 repair. The spike/flap regression
  (`multi_body_void_spike`) and the full geometry suite stay green; output matches
  the pre-#1440 (correct) result byte-for-byte on the reported model.

## 2.13.0

### Minor Changes

- 24e1648: Make the Rust-backed exporters reliable on large and degenerate inputs.

  Remove the ~512 MB input cap on GLB/glTF (and the sibling OBJ, CSV, JSON, JSON-LD,
  STEP, IFCX, HBJSON exporters). They decoded the entire input IFC byte buffer into a
  single JS string via `safeUtf8Decode` before crossing into WASM, where the binding
  immediately turned it back into bytes (`content.as_bytes()`). For an input over V8's
  `0x1fffffe8` (~512 MB) string ceiling that decode threw "Cannot create a string longer
  than 0x1fffffe8 characters", so files in the 0.5 GB+ range failed before any geometry
  ran. The boundary now passes the raw `Uint8Array`/`&[u8]` straight through (matching the
  existing `exportMerged` path), which removes the cap, drops a redundant full-buffer copy
  and a UTF-8 re-encode, and is byte-faithful for non-UTF-8 input.

  Scope: this lifts the cap on the INPUT side for all exporters. GLB returns a
  `Uint8Array`, so its output also escapes the V8 ceiling; the string-returning
  exporters (OBJ/CSV/JSON/JSON-LD/STEP/IFCX/HBJSON) still cap their serialized OUTPUT
  at the same ~512 MB string limit. In-browser, the wasm32 linear-memory heap (not the
  string cap) is the practical ceiling for the very largest models.

  Fail loud on an empty GLB export. A malformed-but-parseable model (or a filter whose
  matched entities carry no triangulated geometry) produced a structurally valid GLB with
  zero meshes, which the CLI and MCP tools wrote to disk and reported as success. Both now
  reject a zero-mesh GLB with a clear error (new `countGlbMeshes` helper in
  `@ifc-lite/export`).

  Guard the GLB assembler against the glTF 32-bit buffer limit. The assembler cast every
  buffer offset and byteLength `as u32`; past 4 GiB those casts silently wrapped (release
  builds disable overflow checks) and emitted a corrupt GLB. It now sums the binary buffer
  length in `usize` and asserts the 4 GiB ceiling with a clear message instead of wrapping.

- 7c45192: Instance repeated geometry in GLB/glTF export (50-85% smaller on repetitive models).

  The from-bytes GLB assembler baked every element occurrence in full, so a model with
  hundreds of identical windows, doors, or steel parts (one IFC `RepresentationMap`
  referenced by many `IfcMappedItem`s) emitted that geometry hundreds of times. The
  exporter now reuses the same representation-identity collation the GPU/native
  instancing path uses: each repeated shape is emitted ONCE and every occurrence is
  placed with a glTF node matrix carrying its world pose.

  Each occurrence's node matrix is recomputed in f64 from the per-occurrence world
  placement, the model RTC / site-local offset the baker subtracted, and the Z-up to Y-up
  basis change, then folded against the model-wide scene centre before the single f32
  downcast. Doing the relative transform in the post-RTC baked frame (not the placement's
  pre-RTC frame) is what keeps a ROTATED occurrence correct under a non-zero site/georef
  offset — otherwise it is mis-translated by `(R - I) * rtc`, kilometres at national-grid
  coordinates. The f64 composition keeps the absolute-magnitude terms cancelling to a
  model-relative, f32-precise translation even at national-grid scale.

  Only exact-bit groups are instanced (the template's local geometry IS each occurrence's),
  so the exported per-occurrence geometry is byte-faithful; rigid-tier and any
  singular-placement groups fall back to the flat path. Two round-trip tests reconstruct
  every instanced occurrence's world geometry from `root.translation * node.matrix *
template_local` and match the baked geometry to under a millimetre — one on a real model,
  one synthetic with a rotated instance at national-grid coordinates.

  Non-instanced occurrences keep the existing self-contained `world - scene_center` vertex
  bake (no node transform), so a consumer that ignores node transforms still sees them
  correctly placed. The flat remainder is additionally content-hash deduped (byte-identical
  baked meshes share one mesh placed by a node translation), so the output never regresses
  below the prior per-occurrence baseline on models without representation-level repeats.

  Measured GLB size: C20-Institute 4.0 -> 1.3 MB (-68%), AC20-Smiley 13.0 -> 2.4 MB (-82%),
  schependomlaan 15.5 -> 7.6 MB (-51%); models with no repeats are unchanged. Output is
  byte-deterministic. The viewer's from-meshes GLB path is unaffected (it carries no
  instancing side-channel and falls back to the flat content-hash dedup).

- 4f76955: Decouple the small-cut skip (#1286) from the tessellation tier and use it for the
  viewer's on-screen load.

  `GeometryProcessor` gains a `skipSmallCuts` option (and the WASM `IfcAPI` a
  `setSkipSmallCuts` binding) that drops tiny `IfcBooleanResult` detail cuts (steel
  copes/notches) WITHOUT lowering the tessellation tier, so curved geometry keeps
  full density while the dominant boolean-heavy load cost is skipped. The viewer
  enables it for the streaming display load (boolean-heavy steel models reach
  Manifold-class first paint); exporters and drawings leave it off, so their
  geometry keeps every cut. Default off everywhere else, so all other output stays
  byte-identical.

- 909c1b0: Add a typed `GeometryDiagnostics` contract for CSG / opening diagnostics.

  The WASM batch path already computed a rich CSG / opening diagnostic summary
  (opening classification, per-reason failure breakdown, per-host detail, silent
  rectangular no-op detection, rect_fast fast-path engagement) and then discarded it,
  logging only to the browser console. A package consumer could not subscribe to it
  without scraping console output.

  This surfaces it as a typed, serializable contract:

  - `rust/geometry` exposes a `GeometryDiagnostics` struct and a wasm-free
    `aggregate_diagnostics` built from the drained router data, so the same shape is
    producible on the WASM and native paths from a single drain.
  - The WASM `MeshCollection` exposes the per-batch `diagnostics` as a JS object
    (replacing the earlier two scalar getters).
  - `@ifc-lite/geometry` exports the `GeometryDiagnostics` type and
    `mergeGeometryDiagnostics`, and surfaces a per-load `diagnostics` object on the
    streaming `complete` event: the geometry worker merges per-batch diagnostics
    across batches and the parallel loader merges across workers, logging one
    aggregate console summary.
  - The viewer reads `event.diagnostics` and logs a concise summary when CSG failures
    or silent no-ops occur; the full typed object rides the streaming event for a UI
    or telemetry consumer to subscribe to.
  - Native parity: the `rust/processing` geometry pass drains opening classification +
    per-host diagnostics from each per-element router and aggregates them through the
    same `aggregate_diagnostics`, attaching the full contract to
    `ProcessingStats.geometry_diagnostics` (the WASM bundle and the server emit it). The
    native streaming bridge forwards it onto the viewer `complete` event, so the
    native-only deployed viewer surfaces the same diagnostics as the WASM path, and
    `@ifc-lite/server-client` types it on the stats response.
  - CLI / SDK surface: a new wasm `diagnoseGeometry(bytes)` binding runs the same
    `process_geometry` pass and returns only its `GeometryDiagnostics`, exposed as
    `GeometryProcessor.diagnoseGeometry` and an `ifc-lite diagnose-geometry <file.ifc>`
    command (human-readable report, or `--json` for the raw contract).

  `totalCsgFailures` and the classification counts are exact; `productsWithFailures`,
  `hostsWithOpenings` and `silentNoOps` are batch-summed upper bounds.

### Patch Changes

- e6bd2dd: Cap the number of void cutters packed into a single CSG arrangement, fixing a
  geometry-stream stall on models with elements that carry many openings.

  `subtract_mesh_many` previously subtracted every disjoint cutter of a host in ONE
  N-ary conforming arrangement. That arrangement's cost is super-linear in the
  cutters packed into it, so an element with ~90 openings cost ~12 s in a single
  arrangement (vs ~0.4 s chunked, 30x). On WASM that single element alone exceeded
  the 40 s geometry-stream watchdog: an 86 MB model that loaded in ~15 s natively
  stalled and failed to load in the browser. Because the per-element escalation
  budget bounds escalations, not the base arrangement size, it did not catch this.

  Void cutters here are order-free (set difference: `host − {all} ≡ host − {chunk₁}
− {chunk₂} − …`), so the cutters are now processed in chunks of 16, bounding the
  per-arrangement cost so no single element can stall the stream. It is
  solid-equivalent (the batch path's contract is volume parity + watertightness,
  not byte-identical tessellation; the existing `subtract_many_*_matches_sequential`
  equivalence tests and a new 20-cutter chunked-equivalence test all pass, and the
  full geometry suite is unchanged). For hosts with <= 16 cutters this is exactly
  the prior single arrangement. Verified end to end: the previously-stalling model
  now loads completely and renders correctly.

  Bumps the geometry cache `FORMAT_VERSION` (10 → 11). For a host with > 16 void
  cutters the chunked cut is solid-equivalent but not byte-identical (and on
  pre-fix builds those hosts often fell back to an AABB box), so the mesh hash
  changes. The bump invalidates pre-fix caches so restored models re-mesh with the
  correct tessellation, and the compare/diff feature does not flag those hosts from
  a stale-cache hash mismatch.

- f9f0784: Fix GLB export collapse on georeferenced models with rotated instanced occurrences.

  The GPU-instancing collator built each occurrence's relative transform as
  `rel = m_k · m_ref⁻¹` on the **pre-RTC** (absolute, georeferenced-magnitude)
  placements stored in `InstanceMeta.transform`, while the baked template `origin`
  is **post-RTC** (small). For an occurrence rotated relative to its template,
  `rel.translation = T_k − R_rel·T_ref` — and when the rotation flips an axis the
  two ~1e6 m terms _add_ instead of cancel, reaching **2× the georeference**. The
  renderer then applies that to the small template origin, so those occurrences fly
  out to twice the site offset. On a georeferenced model (e.g. EPSG:4326 rebar) this
  dragged the GLB exporter's scene-center to ~6e6 m and re-snapped every f32 vertex
  to a ~0.5 m grid, collapsing the whole model on export / re-import.

  `collate_refs` now takes the applied RTC and reduces both composed transforms to
  the post-RTC frame before forming the relative transform, so the offset cancels
  exactly regardless of rotation and the relative translation stays at building
  scale (consistent with the small template origin the renderer applies it to). The
  `processGeometryBatchInstanced` shard path passes the real RTC; the from-bytes
  glTF exporter passes `[0,0,0]` because it already conjugates by RTC per occurrence
  downstream. Non-georeferenced models (RTC `[0,0,0]`) are unchanged.

  Verified end to end: instanced occurrences for a georeferenced model now stay at
  building scale (was ~1.2e7 m), the viewer GLB export is precise (±9 m, was ±6e6 m
  collapsed), and the export → re-import round-trip is geometrically intact.

- 6eb46f1: Right-size the geometry worker pool: narrow the small-file fast path from 8-64 MB
  to <= 24 MB.

  A 10-core browser worker-count sweep found the 8-64 MB `cores - 2` band (#1258)
  over-provisioned workers for decode- and heavy-tail-bound models in the 24-64 MB
  range. Because each worker is a separate WASM instance that re-decodes the file
  into its own heap and rebuilds the entity index, 8 workers ran 20-30% SLOWER than
  4 at up to ~5x the peak WASM memory (e.g. ~882 MB vs ~161 MB on a 54 MB model).
  Measured improvements at the new auto-selected count: a 34 MB heavy-tail model
  7.2s -> 5.7s (-21%), a 54 MB decode-bound model 14.4s -> 11.7s (-19%) at roughly
  half the peak memory. Genuinely small compute-bound steel (a 20 MB model with
  ~26k boolean jobs) still benefits from `cores - 2` (17.0s vs 22.9s at 4 workers),
  so the fast path is kept for <= 24 MB where the per-worker re-decode/memory cost
  is low; > 24 MB now falls through to the existing per-core bandwidth cap (4 on a
  10-core host). The > 512 MB bandwidth caps and the memory-budget cap are
  unchanged. A fully workload-aware count (using the real prepass job/CSG density
  instead of the file-size proxy) is a follow-up.

- 3f25a72: Fix two rendering defects from malformed self-intersecting tessellated void
  cutters (window/door openings authored as `IfcPolygonalFaceSet` whose point list
  carries garbage vertices metres from the real opening, plus a sibling multi-body
  extruded cutter). The exact mesh-arrangement kernel mishandles such cutters two
  ways, both fixed without touching the cut path:

  - A far-flung "fin" triangle leaked into the host output as a multi-metre spike
    poking out of the wall, surfacing only under the multi-cutter arrangement (so
    it slipped past the per-cutter admission guards). A boolean subtract can only
    REMOVE material, so the result is contained in the host's pre-cut AABB; any
    output triangle reaching beyond it is provably an artifact and is now dropped
    (`Mesh::clip_triangles_to_aabb`, which also compacts the orphaned vertices so
    bounds/picking/clash/export stay correct).

  - The same cutters made the kernel UNDER-cut, leaving a wall flap bridging the
    opening on the wall face. For each cutter detected as malformed (intrinsic
    vertex clustering, since a fin running along a long wall stays inside its
    AABB), the real opening box is recovered and wall triangles overlapping its
    cross-section are dropped (`clip_opening_flaps`), sparing the reveal/jamb
    faces on the boundary.

  Both passes are gated to provably-broken cutters and are a no-op on clean
  openings, so well-formed models are byte-identical.

- Updated dependencies [24e1648]
- Updated dependencies [f9f0784]
- Updated dependencies [7c45192]
- Updated dependencies [4f76955]
- Updated dependencies [909c1b0]
  - @ifc-lite/wasm@2.14.0

## 2.12.0

### Minor Changes

- [#1409](https://github.com/LTplus-AG/ifc-lite/pull/1409) [`76b6a4f`](https://github.com/LTplus-AG/ifc-lite/commit/76b6a4fd1c6f3710127e402c11636917a338ce38) Thanks [@louistrue](https://github.com/louistrue)! - Fix measure-snap missing all-but-one occurrence of GPU-instanced geometry ([#1405](https://github.com/LTplus-AG/ifc-lite/issues/1405)). `Scene.getInstancedMeshDataPieces` materializes one `MeshData` per instanced occurrence, all stamped with the same `expressId` but holding distinct world-space positions. `SnapDetector` cached the deduped vertices/edges/valence keyed on `expressId` alone, so the first occurrence's geometry was served for every later one (whose true world positions are elsewhere) and snap fell back to a free-point face hit — vertex/edge snapping lit up on only a single instance while raycast (which is cache-free) kept working on all of them. Materialized occurrences now carry a stable per-occurrence `occurrenceKey` (new optional field on `MeshData`), and the snap geometry cache keys on `occurrenceKey ?? expressId`, so snap works on every occurrence and the cache no longer collides instanced pieces with a flat mesh of the same `expressId`.

### Patch Changes

- Updated dependencies [[`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4)]:
  - @ifc-lite/wasm@2.13.4

## 2.11.0

### Minor Changes

- [#1382](https://github.com/LTplus-AG/ifc-lite/pull/1382) [`f1d6720`](https://github.com/LTplus-AG/ifc-lite/commit/f1d672054e4afa246b851d25fffc91604f9f0507) Thanks [@louistrue](https://github.com/louistrue)! - Detect and broadcast the "stale deployment" WASM-asset failure so hosts can recover from version skew. When a production deploy rotates the content-hashed `ifc-lite_bg-<hash>.wasm` under a still-open tab, the lazy fetch 404s (served as `text/plain`) and `WebAssembly.instantiateStreaming` throws `Response has unsupported MIME type 'text/plain' … expected 'application/wasm'` — the engine never initializes ([#1363](https://github.com/LTplus-AG/ifc-lite/issues/1363)). A same-URL retry can't recover a rotated asset, so the geometry engine now classifies this case (`isWasmAssetUnavailableError`) and dispatches a `WASM_ASSET_UNAVAILABLE_EVENT` on `globalThis` at its init choke points (the main-thread `GeometryProcessor.init` and the worker-pool error handlers). The library never reloads the page itself; an opted-in host (the viewer) listens and reloads once onto the current deployment.

### Patch Changes

- [#1385](https://github.com/LTplus-AG/ifc-lite/pull/1385) [`da89f45`](https://github.com/LTplus-AG/ifc-lite/commit/da89f45e47aa1ba96f83bc0abb04310cef2260ef) Thanks [@louistrue](https://github.com/louistrue)! - Fix wall openings rendering filled when a single `IfcOpeningElement` carries a row of separate void bodies ([#1367](https://github.com/LTplus-AG/ifc-lite/issues/1367)). The void router merged every body of such a high-vertex opening into one cutter and subtracted them in a single arrangement, which left diagonal "bridge" triangles spanning some of the holes. An opening is now split into one cutter per body when its bodies form 2 or more disjoint spatial clusters, so each window is cut on its own. Bodies that touch or overlap (one void split into adjacent parts, e.g. inner/outer wall-leaf halves of a window) still subtract merged, so the gable-wall watertightness path is unchanged.

## 2.10.1

### Patch Changes

- [#1340](https://github.com/LTplus-AG/ifc-lite/pull/1340) [`0b73ebb`](https://github.com/LTplus-AG/ifc-lite/commit/0b73ebb785d378651e063ace128ad097991ccfb6) Thanks [@louistrue](https://github.com/louistrue)! - Fix two void-cut over-cuts on walls with direction-less (e.g. FreeCAD/brep) openings ([#1337](https://github.com/LTplus-AG/ifc-lite/issues/1337)):

  - Two rectangular openings on perpendicular walls whose world AABBs cross at a building corner were merged into one phantom bounding box and punched a hole through both walls. The opening merge now fires only when the two boxes coincide on at least two axes (so `bbox(A,B) == A ∪ B`, no phantom volume), which still collapses the aligned/tiled openings the merge exists to optimize.
  - A deep box opening (cutter deeper than the wall is thick) had its through-host penetration axis guessed as its thinnest AABB axis, which for such cutters is in-plane rather than through-wall. The cap-flush extension then ran along the wrong axis and latched onto a neighbouring void's reveal facet, growing the hole ~0.3 m on later-cut openings. The penetration axis is now inferred from the axis along which the opening pierces past the host, falling back to thinnest only for genuinely flush cutters.

- Updated dependencies [[`c7c58c0`](https://github.com/LTplus-AG/ifc-lite/commit/c7c58c09e40fe40be5cc14cadf95beac18130ea5), [`18187fa`](https://github.com/LTplus-AG/ifc-lite/commit/18187facd6fa6fec15a23ef5e3263353730c5d8b)]:
  - @ifc-lite/wasm@2.13.2

## 2.10.0

### Minor Changes

- [#1322](https://github.com/LTplus-AG/ifc-lite/pull/1322) [`9544b4d`](https://github.com/LTplus-AG/ifc-lite/commit/9544b4d4c2b3502994d59f4af13cfb1661e87044) Thanks [@Blogbotana](https://github.com/Blogbotana)! - GLB export: add a `lit` option (default `true`) so exported models render with
  standard PBR lighting in external viewers instead of flat `KHR_materials_unlit`.
  `GeometryProcessor.exportGlb(.., lit?)` and `exportGlbFromMeshes(meshes, includeMetadata?, lit?)`
  now emit lit materials by default; pass `lit: false` for the previous flat,
  apparent-colour look. Normals were always written — only the unlit material
  extension suppressed shading. ([#1321](https://github.com/LTplus-AG/ifc-lite/issues/1321))

### Patch Changes

- Updated dependencies [[`9544b4d`](https://github.com/LTplus-AG/ifc-lite/commit/9544b4d4c2b3502994d59f4af13cfb1661e87044)]:
  - @ifc-lite/wasm@2.13.0

## 2.9.2

### Patch Changes

- [#1292](https://github.com/LTplus-AG/ifc-lite/pull/1292) [`84c9f6e`](https://github.com/LTplus-AG/ifc-lite/commit/84c9f6e09eba2747b37da8f74aa7de23cb9f96d3) Thanks [@louistrue](https://github.com/louistrue)! - Fix GPU instancing dropping repeated geometry ("missing objects" under [#1238](https://github.com/LTplus-AG/ifc-lite/issues/1238)).

  The sub-mesh placement path (`apply_submesh_placement`) — taken by every
  multi-item element, which is all Tekla-style steel (beams, plates, assemblies)
  — baked the element's world placement into the vertices but never recorded it
  into `instance_meta.transform`, leaving the IDENTITY placeholder. The single-mesh
  path (`apply_placement`) already records it; the sub-mesh path did not. So
  `collate_refs` computed `rel_k = m_k · m_ref⁻¹ = identity` for every occurrence
  of a template and they all stacked on the first one, leaving every other position
  empty. The flat (non-instanced) path was always correct, and content-dedup made
  it look like ~half the model was gone. Now each sub-mesh records the scaled
  per-element placement before baking, mirroring the single-mesh path.

- Updated dependencies [[`df607ef`](https://github.com/LTplus-AG/ifc-lite/commit/df607effd3a4cf2e0fb2898e14cb385df6d8e8d0)]:
  - @ifc-lite/wasm@2.11.1

## 2.9.1

### Patch Changes

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - GPU-instancing review follow-ups: reject truncated instanced-shard cache payloads
  and instances referencing missing templates; carry geometry-diff hashes for
  instanced-only entities so model compare still detects their changes; fix the
  raycast BVH to rebuild on a same-count-different-members instanced set and the
  instanced-piece dedup key collision; tombstone instanced-only entities on
  delete/split; wire instanced occurrences into the CPU enumeration / raycast
  paths; reset instancing metadata in Mesh::clear; guard verify_recomposition
  against vertex-count mismatches; validate the transparent-instanced pipeline via
  a GPU error scope.

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - Add a decoder for the instanced ("IFNS") geometry shard format
  (`decodeInstancedShard`, `isInstancedShard`). It mirrors the Rust
  `encode_instanced`/`decode_instanced` codec and carries each unique template
  geometry once plus a per-occurrence instance row (transform + entity id +
  colour), so a future renderer path can upload a template once and GPU-instance
  its occurrences. Additive and unused by the default path; verified against a
  Rust-produced fixture (cross-language round-trip + expand-to-flat).

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - Render genuinely-repeated opaque geometry via GPU instancing. The geometry worker
  now produces each batch once via `processGeometryBatchPartitioned`, which routes
  occurrences by per-batch repetition: a geometry whose `rep_identity` occurs at
  least `INSTANCE_MIN_OCCURRENCES` (8) times in the batch collapses to one template

  - per-occurrence transforms in a GPU-instancing shard; everything else
    (singletons, low-count, non-instanceable, plus all transparent / textured /
    type-template geometry) goes to the flat `MeshCollection` and is consolidated +
    frustum-culled exactly as before. This keeps the instancing upload/memory win for
    truly-repeated geometry (mullions, fasteners, identical parts) while keeping
    unique geometry on the cheap consolidated draw path — instancing every singleton
    as a 1-instance template would issue one draw call per mesh and tank orbit
    framerate. The shard is posted as `instancedShards`, decoded, and GPU-instanced;
    picking, selection highlight, and colour overlays (lens / IDS / compare / 4D) all
    operate per-instance, so the instanced path is at feature parity with the flat
    path. The streamed mesh total counts both routes. Falls back to the flat-only path
    when the loaded wasm predates the partitioned export.

- [#1259](https://github.com/LTplus-AG/ifc-lite/pull/1259) [`b125ae6`](https://github.com/LTplus-AG/ifc-lite/commit/b125ae60f0a7227ea42dfb0f95230e29c7f645ff) Thanks [@louistrue](https://github.com/louistrue)! - Fix oversized, fragmented openings cut from walls rotated in plan ([#1167](https://github.com/LTplus-AG/ifc-lite/issues/1167), "weird
  wall hole cutting").

  A vertical wall rotated in plan (a façade off the project grid, or a whole
  building rotated relative to the world axes) had its windows and doors cut
  wrong: the openings came out far larger than they should and the wall fragmented
  into rim slivers and cracks. On a real reporter model the worst wall lost 86% of
  its volume to five openings and came back with ~236 unpaired edges. Two causes,
  both from cutting a _tilted_ opening box in _world_ space:

  - The opening was routed onto the fast world-axis-aligned-AABB cut path whenever
    its extrusion direction sat within ~18° of a world axis (the
    `is_axis_aligned_direction` tolerance of 0.95). The AABB of a rotated box is
    strictly larger than the box — an oversized, grid-aligned hole.
  - Even via the exact mesh subtract, a tilted cut at large world coordinates
    (≈150 m, where f32 ≈ 15 µm) over-cuts and fragments.

  The tolerance is tightened to `cos(1°)`, and — the real fix — a plan-rotated
  wall is now cut in its own axis-aligned, origin-centred frame: the host and its
  openings are rotated into that frame (where they are world-axis-aligned and near
  the origin, so the exact subtract is clean and f32-precise), cut there (clean
  boxes take the watertight `rect_fast` path; brep/curved openings keep their
  mesh), then the result is rotated back. A rotated wall now cuts like a straight
  one — the right volume, watertight, no slivers — at any rotation angle. The path
  is tightly scoped to plan-rotated walls, so axis-aligned walls and
  roof/floor/sloped openings are untouched.

  Adds regression tests: `rotated_wall_opening_is_not_overcut` and
  `rotated_opening_cuts_clean_at_every_angle` (synthetic, 3–45°, clean and
  tessellated profiles), plus `rotated_wall_openings_not_overcut_or_fragmented`,
  pinned on a real `IfcWallStandardCase` isolated from the reporter's model (five
  openings, full placement chain) — 22.5 m³ over-cut + 236 unpaired edges before,
  ~13 m³ and watertight after.

- [#1258](https://github.com/LTplus-AG/ifc-lite/pull/1258) [`7f5e543`](https://github.com/LTplus-AG/ifc-lite/commit/7f5e543fee7b8f92109bf1b581120f3571f1e445) Thanks [@louistrue](https://github.com/louistrue)! - Give small, compute-bound IFC files more geometry workers on active-cooled
  (10+ core) machines. The per-core caps were tuned to a bandwidth ceiling
  measured on a >512 MB georef result, but small models (e.g. a 20 MB
  boolean-clipped steel file) are CPU-bound, not bandwidth-bound — the 3–4
  worker cap left most cores idle. Files ≤64 MB now scale to `cores-2` workers
  (memory budget and `?geomWorkers=N` override still apply).

## 2.9.0

### Minor Changes

- [#1242](https://github.com/LTplus-AG/ifc-lite/pull/1242) [`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722) Thanks [@louistrue](https://github.com/louistrue)! - Add Rust-backed domain-format exporters. The new `ifc-lite-export` crate is the
  source of truth for Wavefront OBJ, glTF/GLB, CSV, JSON and JSON-LD (plus a
  native-only ara3d BOS/Parquet path). They are exposed via wasm
  (`exportObj`/`exportGlb`/`exportCsv`/`exportJson`/`exportJsonld`) and
  reachable from TypeScript through `GeometryProcessor.export*` and
  `IfcLiteBridge.export*`. Geometry exporters fold per-mesh RTC origin correctly (glTF
  emits it as a node translation, keeping f32 vertex precision at georef scale).

  STEP export also supports schema conversion (`IFC2X3`/`IFC4`/`IFC4X3`/`IFC5` entity-type
  renames + attribute trimming) and a mutation bridge — `exportStep` takes a `mutations_json`
  payload (`MutablePropertyView` attribute edits + property-set synthesis: new
  `IfcPropertySingleValue`/`IfcPropertySet`/`IfcRelDefinesByProperties` entities). New Rust exporters:
  **IFC5/IFCX** (`exportIfcx` — USD-style node graph: spatial hierarchy + classes + known
  IFC5 properties) and **Merged** (`exportMerged` — combine several models into one STEP,
  id-offset + project unification).

  The CLI `export` command gains `--format obj|gltf|glb|jsonld|step|ifcx` (Rust-backed;
  `--type`/`--storey`/`--where`/`--limit` act as the isolation set — for `step` the forward
  `#`-reference closure is added so a filtered export never dangles a reference; `--schema`
  converts entity types). The MCP `export_glb` tool is unstubbed, `export_ifcx` is unstubbed,
  and a new `export_obj` tool is added (all honour an optional `type` filter).

  Also makes the wasm geometry engine usable under Node: `IfcLiteBridge.init()` now reads
  the `.wasm` bytes itself when running in Node (whose `fetch()` cannot load `file://`),
  strictly Node-gated so the browser/worker path is unchanged. This additionally fixes
  headless `clash`/geometry commands that previously failed to initialize wasm in Node.

  The viewer's GLB export now assembles the binary in Rust over the meshes it already
  holds (`GeometryProcessor.exportGlbFromMeshes`, wasm `exportGlbFromMeshes`) instead of the
  TypeScript GLTFExporter — no re-meshing, and the per-element RTC origin rides a glTF node
  translation so georef-scale models keep vertex precision.

  **BREAKING (`@ifc-lite/export`):** `GLTFExporter`, `JSONLDExporter`, and `CSVExporter`
  (+ their option types) are removed — glTF/GLB, JSON-LD, and CSV are now produced in Rust. Use
  `GeometryProcessor.exportGlb` / `exportGlbFromMeshes`, `exportJsonld`, and
  `exportCsv(bytes, mode, …)` (mode ∈ `entities`|`properties`|`quantities`|`spatial`). All in-repo
  callers (viewer GLB / command-palette / mobile / location-map / main-toolbar CSV exports, LOD1
  generator) are migrated; the Rust CSV gained the spatial-hierarchy mode to match.

- [#1247](https://github.com/LTplus-AG/ifc-lite/pull/1247) [`0a0a922`](https://github.com/LTplus-AG/ifc-lite/commit/0a0a922adba1dabc56e97cc5ce0c553ab7356b3e) Thanks [@louistrue](https://github.com/louistrue)! - Move the KMZ (Google Earth) exporter to Rust. The `ifc-lite-export` crate now
  assembles the KMZ archive (`doc.kml` + `model.glb`) and computes the IFC
  grid-north → KML heading, exposed via the wasm `exportKmz` binding and
  `GeometryProcessor.exportKmz`. The viewer's `buildKmz` is now a thin async caller
  (matching the OBJ/glTF/CSV pattern); the GLB it packages is already produced by the
  Rust GLB exporter. The archive uses a hand-rolled stored-ZIP writer so the wasm
  bundle pulls in no zip/deflate dependency.

### Patch Changes

- Updated dependencies [[`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722), [`0a0a922`](https://github.com/LTplus-AG/ifc-lite/commit/0a0a922adba1dabc56e97cc5ce0c553ab7356b3e)]:
  - @ifc-lite/wasm@2.11.0

## 2.8.0

### Minor Changes

- [#1235](https://github.com/LTplus-AG/ifc-lite/pull/1235) [`1693b95`](https://github.com/LTplus-AG/ifc-lite/commit/1693b9593a07791439a6577bed5046d22fd21384) Thanks [@louistrue](https://github.com/louistrue)! - Add HBJSON (Honeybee / Ladybug Tools energy & daylight model) export.

  `ifc-lite export <file.ifc> --format hbjson` and `GeometryProcessor.exportHbjson(buffer, name)`
  produce a Honeybee-valid model: `IfcSpace` volumes become watertight, planar-faced Rooms
  (Floor / RoofCeiling / Wall) ready to load via `Model.from_hbjson` and run in Ladybug Tools /
  Pollination. `IfcWindow` and `IfcDoor` occurrences are placed as coplanar Apertures and Doors
  on the matching exterior walls. Rooms and openings are built analytically from extruded-area
  profiles (not the render mesh), so they are watertight by construction and wasm-safe.
  `IfcRailing` occurrences are emitted as shading `ShadeMesh` geometry, and `IfcMaterialLayerSet`
  build-ups become Honeybee opaque constructions (real layer names + thicknesses; thermal
  properties defaulted by material-name keyword, since IFC rarely carries them) assigned by face
  type. Shared interior walls are paired as `Surface` adjacencies so multi-zone energy models
  don't lose heat to ambient. Backed by a new pure-Rust `ifc-lite-export` crate (source of truth
  for CLI / SDK / wasm). Available in the viewer's export menu as "Export HBJSON (Energy Model)",
  on the CLI as `export --format hbjson`, and via the SDK as `bim.export.hbjson()` (delegated to a
  geometry-capable backend; the data-only SDK stays wasm-free).

### Patch Changes

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb), [`1693b95`](https://github.com/LTplus-AG/ifc-lite/commit/1693b9593a07791439a6577bed5046d22fd21384)]:
  - @ifc-lite/data@2.2.0
  - @ifc-lite/wasm@2.10.0

## 2.7.10

### Patch Changes

- [#1216](https://github.com/LTplus-AG/ifc-lite/pull/1216) [`744f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/744f9f8796a6e8cdcdfb586c47e9019ea7813208) Thanks [@louistrue](https://github.com/louistrue)! - Emit a meaningful message when a geometry worker crashes. A hard worker crash
  (e.g. the wasm thread aborting under memory pressure) fires an `ErrorEvent`
  with an empty `message`, so the pool reported the cryptic, unclassifiable
  "Geometry worker failed: undefined". It now synthesises a message from
  whatever the `ErrorEvent` carries (`filename:lineno`, or
  "worker terminated unexpectedly"), so the failure is human-readable and the
  viewer's load-error classifier can bucket it instead of filing it as a raw
  one-off error.
- Updated dependencies [[`249761a`](https://github.com/LTplus-AG/ifc-lite/commit/249761ab7f1d51ce46b3058b595a6fad7c26db7e)]:
  - @ifc-lite/data@2.1.1

## 2.7.9

### Patch Changes

- [#1185](https://github.com/LTplus-AG/ifc-lite/pull/1185) [`23a36a6`](https://github.com/LTplus-AG/ifc-lite/commit/23a36a66dfcfbd9bef2b988094c003b17d400d76) Thanks [@louistrue](https://github.com/louistrue)! - Cut time-to-first-geometry roughly in half on large models by reordering the streaming pre-pass.

  Content-affinity routing had deferred all job emission to the very end of the pre-pass — the per-job geometry-hash pass, plus the entity-index event being emitted last, left the geometry workers idle until the whole pre-pass finished. The pre-pass now ships the events workers gate on (entity-index + styles) and a small first job wave right after the scan, then runs affinity routing over the rest. On a ~50k-part model first-visible-geometry dropped from ~22s to ~12s with no change to total load time or geometry — the bulk keeps exact geometry-hash affinity; only the small first wave routes by element id.

- [#1190](https://github.com/LTplus-AG/ifc-lite/pull/1190) [`d5aa38d`](https://github.com/LTplus-AG/ifc-lite/commit/d5aa38db57e90ecd69512cfad426a902a0eccebf) Thanks [@louistrue](https://github.com/louistrue)! - Recover from transient WASM engine-load failures and humanise the error.

  When the `ifc-lite_bg.wasm` binary fails to download (non-OK HTTP status, a cold
  CDN edge, a mid-deploy race, or a blocking proxy/antivirus), wasm-bindgen's
  streaming loader rethrows a cryptic `Failed to execute 'compile' on
'WebAssembly': HTTP status code is not ok`. The geometry and parser workers now
  retry `init()` once on such fetch/HTTP-shaped failures, and the viewer maps the
  failure to actionable guidance ("reload the page") instead of surfacing the raw
  TypeError. Captured exceptions are tagged with a stable `error_kind` for triage.

## 2.7.8

### Patch Changes

- [#1181](https://github.com/LTplus-AG/ifc-lite/pull/1181) [`9d579cf`](https://github.com/LTplus-AG/ifc-lite/commit/9d579cfca7e5f3c8a37c57b494c7b944a296afc0) Thanks [@louistrue](https://github.com/louistrue)! - Skip rayon for small BReps — the fork-join overhead dwarfs the trivial triangulation.

  `FacetedBrepProcessor` dispatched every shell's face triangulation through rayon `par_iter`, but real-world BReps are overwhelmingly tiny (6–50 faces of trivial tri/quad/convex fast-path geometry — e.g. Tekla steel detail parts), where the parallel fork-join dispatch costs far more than the work it parallelises. A serial path gated on a 64-face threshold avoids that overhead (and the nested-parallelism contention under the per-element worker pool); `par_iter` still runs for large shells. Output is byte-identical — `collect` preserves index order and each face's f32 result is unchanged.

  Measured native, byte-identical (strict mesh hash unchanged): a 48k-BRep structural model −16.6% geometry time, an architectural BRep-heavy model −37%. Scales with how many small shells a model has; the win is larger in the browser where the nested parallelism is more expensive.

- [#1184](https://github.com/LTplus-AG/ifc-lite/pull/1184) [`4a649b0`](https://github.com/LTplus-AG/ifc-lite/commit/4a649b0ced07331e3f2306f8462c5ee354b004c8) Thanks [@louistrue](https://github.com/louistrue)! - Re-enable content-dedup on the production geometry paths with a cheap structural hash — it's now a net speedup on steel-heavy models instead of the slowdown that forced it off.

  Content-dedup (skip re-meshing structurally-identical representation items) was disabled in the previous release because its 128-bit structural key recursively decoded the _entire_ item subtree — every face, loop, and point — costing more than the meshing it saved. `item_signature` now hashes `IfcFacetedBrep` (the dominant type in Tekla steel exports, where thousands of geometrically identical plates and bolts each get their own representation) through the same cached byte-level fast paths the mesher uses, with zero `decode_by_id` per point. On a ~50k-part steel model the brep hash dropped from ~8 s to ~2 s — below the ~5 s of meshing it skips — flipping dedup from a 0.9× loss to a 1.3× win, with byte-identical geometry (0 fingerprint mismatches over 50k elements).

  Dedup is gated to the cheap (brep) types in `item_dedup_key`, so procedural-geometry models — the ones whose recursive hash cost more than it saved — skip the hash entirely and pay nothing. The separate `IfcMappedItem` instancing cache is unaffected.

## 2.7.7

### Patch Changes

- [#1177](https://github.com/LTplus-AG/ifc-lite/pull/1177) [`f5901b8`](https://github.com/LTplus-AG/ifc-lite/commit/f5901b8c32d401d57c8d38bcc8d3b14b423a3784) Thanks [@louistrue](https://github.com/louistrue)! - Default content-dedup OFF on the production geometry paths — it was making large-model loads slower, not faster.

  The item-level content-dedup (skip re-meshing structurally-identical representation items) builds its 128-bit structural key by recursively decoding the _entire_ item subtree (every face, loop, and point entity) with the general decoder — roughly 3.5× more work than the mesher's cached decode of the same item. On real models the hash therefore costs more than the meshing it skips: measured on two large structural models, loads were **20–30% slower** with dedup on (it only paid off at near-100% duplicate hit-rate). Gated both production batch paths (native rayon pool + wasm) behind `GeometryRouter::content_dedup_enabled()` (default `false`); geometry output is byte-identical. The separate `IfcMappedItem` instancing cache is unaffected. A follow-up will make the structural hash walk the cached fast paths so dedup can be re-enabled as a net win.

## 2.7.6

### Patch Changes

- [#1160](https://github.com/LTplus-AG/ifc-lite/pull/1160) [`631511e`](https://github.com/LTplus-AG/ifc-lite/commit/631511eedb135ea8bfc7caf640edea8862b86a59) Thanks [@louistrue](https://github.com/louistrue)! - Restore per-layer slicing of single-solid walls/slabs with an `IfcMaterialLayerSetUsage`. Slicing turns one solid into one coloured sub-mesh per material layer (geometry_id = the layer's `IfcMaterial`) so the build-up is visible in 3D. The "Merge Multilayer Walls" toggle now does what its label promises for these walls too — "render walls as one solid": with the toggle on, the layer index is not attached, so each wall stays a single swept solid instead of slicing into layers (off, the default, shows the layered build-up).

  The slicing kernel stayed intact, but [#874](https://github.com/LTplus-AG/ifc-lite/issues/874) (mesh-production unification) dropped the `set_material_layer_index` wiring from every pipeline, so the router's index was always `None` and `try_layered_sub_meshes` never fired — layered walls silently rendered as a plain single solid in the browser, native, and server paths. Re-wire it: build the `MaterialLayerIndex` once per load (cached on the IfcAPI for the streaming path, with a cheap substring bail-out so files with no layer set pay nothing) and attach it to every batch router. This also restores the "Merge Multilayer Walls" toggle for models whose sliceable walls carry their geometry as `IfcBuildingElementPart`s — the merged parent now actually draws its sliced solid instead of leaving a gap.

  2D section now shows the layers too. The section cutter carries each sub-mesh's colour onto its cut segments (CPU and GPU paths), and the polygon builder splits one entity's cut into a polygon per material colour — single-material elements still produce one colourless polygon, so their existing per-`ifcType` / per-entity fill is unchanged. When the viewer shows IFC materials, each sliced layer fills with its own `IfcMaterial` colour instead of one colour for the whole wall, and the layer divisions are drawn as outlines — matching the 3D build-up.

  Two follow-on robustness fixes:

  - **3D layer glitch (z-fighting).** Adjacent layer slabs share the parent wall's `expressId`, so the renderer's per-entity depth nudge (keyed on `entityId`) gave their coincident interior interface caps the SAME depth — under `cullMode: 'none'` + MSAA that z-fought into a flickering comb that read as "see inside / not solid". The shader now folds the per-draw `baseColor` into the depth-nudge hash; batches are keyed by colour, so abutting layers (distinct colours) land on distinct depths. Constant per draw, so flat faces stay flat and curved surfaces are unaffected.

  - **Cap watertightness on irregular profiles.** A layer slab's innermost cut is built by two successive plane clips; on a non-convex `IfcArbitraryClosedProfileDef` the two passes deposit geometrically-coincident section vertices that differ by ~1 ULP. `cap_half_space_clip` welded by exact f32 bits, so those twins stayed separate, the boundary chain dead-ended and a cap sub-loop was silently dropped — leaving open edges (a hole you could see through and a section with no fill there). The cap now welds on a spatial grid tied to its on-plane tolerance, collapsing the twins so the loop closes. Single-plane callers (opening cuts) have no such twins and are unaffected.

  - **3D section cut read hollow.** The live 3D section cap (`Section2DOverlayRenderer`) filled each cut polygon with a naive convex fan over the outer ring only, ignoring holes — a long-standing KNOWN LIMITATION. On the concave cross-sections that arbitrary IFC profiles (and material-layer slabs) cut into, the fan inverts and leaves the cut face uncovered, so a sectioned wall read as a hollow shell. The fill now uses the renderer's existing hole-aware ear-clipping (the same one the annotation-fill path uses), so the cut face is solid. The cap also now honours a per-polygon colour: a material-layer wall fills each layer of its 3D section cut with that layer's `IfcMaterial` colour (matching the 3D solids and the 2D section), while single-material cuts keep the uniform cap style + hatch unchanged via a sentinel.

  - **Solid layered 3D walls via backface culling.** Rendering a material-layer wall as N thin coincident-faced layer solids made it shimmer / read as a hollow shell — adjacent layers' interface caps z-fight under the viewer's double-sided rendering (culling is globally off because general IFC winding is unreliable), and same-material adjacent layers can't be depth-separated. The layer slices DO have reliable outward winding, though, so they're now tagged `geometryClass` 3 and the renderer draws that class with a dedicated **backface-culling** pipeline: the build-up stays visible on the wall's faces and edges, but the interior coincident caps never rasterise, so the wall reads as a clean solid (and a section cut through it shows the interior material surface rather than a hollow shell). The 2D/section cut consumes the same class — it never culls — for its per-layer fills. Cache `FORMAT_VERSION` → 9 so stale caches re-mesh with the class-3 slices.

## 2.7.5

### Patch Changes

- [#1159](https://github.com/LTplus-AG/ifc-lite/pull/1159) [`39e0f82`](https://github.com/LTplus-AG/ifc-lite/commit/39e0f82558ec65dd574b6b4bfb2430f7abba346b) Thanks [@louistrue](https://github.com/louistrue)! - Add a `?geomWorkers=N` override for the geometry worker pool, and document the
  per-tier worker caps as a memory-bandwidth ceiling.

  The parallel geometry pool picks a worker count from a cores/memory heuristic.
  A `?geomWorkers=N` A/B sweep on a large (722 MB) georef model showed that, with
  the pure-Rust exact CSG kernel, geometry wall-time is bound by **memory
  bandwidth**, not CPU cores: 3→4→5 workers gave no geometry speedup (flat
  wall-time, higher peak memory) and progressively starved the co-running parser.
  So the existing caps are correct for this class of file and are left unchanged —
  only their rationale is updated in comments.

  The override (`?geomWorkers=N`, persisted to localStorage so it survives the
  reload a re-measure needs; `?geomWorkers=0`/`auto` clears it) lets a user measure
  their own host's optimum, since the bandwidth ceiling is hardware-specific. It is
  threaded to `computeWorkerCount`, which honours it but still clamps to the memory
  budget, so the knob can never OOM the tab. Geometry output is byte-identical
  across worker counts (verified in the wild: identical mesh count at 3 and 4
  workers) — the count only repartitions which worker meshes which disjoint,
  deterministic element slice.

- [#1169](https://github.com/LTplus-AG/ifc-lite/pull/1169) [`2556677`](https://github.com/LTplus-AG/ifc-lite/commit/25566773498f4761bb073e17b874e638208b7d13) Thanks [@louistrue](https://github.com/louistrue)! - Fix the rectangular-opening fast path erasing whole walls on redundant voids.

  Some authoring tools bake an opening into the wall profile AND re-add it as a
  separate opening element whose box spans the entire wall (a double-encoded /
  redundant void). The exact CSG kernel treats such a cutter as a no-op (its faces
  are coplanar with the host, so the host is returned unchanged), but the analytic
  `rect_fast` path was cutting it literally — removing the entire wall and leaving
  the window floating in a giant void ([#1167](https://github.com/LTplus-AG/ifc-lite/issues/1167)).

  `rect_fast` now detects any opening whose clamped box contains the whole host on
  all three axes and defers the element to the exact kernel, matching its
  behaviour. Genuine interior openings (a margin on any in-face axis) are
  unaffected and still cut analytically. Verified against ~1,500 void elements
  across 13 architectural models: the only fast-vs-exact divergence was this
  whole-wall case, now gone; every normal window already removed identical volume
  on both paths.

## 2.7.4

### Patch Changes

- [#1165](https://github.com/LTplus-AG/ifc-lite/pull/1165) [`9d9bd66`](https://github.com/LTplus-AG/ifc-lite/commit/9d9bd6646db8c40c797fe22d6eb4d60ee963c38c) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcSweptDiskSolid` elements whose directrix is an `IfcTrimmedCurve` (or bare `IfcLine`) — straight reinforcing bars, rods, and similar steel (issue [#1164](https://github.com/LTplus-AG/ifc-lite/issues/1164)).

  The 3D curve sampler had no `IfcLine` arm, so resolving a trimmed-line directrix returned "Unsupported curve type: IfcLine" and the swept-disk mesh collapsed to an empty mesh — the element silently failed to load. This is the common Tekla/IfcOpenShell encoding for a straight bar: `IfcSweptDiskSolid(IfcTrimmedCurve(IfcLine, 0., L, .PARAMETER.), r)`.

  The sampler now handles `IfcLine` directly and a trimmed `IfcLine` in full 3D, honoring Trim1/Trim2 (parameter or cartesian bounds) and SenseAgreement, so the directrix samples to its true `[start, end]` segment instead of erroring. The swept-disk processor also applies a solid's own `StartParam`/`EndParam` to a bare `IfcLine` directrix. The 2D curve path no longer errors on `IfcLine` either.

  The swept-disk mesh now also ships smooth per-vertex normals (computed in its small-coordinate directrix-local frame). It previously shipped empty normals, leaving consumers to recompute them from world-space f32 positions — which at a georef-scale placement (rebar at national-grid coordinates ~6 km from origin) cancel catastrophically into garbage normals, rendering the tube as a field of specular sparkles.

## 2.7.3

### Patch Changes

- [#1137](https://github.com/LTplus-AG/ifc-lite/pull/1137) [`69e5425`](https://github.com/LTplus-AG/ifc-lite/commit/69e5425e3d7586fcc2d44a33465806adc0ed53f8) Thanks [@louistrue](https://github.com/louistrue)! - Cap the cut face of unbounded `IfcHalfSpaceSolid` differences (gable roof-trims, mono-pitch eaves, Revit top-trims).

  The pure-Rust kernel consolidation ([#1024](https://github.com/LTplus-AG/ifc-lite/issues/1024)) deleted the in-tree BSP kernel along with the polygon cap that closed the cross-section left by the fast plane-clip path, but kept that path for unbounded `IfcHalfSpaceSolid` operands. With no cap, every such clip produced an **open, inverted shell** (negative signed volume, dozens of open boundary edges) instead of a watertight solid — the roof-clipped wall rendered as a broken/spiky surface.

  The clip now re-closes the section: it chains the on-plane open boundary into loops, classifies them into outer rings and holes, triangulates each region with the kernel CDT, and winds the cap to face the removed side. If the boundary is non-manifold or does not close (a non-watertight host), it bails and leaves the output unchanged — never worse than before.

  On AC20-FZK-Haus the two roof-clipped upper walls go from `14 tris / −8.4 m³ / 16 open edges` to `20 tris / +2.06 m³ / 0 open edges`; void-cut walls are untouched.

- [#1135](https://github.com/LTplus-AG/ifc-lite/pull/1135) [`bd585c7`](https://github.com/LTplus-AG/ifc-lite/commit/bd585c73de1f39db3c9aac168174012b98b79855) Thanks [@louistrue](https://github.com/louistrue)! - Speed up the exact CSG kernel ~42% on boolean-heavy models (Tekla 170_KM: 22.0s → 12.8s of serial geometry), byte-identical — the sign / boolean / retriangulation determinism manifests and full geometry suite are unchanged. Four profile- and literature-driven optimizations (Attene "Indirect Predicates" §5.4, Shewchuk):

  - **BVH boolean classification** — `boolean_vids` scanned the _entire_ opposite operand per arrangement triangle (an exact ray-cast + an exact coincident-face probe). A median-split AABB BVH (conservative ray + band-radius point queries) prunes each to O(log N + hits); the parity/any-match results are order-independent, so the verdict is unchanged.
  - **Memoize `to_f64_pt`** — classification and the output map materialize the same heavily-shared conforming vertices many times; each interned point's f64 value is now computed once per arrangement.
  - **Cache interval lambdas in the seg×seg pre-pass** — the O(n²) crossing loop re-derived each endpoint's degree-4/7 LPI/TPI interval lambda on every `orient2d`; compute it once and run the crossing test straight from it, falling to the exact cascade only on a straddle.
  - **Materialize f64 from the cached lambda** — reuse the interner's already-cached I512 lambda instead of re-deriving it at I1024.

  The remaining cost is the conforming retriangulation (constrained Delaunay) and the exact predicate arithmetic itself — the genuine exact-CSG floor. The win grows with operand size and applies to every boolean-heavy model.

- [#1163](https://github.com/LTplus-AG/ifc-lite/pull/1163) [`200681b`](https://github.com/LTplus-AG/ifc-lite/commit/200681ba17f162aaafaabf56c0723ddba693faf8) Thanks [@louistrue](https://github.com/louistrue)! - Add an analytic fast path for rectangular openings, skipping the exact CSG kernel
  for the common case.

  The pure-Rust exact CSG kernel is at its single-threaded, memory-bandwidth-bound
  floor (it won't parallelise — adding geometry workers gives no speedup), and
  void-cutting is ~85-90% of load. The only remaining lever is doing _less_ exact
  CSG. `rect_fast` cuts axis-aligned rectangular openings through an axis-aligned
  box host (the dominant case: windows/doors in a straight wall) with a 3D cellular
  decomposition instead of the mesh-arrangement kernel: split the host box by every
  opening plane on all three axes, mark each cell solid/void, and emit the exposed
  faces. Watertight by construction (shared snapped grid vertices on the kernel's
  own `SNAP_GRID`), deterministic (FMA-free f64 → byte-identical native==wasm), and
  handles windows, doors (flush to an edge), recesses, notches, and overlapping
  openings uniformly.

  It is a pure optimization: any case it can't prove safe — non-box host (multi-
  layer / chamfered / diagonal walls), non-rectangular opening, or a near-edge
  feature whose grid lines would collapse at the host's f32 magnitude — defers to
  the exact kernel unchanged. `IFC_LITE_RECT_FAST=0` forces everything back to the
  exact path.

  Measured (dental*clinic, a box-wall-dominated building): ~94% of openings cut
  analytically, void-cut geometry time ~0.95 s → ~0.32 s (~3×), with 2% \_fewer*
  triangles (no bloat). Models with more multi-layer or diagonal walls fire less
  (those correctly defer).

- Updated dependencies [[`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/data@2.1.0

## 2.7.2

### Patch Changes

- [#1131](https://github.com/LTplus-AG/ifc-lite/pull/1131) [`b7353ab`](https://github.com/LTplus-AG/ifc-lite/commit/b7353abe19a9414073d5d2526429d31e3c970af2) Thanks [@louistrue](https://github.com/louistrue)! - Content-affinity worker routing for boolean-heavy models. The streaming geometry
  pre-pass now tags each job with an affinity key — the exact 128-bit hash of the
  element's representation geometry — and the parallel dispatcher routes all jobs
  sharing a key to the same worker. Combined with the per-worker geometry-dedup
  cache, each unique geometry is meshed once **per model** instead of once per
  worker, so the workers partition the unique meshing instead of replicating it.
  Restores fast loads on models exported without `IfcMappedItem` (e.g.
  structural-steel detailers that emit thousands of byte-identical parts): a 19.5 MB
  steel model drops from ~32 s to ≈ the dedup floor split across the worker pool.
  Falls back to the previous interleaved split when no affinity data is present.
- Updated dependencies [[`b7353ab`](https://github.com/LTplus-AG/ifc-lite/commit/b7353abe19a9414073d5d2526429d31e3c970af2)]:
  - @ifc-lite/wasm@2.9.1

## 2.7.1

### Patch Changes

- [#1121](https://github.com/LTplus-AG/ifc-lite/pull/1121) [`33874e3`](https://github.com/LTplus-AG/ifc-lite/commit/33874e3088c67f6dfe26666852bd80d6ac1dea71) Thanks [@louistrue](https://github.com/louistrue)! - Stop boolean-heavy models still hanging at 95% after the per-boolean escalation budget ([#1109](https://github.com/LTplus-AG/ifc-lite/issues/1109) follow-up).

  The deterministic per-boolean budget ([#1112](https://github.com/LTplus-AG/ifc-lite/issues/1112)) bounded a _single_ boolean, but two holes kept dense models stalling past the geometry-stream watchdog:

  - **Overshoot.** The budget's `tripped()` check only fired at arrangement loop boundaries — once per triangle in the seam retriangulation. A single heavily-fragmented host face (a slab cut by 24-47 openings) inserts thousands of constraint points in _one_ `triangulate` call, so a boolean ran to **7.7M** escalations — ~4 minutes — between two checks before bailing. Profiled on a real model: one IFCSLAB took 243 s.
  - **Distributed cost.** An element with many openings runs one boolean _per_ opening, each well under the per-boolean cap, so none trips — yet the element's total exact work is huge and the geometry batch blows the stream watchdog.

  This adds a **per-element** escalation budget alongside the per-boolean one. `kernel::budget::begin_element()` (called once per element at the unified `produce_element_meshes` entry — native _and_ wasm) accumulates escalations across every boolean the element issues; when the element total crosses `DEFAULT_ELEMENT_CAP = 100_000` it degrades as a whole (remaining cuts bail to the [#635](https://github.com/LTplus-AG/ifc-lite/issues/635) AABB box-cut), instead of grinding. The kernel's per-point retriangulation and constraint-recovery loops now also check the budget, so a single boolean can no longer overshoot the cap by 15×.

  Still a **deterministic count**, accumulated in deterministic per-opening order on the element's single worker thread (the kernel has no internal rayon), so native and wasm degrade the _same_ element identically — the cross-target parity the kernel exists to guarantee is preserved. Calibrated against the model corpus: healthy per-element totals are p99 ≈ 13k escalations, so the 100k cap (~8× p99) never false-trips a legitimate cut. The cap engages only when an element scope is opened (the batch path); direct kernel/router callers, the server, and offline export stay unbounded via the existing `set_cap(None)` / `IFC_LITE_CSG_BUDGET=0` switch — so the pinned determinism manifests are unchanged.

  Measured on the profiling corpus (one boolean-heavy structural model): the worst element drops from 243 s to 2.9 s, and total serial geometry from minutes to ~28 s.

- [#1121](https://github.com/LTplus-AG/ifc-lite/pull/1121) [`33874e3`](https://github.com/LTplus-AG/ifc-lite/commit/33874e3088c67f6dfe26666852bd80d6ac1dea71) Thanks [@louistrue](https://github.com/louistrue)! - Speed up the exact CSG kernel's constraint-recovery hot path on dense-opening models ([#1109](https://github.com/LTplus-AG/ifc-lite/issues/1109)).

  Profiling the boolean-heavy slabs that hung the geometry stream showed the kernel spends ~80% of its time in constraint-recovery retriangulation — split between the channel-detection scan and the pocket earcut. Two parity-safe optimizations:

  - **Channel detection.** The per-segment O(tris) channel scan recomputed `orient(a,b,vertex)` for each triangle _edge_, but a triangle has only three vertices — so compute each vertex's side of the `(a,b)` line once and run the reciprocal edge-side test only for edges whose endpoints straddle it: ~3 exact predicates per triangle instead of up to 12. **Channel scan 9.6s → 2.9s (3.3×)** on the profiling corpus.
  - **Pocket earcut.** The ear-emptiness test ran an exact `strictly_outside` predicate for every other ring vertex. A conservative f64-AABB prefilter (the same widened-margin technique already used by `tri_aabb_disjoint`) skips the exact test for vertices provably outside the ear's AABB. This cuts the earcut's exact-predicate count on large pockets, which also lowers the per-element escalation count, so the [#1109](https://github.com/LTplus-AG/ifc-lite/issues/1109) budget cuts more openings exactly before degrading.

  Both produce **byte-identical** output — they compute the same exact predicate signs, and the prefilter only skips vertices it proves are outside — so the pinned determinism manifests, snapshots, and native==wasm parity are unchanged. End-to-end on a boolean-heavy structural model (per-element budget on): 23.6s → 19.4s of serial geometry; the channel-detection raw speedup is 3.3× (the budget converts the remaining headroom into more openings cut exactly rather than pure wall-time).

## 2.7.0

### Minor Changes

- [#1112](https://github.com/LTplus-AG/ifc-lite/pull/1112) [`d2086aa`](https://github.com/LTplus-AG/ifc-lite/commit/d2086aa0c5ab5e4d4f98cb25498f58a88c24443c) Thanks [@louistrue](https://github.com/louistrue)! - Fix the exact CSG kernel hanging at 95% on boolean-heavy models (issue [#1109](https://github.com/LTplus-AG/ifc-lite/issues/1109)), without sacrificing the cross-target determinism the kernel exists to guarantee.

  The pure-Rust exact kernel ([#1024](https://github.com/LTplus-AG/ifc-lite/issues/1024)) replaced Manifold + the legacy BSP port with one bit-deterministic kernel — the right call for server↔client parity (clients run a native Rust server _and_ the wasm viewer and need matching results). But the flip dropped Manifold's/BSP's operand cap, so a boolean-heavy model (Tekla half-space end-clips, Revit flush openings — full of near-coplanar faces) drives the exact predicate cascade off its interval filter on a huge fraction of predicates, climbing the fixed-width rungs (to ~1340 bits) and into BigRational with no safety valve. The geometry stream never finishes; the loader stalls at 95%.

  This adds a **deterministic** per-boolean budget: it counts interval-filter failures (every predicate that needs the expensive exact tier) and, when the count crosses a cap, bails the boolean to the un-cut host so the existing [#635](https://github.com/LTplus-AG/ifc-lite/issues/635) AABB box-cut fallback fires. The count is a pure function of the snap-grid operands, so the trip point is identical on native x86*64/aarch64 and wasm32 — the server and the browser degrade the \_same* hard element to the _same_ fallback. A wall-clock budget would have broken parity (fast native finishes the exact cut while slow wasm trips), so the metric is deliberately platform-independent.

  The cap (`budget::DEFAULT_CAP = 500_000`) is calibrated 33× above the worst healthy boolean measured across the model corpus (~15k exact evaluations), so it never false-trips a legitimate cut; healthy models are byte-identical (determinism manifests unchanged). `budget::set_cap(None)` (or `IFC_LITE_CSG_BUDGET=0`) lifts it for the server/offline-export profile where "exact but slow" is acceptable — one code path, two profiles, no kernel fork.

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Per-element local frame: eliminate f32 "fan" corruption on building-scale and georeferenced models.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (a model whose extent reaches ~200 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there, so vertices closer than one ULP collapse to the same value and the triangles joining them fan out as long needles across the model. Lowering the global RTC threshold is the wrong lever (it is reserved for >10 km federation re-basing), and a single global recentre still leaves the model genuinely spanning ~200 m.

  Each element's vertices are now stored RELATIVE to a per-element `MeshData.origin` (the f64 AABB centre, snapped to the kernel reconcile grid `1/65536 m`), so the f32 coordinates stay element-small and collapse-free at any building or georef scale; the world position is `origin + position`. The renderer reconstructs world space with a per-batch model-matrix translate around a single shared scene origin (so abutting elements in different colour batches stay bit-coincident with no seam z-fighting), and the selection-highlight / GPU-picker buffers replicate the batch's exact f32 path so highlights are bit-coincident with no depth bias. The local frame is ON for the wasm (viewer) path and opt-in for native/server, so determinism snapshots and server output stay absolute-coordinate byte-identical.

  Every world-space consumer of element geometry now folds `origin` (`world = origin + position`): camera/scene bounds, the CPU raycast + BVH narrow phase, snap detection, the section cutters (CPU + GPU), the BIM↔scan deviation BVH, the spatial index, clash (world-frame triangles fed to both the TS and Rust kernels), the glTF / IFC5 / Parquet exporters, the Cesium GLB overlay, the construction-projection outline + storey-band derivation, and the federation alignment / mesh-duplicate paths. `MeshData.origin` is serialized in the geometry cache (format version 6, which auto-heals stale entries). Position differences (normals, edge vectors, areas) are origin-invariant and unchanged.

  This composes with the sub-grid sliver hygiene pass: the local frame removes the f32-storage fans, and `Mesh::clean_degenerate` removes the sub-grid slivers the finer-grained CSG host emits.

### Patch Changes

- [#1108](https://github.com/LTplus-AG/ifc-lite/pull/1108) [`4af01aa`](https://github.com/LTplus-AG/ifc-lite/commit/4af01aabe1c669864c3c3d1757789d7de81beaec) Thanks [@louistrue](https://github.com/louistrue)! - Fix curved / opening-dense wall hairline cracks (a watertightness guard on consolidation)

  `ClippingProcessor::consolidate_coplanar` re-triangulates each coplanar plane
  bucket of the exact-kernel cut output INDEPENDENTLY. On a curved/faceted or
  opening-dense host, a FLAT bucket whose boundary runs along the faceted surface
  (an opening reveal, a cap, a curved-wall rim) gets its boundary chorded by the
  i_overlay union + collinear simplify — dropping the facet-boundary vertices the
  abutting buckets keep. The result was open boundary edges + T-junctions at the
  cut seam: thin white horizontal hairline cracks that shimmer under double-sided
  rendering. The raw kernel output is watertight; only the post-kernel
  consolidation introduced the gaps (a 24-facet curved host cut by one opening went
  from 0 open edges raw to 9 after consolidation).

  The fix is a watertightness guard at the end of `consolidate_coplanar`: if
  consolidation INTRODUCED open boundary edges and the raw kernel mesh is the
  cleaner one overall (by open edges + spike triangles), return the raw mesh. The
  overwhelming majority of hosts consolidate watertight (count 0) and return
  immediately — byte-identical, so the determinism snapshots and the
  `indirect_sign_manifest` constant are unchanged (the exact kernel is untouched).
  Only genuinely-torn hosts fall back to raw.

  Result on ISSUE_068 (opening-dense school): curved-wall open boundary edges
  4973 → 2323 (-53%), with the worst walls (the curved reception counter) now
  watertight. Also fixes a latent cavity crack on the [#780](https://github.com/LTplus-AG/ifc-lite/issues/780) bath and ~110 latent
  open edges on the FZK-Haus gable walls (their `csg_quality` bar is updated from
  spike-free to watertight, since the visible defect was the cracks). A future
  seam-preserving consolidation should deliver both watertight AND sliver-free for
  the residual "both-outputs-imperfect" hosts.

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Drop degenerate f32 triangles so large georeferenced models stop showing gross "fan" corruption.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (e.g. a model whose extent reaches ~220 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there. Vertices closer together than one ULP round to the same — or near-same — f32 value, so the triangles joining them collapse into zero-area slivers; when the third vertex is far away the result is a long, thin triangle that visibly fans across the whole model.

  `Mesh::drop_degenerate_triangles` now runs in `build_mesh_data` — the single funnel every element `MeshData` passes through on both the native and WASM pipelines — and removes only unambiguously-degenerate triangles: a bit-identical f32 vertex pair (exact zero area) or an aspect ratio above 1e5. These slivers carry no area, so neighbouring triangles of the same face already cover the surface and the removal is visually lossless. On a 54 MB georeferenced building model this drops all 664 catastrophic fans (0.29% of triangles) with no change to the remaining geometry, no kernel-determinism impact (predicate-sign manifests unchanged), and the synthetic-coordinate correctness harness stays byte-identical. The complete fix (local-frame / tiled vertex storage that keeps the vertices distinct) is tracked separately; this is the backstop that keeps the viewer clean meanwhile.

- [#1099](https://github.com/LTplus-AG/ifc-lite/pull/1099) [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8) Thanks [@louistrue](https://github.com/louistrue)! - Fix WASM geometry stall on opening-dense walls (follow-up to [#1097](https://github.com/LTplus-AG/ifc-lite/issues/1097)).

  Walls carrying many openings (e.g. a curtain/window wall with 8-14 voids) stalled
  the streaming geometry load in WASM — one such element could block a worker for
  40-150 s, tripping the stream watchdog. Native processing of the same element was
  ~0.2 s; the gap is WASM's emulation of the exact kernel's wide-integer (i1024)
  predicates, amplified by two structural costs that this change removes:

  - **Opening-dense host refinement.** A window wall is usually two huge face
    triangles per side, so every void's intersection segments pile onto those few
    triangles. The exact arrangement then re-triangulates a single triangle carrying
    dozens of constraint segments (O(k²)), and — worse — the batched N-ary subtract
    leaves unrecovered constraints and degrades to the O(N²) sequential path
    (re-arranging the growing host once per opening). When a host has ≥ 8 openings we
    now pre-subdivide it (1-2 levels of uniform midpoint subdivision) so each
    triangle carries only a few segments and the batched cut recovers. `consolidate_
coplanar` re-triangulates each coplanar group afterwards, so the temporary
    interior vertices don't survive except where a hole boundary pins them.
  - **Conservative broadphase prefilters in the exact re-triangulation.** The three
    O(N²) exact-predicate scans (`insert_point` point-location, `enforce_constraint`'s
    collinear-vertex scan, `recover_subsegment`'s channel scan) now skip the exact
    test for vertices/triangles outside a generously-widened f64 AABB, and all-explicit
    `orient2d` triples use the fast adaptive Shewchuk predicate instead of the
    WASM-emulated i1024 lambda path. The margin dwarfs any f64/implicit-point error,
    so the exact predicate still decides every retained case — output is byte-identical
    on every platform.

  Net: the worst dense wall drops from ~150 s to ~30 s in WASM (10× on most), the
  model loads without stalling, and native cold-load is ~20 % faster overall. The
  refinement is gated to ≥ 8-opening hosts (absent from the snapshot fixtures), so
  the determinism corpus and committed snapshots are unchanged; the prefilters and
  Shewchuk path are byte-identical everywhere. Geometry suite 439/439 green.

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Drop sub-grid sliver triangles so faceted geometry stops rendering spikes

  After the pure-Rust CSG kernel replaced Manifold ([#1024](https://github.com/LTplus-AG/ifc-lite/issues/1024)), the pipeline no longer
  cleaned the degenerate output Manifold used to remove on import. Faceted breps,
  extrusion-profile walls and walls with openings could therefore render visible
  needle "spikes" and jagged silhouettes coming from zero-area / collinear sliver
  triangles (other viewers don't show them because they clean degenerates on import).

  `Mesh::clean_degenerate` now drops triangles whose perpendicular height is below the
  kernel's reconcile grid (1/65536 m ≈ 15.3 µm) — sub-resolution coincident-pair and
  collinear slivers that carry no area. It runs at every mesh-output chokepoint
  (per element, per sub-mesh, and on the void-cut output), so both wasm (viewer) and
  native (server) get identical output. Vertices and normals are left untouched, so
  flat shading / sharp creases are preserved and the result is bit-deterministic. On a
  large faceted-brep building this removes 100% of the genuine degenerate slivers for a
  ~1% triangle reduction with no performance cost.

- [#1099](https://github.com/LTplus-AG/ifc-lite/pull/1099) [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8) Thanks [@louistrue](https://github.com/louistrue)! - Geometry load-cost reductions for large models (follow-up to [#1097](https://github.com/LTplus-AG/ifc-lite/issues/1097) profiling).

  Profiling the streaming geometry pipeline on large models (Holter 169 MB / 109 k meshes, bouwkundig 327 MB / 55 k meshes) showed the load is bound by per-element decode + mesh production, NOT by CSG (measured ~2 k / ~246 boolean ops — negligible), distribution, or tessellation. The following reduce redundant per-batch work without changing geometry output (wasm-contract 19/19, mesh counts identical):

  - **Cache the geometry-style maps per worker.** The style→RGBA map and the derived `GeometryStyleInfo` index were rebuilt from the session-constant wire arrays on every `processGeometryBatch` call (~18 M HashMap inserts each on a 140 k-styled model). They're now built once per worker, keyed by a cheap signature — a measured ~5 % wall-clock win.
  - **Fold the element-colour resolution into the main producer loop** instead of a separate pre-pass that re-decoded every job entity, and decode each entity once via the cached `Arc<DecodedEntity>` (no deep clone). Eliminates a full duplicate decode pass per batch.
  - **`MeshCollection.takeMesh`**: move the mesh out of the collection on the streaming read path instead of cloning all vertex buffers, then copying again to JS — one fewer full copy of positions/normals/indices per mesh.
  - **Load-time visibility filter** (`ProcessParallelOptions.visibilityFilter` / `globalThis.__IFC_LITE_VISIBILITY_FILTER`): skip geometry jobs for disabled types (spaces, annotations, type-library) at prepass generation so they're never decoded/meshed/uploaded. Toggling a type back on requires a reload.

- [#1099](https://github.com/LTplus-AG/ifc-lite/pull/1099) [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8) Thanks [@louistrue](https://github.com/louistrue)! - Fix the geometry stream watchdog killing healthy loads on CSG-dense models (issue [#1097](https://github.com/LTplus-AG/ifc-lite/issues/1097)). The mid-stream stall deadline scaled with file size (MB), but the real silent window is the wall-time of one synchronous `processGeometryBatch` call, which tracks CSG density per job — uncorrelated with megabytes. A ~275 MB dense steel model (190k+ meshes) tripped its own `15s + MB*30 = 23s` deadline mid-stream.

  - The worker now sizes each `processGeometryBatch` call adaptively to a wall-time budget (`batch-sizing.ts`, default 8 s) instead of a fixed 512-job count, so the silent window stays bounded regardless of CSG density and heartbeats flow continuously. Tuned on the largest real models — measured **40% faster on a 986 MB / 14 M-entity / 231 k-mesh model (100.9 s → 72.5 s)** vs. an over-conservative small-batch cut, and at or faster than the previous fixed-batch behaviour on mid-size models. An optional `batchSizing` override (`ProcessParallelOptions.batchSizing` or the `globalThis.__IFC_LITE_BATCH_SIZING` hook) allows hardware-specific tuning.
  - The subsequent-batch watchdog deadline is now a fixed grace (40 s browser / 25 s desktop), decoupled from file size; the first-batch deadline still scales with size for the single-threaded pre-pass.
  - The binary-split recovery path emits a liveness heartbeat before recursing/re-initialising, and a recovery WASM re-init now replays the pre-built entity index instead of falling back to an O(file) re-scan, closing the secondary silent window.

- [#1106](https://github.com/LTplus-AG/ifc-lite/pull/1106) [`977b41d`](https://github.com/LTplus-AG/ifc-lite/commit/977b41db04a83d912f85cc9167cd564ffcb0aafb) Thanks [@louistrue](https://github.com/louistrue)! - Faster exact CSG kernel (stage 2a): f64 interval tier for `cmp_along` (tri-tri ordering).

  Closes the last plan-flagged float-filter hole on top of the interval-lambda filter: the 1-D ordering of tri-tri crossing points (`cmp_along`) went straight to the I512 tier then BigRational with no interval pre-filter. `interval::cmp_along` (a pure-f64 directed-rounding mirror of `fixed::cmp_along`) now runs first; `tritri.rs` falls to I512/BigRational only on a zero-straddle. Because the interval is outward-rounded (no FMA), a definite sign equals the exact sign and is bit-identical native==wasm==x86_64==aarch64 — manifest constant and snapshots unchanged. Cumulative with the interval-lambda filter: native geometry ~4.2s → ~2.8s.

- [#1105](https://github.com/LTplus-AG/ifc-lite/pull/1105) [`e42b703`](https://github.com/LTplus-AG/ifc-lite/commit/e42b70324a9d5caab23257d52e96df0198d8caa9) Thanks [@louistrue](https://github.com/louistrue)! - Faster exact CSG kernel: cached f64 interval-lambda predicate filter (one canonical kernel).

  Stage 1 of migrating the exact predicate cascade off WASM-emulated wide-integer
  (I512) arithmetic toward the modern "spend the budget in the float filter" design
  (Cherchi/Attene). The exact kernel's hot re-triangulation predicates resolved via
  the cached I512 lambda determinant, which WASM emulates ~hundreds× slower than
  native's hardware path — on opening-dense models that bignum dominated worker CPU.

  The interner now caches a directed-rounding **f64 interval lambda** per point
  (alongside the existing I512 lambda). `orient2d_v`, `cmp_lex_v`, and the interner's
  dedup compare run a pure-f64 interval determinant from it FIRST, falling to the
  exact I512/BigRational tiers only on a genuine zero-straddle. Because the interval
  is outward-rounded (no FMA), a definite sign equals the exact sign and is
  bit-identical across native/wasm/x86_64/aarch64 — the `indirect_sign_manifest`
  constant and the geometry-correctness snapshots are unchanged (determinism
  preserved, no drift, no parallel path).

  Result on ISSUE_068 (opening-dense facade): native geometry 4.2s → 2.9s (−30%,
  benefits the server too), WASM load 46s → 41s. Byte-identical mesh output; full
  geometry suite green (53/53 binaries, manifest + snapshots unchanged). Follow-ups
  extend the same filter to the remaining bignum sites and add a float-expansion
  exact tier for the degenerate tail.

- Updated dependencies [[`4af01aa`](https://github.com/LTplus-AG/ifc-lite/commit/4af01aabe1c669864c3c3d1757789d7de81beaec), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`977b41d`](https://github.com/LTplus-AG/ifc-lite/commit/977b41db04a83d912f85cc9167cd564ffcb0aafb), [`e42b703`](https://github.com/LTplus-AG/ifc-lite/commit/e42b70324a9d5caab23257d52e96df0198d8caa9), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb)]:
  - @ifc-lite/wasm@2.8.1

## 2.6.1

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Client/server alignment fixes:

  - `@ifc-lite/create`: `IfcCreator` now generates spec-valid 128-bit GlobalIds via the canonical `@ifc-lite/encoding` encoder (previously ~94% of generated ids failed `isValidIfcGuid` and silently changed identity on guid→uuid→guid round-trips, e.g. in BCF).
  - `@ifc-lite/export`: schema-downgrade `IFCPROXY` placeholders now carry spec-valid GlobalIds instead of synthetic `PROXY_…` markers.
  - `@ifc-lite/parser`: `extractLengthUnitScale` now mirrors the canonical Rust extractor when an `IfcMeasureWithUnit` ValueComponent is unreadable — defaults the value to 1.0 and still applies the UnitComponent SI-prefix instead of falling through to metres (property scaling can no longer desync from geometry scaling).
  - `@ifc-lite/geometry`: removed the dead legacy worker protocol (`process`/`prepass`/`prepass-fast` messages) — the streaming protocol (`stream-start`/`stream-chunk`/`stream-end` + `prepass-streaming`) is the only path; the wasm `buildPrePassFast` export is gone. Streaming pre-pass loads now apply aggregate void propagation (window/door cuts on aggregated parts) in parity with one-shot loads and the server.
  - `@ifc-lite/server-client`: `ProcessingStats` gains optional `total_csg_failures` / `products_with_failures` fields — the server now reports the same CSG failure diagnostics the browser console shows.

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Client surface alignment (audit follow-ups):

  - `@ifc-lite/server-client`: `ServerConfig.token` sends `Authorization: Bearer` on every request (servers running `IFC_SERVER_API_TOKEN` were unreachable from the TS client); the `ParseResponse` / `ProcessingStats` / `MeshData` mirrors gain the optional fields the Rust server actually serves (`mesh_coordinate_space`, transforms, scan/lookup/preprocess timings, mesh metadata).
  - `@ifc-lite/geometry`: the worker-pool converter now carries `shadingColor` across the worker boundary — GLB "Shading" export no longer degrades on the default (parallel) load path; dead legacy wasm bindings removed (`IfcAPI.parse`, `parseStreaming`, `scanRelevantEntitiesFastBytes`, `MeshCollection.localToWorld`).
  - `@ifc-lite/export`: `assembleStepBytes` deduplicated into `step-serialization` (was copied byte-for-byte in the STEP and merged exporters).

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe)]:
  - @ifc-lite/data@2.0.3

## 2.6.0

### Minor Changes

- [#1024](https://github.com/LTplus-AG/ifc-lite/pull/1024) [`cdc5a78`](https://github.com/LTplus-AG/ifc-lite/commit/cdc5a78af4e6019981f0189ae14b6201d1bdf8a4) Thanks [@louistrue](https://github.com/louistrue)! - One CSG kernel: pure-Rust exact mesh arrangement. The Manifold C++ kernel
  (viewer/WASM) and the legacy in-tree BSP port (server/native) are replaced by a
  single clean-room exact-arithmetic kernel (Cherchi-style indirect predicates)
  that runs identically on native and wasm32 — bit-deterministic across x86_64,
  aarch64 and the browser, with no C++ toolchain in the build.

  No API changes — `processGeometryBatch` and the SDK surface are unchanged.
  Consumers see different (better) triangulations wherever booleans fire:
  openings, clippings and flush recesses now cut watertight through exactly
  coincident/coplanar faces instead of relying on perturbation epsilons, tilted
  flush cuts no longer leave boundary cracks or seam slivers, and deep
  clipping-chain cutters are unioned and subtracted in one arrangement. Geometry
  fingerprints (`geomHash`) for boolean-cut elements change accordingly; the
  compare-models flow is unaffected because both revisions hash in-session with
  the same kernel.

### Patch Changes

- Updated dependencies [[`cdc5a78`](https://github.com/LTplus-AG/ifc-lite/commit/cdc5a78af4e6019981f0189ae14b6201d1bdf8a4)]:
  - @ifc-lite/wasm@2.7.0

## 2.5.1

### Patch Changes

- [#1005](https://github.com/LTplus-AG/ifc-lite/pull/1005) [`9c3042a`](https://github.com/LTplus-AG/ifc-lite/commit/9c3042ad1004877cb6f03349b803a207c3b14ae1) Thanks [@Blogbotana](https://github.com/Blogbotana)! - fix(geometry): cut tilted/profile-section openings with the real mesh ([#977](https://github.com/LTplus-AG/ifc-lite/issues/977))

  Openings on tilted steel members (Tekla channels, tubes, I-beams, gusset plates)
  were cut by the analytic axis-aligned-box clip. The AABB of a tilted thin cutter
  is far larger than the authored cutter, so it over-cut — removing real section
  material and leaving a thin residual wall — and the analytic path also fabricates
  reveal/cap walls in the open profile. This was a project-wide error on every
  tilted member.

  Openings are now routed by a **type-independent geometric test**: when an
  opening's world AABB volume significantly exceeds its actual cutter-solid volume
  (i.e. the cutter is tilted or non-box), it is cut with its **real mesh** via the
  Manifold boolean — exact authored shape, no bounding-box inflation, and the
  kernel's perturbation clears coplanarity with the profile's inner faces/fillets.
  Axis-aligned box openings (AABB ≈ cutter) keep the cheap, deterministic analytic
  clip, so flat slab/wall openings stay stable on CI. Because the test is geometry-
  not type-based, it works regardless of how an exporter labels elements (incl.
  projects that model everything as IfcBuildingElementProxy).

  Also retunes the Manifold cutter perturbation to clear the kernel's host-relative
  coplanarity tolerance.

- Updated dependencies [[`9c3042a`](https://github.com/LTplus-AG/ifc-lite/commit/9c3042ad1004877cb6f03349b803a207c3b14ae1)]:
  - @ifc-lite/wasm@2.6.1

## 2.5.0

### Minor Changes

- [#1025](https://github.com/LTplus-AG/ifc-lite/pull/1025) [`c003017`](https://github.com/LTplus-AG/ifc-lite/commit/c0030175e82f194183b60492c1de34eca6b5d691) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Expose the consumer-configurable tessellation quality ([#976](https://github.com/LTplus-AG/ifc-lite/issues/976)) on the SDK/WASM surface. `IfcAPI.setTessellationQuality('lowest' | 'low' | 'medium' | 'high' | 'highest')` selects the detail level applied by every subsequent `processGeometryBatch` call, and `@ifc-lite/geometry`'s `GeometryProcessor` accepts a `tessellationQuality` constructor option plus a `setTessellationQuality()` runtime setter that forward the level to the main-thread, streaming and worker-pool WASM paths. Unset / `'medium'` reproduces the engine's historical densities byte-for-byte, so existing consumers see no change; lower levels coarsen curved geometry for throughput, higher levels reduce faceting on pipes / cylinders / NURBS at a proportional triangle-count cost.

### Patch Changes

- Updated dependencies [[`c003017`](https://github.com/LTplus-AG/ifc-lite/commit/c0030175e82f194183b60492c1de34eca6b5d691)]:
  - @ifc-lite/wasm@2.6.0

## 2.4.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/wasm@2.5.1

## 2.4.0

### Minor Changes

- [#998](https://github.com/LTplus-AG/ifc-lite/pull/998) [`b6f352f`](https://github.com/LTplus-AG/ifc-lite/commit/b6f352f75e1431cf926eca0dcb3344aead140c2f) Thanks [@louistrue](https://github.com/louistrue)! - Add a 3D **Model / Types** view switch (turns the [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) type geometry into a feature).

  The viewer mesh path (`processGeometryBatch`) now always emits an `IfcTypeProduct`'s `RepresentationMap` geometry, tagging each mesh with a `geometryClass`: `0` = occurrence, `1` = orphan type (no occurrence — buildingSMART annex-E showcase files), `2` = instanced type-library shape (a type linked to an occurrence via `IfcRelDefinesByType`). `MeshDataJs.geometryClass` (wasm) and `MeshData.geometryClass` (`@ifc-lite/geometry`) carry it across the boundary.

  The viewer's Visibility menu gains a Model/Types segmented control. **Model** (default) shows occurrences + orphan types and hides class‑2 type-library shapes — so the AC20/ArchiCAD "duplicate boxes at the wrong position" never appear. **Types** shows the type library (classes 1 + 2 at their map origins) and hides occurrences. The switch re-filters the cached mesh set instantly (no reload) and the choice persists across reloads.

  The native `process_geometry` path is unchanged — it still suppresses instanced-type geometry so server/CLI/SDK exports never duplicate it.

### Patch Changes

- Updated dependencies [[`1effb90`](https://github.com/LTplus-AG/ifc-lite/commit/1effb900edd0a70db75f90839a4cc9f8fecb8d5e), [`b6f352f`](https://github.com/LTplus-AG/ifc-lite/commit/b6f352f75e1431cf926eca0dcb3344aead140c2f), [`35413b9`](https://github.com/LTplus-AG/ifc-lite/commit/35413b9efd0178cff6022f2b1092ac532868d6cd)]:
  - @ifc-lite/wasm@2.4.0

## 2.3.0

### Minor Changes

- [#987](https://github.com/LTplus-AG/ifc-lite/pull/987) [`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c) Thanks [@louistrue](https://github.com/louistrue)! - Model comparison in the viewer ([#924](https://github.com/LTplus-AG/ifc-lite/issues/924)). A new **Compare** panel (Analysis menu)
  lets you pick two loaded models as version A/B, run a comparison, and review
  **added / changed / deleted** elements — colour-coded in 3D (green / yellow /
  red, with unchanged ghosted or hidden) and listed in the panel; clicking a row
  selects and frames the element. A **data / geometry / both** scope toggle
  switches what counts as a change.

  `@ifc-lite/geometry` now surfaces the WASM mesh pass's RTC-invariant per-entity
  geometry fingerprint: `GeometryProcessor.enableGeometryHashes()` turns it on and
  each `MeshData.geometryHash` carries the hash (threaded through the streaming +
  parallel worker paths). This feeds the geometry side of the diff: a moved or
  reshaped element reads as a geometry change, while the global georeferencing
  offset (RTC) does not — the hash is RTC-invariant.

### Patch Changes

- [#946](https://github.com/LTplus-AG/ifc-lite/pull/946) [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0) Thanks [@louistrue](https://github.com/louistrue)! - Fix a batch of verified findings from a full-codebase review (security, correctness,
  data-loss, and resource/memory leaks). Highlights:

  **Security**

  - collab-server: a malformed WebSocket frame no longer crashes the whole process
    (decode is wrapped; a bad frame is rejected/audited instead of throwing).
  - mcp: the local HTTP transport now validates `Host`/`Origin` and no longer sends a
    wildcard `Access-Control-Allow-Origin`, closing a DNS-rebinding/CSRF hole; the
    `AuthScope.modelIds` allowlist is now enforced at model resolution.
  - server-bin: `extractZip` uses `execFileSync` (argv, no shell), removing command
    injection via archive/destination paths.
  - export / sdk / cli / mcp / lists / viewer CSV exporters now neutralize spreadsheet
    formula injection (CWE-1236) consistently.
  - create-ifc-lite: validates the project name (no path traversal) and drops the
    unused `execSync`-based downloader.
  - embed-sdk: inbound `postMessage` now validates `event.origin`.

  **Correctness / data-loss**

  - parser: `lengthUnitScale` survives the worker transport; the nested STEP list
    parser is string-aware (commas/parens inside quoted values no longer mis-split).
  - mutations: deleting a property from a session-created pset and replaying
    `UPDATE_ATTRIBUTE` / `CREATE_PROPERTY_SET` mutations now work.
  - export: merged-export ID remapping no longer rewrites `#N` inside quoted strings.
  - drawing-2d: GPU section cutter triangle upload/readback use correct WGSL std-layout
    offsets and strides.
  - ifcx: cyclic children no longer abort the parse; spatial children round-trip; the
    mesh transform guards a zero/non-finite homogeneous `w`.
  - data / cache: a `NULL` string property value stays `null` instead of becoming `""`.
  - pointcloud, bcf, server-client, query, viewer-core, viewer store/federation: assorted
    decoding, federation-id, and selection-state fixes.

  **Resource / memory leaks**

  - geometry, query (DuckDB), renderer (GPU buffers), collab (federation presence),
    sandbox (host log capture + runtime), mcp (clash mesh cache), server-bin (signal
    listeners), and the viewer renderer on unmount now release resources deterministically.

  **Hardening (apps, not published)**

  - server: a dedicated `server-release` Cargo profile (`panic = "unwind"`) plus a
    `CatchPanicLayer` contain a malformed-IFC parse panic to the offending request
    instead of aborting the whole server.
  - desktop (Tauri): a Content-Security-Policy is set, and unused `shell:*` /
    `fs:allow-write|mkdir|remove` capabilities (and the unused shell plugin) are removed.

  **Second pass** (additional verified findings)

  - collab-server: S3 log load now follows `ListObjectsV2` pagination (no dropped frames);
    awareness frames are size-capped + rate-limited; path-lock verify runs after role/rate-limit;
    the blob route requires auth and `/metrics` can be token-gated.
  - server-bin: downloaded binaries are SHA-256 verified against a release sidecar (fail-closed on
    mismatch, warn-if-absent for older releases).
  - extensions: inner-ring capability check fails _closed_ for unknown namespaces; signing
    canonicalization is now injective (length-prefixed).
  - correctness/leaks: mutations quantity type+unit preserved on replay; `findByProperty` boolean
    comparisons; Parquet REAL columns kept as Float64; blob GC fail-safe on missing `uploadedAt`;
    spatial-hierarchy + codegen cycle guards; BVH NaN edge; bSDD/playground caches bounded;
    point-cloud GPU asset freed on federation error; mcp `parseColor` rejects non-hex; bcf/SVG/STEP
    output escaping; and more.

- Updated dependencies [[`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`90060b7`](https://github.com/LTplus-AG/ifc-lite/commit/90060b7eaad7a07bdab13907c1b52bb24fbc8597)]:
  - @ifc-lite/data@2.0.1
  - @ifc-lite/wasm@2.3.0

## 2.2.0

### Minor Changes

- [#962](https://github.com/LTplus-AG/ifc-lite/pull/962) [`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC surface textures on tessellated geometry ([#961](https://github.com/LTplus-AG/ifc-lite/issues/961)).

  `IfcBlobTexture` (embedded PNG **and** JPEG) and `IfcPixelTexture` (raw pixel
  literals) are now decoded to RGBA8 entirely in Rust (the `png` and
  `jpeg-decoder` crates) and the per-triangle `IfcIndexedTriangleTextureMap` /
  `IfcTextureVertexList` coordinates are emitted as per-vertex UVs in lockstep with
  the flat-shaded tessellation (the authored texture coordinates are used directly,
  mapping the image ~1:1 like the buildingSMART reference; the whole-shell
  orientation flip is mirrored onto the texture indices so UVs stay aligned). The
  decoded RGBA + UVs ride on `MeshData` across the wasm boundary; the WebGPU
  renderer gains a dedicated textured pipeline that uploads the texture and draws
  textured meshes in their own sub-pass, preserving picking, section-clipping and
  flat-shading. The buildingSMART annex-E "tessellated shape with style" boilers
  now render textured instead of flat white.

  All image/texture decoding lives in Rust so the server, CLI and SDK get the same
  result — the browser only uploads the bytes to the GPU. `IfcImageTexture`
  (external URL) remains out of scope (needs an async fetch resolver).

- [#966](https://github.com/LTplus-AG/ifc-lite/pull/966) [`773b508`](https://github.com/LTplus-AG/ifc-lite/commit/773b5086456de3c61bdde8a72dd3d35325e2e995) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(grids): expose structural grids (IfcGrid/IfcGridAxis) in the render frame ([#945](https://github.com/LTplus-AG/ifc-lite/issues/945))

  Resolve `IfcGridAxis` curves through the same placement + unit-scale + RTC
  pipeline the meshes use and emit them in the renderer's Y-up, RTC-subtracted,
  metres world frame, so structural grids overlay streamed geometry by
  construction (no viewer re-implements the placement resolver).

  - New WASM API `parseGridLines(content) -> Float32Array` (flat 3D line-list)
    and `parseGridAxes(content) -> GridAxisCollection` (structured per-axis
    `{ gridId, axisId, tag, start, end }`), mirroring `parseAlignmentLines`.
  - New `@ifc-lite/geometry` `GeometryProcessor.parseGridLines` /
    `parseGridAxes` (returns plain `GridAxis[]`) and a `GridAxis` type.
  - `CoordinateInfo` now also reports `lengthUnitScale` and populates
    `wasmRtcOffset` (the actually-applied RTC offset) directly from the geometry
    pipeline, so any consumer can map externally-resolved geometry into the
    render frame without viewer-side patching.

### Patch Changes

- [#973](https://github.com/LTplus-AG/ifc-lite/pull/973) [`f99666a`](https://github.com/LTplus-AG/ifc-lite/commit/f99666ae028a88f1378422dd20900929f026cd2b) Thanks [@louistrue](https://github.com/louistrue)! - fix(geometry): union segmented-roof clip cutters to stop wall slivers and dropped walls ([#960](https://github.com/LTplus-AG/ifc-lite/issues/960))

  Gable walls trimmed by a segmented roof are authored as deep left-deep
  `IfcBooleanClippingResult(.DIFFERENCE., x, IfcPolygonalBoundedHalfSpace)`
  chains (one cutter per roof plane). Two defects on House.ifc:

  - Walls clipped by 12+ roof planes blew the boolean recursion-depth limit and
    rendered as nothing.
  - Sequentially subtracting abutting roof-segment prisms left a zero-thickness,
    full-height fin on the shared seam — a thin wall sliver poking through the
    roof.

  The chain is now walked iteratively and the cutter prisms are combined with a
  true CSG union before a single subtract, so the seam face is dissolved and the
  depth limit no longer bites. Two guards keep the well-tested per-cutter path
  for full-cross-section clips (duplex.ifc "Party Wall") and reject any union the
  kernel silently under-removes. Output is mm-identical to IfcOpenShell on all
  five reported walls.

- Updated dependencies [[`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719), [`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719), [`f99666a`](https://github.com/LTplus-AG/ifc-lite/commit/f99666ae028a88f1378422dd20900929f026cd2b), [`773b508`](https://github.com/LTplus-AG/ifc-lite/commit/773b5086456de3c61bdde8a72dd3d35325e2e995)]:
  - @ifc-lite/wasm@2.2.0

## 2.1.0

### Minor Changes

- [#889](https://github.com/LTplus-AG/ifc-lite/pull/889) [`32c2f01`](https://github.com/LTplus-AG/ifc-lite/commit/32c2f014c668b97247d6cec236e53d1573201662) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcAlignment` as a thin centerline **line** instead of a triangulated
  ribbon, matching how IfcGrid axes and IfcAnnotation curves draw.

  `IfcAlignment` carries its geometry in the `Axis` curve (`IfcAlignmentCurve` or
  `IfcPolyline`), not a `Representation`. Previously the streaming batch mesher
  routed it through the whole-element `IfcAlignmentProcessor`, which sampled the
  directrix into a thin solid ribbon strip — visually wrong for what is a
  centerline. Now the alignment is sampled straight into a line-list overlay:

  - **`@ifc-lite/wasm`** gains `IfcAPI.parseAlignmentLines(content)`, which walks
    every `IfcAlignment`, resolves its `Axis` directrix, samples the centerline
    (1 file-unit station spacing, adaptive cap at 5000 samples) and returns a flat
    `Float32Array` of 3D line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in the
    renderer's Y-up, RTC-subtracted, metres world space — the same frame the mesh
    pipeline produces, so the line lands on the same ground as the terrain.
  - **`@ifc-lite/geometry`** surfaces it as `GeometryProcessor.parseAlignmentLines`.
  - **`@ifc-lite/renderer`** gains `uploadAlignmentLines3D` / `clearAlignmentLines3D`,
    drawing the centerline through the existing line pipeline (separate buffer).

  The batch mesher no longer special-cases `IfcAlignment` into the ribbon
  processor (reverted to the prior skip), so alignments are lines-only — never
  both. In the viewer the centerline renders whenever a model carries an
  alignment (no toggle).

  Regression coverage: `alignment_lines` unit tests in
  `rust/wasm-bindings/src/api/alignment_lines.rs` pin the contract — a planar
  polyline alignment emits an even-count line-list whose start maps to the
  renderer origin and whose extent matches the directrix, and a file with no
  alignment emits an empty array.

### Patch Changes

- Updated dependencies [[`175f8e3`](https://github.com/LTplus-AG/ifc-lite/commit/175f8e3ed93acba35f2efcb57993dd137ff7a241), [`32c2f01`](https://github.com/LTplus-AG/ifc-lite/commit/32c2f014c668b97247d6cec236e53d1573201662)]:
  - @ifc-lite/wasm@2.1.0

## 2.0.0

### Major Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Remove unused public exports that had zero consumers anywhere in the monorepo (coordinated breaking change). Each was verified against internal code, the other apps, the examples, the scaffolding templates, and the docs before removal.

  - **@ifc-lite/geometry**: drop `LODGenerator` / `LODConfig` / `LODMesh` (`lod.ts`), `DEFAULT_MATERIALS` / `getDefaultColor` / `getDefaultMaterialColor` / `MaterialColor` (`default-materials.ts`), and `calculateDynamicBatchSize`.
  - **@ifc-lite/parser**: drop `StyleExtractor` (and its `IFCMaterial` / `StyleMapping` types) and `OpfsSourceBuffer`.
  - **@ifc-lite/data**: drop `isBuildingLikeSpatialTypeName` — the enum-based `isBuildingLikeSpatialType` and the other spatial-type predicates stay.
  - **@ifc-lite/extensions**: drop `slugify` and `suggestedExtensionId`; the sibling id helpers (`suggestedCommandId`, `flavorImportedId`, `flavorMergedId`, `DEFAULT_FLAVOR_ID`) are retained.
  - **@ifc-lite/wasm**: drop the debug-only `debugProcessEntity953` / `debugProcessFirstWall` methods and the never-wired `scanEntityIndexShard` (Path C sharded-scan) export.

  Also removes the dead `ifc-lite-engine` crate (no workspace dependents) and the no-op `serde` feature on `ifc-lite-core` (it gated no code).

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/wasm@2.0.0
  - @ifc-lite/data@2.0.0

## 1.19.0

### Minor Changes

- [#688](https://github.com/LTplus-AG/ifc-lite/pull/688) [`d0ba541`](https://github.com/LTplus-AG/ifc-lite/commit/d0ba541dda3936b985c2189fbca4300cbb89df91) Thanks [@louistrue](https://github.com/louistrue)! - Add GLB export dialog with colour-source selection and visibility
  filtering (PR [#688](https://github.com/LTplus-AG/ifc-lite/issues/688)).

  The new `GLBExportDialog` in the viewer replaces the inline GLB
  export handler in `MainToolbar` with a dedicated dialog. Features:

  - **Model picker** for federated multi-model scenes.
  - **Colour source** selector: "Rendering" (the apparent display
    colour — `IfcSurfaceStyleRendering.DiffuseColour` if authored,
    falling back to `IfcSurfaceStyleShading.SurfaceColour`) or
    "Shading" (the raw `SurfaceColour`, only available when the file
    authored a distinct `DiffuseColour`).
  - **Visible-only filter** that respects the viewer's hidden /
    isolated entity sets. Mesh-vs-set comparison runs in global ID
    space so federated models with non-zero `idOffset` filter
    correctly.
  - **Metadata inclusion** toggle for IFC GlobalId / type / name
    side-tables.

  Pipeline changes underneath:

  - `MeshData` / `MeshDataJs` carry an optional `shadingColor`
    alongside `color`. The Rust styling module now extracts both
    `IfcSurfaceStyleRendering.DiffuseColour` (rendering) and
    `IfcSurfaceStyleShading.SurfaceColour` (shading) in a single
    pre-pass and returns them as separate maps; `shadingColor` is
    only populated when it actually differs from the rendering
    colour, so memory cost stays sparse on the common case.
  - The streaming geometry path
    (`convertMeshCollectionToBatch`) and the worker collector
    (`IfcLiteMeshCollector`) both copy `shadingColor` end-to-end so
    the dialog's "Shading" source works on every load path, not just
    the batch path.
  - `GLTFExporter` gains `colorSource`, `visibleOnly`,
    `hiddenEntityIds`, and `isolatedEntityIds` options. Visibility
    filtering compares mesh `expressId` (global) against the dialog-
    supplied sets (also global) — no offset arithmetic in the
    exporter.

### Patch Changes

- Updated dependencies [[`b0b19ad`](https://github.com/LTplus-AG/ifc-lite/commit/b0b19ad2ea205813e599cac02c964ecdb315c6b5), [`b0b19ad`](https://github.com/LTplus-AG/ifc-lite/commit/b0b19ad2ea205813e599cac02c964ecdb315c6b5), [`d0ba541`](https://github.com/LTplus-AG/ifc-lite/commit/d0ba541dda3936b985c2189fbca4300cbb89df91)]:
  - @ifc-lite/wasm@1.18.0

## 1.18.5

### Patch Changes

- [#679](https://github.com/louistrue/ifc-lite/pull/679) [`a376179`](https://github.com/louistrue/ifc-lite/commit/a376179aa40e3f8f8550cd449fd114d5f4939217) Thanks [@louistrue](https://github.com/louistrue)! - Fix consumer build failure when bundling `@ifc-lite/geometry` without
  `@ifc-lite/wasm-threaded` installed (issue #676). The published
  `dist/geometry-controller.worker.js` used to carry a static
  `import init, { initSync, IfcAPI, initThreadPool } from '@ifc-lite/wasm-threaded'`
  which Turbopack / webpack / Vite all follow during worker chunking —
  the optional peer-dep flag added in #665 only suppresses `pnpm install`
  warnings, not bundler resolution. Consumers on Next 16 + Turbopack hit
  `Module not found: Can't resolve '@ifc-lite/wasm-threaded'`.

  The threaded bundle is intentionally workspace-only (see
  `packages/wasm-threaded/package.json` `_intent`; the production path
  uses the single-threaded `@ifc-lite/wasm` and the controller is kept as
  latent infrastructure per
  `docs/architecture/single-controller-rayon-design.md` §12). Resolution
  splits across build steps:

  - **Source** keeps the static `import … from '@ifc-lite/wasm-threaded'`
    so the workspace build (Vite alias →
    `packages/wasm-threaded/pkg/ifc-lite.js`) still resolves the
    controller-path opt-in correctly. Vite only honors aliases for
    statically-analyzable specifiers, and the viewer toggles the
    controller path via `localStorage['ifc-lite:single-controller']='1'`.
  - **Published dist** is post-processed by
    `scripts/transform-controller-worker-dist.mjs` after `tsc`. The
    transform replaces the static line with module-level `let` bindings
    plus a lazy `await import(<runtime-built-specifier>)` loader, and
    injects an `await __loadThreadedModule()` at the top of the `init`
    handler. Consumer bundlers no longer see `@ifc-lite/wasm-threaded` as
    a build-time dependency.

  A new `geometry-controller-dist.test.ts` regression test pins both
  halves of the contract — no static import in dist, and the lazy loader
  is present.

## 1.18.4

### Patch Changes

- [#672](https://github.com/louistrue/ifc-lite/pull/672) [`d24466f`](https://github.com/louistrue/ifc-lite/commit/d24466fb7d2ab754ae105981113fe3d5bb67c9e8) Thanks [@louistrue](https://github.com/louistrue)! - Document the Vite `worker.format: 'es'` config requirement (the actual
  root cause of #666 for geometry consumers — ESM workers are not Vite's
  default and the package can't ship around that) and add an optional
  `ProcessParallelOptions.wasmUrls` escape hatch so consumers whose
  bundler doesn't transform `new URL('ifc-lite_bg.wasm', import.meta.url)`
  inside the worker — or who serve the wasm from a different origin
  (CDN, Tauri custom protocol, etc.) — can pass an explicit URL. The
  workers forward it to wasm-bindgen's documented `init(url)` parameter.
  Default behaviour is unchanged: Vite + webpack 5 consumers who already
  worked continue to work without setting `wasmUrls`.

## 1.18.3

### Patch Changes

- [#667](https://github.com/louistrue/ifc-lite/pull/667) [`8048ee4`](https://github.com/louistrue/ifc-lite/commit/8048ee411d770255c3e6fcf6a5d9f0369dc16b2f) Thanks [@louistrue](https://github.com/louistrue)! - Drop runtime dependency on the private `@ifc-lite/wasm-threaded` workspace package. Previously published `@ifc-lite/geometry` manifests pointed at `@ifc-lite/wasm-threaded@0.1.0`, which is intentionally non-publishable, causing `npm install @ifc-lite/geometry` to fail. The threaded bundle is only imported by the single-controller worker behind a feature flag and is always supplied via a host bundler alias, so it now lives in `devDependencies` with an optional `peerDependency` documenting the alias contract.

## 1.18.2

### Patch Changes

- [#656](https://github.com/louistrue/ifc-lite/pull/656) [`384efaa`](https://github.com/louistrue/ifc-lite/commit/384efaaaee45cd6f36d3a107899b3b4106143c9a) Thanks [@maxkrut](https://github.com/maxkrut)! - Reject overlapping WASM streaming geometry runs with a controlled JavaScript error before re-entering the processor.

- [#633](https://github.com/louistrue/ifc-lite/pull/633) [`7b70805`](https://github.com/louistrue/ifc-lite/commit/7b70805632627a6e4351b1735479be18390c8b21) Thanks [@maxkrut](https://github.com/maxkrut)! - Fix published worker URLs to reference the emitted JavaScript file.

  `@ifc-lite/geometry` starts parallel geometry processing by constructing
  module workers from `geometry-parallel`. The published npm package includes
  `dist/geometry.worker.js`, but `dist/geometry-parallel.js` still points at
  `./geometry.worker.ts`, so consumers can fail to load the worker at runtime.

  Keep source worker URLs pointing at TypeScript files for in-repo Vite builds,
  and extend the post-build rewrite so published `dist/index.js` and
  `dist/geometry-parallel.js` point at the emitted JavaScript worker files.

## 1.18.1

### Patch Changes

- [#644](https://github.com/louistrue/ifc-lite/pull/644) [`6f052c3`](https://github.com/louistrue/ifc-lite/commit/6f052c309a99edd1d9a6925d44bbc2aed6cd10a5) Thanks [@louistrue](https://github.com/louistrue)! - Add "Merge Multilayer Walls" load-time toggle (issue #540).

  When enabled, every `IfcBuildingElementPart` whose `IfcRelAggregates`
  parent wall (a) has its own `Representation` and (b) is sliceable in
  `MaterialLayerIndex` is suppressed during geometry emission. The parent
  wall's single swept solid keeps the per-layer sub-mesh colouring via the
  existing slicer, so the visual result on multilayer walls is the same as
  the layered render — but with one mesh per wall instead of N per-layer
  parts. Designed for large Revit-exported models where the per-layer
  extrusions inflate vertex counts beyond what the viewer can handle.

  New JS surface on `IfcAPI`:

  ```ts
  setMergeLayers(enabled: boolean): void
  ```

  Defaults to `false`. Honoured by `parseMeshes`, `parseMeshesSubset`,
  `parseMeshesAsync`, `parseMeshesInstanced`, `parseMeshesInstancedAsync`,
  `processGeometryBatch`, and `processGeometryBatchParallel`. The batch
  paths cache the parts-to-skip set on `IfcAPI` so workers build it once
  per content and reuse across every batch; the cache is cleared by
  `clearPrePassCache` and by `setMergeLayers`.

  Voids stay correct: `propagate_voids_to_parts` already copies the
  parent wall's `IfcRelVoidsElement` references onto its layer parts in
  the same pass that builds the part → parent map, so windows and doors
  still cut through the merged solid.

- Updated dependencies [[`1d6e99b`](https://github.com/louistrue/ifc-lite/commit/1d6e99bb23f67e20a192f362ba65ee73a8180f69), [`b6e83d3`](https://github.com/louistrue/ifc-lite/commit/b6e83d3ac4f04fe7c439bf282a25963c6db0b909), [`6f052c3`](https://github.com/louistrue/ifc-lite/commit/6f052c309a99edd1d9a6925d44bbc2aed6cd10a5), [`b8a8206`](https://github.com/louistrue/ifc-lite/commit/b8a82062c4392d05224561dda8a2767a8b7b1857)]:
  - @ifc-lite/wasm@1.16.10

## 1.18.0

### Minor Changes

- [#629](https://github.com/louistrue/ifc-lite/pull/629) [`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599) Thanks [@louistrue](https://github.com/louistrue)! - **Parse IFC off the main thread.** The browser viewer now runs `IfcParser.parseColumnar`
  inside a dedicated `WorkerParser` worker that shares the source bytes via
  `SharedArrayBuffer` with the existing geometry workers. Parse and geometry
  streaming run in parallel without contending for main-thread time, cutting
  upload-to-interactive wall-clock by roughly 2× on medium-to-large files.

  New public APIs:

  - `@ifc-lite/parser`

    - `WorkerParser` (browser-only, exported from `@ifc-lite/parser/browser`)
    - `data-store-transport`: `toTransport(store)` / `fromTransport(payload, source)`
      plus the `DataStoreTransport` payload type. Lets any consumer ship a
      fully-typed `IfcDataStore` across a `postMessage` boundary with the
      typed-array buffers in the transfer list and closures rebuilt on receipt.

  - `@ifc-lite/data`

    - `entityTableFromColumns` / `entityTableToColumns`
    - `propertyTableFromColumns` / `propertyTableToColumns`
    - `quantityTableFromColumns` / `quantityTableToColumns`
    - `relationshipGraphFromColumns` / `relationshipGraphToColumns`
    - `relationshipEdgesFromColumns`, `relationshipGraphFromEdges`, `buildCSR`
    - `StringTable.fromArray(strings)`
    - `EntityTable.rawTypeName` is now exposed (optional column) so the
      unknown-type display fallback round-trips through column transports.

  - `@ifc-lite/geometry`

    - `processParallel(buffer, coordinator, sharedRtcOffset?, existingSab?, options?)`:
      `existingSab` lets the geometry workers reuse a SAB the caller already
      populated. The new fifth argument is `ProcessParallelOptions` with:
      - `onEntityIndex(ids, starts, lengths)`: invoked once the streaming
        pre-pass has built the entity index. Hosts forward the SAB-shared
        columns to `WorkerParser.setEntityIndex(...)` so the parser skips
        its own ~10 s WASM scan.
      - `useSingleController`: opt-in (off by default) to the experimental
        single-controller + wasm-bindgen-rayon path. See
        `docs/architecture/single-controller-rayon-design.md` §12 for the
        post-mortem on when this helps and when it regresses.
    - `GeometryProcessor.processParallel` and `processAdaptive` accept the
      same options to plumb them through.
    - `StreamingGeometryEvent` gains a `workerMemory` variant carrying
      per-worker WASM heap + mesh-byte counts for memory accounting.

  - `@ifc-lite/parser` (additions on top of the worker entry above)
    - `WorkerParser.setEntityIndex(ids, starts, lengths)`: hand a pre-built
      entity index to the worker's `IfcAPI`. Pairs with the geometry
      pre-pass's `onEntityIndex` callback above.
    - `WorkerParserOptions.waitForEntityIndex`: when true, the worker blocks
      its WASM scan until `setEntityIndex` arrives (60 s watchdog falls
      back to the regular scan if it never does).
    - `IfcParser.parseColumnar`: signature widened to accept
      `ArrayBuffer | SharedArrayBuffer` (was `ArrayBuffer`); the SAB-backed
      parser worker no longer needs an `as unknown as ArrayBuffer` cast.

  The viewer auto-falls back to the in-process `IfcParser` when
  `crossOriginIsolated` is `false` or the worker spawn throws, so behavior is
  unchanged in environments without SAB.

### Patch Changes

- [#637](https://github.com/louistrue/ifc-lite/pull/637) [`2334993`](https://github.com/louistrue/ifc-lite/commit/2334993827839b9f5b96ca8008c49543fb597660) Thanks [@louistrue](https://github.com/louistrue)! - Fix `Could not resolve entry module "geometry.worker.ts"` when bundling the
  published `@ifc-lite/geometry` package with Vite/Rollup.

  `src/geometry-parallel.ts` constructs module workers via
  `new Worker(new URL('./geometry.worker.ts', import.meta.url), ...)`. The post-
  build step in `package.json` rewrites those `.ts` URLs to `.js` so the npm
  tarball ships URLs that point at the emitted file — but the rewrite was only
  applied to `dist/index.js`, and the worker URLs live in `dist/geometry-parallel.js`.
  Consumers like the `create-ifc-lite` Vite templates therefore tried to load a
  `.ts` worker entry that is not present in the tarball and the build failed.

  Apply the rewrite to every `.js` file in `dist/`, leaving the source TypeScript
  URL unchanged so in-repo Vite builds keep resolving the worker from source.

- [#641](https://github.com/louistrue/ifc-lite/pull/641) [`ba7553a`](https://github.com/louistrue/ifc-lite/commit/ba7553af693939896a840074999b5f6806a94815) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcReinforcingBar` stirrup rendering (issue #631, sample
  `IfcReinforcingBar.ifc`).

  `IfcSweptDiskSolid` directrixes that use `IfcIndexedPolyCurve` over
  `IfcCartesianPointList3D` (typical for stirrups and other bent rebar that
  lives outside the XY plane) used to fall back to a 2D parser that read x/y
  from indices 0–1 and silently dropped the Z coordinate. The stirrup
  collapsed onto z=0 and the resulting tube was a flat near-degenerate line.

  The 3D curve dispatcher now has a native arm for `IfcIndexedPolyCurve` that
  reads `IfcCartesianPointList2D` (z=0) or `IfcCartesianPointList3D` verbatim
  and fits `IfcArcIndex` segments using a circumcircle in the plane of their
  three control points. Straight schema conformance — no spec deviation.

  The second sample on the issue (`Rebar2.ifc`) was already rendering its
  directrix correctly under the existing segment-index trim path; no change
  needed there.

- Updated dependencies [[`8408c88`](https://github.com/louistrue/ifc-lite/commit/8408c88c4c0a1e848fade6c60474952eca1a4149), [`ba7553a`](https://github.com/louistrue/ifc-lite/commit/ba7553af693939896a840074999b5f6806a94815), [`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599)]:
  - @ifc-lite/wasm@1.16.9
  - @ifc-lite/data@1.17.0

## 1.17.1

### Patch Changes

- [#630](https://github.com/louistrue/ifc-lite/pull/630) [`5439cce`](https://github.com/louistrue/ifc-lite/commit/5439cce34edaff1c050ce8975a330163167df6fd) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcExtrudedAreaSolidTapered` (issue #628).

  Tapered extrusions (e.g. beams or columns whose cross-section transitions
  between a `SweptArea` profile at the base and an `EndSweptArea` profile at
  `Depth`) were recognised by the parser but silently skipped by the geometry
  engine, so the elements never appeared in the viewer.

  The Rust geometry crate now ships:

  - `extrude_profile_lofted` in `extrusion.rs` — generates caps from each
    profile's own triangulation and stitches the side walls 1:1, resampling
    the shorter outer loop by arc length when authoring tools emit profiles
    with mismatched vertex counts. Side normals are computed from the actual
    3D quad so sloped faces shade correctly.
  - `ExtrudedAreaSolidTaperedProcessor` registered alongside the existing
    `ExtrudedAreaSolidProcessor`. Falls back to a uniform extrusion if
    `EndSweptArea` is missing so malformed files still render.
  - `IfcExtrudedAreaSolidTapered` is now accepted by `profile_extractor`
    (used by 2D drawing projection) and the `IfcMappedItem` dispatcher.

  Out of scope for this patch and called out for follow-up:
  `IfcRevolvedAreaSolidTapered`, plus tapered solids participating in
  `IfcBooleanClippingResult` / openings / material-layer slicing.

- Updated dependencies [[`7c85376`](https://github.com/louistrue/ifc-lite/commit/7c853760ef96e6f0f88ebdc29c17aefae724ff43)]:
  - @ifc-lite/data@1.16.0

## 1.17.0

### Minor Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Phase 0 of full point cloud loading: render the buildingSMART IFCx
  pointcloud samples (`pcd::base64`, `points::array`, `points::base64`).

  - New `@ifc-lite/pointcloud` package: renderer-agnostic decoders for PCD
    (ASCII / binary / binary_compressed via inline LZF) and the two inline
    IFCx point schemas. Pure TS, no three.js, no WebGPU.
  - `@ifc-lite/geometry` adds `PointCloudAsset` and `GeometryResult.pointClouds`.
  - `@ifc-lite/ifcx` adds `extractPointClouds()` and surfaces decoded scans
    on `IfcxParseResult.pointClouds`. The mesh extractor is unchanged.
  - `@ifc-lite/parser` re-exports the new `PointCloudExtraction` type.
  - `@ifc-lite/renderer` gains a WGSL `topology: 'point-list'` pipeline,
    per-asset GPU buffers, and `Renderer.setPointClouds()` /
    `Renderer.addPointClouds()`. Points share the depth buffer and section
    plane state with the triangle pipeline.

### Patch Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Address CodeRabbit + Codex review feedback on PR #608.

  Critical visual / correctness fixes:

  - Point splats rendered ~2× too large because the shader treated the
    user-facing `pointSizePx` (diameter) as the splat radius. Fixed in
    both the live splat shader and the picker shader so click targets
    match the rendered disc.
  - Routed every detected point-cloud format (`ply`, `pcd`, `e57`) through
    the streaming ingest in both `useIfcLoader` (single-file drop) and
    `useIfcFederation` (multi-file). Previously only `las/laz` got the
    pointcloud branch; `ply/pcd/e57` fell through into the IFC STEP path.
  - Federation: applied `idOffset` to `geometryResult.pointClouds` too so
    multi-pointcloud-model loads don't collide on local `expressId`.
  - `expressId` defaulted to `1` on every ingest, so multiple inline LAS
    loads collided. Now uses a process-local synthetic counter.
  - E57 integer color channels are commonly u16 (0..65535); reader was
    forcing u8 reads, distorting RGB. Now picks element width from the
    declared min/max range.
  - PCD `applyStride` preserved positions + colors but dropped intensity
    and classification, so those color modes silently broke on files
    past the 25M-point downsample cap.
  - Inline `uploadAssetToGpu` forwards `intensities` + `classifications`
    (added to `PointCloudAsset.chunk` shape).
  - Model bounds recomputed after `removePointCloudAsset` /
    `clearPointClouds` — previously stayed oversized, breaking
    fit-to-view and section sliders.
  - `usePointCloudLifecycle` disposes a model's GPU asset when the model
    stays in the store but its `pointCloudHandleId` changes (re-stream of
    the same file used to leak the old handle).
  - `resetViewerState` now clears the point-cloud slice runtime fields so
    loading a new file doesn't inherit the previous file's color mode /
    size / EDL state.

  Correctness / robustness:

  - `streamPointCloud`'s host now closes the source on probe + onOpen
    failures (single try/finally wrapping the whole open-and-decode
    flow), so worker-backed sources don't leak the decoder on parse
    errors or aborts.
  - `worker-client.close()` clears cached `info`; subsequent `open()`
    actually re-opens instead of returning stale info next to a null
    `sourceId`.
  - `LasStreamingSource.open()` and `LazStreamingSource.open()` are
    atomic on failure: state is committed only after every step
    succeeds, so a retry rerruns the probe + RGB-scale detection
    cleanly. LAZ also frees malloc'd wasm pointers in the catch path.
  - PLY decoder rejects files where `vertex` isn't the first element
    (decoder reads from `header.bodyOffset`; non-leading vertex would
    silently produce garbage).
  - `decodePointsArray` validates each `colors[i]` is a `[r,g,b]` triple
    before indexing, so malformed schemas fail with a clear message.
  - `useIfcLoader` LAS/LAZ/PLY/PCD/E57 branch is guarded by
    `loadSessionRef` on both error and success paths so a newer load can
    replace an in-flight one without overwriting the newer model state;
    stale renderer handle is freed.

  Critical webhook fixes:

  - `ViewportOverlays.tsx` had three imports between executable code;
    hoisted them above the `const isDesktop = isTauri()` declaration.
  - `edl-pass.ts` used `0u` for `texture_depth_multisampled_2d`'s
    `sample_index`; WGSL spec requires `i32`.
  - `pcd.test.ts` switched from `__dirname` to
    `fileURLToPath(import.meta.url)` so it works outside vitest's
    CommonJS-compat shim.

  UX polish:

  - `PointCloudPanel` toggle buttons expose `aria-pressed` so screen
    readers announce the active option.
  - `pointCloudSlice` setters reject `NaN`/`Infinity` (Math.min/max
    passes them through unchanged).
  - `BlobByteSource.read` clamps a negative `start` to `0`.
  - File-dialog filters split GLB out of the IFC bucket into a "Mesh
    Files" group.

  The flattenMatrix transpose flagged in the review is actually correct
  for USD's row-major-with-translation-in-row-3 convention (verified by
  inspecting the Point_Cloud_S1 sample's transform; the rendered scan is
  at the right world position). Added a clarifying comment so future
  reviewers don't reach for the wrong fix.

## 1.16.6

### Patch Changes

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Add the `bim.store.*` namespace — high-level editing of an already-parsed
  `IfcDataStore` via the existing mutation overlay. Closes the merge-roundtrip
  gap from #592 (you can edit `IfcRectangleProfileDef.XDim` or drop a fresh
  `IfcColumn` into a model without round-tripping through a script + re-parse).

  **`@ifc-lite/mutations`** — new `StoreEditor` facade plus four
  `MutablePropertyView` extensions: positional-attribute mutations, overlay
  entity creation/deletion (with watermark seeding), and three helpers used by
  the viewer's undo/redo (`removePositionalMutation`, `restoreFromTombstone`,
  `restoreNewEntity`).

  **`@ifc-lite/create`** — new `in-store/` module: `addColumnToStore` builds a
  12-entity IfcColumn sub-graph (placement, profile, extruded solid,
  representation, product shape, rel-contained-in-spatial-structure) anchored
  to a target `IfcBuildingStorey`. `resolveSpatialAnchor` walks the parsed
  store to find the IfcOwnerHistory, the 'Body' representation context, and
  the storey's local placement.

  **`@ifc-lite/sdk`** — new `StoreNamespace` exposed as `bim.store` on
  `BimContext`. Methods: `addEntity`, `removeEntity`, `setPositionalAttribute`,
  `addColumn`. Backed by `StoreBackendMethods` on `BimBackend`; the
  `RemoteBackend` proxy round-trips them through the transport.

  **`@ifc-lite/sandbox`** — `bim.store.*` is bridged into the QuickJS sandbox
  with full TypeScript types via `bim-globals.d.ts` and an LLM cheat sheet in
  the system prompt. Gated on a new `store: true` permission (default
  `false`, mirrors the existing `mutate` permission pattern).

  **`@ifc-lite/cli`** — `HeadlessBackend.store` is now functional (was a
  no-op before). Scripts run via the CLI can edit a parsed model and export it
  with mutations applied.

  **`@ifc-lite/viewer`** — three new UI surfaces:

  - Raw STEP tab in `PropertiesPanel` — lists every positional STEP argument
    with an inline pen-icon editor for scalar values (numbers, refs, enums,
    null). Mutated rows show a purple dot and tinted background.
  - `EntityContextMenu` gains "Delete entity" (red, calls `removeEntity`
    with toast + undo support) and "Add column here…" (emerald, only enabled
    when the right-clicked entity is an `IfcBuildingStorey`).
  - `AddColumnDialog` modal — storey picker sorted by elevation, position
    (storey-local metres), cross-section, height, name, optional collapsible
    for Description/ObjectType/Tag. Anchor-resolution failures surface
    inline, not as thrown exceptions.

  Plus four new actions on `mutationSlice` (`setPositionalAttribute`,
  `removeEntity`, `addColumn`, dialog open/close) backed by per-model
  `StoreEditor` caches, with undo/redo wired for `UPDATE_POSITIONAL_ATTRIBUTE`,
  `CREATE_ENTITY`, and `DELETE_ENTITY`.

  **`@ifc-lite/parser`** — `package.json` `exports` re-ordered to put `types`
  before `import` so downstream consumers using TS5 `nodenext` resolution
  pick up the type declarations.

  **`@ifc-lite/geometry`** — re-exports `MetadataBootstrapEntitySummary` and
  `MetadataBootstrapSpatialNode` from the package index (used by viewer
  desktop services).

  **`@ifc-lite/renderer`** — `GPUBufferDescriptor` ambient declaration gains
  `mappedAtCreation?: boolean`. Internal change; the renderer was already
  using it at runtime to skip a Mojo IPC round-trip on Chrome/Dawn.

- Updated dependencies [[`945bb30`](https://github.com/louistrue/ifc-lite/commit/945bb30061ca044f4a51001f7299c17350ce99cf), [`18c6a37`](https://github.com/louistrue/ifc-lite/commit/18c6a37f1cc1426daa32ee60457dd0580a5257f5)]:
  - @ifc-lite/wasm@1.16.7

## 1.16.5

### Patch Changes

- [#519](https://github.com/louistrue/ifc-lite/pull/519) [`643b30f`](https://github.com/louistrue/ifc-lite/commit/643b30ff031d389fe0cb1caf7de6989d79629e4b) Thanks [@louistrue](https://github.com/louistrue)! - Fix geometry processing hang on models with 500K+ geometry elements

  Cache entity index from buildPrePassOnce and reuse it across processGeometryBatch calls, eliminating redundant full-file scans. Cap batch count at 30 to prevent excessive per-batch overhead for models with very high geometry element counts.

- Updated dependencies [[`643b30f`](https://github.com/louistrue/ifc-lite/commit/643b30ff031d389fe0cb1caf7de6989d79629e4b)]:
  - @ifc-lite/wasm@1.16.4

## 1.16.4

### Patch Changes

- [#503](https://github.com/louistrue/ifc-lite/pull/503) [`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc) Thanks [@louistrue](https://github.com/louistrue)! - Improve the native geometry bridge so desktop/native streaming emits the same incremental mesh contract as the web viewer, including IFC type metadata on native batches.

- [#526](https://github.com/louistrue/ifc-lite/pull/526) [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e) Thanks [@louistrue](https://github.com/louistrue)! - Support color-merged GPU batches with per-vertex entityIds, reduce desktop native streaming overhead, and remove debug console statements.

- [#503](https://github.com/louistrue/ifc-lite/pull/503) [`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc) Thanks [@louistrue](https://github.com/louistrue)! - Add native desktop streaming telemetry hooks so sibling desktop loads can capture Rust-to-JS first-batch timings and write structured benchmark reports without changing the viewer mesh contract.

- [#503](https://github.com/louistrue/ifc-lite/pull/503) [`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc) Thanks [@louistrue](https://github.com/louistrue)! - Add a native desktop file-path geometry streaming path so very large IFC files do not need to be copied through browser memory and Tauri IPC before processing.

- Updated dependencies [[`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e)]:
  - @ifc-lite/wasm@1.16.3

## 1.16.3

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Add CesiumJS 3D Tiles integration with synchronized camera controls, and expose renderer camera state for external consumers.

- [#502](https://github.com/louistrue/ifc-lite/pull/502) [`05fd49f`](https://github.com/louistrue/ifc-lite/commit/05fd49f3fded214c5c5f59c61b0b55fcb7457f7b) Thanks [@louistrue](https://github.com/louistrue)! - Fix large direct `GeometryProcessor.processStreaming()` and `processInstancedStreaming()` calls by switching oversized IFC inputs to the existing byte-based WASM pre-pass and batch pipeline instead of decoding the entire file into a single JavaScript string first, and expose the supporting byte-based instanced batch API from `@ifc-lite/wasm`.

- Updated dependencies [[`05fd49f`](https://github.com/louistrue/ifc-lite/commit/05fd49f3fded214c5c5f59c61b0b55fcb7457f7b), [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162)]:
  - @ifc-lite/wasm@1.16.2
  - @ifc-lite/data@1.15.2

## 1.16.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`7a1aeb7`](https://github.com/louistrue/ifc-lite/commit/7a1aeb7fabdb4b9692d02186fe4254fc561bece4), [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/wasm@1.16.1
  - @ifc-lite/data@1.15.1

## 1.16.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0

## 1.16.0

### Minor Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Add LOD geometry generation, profile projection for 2D drawings, and streaming server integration

### Patch Changes

- Updated dependencies [[`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0)]:
  - @ifc-lite/wasm@1.16.0

## 1.15.0

### Minor Changes

- [#439](https://github.com/louistrue/ifc-lite/pull/439) [`a672eec`](https://github.com/louistrue/ifc-lite/commit/a672eec196ec77b0229b0953f9a1b59991f814a6) Thanks [@louistrue](https://github.com/louistrue)! - Add Web Worker parallel geometry processing. Pre-pass runs once on a dedicated worker, then geometry is split across multiple workers using SharedArrayBuffer for zero-copy file sharing. Disable wasm-bindgen-rayon initThreadPool (incompatible with Vite production builds). Switch from async streaming to optimized single-call processing for maximum throughput.

### Patch Changes

- Updated dependencies [[`a672eec`](https://github.com/louistrue/ifc-lite/commit/a672eec196ec77b0229b0953f9a1b59991f814a6)]:
  - @ifc-lite/wasm@1.15.0

## 1.14.4

### Patch Changes

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix large model loading with streaming columnar parser, inline scan worker, and improved geometry bridge. Refactor relationship graph for better memory efficiency and add spatial index builder utilities.

- [#412](https://github.com/louistrue/ifc-lite/pull/412) [`f0da00c`](https://github.com/louistrue/ifc-lite/commit/f0da00c162f2713ed9144691d52c75a21faa18dd) Thanks [@louistrue](https://github.com/louistrue)! - Refactor void clipping helpers, material styling, and submesh color resolution for improved readability and maintainability.

- Updated dependencies [[`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515), [`f0da00c`](https://github.com/louistrue/ifc-lite/commit/f0da00c162f2713ed9144691d52c75a21faa18dd)]:
  - @ifc-lite/data@1.14.5
  - @ifc-lite/wasm@1.14.5

## 1.14.3

### Patch Changes

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Fix sandbox creator/session isolation, sandbox lifecycle races, and geometry crash recovery messaging.

- Updated dependencies [[`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45)]:
  - @ifc-lite/wasm@1.14.3
  - @ifc-lite/data@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.2
  - @ifc-lite/wasm@1.14.2

## 1.14.1

### Patch Changes

- [#283](https://github.com/louistrue/ifc-lite/pull/283) [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607) Thanks [@louistrue](https://github.com/louistrue)! - fix: support large IFC files (700MB+) in geometry streaming

  - Add error handling to `collectInstancedGeometryStreaming()` to prevent infinite hang when WASM fails
  - Add adaptive batch sizing for large files in `processInstancedStreaming()`
  - Add 0-result detection warnings when WASM returns no geometry
  - Replace `content.clone()` with `Option::take()` in all async WASM methods to halve peak memory usage

- Updated dependencies [[`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/wasm@1.14.1
  - @ifc-lite/data@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/wasm@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/wasm@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/wasm@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/wasm@1.11.3

## 1.11.1

### Patch Changes

- [#250](https://github.com/louistrue/ifc-lite/pull/250) [`02876ac`](https://github.com/louistrue/ifc-lite/commit/02876ac97748ca9aaabfc3e5882ef9d2a37ca437) Thanks [@louistrue](https://github.com/louistrue)! - Declare `@ifc-lite/data` as a runtime dependency.

  The package already imported `createLogger` from `@ifc-lite/data` but did not list
  it in `dependencies`, causing resolution failures for consumers installing from npm.

- Updated dependencies []:
  - @ifc-lite/data@1.11.1
  - @ifc-lite/wasm@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies [[`ca7fd20`](https://github.com/louistrue/ifc-lite/commit/ca7fd2015923e5a1a330ccbc4e95d259f9ce9c6f)]:
  - @ifc-lite/wasm@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/wasm@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/wasm@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/wasm@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/wasm@1.7.0

## 1.5.0

### Minor Changes

- [#162](https://github.com/louistrue/ifc-lite/pull/162) [`463e7c9`](https://github.com/louistrue/ifc-lite/commit/463e7c934abc2fccd0a35a8eab04fbae47185259) Thanks [@louistrue](https://github.com/louistrue)! - Add symbolic representation support for 2D drawings

  - **New Feature**: Added `parseSymbolicRepresentations` WASM API to extract 2D Plan, Annotation, and FootPrint representations from IFC files
  - **New Feature**: Section2DPanel now supports toggling between section cuts and symbolic representations (architectural floor plans)
  - **New Feature**: Added hybrid mode that combines section cuts with symbolic representations
  - **New Feature**: Building rotation detection from IfcSite placement for proper floor plan orientation
  - **Enhancement**: RTC offset streaming events for better coordinate handling in large models
  - **Enhancement**: Geometry processor now reports building rotation in coordinate info
  - **Types**: Added `SymbolicRepresentationCollection`, `SymbolicPolyline`, `SymbolicCircle` types

### Patch Changes

- Updated dependencies [[`463e7c9`](https://github.com/louistrue/ifc-lite/commit/463e7c934abc2fccd0a35a8eab04fbae47185259)]:
  - @ifc-lite/wasm@1.5.0

## 1.3.0

### Minor Changes

- [#139](https://github.com/louistrue/ifc-lite/pull/139) [`0c1a262`](https://github.com/louistrue/ifc-lite/commit/0c1a262d971af4a1bc2c97d41258aa6745fef857) Thanks [@louistrue](https://github.com/louistrue)! - Add PolygonalFaceSetProcessor and surface model processors for improved geometry support

  ### New Geometry Processors

  - **PolygonalFaceSetProcessor**: Handle IfcPolygonalFaceSet with triangulation of arbitrary polygons
  - **FaceBasedSurfaceModelProcessor**: Process IfcFaceBasedSurfaceModel geometry
  - **SurfaceOfLinearExtrusionProcessor**: Handle IfcSurfaceOfLinearExtrusion surfaces
  - **ShellBasedSurfaceModelProcessor**: Process IfcShellBasedSurfaceModel geometry

  ### Performance Optimizations

  - Add fast-path decoder functions with point caching for BREP-heavy files (~2x faster)
  - Add `get_first_entity_ref_fast`, `get_polyloop_coords_fast`, `get_polyloop_coords_cached`
  - Add `has_non_null_attribute()` for fast attribute filtering
  - Optimize FacetedBrep with fast-path using `get_face_bound_fast`
  - Add WASM-specific sequential iteration to avoid threading overhead

- [#135](https://github.com/louistrue/ifc-lite/pull/135) [`07558fc`](https://github.com/louistrue/ifc-lite/commit/07558fc4aa91245ef0f9c31681ec84444ec5d80e) Thanks [@louistrue](https://github.com/louistrue)! - Fix RTC (Relative To Center) coordinate handling consistency

  **BREAKING**: Rename `isGeoReferenced` to `hasLargeCoordinates` in CoordinateInfo interface.
  Large coordinates do NOT mean a model is georeferenced. Proper georeferencing uses IfcMapConversion.

  - Rename isGeoReferenced → hasLargeCoordinates across all packages (geometry, cache, export, viewer)
  - Fix transform_mesh to apply RTC uniformly per-mesh (not per-vertex) preventing mixed coordinates
  - Fix coordinate-handler.ts threshold consistency between bounds calculation and vertex cleanup
  - Fix streaming path originalBounds reconstruction by undoing server-applied shift
  - Surface RTC offset in GpuGeometry struct with JS-accessible getters (rtcOffsetX/Y/Z, hasRtcOffset)
  - Add RTC detection and offset handling to parseToGpuGeometryAsync
  - Include RTC offset in GPU async completion stats
  - Add comprehensive coordinate handling documentation

### Patch Changes

- [#119](https://github.com/louistrue/ifc-lite/pull/119) [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3) Thanks [@louistrue](https://github.com/louistrue)! - Fix WASM safety, improve DX, and add test infrastructure

  - Replace 60+ unsafe unwrap() calls with safe JS interop helpers in WASM bindings
  - Clean console output with single summary line per file load
  - Pure client-side by default (no CORS errors in production)
  - Add unit tests for StringTable, GLTFExporter, store slices
  - Add WASM contract tests and integration pipeline tests
  - Fix TypeScript any types and data corruption bugs

- [#117](https://github.com/louistrue/ifc-lite/pull/117) [`4bf4931`](https://github.com/louistrue/ifc-lite/commit/4bf4931181d1c9867a5f0f4803972fa5a3178490) Thanks [@louistrue](https://github.com/louistrue)! - Fix multi-material rendering and enhance CSG operations

  ### Multi-Material Rendering

  - Windows now correctly render with transparent glass panels and opaque frames
  - Doors now render all submeshes including inner framing with correct colors
  - Fixed mesh deduplication in Viewport that was filtering out submeshes sharing the same expressId
  - Added SubMesh and SubMeshCollection types to track per-geometry-item meshes for style lookup

  ### CSG Operations

  - Added union and intersection mesh operations for full boolean CSG support
  - Improved CSG clipping with degenerate triangle removal to eliminate artifacts
  - Enhanced bounds overlap detection for better performance
  - Added cleanup of triangles inside opening bounds to remove CSG artifacts

- Updated dependencies [[`0c1a262`](https://github.com/louistrue/ifc-lite/commit/0c1a262d971af4a1bc2c97d41258aa6745fef857), [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3), [`4bf4931`](https://github.com/louistrue/ifc-lite/commit/4bf4931181d1c9867a5f0f4803972fa5a3178490), [`07558fc`](https://github.com/louistrue/ifc-lite/commit/07558fc4aa91245ef0f9c31681ec84444ec5d80e)]:
  - @ifc-lite/wasm@1.3.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages

## 1.2.0

### Minor Changes

- f4fbf8c: ### New Features

  - **2D Profile-Level Boolean Operations**: Implemented efficient 2D polygon boolean operations for void subtraction at the profile level before extrusion. This provides 10-25x performance improvement over 3D CSG operations for most openings and produces cleaner geometry with fewer degenerate triangles.

  - **Void Analysis and Classification**: Added intelligent void classification system that distinguishes between coplanar voids (can be handled efficiently in 2D) and non-planar voids (require 3D CSG). This enables optimal processing strategy selection.

  - **Enhanced Void Handling**: Improved void subtraction in extrusions with support for both full-depth and partial-depth voids, including segmented extrusion for complex void configurations.

  ### Improvements

  - **WASM Compatibility**: Replaced `clipper2` (C++ dependency) with `i_overlay` (pure Rust) for WASM builds, eliminating C++ compilation issues and ensuring reliable WASM builds.

  - **Performance**: Profile-level void subtraction is significantly faster than 3D CSG operations, especially for floors/slabs with many penetrations.

- f4fbf8c: ### New Features

  - **Type visibility controls**: Toggle visibility of spatial elements (IfcSpace, IfcOpeningElement, IfcSite) in the viewer toolbar
  - **Enhanced CSG operations**: Improved boolean geometry operations using the `csgrs` library for better performance and accuracy
  - **Full IFC4X3 schema support**: Migrated to generated schema with all 876 IFC4X3 types

  ### Bug Fixes

  - **Fixed unit conversion**: Files using millimeters (.MILLI. prefix) now render at correct scale instead of 1000x too large
  - **Fixed IFCPROJECT detection**: Now scans entire file to find IFCPROJECT instead of only first 100 entities, fixing issues with large IFC files

- ed8f77b: ### Performance Improvements

  - **Lite Parsing Mode**: Added optimized parsing mode for large files (>100MB) with 5-10x faster parsing performance
  - **On-Demand Property Extraction**: Implemented on-demand property extraction for instant property access, eliminating upfront table building overhead
  - **Fast Semicolon Scanner**: Added high-performance semicolon-based scanner for faster large file processing
  - **Single-Pass Data Extraction**: Optimized to single-pass data extraction for improved parsing speed
  - **Async Yields**: Added async yields during data parsing to prevent UI blocking
  - **Bulk Array Extraction**: Optimized data model decoding with bulk array extraction for better performance
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing with adaptive batch sizes based on file size

  ### New Features

  - **On-Demand Parsing Mode**: Consolidated to single on-demand parsing mode for better memory efficiency
  - **Targeted Spatial Parsing**: Added targeted spatial parsing in lite mode for efficient hierarchy building

  ### Bug Fixes

  - **Fixed Relationship Graph**: Added DefinesByProperties to relationship graph in lite mode
  - **Fixed On-Demand Maps**: Improved forward relationship lookup for rebuilding on-demand maps
  - **Fixed Property Extraction**: Restored on-demand property extraction when loading from cache

- f7133a3: ### Performance Improvements

  - **Zero-copy WASM memory to WebGPU upload**: Implemented direct memory access from WASM linear memory to WebGPU buffers, eliminating intermediate JavaScript copies. This provides 60-70% reduction in peak RAM usage and 40-50% faster geometry-to-GPU pipeline.

  - **Optimized cache and spatial hierarchy**: Eliminated O(n²) lookups in cache and spatial hierarchy builder, implemented instant cache lookup with larger batches, and optimized batch streaming for better performance.

  - **Parallelized data model parsing**: Added parallel processing for data model parsing and streaming of cached geometry with deferred hash computation and yielding before heavy decode operations.

  ### New Features

  - **Zero-copy benchmark suite**: Added comprehensive benchmark suite to measure zero-copy performance improvements and identify bottlenecks.

  - **GPU geometry API**: Added new GPU-ready geometry API with pre-interleaved vertex data, pre-converted coordinates, and pointer-based direct WASM memory access.

  ### Bug Fixes

  - **Fixed O(n²) batch recreation**: Eliminated inefficient batch recreation in zero-copy streaming pipeline.

  - **Updated WASM and TypeScript definitions**: Updated WASM bindings and TypeScript definitions for geometry classes to support zero-copy operations.

### Patch Changes

- Updated dependencies [ed8f77b]
- Updated dependencies [f4fbf8c]
- Updated dependencies
- Updated dependencies [ed8f77b]
- Updated dependencies [f4fbf8c]
- Updated dependencies [ed8f77b]
- Updated dependencies
- Updated dependencies [f7133a3]
  - @ifc-lite/wasm@1.2.0

## 1.2.0

### Minor Changes

- [#39](https://github.com/louistrue/ifc-lite/pull/39) [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **2D Profile-Level Boolean Operations**: Implemented efficient 2D polygon boolean operations for void subtraction at the profile level before extrusion. This provides 10-25x performance improvement over 3D CSG operations for most openings and produces cleaner geometry with fewer degenerate triangles.

  - **Void Analysis and Classification**: Added intelligent void classification system that distinguishes between coplanar voids (can be handled efficiently in 2D) and non-planar voids (require 3D CSG). This enables optimal processing strategy selection.

  - **Enhanced Void Handling**: Improved void subtraction in extrusions with support for both full-depth and partial-depth voids, including segmented extrusion for complex void configurations.

  ### Improvements

  - **WASM Compatibility**: Replaced `clipper2` (C++ dependency) with `i_overlay` (pure Rust) for WASM builds, eliminating C++ compilation issues and ensuring reliable WASM builds.

  - **Performance**: Profile-level void subtraction is significantly faster than 3D CSG operations, especially for floors/slabs with many penetrations.

- [#39](https://github.com/louistrue/ifc-lite/pull/39) [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **Type visibility controls**: Toggle visibility of spatial elements (IfcSpace, IfcOpeningElement, IfcSite) in the viewer toolbar
  - **Enhanced CSG operations**: Improved boolean geometry operations using the `csgrs` library for better performance and accuracy
  - **Full IFC4X3 schema support**: Migrated to generated schema with all 876 IFC4X3 types

  ### Bug Fixes

  - **Fixed unit conversion**: Files using millimeters (.MILLI. prefix) now render at correct scale instead of 1000x too large
  - **Fixed IFCPROJECT detection**: Now scans entire file to find IFCPROJECT instead of only first 100 entities, fixing issues with large IFC files

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### Performance Improvements

  - **Lite Parsing Mode**: Added optimized parsing mode for large files (>100MB) with 5-10x faster parsing performance
  - **On-Demand Property Extraction**: Implemented on-demand property extraction for instant property access, eliminating upfront table building overhead
  - **Fast Semicolon Scanner**: Added high-performance semicolon-based scanner for faster large file processing
  - **Single-Pass Data Extraction**: Optimized to single-pass data extraction for improved parsing speed
  - **Async Yields**: Added async yields during data parsing to prevent UI blocking
  - **Bulk Array Extraction**: Optimized data model decoding with bulk array extraction for better performance
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing with adaptive batch sizes based on file size

  ### New Features

  - **On-Demand Parsing Mode**: Consolidated to single on-demand parsing mode for better memory efficiency
  - **Targeted Spatial Parsing**: Added targeted spatial parsing in lite mode for efficient hierarchy building

  ### Bug Fixes

  - **Fixed Relationship Graph**: Added DefinesByProperties to relationship graph in lite mode
  - **Fixed On-Demand Maps**: Improved forward relationship lookup for rebuilding on-demand maps
  - **Fixed Property Extraction**: Restored on-demand property extraction when loading from cache

- [#52](https://github.com/louistrue/ifc-lite/pull/52) [`f7133a3`](https://github.com/louistrue/ifc-lite/commit/f7133a31320fdb8e8744313f46fbfe1718f179ff) Thanks [@louistrue](https://github.com/louistrue)! - ### Performance Improvements

  - **Zero-copy WASM memory to WebGPU upload**: Implemented direct memory access from WASM linear memory to WebGPU buffers, eliminating intermediate JavaScript copies. This provides 60-70% reduction in peak RAM usage and 40-50% faster geometry-to-GPU pipeline.

  - **Optimized cache and spatial hierarchy**: Eliminated O(n²) lookups in cache and spatial hierarchy builder, implemented instant cache lookup with larger batches, and optimized batch streaming for better performance.

  - **Parallelized data model parsing**: Added parallel processing for data model parsing and streaming of cached geometry with deferred hash computation and yielding before heavy decode operations.

  ### New Features

  - **Zero-copy benchmark suite**: Added comprehensive benchmark suite to measure zero-copy performance improvements and identify bottlenecks.

  - **GPU geometry API**: Added new GPU-ready geometry API with pre-interleaved vertex data, pre-converted coordinates, and pointer-based direct WASM memory access.

  ### Bug Fixes

  - **Fixed O(n²) batch recreation**: Eliminated inefficient batch recreation in zero-copy streaming pipeline.

  - **Updated WASM and TypeScript definitions**: Updated WASM bindings and TypeScript definitions for geometry classes to support zero-copy operations.

### Patch Changes

- Updated dependencies [[`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74), [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74), [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f7133a3`](https://github.com/louistrue/ifc-lite/commit/f7133a31320fdb8e8744313f46fbfe1718f179ff)]:
  - @ifc-lite/wasm@1.2.0
