# @ifc-lite/drawing-2d

## 6.3.3

### Patch Changes

- [#16269](https://github.com/LTplus-AG/ifc-lite/pull/16269) [`b6fa3ea`](https://github.com/LTplus-AG/ifc-lite/commit/b6fa3eaf2e3902487a03db5d4676918f170a0538) Thanks [@louistrue](https://github.com/louistrue)! - SVG export now contains the same lines as DXF export. Before, it left out annotation lines and lines of the `hidden` category. With `showHiddenLines: false`, DXF export now also leaves out lines of the `hidden` category, as SVG does.

- [#16242](https://github.com/LTplus-AG/ifc-lite/pull/16242) [`e0fa54c`](https://github.com/LTplus-AG/ifc-lite/commit/e0fa54cb8a3476b793a5324e897157e02ca49a6e) Thanks [@louistrue](https://github.com/louistrue)! - Move `@webgpu/types` from `devDependencies` to `dependencies` and ship TypeScript < 6.0 declaration entry points that reference it, so projects on TypeScript 5.x with strict settings and `skipLibCheck: false` can import `@ifc-lite/renderer` (all four entry points) and `@ifc-lite/drawing-2d` without installing or configuring `@webgpu/types` themselves. Projects on TypeScript 6.0 and newer continue to receive the plain `dist/*.d.ts` files so the built-in `DOM` WebGPU declarations do not collide with `@webgpu/types`.
  
  A project on TypeScript 5.x that already depends on `@webgpu/types` needs a single installed version of it, `0.1.44` or a later `0.1.x`; two different copies declare the same globals twice.
- Updated dependencies [[`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05)]:
  - @ifc-lite/geometry@12.2.0

## 6.3.2

### Patch Changes

- [#15884](https://github.com/LTplus-AG/ifc-lite/pull/15884) [`cf28b5a`](https://github.com/LTplus-AG/ifc-lite/commit/cf28b5a34ac3d5d6600fdf30b50a5909d3d94931) Thanks [@louistrue](https://github.com/louistrue)! - Speed up hidden-line checks for curved outlines on large meshes by skipping groups of projected triangles that cannot overlap the outline. Preserve triangle order and visibility along shared edges.

- [#15862](https://github.com/LTplus-AG/ifc-lite/pull/15862) [`1cb16fb`](https://github.com/LTplus-AG/ifc-lite/commit/1cb16fb12ab040773f9c1d1601eb71c8a3a6ba6d) Thanks [@louistrue](https://github.com/louistrue)! - Speed up section drawings with many openings or cut faces by skipping holes that hatch lines cannot cross and limiting visibility checks to nearby faces.

- [#15668](https://github.com/LTplus-AG/ifc-lite/pull/15668) [`999b933`](https://github.com/LTplus-AG/ifc-lite/commit/999b93375642e2c34c1004b8de0a90b2bcf43f7c) Thanks [@louistrue](https://github.com/louistrue)! - Pass the active triangle count in the GPU section-cut plane uniform buffer so reused triangle buffers do not process stale suffix triangles, and classify GPU triangle vertices by viewed-side transitions so on-plane vertices emit order-invariant section segments.

- [#15807](https://github.com/LTplus-AG/ifc-lite/pull/15807) [`d737627`](https://github.com/LTplus-AG/ifc-lite/commit/d737627345944672298b7ebcf07a055da21cb824) Thanks [@louistrue](https://github.com/louistrue)! - Accelerate large-model 2D drawing generation and lens evaluation with zero output or API changes:
  
  - **@ifc-lite/drawing-2d:** Replace quadratic segment-chaining and deduplication scans with uniform spatial hash grids (`PolygonBuilder`, `deduplicateLines`), eliminate O(K^2) collinear line grouping via perpendicular-offset range search (`mergeCollinearLines`, `mergeDrawingLines`), pre-classify mesh vertices once per mesh to fast-reject non-straddling geometry (`SectionCutter`), add a face-box spatial grid for connected cut-join clusters (`joinLikeCuts`), remove per-sample point/closure allocations in hidden-line classification (`HiddenLineClassifier`), and fuse SVG line partitioning and ring path emission into single passes with per-export style caching (`SVGExporter`).
  - **@ifc-lite/lens:** Precompile active lens rules and RGBA color tuples once per evaluation instead of per entity (`evaluateLens`), fuse auto-color value grouping and classification absence detection into a single zero-wrapper pass with one classification lookup per entity (`evaluateAutoColorLens`), and add a zero-allocation ASCII fast path for canonical 6-digit hex color parsing (`hexToRgba`).

- [#15894](https://github.com/LTplus-AG/ifc-lite/pull/15894) [`5e3cc55`](https://github.com/LTplus-AG/ifc-lite/commit/5e3cc552c152b85e40989d5bdf13a523044adcda) Thanks [@louistrue](https://github.com/louistrue)! - Skip repeated palette searches when a DXF entity uses the same color as its layer.
- Updated dependencies [[`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/data@7.6.0

## 6.3.1

### Patch Changes

- [#15411](https://github.com/LTplus-AG/ifc-lite/pull/15411) [`083c7b3`](https://github.com/LTplus-AG/ifc-lite/commit/083c7b353559a76c407b7fac9be86c0be4d8fa5c) Thanks [@louistrue](https://github.com/louistrue)! - Section and plan drawings with construction lines are calculated faster, so the page stops for a shorter time at each step while the section plane is dragged. The drawing is the same as before.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/geometry@12.1.1

## 6.3.0

### Minor Changes

- [#15050](https://github.com/LTplus-AG/ifc-lite/pull/15050) [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c) Thanks [@louistrue](https://github.com/louistrue)! - A grid axis is drawn along its curve. An arc was drawn as its chord, an axis of several segments as one straight line, and an axis on a trimmed or composite curve was missing, in 3D, in plan and section drawings, and in the SVG and DXF exports. Each axis is limited to 4,096 points. `GridAxis` and `GridAxisJs` have a new `points` with the whole course; `start` and `end` stay its ends, and `parseGridLines` gives a curved axis several segments. `GridAxisWorld` and `GridSymbol` have an optional `via` with the points between the ends, and `gridSymbolPath` gives the whole path.
  
  In the viewer, modeling tools snap to straight axes only and now say how many axes of the storey they leave out. A grid placed this session is listed in By Class with its axes, and hiding it there takes its lines off the screen.

### Patch Changes

- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/geometry@12.1.0

## 6.2.1

### Patch Changes

- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5)]:
  - @ifc-lite/data@7.4.1
  - @ifc-lite/geometry@12.0.0

## 6.2.0

### Minor Changes

- [#14197](https://github.com/LTplus-AG/ifc-lite/pull/14197) [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a) Thanks [@louistrue](https://github.com/louistrue)! - Add 2D site sections for terrain, neighbouring building cuts and silhouettes, and cadastral parcel crossings, with SVG export.

### Patch Changes

- [#14421](https://github.com/LTplus-AG/ifc-lite/pull/14421) [`1df8c9d`](https://github.com/LTplus-AG/ifc-lite/commit/1df8c9d6c78aeaf483d122c4586518af4b7a965a) Thanks [@louistrue](https://github.com/louistrue)! - Site sections draw a neighbouring building's silhouette as its real outline in the depth band instead of its bounding rectangle, so gables, hipped and stepped roofs keep their shape. Triangulation diagonals and edges hidden inside the building are left out, and a building reaching past the band, or with parts in front of the plane, shows only what lies inside the band.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/data@7.4.0

## 6.1.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13727](https://github.com/LTplus-AG/ifc-lite/pull/13727) [`3ffb3a3`](https://github.com/LTplus-AG/ifc-lite/commit/3ffb3a3ad38d7af1a793fed83de74941c8334125) Thanks [@louistrue](https://github.com/louistrue)! - Move the signed-volume winding test out of `edge-extractor.ts` into an internal `mesh-winding.ts` module. Edge extraction behaves exactly as before.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/data@7.3.0

## 6.1.0

### Minor Changes

- [#12771](https://github.com/LTplus-AG/ifc-lite/pull/12771) [`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Add `Drawing2D.annotationTexts`, a channel for authored `IfcAnnotation` text (content, height, baseline direction and box alignment). `exportToSVG` writes it as the `annotation-text` layer and `exportToDXF` as TEXT on `IFC-ANNOTATION-TEXT`; `createAnnotationTextLayer` is the shared SVG writer. The viewer fills the channel from the labels the drawing canvas already paints, so its SVG and DXF exports now carry them.
  Add `Drawing2D.annotationFills`, a channel for authored `IfcAnnotationFillArea` regions: an outer boundary with its holes and a style that is a solid colour, hatch lines (angle and spacing) or none. `exportToSVG` writes it as the `annotation-fill` layer (a hatch is one path filled by a pattern) and `exportToDXF` as closed polylines on `IFC-ANNOTATION-FILL`; `createAnnotationFillLayer` is the shared SVG writer. The viewer fills the channel from the regions the drawing canvas already paints.
  
  The symbolic extraction now says what a fill's style is: `SymbolicFillArea.style` is `none` (no usable `IfcFillAreaStyle`, drawn as its outline), `solid` (an `IfcColourRgb` or `IfcDraughtingPreDefinedColour`, pure black included) or `hatch` (`IfcFillAreaStyleHatching`, with its angle in radians in the plan frame of the ring (the annotation's placement rotation included), the perpendicular line spacing in metres, the line colour from `HatchLineAppearance` and, from an `IfcColour` beside the hatching, the `background_rgba` painted under the lines: IFC defines that colour as the hatching's background). `StartOfNextHatchLine` may be an `IfcVector` directly or its repeat-factor wrapper. A hatched fill used to arrive as opaque black and a deliberate solid black was indistinguishable from no style. The wasm `SymbolicFillArea` gains `hasSolid`, `hasBackground` and `backgroundR`/`G`/`B`/`A`. The server's symbolic and JSON response caches move to `-symbolic-v5` and `-json-v8`, so each file is parsed once more on its next request. A mirrored (flipped) plan turns its hatch lines with the region, the exports carry authored annotations but not grid tags ([#12776](https://github.com/LTplus-AG/ifc-lite/issues/12776)), the canvas anchors text like the exports, and the SVG hatch pattern is phased from the region's first boundary point like the canvas. DXF text height follows `coordinateTransform`'s scale. `AnnotationFillStyle` hatch gains an optional `background`.

- [#12948](https://github.com/LTplus-AG/ifc-lite/pull/12948) [`27a46bc`](https://github.com/LTplus-AG/ifc-lite/commit/27a46bce78f5d972b71ad176f518aa8d844d4e7c) Thanks [@louistrue](https://github.com/louistrue)! - Add the `plotPenColors` option to DXF export. It assigns a distinct AutoCAD Color Index to each drawing pen so a CTB plot style table can reproduce its weight. The viewer uses plot pens for DXF downloads. Library calls continue to use the drawing's appearance colours by default. Both modes emit DXF R12 ([#12698](https://github.com/LTplus-AG/ifc-lite/issues/12698)).

- [#13065](https://github.com/LTplus-AG/ifc-lite/pull/13065) [`dcfbd73`](https://github.com/LTplus-AG/ifc-lite/commit/dcfbd73ec94219d5a70cca12a064bfd80290aa9a) Thanks [@petruconduraru](https://github.com/petruconduraru)! - With `openingSymbols: true`, `generateSection` now draws opening lines on doors and windows in an elevation or section from a cardinal vertical plane ([#13064](https://github.com/LTplus-AG/ifc-lite/issues/13064)); it takes the same `openings` option as `generateFloorPlan`. Each hinged leaf gets a dashed triangle from its far corners to the middle of its hinge side (a tilt-turn panel a second one from the bottom), a sliding door leaf an arrow in its slide direction, a double door one per leaf; a fixed panel gets none. The hinge side follows the operation, the view side and a mirrored placement. Leaves seen more than 20 degrees from face-on, or hidden behind other elements, get none.
  
  They are `PlanSymbol`s of the new kind `opening-lines`, drawn over the door or window, whose body stays. The dashes are cut into the lines, so SVG and DXF export them unchanged. A door needs a stated `operationType`; a window needs the new `PlanOpeningInfo.panelOperations` (an `IfcWindowPanelOperationEnum` value per panel of its `partitioningType`) and gets nothing without it. Plan output is unchanged.

- [#13096](https://github.com/LTplus-AG/ifc-lite/pull/13096) [`8563667`](https://github.com/LTplus-AG/ifc-lite/commit/85636670f55dfb5eabeb6dde66f2e24360895f6d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Draw the design grid in 2D drawings. A plan shows each straight `IfcGridAxis` chain-dotted with its AxisTag in a bubble at both ends; a cardinal vertical section shows a vertical line with a bubble at the top for every axis the plane crosses, wherever the axis's centroid lies. The SVG and DXF exports carry the grid on its own layer (`grid` and `IFC-GRID`, the latter on a `CENTER` linetype). Needs "Use symbolic representations" on, like annotations. `@ifc-lite/drawing-2d` gains `Drawing2D.gridSymbols`, `planGridSymbols`, `sectionGridSymbols`, `withGridSymbols`, `gridSymbolLayerSvg`, `GRID_DASH_PATTERN`, `GRID_TAG_FONT_SCALE` and the `GridAxisWorld` and `GridSymbol` types. A curved axis draws as the straight line between its ends, as the symbolic stream carries it; face-pick section planes draw no grid. The plan's annotation overlay no longer draws the grid a second time.

- [#12791](https://github.com/LTplus-AG/ifc-lite/pull/12791) [`c960f98`](https://github.com/LTplus-AG/ifc-lite/commit/c960f98cf3e3128a27531e72bbc513a56619659c) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Hidden lines on long buildings: `HiddenLineOptions` (and pass-through options on `DrawingSessionOptions` / `GeneratorOptions`) now accept optional `maxPixelSize` (model units, default `0` to retain the 1024 px default performance bar) and `maxPixels` (default `2,097,152` pixels, including slivers whose short axis rounds to 1 pixel). Callers opting into a positive `maxPixelSize` (such as `0.03` m / 30 mm) scale the depth raster past 1024 px on long elevations to reduce boundary misclassification, while a caller-supplied `resolution` remains the longest-axis floor and overrides the `maxPixels` added-pixel cap.

- [#13115](https://github.com/LTplus-AG/ifc-lite/pull/13115) [`62c18a6`](https://github.com/LTplus-AG/ifc-lite/commit/62c18a6d7e57a4c6fc6c6e7f4c99b8fb61efb6f6) Thanks [@louistrue](https://github.com/louistrue)! - Label `IfcAnnotation` DIMENSION lines with their length in the 2D drawing, SVG, DXF and PDF. Bonsai writes a dimension as a bare curve and computes the value when it draws; ifc-lite now does the same: each segment gets the distance between its points in the project length unit (whole millimetres for a mm project, `4.262` for metres), placed above the middle of the line and turned to read along it, through the same layout as the drawing's own dimensions. `exportToDXF`'s `dimensions` entries take `labelOnly` to write the text without redrawing the line.

- [#13019](https://github.com/LTplus-AG/ifc-lite/pull/13019) [`02822d2`](https://github.com/LTplus-AG/ifc-lite/commit/02822d2c18f347ea8e0a35e5541accf946402767) Thanks [@louistrue](https://github.com/louistrue)! - Add `resolveDrawingPen`, one pen table (width and dash in print millimetres, per line category and IFC type) that the viewer canvas, plain SVG, sheet SVG and PDF writers now share. A hidden line now has the same 2 mm dash and 1 mm gap in every writer, and per-type weights such as a 0.7 mm wall cut apply in the viewer exports as they already did in headless SVG and DXF export.

- [#12987](https://github.com/LTplus-AG/ifc-lite/pull/12987) [`32efdc7`](https://github.com/LTplus-AG/ifc-lite/commit/32efdc7803538456a21e6a9cb8bd4877b14597e0) Thanks [@louistrue](https://github.com/louistrue)! - Sample per-segment nearest kept-half surface depth from the source mesh in `outlineToProjectionLines` instead of assigning one element-wide nearest extent to every contour edge, so sloped members behind an occluder (such as roof rafters beneath a roof slab) are classified as hidden rather than solid.

- [#13067](https://github.com/LTplus-AG/ifc-lite/pull/13067) [`75789d1`](https://github.com/LTplus-AG/ifc-lite/commit/75789d10b6ecaa2b8029f8455874fadef9492535) Thanks [@petruconduraru](https://github.com/petruconduraru)! - By default, generated plans and sections now omit interior cut lines between touching walls, slabs, roofs or columns of the same kind, model and `IfcMaterial`. That removes the mitre diagonal at an L corner and the line across a T junction. The viewer’s storey plan uses this default. Layered walls join layer by layer, preserving the boundaries between different materials. Pass `likeCuts: false` to the drawing generator to restore the previous unjoined cut polygons and lines.
  
  Each element keeps its own cut polygon for fills, hatching, picking and per-element export groups. A joined polygon carries an optional `outline` that the SVG, DXF and PDF exports, viewer canvas, storey-plan cut overlay and 3D section cap use for stroking. The 3D cap also accepts `outline` and skips stroking the base fill beneath joined layers.
  
  Use the optional `likeCuts` callback to customize which polygons can join. The default key uses the element kind, model and `materialId`. Elements without a `materialId` join only if a custom callback supplies a matching key.

- [#12592](https://github.com/LTplus-AG/ifc-lite/pull/12592) [`ced5aa8`](https://github.com/LTplus-AG/ifc-lite/commit/ced5aa8e690343194a68f43ced842bf352452813) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A plan on a drawing sheet now prints its north arrow turned to the model's IfcGeometricRepresentationContext TrueNorth, in the on-screen preview and in the exported SVG/PDF alike (AC20-FZK-Haus, TrueNorth (0.766, 0.643), prints 50 degrees clockwise instead of 0). A model without TrueNorth still prints 0, sections and elevations keep the stored arrow, and manual rotations are kept. To set an explicit zero with `drawing.replaceSheet`, set `rotationManual: true`. The automatic arrow uses the heading captured when the plan was generated. `northArrowRotationFromTrueNorth` and `resolveNorthArrow` are new in `@ifc-lite/drawing-2d`, `readModelTrueNorth` in `@ifc-lite/georef-check`, and `NorthArrowConfig` gains an optional `rotationManual`.
  
  The sheet's title block now states the project, the date and the drawing without the user typing them ([#12572](https://github.com/LTplus-AG/ifc-lite/issues/12572)): Project is the IfcProject name (else LongName), Date is today, and Drawing Title names the storey of a plan (Erdgeschoss; "Floor Plan" when no storey is found) and reads "Section" on any other cut. The preview, editor and exported SVG/PDF use the same Project, Date and Drawing Title values. An empty project name prints as blank. `TitleBlockField` gains an optional `manual` flag to preserve edits to auto-filled fields. Existing text in an auto-filled field also counts as typed. When the drawing is clamped to fit, the preview and export show the placed scale ratio while the editor can still show the entered scale. Auto values follow the drawing, so switching from a plan to a section re-titles an auto Drawing Title. A saved sheet whose Drawing Title still holds the old untouched default "Section" is upgraded to the auto title when restored; any other text in that field is kept. A plan is titled from the visible models' storeys only.
  
  Restoring an older sheet preserves blank editable auto-filled fields because the saved data cannot tell whether they were deliberately cleared. New sheets still fill Project and Date automatically.

- [#12760](https://github.com/LTplus-AG/ifc-lite/pull/12760) [`36afc78`](https://github.com/LTplus-AG/ifc-lite/commit/36afc78adfb4d9a1101f9963e3e9b455eb82ec1b) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Vertical sections and elevations can carry storey level markers ([#12707](https://github.com/LTplus-AG/ifc-lite/issues/12707)). `withLevelMarkers(drawing, storeys)` sets `Drawing2D.levelMarkers`: per storey a horizontal datum line across the drawing, an inverted-triangle level symbol and the label `<name> ±0.00` or `<name> +3.00`, read against the storey whose `Elevation` is 0 (else the lowest, or `referenceElevation`). Each `LevelStorey` carries its `Elevation` in metres, which only decides the label, and `y`, its height in the drawing frame, which places the line: `Elevation` leaves out the building and site placement Z, so the two differ. The label prints in the project's length unit when `labelUnitScale` (metres per unit, default 1) is given, so a 3.1 m storey of a millimetre model reads `+3100.00`; coordinates and `LevelMarker.elevation` stay in metres. `Drawing2DGenerator` and `generateSection` mark their result directly when `levelStoreys` is passed in their options. Symbol and text sizes are paper sizes (3 mm and 2.5 mm) turned into drawing metres by the drawing's scale; `exportToSVG` draws them at those paper sizes whatever scale it exports at (`LevelMarker.paperMm`), and a drawing finished from a `beginDrawing` session with `levelStoreys` carries the markers too. `exportToSVG` writes a `level-markers` layer and `exportToDXF` writes LINEs and upright TEXT on layer `IFC-LEVELS`, hung from the side that keeps the label running away from the drawing, whatever `coordinateTransform` or sheet mirroring maps the text to. The bounds widen to hold each label's full height. A plan or a custom plane gets no markers and `withLevelMarkers` returns the drawing itself; nothing is added unless it is called or `levelStoreys` is passed. The viewer calls it for cardinal vertical sections, so their SVG and DXF exports carry the markers, and the viewer's 2D canvas draws them as well. `LevelMarkerOptions.anchorBounds` sets the extent the datum lines span and the symbols sit beside (default `drawing.bounds`); the viewer passes its Fit frame so a detached far-off object neither stretches the lines nor pulls Fit out. `boundsWithLevelMarkerExtents(bounds, markers)` grows bounds to hold markers at their metre coordinates, and `exportToSVG` fits a marker without `paperMm` that way.

- [#13619](https://github.com/LTplus-AG/ifc-lite/pull/13619) [`968ec71`](https://github.com/LTplus-AG/ifc-lite/commit/968ec71dd08c169e09b39039312d330dac0759a8) Thanks [@louistrue](https://github.com/louistrue)! - Draw the dashed opening lines of doors and windows on the viewer's elevations and sections (cardinal X and Z cuts), on the canvas and in the SVG and DXF export, as `generateSection` already does headless. Window panel operations are read from the window type's `IfcWindowPanelProperties`, ordered by `PanelPosition`; an occurrence's own panel set is not read. `buildElevationOpeningLines` and `openingFrameOf` are now exported from `@ifc-lite/drawing-2d`.

- [#12986](https://github.com/LTplus-AG/ifc-lite/pull/12986) [`f4eea0a`](https://github.com/LTplus-AG/ifc-lite/commit/f4eea0a00d88f6936f7ce69c4c839280a463c360) Thanks [@louistrue](https://github.com/louistrue)! - The viewer's plan cut now draws door swings and window frames on screen and in its SVG, sheet SVG, Print, PDF and DXF exports. Before, the viewer cut never produced plan symbols, so doors showed as cut bodies. A door gets a symbol when the model states its operation, on the occurrence or else on its type (including session type reassignments). A door that states no operation receives no generated swing. With symbolic representations enabled, authored plan lines from the active drawing source take precedence when they survive drawing filters. In a federation, the viewer reads authored lines from one model, normally the active model. Doors in other models can receive generated swings even if their source files contain authored plan symbols.
  
  The drawing keeps each symbolized body, so tags, snapping, measuring and the 3D section cap still find the door. Renderers leave the body out through the new `withoutSymbolizedBodies` in `@ifc-lite/drawing-2d`, which `exportToSVG` and `exportToDXF` now apply themselves. `buildOpeningSymbols` is exported too.
  
  Instanced doors and windows whose CPU meshes omit `localToWorld` resolve their authored `IfcLocalPlacement` from the IFC store in the Y-up `localToWorld` convention, so an instanced door swings to its own side instead of a guessed one.

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#13160](https://github.com/LTplus-AG/ifc-lite/pull/13160) [`48ac658`](https://github.com/LTplus-AG/ifc-lite/commit/48ac6582324f151bf67f3c52edb210cb9f728de6) Thanks [@louistrue](https://github.com/louistrue)! - Skip out-of-band meshes before edge extraction in `ProjectionCollector.add` so multi-storey plans avoid tessellating silhouettes for storeys outside the projection window.

- [#13060](https://github.com/LTplus-AG/ifc-lite/pull/13060) [`b56bd6d`](https://github.com/LTplus-AG/ifc-lite/commit/b56bd6dc142a0a50cfd9ea5a627482ef9722ea97) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A section or plan cut that lies on a face of the model now cuts as a plane a hair beyond it, on the side the drawing looks at. A section exactly on the jamb of an opening cuts the wall solid (looking away from the opening) or under the sill and over the head (looking into it), instead of drawing only part of the wall. A plan a few µm under a sill draws the wall whole, with no hole where the sill's flat face was cut along the diagonals of its triangles: a vertex within 10 µm of the plane now counts on the far side. That tolerance grows with the float32 noise of the coordinates the plane actually reads, so an element stored far from the origin along the plane is still cut. A slab top or a wall face lying exactly on the band edge of a plan, section or elevation stays on the drawing, though the cut position carries rounding (0.4 * 3 is 1.2000000000000002); a face-picked plane keeps its exact band depths.

- [#13068](https://github.com/LTplus-AG/ifc-lite/pull/13068) [`c6107c0`](https://github.com/LTplus-AG/ifc-lite/commit/c6107c0d564bb0e5834583072509ea729bbbbe0f) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Draw the outline of curved surfaces in sections, elevations and plans drawn from the mesh silhouette (custom section planes, the 3D-view PDF, views without the Rust outline provider): a round column, a pipe or a curved wall seen side-on now shows its long outline lines instead of only its end caps. A smooth edge is drawn where the surface folds over in the view, decided from the faces' own corners, so a tessellation of 16 or 64 sides draws the same two lines and no facet lines. The outline is tested for occlusion against other elements in the hidden-line raster and against its own element's triangles exactly, so the surface it bounds does not hide it, and the front of a pipe hides its bore however thin the pipe's wall is next to a raster pixel (a 42.4 x 2.6 mm handrail tube, or a pipe on a drawing stretched by a distant element). Folds under 1.5° (millimetre noise on a terrain) draw nothing.

- [#13127](https://github.com/LTplus-AG/ifc-lite/pull/13127) [`8e1ba53`](https://github.com/LTplus-AG/ifc-lite/commit/8e1ba534594e07462cf8c13c378eb32bb06e2fcd) Thanks [@louistrue](https://github.com/louistrue)! - Small helpers moved into their own modules so code that needs only them does not pull in the section generator, the outline-depth index or the DXF parser: `createSectionConfig` to `section-config.ts`, `applyDxfPlacement` to `dxf/types.ts`, and `signedDepth`, `signedAxisDepth`, `projectPointForPlane` and `getViewDirectionForPlane` to `projection-depth.ts`. The public exports are unchanged.

- [#13095](https://github.com/LTplus-AG/ifc-lite/pull/13095) [`4a54557`](https://github.com/LTplus-AG/ifc-lite/commit/4a5455707ae9e26562aa84f7493783b9f011cf77) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep thin elements far from the origin intact in drawings by sizing the edge extractor's weld tolerance per axis and the section outline's weld tolerance from the coordinates its 2D points read. A 5 cm slab stored at x = 500000 lost half its section outline on a section along x and most of its projected edges.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13071](https://github.com/LTplus-AG/ifc-lite/pull/13071) [`cee8634`](https://github.com/LTplus-AG/ifc-lite/commit/cee863416d42f7957f4c59a9b3dc64bb0f86acf2) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The half-space clip behind projection bands, plan-cut splitting and the sectioned 3D-view PDF sizes its on-plane tolerance from the coordinates the plane reads, not the largest coordinate on any axis. A mesh stored at x = 500000 got a 0.12 m tolerance against a plan, so a slab 5 cm above the cut was also drawn in the visible band and a slab crossing the cut kept its part below the cut in the overhead band. On an axis plane the tolerance is never looser than before.

- [#13058](https://github.com/LTplus-AG/ifc-lite/pull/13058) [`fef7503`](https://github.com/LTplus-AG/ifc-lite/commit/fef7503b7144a995bbbfaf9fe3131fcdd05d9be6) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A projected, hidden or overhead line that lies inside a cut face is no longer drawn over the cut fill. The hidden-line depth buffer has no face on the section or plan cut plane (a cut solid has nothing there), so an edge a few centimetres behind the plane inside a cut wall or slab, such as a window frame or an opening reveal, printed as a line or a dash across the wall's cut fill. The generator now leaves out the part of each such line strictly inside a cut face, with or without hidden-line removal. A line on the outline of the cut stays, and a line on a seam between two cut faces (the layers of a wall, a wall against a slab) is left out because the cut lines draw that seam. Rooms and openings do not hide anything, and an overhead line is not hidden by its own element's cut face, so a roof cut by a plan keeps its ridge dashed. Drawings that had lines inside cut faces change.

- [#13059](https://github.com/LTplus-AG/ifc-lite/pull/13059) [`b2594ff`](https://github.com/LTplus-AG/ifc-lite/commit/b2594ff02ad3771e351520deae5ce1286cb06f50) Thanks [@petruconduraru](https://github.com/petruconduraru)! - An elevation or section of a wall seen at an angle draws its window openings right. The reveal turned toward the viewer gets its corner at the wall's face, the window's frame hides the reveal edge behind it, and a wall edge lying on a surface seen at a glancing angle, or beside an edge-on face, is no longer cut into hidden pieces by its own element. The shaded colour raster no longer paints a face seen edge-on (a sill or head in an elevation) as a stray line of pixels.

- [#13029](https://github.com/LTplus-AG/ifc-lite/pull/13029) [`14150c8`](https://github.com/LTplus-AG/ifc-lite/commit/14150c8f7b84afa8919e1b4a1f9dfff537ec84e4) Thanks [@louistrue](https://github.com/louistrue)! - Destructure `SpatialGrid` fields before cell lookup in `OutlineDepthIndex.collectEnvelope` to avoid a TypeScript 7 TS7022 circular-inference error on `bucket`.

- [#13478](https://github.com/LTplus-AG/ifc-lite/pull/13478) [`4247311`](https://github.com/LTplus-AG/ifc-lite/commit/42473116b50fd2b95b8883633c531be67c7d08cb) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `dxf/convert.ts`, `dxf/parser.ts`, and `dxf/writer.ts` below the 400-line module budget by extracting `dxf/convert-helpers.ts`, `dxf/parser-entities.ts`, and `dxf/writer-sanitize.ts`.

- [#13662](https://github.com/LTplus-AG/ifc-lite/pull/13662) [`9bafc6a`](https://github.com/LTplus-AG/ifc-lite/commit/9bafc6a5c92a83263a0db367729b68cef2a3c824) Thanks [@louistrue](https://github.com/louistrue)! - Split the GPU section cutter's WGSL shader and its CPU-side buffer packing into internal modules. `GPUSectionCutter` and `isGPUComputeAvailable` are unchanged, and the shader text and buffer layouts are byte-identical.

- [#13509](https://github.com/LTplus-AG/ifc-lite/pull/13509) [`af6a175`](https://github.com/LTplus-AG/ifc-lite/commit/af6a175c6b4b6032c7d69792b06aaa497f90a496) Thanks [@louistrue](https://github.com/louistrue)! - Decompose graphic override criteria evaluation and discipline presets into focused helper modules under 400 lines without changing exported APIs or runtime behavior.

- [#13739](https://github.com/LTplus-AG/ifc-lite/pull/13739) [`55a32fd`](https://github.com/LTplus-AG/ifc-lite/commit/55a32fd978730776b56fdc239ed2687f780dc6f0) Thanks [@louistrue](https://github.com/louistrue)! - Move the object-style, graphic-override, DXF-import and drawing-sheet re-exports out of `index.ts` into an internal `sheet-style-exports.ts`, which `index.ts` re-exports whole. The package's exports are unchanged.

- [#13519](https://github.com/LTplus-AG/ifc-lite/pull/13519) [`6d996b2`](https://github.com/LTplus-AG/ifc-lite/commit/6d996b21d0a8ef60ad7e4cddd2f3e052301f7727) Thanks [@louistrue](https://github.com/louistrue)! - Extract line segment deduplication and parameter splitting helpers from `line-merger.ts` into `line-segment-ops.ts` under 400 lines without changing exported APIs or runtime behavior.

- [#13505](https://github.com/LTplus-AG/ifc-lite/pull/13505) [`c202660`](https://github.com/LTplus-AG/ifc-lite/commit/c202660fc020021446771e7c6643ae6cf9680229) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `polygon-builder.ts` and `svg-exporter.ts` into focused loop assembly, open-band closure, and DXF underlay SVG layer modules below the 400-line module budget with no public API or behavior change.

- [#13472](https://github.com/LTplus-AG/ifc-lite/pull/13472) [`9f625fc`](https://github.com/LTplus-AG/ifc-lite/commit/9f625fc581c10e3f6e5e57edbf532562bf55422e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `sheet/scale-stamp.ts` and `sheet/title-block-renderer.ts` below the 400-line module budget by extracting `sheet/scale-stamp-types.ts` and `sheet/title-block-extras-renderer.ts`.

- [#13598](https://github.com/LTplus-AG/ifc-lite/pull/13598) [`a6d0a5f`](https://github.com/LTplus-AG/ifc-lite/commit/a6d0a5ff2ecd0bf2a6cd287bc49a73a445fbfefb) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `styles.ts` and `object-styles.ts` below the 400-line ceiling by extracting `HATCH_PATTERNS`/`getHatchPattern` into `hatch-patterns.ts` and object-style interfaces/dash arrays into `object-style-types.ts`, while keeping all `@ifc-lite/drawing-2d` exports unchanged.

- [#13671](https://github.com/LTplus-AG/ifc-lite/pull/13671) [`21f7d87`](https://github.com/LTplus-AG/ifc-lite/commit/21f7d87473d10a91ada4df4fdf5ca5412c21dfca) Thanks [@louistrue](https://github.com/louistrue)! - Split the projection and architectural type declarations out of `types.ts` into `projection-types.ts` and `architectural-types.ts`. `types.ts` re-exports them, so the public type surface and runtime behaviour are unchanged; the two new modules emit only `export {}`.

- [#12588](https://github.com/LTplus-AG/ifc-lite/pull/12588) [`796f915`](https://github.com/LTplus-AG/ifc-lite/commit/796f915bc6d85d78a190c6cc3c95a8ad76b36f4a) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `generateFloorPlan`, `generateSection` and `Drawing2DGenerator` no longer cut `IfcOpeningElement`, `IfcVoidingFeature` and the other `IfcFeatureElement` types. Before, a headless plan (`generateFloorPlan` then `exportToSVG` or `exportToDXF`) drew a solid outline around every opening, because only the viewer hid them. The cut and occlusion stages now skip the same type family the projection stage already skipped; doors and windows still draw their plan symbols.

- [#12930](https://github.com/LTplus-AG/ifc-lite/pull/12930) [`8623d61`](https://github.com/LTplus-AG/ifc-lite/commit/8623d6170592ccaaeac6175828318138b815f4b8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A plan draws a roof (an IfcRoof with a body of its own) whole down to its eaves once its projection reaches the roof, instead of cutting it off at the depth where the projection stops, and draws the roof's ridges, hips and valleys: the creases whose two slopes both face the viewer. A roof plan above the model now shows the roof seen from above, and a plan that cuts the roof draws the hips below the cut solid and the ridge above it dashed.

- [#13069](https://github.com/LTplus-AG/ifc-lite/pull/13069) [`736d911`](https://github.com/LTplus-AG/ifc-lite/commit/736d9111e843775fe0406fe78e1378edceabc5c4) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Any translucent mesh (colour alpha below 0.999, such as window or door glazing) no longer counts as an occluder in the hidden-line stage, so a mullion or the far side of a frame behind glass is drawn visible instead of dashed. The pane's own edges are unchanged, and opaque meshes occlude as before.
- Updated dependencies [[`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617)]:
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/data@7.2.1

## 6.0.0

### Major Changes

- [#12642](https://github.com/LTplus-AG/ifc-lite/pull/12642) [`7907707`](https://github.com/LTplus-AG/ifc-lite/commit/7907707561836392277b05be4853c9fb63f1adbb) Thanks [@louistrue](https://github.com/louistrue)! - Door and window plan symbols follow the stated IFC4.3 operation and partitioning ([#12632](https://github.com/LTplus-AG/ifc-lite/issues/12632), [#12633](https://github.com/LTplus-AG/ifc-lite/issues/12633), [#12634](https://github.com/LTplus-AG/ifc-lite/issues/12634)).
  
  - `SLIDING_TO_LEFT` / `SLIDING_TO_RIGHT` draw an arrow with a head beside the leaf, pointing to local -X or +X; `DOUBLE_DOOR_SLIDING` draws one per leaf, pointing away from the centre. The arrow used to lie on the leaf line with no head.
  - `FOLDING_TO_LEFT` / `FOLDING_TO_RIGHT` draw one connected zigzag of four equal panels, folded against the jamb they fold to. The segments used to be disconnected.
  - Breaking: with `openingSymbols: true`, `generateFloorPlan` no longer draws a `SINGLE_SWING_LEFT` symbol for a door whose operation is `NOTDEFINED`, `$` or not stated. The door keeps its cut body. Pass `operationType` in `openings` to get a symbol.
  - `TRIPLE_PANEL_LEFT` / `TRIPLE_PANEL_RIGHT` windows draw the vertical divider at the centre, as `TRIPLE_PANEL_TOP` / `TRIPLE_PANEL_BOTTOM` already did.

- [#12733](https://github.com/LTplus-AG/ifc-lite/pull/12733) [`5fa3a12`](https://github.com/LTplus-AG/ifc-lite/commit/5fa3a12262f5d0ef15a6de5465d7bdce3ad1e7f0) Thanks [@louistrue](https://github.com/louistrue)! - DXF text keeps a typed `%%` literal and stays within the R12 string limit ([#12704](https://github.com/LTplus-AG/ifc-lite/issues/12704)).
  
  - Breaking: `DxfWriter.addText` and `exportToDXF` write every `%` in a run of two or more as `%%%`, so the same input gives different DXF. Text that relied on `%%c`, `%%d` or `%%p` to draw Ø, ° or ± now shows the codes; write the symbols themselves.
  - Breaking: `decodeDxfText` and `parseDxf` decode TEXT `%%%` to `%`. MTEXT keeps `%%%` as typed, since Autodesk documents it as a TEXT-only code.
  - TEXT over the R12 limit of 255 bytes, counted after escaping and encoding, loses its surrounding whitespace, is cut between whole characters and codes if still too long, and is written without its Fit span. A cut logs one warning per document.

### Minor Changes

- [#12703](https://github.com/LTplus-AG/ifc-lite/pull/12703) [`ef1d480`](https://github.com/LTplus-AG/ifc-lite/commit/ef1d4803cd54ab3fc7fb7d60aba66fb59a696cc9) Thanks [@louistrue](https://github.com/louistrue)! - The drawing panel's DXF export now writes the markups its SVG export draws: polygon areas (outline and area label) on `MARKUP-AREA`, text boxes (border and lines) on `MARKUP-TEXT`, and revision clouds (scalloped border and label) on `MARKUP-CLOUD`. Text heights match the SVG at the drawing scale, and the points go through the same transform as the cut. The DXF export no longer warns that these markups are left out. Box backgrounds and area tints are not written, and the area outline uses the standard DASHED linetype rather than the SVG's paper-sized dashes.
  
  `exportToDXF` gains `DXFText.color` and `DXFPolylineLayer.colors` for per-entity colours, and `DXFPolylineLayer.dashed`. The new `dxfPaperAxes(plane, coordinateTransform)` gives paper right and down in drawing space, and the output scale along each, for laying out paper-relative content in a DXF.

- [#12732](https://github.com/LTplus-AG/ifc-lite/pull/12732) [`f061e3b`](https://github.com/LTplus-AG/ifc-lite/commit/f061e3b428c597c19e5f6a08ad5e59dc18700ca9) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Draw a window's or door's visible edges solid in elevations. An edge taken from a profile or outline is now tested against other elements only, so the element's own sash, glazing or frame in front of it no longer turns the edge dashed. Lines with true per-edge depth are still hidden by their own element.

### Patch Changes

- [#12642](https://github.com/LTplus-AG/ifc-lite/pull/12642) [`7907707`](https://github.com/LTplus-AG/ifc-lite/commit/7907707561836392277b05be4853c9fb63f1adbb) Thanks [@louistrue](https://github.com/louistrue)! - A door whose `OperationType` is `DOUBLE_DOOR_DOUBLE_SWING` is now drawn with a swing arc on both sides of the wall for each leaf. It was drawn like `DOUBLE_DOOR_SINGLE_SWING`, with arcs on the opening side only. `DOUBLE_DOOR_SINGLE_SWING` and every other operation are unchanged.

- [#12682](https://github.com/LTplus-AG/ifc-lite/pull/12682) [`ebf1d30`](https://github.com/LTplus-AG/ifc-lite/commit/ebf1d30c9d40ca8697c92623ca11713d8d2d867f) Thanks [@louistrue](https://github.com/louistrue)! - `exportToDXF` no longer writes the same geometry twice. A cut polygon ring whose every edge is already an `IFC-CUT` `LINE` is not repeated as an `IFC-FILL` polyline, and a `LINE` identical to one already written on the same layer with the same colour (either direction, at the written precision) is written once. Rings that only partly overlap cut lines are unchanged.

- [#12651](https://github.com/LTplus-AG/ifc-lite/pull/12651) [`ba0128f`](https://github.com/LTplus-AG/ifc-lite/commit/ba0128f6c577d73799f52b69349f8f1543c54f13) Thanks [@louistrue](https://github.com/louistrue)! - `exportToSVG` and `exportPolygonsToSVG` no longer draw a second set of explicit hatch lines on top of a cut polygon that is already filled by its hatch pattern. Each patterned polygon is now hatched once, by the `<pattern>` fill. `generateHatching` and DXF export are unchanged.
- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a)]:
  - @ifc-lite/geometry@10.1.0

## 5.4.0

### Minor Changes

- [#12589](https://github.com/LTplus-AG/ifc-lite/pull/12589) [`dedf490`](https://github.com/LTplus-AG/ifc-lite/commit/dedf4905b4f52a63271c25e7f821363cd00e8f95) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `exportToSVG` and `exportToDXF` draw cardinal `x` sections as seen from the +X side, the side the kept half faces. Both put render Z on the sheet X axis unflipped, and render +Z is IFC south, so north came out on the left, a left-right mirror image. Both now share one rule (`sheetFlipsX`). `z` sections, plans and custom-plane cuts are unchanged. The viewer's SVG export draws its own sheet and already flipped X for `side`; its DXF export passes the identity `coordinateTransform` for sections, so it now gets the flip once, from `exportToDXF`. A headless plan from `exportToDXF` was also mirrored north to south: a plan's drawing Y is render Z, which is IFC south, but DXF is Y-up, so north landed at the bottom. `exportToDXF` now negates a plan's Y (`dxfSheetFlips`, the Y-up counterpart of the SVG rule) before `coordinateTransform`, which therefore receives Y-up points. The viewer's `buildDxfExportTransform` no longer negates Y itself, so a plan DXF is flipped once; its output coordinates are unchanged. A reference underlay passed to `exportToDXF` is placed in drawing space and then takes the drawing's own flips and `coordinateTransform`, as `exportToSVG` places it, so it stays on the geometry it was traced from; it used to skip the plan flip and came out mirrored against the plan.
  
  This is a minor bump because `coordinateTransform` now receives the flipped point: a caller that compensated for the old mirrored output (negating Y itself, for a plan) must stop, or it flips twice.

- [#12660](https://github.com/LTplus-AG/ifc-lite/pull/12660) [`be72065`](https://github.com/LTplus-AG/ifc-lite/commit/be72065182ad4e5845a0ab421a92a3ece0a89986) Thanks [@louistrue](https://github.com/louistrue)! - A mesh that crosses the plan cut, such as a stair or ramp flight, is now split at the cut when its footprint is outlined: the part below the cut is drawn solid and the part above it dashed, as the bounded projection depth already did. Previously the whole footprint of a crossing mesh was drawn solid unless `clipProjectionBands` was set. With `clipProjectionBands`, an outlined part above the cut was still drawn solid at cut heights with no exact float32 value, such as 1.3 m; that is fixed too. `outlineToProjectionLines` takes an optional `side` for a mesh already clipped to one side of the cut. ([#12652](https://github.com/LTplus-AG/ifc-lite/issues/12652))

- [#12716](https://github.com/LTplus-AG/ifc-lite/pull/12716) [`391fa4c`](https://github.com/LTplus-AG/ifc-lite/commit/391fa4ca0a835e069a31873c7895ce98a7a6279a) Thanks [@louistrue](https://github.com/louistrue)! - With `stairArrows: true`, `generateFloorPlan` draws a walking-line UP arrow on every `IfcStairFlight` and `IfcStair` that has treads below the cut and visible linework in the plan. The direction is the rise of the flight's own geometry: the arrow runs up the flight's centre line from the lowest drawn tread and stops at the cut for a flight that crosses it. A flight entirely above the cut, a landing, and a mesh that does not rise along one run (a spiral) get no arrow, and an `IfcStair` whose body covers a drawn flight adds none of its own. The arrows come back in `Drawing2D.planSymbols` with `kind: 'stair-arrow'`, so `exportToSVG` and `exportToDXF` draw them with the door and window symbols. Off by default.

### Patch Changes

- [#12683](https://github.com/LTplus-AG/ifc-lite/pull/12683) [`5944243`](https://github.com/LTplus-AG/ifc-lite/commit/5944243d8e416e524aa12a58d8502471824e8ed5) Thanks [@louistrue](https://github.com/louistrue)! - DXF export writes entities BYLAYER (no group 62) when their colour equals their layer's colour, so layer colours in the LAYER table apply in CAD; an explicit colour is kept only where it differs.

- [#12637](https://github.com/LTplus-AG/ifc-lite/pull/12637) [`01dbe3e`](https://github.com/LTplus-AG/ifc-lite/commit/01dbe3ee74725692a129913ae30be62013ed31ea) Thanks [@louistrue](https://github.com/louistrue)! - Hatch spacing is now paper millimetres in both hatch paths. `HatchGenerator` used to treat `HatchPattern.spacing * (scale / 100)` as model metres, which puts hatch lines about 30 mm apart on the sheet at every scale (a 4 m wall cut at 1:100 got two lines) instead of the documented 3 mm, while the SVG pattern-fill tiles used `3 * (scale / 100)` sheet millimetres and so disagreed with the line hatch at every scale but 1:100. Both now use the documented spacing on paper: the line hatch converts once through `paperMmToModelMetres` (spacing_mm x scale denominator / 1000), and the pattern tiles are a fixed 3 mm in sheet space.
  
  The exported line hatch is denser than before at every scale (about 10x). The pattern-fill tiles are unchanged at 1:100, sparser below it (1.5 mm to 3 mm at 1:50) and denser above it. `HATCH_PATTERNS` and `ObjectStyleHatch` spacings are documented as paper millimetres.

- [#12636](https://github.com/LTplus-AG/ifc-lite/pull/12636) [`a7c1c79`](https://github.com/LTplus-AG/ifc-lite/commit/a7c1c79ee59a957da38b45bc53e8269a6ee46f69) Thanks [@louistrue](https://github.com/louistrue)! - The SVG export now draws a line with `visibility: 'hidden'` in the dashed grey hidden style, whatever its category, as the DXF export already did. Overhead edges of a floor plan, which the projection bands emit as `projection` lines with hidden visibility, were drawn solid at the projection weight.
- Updated dependencies [[`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632)]:
  - @ifc-lite/geometry@10.0.0

## 5.3.1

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
- Updated dependencies [[`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1)]:
  - @ifc-lite/geometry@9.1.0
  - @ifc-lite/data@7.2.0

## 5.3.0

### Minor Changes

- [#11582](https://github.com/LTplus-AG/ifc-lite/pull/11582) [`73eadc1`](https://github.com/LTplus-AG/ifc-lite/commit/73eadc197f89a65ddc5294ead467005eebc4dc19) Thanks [@louistrue](https://github.com/louistrue)! - With `openingSymbols: true`, `generateFloorPlan` draws doors and windows crossing the cut as plan symbols instead of cutting their bodies: one swing per `IfcDoor` (hinge and side from its `OperationType`) and a window symbol per `IfcWindow`, framed by the element's placement (`MeshData.localToWorld`). They come back as `Drawing2D.planSymbols` and `exportToSVG` renders them in a `plan-symbols` layer. Doors use the element's overall height, including gaps between the leaf and transom. Windows require a section segment. Elements without a symbol retain their body linework. Pass `openings` (operation type, partitioning, `OverallWidth`, host wall thickness, keyed by `makeEntityKey(modelIndex, expressId)` so federated models stay apart) for the authored values; without them a door swings `SINGLE_SWING_LEFT` at its mesh width. The default floor-plan output continues to include the cut bodies. Door operation and window partitioning strings are now checked against the IFC4 enumerations instead of cast.

- [#11570](https://github.com/LTplus-AG/ifc-lite/pull/11570) [`119ddd5`](https://github.com/LTplus-AG/ifc-lite/commit/119ddd5031763af313c8e3823fbb3c1f949feded) Thanks [@louistrue](https://github.com/louistrue)! - `generateFloorPlan` also takes a `StoreyCut` (`{ storeyElevation, cutHeight?, frame? }`) for a cut a given height above a storey floor, and `storeyCutElevation(storeyElevation, cutHeight?, frame?)` returns the same render-frame Y as a number. A plain number is still a render-frame Y. Meshes are moved by the wasm RTC offset and the JS origin shift, so passing `Elevation + 1.2` cut at the wrong height on a re-based model. `IfcBuildingStorey.Elevation` is relative to the building placement, so the site placement's Z and the building's local placement Z (`buildingOrigin.z` in the frame) are added and both offsets are taken off. The cut height defaults to 1.2 m.

- [#11489](https://github.com/LTplus-AG/ifc-lite/pull/11489) [`a0deb78`](https://github.com/LTplus-AG/ifc-lite/commit/a0deb780706db0b3bc9487ab93df2650a5b9d632) Thanks [@petruconduraru](https://github.com/petruconduraru)! - SVG exports no longer produce ill-formed XML when an IFC string contains a control character. A single shared `escapeXml` now replaces every character XML 1.0 forbids (U+0000-U+001F except TAB/LF/CR, U+FFFE, U+FFFF, lone surrogates) with U+FFFD, and `SVGExporter` and the title-block renderer use it for every text node and attribute. A non-finite entity id omits `data-entity-id`, and the title block routes its layout coordinates through the same non-finite guard as the exporter (`svgNum`). `escapeXml`, `entityIdAttr` and `svgNum` are now exported.

### Patch Changes

- [#11555](https://github.com/LTplus-AG/ifc-lite/pull/11555) [`744b12f`](https://github.com/LTplus-AG/ifc-lite/commit/744b12f65168be8052a9ecc7b7e988ddf3a8ed1b) Thanks [@louistrue](https://github.com/louistrue)! - Fix DXF export merging layers whose names differ only by case. DXF symbol names are case-insensitive, so `Walls`, `walls` and `WALLS` were written as three LAYER records that CAD readers collapse into one, silently dropping the other layers' colour and linetype. The writer now disambiguates layer names case-insensitively (the existing numeric suffix) and keeps `Defpoints`, AutoCAD's non-plotting layer, out of user layers.

- [#11558](https://github.com/LTplus-AG/ifc-lite/pull/11558) [`cfd0ee6`](https://github.com/LTplus-AG/ifc-lite/commit/cfd0ee610409a57ac328cbc580364f2667148427) Thanks [@louistrue](https://github.com/louistrue)! - Write characters outside windows-1252 in DXF text (Romanian, Czech, Polish and other BMP letters) as `\U+XXXX` escapes instead of `?`, and spell a literal backslash before `U+` as `\U+005C`. `encodeDxfCp1252` gains `hadEscaped`; `hadUnmappable` now reports only what is still lost (astral code points such as emoji).

- [#9710](https://github.com/LTplus-AG/ifc-lite/pull/9710) [`da206d3`](https://github.com/LTplus-AG/ifc-lite/commit/da206d3c1269d00d476492ed4ed48b54c944ba2d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Hidden-line classification now finds where a line goes from hidden to visible by bisecting between the two disagreeing samples, instead of guessing the midpoint. A hidden stretch now ends at the occluder's edge, to within one depth-raster pixel, rather than up to half a sample spacing past it, so wall corners and door frame edges no longer show far over the slab in front of them.
- Updated dependencies [[`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092)]:
  - @ifc-lite/geometry@9.0.0

## 5.2.0

### Minor Changes

- [#10892](https://github.com/LTplus-AG/ifc-lite/pull/10892) [`700ac23`](https://github.com/LTplus-AG/ifc-lite/commit/700ac231eff8d013de92136c6c10296f0d3acc5f) Thanks [@louistrue](https://github.com/louistrue)! - Draw from streamed geometry ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)):
  
  - `Drawing2DGenerator.generateFromSource(source, config, options, profiles?)` draws from a `DrawingMeshSource`, a replayable source of mesh batches. It reads at most two passes: `'geometry'`, and `'occlusion'` only when hidden lines or an open surface need it. It keeps no mesh between batches, so a source can lease each batch from storage and release it when the generator moves on. The drawing equals `generate` over the same meshes, and `generate` now runs on the same code. `GeneratorOptions.signal` aborts between batches.
  - `Drawing2DGenerator.beginDrawing(config, options, profiles?)` returns a `DrawingSession` for callers that push leased chunks instead of being pulled: `addGeometry(batch)`, `endGeometry()` (which returns `DrawingOcclusionNeeds`: whether to feed everything again for the hidden-line raster, or only the open-surface entities), `addOcclusion(batch)`, `finish()` and `cancel()`. No batch is kept, so each lease can be released before the next one. `generate` and `generateFromSource` are drivers over this session.
  - `StoreyFloorLevels` computes `storeyFloorsFromMeshes` one batch at a time.

### Patch Changes

- [#11161](https://github.com/LTplus-AG/ifc-lite/pull/11161) [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `Drawing2DGenerator.generate`, and with it `generateFloorPlan` and `generateSection`, no longer cuts type-library geometry: `IfcWallType`, `IfcDoorType` and other representation maps meshed at the origin (`geometryClass` 1 and 2) are left out by the rule the viewer's Model view applies. A file with no placed elements still draws its orphan type geometry. The rule now lives in `@ifc-lite/geometry/geometry-class` as `selectModelMeshes` and `isModelViewGeometryClass`, and the viewer uses it from there.
- Updated dependencies [[`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/geometry@8.4.0

## 5.1.1

### Patch Changes

- [#11160](https://github.com/LTplus-AG/ifc-lite/pull/11160) [`0c71074`](https://github.com/LTplus-AG/ifc-lite/commit/0c71074c8a337aa164c0ff5618c1f407742b92b2) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `exportToSVG` draws cardinal floor plans north-up. It flipped paper Y for every view, but a plan cut projects render Z, which already points south, so plans came out mirrored with north at the bottom. Vertical sections and custom-plane cuts still flip, so model up stays at the top of the sheet.

- [#11159](https://github.com/LTplus-AG/ifc-lite/pull/11159) [`19a96f3`](https://github.com/LTplus-AG/ifc-lite/commit/19a96f3594fb3e16c47b6d49f93119e8974bf7ec) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `exportToSVG` defines a `<pattern>` for every hatch type a cut can be filled with. A cut `IfcRoof` filled with `url(#hatch-cross-hatch)` while the defs only carried `hatch-cross`, and `vertical`, `brick`, `insulation`, `earth` and `wood` had no definition at all, so those fills silently rendered empty.
- Updated dependencies [[`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef)]:
  - @ifc-lite/geometry@8.3.0

## 5.1.0

### Minor Changes

- [#10020](https://github.com/LTplus-AG/ifc-lite/pull/10020) [`977535b`](https://github.com/LTplus-AG/ifc-lite/commit/977535ba8f8607ce3cafc96a51bfccb059b02fee) Thanks [@louistrue](https://github.com/louistrue)! - Accept shared dimension graphics in DXF exports, with one segment/text writer and the exported `isDxfDimensionExportable` rule. The viewer routes Distance measurements and current-cut linear dimensions through the same geometry and validity checks for SVG, DXF, PDF and omission warnings.

- [#9464](https://github.com/LTplus-AG/ifc-lite/pull/9464) [`8873f74`](https://github.com/LTplus-AG/ifc-lite/commit/8873f74607966a9b6be451ac8c7bc7f711b092d4) Thanks [@louistrue](https://github.com/louistrue)! - Section cut polygons now carry the `IfcMaterial` of the layer they cut (`DrawingPolygon.materialId`, from `MeshData.materialId`), so a consumer can hatch or fill a cut by material. Two layers of the same colour but different materials now reconstruct as separate polygons, each with its material, and get the opaque layer base like any multi-layer cut. `materialId` shares the express-id space with `entityId`, so in a federated session it resolves the same way.

- [#10077](https://github.com/LTplus-AG/ifc-lite/pull/10077) [`975113c`](https://github.com/LTplus-AG/ifc-lite/commit/975113cecbcfd828f64632cbf0bdf4ab916e35c4) Thanks [@louistrue](https://github.com/louistrue)! - Drawing exports now include linear dimensions. The 2D drawing panel's SVG (direct and sheet, and so print and the sheet PDF), DXF and vector PDF exports draw each dimension on the cut now shown with the same geometry as the canvas: dimension and extension lines, architectural 45° ticks and a 2.5 mm value (on paper, at the export scale), upright in every section direction. DXF puts them on an `IFC-DIMENSIONS` layer. Dimensions drawn on another cut are left out of every export, and the PDF and DXF notices now say so; dimensions on the current cut no longer count as omitted markup.
  
  `exportToDXF` takes a new `textLayers` option (`DXFTextLayer`, `DXFText`): single-line TEXT on named layers, positioned in drawing space through `coordinateTransform`, with the angle measured after it and an optional `keepUpright`.

- [#10195](https://github.com/LTplus-AG/ifc-lite/pull/10195) [`c853606`](https://github.com/LTplus-AG/ifc-lite/commit/c853606353a910b8bce0e32eaa12462fc6e23c1b) Thanks [@louistrue](https://github.com/louistrue)! - DXF reference-underlay text now lands where the DXF puts it. A multiline MTEXT block is anchored at its insertion point by its attachment (group code 71): top attachment grows down from the point, middle attachment is centred on it, and bottom attachment grows up from it with the last line on the point. Before, every renderer justified the first line and stacked the rest below, so bottom-attached labels hung below their point onto the geometry. The canvas, SVG, PDF and DXF exports and the fit bounds now share one block-offset helper, exported as `dxfTextLineOffset(index, lineCount, valign, height)` with `DXF_TEXT_LINE_HEIGHT_FACTOR` (1.3). The DXF exporter also stacks lines across the text's own direction, so rotated multiline labels no longer step straight down.
  
  TEXT justification is fixed in the parser: Aligned (72 = 3) and Fit (72 = 5) stay left-aligned at their start point 10 instead of starting at the end point 11 (stretching the text to fit between the points is still not implemented), and Middle (72 = 4) is centred vertically as well as horizontally.

### Patch Changes

- [#10146](https://github.com/LTplus-AG/ifc-lite/pull/10146) [`95eceb1`](https://github.com/LTplus-AG/ifc-lite/commit/95eceb1b1615681ef04a8358708a4369759d8f14) Thanks [@louistrue](https://github.com/louistrue)! - Section cut rings now also drop tessellation split points on sloped faces of elements stored far from the model origin without a per-element origin. The collinear-vertex tolerance is floored at the float32 rounding noise of the element's coordinates (about 24 µm at 100 m), which stays far below real corners, short chamfers and arc tessellation.

- [#9927](https://github.com/LTplus-AG/ifc-lite/pull/9927) [`0d704c7`](https://github.com/LTplus-AG/ifc-lite/commit/0d704c7195ff5cc7b6e08f326abc795023200b32) Thanks [@louistrue](https://github.com/louistrue)! - Section cut polygons no longer keep tessellation split points on straight faces. A planar cut through a triangulated face returns one segment per triangle, so a straight wall face used to reach the cut ring as two or more collinear edges, split where a triangle diagonal crossed the plane. The 2D measure tool snapped to those invisible points (a 6 m wall measured 4.26 m between "endpoints"). The polygon builder now drops ring vertices that lie on the chord between their neighbours, within 1% of the weld tolerance, so corners, fine arcs and backtracking spikes keep their vertices and the cut lines are unchanged.

- [#9458](https://github.com/LTplus-AG/ifc-lite/pull/9458) [`679df97`](https://github.com/LTplus-AG/ifc-lite/commit/679df97a0e8fc21997eac93c065797a93bee6b62) Thanks [@louistrue](https://github.com/louistrue)! - Keep valid elevation projection lines when the section plane cuts only a small part of the model. Projection depth and visibility determine the lines shown; the extent of the cut no longer rejects longer facade edges.

- [#10253](https://github.com/LTplus-AG/ifc-lite/pull/10253) [`83ddb9f`](https://github.com/LTplus-AG/ifc-lite/commit/83ddb9f479057970ddd7c9759f029ed67387b202) Thanks [@louistrue](https://github.com/louistrue)! - DXF underlay text now matches AutoCAD more closely. Multi-line MTEXT honours its line-spacing factor (group 44, default 1, clamped 0.25–4) on AutoCAD's 5/3 × height pitch, instead of a fixed 1.3 × height. TEXT set to Aligned or Fit now stretches between its two alignment points: Aligned scales height and width together, Fit stretches only along the baseline. The relative X scale (group 41) on plain TEXT is honoured too. This applies on the canvas and in SVG, PDF and DXF exports. Aligned and Fit text carries its exact span: the canvas and PDF renderers measure the real glyphs and stretch to the span (Aligned scaling both axes), and the DXF export re-emits Aligned (72=3) or Fit (72=5) with its second point so CAD readers fit it exactly. SVG cannot measure glyphs, so it uses `textLength` for the exact span while Aligned text keeps a height estimated from an average 0.6 em advance; drawing bounds use the same estimate, with extra room for narrow Aligned glyphs.
- Updated dependencies [[`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432)]:
  - @ifc-lite/geometry@8.2.0

## 5.0.0

### Major Changes

- [#8722](https://github.com/LTplus-AG/ifc-lite/pull/8722) [`a75b717`](https://github.com/LTplus-AG/ifc-lite/commit/a75b71705172edb0cc1b04e595ad3d274bc257c5) Thanks [@louistrue](https://github.com/louistrue)! - Release the open-surface section result contract as a major version. `SectionCutResult` now requires `openSurfaceSegments`; callers constructing results must provide that set. Consumers of `polygons` must also handle open-surface segments, which no longer produce an artificial closing polygon. Use `openSurfaceSegments` for those cuts and `isPolygonCutLine` when deciding which drawing lines a polygon already covers.

### Minor Changes

- [#8670](https://github.com/LTplus-AG/ifc-lite/pull/8670) [`2fa7dc6`](https://github.com/LTplus-AG/ifc-lite/commit/2fa7dc6d2640cd62dc212d40976ace7721e0f566) Thanks [@louistrue](https://github.com/louistrue)! - Sections through open surfaces (such as an `IfcShellBasedSurfaceModel` with an `IfcOpenShell`) now produce cut lines instead of filled `cutPolygons`. Open chains on an entity whose mesh has free edges no longer get closed by an invented chord; those segments carry the new `DrawingLine.openSurfaceCut` flag so renderers draw them (`isPolygonCutLine` tells them apart from polygon-covered cut lines), and `SectionCutter`/`cutMeshesStreaming` results report them as `openSurfaceSegments`. Solids keep their fill, including ones with hairline mesh cracks.

## 4.4.0

### Minor Changes

- [#8274](https://github.com/LTplus-AG/ifc-lite/pull/8274) [`443576f`](https://github.com/LTplus-AG/ifc-lite/commit/443576fbaf30d8bc3a40e041104c23ce570cc387) Thanks [@louistrue](https://github.com/louistrue)! - Door plan symbols now follow the model's stated handedness. A door whose own `OperationType` is `NOTDEFINED` or absent uses its type's (`EntityMetadata.typeOperationType`, supplied by the host from `IfcDoorType`, or `IfcDoorStyle` in IFC2X3) instead of drawing as `SINGLE_SWING_LEFT`. `DoorSymbolGenerator.generateFromOpening` takes optional `doorAxes` (the placement's local X and Y projected into the drawing plane) and derives the hinge side from them per IFC4.3 `IfcDoorTypeOperationEnum`, so a mirrored placement flips the hand; without it `wallDirection` is used as before. `generateSymbol` now sweeps its arc in the sense of the given frame: a `swingDir` clockwise of `wallDir` used to start the arc off the wall line, and now closes on the opposite jamb.

### Patch Changes

- [#8177](https://github.com/LTplus-AG/ifc-lite/pull/8177) [`799812f`](https://github.com/LTplus-AG/ifc-lite/commit/799812fdc29a2a8cf61bc0c989702492f6915797) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `EdgeExtractor.extractEdges` now matches triangle edges by vertex position instead of by vertex buffer index. Meshes that repeat their vertices per face, which is how the geometry pipeline emits flat-shaded solids, no longer report every triangle edge as a `boundary` edge (and so as a silhouette in every view); their outline edges are classified as creases as intended. Coincident vertices are welded with a tolerance of two f32 ULPs of the mesh's own coordinate magnitude, and zero-area triangles are ignored.
- Updated dependencies [[`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196)]:
  - @ifc-lite/geometry@8.0.1

## 4.3.1

### Patch Changes

- Updated dependencies [[`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/geometry@8.0.0

## 4.3.0

### Minor Changes

- [#7951](https://github.com/LTplus-AG/ifc-lite/pull/7951) [`b9ca25d`](https://github.com/LTplus-AG/ifc-lite/commit/b9ca25d0fbab3f4e7e52905a48ddc2f2936df5ed) Thanks [@louistrue](https://github.com/louistrue)! - Section caps can fill with each element's own colour: `DrawingPolygon.sourceColor` now carries the source sub-mesh colour on every cut polygon that has one, and the cap style gains an optional `fillMode` preference (`'element'`/`'uniform'`) for the app to turn that into per-polygon cap colours (the renderer draws whatever polygon colours it is given). Also, a selected or hovered element's cap polygons are drawn in the highlight colour via the new `RenderOptions.capHighlight`.

- [#8025](https://github.com/LTplus-AG/ifc-lite/pull/8025) [`2fa2916`](https://github.com/LTplus-AG/ifc-lite/commit/2fa291616f1b8f0f4194af3879f9640615926125) Thanks [@louistrue](https://github.com/louistrue)! - Add sectionExcludedIds to keep selected entities whole across section planes, mesh rendering, shadows, picking, raycasting and section caps. Section cutters omit excluded entities from cut segments and polygons. Crop boxes and visibility filters remain independent.

### Patch Changes

- Updated dependencies [[`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f)]:
  - @ifc-lite/geometry@7.9.0

## 4.2.0

### Minor Changes

- [#6884](https://github.com/LTplus-AG/ifc-lite/pull/6884) [`34c33ab`](https://github.com/LTplus-AG/ifc-lite/commit/34c33ab7a9cf539ad5878be89b7a8afd69aab514) Thanks [@louistrue](https://github.com/louistrue)! - `exportToDXF` accepts `polylineLayers`: extra polylines written on their own named layers through the same `coordinateTransform` as the drawing (used for the viewer's traced scan outline, [#6871](https://github.com/LTplus-AG/ifc-lite/issues/6871)).

### Patch Changes

- Updated dependencies [[`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344)]:
  - @ifc-lite/geometry@7.8.0

## 4.1.0

### Minor Changes

- [#6627](https://github.com/LTplus-AG/ifc-lite/pull/6627) [`89e5950`](https://github.com/LTplus-AG/ifc-lite/commit/89e5950673dda22483396628f6cf46041c15e979) Thanks [@louistrue](https://github.com/louistrue)! - Add the optional `SectionConfig.clipProjectionBands` setting to clip mesh projections and hidden-line occluders to the configured visible and overhead depth bands before outlining them. This keeps geometry crossing a finite depth boundary from projecting its out-of-band footprint. Existing callers retain their current behavior when the setting is omitted.

### Patch Changes

- Updated dependencies [[`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b), [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0)]:
  - @ifc-lite/geometry@7.7.0

## 4.0.4

### Patch Changes

- [#6062](https://github.com/LTplus-AG/ifc-lite/pull/6062) [`9dec151`](https://github.com/LTplus-AG/ifc-lite/commit/9dec1513c91a5db36f35fcbc77b2932103e1574e) Thanks [@louistrue](https://github.com/louistrue)! - Preserve distinct submillimetre cut faces when merging drawing lines.
- Updated dependencies [[`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180)]:
  - @ifc-lite/geometry@7.6.0

## 4.0.3

### Patch Changes

- Updated dependencies [[`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/geometry@7.0.0

## 4.0.2

### Patch Changes

- Updated dependencies [[`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798)]:
  - @ifc-lite/geometry@6.0.0

## 4.0.1

### Patch Changes

- Updated dependencies [[`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b)]:
  - @ifc-lite/geometry@5.0.0

## 4.0.0

### Major Changes

- [#3520](https://github.com/LTplus-AG/ifc-lite/pull/3520) [`b7db4d2`](https://github.com/LTplus-AG/ifc-lite/commit/b7db4d2e51aaf551d3681f07a28921536362bdd7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Removed the `material` and `layer` graphic-override criteria. **Breaking:** `CriteriaType` no longer includes `'material'`/`'layer'`, `OverrideCriterion` no longer has `materialNames`/`layerNames`, and `ElementData` no longer has `materials`/`layers`. Code that constructed one of those shapes no longer compiles, and a rule that matched because the caller populated `ElementData.materials` or `.layers` no longer matches. Inside this repository the two criteria were dead: no construction site of `ElementData` in the viewer (`Drawing2DCanvas.tsx`, `useDrawingExport.ts`) ever populated either field — only `expressId` and `ifcType` are ever set — so a rule keyed on material or layer silently never matched anything there, with no error and no unmatched-criterion warning. No built-in preset and no viewer UI ever exposed these two criteria types, so nothing changes in the viewer. A rule persisted from before this change with `type: 'material'` or `'layer'` still loads without throwing; it now matches nothing.

### Minor Changes

- [#3570](https://github.com/LTplus-AG/ifc-lite/pull/3570) [`49f607e`](https://github.com/LTplus-AG/ifc-lite/commit/49f607e8e27c42e0aacc0fb7a82c8915fe17e23c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The DXF R12 writer's TEXT/layer content mojibaked on any real DXF reader when it contained non-ASCII characters. `DxfWriter.toString()` produces plain ASCII-DXF text declaring `$ACADVER AC1009`, a version with no UTF-8 support (that starts at R2007/AC1021) — but the viewer's DXF download wrote that string out with a UTF-8 encoder (`Blob`'s default string encoding), while a real reader with no declared codepage falls back to `ANSI_1252` (confirmed against `ezdxf`, which mirrors AutoCAD's own default). "Wände" round-tripped as "WÃ¤nde".
  
  The writer now declares `$DWGCODEPAGE ANSI_1252` in its HEADER section, and a new `encodeDxfCp1252` export encodes the document string to the matching windows-1252 bytes (a character outside that codepage, e.g. CJK, becomes `?`, the only representation R12's single-byte TEXT format has). The viewer's section-DXF export now writes those bytes instead of the raw string, and surfaces a toast when a character had to fall back to `?`.
  
  Verified against `ezdxf` (kept out of the repo, per the export-format validation convention `@ifc-lite/export`'s glTF/DXF tests already use): before the fix, a TEXT entity containing "Büro Nr. 3 – Wände östlich" read back as "BÃ¼ro Nr. 3 â€“ WÃ¤nde Ã¶stlich"; after, it reads back byte-correct with zero `ezdxf` audit errors.

- [#3466](https://github.com/LTplus-AG/ifc-lite/pull/3466) [`c6b3e1c`](https://github.com/LTplus-AG/ifc-lite/commit/c6b3e1c1e699108f7ece83315b16b780fc4d8a33) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix hatch fill escaping a polygon's boundary when a vertex or a whole edge lies exactly on a hatch line.
  
  `clipLineToRing` collected the hatch line's intersections with each ring edge and then discarded any that shared a parameter with the previous one. That dedupe is right for a vertex the boundary passes straight through — two edges meet the line there and it is one crossing — but wrong for a vertex the boundary only touches, where the ring stays on one side and the correct count is zero net crossings. Collapsing a tangent touch to a single crossing inverted the inside/outside parity for every hatch segment after it, so fill ran outside the shape: for a 10x10 square with a notch touching `y=5`, the segment at that height extended to `x = -21.2` instead of stopping at the boundary. The sweep steps from the polygon's bounding-box minimum, so at an axis-aligned hatch angle its first line lands exactly on the shape's extreme boundary — this was not a rare configuration.
  
  An edge is now counted as a crossing only when its two endpoints fall on opposite sides of the hatch line, and the crossing point is interpolated from those same two side values. A tangent touch contributes an even number of crossings and so leaves parity alone; a pass-through contributes one. Deriving the crossing from the side values rather than from a separate segment-intersection solve is what makes an edge lying flush along the hatch line work: its endpoints are a few ULPs either side of the line, which a cross-product test reports as parallel and drops, losing a crossing the side test had counted and inverting parity for the rest of the row.
  
  Whether the line starts inside or outside a ring is now read off that same side test, by counting the crossings that fall behind the line's start rather than by ray-casting that start point separately. The two rules resolved a point sitting exactly on a ring in opposite directions, and the segments handed to the hole clip are the pieces the outer ring cut out, so their endpoints sit on a boundary. Where a hatch row ran flush with a hole's edge the two disagreed and the row was discarded whole, interior included. It also removes the case where a hatch line was painted straight across a hole because the segment handed to the hole clip began on that hole's boundary.
  
  The tie-break for a point exactly on the line is an infinitesimal displacement of the line backwards along the sweep direction, applied identically to the outer ring and to every hole, so a row lying on an edge resolves to whichever side of that ring the sweep has not reached yet: the first line of a sweep across an axis-aligned shape lies on that shape's minimum-side boundary edge and is dropped, a line flush with a hole's minimum-side edge is kept, and a line flush with a hole's far edge is subtracted. Each of the three concerns a line lying exactly on a ring edge rather than one crossing an interior, but each changes the emitted line set, which is why this is a minor rather than a patch.

### Patch Changes

- [#3646](https://github.com/LTplus-AG/ifc-lite/pull/3646) [`fb72ba8`](https://github.com/LTplus-AG/ifc-lite/commit/fb72ba8cfdb2622e2354015151937ea5f7766dcd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `DXFExporter`'s `underlays` option applying a `DxfPlacement`'s offset/rotation with the opposite sign from every other consumer of the same type.
  
  `DxfPlacement` is documented as drawing space (+Y down): "Offset in metres (drawing space)", "counter-clockwise as seen on a plan view". `svg-exporter.ts`'s underlay mapping and the viewer's `dxfUnderlayMath.ts` (`worldToDrawing`, driving the 2D canvas and the 3D reference overlay) both negate Y before calling `applyDxfPlacement`, then negate back for a world-space output — so the same placement value produces the same visual result everywhere. `dxf-exporter.ts`'s `writeUnderlay` called `applyDxfPlacement` directly on world-space (+Y up) points, skipping that round trip: a placed underlay with a non-zero `offsetY` shifted north instead of south, and a non-zero `rotationDeg` spun clockwise instead of counter-clockwise — a silently mirrored underlay in the exported DXF, diverging from what the SVG export and the viewer itself show for the identical placement.
  
  Not reachable through the current viewer UI — its DXF export explicitly does not embed underlays yet (see `useDrawingExport.ts`'s `handleExportDXF`) — but `DXFExporter.export`'s `underlays` option is documented and exercised by the package's own README example and test suite, and is public API for any direct consumer of `@ifc-lite/drawing-2d`.

- [#3480](https://github.com/LTplus-AG/ifc-lite/pull/3480) [`0b9cf1f`](https://github.com/LTplus-AG/ifc-lite/commit/0b9cf1fd12a9cc046c442fb45bae0a94a3378dc5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Recognise IFC2X3's edge-feature family in `isFeatureElementType` (`packages/drawing-2d/src/feature-elements.ts`): `IfcEdgeFeature` and its concrete leaves `IfcChamferEdgeFeature` / `IfcRoundedEdgeFeature`. All three descend from `IfcFeatureElementSubtraction`, so they are boolean subtraction operands like `IfcOpeningElement`, and the hand-maintained type set this predicate checks (complete for IFC4 and IFC4X3) never listed them.
  
  No in-repo caller reached that gap, so this fixes no rendering symptom. `isFeatureElementType` is applied to `MeshData.ifcType`, and every mesh producer here labels a mesh with `IfcType::name()` (`rust/processing/src/element.rs:539`). The Rust schema enum has no edge-feature variant, so `legacy_aware_ifc_type` remaps both concrete leaves to `IfcFeatureElementSubtraction`, which the set already held, and the abstract `IfcEdgeFeature` is never instantiated in a file. What changes is the exported predicate itself, which callers outside this repo can hand any IFC type name.
  
  Also adds `feature-elements.schema-parity.test.ts`, mirroring the existing `ifc-type-hierarchy.test.ts` pattern: it re-derives every `IfcFeatureElement` descendant from `@ifc-lite/data`'s generated IFC2X3/IFC4/IFC4X3 entity tables (already a devDependency, used only at test time) and asserts `isFeatureElementType` agrees in both directions, so a future schema bump or hand-edit cannot reopen this gap silently.
  
  Follow-up not done here: making `FEATURE_ELEMENT_TYPES` itself schema-derived at runtime would require promoting `@ifc-lite/data` from a devDependency to a runtime dependency of `drawing-2d`, which it does not otherwise need.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3516](https://github.com/LTplus-AG/ifc-lite/pull/3516) [`ececb25`](https://github.com/LTplus-AG/ifc-lite/commit/ececb25f4e70e1086a274c7651512ccc60b23205) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `SVGExporter.export()` silently rendering (and labelling) a drawing at 1:50 instead of the scale it was actually configured at, whenever `drawing.config.scale` was a custom factor not among the ten `COMMON_SCALES` presets (e.g. 1:75, which `createSectionConfig(axis, position, { scale: 75 })` accepts — `SectionConfig.scale` is a plain `number`, not one of the presets). The default `scale` option looked the factor up with `COMMON_SCALES.find(...) || COMMON_SCALES[5]`, so a `.find()` miss on a legitimate custom scale was indistinguishable from "no scale option was passed" and both fell to the same hardcoded default — no error, no warning, and a title-block "Scale:" label that claimed the wrong scale had been honoured. A custom factor now gets a synthetic `DrawingScale` built from that factor; the 1:50 default remains only for a genuinely invalid (non-finite or non-positive) `config.scale`.

- [#3518](https://github.com/LTplus-AG/ifc-lite/pull/3518) [`1b54404`](https://github.com/LTplus-AG/ifc-lite/commit/1b54404039bf2973732795cb219dcfd6a631b9e6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `OpeningInfo.windowPartitioning` never being populated for window openings, so 2D drawing generation silently rendered every window with a single-panel symbol.
  
  `OpeningRelationshipBuilder.build()` extracted `doorOperation` from the filling element's properties when `type === 'door'`, but had no equivalent extraction for `windowPartitioning` when `type === 'window'` — the field existed on `OpeningInfo` and was read by `window-symbol.ts` (`opening.windowPartitioning ?? 'SINGLE_PANEL'`), but the producer never set it, so the `?? 'SINGLE_PANEL'` fallback fired unconditionally. A window with `PartitioningType: DOUBLE_PANEL_HORIZONTAL` (or any other `IfcWindowTypePartitioningEnum` value) drew identically to a plain single-panel window in generated 2D plans/elevations — a silent, plausible-looking wrong symbol rather than a crash or an obviously-missing one.
  
  `OpeningRelationshipBuilder` now extracts `PartitioningType` from the filling element's properties (checking the direct attribute first, then `Pset_WindowCommon`, mirroring `extractDoorOperation`'s lookup for doors) and assigns it to `windowPartitioning` for window-type openings.
- Updated dependencies [[`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065)]:
  - @ifc-lite/geometry@4.2.0

## 3.1.1

### Patch Changes

- [#3329](https://github.com/LTplus-AG/ifc-lite/pull/3329) [`4a606d6`](https://github.com/LTplus-AG/ifc-lite/commit/4a606d6a81906c5a5b05594bb121b0cf1c7a0e7b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop writing `NaN` / `Infinity` / `-Infinity` into exported GLB, COLLADA, KMZ and SVG files.
  
  Neither format can carry a non-finite number, and every one of these paths wrote one anyway.
  
  **GLB / COLLADA / KMZ** (`export_glb_from_meshes`, `export_collada_from_meshes`, `export_kmz_collada_from_meshes` — the viewer's "export" buttons, via `GeometryProcessor.exportGlbFromMeshes` / `exportKmzFromMeshes`). Nothing between a mesh buffer and the bytes established that a coordinate was finite, and the three values did not fail alike:
  
  - An infinite position made `serde_json` write `null` where glTF requires a number — `"min":[null,-0.5,0.0]`, `"translation":[null,0.5,0.0]` — which is schema-invalid, so the whole GLB is rejected rather than merely wrong.
  - A `NaN` position reached the BIN chunk while `min`/`max` stayed finite, because `NaN < min` and `NaN > max` are both false. The accessor's bounding box described a buffer it did not contain.
  - COLLADA re-centres on the mesh AABB, so **one** non-finite vertex turned **every other vertex in the document** into `inf`/`NaN`. Observed: a triangle whose first X was `-Infinity` came out as `NaN 0 0 inf 0 0 inf 0 1` — one bad vertex, no surviving geometry. `<float_array>` is `xs:float`, whose non-finite lexical forms are `INF`/`-INF`/`NaN`; Rust's `Display` writes `inf`/`-inf`, which are not even those.
  - A non-finite colour component became `"baseColorFactor":[null,0.5,0.5,null]`.
  
  All four float arrays (positions, normals, colours, per-mesh origins) now pass through one gate, `mesh_input::scrub_nonfinite`, before either exporter's per-mesh loop reads any of them — rather than at each of the several points where a value becomes bytes, where a guard reaches three call sites out of four. A non-finite component is replaced with `0.0`, matching what the USD writer already did; alpha is the exception and becomes `1.0`, since scrubbing it to `0` would turn a colour defect into an invisible mesh. An all-finite input — the only case a well-formed model produces — is passed through borrowed, with no copy and byte-identical output.
  
  **SVG** (`exportToSVG`). SVG's `<number>` grammar admits a sign, digits, a point and an exponent and nothing else, so `x1="NaN"` is an error a conforming renderer must not draw. Thirteen coordinate, size and rotation interpolations went through a bare `.toFixed(3)`, which stringifies all three values verbatim; the DXF writer beside it in the same package has guarded exactly these at its single `fmt()` since it was written, so the two writers of the same drawing disagreed about the same input. Every SVG number now goes through one `svgNum()`. Separately, `computeTransform` derived the paper offsets from `boundsCenter`/`boundsSize`, which are plain min/max arithmetic: one non-finite corner of the bounding box moved every finite line in the drawing (a line that belonged at `x1="190.000"` was written as `x1="NaN"`). The bounds are sanitised before anything is derived from them, so a degenerate corner no longer relocates the rest of the drawing.

## 3.1.0

### Minor Changes

- [#3262](https://github.com/LTplus-AG/ifc-lite/pull/3262) [`2cf529e`](https://github.com/LTplus-AG/ifc-lite/commit/2cf529e918406e728049f2c0ce0143665eb4b497) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Resolve graphic-override subtypes from the IFC schema instead of a drifted hand-written table.
  
  `ifcTypeCriterion` defaults `includeSubtypes` to `true`, so a rule naming a supertype is meant to style everything beneath it. That expansion ran off `IFC_TYPE_HIERARCHY`, a hand-written table in `rule-engine.ts` that had fallen far behind the schema. A rule on `IfcBuildingElement` reached 21 of the 31 entities IFC4 puts under it, never touching `IfcCurtainWall`, `IfcPlate`, `IfcMember`, `IfcFooting`, `IfcPile`, `IfcBuildingElementProxy`, `IfcChimney`, `IfcShadingDevice` or the two `StandardCase` leaves. A rule on `IfcDistributionElement` reached 2 of 76 — it resolved `IfcDistributionFlowElement` and `IfcDistributionControlElement` and stopped, because neither was itself a key, so no duct, pipe, cable, terminal, valve or sensor was ever styled. The elements still drew; they drew without the override the rule asked for, with no warning.
  
  The table now lives in `ifc-type-hierarchy.ts` and is the direct-children map of every entity under `IfcElement` and `IfcSpatialElement`, derived from IFC4 ADD2 TC1. Rules matching more elements than before is the point of the fix, but it is a visible change to any drawing that used a supertype rule.
  
  `IfcFlowElement` was a table key and is not an IFC entity — not in IFC2X3, IFC4 or IFC4X3, so it was never a legacy alias for anything. Rather than delete a name users may already have written into a rule, it is kept in an explicit `AUTHORING_ALIASES` map pointing at `IfcDistributionFlowElement`, the real supertype of the four names it used to list; it now reaches that whole subtree. `IfcStair` -> `IfcStairFlight` and `IfcRamp` -> `IfcRampFlight` move to the same map: IFC4 makes both flights siblings rather than subtypes, and silently narrowing those rules would be its own regression.
  
  `getIfcSubtypes` now de-duplicates its result and tracks visited nodes, so an alias pointing back into the table cannot spin.
  
  The module had no tests. It now has two suites: one driving rules through `applyOverrides` against named required entities, and one that re-derives the hierarchy from `@ifc-lite/data`'s `ENTITIES_IFC4` — an authority independent of the parser registry the table was generated from — and fails if the table omits a subtype, invents an entity, or claims an edge the schema does not have. `@ifc-lite/data` is a devDependency only; nothing is added to the published bundle.

### Patch Changes

- Updated dependencies [[`5e236e2`](https://github.com/LTplus-AG/ifc-lite/commit/5e236e26a33bfc5e41d82ccd742351e743131293), [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d)]:
  - @ifc-lite/geometry@4.1.0

## 3.0.0

### Major Changes

- [#3055](https://github.com/LTplus-AG/ifc-lite/pull/3055) [`65d19dd`](https://github.com/LTplus-AG/ifc-lite/commit/65d19ddd305b00dd6cdd8a815e3e9749dee5949b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Removed the standalone `renderScaleBar` / `renderNorthArrow` sheet renderers
  and shrank `ScaleBarConfig` / `NorthArrowConfig` to the fields that are
  actually read.
  
  `sheet/scale-bar-renderer.ts` exported a second, richer pair of scale-bar and
  north-arrow renderers that no code in this repository called — only the barrel
  re-exports and two documentation snippets referred to them. Sheets are drawn by
  the private pair inside `title-block-renderer.ts` (`renderScaleBarInTitleBlock`,
  `renderNorthArrowInTitleBlock`), reached through `renderTitleBlock`'s `extras`
  argument, and mirrored on screen by the viewer's `Drawing2DCanvas`. Those two
  live renderers draw one alternating-segment metric bar with `0`/end labels and
  a fixed-position north glyph; they ignore most of the configuration the deleted
  file honoured.
  
  Verified by running: a sample sheet export — 1458 sheets covering three paper
  sizes, three frame styles, three title-block layouts and all three title-block
  positions, each rendered with `renderFrame` + `renderTitleBlock(..., extras)`
  exactly as the viewer's SVG sheet export composes it, and with the removed
  config fields deliberately varied — is byte-identical before and after this
  change (13,656,906 bytes, sha256
  `a2a2ce27b6d17474b6a8f4d7e16184c52a16385698dd5cf343151903743034c5`). Every one
  of those sheets contains a `title-block-scale-bar` and a
  `title-block-north-arrow` group, so the sample does exercise the live path.
  
  Removed exports:
  
  - `renderScaleBar`, `renderNorthArrow` — the dead renderers.
  - `PositionMm` — a parameter type used only by those two functions.
  - `ScaleBarStyle`, `ScaleBarPosition`, `ScaleBarUnits` — enum aliases whose only
    purpose was typing `ScaleBarConfig` fields that are also removed here. Judged
    part of the same cut rather than left as orphans; they had no other referent.
  - `ScaleBarConfig.style`, `.position`, `.customOffset`, `.units`,
    `.subdivisions`, `.labelFontSize`, `.showUnitLabel` — the live renderer draws
    alternating metric segments at a fixed title-block position with a hard-coded
    1.8mm label size and no unit label, so none of these were consulted.
  - `NorthArrowConfig.positionMm` — the arrow is placed at a fixed offset in the
    title block.
  
  `NorthArrowStyle` and `NorthArrowConfig.style` are kept: the live path reads
  `style` to decide whether to draw the arrow at all (`'none'` suppresses it), and
  the viewer's north-arrow toggle writes it.
  
  Major rather than patch because published exports and interface fields are
  removed: a consumer that imported `renderScaleBar` or set one of the dropped
  config fields now gets a compile error. Consumers spreading `DEFAULT_SCALE_BAR`
  or `DEFAULT_NORTH_ARROW` are unaffected.
  
  No test coverage is lost — neither renderer had any test. Note that this leaves
  the surviving title-block scale bar and north arrow untested, as they already
  were.

- [#3072](https://github.com/LTplus-AG/ifc-lite/pull/3072) [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b) Thanks [@louistrue](https://github.com/louistrue)! - Fix `getRecommendedScale`, which returned a wrong scale on every call.
  
  Two independent defects, producing opposite wrong answers:
  
  - The bounds are metres and the paper is millimetres, and nothing converted
    between them. Every model smaller than 378 m fitted at 1:1.
  - The SDK wrapper passed one argument to a function taking two, so the height
    arrived `undefined`. Every `<=` against NaN is false, so the loop fell
    through the whole table and returned the coarsest entry: 1:1000 for every
    drawing, whatever its size.
  
  `bim.drawing.getRecommendedScale` now accepts the height and an optional paper
  size, all optional, so existing single-argument calls keep working. Passing
  only a width squares the extent and costs one to two steps of coarseness on an
  elongated plan, so pass the height when you have it. Paper size was previously
  unreachable through the SDK, which meant A1 and A4 could not be asked for.
  
  A non-finite or non-positive input now throws instead of silently returning
  the coarsest scale. That narrows the accepted input domain of a published
  API, which is why this is major: a caller passing 0 from a degenerate
  bounding box used to get 1:1000 back and now gets an exception, and the SDK
  wrapper forwards the throw with no catch. Adding the optional height and
  paper-size arguments is additive on its own, but the narrowed domain is the
  biggest change here and sets the level.
  
  Not changed, and worth knowing: the scale table stops at 1:1000, so a model
  larger than roughly 378 x 267 m still gets 1:1000 even though it does not fit.

### Minor Changes

- [#2960](https://github.com/LTplus-AG/ifc-lite/pull/2960) [`be74930`](https://github.com/LTplus-AG/ifc-lite/commit/be74930b383a189ac61c5f8ef5bc8b5f4579dda3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a 2D-Section drawing sheet's print/export showing the drawing at a different, wrongly-centered position than the on-screen preview.
  
  `calculateDrawingTransform` always derives `translateY` assuming the caller flips Y when mapping model coordinates onto the paper (matching cardinal axes other than plan/'down'). The sheet preview (`Drawing2DCanvas.tsx` in `@ifc-lite/viewer`) already corrected `translateY` for plan sections, which don't flip Y, but the print/export path (`generateSheetSVG` in the same app) reused the raw, always-flipped transform — for a plan section whose bounds weren't symmetric about Y=0, the printed sheet centered the drawing at a different point than the preview, or pushed it outside the viewport's clip entirely.
  
  Added `calculateDrawingTransformForAxis(drawingBounds, viewportBounds, scale, flipY)`, which wraps `calculateDrawingTransform` and applies the flip correction for a caller-supplied `flipY`. Both the preview and the print/export path now call this one function, so neither derives the correction on its own.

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

- [#2984](https://github.com/LTplus-AG/ifc-lite/pull/2984) [`b1d7a4d`](https://github.com/LTplus-AG/ifc-lite/commit/b1d7a4d832557e6961aef82102f423b07742c385) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix DXF import treating $INSUNITS codes 17-24 (gigametres, astronomical units, light years, parsecs, and US Survey feet/inch/yard/mile) as unknown and falling back to metres.
  
  The most consequential of these is 21 (US Survey Feet): a civil/survey DXF authored in that unit previously came in at roughly 3.28x its true size — a large, visible error — even though the fallback correctly warned about the unknown code. US Survey Feet is now converted using its exact legal definition, 1200/3937 m (≈0.3048006096012192 m), not the international foot (0.3048 m exactly); the ~2 parts-per-million difference between the two is the entire reason US Survey Feet is a distinct $INSUNITS code, so Survey inch/yard/mile are derived from the survey foot rather than from international units.

- [#3056](https://github.com/LTplus-AG/ifc-lite/pull/3056) [`6095fe0`](https://github.com/LTplus-AG/ifc-lite/commit/6095fe0c19072e9a97edefb2be95dde66f514f6b) Thanks [@louistrue](https://github.com/louistrue)! - The title block's scale bar was labelled wrong on every export, at every scale.
  
  `effectiveScaleFactor` is millimetres per metre and `scale.factor` is the N of 1:N. They are reciprocal, the renderer divided by whichever it was handed, and `useDrawingExport` hands it the former on every export. A 5 m bar read 0.5 m at 1:100, and 0.1 m at 1:500 where 25 m is right.
  
  A bar too big for its title block now shrinks to a round distance it can honestly span, rather than being clamped to the cell and having its label rounded afterwards — a 120mm preset capped a 5m bar at 3.6m and printed "4m".
  
  One behaviour worth knowing about: on a sheet whose drawing is shrunk to fit by roughly 1000x or more (a ~500 m model at 1:1), no round distance both fits the title-block cell and draws segments wide enough to survive rounding, so the scale bar is omitted. Previously that case drew a cell-filling bar labelled with a nonsense distance, so omitting it is the better outcome — but it is a bar disappearing where one used to be.
  
  Also: a degenerate division count no longer overflows the bar or emits an 11MB group; a NaN or negative `heightMm` no longer reaches the emitted `height=` attribute; and a non-positive, NaN or infinite length or scale draws nothing instead of `<rect width="-10.00">`.

- [#2960](https://github.com/LTplus-AG/ifc-lite/pull/2960) [`be74930`](https://github.com/LTplus-AG/ifc-lite/commit/be74930b383a189ac61c5f8ef5bc8b5f4579dda3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a 'side' section's drawing sheet — preview, print and export alike — landing off-center on the sheet along X.
  
  `calculateDrawingTransformForAxis` (added to fix the analogous Y-axis issue) only corrected `translateY` for the caller's Y-flip; `translateX` was passed through unmodified regardless of the caller's X-flip. 'side' sections flip X (`adjustedX = -x`, to view from the conventional direction) but `calculateDrawingTransform`'s `translateX` bakes in the assumption of no X-flip, so a 'side' section whose bounds weren't symmetric about X=0 was centered at a point shifted by `(minX + maxX) * scaleFactor` — up to the full width of the viewport for a section far from X=0.
  
  `calculateDrawingTransformForAxis` now takes an optional `flipX` parameter (default `false`, preserving prior behavior for callers that don't pass it) and applies the mirror-image correction to `translateX` when it is true. Both the preview (`Drawing2DCanvas.tsx`) and the print/export path (`useDrawingExport.ts`'s `generateSheetSVG`) reach it through one shared resolver that derives the flips from the section axis, so a 'side' section centers correctly and neither path derives the flips separately.

- [#3091](https://github.com/LTplus-AG/ifc-lite/pull/3091) [`af48854`](https://github.com/LTplus-AG/ifc-lite/commit/af488542a19a8559065cfd450d0eaad5ba2f7489) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Check the glTF, COLLADA and DXF exporters against the formats, not against our
  own readers.
  
  Test-only; no exporter behaviour changed. Three export formats had no external
  validator and no third-party fixture anywhere in the repo: the only reader of a
  GLB we write was our own `parseGLB`, the only reader of a DXF we write was our
  own `parser.ts`, and COLLADA had no reader at all — every assertion was a
  substring of the output. A writer and a reader that agree with each other prove
  they share a convention, not that the convention is the format.
  
  - **glTF** — `scripts/test-wasm-contract.mjs` now runs the Khronos
    glTF-Validator (`gltf-validator`, the reference implementation, pinned exact)
    over the GLBs the real wasm exporter produces on both entry points, failing on
    errors *and* warnings, plus a guard that the validator saw actual geometry so
    a silently-empty export cannot pass vacuously. It reports 0 errors and 0
    warnings on today's output. `rust/export/src/gltf_conformance_tests.rs` adds
    the spec rules that lane cannot reach (`quantize`, the bounded/streaming
    assembler and the multi-buffer path have no wasm binding): accessor TOTAL
    byteOffset alignment, declared `min`/`max` recomputed from the bytes actually
    written, index values against the primitive's own vertex count,
    `mode`/`componentType` legality, and the GLB chunk framing and padding bytes.
  - **COLLADA** — `rust/export/src/collada_conformance_tests.rs` checks the
    document's internal agreement: `count=` attributes against the data they
    introduce, every `#reference` resolving to a declared `id`, `<p>` indices
    inside the accessor they index, and `<input offset>` against the `<p>` stride.
    An out-of-range `<p>` index leaves all eleven pre-existing COLLADA tests green.
  - **DXF** — `packages/drawing-2d/src/dxf/writer-interop.test.ts` reads the
    writer's output back with `dxf-parser` (npm, MIT), an unrelated third-party
    reader, and separately pins the raw group codes against the R12 rules a
    lenient reader never needs: POLYLINE's `66` vertices-follow flag, the TEXT
    alignment point `11/21/31` that must accompany a non-zero `72`/`73`, section
    balance, and the absence of any post-R12 group code. Dropping the alignment
    point leaves all 74 other DXF tests green.
  
  Every check was mutation-proved: the writer was broken, the check was confirmed
  to fail, and the writer was restored.
- Updated dependencies [[`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1)]:
  - @ifc-lite/geometry@4.0.0

## 2.1.1

### Patch Changes

- [#2772](https://github.com/LTplus-AG/ifc-lite/pull/2772) [`3329521`](https://github.com/LTplus-AG/ifc-lite/commit/33295218a3a2ecd35671483bc92bbf018807ae1e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix door swing arc opening into the opposite room from the drawn leaf.
  
  `DoorSymbolGenerator`'s swing arc was derived purely from `wallDir` plus a
  hardcoded `direction > 0 ? Math.PI : 0` sign, ignoring the `swingDir`
  parameter entirely. The door leaf line, meanwhile, correctly used `swingDir`
  for its open-position tip. Since the arc traces the path of that same tip as
  it swings from closed to open, the two are required to end at the same
  point — instead the arc swept to the wall side opposite the leaf, so a
  door's swing arc and its leaf pointed into different rooms in every
  generated drawing.
  
  `generateArc` and `generateArcSVGPath` now derive both the arc's start and
  end angle from `swingDir` (sweeping back by the swing angle in the
  hinge-side's rotational sense), so the arc always terminates exactly at the
  leaf's open tip, for all four swing types (`SINGLE_SWING_LEFT/RIGHT`,
  `DOUBLE_SWING_LEFT/RIGHT`).
- Updated dependencies [[`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa)]:
  - @ifc-lite/geometry@3.8.4

## 2.1.0

### Minor Changes

- [#2657](https://github.com/LTplus-AG/ifc-lite/pull/2657) [`d1fb40d`](https://github.com/LTplus-AG/ifc-lite/commit/d1fb40d1f72bb0b8345644e83e410cc8c240cf38) Thanks [@louistrue](https://github.com/louistrue)! - Add the camera-view drawing primitives behind the to-scale 3D-view PDF export (issue [#2042](https://github.com/LTplus-AG/ifc-lite/issues/2042)): `buildCameraSectionPlane`, `worldBoundsOfMeshes`, `clipMeshToHalfSpace`, `projectWorldLineSeeds`, and a `GeneratorOptions.extraLines` seam.
  
  Exporting "what the user currently sees in the 3D viewport" at an exact 1:N needs three things this package did not have. All three are pure and camera-agnostic; the viewer supplies the camera and assembles the PDF with the existing `pdf-scale.ts` arithmetic, which is unchanged.
  
  `buildCameraSectionPlane({position, target, up}, worldBounds)` turns a camera into a `SectionPlaneConfig` whose `customPlane` carries a strictly **orthonormal** basis — `normal = −viewDir`, `tangent` = screen right, `bitangent` = the re-orthogonalised up — plus the `viewDepth` of the kept window. The orthonormalisation is the load-bearing part: `projectTo2DBasis` is a bare pair of dot products, so it is an isometry only when the basis is unit-length and mutually orthogonal. An orbiting camera's raw `up` is generally *not* perpendicular to its view direction, and using it verbatim skews the page — a print that is dimensionally plausible and wrong, which an engineer only discovers with a ruler. The plane is placed strictly in front of all eight world-bounds corners along the view direction, so every point of the model has a view depth inside `[0, viewDepth]` (the window the depth raster and the projection bands both key off) rather than half the model falling behind the plane. Degenerate inputs are handled explicitly: an `up` parallel to the view direction (the straight-down plan camera) falls back to a non-parallel reference axis instead of producing a NaN basis and a blank page, and a camera whose eye and target coincide throws. `worldBoundsOfMeshes` folds `MeshData.origin` (`world = origin + positions`) rather than reading `positions` raw, which would report a box around the model origin instead of around the model.
  
  `clipMeshToHalfSpace(mesh, normal, offset)` applies the section cut to the triangles themselves — the on-screen section is a fragment-shader clip, and an exported drawing has no fragment stage, so without this the PDF shows the whole model while the screen shows half of it. It is a per-triangle Sutherland–Hodgman clip run in the mesh's **local** frame (`localOffset = offset − dot(origin, normal)`), so emitted positions stay local and `origin` is carried through untouched: a mesh with an `origin` and a baked-positions twin of the same element clip to the same world result, with neither the "test local positions against a world offset" nor the "bake world coordinates in and leave `origin` set" double-fold. It returns the clipped mesh (the input by reference when nothing was cut, `null` when nothing survived) plus the **rim segments** the cut created, in world space. Fields that describe the *whole, uncut* element (`localBounds`, `geometryAabb`, `geometryVolume`, `geometryHash`) and per-vertex data the re-tessellated buffer no longer matches (`uvs`, textures) are dropped explicitly rather than passed on stale. `clipMeshesToHalfSpace` is the batch form.
  
  `projectWorldLineSeeds(seeds, plane)` turns those world-space rim segments into `DrawingLine`s using the existing single-source `projectPointForPlane` / `signedDepth` helpers — never a hand-rolled projection — so the rim shares a frame and a depth sign with the hidden-line depth raster it will be sampled against. They are tagged `category: 'cut'` (heavy line weight).
  
  `GeneratorOptions.extraLines` merges such pre-projected lines into `Drawing2DGenerator.generate` **before** the hidden-line pass. The generator's hidden-line stage previously split lines by category, passing every `'cut'` line straight through — correct for the section cutter's own output, which lies in the plane at view depth 0 and can never be occluded, but wrong for a rim line on an oblique 3D view, which can sit behind other geometry and must print dashed. The split is now by source (caller-supplied + projection lines are classified; the cutter's own cut lines still pass through), so a rim behind an occluder comes out `visibility: 'hidden'`. Behaviour is unchanged for every existing caller: with no `extraLines`, the classified set is exactly the projection lines it was before.
  
  Scale exactness is pinned numerically, not structurally: with an oblique camera (azimuth 30°, elevation 20°, including a non-unit, non-perpendicular `up`), two world points 1 m apart along an in-plane direction derived *independently of the basis under test* project to exactly 10 mm apart at 1:100 and 20 mm at 1:50; a point right of / above the camera target lands right of / above the page centre (the mirrored-output class); and a unit cube cut at x = 0.25 yields a rim that is one closed loop of total length exactly 4.0 m.

- [#2657](https://github.com/LTplus-AG/ifc-lite/pull/2657) [`d1fb40d`](https://github.com/LTplus-AG/ifc-lite/commit/d1fb40d1f72bb0b8345644e83e410cc8c240cf38) Thanks [@louistrue](https://github.com/louistrue)! - Add `addScaleStamp`, the printed scale record a to-scale PDF sheet needs: a drawn scale bar plus the "1:N" text, laid out in a band below the drawing.
  
  A sheet exported at an exact scale whose only record of that scale is its filename carries none at all once it is printed. The promise of a to-scale export is that measurements taken off the print are correct, and paper that does not say what it was drawn at invites being measured at an assumed scale, or being measured after a photocopier has quietly rescaled it. The printed ratio answers the first; the bar answers both, because a copy that shrinks the page shrinks the bar with it while the text keeps claiming a scale the paper no longer has.
  
  - `addScaleStamp(layout, { marginMm })` takes an existing `computePdfScaleLayout` result and returns the grown `page`, the `stamp` geometry in absolute page millimetres, and the layout's own `transform` **unchanged**. The band is added by growing the page down (and right, only when the stamp is wider than the drawing), never by re-fitting: `sheet-types.ts`'s `calculateDrawingTransform` shrinks a drawing to fit a viewport (`min(scaleX, scaleY, 1)`), and routing furniture through anything like it turns an exact sheet into a plausible-looking wrong one. Adding a scale bar cannot move a millimetre of the drawing, by construction rather than by care.
  - The bar is drawn to scale, which is the only thing that makes it worth printing: a division labelled `1 m` measures exactly `1000 / scaleFactor` mm. Division lengths come from the 1-2-5 sequence so the labels stay round, sized to land near 60 mm of paper, never under a 20 mm readability floor (a drawing narrower than that grows the page rather than printing a to-scale sliver nobody can read).
  - The ratio goes through the existing `formatScaleFactorLabel`, and the scale itself is derived from `transform.worldToMm` rather than passed in a second time, so a sheet cannot be drawn at one scale and labelled with another: a 1:99.5 sheet prints "1:99.5", never "1:100" ([#2119](https://github.com/LTplus-AG/ifc-lite/issues/2119)).
  - `formatSheetScaleLabel(factor)` is the ratio as a sheet may print it: `"1:100"` when the two-decimal label IS the factor, `"about 1:87.35"` when `formatScaleFactorLabel` had to round it. "As displayed" hands over whatever factor the viewport sits at, and printing a bare "1:87.35" would state a scale the drawing was not drawn at, which is an unlabelled sheet's defect wearing a different hat. The number stays at two decimals so the sheet and the export filename can never quote different ratios.
  - The output is plain rectangles and text runs in page millimetres (`ScaleStamp`, `ScaleStampRect`, `ScaleStampText`, `ScaleStampBar`, `StampedSheetLayout`) rather than the SVG strings the sibling `sheet/` renderers emit, because the consumer is a PDF writer. `buildScaleStamp` stays package-private.

- [#2657](https://github.com/LTplus-AG/ifc-lite/pull/2657) [`d1fb40d`](https://github.com/LTplus-AG/ifc-lite/commit/d1fb40d1f72bb0b8345644e83e410cc8c240cf38) Thanks [@louistrue](https://github.com/louistrue)! - Add a flat-shaded colour rasteriser so a to-scale PDF view can show solid coloured surfaces, not just line work.
  
  The to-scale 3D-view PDF export (`computePdfScaleLayout` / `worldPointToPdfMm`) produced monochrome vector line work only, which does not resemble the 3D viewport it is exported from. Filling it with vector paths is not viable: one filled path per triangle is 40-80 bytes of page stream for the 10^5-10^6 triangles a real model has after clipping, and painter's-algorithm ordering is undefined wherever faces interpenetrate, which IFC geometry does constantly (`MeshData.indices` documents that winding is unreliable and meshes are double-sided by design). Resolving those cycles means splitting triangles, i.e. a second CSG kernel.
  
  `buildColorRaster` instead produces an RGBA8 image of the same view, which the caller places at an exact millimetre rectangle underneath the unchanged vector strokes. Dimensional accuracy is unaffected: the rectangle is derived from the raster's own world bounds through the same `PdfScaleTransform` every stroke uses, so pixels bound sharpness and never measured distance, and everything an engineer measures against is still a stroke.
  
  - `buildColorRaster(meshes, plane, occluderDepth, options)` returns `pixels` (RGBA8 straight alpha, row 0 = the top of the drawing), `width`, `height` and `bounds` — the projected extent with NO margin, spanned edge to edge by the pixel grid, so the placement rectangle covers it exactly and registration error is at most half a pixel. Projection and depth come from `projectPointForPlane` / `signedDepth`, the same single-source helpers the line producers use, so the image and the strokes share a frame by construction. Returns `null` when nothing projects into the kept half or the extent is degenerate, so a shaded export can degrade to line work rather than fail.
  - Shading is flat per-face Lambert, `0.4 + 0.6 * abs(dot(faceNormal, viewDir))`, with the normal recomputed from each triangle's own positions. Both details are forced by the data: `MeshData.normals` may be absent or stale, and a signed dot product would paint half the surfaces of an ordinary IFC model black. Colour comes from `MeshData.color` (the apparent rendering colour, what viewers display), not `shadingColor`.
  - Translucent meshes (`color[3] < 0.999`) are composited in a second pass that tests against the opaque depth buffer without writing it, so glass in front of a wall blends over it and glass behind it is dropped. Translucent over translucent composites in mesh iteration order rather than back to front; that approximation is documented at the module and is closer to the viewport than either treating glass as opaque or dropping it.
  - `fitRasterPixels(widthMm, heightMm, dpi, maxPixels, maxDimensionPx)` sizes the grid, with `DEFAULT_SHADING_DPI` (150), `MAX_SHADING_PIXELS` (2^24) and `MAX_SHADING_DIMENSION_PX` (16384). Over-cap requests scale both sides by the same factor and report the `effectiveDpi` actually achieved, so a large sheet gets blurrier and never mis-scaled.
  
  The vertex fetch, projected-extent walk and barycentric test are now shared with the existing hidden-line depth raster through an internal `raster-core` module rather than duplicated. The hidden-line raster keeps its own per-pixel loop and its `width - 1` (centre-to-centre) mapping, which is correct for sampling a depth buffer and wrong for an image rectangle; its existing tests pass unchanged.

### Patch Changes

- [#2695](https://github.com/LTplus-AG/ifc-lite/pull/2695) [`b8fb71e`](https://github.com/LTplus-AG/ifc-lite/commit/b8fb71e5c19ddf405563664f29e8a6ec22f36b63) Thanks [@louistrue](https://github.com/louistrue)! - Orient mesh normals by signed volume before silhouette extraction, so an inward-wound solid no longer loses its projected line work ([#2682](https://github.com/LTplus-AG/ifc-lite/issues/2682)). The silhouette test is winding-sensitive: on an inward-wound mesh it picked the far side of the solid, which the projection band then dropped, producing a blank drawing with no error. A mesh and its reversed twin now yield identical line work.

## 2.0.0

### Major Changes

- [#2644](https://github.com/LTplus-AG/ifc-lite/pull/2644) [`7cb7394`](https://github.com/LTplus-AG/ifc-lite/commit/7cb73940e0c23cd6b93c4483bfddb7b45cbb363a) Thanks [@louistrue](https://github.com/louistrue)! - Hidden-line removal now actually occludes (issue [#2639](https://github.com/LTplus-AG/ifc-lite/issues/2639)). The occluder depth buffer previously rasterized the cut-away half-space, and projection lines carried depth 0 or a negative flip-adjusted depth, so classification degenerated to "everything visible" - or, when no occluder vertex fell in the window and no bounds were passed, to "everything hidden" via NaN buffer indexing. The classifier now rasterizes the kept half of the section, and both the buffer and line depths carry the VIEW DEPTH convention: the negated flip-adjusted signed depth, 0 at the cut plane, increasing into the kept half, smaller means nearer the viewer.

  Breaking changes:

  - `HiddenLineClassifier.buildDepthBuffer(meshes, axis, position, maxDepth, flipped, bounds?)` is now `buildDepthBuffer(meshes, plane, occluderDepth, bounds?)`, taking the full `SectionPlaneConfig`. It honours `plane.customPlane`, so custom (face-picked) planes classify in their own basis instead of silently falling back to the stale cardinal fields.
  - `GeneratorOptions.outlineProvider` is bypassed when `plane.customPlane` is set: the provider contract is cardinal-only (it receives just axis/flipped and returns contours and axis extents in cardinal projection space), so its output cannot be classified against the custom-basis depth raster. On custom planes the generator now uses the plane-aware silhouette path for those meshes instead; on cardinal planes the provider is used exactly as before.
  - `DrawingLine.depth` semantics change to view depth at the line's start point. A new optional `DrawingLine.depthEnd` carries the view depth at the end point; the classifier interpolates between the two along the line.
  - Drawings will show more dashed/hidden projection lines than before, because the previous output never hid correctly occluded geometry.
  - Line samples falling outside the depth raster's 2D bounds now classify VISIBLE instead of clamping onto the nearest border pixel. Outside the raster there is no occluder information, so visible is the only safe default; the old clamping could wrongly hide a line far from any occluder when `buildDepthBuffer` was called without a `bounds` argument and the self-computed bounds (in-window vertices only) collapsed to a sliver of a straddling occluder.
  - `mergeDrawingLines` now derives each merged line's `depth`/`depthEnd` from the source segment endpoints that became the merged endpoints (swapping them when a source segment runs against the merge direction), instead of copying the first source line's pair onto the whole merged run - a copy that was only lossless while every projection line carried depth 0.
  - `applyVisibility` re-derives `depth`/`depthEnd` for every partial-visibility split segment by lerping the parent line's pair at the split points, so each emitted segment's endpoint depths describe its OWN endpoints. Previously a split carried the parent's original pair unchanged, and merging such a split with a neighbour could report a depth describing a point the segment no longer touches.
  - `VisibilitySegment` gains required `tStart`/`tEnd` fields: the affine parameters (0..1) of the segment's endpoints along the parent line, the same parameterisation the classifier sampled visibility with.
  - The classifier samples a line's final point exactly (a t = 1 lerp can overshoot the endpoint by one ulp on sign-straddling coordinates and fall outside the raster) and opens a visibility transition at the final sample, so `overallVisibility` and the emitted segments always agree; a genuine visibility flip within the last inter-sample gap now yields a final half-sample split segment instead of being silently dropped.

### Patch Changes

- [#2622](https://github.com/LTplus-AG/ifc-lite/pull/2622) [`a351839`](https://github.com/LTplus-AG/ifc-lite/commit/a35183910da35bd44dd38c5ed50d49d5f73b9f4a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Scale two fixed-epsilon section-cut tolerances to the element's own coordinate magnitude, so large single elements (long alignments, bridge decks, big roofs) stop producing wrong cut geometry.

  **Plane-side classification (`section-cutter.ts`).** `EPSILON = 1e-7` (in `math.ts`) classified a triangle vertex's signed distance to the cut plane as "on the plane" only within `±1e-7`. For an arbitrary (non-axis-aligned) cut plane, that distance is a dot product summing three float32-quantized coordinates, so even a vertex whose true distance is exactly 0 carries rounding noise proportional to its own coordinate magnitude — around `1e-6` already at ordinary building scale (a 1m element), an order of magnitude above `1e-7`. When that pushed a genuinely coplanar face's vertices out of the epsilon band, the "on-plane, skip" branch was bypassed and the general edge/plane lerp ran on two noise-sized values instead: `t = d0/(d0-d1)` divided one near-zero noise term by another, producing a wildly extrapolated point — metres away, not a tiny nudge — instead of correctly emitting nothing for a face lying on the cut plane. Reproduced with a flat quad placed exactly on a tilted custom plane: segments with endpoints thousands of units from the actual geometry, already at a 1m element, worse at scale. Fixed by computing a per-triangle epsilon, `max(EPSILON, maxVertexCoordinate · 2⁻²²)`, and threading it through the plane classification and edge/plane intersection instead of the fixed constant.

  **Vertex-weld tolerance (`polygon-builder.ts`).** The default 0.0001 (0.1mm) tolerance for welding ring-closing vertices doesn't scale with the cut segments' coordinate magnitude. Two independently-tessellated triangles or material-layer sub-meshes that happen to author the "same" physical boundary point twice — a common source of near-duplicate vertices in mesh output — differ by up to one float32 ULP, which exceeds 0.1mm once a single element's own extent passes roughly 840m (RTC per-element origins mean this is the element's own size, not distance from the model origin). Below that, the weld tolerance already covers the noise. Reproduced: a square entity with its one corner authored twice, offset by a single float32 ULP, welds correctly at 400m but leaves a spurious 5th vertex (an extra near-duplicate corner) at 500km with the fixed tolerance; scaling the tolerance with the entity's own segment-coordinate magnitude (`max(0.0001, extent · 2⁻²²)`, applied per entity so one large element can't loosen welding for smaller ones sharing the same drawing) restores the correct 4-vertex square.

  Near-origin output is unaffected in both cases — the new terms only exceed the existing constants once an element's own coordinate magnitude passes roughly 400–800m, so ordinary elements are bit-identical to before.

  **Measured on the element's own local frame, not its position in the model.** Both terms above are sized from a per-mesh vertex coordinate magnitude, and that magnitude must come from the `Float32Array` values as authored (the mesh's own local frame), _before_ the per-mesh RTC `origin` translation is applied — that translation happens in double precision and never reintroduces quantization noise, so it must not feed the tolerance. The first version of this fix got that backwards: `section-cutter.ts` computed its epsilon from the world-lifted vertex (`local + origin`), and `polygon-builder.ts`'s `withScaleAwareTolerance` sized itself off `p0_2d`/`p1_2d`, which are also world-frame (the cutter never subtracts the origin back out before projecting to 2D). Either one scales the tolerance to an element's _distance from the model origin_ instead of its own extent — the opposite failure from the one this changeset otherwise fixes, and far coarser: a small (2m) element sitting at an RTC origin of ~500,000 got a plane-classification epsilon around 0.119 instead of ~5e-4, misclassifying genuine close plane crossings as coplanar, and a weld tolerance wide enough to fuse genuinely distinct nearby vertices. Fixed by deriving both from the local (pre-origin) coordinate magnitude: `section-cutter.ts` computes it directly from `positions` before `origin` is added, and attaches it to each emitted `CutSegment` as `localMaxCoord` so `polygon-builder.ts` can use it too (falling back to the segment's own 2D magnitude only for segments not produced by `SectionCutter`, e.g. hand-built fixtures with no origin to begin with).

  Found while investigating two tolerance-sizing candidates flagged by an f32-precision audit but left undemonstrated in [#2621](https://github.com/LTplus-AG/ifc-lite/issues/2621) (which fixed an unrelated missing-origin-lift bug in `edge-extractor.ts`); both are demonstrated here with reproductions that disappear only when the corresponding tolerance is widened, and persist with a naive fixed-epsilon workaround once the element is large enough — confirming the tolerance itself, not something else, was responsible.

  No breaking API surface change (constructors and public method signatures are unchanged; `CutSegment` gained one optional `localMaxCoord` field, and private helper signatures gained parameters).

- Updated dependencies [[`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34), [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec)]:
  - @ifc-lite/geometry@3.8.3

## 1.21.2

### Patch Changes

- [#2621](https://github.com/LTplus-AG/ifc-lite/pull/2621) [`118188b`](https://github.com/LTplus-AG/ifc-lite/commit/118188b22c0685f07c3537f0500b0bcb2aa4b33f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EdgeExtractor` reading mesh positions as if they were already world space. Positions are stored in the element's local frame (`world = origin + local`) on the wasm client path; `section-cutter.ts`, `storey-bands.ts`, and `gpu-section-cutter.ts` already lift by `mesh.origin`, but `edge-extractor.ts` did not, so crease/boundary/silhouette edges from an origin-shifted mesh were extracted in the wrong place and compared against the world-space section plane and bands incorrectly — landing in the wrong depth band or projecting far from the correctly-placed cut polygons. `getVertex` now lifts by `mesh.origin` when present, matching `section-cutter.ts`. Meshes with no origin (or `[0,0,0]`) are unaffected.

  Also fix `HiddenLineClassifier` (`hidden-line.ts`), which the `EdgeExtractor` change above left inconsistent: it still rasterized its occlusion depth buffer from raw local-frame positions while `drawing-generator.ts` now feeds it world-space lines from the fixed `EdgeExtractor`. With projection and "show hidden lines" both enabled and a non-zero `mesh.origin`, this silently turned hidden-line removal into a no-op. `hidden-line.ts`'s `getVertex` now lifts by `mesh.origin` too, at both the bounds-computation and rasterization call sites.

## 1.21.1

### Patch Changes

- [#2381](https://github.com/LTplus-AG/ifc-lite/pull/2381) [`3029cb2`](https://github.com/LTplus-AG/ifc-lite/commit/3029cb2813940438dd43de3cca9e6b25546dad80) Thanks [@louistrue](https://github.com/louistrue)! - Fix an infinite loop in `PolygonBuilder.classifyLoops` that hung the viewer at ~95% load (issue [#2364](https://github.com/LTplus-AG/ifc-lite/issues/2364)). The nearest-ancestor search introduced by [#2331](https://github.com/LTplus-AG/ifc-lite/issues/2331) tested containment with a single point, so two partially-overlapping loops could each "contain" the other's start vertex, making the parent pointers cyclic and the nesting-depth walk spin forever. Parents are now restricted to earlier (larger-or-equal-area) loops in the area-descending sort, which keeps the ancestor relation acyclic by construction.

- [#2331](https://github.com/LTplus-AG/ifc-lite/pull/2331) [`70c431d`](https://github.com/LTplus-AG/ifc-lite/commit/70c431d3d9a12a5217ac0c1912da18bce7548e4e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `PolygonBuilder.classifyLoops` misclassifying an island (e.g. a mullion cross-section, or a column stub) nested inside a hole as a second hole of the outer boundary, instead of a solid polygon in its own right. Previously every ring's containment was tested only against the top-level outer boundary, so anything geometrically inside it — at any nesting depth — became a hole, silently turning the island into void in the rendered section drawing. Loops are now classified by nesting depth relative to their nearest containing ancestor: even depth is a solid outer boundary, odd depth is a hole of its immediate parent.

- Updated dependencies [[`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933)]:
  - @ifc-lite/geometry@3.7.1

## 1.21.0

### Minor Changes

- [#2119](https://github.com/LTplus-AG/ifc-lite/pull/2119) [`f566a3a`](https://github.com/LTplus-AG/ifc-lite/commit/f566a3af5d92728d682a150282e37de3ece3a613) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a showstopper found in review of the scaled PDF export ([#2042](https://github.com/LTplus-AG/ifc-lite/issues/2042), reported on PR [#2119](https://github.com/LTplus-AG/ifc-lite/issues/2119)): `front` and `side` section PDF exports rendered off-page for any model at ordinary (asymmetric-about-zero) world coordinates. The page layout was derived from the drawing's un-flipped bounds while points were drawn flipped, which only produced a correctly-positioned page when the bounds happened to be symmetric about zero — the uncommon case. `computePdfScaleLayout`'s offsets must now be derived from the bounds as they are actually drawn; the new `flipBounds2D` helper (and `@ifc-lite/viewer`'s `computePdfSectionLayout`/`makeSectionMapPoint`) keep the two in sync. Also: the PDF export filename no longer rounds the scale factor with `Math.round` (v1 has no title block, so the filename is the sole record of a sheet's scale — a 1:99.5 export used to be filed as `…-1-100`); it now reuses the same rounding rule as the SVG title block's scale label (`formatScaleFactorLabel`, extracted from PR [#2131](https://github.com/LTplus-AG/ifc-lite/issues/2131)). `computePdfScaleLayout` now also validates its derived OUTPUTS (page size, offsets), not just its inputs, since finite inputs can still multiply/divide out to a non-finite page size that would otherwise reach jsPDF. The async PDF-construction/download path now shows an alert on failure (e.g. a failed `jspdf` chunk load) instead of surfacing only as an unhandled promise rejection. The PDF export's cut-line skip is now scoped to entities actually covered by a cut-polygon outline — cut-category `drawing.lines` are still drawn when the polygon reconstruction failed to close a loop for that entity, instead of being silently dropped.

- [#2119](https://github.com/LTplus-AG/ifc-lite/pull/2119) [`f566a3a`](https://github.com/LTplus-AG/ifc-lite/commit/f566a3af5d92728d682a150282e37de3ece3a613) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `computePdfScaleLayout`, `worldPointToPdfMm`, and `worldLengthToPdfMm`: pure scale/extent arithmetic for exporting a section drawing to a dimensionally accurate ("to scale") PDF page ([#2042](https://github.com/LTplus-AG/ifc-lite/issues/2042)). The page is sized to the drawing extent at the exact chosen scale plus a margin, rather than fit into a fixed named paper size, so a selected scale (e.g. 1:100) is never silently re-scaled to make the drawing fit — unlike the existing sheet-fit transform in `sheet/sheet-types.ts`, which is correct for an on-screen preview but not for a document someone measures from.

### Patch Changes

- [#2131](https://github.com/LTplus-AG/ifc-lite/pull/2131) [`ae2debf`](https://github.com/LTplus-AG/ifc-lite/commit/ae2debf665fdbe25afd9e16411bd2347dcd4f39d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make `SVGExportOptions.padding` (documented as "Padding around drawing in mm") actually affect `SVGExporter.export()` / `.exportPolygons()` output. Since the exporter's original commit, `computeTransform` derived `availableWidth`/`availableHeight` from `padding` and never used them anywhere — the option was a silent no-op regardless of value.

  **Behaviour change:** `padding` is now a minimum-margin guarantee. `computeTransform` keeps the caller's exact requested `scale` when the drawing already leaves at least `padding` mm of margin on the chosen paper (the common case, and unchanged from before). When it would leave less than that — or the drawing overflows the paper outright — the effective scale is shrunk (never enlarged) just enough to respect the margin; centring is otherwise unaffected, since padding is applied uniformly on all sides.

  `padding` defaults to `20` (mm) in both `export()` and `exportPolygons()`, so **this can change output for callers who never pass `padding` explicitly** — not just callers who pass a non-zero value — whenever their drawing, at its requested scale, is closer than 20mm to the paper edge. `padding: 0` is unaffected except in the pre-existing edge case where a drawing already overflows the paper at the requested scale with no padding at all (previously silently overflowed the page; now clamped to fit).

  **Review follow-ups (both are cases where "padding is a minimum-margin guarantee" was not actually a contract):**

  - **The title block's "Scale:" label could lie.** `computeTransform` clamps the effective scale to honour the margin, but `createTitleBlock` printed the caller's _requested_ `scale.name` unconditionally — a sheet clamped from 1:100 to, say, ~1:973 still read "Scale: 1:100". That is a confidently wrong document: scaling a dimension off the printout is the entire reason a scale label exists, and it would be silently wrong by the clamp ratio. The label is now derived from the _effective_ scale whenever the drawing was clamped (rounded to 2 decimal places, trailing zeros stripped, e.g. `1:127.3`), and continues to print the exact requested name unchanged — no floating-point re-derivation — on the common, unclamped path.
  - **An impossible `padding` (`padding * 2 >= paperSize.width` or `.height`) used to disable the clamp entirely** on the affected axis, silently falling back to rendering at the full requested scale with no margin honoured at all — the same "no padding at all" failure this changeset otherwise removes, just reached from the opposite direction. `padding` is now clamped to the largest value the paper's shorter dimension can still hold (leaving a minimum 1mm sliver of drawable area) and a `console.warn` is emitted; the export keeps working rather than throwing, since this is a published package and a large-`padding` caller should not have their existing integration start throwing on upgrade.

- Updated dependencies [[`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e), [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733), [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9)]:
  - @ifc-lite/geometry@3.7.0

## 1.20.0

### Minor Changes

- [#1871](https://github.com/LTplus-AG/ifc-lite/pull/1871) [`0f15d56`](https://github.com/LTplus-AG/ifc-lite/commit/0f15d5629c532a9ae6b8d79586e6b16613000498) Thanks [@louistrue](https://github.com/louistrue)! - Add a DXF exporter (`DXFExporter` / `exportToDXF`) alongside the existing SVG exporter. The underlying ASCII DXF R12 writer stays package-internal; only the exporter facade (and its `DXFExportOptions` / `DXFUnderlayOptions` types) is public API.

  `exportToDXF` mirrors `exportToSVG`'s `Drawing2D` + reference-underlay input contract (same polylines/edges, hatch-boundary polygons, text/annotations, and per-style layers) and writes ASCII DXF R12 (`$ACADVER` = `AC1009`): HEADER, TABLES (LTYPE, STYLE, LAYER), ENTITIES (classic POLYLINE/VERTEX/SEQEND, LINE, TEXT). Layer names follow the strict R12 symbol rules (31 characters, `A-Z a-z 0-9 $ - _`), with numeric-suffix disambiguation when distinct source names collide after sanitizing. R12 is deliberate — entity handles and subclass markers are mandatory from R13 on and this writer emits neither, so declaring a later version would produce an invalid hybrid file that strict readers (AutoCAD, ODA/Teigha-based tools) reject or force-repair. R12 has no `$INSUNITS`; the unit (always metres) and, when known, the target CRS are stated in a leading `999` comment instead. Hatched cut polygons are represented as closed POLYLINE boundaries on a dedicated layer rather than a HATCH entity. An optional `coordinateTransform` lets a caller re-derive world/map coordinates before points reach the writer (used by the viewer's "Download DXF" section-panel export, issue [#1861](https://github.com/LTplus-AG/ifc-lite/issues/1861), to georeference plan sections).

- [#1874](https://github.com/LTplus-AG/ifc-lite/pull/1874) [`ae0498a`](https://github.com/LTplus-AG/ifc-lite/commit/ae0498a23d61dd63baede3df86cd2f9ec74b1203) Thanks [@louistrue](https://github.com/louistrue)! - Export `projectTo2DBasis` from the package root.

  It already existed in `math.ts` and is used internally by `section-cutter.ts`
  for face-picked custom-plane sections, but was never re-exported. The new
  point-cloud "scan" layer on the 2D section view (issue [#1805](https://github.com/LTplus-AG/ifc-lite/issues/1805)) needs it as a
  consumer outside the package, to project retained scan points into the same
  drawing-space coordinates the section cutter produces for custom (non-cardinal)
  cut planes.

### Patch Changes

- Updated dependencies [[`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/geometry@3.5.0

## 1.19.0

### Minor Changes

- [#1794](https://github.com/LTplus-AG/ifc-lite/pull/1794) [`631c3a0`](https://github.com/LTplus-AG/ifc-lite/commit/631c3a0813e722fa65ff052108c2cea3ac905801) Thanks [@louistrue](https://github.com/louistrue)! - Add DXF import as a 2D reference underlay ([#1782](https://github.com/LTplus-AG/ifc-lite/issues/1782)): `importDxf` parses ASCII DXF (LINE, LWPOLYLINE/POLYLINE with bulges, CIRCLE, ARC, ELLIPSE, SPLINE, SOLID/TRACE, HATCH, TEXT/MTEXT, DIMENSION blocks, INSERT/BLOCK with nested transforms) into world-plan geometry (metres, +Y = north) with per-layer visibility, ACI/true-colour and lineweight resolution, $INSUNITS scaling, and a unitless-file millimetre heuristic. `SVGExporter` gains an `underlays` option to composite DXF reference layers beneath exported drawings, and `applyDxfPlacement` positions underlays (offset/rotation/scale) in drawing space.

### Patch Changes

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`90522d2`](https://github.com/LTplus-AG/ifc-lite/commit/90522d218d5a9c4df0760349b5bfc60916a23f8f), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`502bdbf`](https://github.com/LTplus-AG/ifc-lite/commit/502bdbf5c4c4c86999f4e662b71ee5b0b16307ae)]:
  - @ifc-lite/geometry@3.3.0

## 1.18.6

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/geometry@3.1.4

## 1.18.5

### Patch Changes

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/geometry@3.0.0

## 1.18.4

### Patch Changes

- [#1311](https://github.com/LTplus-AG/ifc-lite/pull/1311) [`207a4fb`](https://github.com/LTplus-AG/ifc-lite/commit/207a4fba4b86b2db67e8784b4d7b05a52cd86960) Thanks [@louistrue](https://github.com/louistrue)! - Reconstruct per-layer section fills from open (cap-free) material-layer bands. The geometry slicer no longer caps the layer interface planes — capping doubled each shared interface into a coincident, non-watertight "ghost face" sheet and ~tripled the triangle count on layered walls. With the interfaces left open, the 2D section's polygon builder is now bidirectional (each open band closes at the interface chord) and, for 3+ layer walls, stitches the disconnected end strips of an interior layer (which has no wall face) back into a closed fill at the interface chords — so every layer keeps its section fill.

  Harden that reconstruction on OPENING-cut walls so the 3D section cap covers every layer (no more wall-reads-hollow in section view). An opening splits each layer into disconnected solid chunks; the old greedy nearest-endpoint stitch hopped an interior layer's strip to the strip ACROSS the opening, emitting one self-overlapping polygon that bridged the void and failed to fill. Closure now runs along the interface lines (the principal/length axis of the band, so it is robust to rotated walls): endpoints are paired CONSECUTIVELY along each interface line, which closes each solid chunk and leaves the opening between chunks empty. Ambiguous layouts fall back to the previous stitch, so no case is made worse.

  Add an opaque base-cap backstop so a 3D section cut can NEVER read see-through, even on a wall the per-layer reconstruction cannot resolve. For each multi-material entity the builder also emits its full closed cross-section (the watertight union of the bands always closes, so this needs no interface stitching), carried in a new `Drawing2D.layerBaseCutPolygons` that ONLY the 3D section overlay consumes (the flat 2D drawing, SVG export, and measure/snap paths are untouched). The overlay draws this opaque base first and the per-layer colours over it, so the colours show where they reconstruct and solid cut material shows everywhere else.

  Fix multilayer walls reading HOLLOW in normal (uncut) 3D, not just in section. The renderer backface-culled material-layer slices on the assumption their winding was reliably outward — correct for the OLD closed per-layer slabs (the cull hid their coincident interface caps). Since the slabs became open bands whose union is the wall's watertight outer skin (no caps), and IFC winding is not reliably outward, culling dropped inward-wound faces and punched holes, so the wall looked like a thin see-through shell. Layer slices now render DOUBLE-SIDED like all other IFC geometry: every face of the watertight skin draws, so the wall reads solid. With no coincident caps left there is nothing to z-fight, so the cull that motivated the special pipeline is removed (the `GEOM_CLASS_LAYER_SLICE` tag stays — it now only marks per-layer section fills).

## 1.18.3

### Patch Changes

- [#1160](https://github.com/LTplus-AG/ifc-lite/pull/1160) [`631511e`](https://github.com/LTplus-AG/ifc-lite/commit/631511eedb135ea8bfc7caf640edea8862b86a59) Thanks [@louistrue](https://github.com/louistrue)! - Restore per-layer slicing of single-solid walls/slabs with an `IfcMaterialLayerSetUsage`. Slicing turns one solid into one coloured sub-mesh per material layer (geometry_id = the layer's `IfcMaterial`) so the build-up is visible in 3D. The "Merge Multilayer Walls" toggle now does what its label promises for these walls too — "render walls as one solid": with the toggle on, the layer index is not attached, so each wall stays a single swept solid instead of slicing into layers (off, the default, shows the layered build-up).

  The slicing kernel stayed intact, but [#874](https://github.com/LTplus-AG/ifc-lite/issues/874) (mesh-production unification) dropped the `set_material_layer_index` wiring from every pipeline, so the router's index was always `None` and `try_layered_sub_meshes` never fired — layered walls silently rendered as a plain single solid in the browser, native, and server paths. Re-wire it: build the `MaterialLayerIndex` once per load (cached on the IfcAPI for the streaming path, with a cheap substring bail-out so files with no layer set pay nothing) and attach it to every batch router. This also restores the "Merge Multilayer Walls" toggle for models whose sliceable walls carry their geometry as `IfcBuildingElementPart`s — the merged parent now actually draws its sliced solid instead of leaving a gap.

  2D section now shows the layers too. The section cutter carries each sub-mesh's colour onto its cut segments (CPU and GPU paths), and the polygon builder splits one entity's cut into a polygon per material colour — single-material elements still produce one colourless polygon, so their existing per-`ifcType` / per-entity fill is unchanged. When the viewer shows IFC materials, each sliced layer fills with its own `IfcMaterial` colour instead of one colour for the whole wall, and the layer divisions are drawn as outlines — matching the 3D build-up.

  Two follow-on robustness fixes:

  - **3D layer glitch (z-fighting).** Adjacent layer slabs share the parent wall's `expressId`, so the renderer's per-entity depth nudge (keyed on `entityId`) gave their coincident interior interface caps the SAME depth — under `cullMode: 'none'` + MSAA that z-fought into a flickering comb that read as "see inside / not solid". The shader now folds the per-draw `baseColor` into the depth-nudge hash; batches are keyed by colour, so abutting layers (distinct colours) land on distinct depths. Constant per draw, so flat faces stay flat and curved surfaces are unaffected.

  - **Cap watertightness on irregular profiles.** A layer slab's innermost cut is built by two successive plane clips; on a non-convex `IfcArbitraryClosedProfileDef` the two passes deposit geometrically-coincident section vertices that differ by ~1 ULP. `cap_half_space_clip` welded by exact f32 bits, so those twins stayed separate, the boundary chain dead-ended and a cap sub-loop was silently dropped — leaving open edges (a hole you could see through and a section with no fill there). The cap now welds on a spatial grid tied to its on-plane tolerance, collapsing the twins so the loop closes. Single-plane callers (opening cuts) have no such twins and are unaffected.

  - **3D section cut read hollow.** The live 3D section cap (`Section2DOverlayRenderer`) filled each cut polygon with a naive convex fan over the outer ring only, ignoring holes — a long-standing KNOWN LIMITATION. On the concave cross-sections that arbitrary IFC profiles (and material-layer slabs) cut into, the fan inverts and leaves the cut face uncovered, so a sectioned wall read as a hollow shell. The fill now uses the renderer's existing hole-aware ear-clipping (the same one the annotation-fill path uses), so the cut face is solid. The cap also now honours a per-polygon colour: a material-layer wall fills each layer of its 3D section cut with that layer's `IfcMaterial` colour (matching the 3D solids and the 2D section), while single-material cuts keep the uniform cap style + hatch unchanged via a sentinel.

  - **Solid layered 3D walls via backface culling.** Rendering a material-layer wall as N thin coincident-faced layer solids made it shimmer / read as a hollow shell — adjacent layers' interface caps z-fight under the viewer's double-sided rendering (culling is globally off because general IFC winding is unreliable), and same-material adjacent layers can't be depth-separated. The layer slices DO have reliable outward winding, though, so they're now tagged `geometryClass` 3 and the renderer draws that class with a dedicated **backface-culling** pipeline: the build-up stays visible on the wall's faces and edges, but the interior coincident caps never rasterise, so the wall reads as a clean solid (and a section cut through it shows the interior material surface rather than a hollow shell). The 2D/section cut consumes the same class — it never culls — for its per-layer fills. Cache `FORMAT_VERSION` → 9 so stale caches re-mesh with the class-3 slices.

- Updated dependencies [[`631511e`](https://github.com/LTplus-AG/ifc-lite/commit/631511eedb135ea8bfc7caf640edea8862b86a59)]:
  - @ifc-lite/geometry@2.7.6

## 1.18.2

### Patch Changes

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Per-element local frame: eliminate f32 "fan" corruption on building-scale and georeferenced models.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (a model whose extent reaches ~200 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there, so vertices closer than one ULP collapse to the same value and the triangles joining them fan out as long needles across the model. Lowering the global RTC threshold is the wrong lever (it is reserved for >10 km federation re-basing), and a single global recentre still leaves the model genuinely spanning ~200 m.

  Each element's vertices are now stored RELATIVE to a per-element `MeshData.origin` (the f64 AABB centre, snapped to the kernel reconcile grid `1/65536 m`), so the f32 coordinates stay element-small and collapse-free at any building or georef scale; the world position is `origin + position`. The renderer reconstructs world space with a per-batch model-matrix translate around a single shared scene origin (so abutting elements in different colour batches stay bit-coincident with no seam z-fighting), and the selection-highlight / GPU-picker buffers replicate the batch's exact f32 path so highlights are bit-coincident with no depth bias. The local frame is ON for the wasm (viewer) path and opt-in for native/server, so determinism snapshots and server output stay absolute-coordinate byte-identical.

  Every world-space consumer of element geometry now folds `origin` (`world = origin + position`): camera/scene bounds, the CPU raycast + BVH narrow phase, snap detection, the section cutters (CPU + GPU), the BIM↔scan deviation BVH, the spatial index, clash (world-frame triangles fed to both the TS and Rust kernels), the glTF / IFC5 / Parquet exporters, the Cesium GLB overlay, the construction-projection outline + storey-band derivation, and the federation alignment / mesh-duplicate paths. `MeshData.origin` is serialized in the geometry cache (format version 6, which auto-heals stale entries). Position differences (normals, edge vectors, areas) are origin-invariant and unchanged.

  This composes with the sub-grid sliver hygiene pass: the local frame removes the f32-storage fans, and `Mesh::clean_degenerate` removes the sub-grid slivers the finer-grained CSG host emits.

- Updated dependencies [[`d2086aa`](https://github.com/LTplus-AG/ifc-lite/commit/d2086aa0c5ab5e4d4f98cb25498f58a88c24443c), [`4af01aa`](https://github.com/LTplus-AG/ifc-lite/commit/4af01aabe1c669864c3c3d1757789d7de81beaec), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`977b41d`](https://github.com/LTplus-AG/ifc-lite/commit/977b41db04a83d912f85cc9167cd564ffcb0aafb), [`e42b703`](https://github.com/LTplus-AG/ifc-lite/commit/e42b70324a9d5caab23257d52e96df0198d8caa9), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb)]:
  - @ifc-lite/geometry@2.7.0

## 1.18.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/geometry@2.4.1

## 1.18.0

### Minor Changes

- [#1001](https://github.com/LTplus-AG/ifc-lite/pull/1001) [`8862e79`](https://github.com/LTplus-AG/ifc-lite/commit/8862e790491f334ab3aeb36fca8b9ee5bb69e832) Thanks [@louistrue](https://github.com/louistrue)! - Scope construction projection to the current floor and exclude openings ([#979](https://github.com/LTplus-AG/ifc-lite/issues/979) follow-up).

  - **Current-floor scoping.** On a plan cut of a multi-storey model the projection
    bands now clamp to the storey the cut sits in, instead of projecting the whole
    model height — so a roof two levels up no longer draws on the ground-floor plan.
    New `@ifc-lite/drawing-2d` exports back this: `currentFloorBands` (pure band
    math) and `storeyFloorsFromMeshes` (per-storey floor levels from mesh-Y in the
    render frame, plus the `StoreyFloorMesh` type). The caller derives band depths
    from these; storey-less / single-storey / federated models fall back to the
    full-extent bands unchanged.
  - **Opening exclusion.** `IfcOpeningElement` and the rest of the
    `IfcFeatureElement` family no longer participate in projection.
    `Drawing2DGenerator.generate` filters them from BOTH the profile and the
    mesh-silhouette paths via the new `isFeatureElementType` helper, and the Rust
    `extract_profiles` (`@ifc-lite/wasm`) skips `is_subtype_of(IfcFeatureElement)`
    at the source so opening void cross-sections never become projection profiles.

## 1.17.0

### Minor Changes

- [#989](https://github.com/LTplus-AG/ifc-lite/pull/989) [`1effb90`](https://github.com/LTplus-AG/ifc-lite/commit/1effb900edd0a70db75f90839a4cc9f8fecb8d5e) Thanks [@louistrue](https://github.com/louistrue)! - Construction projection for 2D floor plans ([#979](https://github.com/LTplus-AG/ifc-lite/issues/979)). Project geometry beyond the
  section cut as architectural reference lines — thin solid for the visible floor
  side, dashed for overhead elements (beams, roofs, eaves).

  New public API:

  - `SectionConfig.projectionBelowDepth` / `projectionAboveDepth` — band depths
    for the visible/overhead split (default to `projectionDepth`).
  - `GeneratorOptions.outlineProvider` — inject a winding-robust footprint outline
    (the Rust `meshOutline2d` binding) for non-extruded geometry; falls back to
    the mesh silhouette when absent.
  - `projection-bands` exports: `classifyDepthRange`, `classifySegmentBand`,
    `signedDepth`, `bandVisibility`, `projectPointForPlane`,
    `getViewDirectionForPlane`, `outlineToProjectionLines`, and the
    `ProjectionBand` / `ProjectionBandDepths` / `MeshOutline2D` types.

  `Drawing2DGenerator.generate`'s projection stage now sources lines from
  profile boundaries + mesh silhouettes (replacing the noisy crease-edge path)
  and classifies them into the below/above bands.

### Patch Changes

- Updated dependencies [[`b6f352f`](https://github.com/LTplus-AG/ifc-lite/commit/b6f352f75e1431cf926eca0dcb3344aead140c2f)]:
  - @ifc-lite/geometry@2.4.0

## 1.16.2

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

- Updated dependencies [[`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0)]:
  - @ifc-lite/geometry@2.3.0

## 1.16.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/geometry@2.0.0

## 1.16.0

### Minor Changes

- [#650](https://github.com/louistrue/ifc-lite/pull/650) [`2ff772d`](https://github.com/louistrue/ifc-lite/commit/2ff772d0174f8cd6657f7e4090e15bc7744e8158) Thanks [@louistrue](https://github.com/louistrue)! - Arbitrary-normal section planes with face-pick (Bonsai-style) and a
  properly-rendered cap on tilted planes (#243). Click any face in the
  section tool's "Pick" mode to cut through it; the kept half-space
  defaults to the side facing the camera. The cardinal "Down / Front /
  Side" presets are unchanged.

  Renderer:

  - New `planeBasis(normal)` + `nearestCardinalAxis(normal)` exports
    derive a deterministic in-plane basis used by both the cap renderer
    and the 2D cutter — without a single shared derivation the cap hatch
    rotated when state was reconstructed.
  - `SectionPlaneRenderOptions` and `SectionPlane` gain optional
    `normal` + `distance` fields. When set, the shader clips on that
    plane verbatim (no axis mapping, no building-rotation, no
    position-percentage math) and the gizmo renders as a violet quad
    oriented from `planeBasis(normal)`.
  - `Section2DOverlayRenderer.uploadDrawing` accepts an optional
    `customPlane = { origin, tangent, bitangent }`. When supplied it
    replaces the cardinal-axis 2D→3D coordinate swap with
    `origin + tangent·x + bitangent·y`, so the cap silhouette lands
    exactly on the tilted plane (the bug PR #581 hid by suppressing the
    cap entirely for non-cardinal planes).

  Drawing-2d:

  - `SectionPlaneConfig` gains an optional `customPlane`. `SectionCutter`
    uses it verbatim for the plane equation and projects intersections
    to 2D via `(dot(p − origin, tangent), dot(p − origin, bitangent))`,
    matching the cap renderer's lift exactly.
  - `DrawingGenerator` now rebuilds the CPU cutter on each `generate()`
    call so a switch from cardinal to custom (or between custom planes)
    takes effect immediately.

  Tests: 11 new viewer tests covering normalisation, sign-preserving
  cardinal mapping, basis orthonormality, half-space flip, slice
  clearing on cardinal preset, and degenerate-normal handling. 6 new
  renderer tests covering basis derivation across cardinal axes,
  near-axis tilts, and the +Y / −Y reference-axis boundary.

## 1.15.3

### Patch Changes

- [#561](https://github.com/louistrue/ifc-lite/pull/561) [`8f4df0e`](https://github.com/louistrue/ifc-lite/commit/8f4df0e50e22419353829114b5af80cfd5d45805) Thanks [@louistrue](https://github.com/louistrue)! - 3D section cap with screen-space hatches, driven by exact cut polygons.

  ### `@ifc-lite/renderer`

  - **3D cut surface (cap) rendering.** `Section2DOverlayRenderer` gained
    a fill pipeline that paints the user's cap style on top of the exact
    polygons `SectionCutter` produces from triangle-plane intersection.
    Eight built-in screen-space hatch patterns are supplied via the new
    `section-cap-style.ts` module: `solid`, `diagonal`, `crossHatch`,
    `horizontal`, `vertical`, `concrete` (clean dot grid, ISO 128-50),
    `brick`, `insulation`. Pattern ids match the numeric branches in the
    fill fragment shader and are pinned by unit tests so changes can't
    drift silently. New `Section2DOverlayCapStyle` shape carries fill,
    stroke, pattern id, spacing/angle/width, and a secondary cross-hatch
    angle.
  - **Outline + fill toggle independently.** `Section2DOverlayOptions`
    has new `showFills` and `showOutlines` booleans, both honoured by
    `Section2DOverlayRenderer.draw()`, so callers can hide the cut hatch
    without losing the line drawing or vice versa.
  - **Cap respects model depth.** Both fill and outline pipelines test
    with `depthCompare: 'greater-equal'` (reverse-Z) and don't write
    depth, so when the camera looks through closer model geometry the
    cap is occluded naturally. Cap polygons live exactly on the plane,
    so equal-depth ties tie cleanly with greater-equal.
  - **Cap fill landed exactly on the plane.** Removed the old 0.3 m
    vertical bias that made the hatch visibly drift off the slider
    position; the fill now sits on the cut surface itself.
  - **Depth format unified at `depth24plus-stencil8`.** Main, instanced,
    section-plane preview, and 2D overlay pipelines all declare the same
    depth/stencil format and route through `PIPELINE_CONSTANTS.DEPTH_FORMAT`
    so the literal lives in exactly one place. All in-pass pipelines also
    declare both colour attachments (main colour + objectId, the latter
    with `writeMask: 0`) so WebGPU validation passes regardless of which
    shaders render inside the section render pass.
  - **`flipped` flag plumbed end-to-end.** Main and instanced fragment
    shaders pack `enabled` (bit 0) + `flipped` (bit 1) into one flag slot
    and negate the keep side when flipped — slider position stays where
    it is, only the kept half swaps.
  - **`SectionCapStyle`, `HatchPatternId`, `DEFAULT_CAP_STYLE`, and
    `HATCH_PATTERN_IDS` exported from the package** as the canonical
    styling primitives consumed by the viewer store and the fill shader.
  - **Renderer log on first section enable** (`[Section] Y-up bounds
used for clip: …`) so a user can verify the slider range matches
    their geometry without opening a debugger.

  ### `@ifc-lite/drawing-2d`

  - **Plane equation no longer changes when `flipped`.** Both
    `SectionCutter` and `gpu-section-cutter` now build the plane normal
    from `getAxisNormal(axis, false)` regardless of the flipped flag.
    Previously the flipped normal was paired with an unchanged
    `planeDistance`, which described a different plane (`y = -position`
    instead of `y = position`) — the cutter then looked for intersections
    far outside the model and produced an empty 2D drawing. `flipped` is
    still honoured by `projectTo2D` so the resulting drawing mirrors
    correctly when viewed from the opposite side.

  ### `viewer`

  - **`SectionCapControls` panel.** New compact controls inside the
    expanded Section panel: independent Display toggles for _Surfaces_
    (cap fill) and _Lines_ (outline), hatch pattern dropdown, fill +
    stroke colour pickers, and Spacing / Angle / Width number inputs in
    a 3-col grid. The hatch fieldset disables itself when Surfaces are
    off so users can't tweak settings that don't apply. Every control
    has an explicit `id`/`htmlFor` association via `useId()` for
    assistive tech.
  - **Flip button reflects state.** Now toggles `variant` to `default`,
    carries `aria-pressed`, and swaps `aria-label`/`title` between
    "Flip cut direction" and "Unflip cut direction".
  - **Auto-enable on slider/axis change.** Moving the position slider or
    picking a direction now sets `enabled: true` so users no longer get
    stuck in a no-op "preview mode" wondering why nothing cuts. The
    bottom toggle relabelled "Clip on/off" instead of the old
    "Cutting/Preview" wording that read as if the cut was always live.
  - **2D panel auto-fits on Flip.** `useViewControls` now triggers
    `fitToView` on `sectionPlane.flipped` change as well as axis change,
    so flipping doesn't park the polygons off-screen and leave the
    panel blank.
  - **Cap style persists across reloads.** `showCap`, `showOutlines`,
    and the full `capStyle` (fill, stroke, pattern, spacing, angle,
    width, secondary angle) round-trip to `localStorage` under the keys
    `ifc-lite:section-cap-show`, `ifc-lite:section-outlines-show`, and
    `ifc-lite:section-cap-style`. `resetSectionPlane()` clears them so
    the default button actually resets. `resetViewerState()` (called on
    every IFC load) preserves persisted cap settings and only clears
    axis/position/enabled/flipped — so opening a new file no longer
    wipes the user's hatch and colour choices.
  - **Cap style types deduplicated.** `SectionCapHatchId` and
    `SectionCapStyle` in the viewer store are now re-exports of the
    renderer's `section-cap-style.ts`, so adding a new pattern only
    requires editing the renderer.
  - **localStorage failures are diagnosable.** Every persistence catch
    in `sectionSlice` now logs via `console.warn` instead of a bare
    `catch {}` — quota / private-mode / serialisation failures still
    fall back gracefully but show up in devtools.

## 1.15.2

### Patch Changes

- [#552](https://github.com/louistrue/ifc-lite/pull/552) [`aeb5edf`](https://github.com/louistrue/ifc-lite/commit/aeb5edf89605d103582f68866c92d69ef6cb4635) Thanks [@louistrue](https://github.com/louistrue)! - Fix `ERR_MODULE_NOT_FOUND` when the published packages are loaded by Node's native ESM resolver (SSR, serverless, Vitest Node mode, CI test runners, etc.).

  Several relative imports in the source omitted the `.js` extension. Under the old workspace `moduleResolution: "bundler"` TypeScript tolerated them and emitted the specifiers verbatim, so `dist/*.js` shipped extensionless relative imports. Bundlers (Vite/webpack/esbuild) resolved them transparently, but Node's native ESM resolver strictly requires the file extension and threw `ERR_MODULE_NOT_FOUND` — most visibly in `@ifc-lite/renderer`'s `dist/snap-detector.js` importing `./raycaster`.

  All offending relative imports have been rewritten to include explicit `.js` (or `/index.js` for directory imports), and every publishable package's TypeScript config now uses `module: "nodenext"` + `moduleResolution: "nodenext"` so the TypeScript compiler rejects extensionless relative imports at build time, preventing regressions. Every published package has been smoke-imported via `node --input-type=module` to verify the fix end-to-end.

## 1.15.1

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/geometry@1.16.2

## 1.15.0

### Minor Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Add LOD geometry generation, profile projection for 2D drawings, and streaming server integration

### Patch Changes

- Updated dependencies [[`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0)]:
  - @ifc-lite/geometry@1.16.0

## 1.14.3

### Patch Changes

- Updated dependencies [[`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/geometry@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies [[`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/geometry@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies [[`02876ac`](https://github.com/louistrue/ifc-lite/commit/02876ac97748ca9aaabfc3e5882ef9d2a37ca437)]:
  - @ifc-lite/geometry@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.7.0

## 1.4.0

### Minor Changes

- Initial release of drawing-2d and mutations packages

  - @ifc-lite/drawing-2d: 2D architectural drawing generation (section cuts, floor plans, elevations)
  - @ifc-lite/mutations: Mutation tracking and property editing for IFC models
