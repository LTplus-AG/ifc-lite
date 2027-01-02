# @ifc-lite/server-client

## 6.6.1

### Patch Changes

- [#16250](https://github.com/LTplus-AG/ifc-lite/pull/16250) [`2e40333`](https://github.com/LTplus-AG/ifc-lite/commit/2e4033347529497df35a0d67bbe152abe2693d2a) Thanks [@louistrue](https://github.com/louistrue)! - The example for `parse` now places each mesh at its `origin`. Without it, meshes far from the model's zero point were drawn in the wrong place.

- [#16244](https://github.com/LTplus-AG/ifc-lite/pull/16244) [`5b5006c`](https://github.com/LTplus-AG/ifc-lite/commit/5b5006cd6a86c2093acab11ff14e17602c0472e0) Thanks [@louistrue](https://github.com/louistrue)! - JSON parse, parseStream, and getCached now return mesh positions, normals, and indices as the typed arrays MeshData already declares.

- [#16121](https://github.com/LTplus-AG/ifc-lite/pull/16121) [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05) Thanks [@louistrue](https://github.com/louistrue)! - The streaming example in the README leaves out rooms, zones, openings and virtual elements, which are not built parts and can cover walls and doors, and the shapes of IFC types that have no place in the building. The short example in the package's code comment no longer draws every mesh as it comes; it points to the README.

## 6.6.0

### Minor Changes

- [#16072](https://github.com/LTplus-AG/ifc-lite/pull/16072) [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a) Thanks [@louistrue](https://github.com/louistrue)! - In a file with several projects, the map conversion of a later project is read in that project's length unit, not the first project's. Before, a model in millimetres next to one in metres landed in the wrong place on the map and at the wrong size, and saving the IFC2X3 map properties (`ePSet_MapConversion`) wrote numbers in the wrong unit. This holds for the viewer, the globe, the location map, KMZ, DXF and IFCX export, merging, saving in TypeScript and in the Rust engine, the CLI site context, shared rooms and the server answer. A rigid operation of a later project is read in that project's plane-angle unit, or in the first project's when it declares none. Files with one project, or with several projects in the same units, are unchanged.
  
  Saving follows the same rule. When such a file has only property sets, or its map conversion is replaced, the new `IfcMapConversion` goes on a representation context of the project the georeference belongs to, so its numbers are read back in the unit they were written in. Map conversions and property sets of different projects are each written in the unit of their own project, which is the one the saved file puts them in when this session moved their object. A new georeference that belongs to no later project is in the first project's unit, so it goes on a context of a project in that unit. Which project a context belongs to is taken from the file as it is saved. If no such context exists, no map conversion is written, and the save says why (`georefOtherUnitContext` where only projects in another unit have one, else `georefNoContext`). Property sets named in an `IfcPropertySetDefinitionSet` are found like those named alone.
  
  `GeoreferenceInfo` gains an optional `projectLengthUnitScale`, set only when the georeference belongs to a later project in another length unit; `georeferenceLengthUnitScale(info, fileScale)` returns the unit to read a map conversion with. `contextOwnerProject` and `laterGeoreferenceProject` name the project, `hasFileLengthUnit(store, projectId)` tells whether a project is in the unit of the first one, and `hasUnreadableLengthUnit(store, projectId)` whether a later project declares a length unit that cannot be read. The Rust `ProjectOwners` gains `placed_in`, and `GeoreferencingUnits` gains `project`. The metadata of the server answer, and `ModelMetadata` of `@ifc-lite/server-client`, gain `georeferencing_length_unit_scale` and `georeferencing_units_refused`.
  
  For files whose georeference belongs to a later project only, these now return less or say they cannot judge:
  
  - `@ifc-lite/parser`: when the units of that project cannot be read, `extractGeoreferencingOnDemand` returns no map conversion, no matrix and no source, only the CRS, where it returned a placement read in the first project's units; the property sets and the site are not taken instead. A unit reference that names no record counts as a unit that cannot be read, also for the plane-angle unit of a rigid operation, in the Rust engine too. The site fallback keeps latitude and longitude and marks the elevation as not stated.
  - `@ifc-lite/parser`, `@ifc-lite/wasm` and `@ifc-lite/server-bin`: an `ePSet_MapConversionScaled` no longer completes an `ePSet_MapConversion` of a project in another length unit, or of one whose own or inherited unit cannot be read.
  - `@ifc-lite/viewer`: position edits are refused, with the reason, for a model whose georeference belongs to a project with unreadable units, and its KMZ export is not offered.
  - `@ifc-lite/wasm` and `@ifc-lite/server-bin`: the engine's georeference drops the coordinate operation the same way, or the site elevation, and names the project in `georeferencing_units_refused`.
  - `@ifc-lite/export`: the IFCX export writes no map conversion for such a file, and saving edited IFC2X3 map properties leaves them unchanged (`georefSetsNoUnit`) when the unit of the project the map conversion belongs to cannot be read.
  - `@ifc-lite/export` and `@ifc-lite/wasm`: a STEP export refuses `georefMutations` for an `IfcMapConversion` of a later project whose length unit cannot be read (`isGeorefRefusal`, new warning code `georefUnreadableUnit`), where it changed the record in an unknown unit. The same holds where only the property sets of such a project place the file: a caller that names no `sourceCrs` no longer gets their edit as a new `IfcMapConversion` on the first project. A new one is not put on a context of such a project.
  - `@ifc-lite/georef-check`: the report carries `notJudged` with the reason, and no findings, when the georeference is in another length unit than the file or its project's units cannot be read.
  - `@ifc-lite/sdk`: `bim.georef` writes the map conversion, or the IFC2X3 property sets, of such a file on the project it belongs to, and refuses with nothing written when that project has no context or site, also when the session moved its site to a project in another unit. A new georeference is refused when only projects in another unit than the first one have a context or site. `update` refuses a map conversion or property set of a later project whose length unit cannot be read, and `setSite` refuses `RefElevation` for a site of such a project; `set` with `replace` writes a new georeference, never on such a project, and its `notes` say so. The georeference doctor derives no site position for such a report (`blockedBy` `unavailable`).
  - `@ifc-lite/cli`: `georef doctor` prints the reason under "Not judged". `site-context` now ends with an error when the units of that project cannot be read, where it gave a place read in the wrong unit.
  
  Stored models are read again once, because older entries lack the unit of the later project: the viewer's output revision is 17, and the server raises its cache keys to `-json-v21`, `-parquet-v30` (flat), `-parquet-v31` (`shared-shapes`), `-parquet-metadata-v18`, `-parquet-progress-v12`, `-parquet-optimized-v14`, `-parquet-optimized-metadata-v16`, `-datamodel-v25`, `-datamodel-rooted-v25` and `-symbolic-v16`.

## 6.5.0

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The server now sends declared area, volume, time and mass unit scales, and each quantity or numeric property carries its unit scale, status and symbol. An undeclared unit is reported as undeclared rather than as the SI default. Cache keys for JSON, Parquet metadata and the data model move one version; geometry keys stay.

## 6.4.3

### Patch Changes

- [#15050](https://github.com/LTplus-AG/ifc-lite/pull/15050) [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c) Thanks [@louistrue](https://github.com/louistrue)! - A grid axis is drawn along its curve. An arc was drawn as its chord, an axis of several segments as one straight line, and an axis on a trimmed or composite curve was missing, in 3D, in plan and section drawings, and in the SVG and DXF exports. Each axis is limited to 4,096 points. `GridAxis` and `GridAxisJs` have a new `points` with the whole course; `start` and `end` stay its ends, and `parseGridLines` gives a curved axis several segments. `GridAxisWorld` and `GridSymbol` have an optional `via` with the points between the ends, and `gridSymbolPath` gives the whole path.
  
  In the viewer, modeling tools snap to straight axes only and now say how many axes of the storey they leave out. A grid placed this session is listed in By Class with its axes, and hiding it there takes its lines off the screen.

## 6.4.2

### Patch Changes

- [#14769](https://github.com/LTplus-AG/ifc-lite/pull/14769) [`10133b1`](https://github.com/LTplus-AG/ifc-lite/commit/10133b1aa015ea0b3110ab035ed7ce052559174f) Thanks [@louistrue](https://github.com/louistrue)! - The README says what to do when a server upgrade makes a model opened by its hash answer `404`: upload the original file to the server again.

## 6.4.1

### Patch Changes

- [#14495](https://github.com/LTplus-AG/ifc-lite/pull/14495) [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57) Thanks [@louistrue](https://github.com/louistrue)! - `GeometryDiagnostics.schemaVersion` moves from 6 to 7 and the `getPipelineDiagnostics()` report from 2 to 3. `totalCsgFailures` and `failuresByReason` now count a failed boolean item once for every product that uses it, and `productsWithFailures` counts those products, so numbers from earlier versions can be lower for the same model. A product placed from an `IfcMappedItem` source or instanced template that another product meshed does not repeat the failures inside it, and a failed boolean inside an `IfcCsgSolid` raises the totals only. No field is added, renamed or removed ([#4083](https://github.com/LTplus-AG/ifc-lite/issues/4083), [#14192](https://github.com/LTplus-AG/ifc-lite/issues/14192), [#14193](https://github.com/LTplus-AG/ifc-lite/issues/14193)).

## 6.4.0

### Minor Changes

- [#13710](https://github.com/LTplus-AG/ifc-lite/pull/13710) [`ddffeb2`](https://github.com/LTplus-AG/ifc-lite/commit/ddffeb23f7d2277c53a68d9bccdf286ca44b3702) Thanks [@louistrue](https://github.com/louistrue)! - Run every parse in a memory-limited child process, so one upload whose parse outgrows memory fails alone (`413 PARSE_MEMORY_LIMIT`, or `503 PARSE_WORKER_DIED` if the kernel kills it) instead of taking the server down. The worker has no cap when there is no budget: `IFC_MEM_BUDGET_MB=0`, or no memory limit detected (the usual case on macOS), so set `IFC_MEM_BUDGET_MB` there. On macOS and Windows the cap counts the heap only; on Linux it also counts the worker's resident set. Admission now charges a parse for its model plus its parse limit and refuses a request larger than the whole budget with `413 MEMORY_BUDGET_EXCEEDED` rather than clamping it. Upload ceilings are unchanged. A stream's `error` event now carries the envelope `code`, a new optional field on `@ifc-lite/server-client`'s `StreamErrorEvent` and `ParquetStreamErrorEvent`. A stream's worker is killed when it writes nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS`, and exits on its own when the server stops waiting for it or dies. New knobs: `IFC_PARSE_MEM_FACTOR` (default 128; `/parse/metadata` uses at most 4) and `IFC_PARSE_MEM_MIN_MB` (default 1024; `/parse/metadata` at most 256). A stream reads one frame from its worker at a time, so a client that stops reading parks the worker instead of the server buffering its output; a stream's charge keeps a reserve (30% of its limit, at least 64 MiB, at most half the limit) for the server's copies of the frame in flight and the parquet stream's cache fill. Geometry batches go out in frames of at most a sixteenth of the reserve or 8 MiB, whichever is smaller; a single mesh past a sixteenth of the reserve ends the stream in an `error` event with code `PARSE_MEMORY_LIMIT`. A parquet stream whose geometry cache would pass a quarter of the reserve is not cached.
  
  Breaking for callers:
  
  - A request the budget cannot hold beside its model is refused with `413 MEMORY_BUDGET_EXCEEDED`; before, it was clamped to the budget and ran.
  - `IFC_MEM_BUDGET_MB` now admits each parse at its model plus its worker's memory limit. Before, every parse was charged the whole upload ceiling (`MAX_FILE_SIZE_MB`, default 500). A geometry parse is now charged its model plus at least 1 GiB (`/parse/metadata`: 256 MiB) when the budget has that much room beside the model, else what is left, so fewer run at once (3 on a 4 GiB budget for models up to 8 MB); larger ones queue or answer `503 OVERLOADED`.
  - A full route's result larger than the whole budget is refused with `413 MEMORY_BUDGET_EXCEEDED` before it is read into the server.
  - A parse whose memory passes `IFC_PARSE_MEM_FACTOR` (default 128) times its model (at least `IFC_PARSE_MEM_MIN_MB`, at most the budget's room) fails with `413 PARSE_MEMORY_LIMIT` (on a stream, an `error` event with that `code`); before, there was no per-parse cap.
  - On a stream, a single mesh that encodes larger than the stream's frame cap (a sixteenth of its reserve: about 19 MiB on a 1 GiB limit, 4 MiB on 200 MiB) ends the stream in an `error` event with code `PARSE_MEMORY_LIMIT`; before, it went out in one frame. A stream's worker also gets its limit less the reserve (about 70% of it, less on small limits), so a model a full route parses can fail on a stream.

### Patch Changes

- [#13923](https://github.com/LTplus-AG/ifc-lite/pull/13923) [`4abc9cd`](https://github.com/LTplus-AG/ifc-lite/commit/4abc9cd99f4cc7f5489545522b2f659f82e22b73) Thanks [@louistrue](https://github.com/louistrue)! - Separate spatial hierarchy and optional association decoding from the primary data-model tables while preserving Parquet format compatibility.

## 6.3.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13780](https://github.com/LTplus-AG/ifc-lite/pull/13780) [`ff735f8`](https://github.com/LTplus-AG/ifc-lite/commit/ff735f83783e3ff3e63aacc4a4672069ec5f8879) Thanks [@louistrue](https://github.com/louistrue)! - Decode the server's Boolean `has_geometry` column correctly. Every entity used to read `has_geometry: true`.

## 6.3.0

### Minor Changes

- [#12771](https://github.com/LTplus-AG/ifc-lite/pull/12771) [`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Add `Drawing2D.annotationTexts`, a channel for authored `IfcAnnotation` text (content, height, baseline direction and box alignment). `exportToSVG` writes it as the `annotation-text` layer and `exportToDXF` as TEXT on `IFC-ANNOTATION-TEXT`; `createAnnotationTextLayer` is the shared SVG writer. The viewer fills the channel from the labels the drawing canvas already paints, so its SVG and DXF exports now carry them.
  Add `Drawing2D.annotationFills`, a channel for authored `IfcAnnotationFillArea` regions: an outer boundary with its holes and a style that is a solid colour, hatch lines (angle and spacing) or none. `exportToSVG` writes it as the `annotation-fill` layer (a hatch is one path filled by a pattern) and `exportToDXF` as closed polylines on `IFC-ANNOTATION-FILL`; `createAnnotationFillLayer` is the shared SVG writer. The viewer fills the channel from the regions the drawing canvas already paints.
  
  The symbolic extraction now says what a fill's style is: `SymbolicFillArea.style` is `none` (no usable `IfcFillAreaStyle`, drawn as its outline), `solid` (an `IfcColourRgb` or `IfcDraughtingPreDefinedColour`, pure black included) or `hatch` (`IfcFillAreaStyleHatching`, with its angle in radians in the plan frame of the ring (the annotation's placement rotation included), the perpendicular line spacing in metres, the line colour from `HatchLineAppearance` and, from an `IfcColour` beside the hatching, the `background_rgba` painted under the lines: IFC defines that colour as the hatching's background). `StartOfNextHatchLine` may be an `IfcVector` directly or its repeat-factor wrapper. A hatched fill used to arrive as opaque black and a deliberate solid black was indistinguishable from no style. The wasm `SymbolicFillArea` gains `hasSolid`, `hasBackground` and `backgroundR`/`G`/`B`/`A`. The server's symbolic and JSON response caches move to `-symbolic-v5` and `-json-v8`, so each file is parsed once more on its next request. A mirrored (flipped) plan turns its hatch lines with the region, the exports carry authored annotations but not grid tags ([#12776](https://github.com/LTplus-AG/ifc-lite/issues/12776)), the canvas anchors text like the exports, and the SVG hatch pattern is phased from the region's first boundary point like the canvas. DXF text height follows `coordinateTransform`'s scale. `AnnotationFillStyle` hatch gains an optional `background`.

- [#13351](https://github.com/LTplus-AG/ifc-lite/pull/13351) [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c) Thanks [@louistrue](https://github.com/louistrue)! - Server-backed schedules now read directly assigned layers, profiles and constituents, profile references and both taper endpoints, matching the browser reader.

- [#13181](https://github.com/LTplus-AG/ifc-lite/pull/13181) [`f697cc2`](https://github.com/LTplus-AG/ifc-lite/commit/f697cc225f73784544b21a4151368d546eca3f96) Thanks [@boehm-e](https://github.com/boehm-e)! - Export the per-batch decoders of a cross-batch Parquet stream (`StreamShapeStore`, `SharedShapeTracker`, `decodeCrossBatch`, `decodeCrossBatchShapes`). A consumer that stored the batches of a `stream_shapes=cross-batch` stream, in object storage or a browser cache, can now replay them without the live SSE response that `parseParquetStream` reads. No behaviour change.

### Patch Changes

- [#13266](https://github.com/LTplus-AG/ifc-lite/pull/13266) [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b) Thanks [@louistrue](https://github.com/louistrue)! - Release the redundant compressed LAZ buffer after opening and report decoder cleanup failures. Preserve error details in collaboration and extension recovery, reject malformed MCP bridge frames, and clarify the types and cleanup paths used by queries and server polling.

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13731](https://github.com/LTplus-AG/ifc-lite/pull/13731) [`dd335bc`](https://github.com/LTplus-AG/ifc-lite/commit/dd335bce7c51590a46d80ad49b86080bf9539632) Thanks [@louistrue](https://github.com/louistrue)! - Move `ServerEntityIndex` and its `EntityMetadata` and `ServerEntityColumns` types out of `data-model-decoder.ts` into an internal `server-entity-index.ts`. `data-model-decoder.ts` re-exports them, so the package's exports and behaviour are unchanged.

- [#13496](https://github.com/LTplus-AG/ifc-lite/pull/13496) [`9c0c566`](https://github.com/LTplus-AG/ifc-lite/commit/9c0c56636df66881f11cf2fb73375e4025c2f33e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `IfcServerClient` parquet and streaming transport helpers under 400 lines with no behavior or API changes.

- [#13542](https://github.com/LTplus-AG/ifc-lite/pull/13542) [`4c79ab6`](https://github.com/LTplus-AG/ifc-lite/commit/4c79ab630de9fe92cae7933a4223c833ac54a98c) Thanks [@louistrue](https://github.com/louistrue)! - Extract core and Parquet wire-contract types from `types.ts` into `core-types.ts` and `parquet-types.ts` under 400 lines without changing public exports or runtime output.

## 6.2.2

### Patch Changes

- [#12532](https://github.com/LTplus-AG/ifc-lite/pull/12532) [`f14a399`](https://github.com/LTplus-AG/ifc-lite/commit/f14a3996597def47398118fdef20ba749a8ab162) Thanks [@louistrue](https://github.com/louistrue)! - `decodeDataModel` reads each Parquet table one row group at a time through `ParquetFile`, instead of decoding the whole file at once. On a 16.8M-entity model the whole-file read took the wasm32 heap past 4 GiB and trapped with `RuntimeError: unreachable`, so the viewer showed no IFC types or properties. Works with every parquet-wasm version in the peer range (0.7, 0.8, 0.9).

## 6.2.1

### Patch Changes

- [#12015](https://github.com/LTplus-AG/ifc-lite/pull/12015) [`48e1e1c`](https://github.com/LTplus-AG/ifc-lite/commit/48e1e1c0332ea391127ef2690bdf16a6a0eaf5d9) Thanks [@louistrue](https://github.com/louistrue)! - A model processed by the one-shot route is cached as one Parquet row group, and a by-hash streamed replay used to send it as one batch: hundreds of MB of base64 in a single event, decoded in one block before the viewer could upload anything. The server now replays it to a cross-batch client (`stream_shapes=cross-batch`, what the viewer requests) in runs of 16,384 mesh rows, with the vertex and index slices each run needs, so the first batch decodes and draws early. A blob smaller than one run, and replays to batch-local clients, are unchanged. `parseParquetStream` also reads the event stream in time linear in a line's length: it used to re-split everything received so far on every read, which grows with the square of a long `Batch` line.

## 6.2.0

### Minor Changes

- [#11861](https://github.com/LTplus-AG/ifc-lite/pull/11861) [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092) Thanks [@louistrue](https://github.com/louistrue)! - Server-processed models keep their instancing in the viewer. The server already sends each repeated shape once (`parquet_layout=shared-shapes`, and `stream_shapes=cross-batch` on the stream), but the client copied that shape into one flat mesh per occurrence, so a processed model reached the GPU with several times the triangles of a local parse of the same file.
  
  - `@ifc-lite/server-client`: a new decode-only `sharedShapes` option on `parseParquet` and `parseParquetStream` returns rows that share a vertex block as `shared_shapes` (one block and its occurrences, each with its `origin` and rotation) instead of copies in `meshes`. Off by default; `decodeParquetGeometryShapes` is the blob-level entry point. Payloads without shared blocks, such as `-parquet-v5` caches, decode to the same flat meshes as before.
  - `@ifc-lite/geometry`: `encodeInstancedShard` writes the IFNS instanced-shard format from TypeScript (the same bytes and version rules as the Rust encoder).
  - Viewer: shared shapes become IFNS shards on the same queue a local parse feeds, under the local partition's rules (opaque, occurrence geometry, not a class with a whole-class toggle, at least 8 occurrences model-wide). Everything else is drawn flat as before. Like a local parse's, `totalTriangles` and `totalVertices` of a processed or server-parsed model now count flat meshes only, so a host reading them (for example the embed's `GET_MODEL_INFO` triangle count) sees lower numbers for models with repeated shapes.
  
  A processed model that now carries GPU instancing is refused by federation RTC convergence (`convergeGeometryOntoRtcAnchor`), exactly as a local parse with instancing already is: its instanced occurrences are renderer-owned and cannot be moved with the flat meshes, so such a model stays in its own frame and is reported as not converged. A processed model with no repeated shapes converges as before.

### Patch Changes

- [#11869](https://github.com/LTplus-AG/ifc-lite/pull/11869) [`cd5db53`](https://github.com/LTplus-AG/ifc-lite/commit/cd5db5320e9f6af8fe839b8a58ca7567b6e02ce3) Thanks [@louistrue](https://github.com/louistrue)! - `fetchDataModel`, `fetchSymbolic` and `getMetadata` no longer fail a response that has already arrived because reading its body took longer than 30 s. The 30 s budget now covers only the wait for the response headers; a `fetchDataModel`/`fetchSymbolic` header stall is still retried. Reading the body, including an error response's body, now has its own budget, started when the headers arrive: the client's `timeout` (5 minutes by default), and never less than 30 s, so no client gets less time for a body than before. An error body that stalls no longer waits without limit: it ends at that budget and is reported by its status. The ignored bodies of `404` and `202` responses are now released.
  
  Why: in the browser the body is read on the main thread. While another model's finalize held that thread for 30 s, a federation slot's 18 MB data model, delivered in 0.5 s, timed out mid-read and the slot failed with "The processed model could not be loaded from the server".

- [#11862](https://github.com/LTplus-AG/ifc-lite/pull/11862) [`9343c0a`](https://github.com/LTplus-AG/ifc-lite/commit/9343c0a9a24cdcadbf47a3633bbeac683a6c82d0) Thanks [@louistrue](https://github.com/louistrue)! - New opt-in `sharedBuffers` parse option (`parseParquet`, `parseParquetStream`, and the flat decoders behind them): a batch's mesh `positions`, `normals` and `indices` become views into a few shared buffers (at most 64 MiB each; a single array larger than that gets its own buffer) instead of three buffers per mesh. That keeps the browser from running a full garbage collection every few dozen MiB decoded, which made a 275k-mesh model loaded beside other models several times slower. Without the option nothing changes: every mesh owns its buffers. With it, never transfer one mesh's buffer to a worker, because that detaches every other mesh of its batch; copy the array first. With the option, the decoder first rejects start or count columns that lack a row per mesh, and negative or fractional starts and counts, since it sizes the shared buffers from them; without it, malformed input is handled exactly as before.

## 6.1.0

### Minor Changes

- [#11049](https://github.com/LTplus-AG/ifc-lite/pull/11049) [`1290376`](https://github.com/LTplus-AG/ifc-lite/commit/1290376565b6e437d39593d559be245502799a13) Thanks [@louistrue](https://github.com/louistrue)! - Expose processed-model reference helpers through `@ifc-lite/server-client/processed-model` so callers can validate references without loading the server client and its decoders.

- [#10820](https://github.com/LTplus-AG/ifc-lite/pull/10820) [`e74604e`](https://github.com/LTplus-AG/ifc-lite/commit/e74604e31c1a6990a2c97261d05457012633d666) Thanks [@louistrue](https://github.com/louistrue)! - Accept an abort signal in parse options and use it for cache probes, uploads, and streamed responses. Cancelling a cache probe stops the read without starting an upload.

### Patch Changes

- [#10736](https://github.com/LTplus-AG/ifc-lite/pull/10736) [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e) Thanks [@louistrue](https://github.com/louistrue)! - Version geometry diagnostics as schema 6 when silent rectangular cuts are measured by surface area and volume. Older payloads retain their triangle-count semantics. When a browser load combines diagnostic batches from both versions, only measured batches contribute to the schema 6 count. The WASM pipeline diagnostics report publishes the same measured count as schema 2.

- [#9386](https://github.com/LTplus-AG/ifc-lite/pull/9386) [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef) Thanks [@louistrue](https://github.com/louistrue)! - Report representation work-budget refusals separately from unsupported or failed geometry, including the budget, limit, demand and affected product/source identity.

## 6.0.0

### Major Changes

- [#9538](https://github.com/LTplus-AG/ifc-lite/pull/9538) [`1ef56b3`](https://github.com/LTplus-AG/ifc-lite/commit/1ef56b371fb233ef3fb61cdd2bb5cca8a36f8a49) Thanks [@louistrue](https://github.com/louistrue)! - Allow cancellation of cached data polling and distinguish missing or pending entries from HTTP, transport, and decode failures.
  
  Breaking: fetchDataModel now rejects HTTP failures and exhausted transport failures instead of resolving to null. Catch these failures when properties are optional; null now means only a missing or still-pending cache entry. fetchSymbolic follows the same contract.
  
  Viewer geometry completes, finalizes and emits load telemetry without waiting for optional properties. Property fetching runs under the loaded model's lifetime, independently of the load attempt's metadata signal; model removal/replacement, failed models, session teardown and newer primary loads abort it. The store-owned poll survives unmounts and remounts of the component that started the load and appears in the activity tray. Late responses cannot overwrite another model. Stale server attempts still never fall through to local WASM processing.

### Minor Changes

- [#10140](https://github.com/LTplus-AG/ifc-lite/pull/10140) [`c966f1f`](https://github.com/LTplus-AG/ifc-lite/commit/c966f1f4a93c3f32d53160e14b27ab9a02733bda) Thanks [@louistrue](https://github.com/louistrue)! - Open a model the processing server has already processed, without the IFC in the browser. `parseParquet` and `parseParquetStream` accept a `ProcessedModelRef` (`{ sha256, bytes? }`, `bytes` optional) in place of a file: nothing is hashed or uploaded, and a miss rejects with `IfcServerError` 404 instead of uploading. `normalizeProcessedModelHash` / `assertProcessedModelHash` are the one check: the hash is case-insensitive and sent lowercase. The viewer takes the same reference as the `processedModel` load option and from the URL, `?processed=<sha256>&bytes=<n>&name=<file name>`; that load reads no source bytes, writes no local cache, always uses the exact kernel and has no WASM fallback; a failure names its cause (not stored yet, no access, no server configured, browser unsupported, server busy or unreachable) and offers Retry only for a transient one; a model of unknown size (no `bytes`, or not a positive integer; `processedModelSize` reads it) streams; and the model carries `processedModel` instead of a `sourceFile`, so reload, STEP export, positioned download and error-report attachments do not act on an empty file. `VITE_IFC_SERVER_URL` may now be a same-origin path such as `/ifc`, which the reachability check used to reject.

## 5.1.1

### Patch Changes

- [#8348](https://github.com/LTplus-AG/ifc-lite/pull/8348) [`3457dc5`](https://github.com/LTplus-AG/ifc-lite/commit/3457dc595fd3404086d7b22b9eca24fdeb46f840) Thanks [@louistrue](https://github.com/louistrue)! - `POST /api/v1/parse/metadata` now reports `geometry_count` as the number of geometry jobs a default parse of the same file schedules, equal to that parse's `metadata.geometry_entity_count` ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). It used to count every record whose class name can carry geometry, so on some files the value goes up:
  
  - A spatial container that is otherwise not geometric (`IfcBuildingStorey`, `IfcFacility`, `IfcFacilityPart` and their subtypes) now counts when it carries a Representation ([#1910](https://github.com/LTplus-AG/ifc-lite/issues/1910)). Without one it still does not count.
  - A type (`IfcWallType`, `IfcDoorType`, …) with no occurrence now counts once per `IfcRepresentationMap` that no `IfcMappedItem` draws ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)). A type with an occurrence, or a map an `IfcMappedItem` draws, does not count.
  
  Ordinary products, including `IfcSite`, `IfcBuilding`, `IfcSpace` and `IfcOpeningElement`, count as before. On a file with neither case the value is unchanged. `entity_count`, `oversized_id_count` and `malformed_record_found` are unchanged. `@ifc-lite/server-client` updates the `MetadataResponse.geometry_count` documentation to match.

- [#8402](https://github.com/LTplus-AG/ifc-lite/pull/8402) [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31) Thanks [@louistrue](https://github.com/louistrue)! - An opening that could not be used to cut its host left no trace in the geometry diagnostics: when its id did not decode, or its own body failed to mesh or meshed empty, the host was kept whole and nothing said why. Such an opening is now counted as one dropped item in `unsupportedItemsByType`, under the opening's type (for example `IfcOpeningElement`), or under `IfcFeatureElementSubtraction` when the id itself could not be read. It is counted once per opening per geometry router, so the CLI `diagnose-geometry` report and the viewer's load report now answer "why didn't this window get cut".
  
  Because `totalUnsupportedItems` / `unsupportedItemsByType` now count more than they did, `GeometryDiagnostics.schemaVersion` moves from 3 to 4 (count-semantics change). No field is added or renamed, and mesh output is unchanged.

## 5.1.0

### Minor Changes

- [#8170](https://github.com/LTplus-AG/ifc-lite/pull/8170) [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing reads the IFC4X3 coordinate operations beside `IfcMapConversion`. An `IfcRigidOperation` (a pure translation) is read into `mapConversion` with `operation: 'rigidOperation'`, an identity axis and unit scale, and `source: 'rigidOperation'`. Length measures translate map coordinates. Plane-angle measures translate (longitude, latitude) of an `IfcGeographicCRS` in its AngleUnit, else the project plane-angle unit. An `IfcMapConversion` still takes precedence when both are authored. The CRS read is now the operation's own TargetCRS (`IfcProjectedCRS` or `IfcGeographicCRS`, the latter with `kind: 'geographic'`), falling back to the first CRS in the file as before. An `IfcWellKnownText` attached to that CRS is exposed as `projectedCRS.wellKnownText`, and a CRS defined only by its WKT counts as georeferenced together with a parsed coordinate operation (on its own it places nothing, and the IfcSite/ePSet fallbacks run as before). `@ifc-lite/pointcloud` adds `extractWktHorizontalCrs` and `extractWktBoundingBox`.

## 5.0.0

### Major Changes

- [#7709](https://github.com/LTplus-AG/ifc-lite/pull/7709) [`3a27672`](https://github.com/LTplus-AG/ifc-lite/commit/3a2767267206de951bc1279e3c31c0e24198012b) Thanks [@louistrue](https://github.com/louistrue)! - `parseParquet()` now uploads the file when `/cache/geometry` answers `404` for an entry `/cache/check` just reported. A damaged cache entry passes the check, fails the fetch, and is dropped by the server; this call used to fail with `NOT_FOUND` and only the next one healed it. The bump level is the one the other [#7676](https://github.com/LTplus-AG/ifc-lite/issues/7676) changeset already sets for this package.

- [#7709](https://github.com/LTplus-AG/ifc-lite/pull/7709) [`3a27672`](https://github.com/LTplus-AG/ifc-lite/commit/3a2767267206de951bc1279e3c31c0e24198012b) Thanks [@louistrue](https://github.com/louistrue)! - **Migration: `StreamCompleteEvent.cache_key` (the `complete` event of `parseStream()`) is now optional and deprecated: a server that includes [#7676](https://github.com/LTplus-AG/ifc-lite/issues/7676) no longer sends it. `/parse/stream` caches nothing, and the value it sent named no cache entry. Use `parse()` or a Parquet method when you need a `cache_key`.**

### Patch Changes

- [#7820](https://github.com/LTplus-AG/ifc-lite/pull/7820) [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92) Thanks [@louistrue](https://github.com/louistrue)! - A model whose length unit is unusable (zero, negative or non-numeric factor) no longer streams as a silent empty model. The geometry stream now emits a `unitRefused` event right after `rtcOffset`, and the viewer shows an error naming the file. Server `ModelMetadata` reports the refusal as `length_unit_refused` (the offending unit's express id) and omits `length_unit_scale` instead of reporting `1`.

## 4.0.1

### Patch Changes

- [#7391](https://github.com/LTplus-AG/ifc-lite/pull/7391) [`c1ff0d7`](https://github.com/LTplus-AG/ifc-lite/commit/c1ff0d798b3e9dd50ba4d821c9075aca85121ceb) Thanks [@dependabot](https://github.com/apps/dependabot)! - The optional `parquet-wasm` peer range now also accepts `^0.9.0`, the version the package is developed and tested against. Projects already on `^0.7.2` or `^0.8.0` are unaffected.

## 4.0.0

### Major Changes

- [#5791](https://github.com/LTplus-AG/ifc-lite/pull/5791) [`013b43c`](https://github.com/LTplus-AG/ifc-lite/commit/013b43cea4d7bff58c803b7774666d8b0d122026) Thanks [@louistrue](https://github.com/louistrue)! - **Migration: `getCached(key)` now throws for a key that is not a request `cache_key`. Callers who followed the old docs and passed the bare SHA-256 file hash used to get `null`; against a server that includes [#5750](https://github.com/LTplus-AG/ifc-lite/issues/5750) they now get an `IfcServerError` with `status` 400 and `code` `BAD_REQUEST`. Pass `result.cache_key` (the `cache_key` a parse returned) instead. `null` still means "well-formed key, nothing cached".**
  
  Errors from the server are now thrown as `IfcServerError`, which carries the HTTP `status` and the server's error `code` (`NOT_FOUND`, `BAD_REQUEST`, `UNAUTHORIZED`, `OVERLOADED`, ...). It extends `Error` and keeps the same `message`, so existing `catch` blocks are unaffected. A JSON body that is not the server's error envelope no longer produces the message `Server error (undefined): undefined`; it falls back to the HTTP status, with `code` set to `HTTP_<status>`. The `getCached` docs now say what `key` is: the `cache_key` a parse returned, not the bare file hash.

### Minor Changes

- [#6380](https://github.com/LTplus-AG/ifc-lite/pull/6380) [`8cf50cc`](https://github.com/LTplus-AG/ifc-lite/commit/8cf50ccee934a6418516fdba7841163d991248e5) Thanks [@louistrue](https://github.com/louistrue)! - Carry the IFC-authored specular finish ([#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582)) over the server transports ([#5984](https://github.com/LTplus-AG/ifc-lite/issues/5984)). `MeshData` gains optional `metallic` / `roughness`, sent by `POST /api/v1/parse`, the SSE stream, and both Parquet transports (new non-nullable `metallic` / `roughness` columns, NaN where unauthored, decoded by both Parquet decoders). The server joins each mesh's finish from the style its colour came from, which now also reaches type geometry and finishes styled on an `IfcMappedItem`. The viewer maps them into `MeshData.material`, so an authored roughness of 0 survives.

- [#6198](https://github.com/LTplus-AG/ifc-lite/pull/6198) [`f05d031`](https://github.com/LTplus-AG/ifc-lite/commit/f05d0319c271fb7f73958695199274f5543206c3) Thanks [@louistrue](https://github.com/louistrue)! - `ParseRequestOptions` gains `dataModelEntities: 'all' | 'rooted'` ([#6034](https://github.com/LTplus-AG/ifc-lite/issues/6034)). `'rooted'` asks the server for a data model whose entities table carries only the objects (rows with a GlobalId) and the instances other tables reference, leaving out the geometry and property plumbing that makes up most of the table on large models. `fetchDataModel(cacheKey, options)` now also accepts an options object (`{ maxRetries, dataModelEntities }`), so the parse call's options can be passed straight through; the numeric `maxRetries` form still works. Use the same value on the parse and the fetch: the two variants are separate server cache entries.

### Patch Changes

- [#6069](https://github.com/LTplus-AG/ifc-lite/pull/6069) [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC material associations forwarded by the server, including their names, categories, and definition identities, so models parsed by the server can evaluate material values without mistaking partial legacy payloads for verified mismatches.

## 3.2.0

### Minor Changes

- [#5585](https://github.com/LTplus-AG/ifc-lite/pull/5585) [`0200994`](https://github.com/LTplus-AG/ifc-lite/commit/02009943de1ca623b8f0f5bdc590ab6440689b98) Thanks [@louistrue](https://github.com/louistrue)! - `parseParquetStream` now asks the server to share geometry across stream batches (`stream_shapes=cross-batch`, [#5407](https://github.com/LTplus-AG/ifc-lite/issues/5407)), so a streamed model downloads each distinct shape once instead of once per batch. The client keeps the shapes earlier batches sent and decodes each batch against them. It refuses a batch whose stated `vertex_base` / `index_base` does not match what it has received, or whose `batch_number` is out of sequence, instead of drawing one shape's vertices for another or silently losing a batch's meshes. Against a server that predates the option, batches carry no bases and decode on their own, as before.

## 3.1.0

### Minor Changes

- [#5305](https://github.com/LTplus-AG/ifc-lite/pull/5305) [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking (`@ifc-lite/ids`):** `PropertyValueResult.dataType` and `PropertySetInfo` properties' `dataType` are now `string | undefined`, where `undefined` means the type is unknown. Code that assumed a `string` must handle `undefined`.
  
  An IDS property facet that requires a `dataType` now **fails** when the property's dataType is unknown, instead of skipping the check ([#5224](https://github.com/LTplus-AG/ifc-lite/issues/5224)). A spec that demanded `IFCBOOLEAN` used to pass `"not-a-boolean-at-all"` whenever the stored property carried no dataType.
  
  - `@ifc-lite/ids`: the new failure type `PROPERTY_DATATYPE_UNKNOWN` holds under every optionality, `prohibited` included, so "cannot verify" is never a pass. It has messages in both formatters and in en/de/fr. Only a property flagged `dataTypeMixed` (an `IfcPropertyTableValue`, whose columns differ in type by design) is exempt, and it defers to the value match, as upstream ifctester does. The property overlay resolver no longer manufactures `''` for a correction created without a dataType. `PropertySetInfo` properties now type `dataType` as `string | undefined` and gain `dataTypeMixed`. A predefined property set's attributes (`IfcDoorPanelProperties.PanelOperation`, …) take their declared EXPRESS type as their dataType.
  - `@ifc-lite/parser`: `IfcPropertyListValue` and `IfcPropertyEnumeratedValue` carry the one `dataType` their members share, and a table sets `dataTypeMixed`. The new export `getAttributeTypeForSchema` returns an attribute's declared EXPRESS type.
  - `@ifc-lite/data`: `Property` gains `dataTypeMixed`.
  - `@ifc-lite/server-client`: `Property` gains `data_type_mixed`, decoded from the server's new `data_type_mixed` column (data-model payload v7).

## 3.0.1

### Patch Changes

- [#5110](https://github.com/LTplus-AG/ifc-lite/pull/5110) [`bb17a78`](https://github.com/LTplus-AG/ifc-lite/commit/bb17a78703ee090969136613fd64103dbf30d218) Thanks [@dependabot](https://github.com/apps/dependabot)! - Support `parquet-wasm` 0.8 while retaining compatibility with generated server templates on 0.7.

## 3.0.0

### Major Changes

- [#4751](https://github.com/LTplus-AG/ifc-lite/pull/4751) [`5bd1d89`](https://github.com/LTplus-AG/ifc-lite/commit/5bd1d8905e461815e8749b4c893e67b11a746e53) Thanks [@louistrue](https://github.com/louistrue)! - `mesh_coordinate_space` is typed as the server's three-tier union (`'site_local' | 'model_rtc' | 'raw_ifc'`) on all five response and metadata-header interfaces, instead of `string`, and the client drops a value outside those three rather than passing it off as a tier. The union, a narrowing helper and the tier list are exported as `MeshCoordinateSpace`, `asMeshCoordinateSpace`, `withNarrowedCoordinateSpace` and `MESH_COORDINATE_SPACES`.
  
  Major rather than minor, because both halves are breaking for a 2.x consumer:
  
  - **Type.** `ParseResponse`, `ParquetMetadataHeader`, `ParquetParseResponse`, `OptimizedParquetMetadataHeader` and `OptimizedParquetParseResponse` are plain exported interfaces, so anything that CONSTRUCTS one (a test fixture, a mock server, a hand-rolled cache entry) with `mesh_coordinate_space: someString` stops compiling. Reading the field into a `string` is unaffected, because the union is assignable to `string`.
  - **Runtime.** A server that sends a fourth value now reads as absent, with a console warning, where it used to read as that value.
  
  **Migration.** Where you construct one of those interfaces, give the field one of the three literals, or run your value through `asMeshCoordinateSpace(value)`, which returns `MeshCoordinateSpace | undefined`:
  
  ```ts
  import { asMeshCoordinateSpace, type MeshCoordinateSpace } from '@ifc-lite/server-client';
  
  const space: MeshCoordinateSpace | undefined = asMeshCoordinateSpace(fromSomewhereElse);
  ```
  
  Where you read it, nothing changes unless you relied on an unrecognised tag surviving the round trip; absence was already the documented state for a server that does not declare one.

## 2.2.0

### Minor Changes

- [#4653](https://github.com/LTplus-AG/ifc-lite/pull/4653) [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b) Thanks [@louistrue](https://github.com/louistrue)! - Read `IfcMapConversionScaled` FactorX, FactorY and FactorZ and apply them per axis before the rotation, as the Rust georeference does. `MapConversion` gains optional `factorX`, `factorY` and `factorZ`, and the server-client `Georeferencing` gains optional `factor_x`, `factor_y` and `factor_z` (absent in older server responses; treat a missing factor as 1). A non-finite factor refuses the whole conversion; a zero factor reads as 1. The viewer now also applies the effective `Scale` to heights, as the IFC transform does, so a plain `IfcMapConversion` with a non-unit `Scale` after unit bridging (for example 0.9996) scales heights as well as eastings and northings.

## 2.1.0

### Minor Changes

- [#4463](https://github.com/LTplus-AG/ifc-lite/pull/4463) [`069020f`](https://github.com/LTplus-AG/ifc-lite/commit/069020f0ef51e8908c6fe86e6c3da011418d42d8) Thanks [@louistrue](https://github.com/louistrue)! - Carry qualified direct representation-item provenance on symbolic fills. The viewer uses matching mesh owner and item identities through the canonical federation mapping to omit duplicate 3D fill overlays while retaining the original 2D drawing primitives.

## 2.0.0

### Major Changes

- [#3851](https://github.com/LTplus-AG/ifc-lite/pull/3851) [`1389598`](https://github.com/LTplus-AG/ifc-lite/commit/1389598ac7e8c4986a89b50d7671cbb5028ab066) Thanks [@louistrue](https://github.com/louistrue)! - `parquet-decoder.ts` imported `parquet-wasm/esm/arrow2.js`, an entry point parquet-wasm removed in 0.6, while `peerDependencies` advertised `parquet-wasm >=0.5.0`. In-repo that range auto-installed 0.5.0, where the path still existed, so nothing here failed; a consumer who installed 0.7 (what the rest of this workspace pins) got a missing module the first time any Parquet decode ran. The decoder now imports the package entry point `parquet-wasm` and lets its export map pick the build, the same shape `@ifc-lite/export` already uses, and the peer range narrows to `^0.7.2`, the version that entry point is verified against. A new test decodes a payload written by the resolved parquet-wasm, so the dropped entry point cannot come back unnoticed.
  
  **Breaking:** this drops support for parquet-wasm 0.5 and 0.6. parquet-wasm 0.5 declares no `exports` and no `main`, so under Node the new bare `import('parquet-wasm')` fails outright with `ERR_MODULE_NOT_FOUND` (verified against 0.5.0). A consumer still on 0.5 whose Parquet decoding worked before gets a hard failure, not a peer-dependency warning: upgrade to `parquet-wasm@^0.7.2` alongside this release.

### Minor Changes

- [#3904](https://github.com/LTplus-AG/ifc-lite/pull/3904) [`34aacc6`](https://github.com/LTplus-AG/ifc-lite/commit/34aacc689d26cbaa15c3bdd4c06d5c710f5676c6) Thanks [@louistrue](https://github.com/louistrue)! - `decodeParquetGeometry` now applies the per-mesh rotation the flat Parquet transport carries under the server's shared-shape layout ([#3888](https://github.com/LTplus-AG/ifc-lite/issues/3888)), and the client asks for that layout by default. Occurrences of one shape share a single block of vertices there, and `rot0..rot8` plus `origin_x/y/z` are what put each of them back where it belongs (`world = origin + R * p`) — decoding without the rotation draws every occurrence of a shared shape unrotated at the template's placement.
  
  It is the same `applyInstanceRotation` the optimized decoder has used since [#3575](https://github.com/LTplus-AG/ifc-lite/issues/3575), on the same columns in the same frame, rather than a second implementation. A payload without the rotation columns decodes exactly as before: absent means identity, and a partial or short block (truncated wire data) also falls back to identity rather than reading `undefined` into the matrix.
  
  The opt-in signal (`parquet_layout=shared-shapes`) is sent on all four endpoints that touch the flat geometry cache — the two parse routes, the cache check and the cached-geometry fetch — because the two layouts are stored under separate keys and a check that omitted it would answer about the other entry. The optimized route does not get the parameter; it has its own format and its own key.
  
  **A pinned older copy of this package keeps working**, and that is the point of the opt-in: it never sends the signal, so an upgraded server keeps producing the layout it understands. Upgrading is what gets you the smaller payload.
  
  One thing to check if you consume `MeshData` from the flat route directly: `origin` was `[0, 0, 0]` on every row from a default native server until now, so code that folded it in and code that ignored it behaved identically there. Under the shared-shape layout it carries real values, and world-space consumers must fold it. (`IFC_LITE_LOCAL_FRAME` has made native origins non-zero since [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841), so a deployment that sets it was already relying on that.)

- [#3595](https://github.com/LTplus-AG/ifc-lite/pull/3595) [`cfee55b`](https://github.com/LTplus-AG/ifc-lite/commit/cfee55b287075eddbe10cc37d4c0d70caaac7279) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `decodeOptimizedParquetGeometry` now accepts optimized-format version 3 (issue [#3575](https://github.com/LTplus-AG/ifc-lite/issues/3575)), which carries a per-instance rotation (`rot0..rot8`, row-major 3x3) alongside the existing per-instance `origin_x/y/z` — the server's fix for rotated `IfcMappedItem` reuse (furniture, pipe runs, repeated structural members) that previously never deduplicated. `buildMeshesFromOptimizedTables` applies the rotation to the shared template's local vertices/normals before `origin` places them, so `world = origin + R * template_position`; version-2 payloads (no rotation columns) and any instance without a verified rotation decode exactly as before (identity rotation, origin-only placement).

- [#3907](https://github.com/LTplus-AG/ifc-lite/pull/3907) [`4bdab03`](https://github.com/LTplus-AG/ifc-lite/commit/4bdab03efb71f878f307ceb3767beb83d8c8b0f6) Thanks [@louistrue](https://github.com/louistrue)! - Streaming cache hits no longer pay for the upload.
  
  `POST /api/v1/parse/parquet-stream` keys on the SHA-256 of the bytes it
  receives, so the whole file had to arrive before the cache could be consulted.
  On a 40 MB model that upload was the entire cost of a hit. The route now also
  accepts `?sha256={hex}` with no request body: if everything the replay needs is
  already cached it streams it back, and otherwise answers 404 meaning "send the
  file". A hash that arrives alongside a body is ignored, so the received bytes
  still decide which entry is read and written.
  
  `parseParquetStream` in `@ifc-lite/server-client` hashes the file locally and
  probes before uploading. The probe degrades to the upload whenever it is not
  answered, so pointing an upgraded client at a server that predates this change
  still works. This also makes a hit progressive: it used to fetch the
  whole model through `/cache/geometry` and hand it over as one batch. Pass
  `{ skipCacheProbe: true }` to upload straight away.

- [#3869](https://github.com/LTplus-AG/ifc-lite/pull/3869) [`e5b8dbc`](https://github.com/LTplus-AG/ifc-lite/commit/e5b8dbc7e037aa049d56b1fb3bd1b55c034f9114) Thanks [@louistrue](https://github.com/louistrue)! - Decode the relationships table's new `rel_id` column: `Relationship.rel_id` carries the express id of the `IfcRel*` entity that produced the row. The field is optional and stays `undefined` against a server that does not send the column, so an older server keeps decoding unchanged.

### Patch Changes

- [#3863](https://github.com/LTplus-AG/ifc-lite/pull/3863) [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f) Thanks [@louistrue](https://github.com/louistrue)! - Type-only fix: `ParseResponse.geometry_diagnostics` no longer points at a stale copy of `GeometryDiagnostics`. The copy had missed `schemaVersion`, `worstHosts.bbox`, `worstHosts.triangleCount` and `oversizedRefDrops`, all of which the Rust server serialises, so reading one meant a type error and a cast. A compile-time contract test now compares the client's copy with the canonical type in `@ifc-lite/geometry` field for field, so the two cannot drift again.
  
  `@ifc-lite/server-client` keeps its empty `dependencies` map: no dependency on `@ifc-lite/geometry` was added, and the runtime is untouched.
  
  `@ifc-lite/geometry` gains `GeometryDiagnostics.oversizedRefDrops` (optional) and sums it in `mergeGeometryDiagnostics`. The Rust pass has emitted the counter since [#3752](https://github.com/LTplus-AG/ifc-lite/issues/3752); no TypeScript consumer could read it, and the merge dropped it on every fold.
  
  The client copy also declares `totalUnsupportedItems` / `unsupportedItemsByType` ahead of the canonical type so that PR [#3691](https://github.com/LTplus-AG/ifc-lite/issues/3691), which adds those two fields in `@ifc-lite/geometry`, does not collide with this change. The contract test allowlists exactly those names and fails once [#3691](https://github.com/LTplus-AG/ifc-lite/issues/3691) lands, which is the signal to delete the allowlist entry.
  
  The Rust producer now omits `worstHosts.firstFailureLabel`, `worstHosts.bbox` and `worstHosts.triangleCount` from the JSON when they are `None`, instead of writing an explicit `null`. The TypeScript mirrors declare them as `field?: T`, which means the key is absent; the wasm boundary already matched that because `serde_wasm_bindgen` writes `None` as `undefined`, but the server response goes through `serde_json`, which wrote `null`. A consumer guarding with `!== undefined` typechecked and then threw. Deserialisation is unchanged: a missing key and an explicit `null` both read back as `None`, so older payloads still parse.

- [#3858](https://github.com/LTplus-AG/ifc-lite/pull/3858) [`3174ee9`](https://github.com/LTplus-AG/ifc-lite/commit/3174ee9d5b72d3d07c7b8c41238ae84221ae89fd) Thanks [@louistrue](https://github.com/louistrue)! - `MetadataResponse` now carries `oversized_id_count` and `malformed_record_found`, so a client can tell a whole file from a truncated one.
  
  `POST /api/v1/parse/metadata` walks its own entity scanner and returned a 200 whose `entity_count` was computed over the bytes before the scan stopped. Both ways that happens were invisible to the caller: a record whose instance name does not fit `u32` is skipped ([#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395)), and a record with no terminating `;` — an unterminated string or comment, or a truncated file — stops the scan outright ([#3695](https://github.com/LTplus-AG/ifc-lite/issues/3695)). A model that came back short read exactly like a small one.
  
  The server now reports both to its own sink and puts both on the response. Counting behaviour is unchanged; only the silence is fixed. `oversized_id_count > 0` means `entity_count` is short by that many records; `malformed_record_found === true` means it covers only the bytes before the break, so the answer is a partial view of the file rather than a smaller file.
  
  Both fields are optional, following the same "absent on older servers" convention as `ParseResponse.mesh_coordinate_space`. Absence is not zero: a server that predates these fields sends neither, which means the response was not scanned for either condition, never that the file is clean. Branch on presence before reading the value.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3571](https://github.com/LTplus-AG/ifc-lite/pull/3571) [`3e61c40`](https://github.com/LTplus-AG/ifc-lite/commit/3e61c407e8b274c85ea4c74bd3b0d63cfc1c300f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `decodeDataModel` no longer fabricates `0` for a legitimately-null nullable numeric column. Both `elevation` (a storey whose elevation cannot be resolved) and `thickness` (every non-layer material association — single material, list, constituent) are server-emitted as nullable `Float64` Parquet columns; reading them via `Vector.toArray()` returns the column's raw values buffer, which carries `0` at a NULL row's slot rather than a detectable sentinel. A storey with no resolvable elevation, or a material that is not a layer, previously decoded with a real-looking `elevation: 0` / `thickness: 0` instead of `undefined` — silently wrong data that downstream code (which already checks `!== undefined` for both fields) could not distinguish from a genuine zero-elevation storey or a zero-thickness layer. Both columns are now read through a null-safe path (`parquet-nullable.ts`) that consults the column's own validity per null-containing row.

## 1.24.0

### Minor Changes

- [#3210](https://github.com/LTplus-AG/ifc-lite/pull/3210) [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d) Thanks [@louistrue](https://github.com/louistrue)! - Carry representation-item identity across the wasm boundary, and stop delivering material ids in the same field.
  
  `MeshData` gains two DISJOINT fields. `geometryItemId` is always the `IfcRepresentationItem` a mesh was tessellated from, so a host can drill from a rendered piece into an `IfcWindow`'s pane or frame and navigate to that entity in source. `materialId` is always the `IfcMaterial` whose layer a mesh slices. Never both — a consumer that ignores the distinction still cannot read one as the other.
  
  The router already kept each item's STEP id and it already reached the server REST payload; `MeshDataJs::from_mesh_data` did not copy it, so the browser never saw it. And for material-layered walls and slabs the same field carried the layer's `IfcMaterial` id, so following it to source landed on the wrong entity with nothing to warn the caller.
  
  `geometryClass === 3` cannot discriminate the two: it is stamped from a static material-index check made before the geometry runs, while the layered path can bail at runtime and emit representation-item submeshes under that class. The discriminator therefore lives on `SubMeshCollection`, set where the layered slabs are built.
  
  Neither field is ever `0`. `IfcMaterialLayer.Material` is optional, so an air gap reaches the mesher as `material_id 0` — that is the decoder's "no reference" sentinel, not an entity, and STEP instance names start at `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`. Twelve slabs of `duplex.ifc` reported `IfcMaterial #0` before this was filtered at the setter. An air-gap slab is still meshed; it simply reports no material.
  
  Both fields cross the boundary, both wasm converters carry them, the REST wire shape and `convertServerMesh` carry them, and the cache format gains them at v14 — without that, a cache-restored session silently lost the identity.
  
  BREAKING FOR THE RUST CRATE, and this changeset cannot express it. `ifc-lite-processing` is published to crates.io (`scripts/release-crates.mjs`), `MeshData` gains a public field, and `with_style_metadata(self, material_name, geometry_item_id)` becomes `with_style_metadata(self, material_name, source_id, id_is_material)` — two caller-supplied arguments to three. Both break downstream, and both are demonstrated in-repo: the added field broke the `MeshData` struct literal in `rust/export/src/usd/tests.rs`, and the new argument broke the call in `rust/processing/src/element.rs`. `scripts/sync-versions.js` derives the Cargo workspace version from the highest npm package version, so a `minor` here ships 6.0.1 → 6.1.0 and a consumer pinned to `ifc-lite-processing = "6"` breaks on `cargo update`. This was ungated when the paragraph was written and is not any more. `scripts/check-rust-semver.mjs` ([#3216](https://github.com/LTplus-AG/ifc-lite/issues/3216)) asks `cargo-semver-checks` what bump each crate's API change requires, compares it with the bump the derived version actually carries over the crate's latest crates.io release, and fails when the version is the smaller of the two — and its lint set recognises BOTH breaks named above, a field added to a `pub` struct that callers construct literally and a changed argument count. It runs as the `Rust crate semver` lane on PRs and again before the crates.io publish. The remedy it leaves for a break like this one is `rust-major-offset.json`, which advances the Rust major without inventing an npm major.

### Patch Changes

- [#3307](https://github.com/LTplus-AG/ifc-lite/pull/3307) [`4e30bd1`](https://github.com/LTplus-AG/ifc-lite/commit/4e30bd19ab878d4d42642a77679a1ef5d75b0dad) Thanks [@louistrue](https://github.com/louistrue)! - Decode `geometry_item_id` and `material_id` from the Parquet mesh transport, so drill-to-source works on the binary path and not only on JSON ([#3215](https://github.com/LTplus-AG/ifc-lite/issues/3215)). Both are absent-marked with an explicit `0xFFFFFFFF` sentinel rather than a null, because a nullable UInt32's values buffer is undefined at null rows and parquet-wasm 0.7.x leaks the neighbouring row's id into it.

- [#3280](https://github.com/LTplus-AG/ifc-lite/pull/3280) [`8dd8a9d`](https://github.com/LTplus-AG/ifc-lite/commit/8dd8a9db10a2b2388a4e92f92f0835468ee58a69) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Derive the fast-boot spatial tree's type gate from the generated schema instead of a hand-written list of fourteen names.
  
  `is_quick_spatial_type_ci` decides which entities become nodes in the bootstrap
  spatial tree — the hierarchy the viewer shows while a file is still loading. It
  hand-listed fourteen entity names, and a hand list is only ever as complete as
  whoever last audited the schema. It was missing `IfcMarineFacility`,
  `IfcMarinePart` and `IfcFacilityPartCommon`, so an IFC4.3 harbour or a generic
  facility with common parts lost its whole branch from that tree: the facility
  was never inserted as a node, so nothing aggregated beneath it could be
  reparented either.
  
  The gate now asks `ifc_lite_core::IfcType` directly — `IfcProject`, plus
  `IfcSpatialZone`, plus the whole `IfcSpatialStructureElement` closure — the same
  move `rooted_type.rs` made for `IfcRoot`. Newly recognised as fast-boot spatial
  nodes: `IfcMarineFacility`, `IfcMarinePart`, `IfcFacilityPartCommon` and
  `IfcSpatialStructureElement` itself. Nothing previously recognised is dropped.
  
  `IfcExternalSpatialElement` stays out on purpose. It is an `IfcSpatialElement`,
  but it descends from `IfcExternalSpatialStructureElement`, carries none of the
  `WR41` aggregation rule that defines the containment hierarchy, and models a
  space *boundary* volume rather than a container — admitting it would put a
  permanently parentless node in the tree.

## 1.23.1

### Patch Changes

- [#3123](https://github.com/LTplus-AG/ifc-lite/pull/3123) [`cf0ad86`](https://github.com/LTplus-AG/ifc-lite/commit/cf0ad86deae6e7411dde42806be424c218d2e76c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bound the symbolic revisit budget across the whole extraction instead of resetting it per representation item.
  
  A drawing whose repeated traversal was spread across many top-level items was
  previously unbounded: each item got a fresh budget, so a file of N items could
  spend N times the intended limit. The budget now lives on the extraction and is
  charged once per revisit wherever it happens.
  
  Two consequences worth knowing before upgrading:
  
  - `truncated` can now appear on files that did not report it before, with
    reason `item-revisits`. Nothing is dropped silently — that is the point of
    reporting it — but a consumer that treats any `truncated` as an error will
    see it more often. The bound's value was not re-sized for its wider scope, so
    a large nested block import spread over many products can truncate where it
    previously completed.
  - First visits are still never charged, and the "seen" set stays per item, so
    re-placing one library block many times is not counted as revisiting it.

## 1.23.0

### Minor Changes

- [#3122](https://github.com/LTplus-AG/ifc-lite/pull/3122) [`78d85dc`](https://github.com/LTplus-AG/ifc-lite/commit/78d85dcd4c59ee5b3b3b7857a454113c4911bc36) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a symbolic-extraction cycle silently truncating with no reported reason.
  
  `extract_symbolic_item`'s path guard (`ItemWalk::enter_node`) returns `false` when the walk revisits a node already on its current path — the representation graph closes a cycle. Both call sites (`item_walk.rs`, for a revisited item id, and `items.rs`, for a revisited representation reached through a different item id) dropped the subtree with a bare `return` and recorded nothing, so a cycle-truncated `SymbolicData` was byte-identical to a complete one: no field, count, or flag distinguished them.
  
  Both sites now call the existing `note_item_bound` reporting mechanism with a new `SymbolicTruncationReason::ItemCycle` variant (wire spelling `item-cycle`), so a cycle-truncated result now carries `truncated: { reason: "item-cycle", emitted, limit: undefined }` like every other bound. `SymbolicTruncationReason` on the TypeScript side gains the same variant.

- [#2967](https://github.com/LTplus-AG/ifc-lite/pull/2967) [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327) Thanks [@louistrue](https://github.com/louistrue)! - Bound symbolic extraction by output size, and report every truncation with the reason it happened.
  
  `extract_symbolic_data` accumulated into one `SymbolicData` across every product, so the per-item recursion bounds left the file-level total unbounded: a crafted 1.13 MB upload produced 20,002,500 primitives and 2.74 GB RSS on a path the server calls with raw uploaded bytes. Separately, well-formed drawings lost content to the per-item bounds with no way for a consumer to tell a clipped result from a complete one.
  
  Extraction now stops at 2,000,000 primitives or 256 MiB of estimated output, whichever comes first, and `SymbolicData` gains a `truncated` field naming which bound fired: `element-count`, `output-bytes`, `item-depth` or `item-revisits`.
  
  The byte bound is the load-bearing one, and it has to charge **every** variable-length field. A count-only cap is not a memory bound: per-primitive size is attacker-controlled and the fan-out re-emits one leaf up to the cap, cloning it each time. Charging only the obvious field is the same hole one door along — a text leaf with a 4 KB `BoxAlignment` reached 3.45 GB while the accountant thought it had spent 54.9 MB and the bound never fired. Both are now charged and both are pinned by tests.
  
  The per-item reasons matter as much as the extraction ones: a nested block import can lose 60% of its curves to the per-item revisit budget while the whole-file totals sit far below either extraction bound, so a diagnostic reporting only the extraction bounds would have stayed silent on exactly that case. A per-item bound marks the result truncated but does not stop the extraction — one deep item must not abandon the rest of the file.
  
  Marked `minor`: `SymbolicData` gains a public field, so an exhaustive struct literal in a downstream Rust consumer needs `..Default::default()`. The wire shape is unchanged for a complete extraction — `truncated` is `skip_serializing_if`, so cache keys do not move and JSON written before the field existed still deserializes.
  
  The flag is carried through the WASM boundary (`SymbolicRepresentationCollection.truncatedAt`) as well as the HTTP route, and added to the `SymbolicData` TypeScript interface. Geometry is client-side only in the viewer, so a flag surviving only the server route would have left the browser silently truncating.
  
  Not addressed here: `apps/server/src/routes/parse/json.rs` clones the response and serializes it up to three more times after its admission permit scope ends. That amplifies the whole `ParseResponse` (dominated by meshes), is a different mechanism from the structural amplification this fixes, and is deferred rather than closed.

## 1.22.2

### Patch Changes

- [#2843](https://github.com/LTplus-AG/ifc-lite/pull/2843) [`5d68a13`](https://github.com/LTplus-AG/ifc-lite/commit/5d68a13f7e2ed9c9754242b624abfa7343888f14) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two `server-client` request paths that had drifted from their siblings.
  
  `parseParquetStream`'s SSE reader was never released on a throwing path (a
  terminal `error` event, or any exception mid-loop) — `response.body`'s
  `ReadableStreamDefaultReader` stayed locked, leaking the underlying
  connection. `parseStream` already wraps its identical read loop in a
  `try`/`finally` that calls `reader.releaseLock()`; `parseParquetStream` now
  does the same.
  
  `getCached` (`GET /api/v1/cache/{key}`) never sent the configured bearer
  token, even though every other request method does via `authHeaders()` and
  the route is one of the server's `protected_routes` (bearer-gated whenever
  `IFC_SERVER_API_TOKEN` is set). A client configured with `token` would get a
  401 from `getCached` while every other call succeeded.

## 1.22.1

### Patch Changes

- [#2370](https://github.com/LTplus-AG/ifc-lite/pull/2370) [`1e13943`](https://github.com/LTplus-AG/ifc-lite/commit/1e139434adac8e98e6e40c989b257e5ec87aa20a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `decodeDataModel` now validates the length prefix of every length-prefixed section in the wire format, not just the optional appended ones. Previously only the classification/material/document reader (`readOptionalSection`) checked a section's length against the remaining buffer and threw a clear `Malformed data model: ...` error; the five required top-level sections (entities, properties, quantities, relationships, spatial) and the five nested spatial sub-sections (nodes and the four element-to-storey/building/site/space lookup tables) had no such check, so a truncated or corrupted required section instead surfaced as a raw engine error (`RangeError: Offset is outside the bounds of the DataView`, or `TypeError: Invalid typed array length: ...`) from deep inside `decodeDataModel`/`parseLookupTable` — still a thrown error, just an unhelpful one to diagnose.

  All ten length-prefixed reads now share one bounds-checking helper, so a truncated required section reports which section and how many bytes are missing, matching the existing optional-section error. A well-formed model with legitimately empty required tables (e.g. no quantities, no relationships) is unaffected: a Parquet-encoded table's byte length is never zero even with zero rows (file magic + schema + footer), so the zero-length check only ever rejects genuine truncation.

  The optional-section reader is also tightened, which is the one behaviour change here. It treated "fewer than 4 bytes remain" as "section absent", which is right for the older-payload shape that ends exactly after the last required section, but also swallowed one to three trailing bytes — a length prefix cut short — and reported it as a successful decode with the classification, material and document tables silently dropped. Absence now requires the buffer to end exactly at the boundary; a short prefix throws `Malformed data model: truncated classifications section length prefix (remaining=N)` like every other truncation. Genuine older payloads decode exactly as before.

## 1.22.0

### Minor Changes

- [#2421](https://github.com/LTplus-AG/ifc-lite/pull/2421) [`81e5415`](https://github.com/LTplus-AG/ifc-lite/commit/81e541588ff5e5665b9091179a87bc4d03cd77f9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Declare the unresolved-elevation sentinel on `symbolic_data`: `SymbolicGridAxis`, `SymbolicPolyline`, `SymbolicCircle`, `SymbolicText` and `SymbolicFillArea` now type `world_y` as `number | null` instead of `number`.

  **This is a type correction, not a wire change.** The server has always been able to send `null` here. `world_y` is `f32::NAN` in the Rust model when the placement chain resolved no elevation, and `serde_json` writes a non-finite float as JSON `null` — so the payload already carried `null` while the declaration promised `number`. `hatch_angle_secondary` on `SymbolicFillArea` was already declared `number | null` for exactly this reason; the elevation fields were the ones left lying. The bytes on the wire are byte-identical before and after, now pinned by a fixture emitted from the Rust serializer itself (`packages/server-client/src/__fixtures__/symbolic-unresolved-wire.json`) and asserted from both sides.

  **`null` is not `0`.** `world_y: 0` is a real elevation at datum; `world_y: null` means the server never resolved one. Branch on `x === null` — do not coerce, because `Number(null)` is `0` and would silently invent a datum-level elevation for every unresolved primitive. Anything that buckets, sorts or filters by elevation must exclude the `null`s rather than fold them into the zero bucket. An omitted key stays distinct from both: the server rejects a payload with `world_y` missing outright, so a truncated body can never masquerade as "elevation unknown".

  **Migrating.** Marked `minor` because the widened type can fail compilation where the old one did not: `const y: number = axis.world_y` now needs a `null` branch (or `?? fallback`, chosen deliberately). No runtime behaviour changes for a consumer that was already handling the values it actually received.

  Shipped alongside a Rust-side fix (`ifc-lite-processing`, `ifc-lite-server`) for the same sentinel: the derived `Deserialize` could not read `null` back into an `f32` (`invalid type: null, expected f32`), so the server's own symbolic cache could not re-read the blob it had just written. One unresolved scalar anywhere in a model made the entire `{cache_key}-symbolic-v1` entry unparseable, and `load_cached_symbolic`'s error fallback then served `SymbolicData::default()` — every replayed request silently returned no 2D symbols at all, for the whole model.

### Patch Changes

- [#2368](https://github.com/LTplus-AG/ifc-lite/pull/2368) [`22a1eae`](https://github.com/LTplus-AG/ifc-lite/commit/22a1eae0d2b349d9abd18c7aced0c57a2f90c03a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a mesh `origin` decode defect in `parquet-tables.ts`'s `transformFields`: `origin_x/y/z` are `Float64` columns server-side and can legitimately carry `NaN`/`Infinity` on a corrupted payload, but the truthiness check (`originX[index] || originY[index] || originZ[index]`) treated a NaN component as "present" whenever at least one of the other two components was truthy — a partially-NaN origin (e.g. `[NaN, 5, 0]`) rode straight through into `MeshData.origin`, where a NaN can later poison `expandModelBoundsWithFlatVertices` / scene-bounds arithmetic for the whole model. An all-NaN origin was already dropped (NaN is falsy), so the two corruption shapes were handled inconsistently.

  Both now fall back to "no origin" — the same graceful degradation `originIsUsable` already applies to a structurally short/absent column set — rather than throwing, matching this file's existing convention of reserving thrown errors for structural malformation (missing columns, length mismatches, out-of-bounds ranges) and never for a value inside an otherwise well-formed float column. A normal finite origin and the existing all-zero-origin-omitted behavior are unchanged. Applies to both the standard (`buildMeshesFromTables`) and optimized/instanced (`buildMeshesFromOptimizedTables`) decode paths, which share `transformFields`.

## 1.21.1

### Patch Changes

- [#2083](https://github.com/LTplus-AG/ifc-lite/pull/2083) [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `IfcServerClient.parseStream()` reporting a truncated stream as a successful parse, and log four failures that were previously invisible.

  **Behaviour change (`@ifc-lite/server-client`):** `parseStream()` now throws `Stream ended without a complete event` when the SSE stream finishes without a `complete` or `error` event. Previously, a connection that dropped mid-parse — or a final frame truncated mid-JSON, whose `JSON.parse` failure was swallowed by a bare `catch {}` — ended the async generator normally, so `for await (const event of client.parseStream(file))` simply exited and the caller saw a successful parse that had produced only part of the model. The sibling `parseStreamToParquet()` already enforced this contract (`Stream ended without complete event`); the two paths now agree. Consumers that `break` out of the loop early are unaffected: an early return does not run the check.

  Two further `parseStream()` fixes: a malformed SSE frame is now reported via `console.warn` instead of being dropped silently, and `yield` has been moved out of the `try` that wraps `JSON.parse`, so an error thrown into the generator by the consumer propagates instead of being swallowed as if it were a bad frame.

  New warnings elsewhere, no behaviour change:

  - `@ifc-lite/extensions` — an `AuditLog` subscriber that throws now warns once per listener (latched, so a persistently broken subscriber cannot log once per audited action). Delivery to the other listeners is unchanged.
  - `@ifc-lite/collab-server` — the layer-registry auto-merge path warns when it skips because the pushed layer cannot be read, when a ref layer cannot be read during the idempotency probe, and when a merge attempt throws. Auto-merge failures are still contained and still never fail the push that triggered them; they are just no longer invisible to the operator.
  - `@ifc-lite/sdk` — `bsdd` warns when the paginated `classProperties` fallback fails. The partial result is still returned, but it is also cached, so one transient failure otherwise answered every later call for that URI until the entry expired.

## 1.21.0

### Minor Changes

- [#1848](https://github.com/LTplus-AG/ifc-lite/pull/1848) [`2738f9b`](https://github.com/LTplus-AG/ifc-lite/commit/2738f9b51efd3795259bd4c8870cf13016a989ba) Thanks [@louistrue](https://github.com/louistrue)! - Issue [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841): decode the server entity table into a compact columnar index (`ServerEntityIndex`) instead of a giant `Map<number, EntityMetadata>`, avoiding the V8 2^24 Map ceiling and reusing the canonical `CompactEntityIndex` for `entityIndex.byId`. `DataModel.entities` is now a `ServerEntityIndex` rather than a `Map` (minor bump): it keeps the raw decoded columns (`columns`) for indexed consumption and exposes a Map-compatible read surface (`size`/`get`/`has`/iteration/`keys`/`values`/`entries`/`forEach`), materializing `EntityMetadata` rows lazily via binary search over a sorted expressId view.

### Patch Changes

- [#1848](https://github.com/LTplus-AG/ifc-lite/pull/1848) [`2738f9b`](https://github.com/LTplus-AG/ifc-lite/commit/2738f9b51efd3795259bd4c8870cf13016a989ba) Thanks [@louistrue](https://github.com/louistrue)! - Carry the canonical per-mesh `origin` and `geometry_class` through the server
  geometry wire contract (issue [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841)). The server parquet serializers previously
  dropped both, so origin-relative geometry collapsed onto the world origin and
  deduplicated (instanced) elements — e.g. repeated slabs — rendered every
  occurrence at the shared template coordinates ("N slabs collapse to one"). Both
  the standard and the optimized (instanced) parquet paths now emit the origin (in
  the same Y-up frame as positions; the optimized path carries it per instance so
  deduplicated templates place correctly) and `geometry_class`, and the decoders
  populate `MeshData.origin` / `MeshData.geometry_class` — matching the canonical
  `@ifc-lite/geometry` `MeshData`. Additive and backward-compatible: absent
  columns decode as origin `[0,0,0]` / class `0`, so world-baked payloads and
  caches from older servers are unaffected.

## 1.20.0

### Minor Changes

- [#1785](https://github.com/LTplus-AG/ifc-lite/pull/1785) [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation on server-parsed models now matches candidate values for multi-valued properties (enumerated / bounded / list / table), for INSTANCE-attached properties, identically to the in-browser path ([#1766](https://github.com/LTplus-AG/ifc-lite/issues/1766)). The server emits the same `values[]` candidate array `parsePropertyValue` produces — enumerated/list members, bounded lower/upper/setPoint (deduped), table defining-then-defined values — as a JSON-encoded nullable `values_json` column (data-model cache v4 → v5, sparse: only multi-value rows). The decoder parses it, `convertServerDataModel`'s `materializeProp` attaches it to the property entry, and the existing IDS bridge (`projectProperty` → facet `candidateValues`) consumes it unchanged, so a facet passes when the constraint matches ANY candidate (not just the joined display value). `@ifc-lite/data`'s `Property` gains an optional `values?: string[]`.

## 1.19.0

### Minor Changes

- [#1778](https://github.com/LTplus-AG/ifc-lite/pull/1778) [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3) Thanks [@louistrue](https://github.com/louistrue)! - Server-parse path now resolves the Lists attribute columns `Description`, `ObjectType`, `PredefinedType`, and `Tag` identically to the in-browser (WASM) path ([#1765](https://github.com/LTplus-AG/ifc-lite/issues/1765)). The server extracts them at the SAME schema-registry positions the WASM path resolves attribute names against — via a Rust index table generated from `@ifc-lite/parser`'s `SCHEMA_REGISTRY` (`scripts/generate-server-attr-indices.mjs`) — so the traps hold on both paths: `IfcSite` attr 7 (LongName) never surfaces as Tag, `IfcWallType` attr 4 (ApplicableOccurrence) never surfaces as ObjectType, and `CompositionType` enums never leak into PredefinedType. Data-model payload bumped to v4 with nullable `description`/`object_type`/`tag`/`predefined_type` entity columns; `@ifc-lite/data`'s `EntityTable` gains optional `getTag`/`getPredefinedType` accessors (server-parsed stores implement them; the WASM path keeps its on-demand source extraction).

- [#1759](https://github.com/LTplus-AG/ifc-lite/pull/1759) [`e49a1a0`](https://github.com/LTplus-AG/ifc-lite/commit/e49a1a020eaafd397af626e88a058b69122a1bd9) Thanks [@louistrue](https://github.com/louistrue)! - Server-parse path now resolves Type-level properties/QTOs in Lists/Schedules identically to the in-browser (WASM) path ([#1751](https://github.com/LTplus-AG/ifc-lite/issues/1751)), and adds a `Type` list column showing the element's IfcTypeProduct name ([#1754](https://github.com/LTplus-AG/ifc-lite/issues/1754)).

  Two things were broken on the server path and are fixed together:

  - **Every text/boolean property was garbled.** The server's property extractor only matched bare strings/numbers, so STEP's typed wrappers (`IFCLABEL('X')`, `IFCBOOLEAN(.T.)`) fell through to a Rust `Debug` string typed `"unknown"`. It now mirrors the WASM `parsePropertyValue` — resolving canonical value + kind (`string`/`boolean`/`logical`/`integer`/`real`) and carrying the raw measure tag (`data_type`, e.g. `IFCLENGTHMEASURE`) — so numeric cells sum/sort and unit conversion ([#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573)) works. `@ifc-lite/server-client`'s `Property` gains an optional `data_type` (data-model payload bumped to v3).

  - **Type sets never reached the client.** The server dropped `IfcRelDefinesByType` and never read a type's `HasPropertySets`. It now emits the type→element relationship plus a synthetic `TYPEHASPROPERTYSETS` edge per type-owned set, and the viewer merges those onto the type id (own sets first, name-deduped) — matching the WASM path exactly.

  `@ifc-lite/lists` adds a `Type` attribute column and an optional `getEntityDefiningTypeName` accessor on `ListDataProvider`. A cross-path parity test asserts identical `executeList` rows, column metadata, and group sums for the same file through both parse paths.

## 1.18.3

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

## 1.18.2

### Patch Changes

- [#1651](https://github.com/LTplus-AG/ifc-lite/pull/1651) [`52d861c`](https://github.com/LTplus-AG/ifc-lite/commit/52d861cdace765965dc79953916403b3ab0e3da6) Thanks [@louistrue](https://github.com/louistrue)! - Surface the rect-fast `deferTooManyOpenings` counter in the geometry diagnostics. The Rust `RectFastSummary` already emits it (the opening-count DoS cap, [#1649](https://github.com/LTplus-AG/ifc-lite/issues/1649)); the `GeometryDiagnostics.rectFast` and server-client types now include it (optional, defaulted to 0 when absent so older payloads merge cleanly), `mergeGeometryDiagnostics` sums it, and the CLI geometry report renders it in the rect_fast defer breakdown.

## 1.18.1

### Patch Changes

- [#1502](https://github.com/LTplus-AG/ifc-lite/pull/1502) [`7d5a031`](https://github.com/LTplus-AG/ifc-lite/commit/7d5a03191a768f68c5ddad878698d1aacb9940ef) Thanks [@louistrue](https://github.com/louistrue)! - fix(server-client): send the auth token on data-model and symbolic fetches

  `fetchDataModel` and `fetchSymbolic` were the only requests that omitted
  `authHeaders()`, so against a server started with `IFC_SERVER_API_TOKEN` the
  geometry parse succeeded but the follow-up data-model and symbolic fetches got
  401 and silently returned null — the model loaded with no properties and no
  annotations. Both now send the `Authorization` header like every other request.

  Also: the streaming parse cache-check now includes the parse query string
  (`parseQuery(options)`), matching the non-streaming path, so a cached result for
  a different tessellation quality is no longer returned as a hit.

## 1.18.0

### Minor Changes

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

## 1.17.1

### Patch Changes

- [#1404](https://github.com/LTplus-AG/ifc-lite/pull/1404) [`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC2X3 `ePset_MapConversion` / `ePset_ProjectedCRS` georeferencing so the authored EPSG code is read (not a fallback `EPSG:4326`), and route those models into the Cesium / federation pipeline.

  IFC2X3 has no native `IfcMapConversion`/`IfcProjectedCRS`, so tools like `ifc-georeferencer` store georeferencing in property sets per the buildingSMART guide. Three bugs dropped these models to the legacy `IfcSite` lat/long (`EPSG:4326`), so two files differing only by CRS (`EPSG:7415` RD+NAP vs `EPSG:28992` RD) both displayed the same wrong CRS:

  - The pset-name match was case-sensitive (`ePSet_`/`EPset_`) and missed the real-world `ePset_` casing — now matched case-insensitively in both the TS (`extractGeoreferencing`) and Rust (`GeoRefExtractor`) extractors.
  - The ePSet path never read `ePset_ProjectedCRS.Name` (nor `MapConversion.TargetCRS`), so the EPSG code was discarded — now surfaced, with typed `IFCLABEL(...)`/`IFCLENGTHMEASURE(...)` values unwrapped.
  - The viewer's on-demand extractor never loaded the property sets at all — now pulls in the georef ePSets + their values (only when no `IfcMapConversion` exists, deferred-atom safe).

  The viewer's Cesium/federation gate accepts the `ePSetMapConversion` source, and ePSet offsets are scaled by the project length unit (millimetres for these files) so the model reprojects to the correct location instead of ~1000× out of range. The offline reproject fallback for the compound `EPSG:7415` (datum reported as `RD`) now carries the Kadaster `+towgs84` shift.

## 1.17.0

### Minor Changes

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

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing TS↔Rust parity (alignment audit phase 1):

  - `@ifc-lite/parser`: `extractGeoreferencing` gains the IFC2x3 `ePSet_MapConversion` fallback with the same precedence as the Rust extractor (`IfcMapConversion` → ePSet → legacy `IfcSite` lat/long); `GeoreferenceInfo.source` union widens to include `'ePSetMapConversion'`.
  - `@ifc-lite/server-client`: `Georeferencing` gains optional `crs_description`, `map_zone`, `map_unit`, `map_unit_scale`, and `source` fields — the server now reports MapUnit-scaled conversions (e.g. 0.001 for millimetre-based files), picks the FIRST authored `IfcMapConversion` like the browser parser, normalises non-unit X-axis directions so `transform_matrix` agrees with `rotation_degrees`, and recognises site-only models via the `IfcSite.RefLatitude/RefLongitude` fallback.

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Server pipeline parity (alignment audit follow-up):

  - New `ParseRequestOptions.tessellationQuality` option on `parse` / `parseParquet` / `parseParquetStream` / `parseParquetOptimized` / `parseStream` — the server now honours the same `lowest…highest` detail levels the wasm path exposes via `setTessellationQuality` ([#976](https://github.com/LTplus-AG/ifc-lite/issues/976)'s server half). Default stays `medium`, byte-identical to historical output, and maps to the pre-existing cache keys.
  - The cached-geometry fast path forwards the quality option, so a `high` request can never be served a `medium` cache entry.
  - Fixed the "[client] Cache key mismatch" warning that fired on every fresh upload: the server cache key is the file hash plus request suffixes, so the sanity check now verifies derivation instead of equality.

## 1.16.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

## 1.16.1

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

## 1.16.0

### Minor Changes

- [#908](https://github.com/LTplus-AG/ifc-lite/pull/908) [`63a577f`](https://github.com/LTplus-AG/ifc-lite/commit/63a577f60941ea3dbfc2b75739bd322b41717f41) Thanks [@louistrue](https://github.com/louistrue)! - Expand the Server data model with **classifications**, **structured materials**,
  and **documents**, continuing the `@ifc-lite/parse` parity work (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  The browser parser exposes these via `extractClassifications` / `extractMaterials`
  / `extractDocumentsOnDemand`, but the server's data model only recorded the bare
  `IfcRelAssociatesMaterial` relationship triple (and nothing for classifications or
  documents). Now each is resolved into a flat, element-keyed shape on the data
  model fetched from `GET /api/v1/parse/data-model/{cache_key}`.

  Server (shipped in the `@ifc-lite/server-bin` binary), in `extract_data_model`:

  - **Classifications** (`IfcRelAssociatesClassification` → `IfcClassificationReference`):
    element id, code (`Identification`), reference name, location, and the owning
    system name (resolved by walking `ReferencedSource` to `IfcClassification`).
  - **Materials** (`IfcRelAssociatesMaterial`): resolves `IfcMaterial`,
    `IfcMaterialLayerSet(Usage)`, `IfcMaterialList`, and `IfcMaterialConstituentSet`
    into per-layer rows — set name, layer index, material name, **thickness in
    metres** (unit-scaled), `IsVentilated`, and category.
  - **Documents** (`IfcRelAssociatesDocument` → `IfcDocumentReference` /
    `IfcDocumentInformation`): identification, name, location, description.

  Each becomes a new Parquet table appended to the data-model payload. The tables
  are appended **after** the existing five, so the format stays backward
  compatible — older clients ignore the trailing bytes, and the updated decoder
  reads them only when present (no data-model cache-version bump, so no stale-cache
  `202` trap; new data appears once a file is reprocessed).

  Client (`@ifc-lite/server-client`):

  - New `ClassificationAssociation`, `MaterialAssociation`, `DocumentAssociation`
    types; `DataModel` gains `classifications`, `materials`, `documents` (empty when
    served by an older server/cache).

  Regression coverage: `data_model.rs` unit tests assert a wall with a two-layer
  material set (mm → metre thickness scaling), a Uniclass classification reference
  (system name resolved through `ReferencedSource`), and a document reference are
  all extracted and element-keyed.

- [#907](https://github.com/LTplus-AG/ifc-lite/pull/907) [`ce477ed`](https://github.com/LTplus-AG/ifc-lite/commit/ce477ed8c5b8320b4e9eb40c2b89ca97290e1830) Thanks [@louistrue](https://github.com/louistrue)! - Surface georeferencing and the length-unit scale from the Server's geometry
  endpoints, continuing the `@ifc-lite/parse` parity work (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  The browser parser exposes `IfcMapConversion` / `IfcProjectedCRS` georeferencing
  (`extractGeoreferencing`) and the length-unit scale (`extractLengthUnitScale`),
  but the server returned only a coarse `is_geo_referenced` boolean and kept the
  unit scale internal. Both are now carried inline on `ModelMetadata`, so they
  reach **every** geometry endpoint at once (JSON, SSE, Parquet, optimized Parquet,
  and the cached-geometry paths) — no new endpoint or fetch round-trip.

  Server (shipped in the `@ifc-lite/server-bin` binary):

  - `ModelMetadata` gains `length_unit_scale: Option<f64>` and
    `georeferencing: Option<Georeferencing>` (CRS name / geodetic + vertical datum
    / map projection, false eastings/northings, orthogonal height, X-axis
    direction, scale, derived grid-north `rotation_degrees`, and a column-major
    local→map `transform_matrix`).
  - Georeferencing reuses the existing shared `ifc_lite_core::GeoRefExtractor`
    (the same extraction the native/desktop paths use, including the IFC2x3
    `ePSet_MapConversion` fallback) via a new `ifc_lite_processing::extract_georeferencing`.
  - Populated in the shared geometry pipeline (`process_geometry_filtered`) and the
    server's streaming `Complete` event (extracted on a blocking thread).

  Client (`@ifc-lite/server-client`):

  - New `Georeferencing` type; `ModelMetadata` gains optional `length_unit_scale`
    and `georeferencing`.

  Regression coverage: `rust/processing/tests/issue_900_georeferencing_metadata.rs`
  asserts a georeferenced metre model surfaces the CRS + offsets + rotation and a
  millimetre model reports `length_unit_scale = 0.001` with no georeferencing, plus
  unit tests in `georeferencing.rs`.

- [#906](https://github.com/LTplus-AG/ifc-lite/pull/906) [`99003e0`](https://github.com/LTplus-AG/ifc-lite/commit/99003e09489e6fbc67b676f07749b1dfe745d5e9) Thanks [@louistrue](https://github.com/louistrue)! - Expose the 2D symbol stream (`IfcAnnotation` + `IfcGrid`) from **all** Server
  geometry/parsing endpoints, not just `POST /api/v1/parse` (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  Issue [#843](https://github.com/LTplus-AG/ifc-lite/issues/843) added `symbolic_data` to the synchronous JSON parse response, but the
  streaming and binary-Parquet endpoints still dropped it, so consumers couldn't
  get IfcAnnotation/IfcGrid data unless they used that one endpoint. This brings
  the whole API to parity with `@ifc-lite/parse`.

  Server (shipped in the `@ifc-lite/server-bin` binary):

  - `POST /api/v1/parse/stream` and `POST /api/v1/parse/parquet-stream` now carry
    `symbolic_data` in their `complete` SSE event. It's extracted once at the end
    of the shared streaming pipeline (`process_streaming`), so both endpoints get
    it without re-parsing.
  - `POST /api/v1/parse/parquet` and `POST /api/v1/parse/parquet/optimized` extract
    the symbol stream alongside geometry (in parallel via `rayon::join`) and cache
    it under `{cache_key}-symbolic-v1`.
  - New `GET /api/v1/parse/symbolic/{cache_key}` returns the symbol stream as JSON
    for the binary transports whose payloads can't carry it inline — mirroring how
    the data model is cached and fetched (`/api/v1/parse/data-model/{cache_key}`).
    Returns `202` while a streaming upload is still caching in the background.
  - `POST /api/v1/parse` and the cached-geometry fast paths populate the same
    `{cache_key}-symbolic-v1` entry, so the fetch endpoint works regardless of
    which endpoint first processed the file.

  Symbol data can be large for annotation-heavy drawings, so it travels in the
  response body / SSE payload (JSON paths) or via the dedicated fetch endpoint
  (binary paths) — never an HTTP header.

  The parquet geometry cache version is bumped (`v2` → `v3`) so models cached
  before the symbolic sidecar existed are reprocessed once and get their
  `{cache_key}-symbolic-v1` companion written, instead of serving symbol-less
  geometry while the symbolic endpoint returns `202` forever.

  Client (`@ifc-lite/server-client`):

  - New `SymbolicData` type (plus `SymbolicGridAxis`, `SymbolicPolyline`,
    `SymbolicCircle`, `SymbolicText`, `SymbolicFillArea`).
  - `symbolic_data?` added to `ParseResponse`, `StreamCompleteEvent`,
    `ParquetStreamCompleteEvent`, and `ParquetStreamResult`.
  - New `client.fetchSymbolic(cacheKey)` method (parallel to `fetchDataModel`) for
    the binary Parquet transports; `parseParquetStream` now returns `symbolic_data`
    on its result (inline from the stream, or fetched on the cache-hit fast path).

  Regression coverage: in-process HTTP integration tests
  (`apps/server/src/parity_tests.rs`) drive a grid + annotation + wall fixture
  through `/parse`, `/parse/parquet`, `/parse/parquet/optimized`, the new symbolic
  endpoint, and `process_streaming`, asserting each surfaces the grid axes and
  annotation circle.

## 1.15.3

### Patch Changes

- [#552](https://github.com/louistrue/ifc-lite/pull/552) [`aeb5edf`](https://github.com/louistrue/ifc-lite/commit/aeb5edf89605d103582f68866c92d69ef6cb4635) Thanks [@louistrue](https://github.com/louistrue)! - Fix `ERR_MODULE_NOT_FOUND` when the published packages are loaded by Node's native ESM resolver (SSR, serverless, Vitest Node mode, CI test runners, etc.).

  Several relative imports in the source omitted the `.js` extension. Under the old workspace `moduleResolution: "bundler"` TypeScript tolerated them and emitted the specifiers verbatim, so `dist/*.js` shipped extensionless relative imports. Bundlers (Vite/webpack/esbuild) resolved them transparently, but Node's native ESM resolver strictly requires the file extension and threw `ERR_MODULE_NOT_FOUND` — most visibly in `@ifc-lite/renderer`'s `dist/snap-detector.js` importing `./raycaster`.

  All offending relative imports have been rewritten to include explicit `.js` (or `/index.js` for directory imports), and every publishable package's TypeScript config now uses `module: "nodenext"` + `moduleResolution: "nodenext"` so the TypeScript compiler rejects extensionless relative imports at build time, preventing regressions. Every published package has been smoke-imported via `node --input-type=module` to verify the fix end-to-end.

## 1.15.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

## 1.15.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

## 1.15.0

### Minor Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Add LOD geometry generation, profile projection for 2D drawings, and streaming server integration

## 1.14.3

## 1.14.2

## 1.14.1

## 1.14.0

## 1.13.0

## 1.12.0

## 1.11.3

## 1.11.1

## 1.11.0

## 1.10.0

## 1.9.0

## 1.8.0

## 1.7.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages

## 1.2.0

### Minor Changes

- ed8f77b: ### New Features

  - **Parquet-Based Serialization**: Implemented Parquet-based mesh serialization for ~15x smaller payloads
  - **BOS-Optimized Parquet Format**: Added ara3d BOS-optimized Parquet format for ~50x smaller payloads
  - **Data Model Extraction**: Implemented data model extraction and serialization to Parquet
  - **Server-Client Integration**: Added high-performance IFC processing server for Railway deployment with API information endpoint
  - **Cache Fast-Path**: Added cache fast-path to streaming endpoint for improved performance

  ### Performance Improvements

  - **Parallelized Serialization**: Parallelized geometry and data model serialization for faster processing
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing
  - **Enhanced Caching**: Enhanced data model handling and caching in Parquet processing

  ### Bug Fixes

  - **Fixed Background Caching**: Fixed data model background caching execution issues
  - **Fixed Cache Directory Detection**: Improved cache directory detection for local development

## 1.2.0

### Minor Changes

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **Parquet-Based Serialization**: Implemented Parquet-based mesh serialization for ~15x smaller payloads
  - **BOS-Optimized Parquet Format**: Added ara3d BOS-optimized Parquet format for ~50x smaller payloads
  - **Data Model Extraction**: Implemented data model extraction and serialization to Parquet
  - **Server-Client Integration**: Added high-performance IFC processing server for Railway deployment with API information endpoint
  - **Cache Fast-Path**: Added cache fast-path to streaming endpoint for improved performance

  ### Performance Improvements

  - **Parallelized Serialization**: Parallelized geometry and data model serialization for faster processing
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing
  - **Enhanced Caching**: Enhanced data model handling and caching in Parquet processing

  ### Bug Fixes

  - **Fixed Background Caching**: Fixed data model background caching execution issues
  - **Fixed Cache Directory Detection**: Improved cache directory detection for local development
