---
"@ifc-lite/wasm": minor
---

Rust crates: depending on `ifc-lite-export`, `ifc-lite-ffi` or `ifc-lite-wasm` no longer pulls in `zip`. These crates now depend on `ifc-lite-processing` with default features off, so its `ifczip` and `native-result-cache` features stay off unless a consumer enables them. Before, `zip`'s deflate backend switched `flate2` from miniz_oxide to zlib-rs for every crate in a downstream build. `ifc-lite-export` gains an `ifczip` feature that enables `ifc_lite_processing::unwrap_ifczip`; a crate that depends on `ifc-lite-processing` directly keeps both features on by default. A crate that depends on `ifc-lite-processing` with default features off and relied on export, ffi or wasm to turn `ifczip` or `native-result-cache` on must now enable them itself. The server still reads `.ifcZIP` uploads. The `@ifc-lite/wasm` minor carries the crates' minor release; its JavaScript API does not change.
