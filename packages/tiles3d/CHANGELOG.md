# @ifc-lite/tiles3d

## 0.4.0

### Minor Changes

- [#14497](https://github.com/LTplus-AG/ifc-lite/pull/14497) [`f3dfb98`](https://github.com/LTplus-AG/ifc-lite/commit/f3dfb98411b1ec59ab88d03e9c3115e0fd46f10f) Thanks [@louistrue](https://github.com/louistrue)! - Compute cut and fill volumes for grading pads on a terrain mesh through the context WASM runtime, site-context API and CLI. Optionally return a graded mesh and export a LandXML 1.2 surface. The volumes cover the pads; the slopes around them are reported separately. When the context core refuses a request, the promise now rejects with an `Error` that carries the reason instead of a plain string.

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Read tiles with a browser's own `fetch`, whether it is the default or passed as an option. The browser rejected the call with "Illegal invocation" before.

## 0.3.0

### Minor Changes

- [#14364](https://github.com/LTplus-AG/ifc-lite/pull/14364) [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc) Thanks [@louistrue](https://github.com/louistrue)! - Add 3D Tiles 1.1 implicit tiling (`QUADTREE`/`OCTREE` binary and JSON subtrees), isolated Rust/WASM structural metadata decoding and context runtime bridges (coverage, terrain clipping, corridor planning, massing, solar shadows, geoid/control certification), and bounded `TilesetCameraSession` traversal with persistent source identities.

## 0.2.1

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

## 0.2.0

### Minor Changes

- [#10404](https://github.com/LTplus-AG/ifc-lite/pull/10404) [`cec09a0`](https://github.com/LTplus-AG/ifc-lite/commit/cec09a0d99e5c098b6c8cb07f3fe10aad9945758) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/tiles3d`, a headless OGC 3D Tiles reader. `readTilesetRegion` traverses a tileset for a WGS84 region and follows external tilesets, recognised by their content. It culls `region`, `box` and `sphere` volumes through tile transform chains, and applies `ADD` or `REPLACE` refinement. Contents are b3dm or glb, with Draco through a lazily loaded, shared `draco3d` decoder whose wasm the package exports as `@ifc-lite/tiles3d/draco_decoder.wasm` for browser bundles. Each feature comes back as a float64 mesh in the tileset frame, with primitive groups, batch table attributes and tile provenance. Request, streamed byte and decoded vertex/index budgets truncate explicitly; every count a file declares is validated before allocation; failures and refusals are typed issues, and partial results are kept. A default URL policy fetches only `http(s)` on the root tileset's origin. `ecefToGeodetic` and `geodeticToEcef` convert positions. A `readSwisstopoBuildings` preset covers swisstopo's buildings tileset and flags tiles without building ids or height columns.
