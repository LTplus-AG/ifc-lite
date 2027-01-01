---
"@ifc-lite/wasm": patch
"@ifc-lite/geometry": patch
---

Move `IfcBlobTexture` PNG/JPEG raster decoding out of the cold-start browser core WASM binary (`pkg/ifc-lite_bg.wasm`) into the lazily loaded `@ifc-lite/wasm/extras` bundle (`pkg-extras/ifc-lite-extras_bg.wasm`).

- **Bit-identical pixels:** When a model contains `IfcBlobTexture`, the core bundle delegates PNG/JPEG bytes to the exact same Rust `png`/`jpeg-decoder` code inside `pkg-extras` (no browser image-decoder drift). Native targets, `@ifc-lite/wasm/core`, `@ifc-lite/wasm/retained`, and threaded builds keep built-in decoding enabled.
- **No extra scan or requests on other models:** `IFCBLOBTEXTURE` is detected during the existing single entity scan (case-insensitively, including late-in-file records), so models without `IfcBlobTexture` never fetch or initialize `pkg-extras`.
- **Deployment note for core-only npm users:** Deployments that copy only `pkg/ifc-lite_bg.wasm` continue to work unchanged for models without embedded `IfcBlobTexture` images. To render embedded `IfcBlobTexture` PNG/JPEG images in browsers, also deploy `pkg-extras/ifc-lite-extras_bg.wasm` (loaded lazily via `initExtras()`). If `pkg-extras` cannot be loaded (offline, CSP, or omitted), the model still opens with identical geometry, without the embedded texture, and logs a console warning.
- **Public API:** No public function signatures change on `@ifc-lite/wasm`, `@ifc-lite/wasm/extras`, or `@ifc-lite/geometry`.
