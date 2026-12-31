# @ifc-lite/wasm

## 20.0.0

### Major Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Keep the original file. Before exporting an older pinned `ifcx-param/1.0` occurrence, regenerate its geometry from the pinned definition, data package and original inputs using the matching evaluator (0.6.0 for this release) and the intended project profile. Never paste a digest into an old record.
  
  `readExportScene` and `readEvaluatedExportScene` report an `instanceStatus` fault for a missing or malformed bake profile digest or an invalid project profile. When the file contains the definition, they also check that the digest matches the effective profile and that the outputs include required unconditional clearances. Export adapters must skip faulted elements and all elements they host, directly or indirectly.
  
  When constructing an `IfcxParamSliceResult` with `status: 'ok'` from `@ifc-lite/wasm/ifcx-param`, include the evaluator's `bakeProfileDigest` string. Update adapters and test fixtures that construct these results. Callers that only read existing fields need no changes.

### Minor Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Use ifcx-param 0.6.0 in the CLI, viewer, MCP and geometry runtime. Batch output and evaluated drafts record the effective bake profile. Readers check stored geometry against the project profile and report missing material nodes. Regenerate older language-1.0 bakes from their original inputs before using the product exporter.

### Patch Changes

- [#14341](https://github.com/LTplus-AG/ifc-lite/pull/14341) [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16) Thanks [@louistrue](https://github.com/louistrue)! - B-spline curves and surfaces no longer depend on the scale of their knots. Knot ranges or spans shorter than 1e-10 (1e-6 for a surface) collapsed onto the origin or the start of the range; they now draw the shape the file describes. Curves with knots of ordinary size keep their points. A surface whose knot range is shorter than 1 now ends closer to its true edge, so its last row and column of points can move slightly.

- [#14341](https://github.com/LTplus-AG/ifc-lite/pull/14341) [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16) Thanks [@louistrue](https://github.com/louistrue)! - Area profiles now read `IfcBSplineCurveWithKnots` and `IfcRationalBSplineCurveWithKnots` segments of an `IfcCompositeCurve`, such as an arc a desktop authoring tool writes as a NURBS between `IfcIndexedPolyCurve` segments. Before, such a profile did not read. When its extrusion cut an `IfcCsgSolid` or `IfcBooleanResult`, the whole element got no mesh. Separately, when a boolean's second operand, or a solid inside it, fails to mesh (such as an extrusion whose profile does not read, or an `IfcCsgSolid` with an unsupported primitive root), the element is no longer dropped. The failing part is skipped and recorded as an `UnsupportedOperand` CSG failure: the first operand is kept for DIFFERENCE and UNION (INTERSECTION with nothing stays empty), and when the failure sits inside a nested cutter, as much of that cutter is skipped as it takes never to cut away more than the file does. B-spline segments under an `IfcTrimmedCurve` are still not read. A segment whose knots do not fit its degree and control points, or whose weights overflow to points that are not finite, is refused, and sampling a segment counts towards the profile's limit on curve work.
  
  Long smooth B-spline profiles can now exceed the edge segment limit. Their chords follow the curve within the selected tolerance and subdivision counts toward the profile work limit.

- [#14341](https://github.com/LTplus-AG/ifc-lite/pull/14341) [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16) Thanks [@louistrue](https://github.com/louistrue)! - B-spline edges retain interior samples on tiny knot ranges. The sampler also checks for corners and bends in short knot spans, preserving them within the edge segment budget. An edge whose sampling a knot breaks shares that budget out by parameter length, so parts of it can come out coarser than before. A span whose middle happens to lie on its chord, as on a wave, is checked at further points before it counts as straight. When too many potential corners need testing, it can fall back to uniform sampling.

- [#15972](https://github.com/LTplus-AG/ifc-lite/pull/15972) [`681c1d9`](https://github.com/LTplus-AG/ifc-lite/commit/681c1d9dfee260ef6ee95ba1d4fc217bac484ded) Thanks [@louistrue](https://github.com/louistrue)! - Keep heavily weighted control points near the edges of rational B-spline surfaces when their basis values are tiny ([#14733](https://github.com/LTplus-AG/ifc-lite/issues/14733)).

- [#15960](https://github.com/LTplus-AG/ifc-lite/pull/15960) [`bbc961c`](https://github.com/LTplus-AG/ifc-lite/commit/bbc961c9b2ae11c5c3bd26504625816a4f5dd482) Thanks [@louistrue](https://github.com/louistrue)! - Keep closed solids closed during thin-triangle cleanup when more than two triangles meet at an edge.

- [#15955](https://github.com/LTplus-AG/ifc-lite/pull/15955) [`ae521cc`](https://github.com/LTplus-AG/ifc-lite/commit/ae521cc3e6d3dccc21f8e86355d08e8a04bed4e3) Thanks [@louistrue](https://github.com/louistrue)! - Faceted B-rep convex faces now pick a non-flat fan root when vertex 0 sits on a straight edge with a near-end corner, keeping closed solids watertight across all loop starts and tilted placements ([#14343](https://github.com/LTplus-AG/ifc-lite/issues/14343)).

- [#15954](https://github.com/LTplus-AG/ifc-lite/pull/15954) [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4) Thanks [@louistrue](https://github.com/louistrue)! - Keep finish-layer recesses in turned walls 200 m or more from the origin from cutting through the wall core. World-scale single-precision rounding is now projected onto the opening penetration axis so flush recess mouths stay open without extending through the wall, while interior through-openings and perpendicular shifts preserve full cuts.

- [#15948](https://github.com/LTplus-AG/ifc-lite/pull/15948) [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa) Thanks [@louistrue](https://github.com/louistrue)! - A cut can leave a thin flap sticking out past the edge of a surface. Mesh cleanup now drops a free tip when its two sides fold back over a shorter border. This keeps the tip from extending the reported bounds.

- [#15962](https://github.com/LTplus-AG/ifc-lite/pull/15962) [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f) Thanks [@louistrue](https://github.com/louistrue)! - Restore shared corners and split mismatched edges when merging faces opens a seam along a beam recess.

- [#15966](https://github.com/LTplus-AG/ifc-lite/pull/15966) [`1d40742`](https://github.com/LTplus-AG/ifc-lite/commit/1d40742efc4a271bc77aeb7607b497ca86694b3a) Thanks [@louistrue](https://github.com/louistrue)! - A cutter whose own hole is missing no longer cuts too much. When an operand inside a nested cutter gives no solid (a reference that is not in the file, a type that cannot be meshed, an empty profile, a half-space without a readable plane or with a boundary over the 256-vertex limit), the cutter never cuts away more than the file does: a missing part of a cutter counts as nothing, a missing part of its hole as everything. Before, only the operand itself was left out: `DIFFERENCE(host, DIFFERENCE(A, missing))` cut all of A. Now it cuts nothing. A nested cutter whose first operand is not in the file no longer removes the host with it. Operands united with the incomplete part still cut: `DIFFERENCE(host, UNION(DIFFERENCE(B, missing), A))` cuts A, and a hole `INTERSECTION(missing, B)` is B, in either order. A polygonal half-space whose boundary cannot be read no longer clips the hole of a cutter by its whole plane. A cutter that such a half-space removes completely by its plane is left out and cuts nothing. A hole that comes out empty without proof that the file describes nothing there, for example because an overlap is thinner than the kernel can resolve, counts as missing too. A hole whose operands lie apart is empty, also after other cuts, and the cutter cuts whole. A loss that can change the result is recorded as a CSG failure.

- [#15958](https://github.com/LTplus-AG/ifc-lite/pull/15958) [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a) Thanks [@louistrue](https://github.com/louistrue)! - Preserve a wall's thickness when the extrusion placement brings a distant profile back near the origin. This also covers tapered extrusions and walls with openings through their whole height, and keeps a failed bounded cut at the end face from leaving a thin skin.

- [#15956](https://github.com/LTplus-AG/ifc-lite/pull/15956) [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988) Thanks [@louistrue](https://github.com/louistrue)! - Cutting an opening through a stepped bar after trimming its end at an angle now keeps the narrow step and leaves the bar closed.

## 19.2.0

### Minor Changes

- [#15665](https://github.com/LTplus-AG/ifc-lite/pull/15665) [`9d0f943`](https://github.com/LTplus-AG/ifc-lite/commit/9d0f943112a08e7f5de5af95822886ee8b5af071) Thanks [@louistrue](https://github.com/louistrue)! - Elements whose swept area is an `IfcEllipseProfileDef`, `IfcTrapeziumProfileDef`, `IfcCenterLineProfileDef` or, in IFC2X3, an `IfcCraneRailAShapeProfileDef` or `IfcCraneRailFShapeProfileDef` now get a mesh. Before, they were missing from the model. A centre line becomes a band as wide as its thickness, with square ends and mitred corners. Where it crosses itself, the overlap counts once.

- [#15534](https://github.com/LTplus-AG/ifc-lite/pull/15534) [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349) Thanks [@louistrue](https://github.com/louistrue)! - Parametric occurrences are evaluated from their whole nodes and with the data packages and supplied meshes their file embeds, so definitions that look values up in a package evaluate. ifcx-param checks the stored values first: a value of the wrong kind or one no catalog row has is reported as `failed` with its code, and the stored geometry stays.
  
  - `EvaluationRequest` has the new members `file` and `nodesJson`, and an `Evaluator` can have a `release(file)`. An evaluator that reads `definitionJson` and `valuesJson` works as before.
  - The evaluations of one file may take 120 seconds together (`fileTimeoutMs`). A missed deadline is now `pending`; `createIfcxEvaluator().evaluate` rejected before. An evaluation that needs too much memory and one past the per-file limits of ifcx-param are `pending` too.
  - With the evaluator of `@ifc-lite/param-runtime`, an occurrence is no longer evaluated when two inheritance branches supply the same key from a single ancestor: it reports `failed` with code `inheritsConflict`. The same goes for inheritance more than 8 edges deep, with code `unsupported`. Both were evaluated before, and the stored geometry stays. A value from two different ancestors still reports `invalid`, as before.
  - `@ifc-lite/wasm/ifcx-param` has the new class `IfcxParamFile`. `evaluateIfcxParamSlice` is unchanged.
  
  **For callers of `@ifc-lite/ifcx`:** code that calls an `Evaluator` itself has to pass the new members `file` and `nodesJson`.

- [#15761](https://github.com/LTplus-AG/ifc-lite/pull/15761) [`c455f64`](https://github.com/LTplus-AG/ifc-lite/commit/c455f64ee986e270fad83bc8d0326527ddc4360d) Thanks [@louistrue](https://github.com/louistrue)! - Export plans can write one body of several meshes, each in its own colour (Rust `ifc_lite_export::plan`).
  
  `Representation::Meshes` takes a list of `StyledMesh`, a mesh and an optional `SurfaceColour`. An added object, or a type its occurrences share, can now keep a window's wooden frame and clear glass apart. Each mesh becomes its own item in a single `Body` representation, and each mesh with a colour gets its own `IfcStyledItem`. In IFC2X3 one open mesh makes every item of the body a surface model, and each shell still says whether it is closed. `Representation::Mesh` writes the same bytes as before. No JavaScript API changes.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Long thin extrusions keep their end caps. A profile more than 10,000 times as long as it is wide lost both caps, so a 5 m foil of 0.4 mm was an open shell with two thirds of its volume in a millimetre file. The same foil in a metre file was complete, because the limit was compared in file units. The limit is gone, and a shape now gets the same triangles in millimetres, metres and feet. An extrusion so thin that mesh cleanup removes some of its faces (under about 0.015 mm) still loses them, now in every drawing path.
  
  In the Rust crate `ifc-lite-geometry`, the constant `math::tol::MIN_PROFILE_DIMENSION` is deprecated because nothing uses it any more. It keeps its value.

### Patch Changes

- [#15179](https://github.com/LTplus-AG/ifc-lite/pull/15179) [`8d399b4`](https://github.com/LTplus-AG/ifc-lite/commit/8d399b4ee263c9c7bb76988a591fe4dde37a0215) Thanks [@louistrue](https://github.com/louistrue)! - Advanced faces now follow the specified trims on circles, ellipses, lines and B-splines. Arcs use the file’s angle unit and keep short sweeps across zero. Lines run from `Trim1` to `Trim2` in either sense. When a bound gives both a point and a parameter, `MasterRepresentation` selects which one to use. B-splines retain bends in narrow parameter intervals and report incomplete searches for trim points.

- [#15710](https://github.com/LTplus-AG/ifc-lite/pull/15710) [`ddd8d7c`](https://github.com/LTplus-AG/ifc-lite/commit/ddd8d7c97e7b4892d0952ba89aac7bd5c1fcc337) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC 4.3.2.0 alignment station and `IfcParameterValue` handling across `IfcLinearPlacement`, `IfcSectionedSolidHorizontal`, and `AlignmentAxis::evaluate`.
  
  - **Bug-fix rationale (`patch` bump):** No public `@ifc-lite/wasm` TypeScript/WASM API signature changed (`ifc-lite.d.ts` is unchanged). `AlignmentAxisJs.evaluate` preserves its existing out-of-range error contract (admitting exact endpoints within `1e-9` relative tolerance). In WASM batch mesh exports (`processGeometryBatch*`), per-element placement and sectioned-solid refusals are caught, counted, and skipped rather than thrown out of the batch API.
  - **Sectioned-solid mesh generation:** Removed the straight-world-`+Y` fallback when no alignment exists; sections follow the authored directrix (including bare/trimmed `IfcEllipse`, and bare `IfcLine`/`IfcCircle`/`IfcEllipse` linear bases with finite direction ratios) and refuse stations outside the bounded curve domain instead of silently extrapolating.
  - **`IfcPointByDistanceExpression.DistanceAlong`:** Shared IFC 4.3.2.0 `IfcParameterValue` conversion for `IfcCircle` (plane-angle units within `[0, 2π]`, scaled by radius) and `IfcLine` (scaled by positive `Dir.Magnitude`), refusing unsupported basis curve types consistently across linear placements and sectioned solids.
  - **Stations on curved segments:** Arcs, clothoids and ellipses are sampled to chords, which are shorter than the authored curve. Each segment's authored length is now spread over its own chords, so stations near the end of an arc stay distinct and segments after an arc start at their authored stations. Positions on and after sampled curves move along the curve by at most the length the chords lose.
  - **Fixture output impact (Viadotto Acerno):** 12 intermediate diaphragms authored 0.20 m past their directrix are now refused instead of extrapolated. The chords of its three curved alignments are an estimated 0.06 to 0.22 mm shorter than the authored curves in total; product displacement was not measured.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The latest named or positional edit of an IFC attribute now wins in shared rooms, in the viewer, and in saved files. Undo restores the previous override in its original form, including an explicit clear ([#15337](https://github.com/LTplus-AG/ifc-lite/issues/15337)).
  
  Reverting an older edit in the Changes drawer preserves a newer edit to the same attribute. Properties shows scalar edits to fields that were unset in the file.

- [#15733](https://github.com/LTplus-AG/ifc-lite/pull/15733) [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633) Thanks [@louistrue](https://github.com/louistrue)! - Follow bent grid axes and circular vertical curves as they are drawn.
  
  - A product placed on an `IfcGridAxis` that bends now stands on the axis itself. It was placed on the straight line between the ends of the axis. Without a `PlacementRefDirection` it is turned along the first axis where that axis bends. If a bent axis crosses the other one more than once, which IFC does not allow, the placement is refused and counted. Straight axes are read as before.
  - An IFC4X1 `IfcAlignment2DVerSegCircularArc` is evaluated on its circle instead of a parabola of the same radius. An arc longer than its circle reaches keeps the parabola, and the sampled alignment is reported as approximate.

- [#15829](https://github.com/LTplus-AG/ifc-lite/pull/15829) [`8cb191f`](https://github.com/LTplus-AG/ifc-lite/commit/8cb191f02c8059cecb31c8b3ff73c4904a95b645) Thanks [@louistrue](https://github.com/louistrue)! - Many roofs that were missing on Berlin's detailed buildings are now drawn. The city publishes its coordinates in millimetres, and that rounding alone bends a roof slightly. `parseCityGmlBytes` now keeps such a surface, in every CityGML file whose coordinates have three or more decimals, and notes it as `surface_quantization_accepted`. A surface that is bent by more than the rounding is still left out and reported.

- [#15809](https://github.com/LTplus-AG/ifc-lite/pull/15809) [`d835738`](https://github.com/LTplus-AG/ifc-lite/commit/d835738106d626fdd151690699b2c559efac7afa) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations when meshing extruded profiles and reuse transformed normals across adjacent vertices with identical normals.

- [#15779](https://github.com/LTplus-AG/ifc-lite/pull/15779) [`b61cbd0`](https://github.com/LTplus-AG/ifc-lite/commit/b61cbd0fe907ae734778d44f122642cdd24c6941) Thanks [@louistrue](https://github.com/louistrue)! - Rational B-spline curves and surfaces now scale active weighted basis products per evaluation point by a power of two, preventing overflow on extreme weights near `f64::MAX` and underflow on uniformly tiny weights while preserving exact rational ratios and surface partial derivatives.

- [#15719](https://github.com/LTplus-AG/ifc-lite/pull/15719) [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb) Thanks [@louistrue](https://github.com/louistrue)! - Detect buried disconnected shells in both the TypeScript and Rust narrow-phase clash kernels even when a sibling shell extends outside the host element's AABB, without misclassifying a solid that exactly fills a hollow cavity. Each mesh is split into its shells once, so a large mesh that meets many elements is not split again for every pair.

- [#15102](https://github.com/LTplus-AG/ifc-lite/pull/15102) [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b) Thanks [@louistrue](https://github.com/louistrue)! - Far fewer solids that are closed in the file come out with fine cracks. The cleanup that removes triangles thinner than 0.015 mm also took the ones a finely divided round bar, a narrow step or a detailed mesh needs. It now keeps such a triangle when removing it would leave an open edge. Some parts where several faces meet at one edge can still open, as before.

- [#15689](https://github.com/LTplus-AG/ifc-lite/pull/15689) [`acba378`](https://github.com/LTplus-AG/ifc-lite/commit/acba378dd3610d36c85c571f6e7f14467c3a518d) Thanks [@louistrue](https://github.com/louistrue)! - Hollow spaces inside a floor stay closed. An opening made of solids that lie wholly inside a slab, such as void formers, was cut through both faces of the slab when two of the solids touched or overlapped, and also for a single one in a slab that is not a plain box. The volume was then too small and nothing was reported. An opening with cover above and below, also a single one as large as a rooflight, now stays closed as it is modelled. This holds for whatever lies flat, with a fall of less than 3 degrees. An opening that ends at most 1 mm short of both faces is still a hole, and windows and doors in walls are cut as before.

- [#15758](https://github.com/LTplus-AG/ifc-lite/pull/15758) [`4ea2e00`](https://github.com/LTplus-AG/ifc-lite/commit/4ea2e00873702dc025b67c4417c332d6c0682e8a) Thanks [@louistrue](https://github.com/louistrue)! - Close coplanar face consolidation on millimetre boolean items with sub-millimetre features.

- [#15808](https://github.com/LTplus-AG/ifc-lite/pull/15808) [`80ad353`](https://github.com/LTplus-AG/ifc-lite/commit/80ad353ac9a21ce2fcb3f45a3e571b03f266ce77) Thanks [@louistrue](https://github.com/louistrue)! - Reduce core WebAssembly binary size without changing geometry output or public APIs by size-optimizing cold leaf dependencies in the core WASM profile, deduplicating fixed-width exact-integer arithmetic and plane-weld helpers on wasm32, moving cold rational/error/console formatters and JS property setters out of line, omitting no-op wasm32 stderr formatting, and consolidating order-independent internal hash tables onto FxHash.

- [#15928](https://github.com/LTplus-AG/ifc-lite/pull/15928) [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c) Thanks [@louistrue](https://github.com/louistrue)! - Bind name-wide property and quantity set deletions to their native source record IDs so a deleted set stays deleted after its record is renamed and another set renamed to the deleted set's name keeps all of its members in both the session and STEP exports.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - An operand that is empty because the file describes it so, such as the intersection of two solids that lie apart, no longer counts as a failed cut. An operand that comes out empty because its own calculation failed is still reported.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep rooms on adjacent storeys in HBJSON and DFJSON when rounding puts a ceiling just above the next floor. Matching footprints still count as duplicates when the rooms share more than half of each room’s height.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A thin wall that a box-shaped opening covers completely is now removed at more positions, as long as the opening lies parallel to the axes the cut works in. The wall or one of its end faces could stay when one of its sides lay exactly halfway between two points of the kernel's 15 µm grid. That is most frequent in world coordinates, the default of the server, the Python package and the C interface, from 32 to 128 m from the origin. In the viewer and the CLI it was rare. In the public test models one element disappears: wall [#5801642](https://github.com/LTplus-AG/ifc-lite/issues/5801642) in `O-S1-BWK-BIM architectural`.

- [#15787](https://github.com/LTplus-AG/ifc-lite/pull/15787) [`c179423`](https://github.com/LTplus-AG/ifc-lite/commit/c1794239a5a0743b3e537de478a089e825f0ba42) Thanks [@louistrue](https://github.com/louistrue)! - Faceted BREP shells are triangulated into one buffer per shell instead of one per face, with less temporary allocation. The mesh that comes out is the same.

- [#15791](https://github.com/LTplus-AG/ifc-lite/pull/15791) [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: a wall cut along an arc that is written as many short segments now comes back closed. Merging the flat faces after the cut could leave fine gaps, up to 5 µm wide. Such a cut now keeps its unmerged triangles, so it can have about twice as many.

- [#15770](https://github.com/LTplus-AG/ifc-lite/pull/15770) [`3e77566`](https://github.com/LTplus-AG/ifc-lite/commit/3e7756676bb2e6381554985a4203ab9380215a3b) Thanks [@louistrue](https://github.com/louistrue)! - Keep boolean bodies closed when an IfcMappedItem places them.

- [#15722](https://github.com/LTplus-AG/ifc-lite/pull/15722) [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c) Thanks [@louistrue](https://github.com/louistrue)! - Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.

- [#15224](https://github.com/LTplus-AG/ifc-lite/pull/15224) [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2) Thanks [@louistrue](https://github.com/louistrue)! - A STEP export writes a single changed `FactorX`, `FactorY` or `FactorZ` onto an `IfcMapConversionScaled` the file already has and keeps the other two ([#14852](https://github.com/LTplus-AG/ifc-lite/issues/14852)). Before, it wrote none of them and warned that all three were required. A new `IfcMapConversionScaled` still needs all three. The viewer's export review counts such a change and no longer says it cannot be written.

- [#15848](https://github.com/LTplus-AG/ifc-lite/pull/15848) [`51c33c3`](https://github.com/LTplus-AG/ifc-lite/commit/51c33c37334ab4ad172272e263958d80b8209017) Thanks [@louistrue](https://github.com/louistrue)! - Preserve distinct shades and opacity in glTF and GLB exports, including repeated meshes. Colours less than one percentage point apart could share the first material encountered, even across the boundary between translucent and opaque.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15667](https://github.com/LTplus-AG/ifc-lite/pull/15667) [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7) Thanks [@louistrue](https://github.com/louistrue)! - Converting to IFC2X3 no longer loses property sets that one `IfcRelDefinesByProperties` names together. The Rust STEP export, the Rust merge and `MergedExporter` wrote `$` for the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, so every element lost its sets, and copied a bare list `(#a,#b)` that IFC2X3 does not allow. Each now splits multi-set relations into one relation per set (unwrapping a list of one to a plain reference) and settles shared sets to one relation per set (`PropertyDefinitionOf SET [0:1]`), using the same settlement and derived `GlobalId` rule as the mutation-log writers.

- [#14164](https://github.com/LTplus-AG/ifc-lite/pull/14164) [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1) Thanks [@louistrue](https://github.com/louistrue)! - Slabs and walls with hundreds of overlapping openings can take far less work to load. Very large clusters that need a 3D merge are no longer merged first; their openings are cut directly. The reported number of failed cuts can also drop on such models without any change to the geometry, because an abandoned merge is no longer counted as a failure.

- [#15795](https://github.com/LTplus-AG/ifc-lite/pull/15795) [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion chain cannot be followed to metres is now refused instead of being read as metres. This covers a chain that loops, names a missing unit or one that cannot be read as a length, or is too long. The parser reports the unit as unconfirmed, and geometry stops with the existing unusable-unit warning. The streamed viewer checks gaps in the initial unit records against the full file before rendering. Partial readers can pass an optional warning callback to `resolveLengthUnit`.

- [#15653](https://github.com/LTplus-AG/ifc-lite/pull/15653) [`f820040`](https://github.com/LTplus-AG/ifc-lite/commit/f820040bd8eb9fdc3783fad1c1ab529ea6912d34) Thanks [@louistrue](https://github.com/louistrue)! - Bound the work spent sampling clothoid alignments, report oversized segments and avoid repeating failed sampling for elements on the same curve. Millimetre models keep their sample stations using metre-based integration spacing.

- [#15734](https://github.com/LTplus-AG/ifc-lite/pull/15734) [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7) Thanks [@louistrue](https://github.com/louistrue)! - Bound work on large solid differences, including a case that previously took about nine seconds to refuse. Check overlapping triangle boxes against both planes. For flush faces, count a pair only when clipping produces a constraint in either direction. Collapsed faces still count. This lets diagonal cuts proceed even when their boxes span most of the host. Some cuts can still be slow. A refused cut keeps the host uncut and reports both triangle counts.

- [#15775](https://github.com/LTplus-AG/ifc-lite/pull/15775) [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70) Thanks [@louistrue](https://github.com/louistrue)! - Mirrored copies of a repeated type now face outward in the streamed tiles of very large models and in the engine's native instanced result. They shared one template with the ordinary copies, so their triangles faced against their normals once the placement was applied. Mirrored and ordinary copies now get a template each there.

- [#15919](https://github.com/LTplus-AG/ifc-lite/pull/15919) [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports (both native Rust and TypeScript) now traverse nested `IfcComplexProperty` and `IfcPhysicalComplexQuantity` containers transitively in `retainSharedAtoms` so withheld property and quantity members that remain reachable through a kept or reused complex container are preserved without dangling references, while unreachable members continue to be dropped.

- [#15730](https://github.com/LTplus-AG/ifc-lite/pull/15730) [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834) Thanks [@louistrue](https://github.com/louistrue)! - An opening that reaches past a wall on every side but has a notch now leaves the part of the wall inside the notch. Before, the whole wall disappeared, without a warning.

- [#15419](https://github.com/LTplus-AG/ifc-lite/pull/15419) [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c) Thanks [@louistrue](https://github.com/louistrue)! - A window that reaches past the end of a face in a wall whose surface has gaps keeps its sill, head and side faces up to where the wall ends. About half of the sill and head was missing.

- [#15702](https://github.com/LTplus-AG/ifc-lite/pull/15702) [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8) Thanks [@louistrue](https://github.com/louistrue)! - Flush-cap opening extension now checks each end independently before moving its ring of vertices, preserving hollow cutter inner walls and sloped opening faces instead of shifting or pivoting them.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15828](https://github.com/LTplus-AG/ifc-lite/pull/15828) [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab) Thanks [@louistrue](https://github.com/louistrue)! - Keep the slope of an opening that overlaps another one. A wall trimmed at a slight angle, with a second opening running into the trim, could come out with a level top and lose a few millimetres to centimetres of wall.

- [#15731](https://github.com/LTplus-AG/ifc-lite/pull/15731) [`08fd0c3`](https://github.com/LTplus-AG/ifc-lite/commit/08fd0c3e5b8e6dbc2864e75c7f4ca22a13022da7) Thanks [@louistrue](https://github.com/louistrue)! - Revolved solids that stop just short of one turn keep their gap and both end faces. Sweeping a disk or an area around a complete circle or ellipse now joins the last section to the first without overlapping end faces.

- [#15906](https://github.com/LTplus-AG/ifc-lite/pull/15906) [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d) Thanks [@louistrue](https://github.com/louistrue)! - Breaking change for STEP export. When a renamed scalar property came from a detached set and its recorded source cannot be verified, `StepExporter` now throws `Cannot recover source record for "<set>.<prop>"` instead of writing a file with a potentially incorrect value. Replay the journal against its original model or correct the missing source record before retrying.
  
  The parser and mutation fixes restore the existing rule that a deletion applies only to the original attachment. A property set attached to an element or a type after a set of the same name was deleted there now shows in the edit view, with all its properties. Before, the deletion hid it, so its properties could not be edited or deleted. Editing, adding, renaming or deleting a property of that name now reaches the attached set, is recorded, and can be undone and redone. The set deleted before stays deleted. Sessions saved earlier show the attached set as well.
  
  STEP export writes the same: an edit joins the attached set instead of leaving a second set of that name beside it. Where several sets of the name were attached again, a new property joins the first. The TypeScript and Rust writers agree on these cases. The Rust writer preserves each same-named set’s description when it can match the set to its source by name and `GlobalId`. Malformed IDs or duplicate saved IDs can prevent a match. Without a match, the writer uses a shared description if the eligible sources agree and writes `$` otherwise.

- [#15751](https://github.com/LTplus-AG/ifc-lite/pull/15751) [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports keep a property set that was deleted by name and explicitly attached again later in the edit history. This works when the type's `HasPropertySets` or an existing relationship is written again, by position or by name, and when a new relationship attaches the set. Other attachments deleted at the same time stay deleted. Properties written under the same name join the restored set. The TypeScript and Rust writers now agree on these cases. In the TypeScript writer, a property that was renamed into another set also keeps its source record there when the set it came from was deleted and attached again. The Rust writer still refuses renames.
  
  A created entity restored from an older payload without a `creationId` now takes its place in the edit history from its only creation record. A payload whose token does not match, whose class differs, or which has several creation records is treated as existing before the history.

- [#15690](https://github.com/LTplus-AG/ifc-lite/pull/15690) [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4) Thanks [@louistrue](https://github.com/louistrue)! - The viewer reports when a project’s length unit cannot be read. The server keeps properties and the hierarchy available and leaves affected elevations and layer thicknesses empty. Files without a length unit still use metres.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Shared rooms and STEP export keep the latest writable list or explicit clear through Undo, Redo and snapshot restore. A refused edit reports a warning. Visible-only exports use the same list references as full exports.

- [#15713](https://github.com/LTplus-AG/ifc-lite/pull/15713) [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db) Thanks [@louistrue](https://github.com/louistrue)! - A STEP export from a change log keeps the measure type and unit of a length edited to a whole number, as the TypeScript export does. A length set to a mass, to a plain number, to text or to a boolean no longer keeps its old length unit. Text, booleans and logical values take over no unit from the file, also not from a property that was empty. A property that is cleared stays in its unit.

- [#15679](https://github.com/LTplus-AG/ifc-lite/pull/15679) [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33) Thanks [@louistrue](https://github.com/louistrue)! - `exportIfcx` and `ifc-lite export --format ifcx` keep the `GlobalId`, `Name` and `Description` of the `IfcProject`. Before, the project got a path made from its STEP record number, so projects from different files could share one, and its name and description were missing.
  
  Property values are no longer lost when several property sets of an element use the same property name. Each differing value is also written under the name of its set, `bsi::ifc::v5a::<Pset>::<Name>`. Before, only the last one was in the file.
  
  With `onlyKnownProperties` set to `false`, every property is written under the name of its set, and `bsi::ifc::prop::<Name>` is used only for official IFC5 names, as `Ifc5Exporter` does. Before, a property called `Name` or `Description` replaced the one of the element.

- [#15558](https://github.com/LTplus-AG/ifc-lite/pull/15558) [`a168cfb`](https://github.com/LTplus-AG/ifc-lite/commit/a168cfb9e1b7083db6b322402bfb5e49fb90bf78) Thanks [@louistrue](https://github.com/louistrue)! - Preserve quantities written into a previously deleted quantity set in the Rust STEP mutation-log exporter, starting a fresh set with only the newly written quantities and without restoring old members or units. An export with a mutation log now stops with an error when a quantity with an explicit unit is written into a deleted set, because its unit cannot be written yet.

- [#15532](https://github.com/LTplus-AG/ifc-lite/pull/15532) [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log writer now handles edits to an `IfcRelDefinesByProperties` that connects objects to several property or quantity sets. The edited object keeps the unaffected sets and other objects keep their original sets. IFC4 and IFC4X3 exports write edited relations with several sets as `IFCPROPERTYSETDEFINITIONSET`. Conversion to IFC2X3 writes one set per relation.
  
  IFC2X3 exports now join new relations in write order and warn when a merge discards edits to `GlobalId` or `OwnerHistory`.

- [#15713](https://github.com/LTplus-AG/ifc-lite/pull/15713) [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db) Thanks [@louistrue](https://github.com/louistrue)! - The Rust STEP log writer treats positional edits and created-entity values in SELECT attributes as the TypeScript writer does. A bare number that fits several members, a boolean, an enumeration token, a list, a typed value that is not a member, a reference in a value-only SELECT and blank text in a required measure are refused with the same warnings. Blank text in a required measure is also refused when the edit names the attribute. A refused edit leaves the last value the log could write, or an explicit clear, in place. Unambiguous members, references in SELECTs that hold entities, quoted literals and explicit real markers in `IfcValue` are written as before.

- [#15655](https://github.com/LTplus-AG/ifc-lite/pull/15655) [`4abf804`](https://github.com/LTplus-AG/ifc-lite/commit/4abf8049be202d35d1c9a661f39dba5d07959bd3) Thanks [@louistrue](https://github.com/louistrue)! - Preserve source quantity units, resolve or synthesize named units with parity warnings, and keep property-set descriptions in the Rust STEP mutation-log writer.

- [#15674](https://github.com/LTplus-AG/ifc-lite/pull/15674) [`ffb68df`](https://github.com/LTplus-AG/ifc-lite/commit/ffb68df71f99fb84aabccf61eeb93c41455be835) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer now connects quantity edits on type objects to the quantity sets they own through `HasPropertySets`, writing a copy with untouched members preserved and repointing `HasPropertySets` to match the TypeScript exporter.
  
  An export with a mutation log now stops with an error when an edit changes a quantity set that a type object has only through an `IfcRelDefinesByProperties`, as the TypeScript exporter does.

- [#15745](https://github.com/LTplus-AG/ifc-lite/pull/15745) [`9e6e6ce`](https://github.com/LTplus-AG/ifc-lite/commit/9e6e6cec72502d21a85144671228d5c1177bae56) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer keeps a quantity created on a type object after its quantity set of that name was removed from `HasPropertySets` or renamed. The quantity goes into a new set, as in the TypeScript exporter, and does not take the kind or unit of the removed one, also not from an earlier edit of it. Before, the edit was lost.

- [#15767](https://github.com/LTplus-AG/ifc-lite/pull/15767) [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps every property set of an element or a type that has several sets of one name. After an edit in one of them, a type could lose the other set, and the sets lost their GlobalIds, their descriptions and the value types of properties nobody had edited. Each set is now written with its own, wherever valid and distinct GlobalIds tell the sets apart.
  
  A copy of an element with an edited property now keeps the other properties of that set as the file has them, also where the edit view reads the file only. Values with bounds came back empty, and lists, tables and nested properties came back as text.

- [#14164](https://github.com/LTplus-AG/ifc-lite/pull/14164) [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1) Thanks [@louistrue](https://github.com/louistrue)! - Slab parts that take all openings of their host lose fewer of them. When many of the openings overlapped, attempts to merge them could use up the part's exact-cut allowance, and the remaining openings were cut as boxes or left uncut. Parts that hit this now take longer to mesh, because their openings are really cut. Parts with very many openings can still hit another limit and fall back to boxes.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A slab or wall whose openings leave its faces split at different points along a shared edge now comes out closed in more cases. A slab with a BREP body and three round shafts had 40 open edges at low quality; the missing points are now added to the other side of each edge.

- [#15651](https://github.com/LTplus-AG/ifc-lite/pull/15651) [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the slope of a slightly turned rectangular opening when aligning it with the wall would move a corner beyond the geometry grid. A shallow recess can now break through at one end while leaving material at the other.

- [#15658](https://github.com/LTplus-AG/ifc-lite/pull/15658) [`6a16d1d`](https://github.com/LTplus-AG/ifc-lite/commit/6a16d1de7bf99102bdbf98e349c64b82f7a7bef0) Thanks [@louistrue](https://github.com/louistrue)! - Preserve sloped openings when adjacent cutter faces divide a shared edge differently. Thanks to @sebgoubier for the example and diagnosis.

- [#15735](https://github.com/LTplus-AG/ifc-lite/pull/15735) [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8) Thanks [@louistrue](https://github.com/louistrue)! - Close sub-micrometre corner splits left by exact void cuts on non-level hosts so box cuts inside tilted slabs stay watertight.

- [#15657](https://github.com/LTplus-AG/ifc-lite/pull/15657) [`789e4f8`](https://github.com/LTplus-AG/ifc-lite/commit/789e4f8ba039e37df249ac693748d3416bc7a728) Thanks [@louistrue](https://github.com/louistrue)! - A closed body whose shared corners are written a few micrometres apart now faces outwards wherever it stands in the model. Before, a small move or turn could leave it inside out, with dark faces and a negative volume. Corners more than 5 µm apart near the origin are no longer joined, also where they were joined by chance before.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - STEP export writes a named reference to a list attribute as a list, including when the element type is a mixed SELECT. It warns when a named value cannot represent the list and keeps the original slot. Use a positional array to edit text, numeric or nested lists.

- [#15562](https://github.com/LTplus-AG/ifc-lite/pull/15562) [`285921e`](https://github.com/LTplus-AG/ifc-lite/commit/285921eff886e3127c8454fd0f7ba05c3a680e43) Thanks [@louistrue](https://github.com/louistrue)! - The streaming viewer now finds objects with no `ObjectPlacement` from their geometry. Objects explicitly placed at the origin stay there. Empty tiles no longer move the camera, and the viewer can frame the first drawable tile again when it replaces a stale index. The next open rebuilds older saved indexes.

- [#15663](https://github.com/LTplus-AG/ifc-lite/pull/15663) [`75c6dad`](https://github.com/LTplus-AG/ifc-lite/commit/75c6dad9ceb5d2ca213dab0430d8efa4b067f7a2) Thanks [@louistrue](https://github.com/louistrue)! - Experimental GPU tessellation now keeps revolved solids and surface-curve sweeps on the CPU when simplifying a thin profile would remove too much of a peak or dent. The check accounts for distance from the rotation axis. GPU tessellation remains off by default.

- [#15732](https://github.com/LTplus-AG/ifc-lite/pull/15732) [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4) Thanks [@louistrue](https://github.com/louistrue)! - IFC4x3 swept area solids (`IfcFixedReferenceSweptAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`) read an `IfcLengthMeasure` in `StartParam` or `EndParam` as a length along the directrix. It was read as the curve's own parameter: on a 10 m polyline edge, 2 m to 8 m came out empty. Parameters keep their meaning, also beside a length.
  
  A whole `IfcEllipse` used as a directrix keeps its place in 3D and its last interval. It was drawn flat at z = 0 with a gap.

- [#15660](https://github.com/LTplus-AG/ifc-lite/pull/15660) [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019) Thanks [@louistrue](https://github.com/louistrue)! - In a file in metres, an element cut by a box or a bounded half-space no longer disappears when the cut ends up to 0.13 mm before the element's end. The thin strip beside the cut stays. This covers cuts that left nothing at all of the element. A thin strip beside an opening, or beside other material that stays, can still be lost, and so can a strip of a few micrometres.

- [#15536](https://github.com/LTplus-AG/ifc-lite/pull/15536) [`8258591`](https://github.com/LTplus-AG/ifc-lite/commit/82585918b0ddbb89a49420c973188ecf3ff9b1bf) Thanks [@louistrue](https://github.com/louistrue)! - Keep the outer sides of thin slabs when a boolean cut makes a square hole.

- [#15554](https://github.com/LTplus-AG/ifc-lite/pull/15554) [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de) Thanks [@louistrue](https://github.com/louistrue)! - Keep the authored angle of a recess in a two-layer wall so that its bounding box does not cut through the core or remove a thin strip of finish.

- [#15691](https://github.com/LTplus-AG/ifc-lite/pull/15691) [`d2ea5ef`](https://github.com/LTplus-AG/ifc-lite/commit/d2ea5ef9881290029f08809c30e661f63691e223) Thanks [@louistrue](https://github.com/louistrue)! - Fix a thin sheet of wall that could remain across a door or window when two opening boxes meet inside a rotated wall far from the model origin.

- [#15461](https://github.com/LTplus-AG/ifc-lite/pull/15461) [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93) Thanks [@louistrue](https://github.com/louistrue)! - On large slabs rotated in plan, openings made of overlapping boxes could turn into oversized straight cuts after about 60 openings. The geometry engine now handles more of these openings within its work allowance. If checking shared corners and faces exhausts that allowance, the load report identifies the affected element and says whether a single cut or the whole element reached its limit ([#15111](https://github.com/LTplus-AG/ifc-lite/issues/15111)).

- [#15560](https://github.com/LTplus-AG/ifc-lite/pull/15560) [`ada8dc3`](https://github.com/LTplus-AG/ifc-lite/commit/ada8dc35db4ea9910fc6edc4ce777f0826d6d0b0) Thanks [@louistrue](https://github.com/louistrue)! - Rust STEP exports now remove references to records withheld after a deletion. Layers keep surviving items, and warnings identify records that lost a required reference.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Geometry now uses the declared length conversion for an IfcConversionBasedUnitWithOffset with zero offset, including when another unit refers to it. A one-yard cube measures 0.9144 metres on each side. A nonzero or unreadable offset or a context-dependent length unit now triggers the existing unusable-unit warning and stops geometry generation.

## 19.1.1

### Patch Changes

- [#15407](https://github.com/LTplus-AG/ifc-lite/pull/15407) [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42) Thanks [@louistrue](https://github.com/louistrue)! - `IfcLinearPlacement` on a sloping IFC 4.3 `IfcGradientCurve` now evaluates `DistanceAlong` along the horizontal `BaseCurve` instead of the 3D sloping curve length, matching IfcOpenShell (documented in Richard Brice's IFC Alignment Geometry Implementation Guide, §8.2.1) and `IfcSectionedSolidHorizontal` ([#7584](https://github.com/LTplus-AG/ifc-lite/issues/7584)). Previously, products placed at 500 m on a constant grade were shifted back by 25.0 mm at 1 % slope and 624.6 mm at 5 % slope on both straight and circular base curves. Swept-solid `StartParam`/`EndParam` bounds and `IfcSegmentedReferenceCurve` (cant) are unchanged.

- [#15258](https://github.com/LTplus-AG/ifc-lite/pull/15258) [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f) Thanks [@louistrue](https://github.com/louistrue)! - A long steel member that is cut, for example square to its length, no longer loses a narrow triangle that both neighbouring faces still need, which used to leave a hole along the member. The triangle only comes back where the neighbouring faces store its corners exactly alike; where they differ by a rounding step, the hole stays as before ([#14824](https://github.com/LTplus-AG/ifc-lite/issues/14824)), and triangles lower than about 0.03 mm (twice the source cleanup grid) stay out. The final degenerate-triangle cleanup keeps any triangle whose every edge is paired, and drops a restored triangle if a later merge or placement duplicates or opens it.

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.

- [#15345](https://github.com/LTplus-AG/ifc-lite/pull/15345) [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283) Thanks [@louistrue](https://github.com/louistrue)! - Cut pockets as drawn in a slab with many openings. The floor of pockets made of overlapping boxes could end up 1 mm too high, and a slanted pocket could get the wrong shape.

- [#15310](https://github.com/LTplus-AG/ifc-lite/pull/15310) [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f) Thanks [@louistrue](https://github.com/louistrue)! - Textures stored as pixels in the file (`IfcPixelTexture`) are no longer drawn upside down. IFC lists their rows from bottom to top, and they were read from top to bottom. PNG and JPEG textures were already right.

- [#15343](https://github.com/LTplus-AG/ifc-lite/pull/15343) [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps an empty source property or occurrence quantity set when editing a populated namesake. Filling the only source set reuses its identity when ownership permits. A name-wide property-set deletion removes the empty definitions that owner named when the edit was made. The Rust writer also skips undone journal rows. Editing quantities directly owned by a type through Rust is tracked separately in [#15104](https://github.com/LTplus-AG/ifc-lite/issues/15104).
  
  Importing a journal after restoring an entity with its original creation token now keeps the creation in journal order. STEP export uses that order when a relationship is created after a property-set deletion.

- [#15331](https://github.com/LTplus-AG/ifc-lite/pull/15331) [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95) Thanks [@louistrue](https://github.com/louistrue)! - Openings cut through the fast prism path no longer leave doubled coplanar faces or open edges when an opening side or interior step meets a rotated wall face, a sloped roof clip plane, or a lower-edge step riser ([#14573](https://github.com/LTplus-AG/ifc-lite/issues/14573), [#14671](https://github.com/LTplus-AG/ifc-lite/issues/14671)).

- [#15370](https://github.com/LTplus-AG/ifc-lite/pull/15370) [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92) Thanks [@louistrue](https://github.com/louistrue)! - A recess that ends where two bodies of a wall touch is cut to its full depth. Its floor was 1 mm too high when the wall had three or more bodies.

## 19.1.0

### Minor Changes

- [#15050](https://github.com/LTplus-AG/ifc-lite/pull/15050) [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c) Thanks [@louistrue](https://github.com/louistrue)! - A grid axis is drawn along its curve. An arc was drawn as its chord, an axis of several segments as one straight line, and an axis on a trimmed or composite curve was missing, in 3D, in plan and section drawings, and in the SVG and DXF exports. Each axis is limited to 4,096 points. `GridAxis` and `GridAxisJs` have a new `points` with the whole course; `start` and `end` stay its ends, and `parseGridLines` gives a curved axis several segments. `GridAxisWorld` and `GridSymbol` have an optional `via` with the points between the ends, and `gridSymbolPath` gives the whole path.
  
  In the viewer, modeling tools snap to straight axes only and now say how many axes of the storey they leave out. A grid placed this session is listed in By Class with its axes, and hiding it there takes its lines off the screen.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - An export to IFC2X3 or IFC4 leaves out `IfcQuantityNumber`, which exists from IFC4X3 on, and says so.
  
  Such a record made the file invalid. This covers quantities added or changed in the session and the conversion of an IFC4X3 file, for elements and types, alone and in a merge. The warning names the set, the quantity, the element and the value. A set that has nothing else in it is left out too. Export to IFC4X3 to keep these quantities.
  
  The warnings of an export now reach the person who runs it: `ifc-lite export` prints them, the viewer shows a notice for scripts that export, and the SDK passes them to the new option `onWarnings` of `bim.export.ifc`, or prints them if it is not set.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Saving edits through the Rust writer now says which whole numbers it changed, with the same lines as `StepExporter`.
  
  `exportStepWithWarnings` takes the arguments of `exportStep` and returns `{ content, warnings }`. The warnings name every value rounded because its property, quantity or attribute holds whole numbers only, and every property left without a value for that reason. `exportStep` itself still returns the file alone.
  
  A fraction set by name or by position in an attribute that holds whole numbers only is now rounded here too, also inside a list such as `RefLatitude` of `IfcSite` or `CoordIndex` of a face set. It used to be written as it was, which is not valid there.
  
  In Rust, `export_step_json_with_warnings` returns the same warnings. `export_merged_models_with_logs` lists the rounded values that are in the merged file, and now also passes on every other warning about the edits of a model, with the id of the model in front, each once. The lines about records left out of the file now write the class in the IFC spelling, such as `IfcRelAggregates`, as `StepExporter` does.

### Patch Changes

- [#15156](https://github.com/LTplus-AG/ifc-lite/pull/15156) [`8f224c9`](https://github.com/LTplus-AG/ifc-lite/commit/8f224c927bee6e777538318f7ea97ffa8fc72df4) Thanks [@louistrue](https://github.com/louistrue)! - Walls with many openings no longer come out torn. A doorway in such a wall could keep a sheet of wall across it, or show thin gaps along its edges.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - The warning about an `IfcQuantityNumber` that an IFC2X3 or IFC4 export leaves out names the quantity, its value, its set and its element also when the file has a comment before them. Before, the name was empty.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit defined through another conversion-based unit, such as a chain of 66 `FOOT`, now takes the size of that unit. Both readers used to treat the inner unit as metres, so the model came out 3.28 times too large. When the inner unit's own conversion factor is zero, negative, missing or too large to represent, the length unit is now reported as unusable instead of being read as metres: the 3D view refuses the geometry and says why, and `@ifc-lite/parser` reports the unit as unknown.
  
  In `@ifc-lite/parser`, project units also follow an inner derived or conversion-based unit, as the native reader does, also when the model has edits, and a length unit whose conversion factor cannot be read is reported as unknown instead of taking the scale of its component.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A unit the file declares but the reader cannot convert now shows no unit instead of the SI default or part of itself. In the native reader this covers a derived unit with an unreadable or cyclic element, a context-dependent unit and a unit with an offset such as Fahrenheit. In `@ifc-lite/parser` it covers a derived unit with no readable element. The native reader also keeps the first of several monetary units, as `@ifc-lite/parser` does.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan that deletes an element now also removes the surface features attached to it through `IfcRelAdheresToElement`, as it does for openings and projections. They used to stay in the file without a host, which IFC4X3 does not allow. A feature stays while another remaining element has it, or when an Add in the plan names it ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).

- [#15183](https://github.com/LTplus-AG/ifc-lite/pull/15183) [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6) Thanks [@louistrue](https://github.com/louistrue)! - Smaller engine WASM: detach the five full EXPRESS schema registries from the core WASM bundle by looking up `SchemaSlot` declaration masks in a generated 1,021-byte `KNOWN_SCHEMA_MASKS` table and checking `IfcAsymmetricIShapeProfileDef`'s schema-varying slot instead of `EntityDecoder::attribute_index`. All public APIs, schema answers, and geometry outputs are unchanged.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - Native georeferencing now reads ePSet placement numbers that a file stores as text, such as `Eastings` as `IFCLABEL('160073.5')`, the way `@ifc-lite/parser` already does. They used to read as zero, which moved the model to the CRS origin or dropped its georeferencing. Text that starts like a number but is not one, such as `1.52.3`, refuses the placement in both readers.

- [#15012](https://github.com/LTplus-AG/ifc-lite/pull/15012) [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3) Thanks [@louistrue](https://github.com/louistrue)! - STEP export and subset export now write the records of the opened file in the order they have in that file ([#14624](https://github.com/LTplus-AG/ifc-lite/issues/14624)).
  
  Before, both sorted them by record number. Only the relations that attach property and quantity sets already kept their place.
  
  `exportStep` with a mutation log, the writer for files too large for `StepExporter`, sorted these relations by number too, and now keeps the file order as well. If a file had them in another order, saving it with this writer changed the order of an element's sets, even without an edit. When an element has two sets with the same name, a later edit by name could then reach the other set.
  
  Property records that were indexed separately on large files are also written at their own place now, not after all other records.
  
  If a file uses one record number twice, once for a property value and once for something else, `StepExporter` could write both. It now writes only the last of them and reports the other.
  
  A conversion from IFC2X3 can need new record numbers for material and profile values. When the free numbers run out, the record that comes first in the file now keeps its value, and `analyzeConversionLoss` reports the ones that lose theirs.
  
  On large files, where property values are indexed separately, `analyzeConversionLoss` missed the records an upgrade leaves out because a required reference is lost. It reports them there too now.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Write counts as whole numbers in IFC4X3, whose `IfcCountMeasure` is an integer.
  
  A count set in the session was written as `3.` or `2.5`, which is not valid there. It is now `3`, and a fraction is rounded and listed in `stats.warnings` and `stats.changedValues`. This holds for quantity sets of elements and types and for properties of type `IfcCountMeasure`. A count quantity from 1e21 is an error, as IFC4X3 has no way to write it. The same holds for a value set directly in a whole-number attribute, and a number given there as text is now written as a number. IFC2X3 and IFC4 files keep the fraction. In a merge the schema of the merged file decides.
  
  The Rust writer (`exportStep`) does the same, also for an `IfcCountMeasure` set directly on a record. It also rounds a whole number given with its type, such as `IfcInteger`, instead of cutting the fraction off. The warnings are in the result of the Rust crate; `exportStep` returns only the file.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Write a whole number in every length attribute with a decimal point.
  
  A new L or C profile with a width of 100 was written with `100`, which is not valid STEP for a length. It is now `100.`. The same holds for the height of `IfcRectangularPyramid`, `IfcRightCircularCone` and `IfcRightCircularCylinder`, for the width and height of `IfcChamferEdgeFeature` in IFC2X3 and for the height of `IfcRigidOperation` in IFC4X3. If one of these attributes is set by name to text that is not a number, the edit is left out with a warning, as for the other lengths. The Rust writer (`exportStep`) does the same.

- [#15168](https://github.com/LTplus-AG/ifc-lite/pull/15168) [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962) Thanks [@louistrue](https://github.com/louistrue)! - The round side of a cylinder, of a round hole or of a tube is drawn whole when the file gives it as one face that goes all the way round and meets itself at a seam. A strip of it, one step of its boundary wide (12 degrees at the default quality), was missing. The same goes for surfaces of revolution. A round face that leaves a narrower opening than such a step now has the opening in its right place.

- [#15160](https://github.com/LTplus-AG/ifc-lite/pull/15160) [`137d2c4`](https://github.com/LTplus-AG/ifc-lite/commit/137d2c4c73d24351f67b5921aa9f02845edce7eb) Thanks [@louistrue](https://github.com/louistrue)! - A half-space cut that covers a whole element now leaves nothing of it. Until now the cut was ignored, and the whole element stayed, when its plane lay within 0.1 % of the element's diagonal of a corner: 5 mm for a 4 m wall. The same goes for a cutter: if its own half-space removes all of it, it no longer cuts the element. A bounded half-space whose boundary is missing can still trim an element, but no longer delete it. A bounded half-space that removes a whole element is listed in the diagnostics as `DifferenceEmptiedHost`; that label used to mean that the cut was ignored.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Write plain numbers in IFC2X3 structural boundary-condition attributes as bare STEP REAL literals rather than type-qualified wrappers in both the TypeScript and Rust STEP writers.
  
  In IFC2X3, `IfcBoundaryNodeCondition`, `IfcBoundaryNodeConditionWarping`, `IfcBoundaryEdgeCondition`, and `IfcBoundaryFaceCondition` declare their stiffness attributes as direct REAL measures rather than `SELECT` types. Both `serializeQualifiedSelectSlot` (TypeScript) and `qualified_select` / `SELECT_SLOTS` / `SELECT_LEAVES` (Rust) now resolve `SELECT` slots and their members against the file's schema registry instead of always consulting IFC4, so IFC2X3 exports emit bare REAL literals (`2000.`) while IFC4 and IFC4X3 exports keep auto-qualification (`IFCLINEARSTIFFNESSMEASURE(2000.)`).

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15072](https://github.com/LTplus-AG/ifc-lite/pull/15072) [`865816a`](https://github.com/LTplus-AG/ifc-lite/commit/865816a51cf0cce2382e4cc6841c639f0c9d38cf) Thanks [@louistrue](https://github.com/louistrue)! - An image inside an IFC file is now checked against its real data before memory is reserved for it. If the two do not fit together, or there is not enough memory, the element is drawn without its texture.

- [#15144](https://github.com/LTplus-AG/ifc-lite/pull/15144) [`cbdf4fc`](https://github.com/LTplus-AG/ifc-lite/commit/cbdf4fc1fb6e258e37048441b788ec6dd4a5c1f6) Thanks [@louistrue](https://github.com/louistrue)! - A wall, slab or ceiling with material layers is now lit correctly when its shape has faces wound the wrong way in the file. Such faces were already corrected with "Merge Multilayer Walls" on, but with separate layers they stayed inside out and looked dark on the sunny side.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion factor overflows or rounds to zero once its component's prefix is applied is now reported as an unusable length unit; the 3D view used to stay empty with no reason. `@ifc-lite/parser` reports such a unit as unknown, and both readers show no unit for one in the project units. A length unit with a known name, such as `FOOT`, keeps its known size in the 3D view, even if the file states another factor.

- [#15190](https://github.com/LTplus-AG/ifc-lite/pull/15190) [`7d03fe1`](https://github.com/LTplus-AG/ifc-lite/commit/7d03fe1415dd7d304dd0618413ef7f04abe1be16) Thanks [@louistrue](https://github.com/louistrue)! - Cuts with a cutter that has thousands of segments no longer compare every cut line on a face with every other one. A cut that is too large to compute is now refused much sooner, and the element stays uncut as before. A cutter with a long straight side made of hundreds of pieces, which used to be refused because of those comparisons, is now cut.

- [#15097](https://github.com/LTplus-AG/ifc-lite/pull/15097) [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068) Thanks [@louistrue](https://github.com/louistrue)! - Mirrored copies of a repeated shape no longer come out inside out where the viewer works from the meshes it holds: in the IFCX, GLB and KMZ exports, the world view and the photoreal view. Solar analysis reads from the order of the triangles which faces look up, so it could take the wrong side of such a copy.
  
  The engine now hands over every repeated shape in the order of the shape itself and says so with a mark at the end of the instanced shard. A mirrored copy is turned over when that mark is present. A copy squeezed so flat that its stored matrix no longer says whether it mirrors is handed over as a mesh of its own. Models stored in the browser by an earlier version have no mark and behave as before until they are read from the file again.
  
  `decodeInstancedShard` reports the mark as `ownOrder`, and `encodeInstancedShard` writes it with `{ ownOrder: true }`. `Scene.iterateInstancedPieces()` yields `indices` in the order of the occurrence. `@ifc-lite/geometry/linear-map` also has `reverseTriangles`.

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - With out-of-core loading switched on, a file with an unknown SI prefix is reported once per load. The units are read again whenever that load still needs more of the file, and each read repeated the warning in the browser console.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - An angle unit defined through another unit, such as a minute of 1/60 `DEGREE` or a degree of 17.45 milliradians, now takes the size of that unit when geometry is built. The inner unit used to be read as the radian, so arcs, revolutions and every other angle of such a file came out about 57 times too large for a unit over the degree. Files whose degree is defined over the plain radian, as almost all are, read as before.

- [#15263](https://github.com/LTplus-AG/ifc-lite/pull/15263) [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5) Thanks [@louistrue](https://github.com/louistrue)! - Text that is not a number is no longer written into numeric attributes by positional edits or on entity creation.
  
  Setting a whole-number, decimal or count attribute by position to a non-numeric value (including empty text) now keeps its previous value and reports a warning. When a created entity carries such a value, the attribute is written as `$` and reported in the warnings, both alone and in a merge. Numeric text (`'3'`), `$` and `*` continue to work as before.

- [#15148](https://github.com/LTplus-AG/ifc-lite/pull/15148) [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9) Thanks [@louistrue](https://github.com/louistrue)! - Editing one quantity in the STEP export no longer changes the rest of the model's quantities ([#15056](https://github.com/LTplus-AG/ifc-lite/issues/15056)).
  
  - The other quantities of the set stay the records of the file, with their unit, Description and Formula. Complex quantities (`IfcPhysicalComplexQuantity`) were dropped from the set and now stay in it.
  - When an element has two quantity sets with the same name, the edit changes one of them and the other stays as it is. Both used to get a new GlobalId and lose their Description and MethodOfMeasurement.
  
  The Rust writer (`exportStep` with a mutation log) does the same, and there too a renamed and edited quantity set is saved once ([#14842](https://github.com/LTplus-AG/ifc-lite/issues/14842)).

- [#15163](https://github.com/LTplus-AG/ifc-lite/pull/15163) [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80) Thanks [@louistrue](https://github.com/louistrue)! - A building, a storey or another spatial container whose STEP record is too large to read keeps its place in the hierarchy of the Rust data model, which the server and the cache use ([#14718](https://github.com/LTplus-AG/ifc-lite/issues/14718)). Before, the container and everything under it dropped out, although those records were valid. The container has its class, and its GlobalId and Name when they stand in the first 4,096 bytes of the record; its other attributes stay empty, also the elevation of a storey. The warning says so. Elements too large to read are still left out, and so is a container with a syntax error, with what is under it.
  
  The server parses a file again the next time a client uploads it. A model opened only by its hash answers `404` until you upload the original file again.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - A number that an attribute cannot hold no longer stops the export when a later edit of the same record replaced it.
  
  A whole-number attribute has no STEP spelling from 1e21 on. When such a value was set and then cleared or corrected, the export still stopped with an error. It now stops only if the value is still there once all edits of the record are applied.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - `exportStep` with edits writes a count set directly on a record for the IFC version of the exported file, as `StepExporter` does.
  
  An export from IFC4X3 to IFC4 or IFC2X3 keeps the fraction of `CountValue` and of a value typed as `IfcCountMeasure`. Before, `2.5` was written as `3`, and a value from 1e21 on stopped the export. An export to IFC4X3 rounds such a value and names it in the warnings. Before, it was left out, and the quantity was not valid without it.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - `exportStep` with edits puts an attribute set by name on a record created in the session in the right place in an IFC2X3 file.
  
  IFC2X3 orders the attributes of some classes differently from IFC4. Before, setting `Status` of a created `IfcTask` wrote the value into `WorkMethod`. A name the class does not have in the IFC version of the file is no longer written into another attribute, or dropped without a message: the warnings name it.

- [#15188](https://github.com/LTplus-AG/ifc-lite/pull/15188) [`d470be0`](https://github.com/LTplus-AG/ifc-lite/commit/d470be08b2351ad1e5ddd93b40c5a6e417ecfbcb) Thanks [@louistrue](https://github.com/louistrue)! - `exportStep` with a mutation log now finds a length unit as the session left it ([#15062](https://github.com/LTplus-AG/ifc-lite/issues/15062)).
  
  If the same log renamed the project's length unit, changed its type or prefix, or gave the project another one, a value that named a unit got the wrong reference, or none at all and was read in the project's unit. The project, its unit assignment and the units are now read with the edits of the log, as `StepExporter` does.
  
  A unit that the log takes out of the assignment but leaves in the file can still be named.

- [#15281](https://github.com/LTplus-AG/ifc-lite/pull/15281) [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de) Thanks [@louistrue](https://github.com/louistrue)! - Converting an IFC2X3 file to IFC4 or IFC4X3 now warns when populated schedule or order attributes cannot be carried over into the new file. This covers populated dates, durations, criticality, and progress on `IfcScheduleTimeControl`, and populated own attributes on `IfcMove`, `IfcOrderAction`, `IfcTimeSeriesSchedule`, and `IfcProjectOrderRecord` (unset slots are not reported). The warning appears in the export dialog of the viewer, in `ifc-lite convert`, `ifc-lite export --format ifc`, and `ifc-lite merge`, in `bim.export.ifc` via `onWarnings`, and in the MCP tools `model_convert` and `model_merge`.

- [#14771](https://github.com/LTplus-AG/ifc-lite/pull/14771) [`af735f2`](https://github.com/LTplus-AG/ifc-lite/commit/af735f246752947fc81b971eecac8bafbe383ffd) Thanks [@louistrue](https://github.com/louistrue)! - Smaller engine: the attribute names and kinds of each IFC class are now read from tables instead of generated `match` code. The answers are unchanged.

- [#15054](https://github.com/LTplus-AG/ifc-lite/pull/15054) [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53) Thanks [@louistrue](https://github.com/louistrue)! - A record number inside a comment (`/* ... */`) in the list of a property set, such as a note of which property stood there before, no longer counts as a property of the set when the set is saved again after an edit. A comment also no longer hides the properties that are in the list ([#14842](https://github.com/LTplus-AG/ifc-lite/issues/14842)).

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - Native georeferencing now skips an `IfcSite` whose reference latitude, longitude or elevation is too large to represent, such as `1.E400`, and uses the next readable site, as `@ifc-lite/parser` does. It used to report an infinite location.

- [#15149](https://github.com/LTplus-AG/ifc-lite/pull/15149) [`43efe71`](https://github.com/LTplus-AG/ifc-lite/commit/43efe717016e8ff8bcef7ef1aa5a744c9969aae6) Thanks [@louistrue](https://github.com/louistrue)! - A very thin triangle that stands across the boundary between two material layers now belongs to one of them. Before, both layers kept it, so that bit of surface was there twice ([#14768](https://github.com/LTplus-AG/ifc-lite/issues/14768)).

- [#15154](https://github.com/LTplus-AG/ifc-lite/pull/15154) [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075) Thanks [@louistrue](https://github.com/louistrue)! - Repair a closed boolean body without openings, such as a beam cut by a rounded rectangle, that came out open because its cuts left points a few micrometres apart along a straight edge. The source cleanup dropped the thin triangles between those points and opened the closed mesh. Such points are now folded together first, but only where that closes the body and keeps its volume and area; any other body stays as it was. Not repaired, for example, are bodies placed through a mapped item, bodies whose cut faces were already merged into an open mesh, which can depend on where the body lies, bodies with another part that cannot be repaired, and very large bodies, because the repair stops after a set amount of work.

- [#15046](https://github.com/LTplus-AG/ifc-lite/pull/15046) [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf) Thanks [@louistrue](https://github.com/louistrue)! - Renaming an element to `*` saves the name as text; it was written as the STEP token for a derived value. A created element whose name is marked as text with `{ literal: ... }`, such as a name that looks like a record reference (`#` and a number), now reads back with that name before the export too.

- [#15201](https://github.com/LTplus-AG/ifc-lite/pull/15201) [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e) Thanks [@louistrue](https://github.com/louistrue)! - Write blank text in a numeric property as no value in the STEP export.
  
  An edited Real or Integer property holding empty or blank text was exported as `IFCREAL(0.)` or `IFCINTEGER(0)`, a value nobody entered. It is now `$`, as text that is no number already was. A stated zero, also as the text `'0'`, is still written.

- [#15227](https://github.com/LTplus-AG/ifc-lite/pull/15227) [`16c03bb`](https://github.com/LTplus-AG/ifc-lite/commit/16c03bbe6469228e8827ed43e9e67cd0ca739086) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export with a mutation log now writes enumerations and texts set by name as the schema of the file declares them. In IFC2X3 and IFC4X3 files some enumerations were written as text, and a text that looks like a reference (`#` and a number) as a reference. A reference with leading zeros, such as `#0028`, is now found and written without them; the record it names could be missing from the file before ([#14996](https://github.com/LTplus-AG/ifc-lite/issues/14996)).

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - Text that is not a number is no longer written into an attribute that holds whole numbers.
  
  Setting such an attribute by name to a text like `many` wrote the quoted text into the file, which is not valid. The edit is now refused, as it already was for decimal attributes: the attribute keeps its old value and a warning names the edit. Numbers, `$`, `*` and an empty value are written as before.

- [#15070](https://github.com/LTplus-AG/ifc-lite/pull/15070) [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7) Thanks [@louistrue](https://github.com/louistrue)! - An opening in a wall or slab turned by less than 1° against the project axes is cut at its own size when it is turned with its host. It was cut as its bounds along the axes, which made a 1 m opening at 1° up to 17 mm too wide and could cut a recess through the core of a layered wall.
  
  Two cases keep the earlier cut: a recess turned against its own wall ([#14853](https://github.com/LTplus-AG/ifc-lite/issues/14853)), and an opening whose new cut fails or would leave the wall open while the earlier one is closed ([#14857](https://github.com/LTplus-AG/ifc-lite/issues/14857)). That cut can still remove too much.

- [#15216](https://github.com/LTplus-AG/ifc-lite/pull/15216) [`5eadd13`](https://github.com/LTplus-AG/ifc-lite/commit/5eadd1368101e92f0a94975296b94f55f1bfd1bb) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. Deleting an element, or the relationship to its opening, no longer removes another record that a malformed file names where the opening belongs, such as a wall or a point. Only the relationship goes. The same holds for projections and surface features ([#15055](https://github.com/LTplus-AG/ifc-lite/issues/15055)).

- [#14476](https://github.com/LTplus-AG/ifc-lite/pull/14476) [`f7a7189`](https://github.com/LTplus-AG/ifc-lite/commit/f7a7189dadbdeea4989f741cbc19a2639f688ecd) Thanks [@louistrue](https://github.com/louistrue)! - Far from the origin, joining several solids in one step no longer leaves an open result when a narrow gap lies between two of them. The gap has to be wider than the rounding of the coordinates there: about 0.25 mm at 1 km and 2 mm at 8 km.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - The native readers of the project length unit, the plane-angle unit and the displayed units now accept SI prefixes in any case, and the first two also unit types in any case, as `@ifc-lite/parser` does. A length unit written `.milli.` used to be read as metres, so the model meshed 1000 times too large, and `.centi.` areas were labelled cm² but scaled as m².

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.

- [#15063](https://github.com/LTplus-AG/ifc-lite/pull/15063) [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191) Thanks [@louistrue](https://github.com/louistrue)! - A length or angle unit with an SI prefix IFC does not define, such as `.BANANA.`, is now reported when geometry is built, on the browser console or the server's error output. It used to be read as plain metres or radians without a word. The file still loads at that scale. The native result cache no longer stores such a file, because a stored result would lose the report, so the server processes it again on every request. `@ifc-lite/parser` already reported such a length unit and now also reports one that a conversion factor is stated in; `lengthUnitSource` is then `'default'`. Read-only streaming takes such an angle unit as radians like the normal import, no longer as degrees.

- [#15145](https://github.com/LTplus-AG/ifc-lite/pull/15145) [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a) Thanks [@louistrue](https://github.com/louistrue)! - The Rust data model, which the server and the cache use, now says which records it left out because they have a syntax error. They join the one warning that names refused records, with their number and the reason. Records that are referenced but not in the file are counted in the same warning. Two refused records with the same number now count as two there, as in the TypeScript parser. The data itself does not change.

- [#15152](https://github.com/LTplus-AG/ifc-lite/pull/15152) [`646bcf0`](https://github.com/LTplus-AG/ifc-lite/commit/646bcf01f3f5a3132d00b87473df4e6ff7479a9f) Thanks [@louistrue](https://github.com/louistrue)! - Stop `UnboundedStreamScanner` from reporting false partial-index counts across streaming chunk boundaries: drawable representation items now use two-generation eviction (clearing stale entries on any redefinition) so bodies before a window boundary stay classified, missing `prodRepMapIds` hints no longer increment `truncatedRecordCount`, and evicting an unpublished pending placement whose products are resolved via `prodUnresolvedParent` no longer increments `truncatedRecordCount` while preserving re-promotion on redefinition. Unreadable, truncated, refused (including `IfcMappedItem`, `IfcAxis2Placement`, and `IfcLocalPlacement`), and oversized records continue to be counted.

## 19.0.1

### Patch Changes

- [#14474](https://github.com/LTplus-AG/ifc-lite/pull/14474) [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d) Thanks [@louistrue](https://github.com/louistrue)! - A thin wall or sheet far from the rest of the model is cut correctly on the server. A 20 mm wall with a window, 50 km from another wall, came back with 0.118 m³ instead of 0.220 m³, and a 5 mm one was wrong from about 10 km on.
  
  **If you read meshes from the server, check that you add `origin`.** A mesh whose bounding-box centre lies 1 km or more from the origin of the model's frame, on any axis, now carries its place in `origin`, with positions relative to it. Until now a server on default settings sent nearly all of them with absolute positions and a zero `origin`. Read every vertex as `origin + position`, added in f64: `origin` in JSON (left out when it is zero), `origin_x`, `origin_y` and `origin_z` in the Parquet mesh table. A reader that ignores it draws these meshes near the origin. Nothing changes for meshes nearer than 1 km, for the shared-shape and optimized layouts (`origin + R * position`, as before), or for the axes and units (Y-up metres). `@ifc-lite/server-client` hands `origin` on in `MeshData.origin`; it does not add it to `positions`.
  
  In the browser build, round, turned and other openings that are cut as a mesh are now also kept in a frame of their own from 1 km out. Their corners were rounded to the f32 grid there, 1 mm at 12 km, before the cut. Mesh `origin` values work as before.

- [#14473](https://github.com/LTplus-AG/ifc-lite/pull/14473) [`3323af9`](https://github.com/LTplus-AG/ifc-lite/commit/3323af9283564b8355b33d81c4c63366fc873886) Thanks [@louistrue](https://github.com/louistrue)! - Close the sloped top of walls that two roof planes cut. When the two copies of a ridge corner fell on two sides of a weld cell, the second cut got no cap, so one slope of the wall was missing and its volume was wrong.

- [#14519](https://github.com/LTplus-AG/ifc-lite/pull/14519) [`0dcf3fb`](https://github.com/LTplus-AG/ifc-lite/commit/0dcf3fb5310375f1f0309543cab599305fe72667) Thanks [@louistrue](https://github.com/louistrue)! - In a wall with material layers, the back of a recess that is exactly as deep as a layer now has the material behind it. Both neighbouring layers used to draw that face, so the back could show the wrong material and its area counted twice.

## 19.0.0

### Major Changes

- [#14118](https://github.com/LTplus-AG/ifc-lite/pull/14118) [`dc41e85`](https://github.com/LTplus-AG/ifc-lite/commit/dc41e85bae53e80737bd45190633a53acbc4aae8) Thanks [@louistrue](https://github.com/louistrue)! - Geometry correctness guards: a georeferenced `IfcAlignment` ribbon keeps its width at national-grid coordinates (meshed in f64 about an anchor or the RTC before f32 narrowing) and a non-finite sample or rebased vertex refuses the alignment; an `IfcLine` with overflowing direction ratios keeps its direction; a Cartesian-trimmed `IfcEllipse` profile draws only its trimmed arc; a surface-of-revolution face whose boundary touches the axis keeps its angular span; a cylindrical face with a zero, negative or missing radius, or a missing or unresolved position, is refused and counted; and the half-space section cap no longer collapses on spans whose f32 diagonal overflows, skips meshes with non-finite vertices, decides a weld cell's on-plane verdict independently of vertex order, bounds its earcut fallback, leaves nearby uncut boundaries open, still closes a cut that runs along a host edge the clip kept just behind the plane, refuses rings with zero projected area or no triangles while the caps beside them still meet their walls, and keeps a normal-less mesh normal-less. Breaking: `planSectionExport` now throws for a file with such a cylindrical face, because the face is counted as refused; some of these files used to return a plan. `GeometryProcessor.planSectionExport` in `@ifc-lite/geometry` and `exportSectionedStep` in `@ifc-lite/export` pass the error on.

- [#14538](https://github.com/LTplus-AG/ifc-lite/pull/14538) [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c) Thanks [@louistrue](https://github.com/louistrue)! - Parametric definitions now evaluate with ifcx-param 0.5.0, and the `difference` and `union` of solids are computed with ifc-lite's exact boolean kernel in double precision. A boolean the kernel cannot compute is an evaluation error with the code `kernelBoolean`; one that needs more than its work budget reports `pending`. Circles have 32 points and no longer 16, so a round solid evaluated again has another mesh and `outputDigest`. The `param_*` tools of the MCP server and the definition editor of the viewer use the same version. The bundled `param-slice.ifcx` sample is rebaked.
  
  **For callers:** the `outputDigest` that an older version stored for a round solid does not match the one a new evaluation gives. A file whose inputs have not changed is not evaluated again when it is opened: it keeps its stored mesh, and its stored digest still matches that mesh.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that holds values in another plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. A model without such values still merges into one project, since nothing in it can be misread; in doubt a unit counts as used. An already merged model now merges only if every one of its projects fits, and `normalize` rescales it only if its projects share their units. A unit whose definition leads back to itself is unreadable instead of blocking the merge. Rounded conversion factors, such as a degree written as `1.745E-2`, count as the same unit. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model with values in another plane angle unit apart. The merged file then has more than one `IfcProject`, which strict validators reject, and is correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. Other units, such as mass, flow, pressure or currency, still do not keep a model apart and their values are still not converted, but the merge now warns and names the units that differ. A repeated GlobalId no longer unifies onto a copy in such a separate project.
  
  Breaking: by default, a later model in the first model's length unit that holds values in another plane angle, area or volume unit is no longer merged into the first model's `IfcProject` but kept as its own, and `normalize` now keeps any model with values in another plane angle unit apart. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. If all models share one length unit, `unitReconciliation: 'assume-shared'` (`--unit-reconciliation assume-shared` in the CLI, `unit_reconciliation` in the MCP tool `model_merge`) still merges them into one project as before, without a conversion or a unit warning. `exportMerged` in `@ifc-lite/wasm` and `@ifc-lite/geometry` has no option for that.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models puts fewer elements on the wrong floor or in the wrong building. A storey of a later model is matched to one of the first model only inside the building its own building was matched to, so two buildings that both have an "EG" keep their storeys apart. All storey names are matched before any elevation. Where a building repeats a name, equally close storeys pair up from the lowest, not in file order. By elevation, a storey goes to the nearest one, at most 0.5 m away in any length unit, instead of the first one within 0.5 model units or 1 % of its elevation, which was a floor too low at absolute heights. Where the storey names of the later model are shifted, such as "Level 0" to "Level 2" against "Level 1" to "Level 3", elevations decide if they match more storeys than the names do, whatever order the storeys and files are listed in. Names and elevations alone cannot always tell a shifted name from another height zero, so the merge now warns about storeys that joined one at another height and names them. A site, building or storey that repeats a GlobalId of the first model is matched to it, unless one model uses the GlobalId twice, or the GlobalId contradicts a storey's name and height and another storey fits both (with `by-name`, the name alone); such a container is now written on its own with a new GlobalId, unless its name or height matches it. Buildings that share a name are matched in file order; before, the first of them went to the last one of the first model. Storeys in IFC4X3 facilities stay in their own facility. The TypeScript merge reads elevations with the shared STEP number reader, so `1.E400` is no height instead of one that matches every storey. A storey whose building is kept apart, or with two equally near storeys, is now written on its own.
  
  Breaking: storeys of a later model can now join a different storey of the first model than before, or be written on their own. Unless a repeated GlobalId matches it, a storey only matches inside its own building and, by elevation, only the nearest storey at most 0.5 m away. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. `mergeStoreys` (`--merge-storeys` in the CLI, `merge_storeys` in the MCP tool `model_merge`) still chooses between names and elevations, but every mode follows the new rules, and no option in any package restores the old matching.

- [#14107](https://github.com/LTplus-AG/ifc-lite/pull/14107) [`6b538bc`](https://github.com/LTplus-AG/ifc-lite/commit/6b538bc7f6bf435e3d57e931301706924899ac23) Thanks [@louistrue](https://github.com/louistrue)! - Extruded geometry keeps its outside facing out. A downward oblique `IfcExtrudedAreaSolid`, an `IfcMappedItem` whose operator mirrors, and an opening cut in a mirrored or downward host no longer come out of the mesher wound inward. This shows in geometry drawn from a type without occurrences, and in mirrored open surfaces, whose triangles now agree with their normals. A downward `IfcExtrudedAreaSolidTapered` starts from `SweptArea` and ends at `EndSweptArea` instead of the reverse. A very short but usable `ExtrudedDirection`, such as (0, 0, 1e-8), is accepted. A tapered solid whose two composite profiles together exceed 4,096 areas or 65,536 outline points is refused and counted as a dropped item; it used to be drawn without its taper. An extruded solid with a zero, negative or non-finite `Depth` was never drawn and is now also counted as refused. Breaking: `planSectionExport` now throws for a file with a solid refused in one of these two ways; some of these files used to return a plan. `GeometryProcessor.planSectionExport` in `@ifc-lite/geometry` and `exportSectionedStep` in `@ifc-lite/export` pass the error on.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A placement whose coordinate does not fit the f32 of a mesh (beyond about 3.4e38, for example `1.E39`) now refuses its element and counts it in the refused-element diagnostics, exactly as `1.E400` already did. This covers an object placement, the Position of a geometry item, the LocalOrigin of a mapped item, and a linear or grid placement. Before, the element reached the mesh, instance and glTF output with infinite or meaningless positions. A 2D symbol placed at such a number is not drawn either, also when only the world coordinate system of its context is that far away. If a linear placement holds such a number, a STEP export that normalizes the map conversion writes the file without that normalization and gives a warning. Breaking: a section export (`planSectionExport`) of a file with such an element now always throws; some files with a coordinate such as `1.E39` used to return a plan. The check applies to each coordinate as written in the file; the sum of nested placements, a length unit above a metre and the Scale of a mapped item are not checked. Real coordinates are far inside the limit: earth-centred coordinates in millimetres stay below 1e10.

- [#13610](https://github.com/LTplus-AG/ifc-lite/pull/13610) [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that holds more than 256 attributes, or more than 16,777,216 values counting every list member, is refused with an error that names it and the limit. The Rust decoder and the TypeScript readers refuse at the same width, and the Rust decoder counts the record with its other refused records. No IFC entity has more than 27 attributes, and one face set may still hold about 4 million triangles. `@ifc-lite/encoding` exports the check as `stepRecordWidthRefusal`.
  
  Breaking for a record over either limit: copying it in `@ifc-lite/create` and `readStepRecord` in `@ifc-lite/validate` now throw, and so does `planSectionExport` in `@ifc-lite/wasm` for a file that holds one.

### Minor Changes

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded 3DBAG building-area queries with page-local transforms, stable BAG identities, source attribution, and explicit partial coverage. The single-building lookup remains available. Decoder notes on geometry that is in the model become one issue per kind.
  
  Expose the 3DBAG-specific display parser through the lazy WASM extras bundle.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - City model import keeps more of a valid source file and says what it leaves out:
  
  - `parseCityGmlBytes` no longer refuses a CityGML file because it has more than 1,000 unsupported objects, such as trees, or more than 1,000 other problems. Unsupported objects are now one `unsupported_city_object` diagnostic per type, with their number. Unsupported objects in `gml:featureMember` and `gml:featureMembers` are reported too; `complete` used to stay `true`. A member that links to a building of the same file is no longer reported as unresolved. At most 1,000 problems are listed, and a last `diagnostics_not_listed` diagnostic gives the number of any others as `count`.
  - `parseCityGmlBytes` keeps every value of a repeated property. The attribute still holds the last value; the earlier ones are in a new `earlierValues` list. It also keeps `genericAttributeSet`, with its members in `attributes` and no `value`, and the unit (`uom`) of a `measureAttribute`. A generic attribute without a name or a value is reported as `attribute_refused`, with the members of a set without a name, and `complete` is then `false`.
  - `parseCityJsonBytes` reports a geometry without a `lod` that it leaves out, beside one that has a `lod`, as `missing_lod`, and `complete` is then `false`. It used to skip the geometry without a message. There is one diagnostic per object, with the number of geometries. A `GeometryInstance` is always reported as `unsupported_geometry`. `parseThreeDBagCityJsonBytes` follows the same rules.
  - `contextSnapshotFromCityModel` passes the `count` of a diagnostic on to the layer issue.
  - `encodeContextSnapshotGlb` allows more metadata for a snapshot with more features: what the snapshot validation allows, and 16,000,000 on top for names, IDs and issues. A large city that was valid could fail at a fixed limit of 16,000,000. `freezeContextSnapshot` no longer has that fixed limit either; its limits of 16 MiB of JSON, 100,000 objects and lists in it, and a manifest of 1 MiB are unchanged. The error for a limit on metadata or geometry says which of them is too large.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcSectionedSolidHorizontal` whose cross-section station or offset does not fit the f32 of a mesh (`1.E39`) is now refused and counted in the refused-element diagnostics, for both `IfcDistanceExpression` and `IfcPointByDistanceExpression`. Before, it was swept to infinite positions. A section export (`planSectionExport`) of a file with such an element still stops with an error.

### Patch Changes

- [#14455](https://github.com/LTplus-AG/ifc-lite/pull/14455) [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b) Thanks [@louistrue](https://github.com/louistrue)! - Clash detection counts one crossing where its inside test meets an edge between two triangles. Before, the ray could count both triangles or neither, and a point inside a solid was then taken for outside. Both clash engines use the same new rule. `BVH.raycast` now also returns a box whose edge the ray meets within rounding.

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A copied shape or quantity record keeps typed integers beyond 2^53 exactly. `IFCINTEGER(1234567890123456789)` was written back as `IFCINTEGER(1234567890123456800)`. A `{ typed }` attribute value can now carry such an integer as text, and its digits are written unchanged.

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - Splitting or copying an element whose property set was edited in the session keeps the integers beyond 2^53 in that set. An untouched `IFCINTEGER(1234567890123456789)` was written to the new element as `IFCINTEGER(1234567890123456800)`. An integer property value set as text, such as `'1234567890123456789'`, is now written with exactly those digits.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - The geometry data export (the `ifc-lite-geometry-data` JSON) keeps the faces of an element about 9e12 m or more from the origin. Its vertex merge used an integer grid index that stopped growing there, so all vertices of a face became one and the face was dropped without a report. Output nearer than that is unchanged.

- [#14453](https://github.com/LTplus-AG/ifc-lite/pull/14453) [`9fd9aba`](https://github.com/LTplus-AG/ifc-lite/commit/9fd9aba2a44db61622bea127b233b0ac9f693a28) Thanks [@louistrue](https://github.com/louistrue)! - Cutting several touching voids out of one solid no longer depends on their order. A void outside the solid that touches its face, next to one inside that is flush with the same face, could leave that face standing, so the result was open and its volume too large. A union of voids that touch along an edge also no longer changes how very thin overlaps of the other voids are treated.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Terrain beside a missing height sample keeps the triangle between the three samples that are left. Before, one of the two possible positions of the gap left the whole cell empty.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A colour component outside the 0..1 that IFC allows is now drawn at the nearer end, for `IfcColourRgb` and `IfcColourRgbList`. Before, a value such as `7.` went into the mesh colour and every export unchanged. An `IfcColourRgb` component of a surface style beyond the f32 range (`1.E40`) is refused and counted, and the element takes its default colour, as for `1.E400`.

- [#14451](https://github.com/LTplus-AG/ifc-lite/pull/14451) [`270b781`](https://github.com/LTplus-AG/ifc-lite/commit/270b781d1b8eb750ef6c140fab0dd1139156297a) Thanks [@louistrue](https://github.com/louistrue)! - A wall with a chase longer than the wall is high keeps its thickness when it also has a door or window. The chase was stretched from floor to ceiling: an opening is now extended to reach the wall's faces only through the wall's thickness, never along its height or length.

- [#14122](https://github.com/LTplus-AG/ifc-lite/pull/14122) [`280a069`](https://github.com/LTplus-AG/ifc-lite/commit/280a069714eee73ddf516ed859f0a19619f82012) Thanks [@louistrue](https://github.com/louistrue)! - Mesh checks no longer certify degenerate input as closed. A rejected edge walk no longer reports clean defect counts. Exact closure rejects missing vertices, partial triangles and non-finite corners. The orienter refuses incomplete triangles and preserves valid large grid keys throughout the signed 64-bit range. The orienter no longer reports a lone needle or collapsed triangle, or a mesh with a NaN or infinite corner, as closed and orientable. Volume references ignore unreferenced positions. The T-junction repair now handles position buffers with stray floats and, where it may add vertices, a `-0.0` corner. The index cleanups, the T-junction repair and the clip to a box now clear stale plane tags when they drop a triangle. Weld and clip scratch buffers are sized to the vertices a mesh actually uses.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A single `IfcCartesianPoint` beyond the f32 range (`1.E39`) no longer decides the model offset. When the offset came from the scan of all points, such a point pulled the centre so far away that every ordinary vertex left the f32 range too. The point is now skipped, as one beyond the f64 range already was.

- [#14471](https://github.com/LTplus-AG/ifc-lite/pull/14471) [`d960252`](https://github.com/LTplus-AG/ifc-lite/commit/d960252e35ed29f043750f6c4754c55f1e913ed9) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: read a mapped item's Axis2 the same way at every magnitude. An `IfcCartesianTransformationOperator` whose Axis2 ratios were large (from about `1E10`) and nearly parallel to Axis1 flattened or skewed the mapped geometry, because rounding left by the projection was taken as the Y direction. Mirrors authored with very small Axis2 ratios (up to `1E-6`) are no longer dropped, and a 2D operator with only a very small Axis2 (up to `1E-9`) takes its frame from it. When Axis1 lies along a coordinate axis, an Axis2 that is almost parallel to it but tilted even slightly to the mirrored side, such as `(1.,-1.E-7,0.)` with the default axes, is now read as a mirror at ordinary size too; before, a tilt up to `1E-6` was ignored. If Axis3 lies along a coordinate axis too, that includes a tilt that an exporter's rounding wrote, such as `(1.,-6.123E-17,0.)`; with an oblique Axis3 a tilt that small can still be ignored. An item whose Axis1 is almost parallel to its Axis3 no longer gets a slightly skewed Y axis. One limit stays: if Axis1 or Axis3 cannot be used, because its ratios are all zero or too small or because the two are parallel, a mirror still needs an Axis2 that tilts by more than `1E-6`.

- [#14339](https://github.com/LTplus-AG/ifc-lite/pull/14339) [`63f8864`](https://github.com/LTplus-AG/ifc-lite/commit/63f88646c1b75ef19b83da4d3e2e40f310ca6ec8) Thanks [@louistrue](https://github.com/louistrue)! - Keep window openings on periodic B-spline bands when every corner lies on a window boundary. The clipping check now measures one outward rounding step separately at each face of a distant wall.

- [#14328](https://github.com/LTplus-AG/ifc-lite/pull/14328) [`6652023`](https://github.com/LTplus-AG/ifc-lite/commit/665202326fb2bc4f297aa6a487e58314238b0c3b) Thanks [@louistrue](https://github.com/louistrue)! - Plane welding now skips faces whose distance calculation overflows, so an invalid distance cannot displace a nearby usable plane.

- [#14495](https://github.com/LTplus-AG/ifc-lite/pull/14495) [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57) Thanks [@louistrue](https://github.com/louistrue)! - `GeometryDiagnostics.schemaVersion` moves from 6 to 7 and the `getPipelineDiagnostics()` report from 2 to 3. `totalCsgFailures` and `failuresByReason` now count a failed boolean item once for every product that uses it, and `productsWithFailures` counts those products, so numbers from earlier versions can be lower for the same model. A product placed from an `IfcMappedItem` source or instanced template that another product meshed does not repeat the failures inside it, and a failed boolean inside an `IfcCsgSolid` raises the totals only. No field is added, renamed or removed ([#4083](https://github.com/LTplus-AG/ifc-lite/issues/4083), [#14192](https://github.com/LTplus-AG/ifc-lite/issues/14192), [#14193](https://github.com/LTplus-AG/ifc-lite/issues/14193)).

- [#14450](https://github.com/LTplus-AG/ifc-lite/pull/14450) [`e1443da`](https://github.com/LTplus-AG/ifc-lite/commit/e1443da35ab5caa5e03da9ed51c546a4b7b0a8b9) Thanks [@louistrue](https://github.com/louistrue)! - A cut no longer loses a triangle when a point-in-solid ray runs exactly through an edge of the other body. A 3.27 m wall minus a niche, both in whole millimetres, shipped with a triangular hole in the back of the niche. The ray now counts one crossing at a shared edge, where the kernel counted none and the opening and prism paths counted two. That also holds when one of the two triangles at the edge is a sliver.

- [#14454](https://github.com/LTplus-AG/ifc-lite/pull/14454) [`7c52c65`](https://github.com/LTplus-AG/ifc-lite/commit/7c52c6577a5d7ff961ce2ebda51046a088340070) Thanks [@louistrue](https://github.com/louistrue)! - The fast path for rectangular openings no longer returns a wrong wall in three cases. Three openings with a web of 31 to 122 µm between two of them and a third that touches one along a corner line gave an open mesh. An opening that reaches into the wall by less than the fast path's grid (about 15 µm near the model's origin, half a millimetre 1 km away) or is thinner than that was left out. An opening with a bound that is not a number was cut up to the end of the wall. The last two now go to the exact kernel; the first keeps the closed cut. A wall that lacks a triangle is still cut as a whole box and comes out closed. That now also holds for a plain box with eleven of its twelve triangles if the missing one lies on a face, while a wall that lists another triangle twice in place of the missing one goes to the exact kernel. These walls still take the fast path: a box whose faces split a shared edge at different points, have a gap of any width while they enclose more than half of the box's volume, or are wound the wrong way, and one with an opening that lies on its face up to f32 rounding or up to the shift of that face onto the kernel's grid, which cuts nothing.

- [#14495](https://github.com/LTplus-AG/ifc-lite/pull/14495) [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57) Thanks [@louistrue](https://github.com/louistrue)! - A product now reports each failed `IfcBooleanResult` or `IfcBooleanClippingResult` item of its representation once. Before, a product that produced no mesh could report none ([#14193](https://github.com/LTplus-AG/ifc-lite/issues/14193)), a discarded meshing attempt could use up the only report of an item that several products share ([#14192](https://github.com/LTplus-AG/ifc-lite/issues/14192)), and a product that reused another product's cached boolean reported nothing ([#4083](https://github.com/LTplus-AG/ifc-lite/issues/4083)). For these items, which product meshes first and how work is split between threads or browser workers no longer decide whether a failure is reported. Failures caused by the per-product CSG budget can still vary, because a reused mesh spends none of it. Totals can be higher than before for models with shared or identical failing booleans.
  
  `productsWithFailures` now includes the products these items belong to. In Rust, `ProducedElementMeshes::csg_failures` lists them under the product id and keeps the first 64 records of an item; `StyledElementMeshes::take_failed_items` and `GeometryRouter::finish_product_failures` give the exact counts. Records taken with `take_failed_items` are no longer in `csg_failures`, so a caller that uses both has to add them up.
  
  Some cases still count as before. A product placed from an `IfcMappedItem` whose source mesh or instanced template came from another product does not repeat the failures inside that source, so that count can vary with thread timing. A failed boolean inside an `IfcCsgSolid` is not tracked per item, so one product can report it more than once when its meshing is retried, and it raises the totals without raising `productsWithFailures`.

- [#14469](https://github.com/LTplus-AG/ifc-lite/pull/14469) [`95d81c4`](https://github.com/LTplus-AG/ifc-lite/commit/95d81c4c9422668f5570bca58f2c75c5b90594fd) Thanks [@louistrue](https://github.com/louistrue)! - The experimental retained engine now releases the storage it charged for a copy of a retained value when a budget refuses that copy part way. Before, the parts already copied stayed charged. This covers single copies and copies into and out of the retained source cache; other retained steps still charge their storage as they go.

- [#14113](https://github.com/LTplus-AG/ifc-lite/pull/14113) [`7890713`](https://github.com/LTplus-AG/ifc-lite/commit/789071373a038d2a1f1bf813aa56d1cfee113a68) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: fix void-cut and mapped-item edge cases. Mapped items whose `IfcDirection` ratios overflow the norm (beyond about `1E154`) no longer get a NaN or zero frame column; such a direction is now normalized as a direction, and an authored mirroring Axis2 is kept. The rectangular opening fallback no longer deletes triangles outside the opening or leaves flush walls uncut on origin-centred openings. The over-cut guard now applies to inward-wound hosts. Georeferenced thin hosts can take the 2D opening path in the local frame. Rejected speculative cuts no longer leave false boolean failures in host diagnostics.

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - The offset of a model is chosen from its first 50 usable elements. Those placed too far out for a 32-bit float no longer count when others among the 50 are at real places. If at least half of the 50 were that far out, the whole model was moved to them.

- [#14452](https://github.com/LTplus-AG/ifc-lite/pull/14452) [`7c7dbd9`](https://github.com/LTplus-AG/ifc-lite/commit/7c7dbd96d6f47367873faca5e094a2b65f88e02b) Thanks [@louistrue](https://github.com/louistrue)! - A lofted solid whose section turns or changes cross-fall between two stations now encloses the volume between its ruled surfaces. `IfcSectionedSolidHorizontal` and `IfcExtrudedAreaSolidTapered` split each twisted wall along one diagonal, which could make a thin bridge deck or course pass through itself; a twisted wall is now four triangles around its centre. Planar walls keep their two triangles.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - 2D symbols: a trimmed circle whose trims span a full turn against its sense (`0..360` with `SenseAgreement = .F.`) is drawn as the whole circle instead of a two-point chord, also in degree-unit files whose conversion factor is correctly rounded to six or more significant digits. IFC gives no exact reading of trims more than one turn apart, so they follow a recovery rule: whole turns are dropped and the remainder along the sense is drawn (`0..450` degrees with `.T.` is the quarter arc). Parameter trims that run a turn or more along the sense and end within 0.1 radians past a whole turn (0.2 from ten turns) are the whole circle. A trim whose Cartesian point is missing, refused or at the centre drops the arc instead of drawing a made-up one. Text in an `IfcDraughtingPreDefinedColour` is drawn in that colour instead of near-black, and the components of an `IfcColourRgb` on text are limited to 0..1; the symbol data the server returns carries the same colours. Text with a refused extent, or a glyph height that is negative or out of range, is not drawn; an out-of-range height made the cached symbols unreadable. A symbol whose representation context or world coordinate system is refused for an unrepresentable number is not drawn, like one with a refused placement. A fill on a type with several representation maps no longer claims a direct geometry item id.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - 2D symbols and fills now follow the `Segments` of an `IfcIndexedPolyCurve`. Arcs, such as door swings, are drawn as arcs instead of two straight lines, outlines that return to their first point are closed (the window frames in Bonsai's plan symbols lost one side), and points that no segment uses are left out. A curve whose segments use an unreadable point or index is not drawn, and neither is a fill with such a curve as its outer boundary.

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - The retained engine copies a typed array from the caller (the `ids` of a retained run, a byte array it rejects) by its internal length. A `length` property defined on the array itself no longer matters.

- [#14494](https://github.com/LTplus-AG/ifc-lite/pull/14494) [`d84c8c1`](https://github.com/LTplus-AG/ifc-lite/commit/d84c8c1a783bc2c9f6afc24cb4fc86043f37faa1) Thanks [@louistrue](https://github.com/louistrue)! - An apostrophe that is not doubled, as in `'Bob's.ifc'`, no longer hides records from the scan for very large IFC files. In the file header it made the scan miss every entity, and the viewer could not open the file. In the data it merged entities up to the next such apostrophe with nothing reported.
  
  Now a header whose last `ENDSEC;` begins a line loses nothing to one. In the data the entity that holds it is left out and counted in `truncatedRecordCount`. If the apostrophe stands right before the closing quote (`'Smiths''`), every entity up to and including the next one with a string is left out too, for a count of one: the count is of refusals, not of lost entities. The viewer reads the entities behind a damaged one.

- [#14496](https://github.com/LTplus-AG/ifc-lite/pull/14496) [`cb59525`](https://github.com/LTplus-AG/ifc-lite/commit/cb59525d3102c4d2b34841f6d132f34db86f1287) Thanks [@louistrue](https://github.com/louistrue)! - An opening that two `IfcRelVoidsElement` records relate to the same host is now cut from it once. Before, the host's opening list named it twice and the second cut ran against a wall the first had already opened.

- [#14125](https://github.com/LTplus-AG/ifc-lite/pull/14125) [`b429d4e`](https://github.com/LTplus-AG/ifc-lite/commit/b429d4e4d635b32057d394de094b73080ddeabf8) Thanks [@louistrue](https://github.com/louistrue)! - Opening cuts: refuse triangles, bowties and non-finite corners as four-point rectangle profiles; defer the parametric rectangle cut on a non-finite or misplaced box instead of cutting a full-wall slot; keep interior faces whose parity ray grazes a host corner and bound the shard sweep's component check; keep sub-micrometre pockets from being translated off their floor; read the flush band at every corner of a turned cutter frame; check depth-edge vertex indices for 32-bit overflow.

## 18.0.0

### Major Changes

- [#14212](https://github.com/LTplus-AG/ifc-lite/pull/14212) [`bbef76c`](https://github.com/LTplus-AG/ifc-lite/commit/bbef76cb07ec6bab6c6938be9ffadd22a4d25443) Thanks [@louistrue](https://github.com/louistrue)! - Swept-disk analytic export (`extractSweptDiskDescriptions`, and the definition and rebar-schedule views built on the same walk) now refuses a disk whose radius cannot be represented in metres. A radius or inner radius that the model length unit overflows to infinity or underflows to zero used to be published, as a non-finite (JSON `null`) or zero `Radius`. Now the product is omitted and a `product #…, solid #…: disk radius is not representable in metres` diagnostic is reported. A world radius that the occurrence scale underflows to zero, or that collapses the annulus, is now `Unsupported` instead of a `Complete` zero-radius disk.
  
  `calibrateAppearancePlane` no longer rejects a raster whose top-left corner lies a fraction of a millimetre from the first measured point on a georeferenced anchor. Before, it raised a "coordinate precision" error there, while a corner exactly on that point was accepted.

- [#14174](https://github.com/LTplus-AG/ifc-lite/pull/14174) [`7bc37f0`](https://github.com/LTplus-AG/ifc-lite/commit/7bc37f0f5cdc23d5cf7f9468544be2bfae305e9b) Thanks [@louistrue](https://github.com/louistrue)! - Appearance planning now sees the same surface colours as model loading and refuses inputs it used to accept but could not write correctly.
  
  Breaking: some inputs that used to return a plan now throw.
  - `planAppearance` with the Preserve policy throws when `sourceRevision` is longer than 4096 bytes. The evaluated-occurrence policy already did this.
  - `planPageAppearance` and `planMeshTransfer` throw when the source `IfcSurfaceStyle.Side` is not an `IfcSurfaceSide` value, or when its `Styles` list holds something other than a reference. These used to be written into the authored style as a reference or a number, or dropped without notice.
  - A single-colour `IfcIndexedColourMap` now gives the source surface its real colour and opacity in appearance planning. A translucent one is refused, like any other translucent untextured surface. An evaluated conversion that would lose the colour also fails its colour check now, where it used to drop the colour silently.
  
  Other changes:
  - A layer label that the host writer would read as a STEP token, such as `\u{feff}[#123](https://github.com/LTplus-AG/ifc-lite/issues/123)`, now excludes the product. A label like `#abc` is accepted.
  - A texture index written as a REAL (`3.`) excludes the product. The renderer already ignores that map.
  - A PDF fill plan made with a conversion clip now includes the clip in `requestSha256`. Plans without a clip keep their digest.
  - A source `IfcSurfaceStyle` with no `Side` (`$`) is now written with `.BOTH.`. `Side` is mandatory, and `$` used to be copied through.

- [#14175](https://github.com/LTplus-AG/ifc-lite/pull/14175) [`e6beae0`](https://github.com/LTplus-AG/ifc-lite/commit/e6beae0d423ab3136bb78e40fd59718dabb44134) Thanks [@louistrue](https://github.com/louistrue)! - `diffCreateSidecar` (the JSON-text sidecar creator in `@ifc-lite/wasm/diff`) now handles malformed input the same way as `diffCreateSidecarValue` and the TypeScript creators. Each change below can make a call that used to return a sidecar throw, so this is a major bump:
  
  - Duplicate claims are now detected by the `JSON.stringify` of the claim tuple. A non-string key (a number, `null`, a missing field or a list) no longer counts as a duplicate of an empty-string key, so it is no longer dropped. It now reaches validation and throws.
  - A non-iterable lineage `deleted` (an object, number or boolean) throws instead of being treated as `[]`. A string `deleted` is spread into its code points, as `[...deleted]` does.
  
  Two other changes accept input that used to throw:
  
  - A falsy lineage `shares` (`null`, `false`, `0`, `""`) is dropped instead of being rejected.
  - A string `base` or `head` list is spread into its code points.

- [#14185](https://github.com/LTplus-AG/ifc-lite/pull/14185) [`fd8eb9b`](https://github.com/LTplus-AG/ifc-lite/commit/fd8eb9b2a2816e0b436e02f64f54c3641c54f9b4) Thanks [@louistrue](https://github.com/louistrue)! - `exportGlb` now throws an error starting with `SERIALIZATION_FAILED` where it used to return a GLB, for a model whose elements sit so far apart (about 1e39 m) that a baked position or an instanced occurrence matrix leaves the 32-bit float range. Such GLBs carried `null` accessor bounds or node matrices, which the glTF schema rejects. This holds for models of every size, including the 64 MB+ ones that take the bounded path. glTF export also returns `TOO_LARGE` instead of panicking when its binary buffer passes 4 GiB.

- [#14104](https://github.com/LTplus-AG/ifc-lite/pull/14104) [`23cd2b6`](https://github.com/LTplus-AG/ifc-lite/commit/23cd2b6cab06c305f235d36c223f4105a2cbf6d2) Thanks [@louistrue](https://github.com/louistrue)! - LandXML alignments now refuse inputs that previously loaded with silently wrong data, which makes some formerly accepted files and probe calls throw:
  
  - **Breaking:** a duplicate `<Alignment><Start>`, or a second `<PntList2D>`/`<PntList3D>` in one `<IrregularLine>`, now fails the whole LandXML document load (`parseLandXmlSourceBytes` and friends, terrain included) instead of silently keeping the last value.
  - **Breaking:** station-equation validation now uses a tolerance scaled by the internal station instead of an absolute 1e-9. Consecutive equations whose ± tolerance boundary windows overlap (closer than twice that tolerance) are refused as ambiguous (`LXMLA207`) by the probe and station endpoints, while equations sitting on the alignment start/end within that tolerance at stations around 1e8 and above are now accepted, and an authored `staBack` is accepted only when the inverse lookup's own arithmetic lands on that equation within the lookup slack, so every accepted `staBack` round-trips.
  - Station mapping (distance to label) likewise scales by the internal station and decides before/on/after an equation from one signed difference, so boundaries at large stations are no longer missed and a point just before an equation is never mapped onto its ahead axis. The inverse lookup (label to distances) scales each span endpoint test by the label and its span's display origin, the candidate and that endpoint only, so large labels no longer report a false station gap and a distant span endpoint cannot hide a gap; a label within that tolerance of a boundary resolves to the boundary (so a label near a span whose display origin is ~1e9 resolves within ~1e-3), and a hit is kept inside its own station span. Two hits merge into one match only when both sit, within their own error, on the equation their spans share, so a far `staStart` or endpoint never merges two real matches. A label whose difference from the display origin overflows is a station gap.
  - Clothoid validation refuses non-finite (NaN) endpoint/PI residuals (`LXMLA216`/`LXMLA217`) instead of passing them.
  - Render sampling no longer overflows for very long primitives.

- [#14177](https://github.com/LTplus-AG/ifc-lite/pull/14177) [`3658eee`](https://github.com/LTplus-AG/ifc-lite/commit/3658eee4b8b5ed4ba0e1630d2304686f30cf7e5c) Thanks [@louistrue](https://github.com/louistrue)! - LandXML cross-section parsing now refuses a few inputs it used to load with missing data, so some files that loaded before now throw from `parseLandXmlSourceBytes` and friends (streamed import included):
  
  - **Breaking:** a `<CrossSectSurf>` whose `name` is blank is now refused like one with no `name`.
  - **Breaking:** a `<CrossSectPnt>` with no coordinates now needs a `pntRef` that isn't blank. A blank `pntRef=""` used to produce a point with neither.
  - **Breaking:** `<CrossSectPnt>` text now counts as empty only when it contains nothing but XML (ASCII) whitespace, which is the same rule its coordinates are split by. A lone `&#xA0;` is now refused as a non-numeric coordinate. Before, it was read as no coordinates.
  
  Other LandXML fixes that change output without refusing anything:
  
  - A `<Surface>` with more than one `<Definition>` (the schema allows up to three) now loads as an unsupported, unrendered surface with a warning. It keeps the first `Definition`'s attributes and every TIN definition's points and faces. Before, the last `Definition` decided its type and attributes, so for example a TIN followed by a GRID definition came out as a GRID. This also means a GRID followed by a TIN definition, which used to render as that TIN, is no longer drawn. The file's other surfaces are unaffected.
  - A `Boundary`, `Breakline` or `Contour` now takes its `kind` only from its own subtype attribute (`bndType`, `brkType` or `contType`). A stray `bndType` on a `Breakline` no longer replaces its `brkType`, which used to make a faceless TIN reject a standard breakline.
  - Surface, `Definition`, plan-feature, parcel and pipe-network properties now keep attributes whose names merely start with `xmlns` (such as `xmlnsTag`). Only real `xmlns` / `xmlns:*` namespace declarations are dropped.
  - Clockwise arc sweeps are now computed from their own angle difference. A very short clockwise arc no longer loses precision or collapses to zero, a counter-clockwise sweep stays below one full turn, and a zero sweep keeps its rotation's sign.

- [#14202](https://github.com/LTplus-AG/ifc-lite/pull/14202) [`6b77815`](https://github.com/LTplus-AG/ifc-lite/commit/6b77815e57c0a7c44bd852276324c7b080f7d428) Thanks [@louistrue](https://github.com/louistrue)! - `IfcAPI.preparePdfVectorPage` can now throw an error on previously accepted pages when checking closed dashed strokes exceeds the shared page work budget. Catch the preparation error and stop before planning that page. Paints outside the conversion clip do not consume this seam-check budget.
  
  On successful preparation, review the new fidelity report before calling `IfcAPI.planPdfFillAnnotation`. Pages previously classified as exact can now report `dashTopology`. If the report lists visible omissions, obtain the user's acceptance and pass the new report digest when planning.
  
  Preparation now detects coincident caps when an expanded dash wraps a closed path and returns to its start, including PDF 2.0 seams and PDF 1.x endpoints that coincide after snapping or coordinate rounding. A long unused gap cannot close a real opening. Preparation also reports degenerate closed dashes that PDF draws as round dots. The annotation description and provenance now explain `dashVersion` and `dashTopology` in words.
  
  Planning charges round joins once and skips unnecessary occlusion work after the bottom paint and redundant closing vertices. This reduces `geometryWork` and can allow pages that previously exceeded the planning budget.

- [#14191](https://github.com/LTplus-AG/ifc-lite/pull/14191) [`a616b5f`](https://github.com/LTplus-AG/ifc-lite/commit/a616b5fccfa944565b5c9b628cb46391ace8d6ad) Thanks [@louistrue](https://github.com/louistrue)! - `SpacePlateHandle.addFace` now refuses a ring of more than 16,384 vertices (the same ceiling `new SpacePlateHandle` already applies to wall segments) and throws an error named `TooManyVertices`. Before, an oversized ring was accepted, and because the ring's simplicity check compares every pair of edges, a large convex ring could block the thread for minutes. The limit does not affect rings at or under it. This is `major` only because a call that used to return now throws for oversized input. No first-party code calls `addFace`.
  
  `SimplifiedMeshes` getters (`renderPositions`, `localPositions`, `elementIds` and the other typed-array columns) now copy each column once, from wasm memory into the returned typed array, instead of first cloning it on the Rust heap. Their types and values are unchanged.

- [#14211](https://github.com/LTplus-AG/ifc-lite/pull/14211) [`0a35847`](https://github.com/LTplus-AG/ifc-lite/commit/0a35847b386ac645712a2082f15683b23a11b317) Thanks [@louistrue](https://github.com/louistrue)! - `SpacePlateHandle.addFace` now refuses a ring that touches itself at a point (a pinched bowtie, a vertex lying on another edge, an edge doubling back along its neighbour) with `InvalidPolygon`. Before, such a ring was accepted and became a room whose boundary met itself. Code that drew such rings now gets an error.
  
  Other space-plate fixes change results without a new error. `splitFace` from a vertex the room's boundary passes twice (the end of a wall tying an island to the outline) now leaves on the side the cut runs into, so both pieces keep their real areas. `netOutline(face, true)` and `gapBoundary(face, factor < 0)` fall back to the original outline if an inset inverts, crosses itself or places a corner outside the room. A valid jog between walls of different thickness still insets, and corners can stay on zero-thickness walls. `findVertexNear` with a negative tolerance finds nothing. When a wall crossing snaps onto a nearby existing node, the wall's pieces are chained in their real order and no longer fold back.

- [#14477](https://github.com/LTplus-AG/ifc-lite/pull/14477) [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29) Thanks [@louistrue](https://github.com/louistrue)! - An edit can no longer give a room in a space plate more than 16,384 corners ([#14200](https://github.com/LTplus-AG/ifc-lite/issues/14200)). A call that would do so now throws an error whose `name` is `TooManyVertices`, and the plate stays as it was:
  
  - `@ifc-lite/wasm`: `SpacePlateHandle.addFace`, `splitEdge`, `mergeFaces` and `removeEdge`.
  - `@ifc-lite/create`: `applyLayoutOp`, for `split` and `remove`. `storeyFootprintFaceInStore`, when the storey's rooms, merged into one outline, have more corners than that; leftover inner walls count too.
  - `@ifc-lite/sdk`: `roomCommand`, for `footprint` and `edit`, now rejects in the same cases.
  
  These calls used to return for such a room, so handle the error: check `error.name === 'TooManyVertices'`, keep the plate, and tell the user to simplify the outline or to keep the wall between the two rooms. A room with up to 16,384 corners stays valid, but a `split` adds a corner for each end that lies on a wall between two corners. A room with 16,383 or 16,384 corners can therefore not be cut from one such point to another.
  
  In Rust, `SpacePlate::add_face`, `split_edge`, `merge_faces` and `remove_edge` return the new variant `EditError::TooManyVertices`. Add it to any exhaustive `match` on `EditError`.
  
  The viewer names the reason in the user's language when it refuses a layout edit or a footprint because of this limit.

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - CLI users should pass a supported target to `convert --schema`. For `export --format ifc`, `export --format step`, and `merge`, omit `--schema` to use the default. All four commands exit with status 1 before writing output if the explicit schema is blank or unrecognized.
  
  For SDK and export package callers, omit `schema` when you do not need a specific target. Validate explicit targets with `validateStepTargetSchema` from `@ifc-lite/data` and handle errors before starting an export.
  
  For WASM callers, omit a target by passing the empty string to `exportStep` or `exportMerged`. Handle exceptions for unsupported nonempty targets, including whitespace-only strings.
  
  Accept revision identifiers in typed export options. Native IFCX conversion honors requested IFC4 revisions and supports a validated `nativeSchema` fallback for mixed inputs.
  
  Fail closed on unsupported explicit STEP export target schemas before producing any output across both Rust/WASM and TypeScript surfaces:
  
  - `@ifc-lite/data`: export `validateStepTargetSchema` (the TypeScript twin of Rust `file_schema::validate_target_schema` backed by `SchemaFamily::of_file_schema`) and make `fileSchemaIdentifier` ASCII-case-insensitive on `IFC4X3`.
  - `@ifc-lite/wasm` & Rust `ifc-lite-export`: validate explicit target schemas before allocating buffers or writing bytes across `exportStep` / `exportMerged` and all `export_step*`, `export_step_with_log*`, `export_step_json`, and `export_merged*` entry points.
  - `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`: enforce the same runtime validation on `StepExporter` (`export`, `exportAsync`, `exportPropertiesOnly`), `exportToStep`, `MergedExporter` (`export`, `exportAsync`, `exportBlobAsync`), `exportIfcxToStep`, `bim.export.ifc` (headless and viewer backends), and CLI `export --format ifc|step --schema`, `convert --schema`, and `merge --schema`.
  
  Passing an unrecognized or blank explicit target schema now throws before producing output instead of falling back to `IFC4` (or silently ignoring the target). Implicit re-exports (`undefined` / `None` / `""` on the WASM ABI) continue to preserve the exact source `FILE_SCHEMA`, and supported families, standard `_ADD`/`_TC`/`_RC` revisions (including `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip contracts are preserved.

- [#14123](https://github.com/LTplus-AG/ifc-lite/pull/14123) [`3550b53`](https://github.com/LTplus-AG/ifc-lite/commit/3550b5322daba3bf69ca67b1fd93aadf35116306) Thanks [@louistrue](https://github.com/louistrue)! - Harden several Rust edge cases behind the WASM build. **Breaking for malformed input:** COLLADA/KMZ export (`exportKmzFromMeshes`) now throws `MALFORMED_MESH_INPUT` for meshes whose coordinates lie beyond the f32 range, where it previously returned a KMZ containing `inf` (it also no longer overflows when centring huge bounds). Compact geometry encoding now refuses meshes whose bounds exceed the integer lattice instead of overflowing. Panic-location scrubbing drops the username from case-insensitive Windows home paths such as `c:\users\…`, keying on the last home segment so an earlier home-like directory cannot shield it. HBJSON adjacency no longer pairs faces whose derived normal or area overflows (finite vertices far beyond any real model).

### Minor Changes

- [#14209](https://github.com/LTplus-AG/ifc-lite/pull/14209) [`fc285f1`](https://github.com/LTplus-AG/ifc-lite/commit/fc285f1268b6c574b339b4240279d0ceb75ddb2f) Thanks [@louistrue](https://github.com/louistrue)! - The parametric slice now evaluates with ifcx-param 0.4.0, which adds the `polygon` profile, the `revolve` solid and profiles placed by their own `at`. An input value outside its `range`, `step`, `allowed` or `steps` is now an evaluation error; it evaluated before. Work that an evaluator watchdog stops reports `pending`, and limit, slot and unresolved mesh failures carry their error code. The `path` of a `load-error` now starts with `#`, as the path of an evaluation error does. The bundled `param-slice.ifcx` sample is rebaked; only the evaluator version in it changes.

- [#14197](https://github.com/LTplus-AG/ifc-lite/pull/14197) [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a) Thanks [@louistrue](https://github.com/louistrue)! - Add shared Rust/WASM CityJSON, CityGML 1/2, height-grid seam stitching, 3D building massing, bounded corridor planning, received-terrain subtraction, neighborhood solar/shadow occlusion, and IFCG geoid/control certification engines.
  
  CityGML keeps source surface numbers stable when it rejects an earlier polygon or encounters a repeated XLink. Height grids now check temporary triangle storage against the byte limit before allocation. Overlap checks reject oversized spatial indexes and enforce a limit of 50 million candidate pairs per shape, including on 32-bit WebAssembly.
  
  Building massing handles dense convex footprints without quadratic ear clipping and limits work on complex rings. It rejects walls that collapse to zero height and measures foundation depth below ground while preserving deeper basements. Rejected metadata properties no longer consume the value budget of later properties.

- [#14503](https://github.com/LTplus-AG/ifc-lite/pull/14503) [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c) Thanks [@louistrue](https://github.com/louistrue)! - A large file loaded in the browser through the sharded pre-pass now colours an element from its type's material when the element has no material of its own, the same as every other load path. `finalizePrepassStyles` and `finalizePrepassStylesFromSource` take the `IfcRelDefinesByType` spans as a new optional last argument, `definesByTypeSpans`; without it they behave as before.

- [#14186](https://github.com/LTplus-AG/ifc-lite/pull/14186) [`5c5ff9a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5ff9ab166af4ef950bbf8598440c4a76fd7e08) Thanks [@louistrue](https://github.com/louistrue)! - Add the `@ifc-lite/wasm/solar` entry point for solar analysis.

### Patch Changes

- [#14195](https://github.com/LTplus-AG/ifc-lite/pull/14195) [`f60c21e`](https://github.com/LTplus-AG/ifc-lite/commit/f60c21ef9b995940e30858d62977807ce9570121) Thanks [@louistrue](https://github.com/louistrue)! - Advanced-face geometry fails closed where it drew the wrong shape: curve-bounded planes refuse a hole that leaves a concave outer boundary or holds part of it, and a boundary with a NaN gap or height; B-spline surfaces refuse a missing, negative or fractional degree; a band between two rings round a closed B-spline surface is cut around a hole across its seam instead of drawing the hole closed, and a hole spanning a full period or more falls back to the counted untrimmed grid; and a B-spline face whose loop edges split past twice the admitted loop points keeps its counted untrimmed grid.

- [#14322](https://github.com/LTplus-AG/ifc-lite/pull/14322) [`c11c5d7`](https://github.com/LTplus-AG/ifc-lite/commit/c11c5d79ba7e87f6d34b0dd356436f05af36fe14) Thanks [@louistrue](https://github.com/louistrue)! - Clash checks now count skipped candidate pairs in batches after reaching the pair limit. The viewer can check for cancellation between batches. The accepted pairs and their order stay the same.

- [#14334](https://github.com/LTplus-AG/ifc-lite/pull/14334) [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 downgrade now fills OwnerHistory even when a STEP comment contains punctuation around the record header. When the export has no owner history to reuse, the warning counts those records too.

- [#14161](https://github.com/LTplus-AG/ifc-lite/pull/14161) [`96771b4`](https://github.com/LTplus-AG/ifc-lite/commit/96771b487088fbb666ba8978aa930e50097edbc4) Thanks [@louistrue](https://github.com/louistrue)! - Refuse coordinate lists whose points are not three values long, or that hold no points at all, instead of shifting every later vertex. Build the shared styled-item lookup the same way whichever decoder mode builds it first. Re-resolve the length and plane-angle unit scales cached by a lossless read after the decoder switches to strict, and read the geometric context precision the same way in every decoder mode. Georeferencing now matches the TypeScript parser: a short or subnormal X-axis direction keeps its rotation, `map_to_local` inverts a small or subnormal axis scale exactly, a lone XAxisAbscissa or XAxisOrdinate means no rotation, the IfcSite fallback no longer carries a native CRS's WKT or MapUnit details, and MapUnit prefixes and blank unit names are read the same way the TypeScript parser reads them.

- [#14227](https://github.com/LTplus-AG/ifc-lite/pull/14227) [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8) Thanks [@louistrue](https://github.com/louistrue)! - Two malformed-input readings now follow the documented rules. A record whose type is `DATA` before `ISO-10303-21;` (for example `[#7](https://github.com/LTplus-AG/ifc-lite/issues/7)=DATA('x');`) no longer hides the header's `FILE_SCHEMA` from the schema reader: it ends the header only where the entity scanner already takes the `DATA` section to start. And `IfcRelDefinesByProperties.RelatingPropertyDefinition` reads references out of a typed value only when it is `IFCPROPERTYSETDEFINITIONSET`: a typed value of another type round one reference, such as `IFCLABEL([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))` or `IFCOTHERSET([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`, names no property definition, as `IFCOTHERSET(([#20](https://github.com/LTplus-AG/ifc-lite/issues/20)))` already did, and neither does a typed value inside the definition set (`IFCPROPERTYSETDEFINITIONSET(IFCLABEL([#20](https://github.com/LTplus-AG/ifc-lite/issues/20)))`). A plain set whose first member is a string, such as `('x',[#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`, still reads `[#20](https://github.com/LTplus-AG/ifc-lite/issues/20)`. This holds in the WASM decoder and in the parser's `propertyDefinitionRefsOfValue` and byte reader alike.

- [#14167](https://github.com/LTplus-AG/ifc-lite/pull/14167) [`af2d064`](https://github.com/LTplus-AG/ifc-lite/commit/af2d0645c6d243f554e562301215f1012ca8d3b9) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: smooth normals leave out triangles with a NaN or infinite position instead of spreading NaN to their neighbours' normals; the polygonal half-space difference check refuses results with non-finite positions and no longer rejects one `f32` rounding step at large site offsets; consolidation treats a NaN ring as noise, keys its kept sub-results on unit scale and use, and drops duplicate fold-support work.

- [#14363](https://github.com/LTplus-AG/ifc-lite/pull/14363) [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879) Thanks [@louistrue](https://github.com/louistrue)! - Include type-owned `IfcTypeObject.HasPropertySets` property definitions (within `WORK_BUDGET`) when `collectRelatedEntities` is called with `IfcRelDefinesByProperties: true`, and narrow omitted `HasPropertySets` references in `StepExporter` across source, rewritten, and overlay-created type records (collapsing empty lists to `$`). Selected STEP exports (`StepExporter` `subsetEntityIds` and `exportAnonymizedSubset`) no longer emit dangling references for retained, omitted, or truncated type-owned property definitions, while redaction when property retention is off stays unchanged.
  
  The WASM STEP mutation-log writer also removes references to deleted type property sets while preserving STEP comments and unrelated representation maps.

- [#14106](https://github.com/LTplus-AG/ifc-lite/pull/14106) [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets with one dangling member reference now keep their resolvable members in data exports instead of disappearing. Empty enumerated and list property values export as absent instead of an empty string, typed values such as `IFCLABEL($)` no longer render as internal debug text, and property references to classes removed in IFC4X3 (for example `IfcDoorStyle`) now show the target's name.
  
  The server's data model also resolves classification and document associations by target type: a classification association that points directly at an `IfcClassification` now reports its name, and a target of any other type no longer reads unrelated fields. Unnamed quantity sets are kept. The data-model cache moves to `v11`, so tables cached before this change are rebuilt on the next request.

- [#14154](https://github.com/LTplus-AG/ifc-lite/pull/14154) [`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee) Thanks [@louistrue](https://github.com/louistrue)! - `identityMapFromSuccessors` now keeps every distinct accepted `(base, here)` pair. Before this fix, it deduplicated on a NUL-joined signature, so pairs such as `("a\0b", "c")` and `("a", "b\0c")` collided and the second was silently dropped ([#14148](https://github.com/LTplus-AG/ifc-lite/issues/14148)). Repeated identical pairs still collapse to the first occurrence, and output order is unchanged.

- [#14172](https://github.com/LTplus-AG/ifc-lite/pull/14172) [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion now treats STEP comments as whitespace in more readers. A comment before a record's `=` no longer stops enum reconciliation or the IFC2X3/IFC4 required-slot fill and count from finding the record. A comment around an enum member no longer lets a member the target lacks pass through. The IFC2X3 one-product-per-placement pass and the IFC4X3 grid frame read commented references, lists, numbers and `SameSense`. An edit that names the axes of an intersection that had none now gives it its owning grid. The IFC2X3 georeference downgrade now reads a commented `ConversionFactor` value instead of refusing the file, including when the value spans a line break. The TypeScript required-slot count now reads `$` with the shared linear trivia reader: a literal between comments is no longer taken for `$`, and long runs of comments no longer backtrack exponentially. Both writers agree that `#/*c*/5` is no reference and that a list holding only comments is empty. No export that used to succeed now throws.

- [#14116](https://github.com/LTplus-AG/ifc-lite/pull/14116) [`062185f`](https://github.com/LTplus-AG/ifc-lite/commit/062185faacfab981e22084506e4ed0a79799c47c) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: extrusions refuse a depth or profile point the f32 mesh cannot hold (NaN, infinite, or past `f32::MAX`); side walls stay outward-facing at survey-scale profile coordinates; tapered extrusions keep correctly facing walls for a loop that collapses to a point at either end and for pinched edges, keep every corner of a loop lofted to a collapsed loop with more vertices, and refuse loops whose perimeter, or output, is not finite; the near-coplanar facet weld and post-cut vertex canonicalization no longer let NaN vertices overwrite or alias finite ones, and the weld anchors only on finite vertices its facets use; and a retained prism accepts a direction whose squared length overflows.

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - Downgrading IFC4X3 concrete facilities (`IfcBridge`, `IfcRoad`, `IfcRailway`, `IfcMarineFacility`) to IFC4 or IFC2X3 now reconciles attributes by name into the 12-attribute `IfcBuilding` layout instead of leaving the source `PredefinedType` enum in `ElevationOfRefHeight` and omitting `ElevationOfTerrain` and `BuildingAddress`. Shared `GlobalId`–`CompositionType` attributes (preserving `ObjectType` unchanged) and relationships survive, target-only elevation and address slots are written `$` (allowing IFC2X3 required-slot fills such as `CompositionType` to run on the full record), and populated dropped `PredefinedType` values are reported through export warnings, Rust `attribute_values_dropped`, and `analyzeConversionLoss`.

- [#14327](https://github.com/LTplus-AG/ifc-lite/pull/14327) [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930) Thanks [@louistrue](https://github.com/louistrue)! - When exporting IFC2X3 georeferencing, both writers now require an IfcMeasureWithUnit record when deriving a scale from a conversion factor. They refuse the conversion if the reference points to an unrelated record with similar fields.

- [#14098](https://github.com/LTplus-AG/ifc-lite/pull/14098) [`0929b98`](https://github.com/LTplus-AG/ifc-lite/commit/0929b981e46b212780cb4856a7a3ecd6ca26c0ea) Thanks [@louistrue](https://github.com/louistrue)! - GLB export stays glTF-valid at its edges: quantized meshes of exactly 65,536 vertices use 32-bit indices instead of writing the banned 65535 index, material alpha is clamped to 0..1, an oversized GLB returns `TOO_LARGE` instead of panicking, and loaded meshes whose origins place a vertex beyond 32-bit float range are refused as malformed input.

- [#14117](https://github.com/LTplus-AG/ifc-lite/pull/14117) [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031) Thanks [@louistrue](https://github.com/louistrue)! - Read `IfcGridAxis` curves written as `IfcIndexedPolyCurve`, the form Revit's IFC4 export uses. `parseGridAxes`, `parseGridLines`, `parseSymbolicRepresentations` and `extractGridAxesForStorey` previously skipped these axes, so such a model showed no grid.

- [#14101](https://github.com/LTplus-AG/ifc-lite/pull/14101) [`4c623fc`](https://github.com/LTplus-AG/ifc-lite/commit/4c623fc7db825b71f27dec7901be6a2652710323) Thanks [@louistrue](https://github.com/louistrue)! - LandXML import refuses or keeps data it used to lose or misread. In the streamed import (`createLandXmlTinStreamSession`), `drain` returns the events it already took off the queue when the next one is larger than the budget, instead of dropping them with the error, and `finishCursor` called while output is still pending is a recoverable "drain first" error that leaves the input open, instead of ending the input early. A `PntList2D`/`PntList3D` past the vertex limit is refused as `LimitExceeded` in a parcel too, instead of keeping the parcel as preserved-only. A `<Location>` inside a `<Parcel>` no longer aborts the whole file, and an empty `<CgPoints/>` outside the point scopes no longer clears the scope later `pntRef`s resolve in.

- [#14325](https://github.com/LTplus-AG/ifc-lite/pull/14325) [`853884d`](https://github.com/LTplus-AG/ifc-lite/commit/853884d4e86e4a4de78400ae62838b1c18e8d8b1) Thanks [@louistrue](https://github.com/louistrue)! - LandXML imports avoid copying a whole terrain surface before triangulation. Streaming and whole-document readers now use the same work allowance for plan references.

- [#14194](https://github.com/LTplus-AG/ifc-lite/pull/14194) [`824abc3`](https://github.com/LTplus-AG/ifc-lite/commit/824abc37b7bbaaf46705ba4cb28b5efb010c55d8) Thanks [@louistrue](https://github.com/louistrue)! - Streamed LandXML import (`createLandXmlTinStreamSession`) now stops alignment display sampling at the first curve or spiral that would take it past the 250,000-point budget, as the whole-document path already did. Before, it kept sampling the segments after that one, so a malformed curve further along could still produce an `alignment_render_refusal` record the whole-document render data never contained. The `alignment_render_truncated` record is unchanged and still reports `true`.
  
  The streamed plan records now share one alias resolver across the document, so a long `pntRef` chain is walked once rather than once per record. Streamed records no longer allocate a JSON copy just to measure their size. Faceless TIN synthesis adds its generated points only when it also adds the faces. None of these three changes alters the output.

- [#14102](https://github.com/LTplus-AG/ifc-lite/pull/14102) [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771) Thanks [@louistrue](https://github.com/louistrue)! - Map-conversion normalization (the Cesium ion compatibility export) now refuses more inputs it cannot carry exactly. Before, these were normalized silently. Both the rigid and the scaled path refuse structural analysis models and structural loads or reactions (`IfcStructuralAnalysisModel`, `IfcStructuralActivity`), as they already refused `IfcStructuralItem`. The rigid path also refuses an entity that references a placement under the edited root when no product places that placement, because such a placement moves with the root. A leftover placement that nothing references is still accepted. The scaled path now does what the rigid path already did: it refuses a map whose SourceCRS is not in `IfcProject.RepresentationContexts`, a represented product with no `ObjectPlacement`, and a model with no placed product and no type geometry. It also leaves an unplaced, unrepresented product (such as an unplaced `IfcSite`) without a placement instead of creating one. An uninstantiated type `IfcRepresentationMap` must have an `IfcAxis2Placement` `MappingOrigin`. Every refusal is still atomic, with a warning and no patches.

- [#14114](https://github.com/LTplus-AG/ifc-lite/pull/14114) [`9ffd4db`](https://github.com/LTplus-AG/ifc-lite/commit/9ffd4dbc69df6560832a7cb30816605afd557330) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: harden placement and fingerprint arithmetic against malformed and extreme input. A `PlacementRelTo` naming an `IfcGridAxis` is now refused whether or not the placement memo is warm, an `IntersectingAxes` entry that is not an `IfcGridAxis` can no longer read or overwrite another placement's memoised world, and a wrong-type `IfcGridPlacement.PlacementLocation` is refused as unsupported rather than missing. Grid axes and placement directions with huge finite ratios keep their offsets and orientation instead of collapsing to zero or NaN, the site heading is `None` for a non-finite axis and scale-invariant otherwise, parametric profile centring no longer overflows at extreme coordinates, the geometry fingerprint no longer overflows `i128` on extreme triangles, and `GeometryHasher::volume` returns `None` instead of `NaN` for non-finite positions ([#14048](https://github.com/LTplus-AG/ifc-lite/issues/14048)).

- [#14165](https://github.com/LTplus-AG/ifc-lite/pull/14165) [`7500cd3`](https://github.com/LTplus-AG/ifc-lite/commit/7500cd3d18beecbb981d19183b21ca87fe78a6ba) Thanks [@louistrue](https://github.com/louistrue)! - A boolean failure whose result is an empty mesh produced without consulting the CSG budget (such as an unsupported first operand) is now reported once per representation item. Before, structurally identical items on different products reported one failure between them ([#14149](https://github.com/LTplus-AG/ifc-lite/issues/14149)). Every other boolean failure keeps exactly its previous counting. Known limit: an item instance shared between a product that meshes and a product that meshes nothing is still counted 0 or 1 times depending on schedule and element order, because a claim can be won by an attempt whose records are then discarded; before this change the same race affected every structurally identical item ([#14192](https://github.com/LTplus-AG/ifc-lite/issues/14192), [#14193](https://github.com/LTplus-AG/ifc-lite/issues/14193)). `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish ([#14150](https://github.com/LTplus-AG/ifc-lite/issues/14150)).

- [#14182](https://github.com/LTplus-AG/ifc-lite/pull/14182) [`c6d1200`](https://github.com/LTplus-AG/ifc-lite/commit/c6d12004286af228f8b85fabd097852af4ea5317) Thanks [@louistrue](https://github.com/louistrue)! - Retained face attribution no longer gives a face-set row with no plane (one whose triangles all dropped, or only zero-area slivers remain) a made-up horizontal plane, so nothing can be attributed to it. Two round caps that cross along a diameter are no longer taken for one surface, and a cap point on an arc's chord line is no longer miscounted as outside the profile. Scanning a multi-piece authored row is charged to the product's work budget, and attribution's temporary lists are charged while they exist and refunded afterwards instead of staying charged for the whole product.

- [#14318](https://github.com/LTplus-AG/ifc-lite/pull/14318) [`57504c7`](https://github.com/LTplus-AG/ifc-lite/commit/57504c7aeb78650c2727de1da1b9af4d1fedba19) Thanks [@louistrue](https://github.com/louistrue)! - Retained instance keys now distinguish optional layer and capped-volume fields explicitly. Products without either field keep their existing keys.

- [#14331](https://github.com/LTplus-AG/ifc-lite/pull/14331) [`c64e524`](https://github.com/LTplus-AG/ifc-lite/commit/c64e5243e39d3afc85873f0af69d89ef59ca8d66) Thanks [@louistrue](https://github.com/louistrue)! - Retained face attribution now checks the product budget before expanding a triangle's list of matching source faces. The budget covers both buffers during growth and releases the old one immediately after the copy.

- [#14127](https://github.com/LTplus-AG/ifc-lite/pull/14127) [`05d3576`](https://github.com/LTplus-AG/ifc-lite/commit/05d357677065e403dc92c579b102082e7222d5a0) Thanks [@louistrue](https://github.com/louistrue)! - Retained source oracles fail closed on degenerate sweeps, arcs and depths, judge georeferenced slivers from their local edges, tessellate arcs stretched by anisotropic frames to the chord height, and bound rotated type-map shapes by their vertices ([#14048](https://github.com/LTplus-AG/ifc-lite/issues/14048)). Diagnostic oracles only; no production geometry changes.

- [#14198](https://github.com/LTplus-AG/ifc-lite/pull/14198) [`1673e5a`](https://github.com/LTplus-AG/ifc-lite/commit/1673e5a3641ce800f9da1824467c6b95a117d9ff) Thanks [@louistrue](https://github.com/louistrue)! - Concave `IfcAnnotationFillArea` fills now carry normals that face their own triangles. Before, the normal could point to the back of the fill, so it was lit from behind. Meshes reused through the shared item cache are now keyed by the small-cut setting too. A Boolean item meshed with `setSkipSmallCuts(true)` is no longer reused after the setting is switched off, or the other way round. Geometry diagnostics no longer count a product with an empty failure list as a failing product.

- [#14120](https://github.com/LTplus-AG/ifc-lite/pull/14120) [`c951ba5`](https://github.com/LTplus-AG/ifc-lite/commit/c951ba5ebb3e2cb3727feb788e6a268f11e2dc09) Thanks [@louistrue](https://github.com/louistrue)! - Geometry router entry points now apply the guards their plain counterparts do. A textured face set defers to the untextured path under a refused length unit or a registered face-set processor, and a textured mapped source keeps its own-anchor rebase on native. A native mapped face set probes its referenced centre, as the local frame does. A non-finite RTC offset no longer rebases raw coordinates. The scaled mapped-item transform is refused with the length unit. Door-topology probe bounds are no longer certified for a refused unit, a registered extrusion processor, an alignment or an open cut frame. A cut root frame needs a finite inverse. Retained type-map candidate selection keeps cyclic, too-deep and broken maps for the retained walk to report. Type-map output headers are admitted under a resource account. Registered processors drain their failures in registration order on every run.

- [#14119](https://github.com/LTplus-AG/ifc-lite/pull/14119) [`fb5e526`](https://github.com/LTplus-AG/ifc-lite/commit/fb5e52602dd869230e4eafa87bd3841b08eccfe7) Thanks [@louistrue](https://github.com/louistrue)! - Scan outline and mesh simplification no longer corrupt or overflow on edge inputs. The scan outline distance transform squares indices in f64 rather than `usize`, which overflowed on wasm32 for grid sides of 65 536 cells or more. `ScanOutlineOptions::min_cells` saturates instead of overflowing when called before validation. One-edge thin-wall end caps are kept rather than discarded. The ring-crossing bucket grid stays bounded for long, thin ring spreads. In mesh simplification, NaN vertices no longer weld or cluster into geometry at the origin, NaN-measured components are never dropped as cavities, and a NaN target ratio leaves the mesh untouched.

- [#14124](https://github.com/LTplus-AG/ifc-lite/pull/14124) [`a60d349`](https://github.com/LTplus-AG/ifc-lite/commit/a60d349896118887c3c18b6f23774c2ca4a9b46e) Thanks [@louistrue](https://github.com/louistrue)! - Scan-to-BIM guards. `proposeScanElements` now refuses malformed segmentation reports (non-finite geometry, zero normals or axes, negative areas, radii or rms, arcs outside 0..=360 degrees) and `scanToModel` scales outside 1e-6..=1e6, instead of proposing elements with NaN or infinite values. Columns and walls no longer get negative heights when a floor and a ceiling closer than `levelSnapMetres` would snap their ends past each other. A floor or ceiling outline without area no longer captures snaps anywhere in the plan. A wall pair measures the same thickness whichever face comes first. Confidence is 0 rather than `null` for NaN fit statistics.
  
  `segmentScanPoints` refuses a large `normalNeighborRings` with its range error in debug builds too (the count overflowed and panicked there; release and wasm builds already returned the error), falls back to RANSAC when a ring's seed cylinder does not refit or refits to too small a share, scores voxels without normals by distance in RANSAC, reports a surface once when two fits describe it high above height 0 or with a non-zero `origin`, pools the strip-cut pieces of a wide column high above height 0, never reports a faceted column with fewer than six sides, rejects singular bend estimates instead of accepting them as flat, and keeps its point counts consistent after a voxel-budget error.

- [#14121](https://github.com/LTplus-AG/ifc-lite/pull/14121) [`0dc8362`](https://github.com/LTplus-AG/ifc-lite/commit/0dc8362623ad0fa850f79c8421a9f31b283d4125) Thanks [@louistrue](https://github.com/louistrue)! - Retained products now refuse clip geometry that cannot be measured instead of admitting it as a clean cut. They refuse an empty construction receipt as an empty result, treat a misframed or foreign-worker construction receipt as a contract breach, and keep the opening context when an opening body refuses. Budget accounting is tighter: appearance resolution is charged before it runs, surface normals hold one buffer per part, and rim-split charges are released once the pass ends. Material style names come only from the material style the colour index selected. Plane normals ignore facets with no polarity and accept non-unit source normals. Instance keys no longer split on signed zeros.

- [#14213](https://github.com/LTplus-AG/ifc-lite/pull/14213) [`4dbcf08`](https://github.com/LTplus-AG/ifc-lite/commit/4dbcf08ec078d028fb864b8af5cfb6df996de46d) Thanks [@louistrue](https://github.com/louistrue)! - The solar entry point (`@ifc-lite/wasm/solar`, not yet released) refuses a study with more than 732 civil-day spans instead of expanding each into up to 2,880 samples. The viewer sends at most one calendar year (about 368 spans). Receiver boundary simplification no longer depends on hash order, and requests are no longer deep-cloned before parsing.

- [#14415](https://github.com/LTplus-AG/ifc-lite/pull/14415) [`ba57690`](https://github.com/LTplus-AG/ifc-lite/commit/ba57690444941fa691dae91342b10597191bb9ee) Thanks [@louistrue](https://github.com/louistrue)! - Solar panel layout now places one module on a roof whose grid exceeds the candidate budget when a grid origin reaches the roof's peak yield. Grid validation accepts the producer's rounded column count. Containment rejects a setback whose area overflows ([#14190](https://github.com/LTplus-AG/ifc-lite/issues/14190)).

- [#14215](https://github.com/LTplus-AG/ifc-lite/pull/14215) [`a20e344`](https://github.com/LTplus-AG/ifc-lite/commit/a20e344fc968cd8b175ed60d891c81f850f1f379) Thanks [@louistrue](https://github.com/louistrue)! - `solarInput('surroundings', …)` reports whether the solver can build a set of surroundings, without meshing them.

- [#14264](https://github.com/LTplus-AG/ifc-lite/pull/14264) [`8a6f8dc`](https://github.com/LTplus-AG/ifc-lite/commit/8a6f8dc01860315e59a19a66b06cc000c5da2f0f) Thanks [@louistrue](https://github.com/louistrue)! - The solar `surroundings` check no longer builds the building rows that it discards, and the README states which limits it does not apply ([#14190](https://github.com/LTplus-AG/ifc-lite/issues/14190)).

- [#14103](https://github.com/LTplus-AG/ifc-lite/pull/14103) [`6988fce`](https://github.com/LTplus-AG/ifc-lite/commit/6988fcecd12a1ac4f47701692c7df04a9bd1a2ce) Thanks [@louistrue](https://github.com/louistrue)! - The native mutation-log STEP writer now replays property edits the way the viewer does ([#14048](https://github.com/LTplus-AG/ifc-lite/issues/14048)). A `CREATE_PROPERTY` or `UPDATE_PROPERTY` keeps its `unit`. A property whose value is `$` or `.U.` can be deleted. A property added after its set was deleted is written. `IfcDoorStyle`, `IfcWindowStyle` and the other `IfcTypeObject` subtypes read their own property sets, so a member delete on them takes effect. Property sets and their members are read through the session's earlier edits, so an edit after a set or member is renamed addresses it by its new name, and a created length property names no unit once the project is deleted. An edit of a predefined set (door or window lining and panel properties) is refused as read-only, as the viewer refuses it, instead of writing a second set of that name. A merged export no longer warns about dropped georeferencing edits for an empty `georefMutations: {}`.

- [#14466](https://github.com/LTplus-AG/ifc-lite/pull/14466) [`0fc28aa`](https://github.com/LTplus-AG/ifc-lite/commit/0fc28aaa561e008341d0855542174659f38c83e7) Thanks [@louistrue](https://github.com/louistrue)! - The model scan looks up a STEP type name as written before folding its case, so files that already write type names in uppercase skip that pass. Results are unchanged.

- [#14230](https://github.com/LTplus-AG/ifc-lite/pull/14230) [`696c409`](https://github.com/LTplus-AG/ifc-lite/commit/696c409348e254603d92625bf90889c78e35383b) Thanks [@louistrue](https://github.com/louistrue)! - `parseAlignmentLines` and `parseAlignmentLinesInFrame` now share a sampling budget across the file. Up to 200 alignments keep the previous limit of 5,000 segments each. Larger files share one million segments equally, with a minimum of one segment per alignment. Above one million `IfcAlignment` records, each valid axis is drawn as a single line between its endpoints. Alignments are still parsed and sampled one at a time. A sample beyond 32-bit float range now drops its segments instead of writing `Infinity` into the overlay.
  
  Error messages now name the operation or option that failed:
  
  - `planAnnotationPlane` errors say "annotation plane" (`Invalid annotation plane request: …`, `Annotation plane request exceeds the 256 KiB scope budget`, `Cannot encode annotation plane output: Annotation plane JSON exceeds 64 MiB. …`) instead of "appearance".
  - `planCapturedMesh` keeps its 64 MiB request limit, with the oversize message now `Captured mesh request exceeds the 64 MiB scope budget` (was `Captured mesh request exceeds 64 MiB`).
  - `planAppearance`, `catalogAppearance` and `planPageAppearance` oversize requests now read `Appearance request exceeds the 256 KiB scope budget` (was `Appearance request exceeds the scope budget`).
  - `exportLandXmlTerrain` names the failing `options.surfaceNames[i]` entry (`options.surfaceNames[1].name must be a string`) instead of a top-level `options.name` / `options.productId`.

- [#14099](https://github.com/LTplus-AG/ifc-lite/pull/14099) [`5f5ecf4`](https://github.com/LTplus-AG/ifc-lite/commit/5f5ecf49e821c6f03dcd99c5673eb49978b32d2c) Thanks [@louistrue](https://github.com/louistrue)! - Fix three scan defects. `scanEntitiesFast` and `scanEntitiesFastBytes` now report the right `lineNumber` for every record after a multi-line record (it used to drift low). `sparseInstallFiltered` accepts a slice that opens with a parameterised `DATA('name',(schema));` header or carries a second DATA section. `UnboundedStreamScanner` no longer counts every B-rep face, loop and bound after the first 16,384 as a truncated record. It now reports a loss when a placement it already published can no longer be rebuilt because an input was evicted, where before it left the stale transform in place without saying so.

## 17.1.0

### Minor Changes

- [#13589](https://github.com/LTplus-AG/ifc-lite/pull/13589) [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d) Thanks [@louistrue](https://github.com/louistrue)! - Support per-solid GPU tessellation flag readback during compute and GPU-side removal of rejected entities' index ranges before scene adoption.
  
  Accept an IFGP class mask at load time. Products with a solid outside the mask stay in the CPU meshing pipeline.

- [#13658](https://github.com/LTplus-AG/ifc-lite/pull/13658) [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30) Thanks [@louistrue](https://github.com/louistrue)! - Allow opt-in WebGPU tessellation for eligible IFC products with a single material colour or an authored surface finish. GPU batches preserve the selected item's colour, metallic and roughness. Products with several solid records, and extrusions whose CPU mesh would open at a nearly collinear profile vertex, stay on the CPU.

## 17.0.0

### Major Changes

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

### Minor Changes

- [#12771](https://github.com/LTplus-AG/ifc-lite/pull/12771) [`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Add `Drawing2D.annotationTexts`, a channel for authored `IfcAnnotation` text (content, height, baseline direction and box alignment). `exportToSVG` writes it as the `annotation-text` layer and `exportToDXF` as TEXT on `IFC-ANNOTATION-TEXT`; `createAnnotationTextLayer` is the shared SVG writer. The viewer fills the channel from the labels the drawing canvas already paints, so its SVG and DXF exports now carry them.
  Add `Drawing2D.annotationFills`, a channel for authored `IfcAnnotationFillArea` regions: an outer boundary with its holes and a style that is a solid colour, hatch lines (angle and spacing) or none. `exportToSVG` writes it as the `annotation-fill` layer (a hatch is one path filled by a pattern) and `exportToDXF` as closed polylines on `IFC-ANNOTATION-FILL`; `createAnnotationFillLayer` is the shared SVG writer. The viewer fills the channel from the regions the drawing canvas already paints.
  
  The symbolic extraction now says what a fill's style is: `SymbolicFillArea.style` is `none` (no usable `IfcFillAreaStyle`, drawn as its outline), `solid` (an `IfcColourRgb` or `IfcDraughtingPreDefinedColour`, pure black included) or `hatch` (`IfcFillAreaStyleHatching`, with its angle in radians in the plan frame of the ring (the annotation's placement rotation included), the perpendicular line spacing in metres, the line colour from `HatchLineAppearance` and, from an `IfcColour` beside the hatching, the `background_rgba` painted under the lines: IFC defines that colour as the hatching's background). `StartOfNextHatchLine` may be an `IfcVector` directly or its repeat-factor wrapper. A hatched fill used to arrive as opaque black and a deliberate solid black was indistinguishable from no style. The wasm `SymbolicFillArea` gains `hasSolid`, `hasBackground` and `backgroundR`/`G`/`B`/`A`. The server's symbolic and JSON response caches move to `-symbolic-v5` and `-json-v8`, so each file is parsed once more on its next request. A mirrored (flipped) plan turns its hatch lines with the region, the exports carry authored annotations but not grid tags ([#12776](https://github.com/LTplus-AG/ifc-lite/issues/12776)), the canvas anchors text like the exports, and the SVG hatch pattern is phased from the region's first boundary point like the canvas. DXF text height follows `coordinateTransform`'s scale. `AnnotationFillStyle` hatch gains an optional `background`.

- [#13183](https://github.com/LTplus-AG/ifc-lite/pull/13183) [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0) Thanks [@louistrue](https://github.com/louistrue)! - Expose `evaluateIfcxParamSlice` from `@ifc-lite/wasm/ifcx-param`. It evaluates an ifcx-param slice definition and returns the source hash, evaluation records and baked children with transferable mesh buffers. The evaluator loads as an independent WASM payload.

- [#13222](https://github.com/LTplus-AG/ifc-lite/pull/13222) [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3) Thanks [@louistrue](https://github.com/louistrue)! - Add `ClashChunkWorker` WASM API (`f64` paged broad-phase cursor and bounded chunk narrow-phase runner with Belady + soft-budget LRU BVH eviction) and back `ClashSession` with zero-clone `f32` arenas and soft-budget LRU BVH eviction (preserving `ClashSession::ingest`'s existing `f32` AABB signature).

- [#13072](https://github.com/LTplus-AG/ifc-lite/pull/13072) [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-core`; nothing in the wasm package changes. `GeoRefExtractor::extract_with_details_skipping_property_sets` reads a model's georeference from its entities and `IfcSite` alone, without the property sets (`ePSet_MapConversion`, `ePSet_ProjectedCRS` and the IFC4X3 operation sets). `GeoRefExtractor::candidate_type` and `GeoRefExtractor::scan_candidates` give the `entity_types` the extract functions take, so callers no longer copy the candidate list.

- [#13121](https://github.com/LTplus-AG/ifc-lite/pull/13121) [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84) Thanks [@louistrue](https://github.com/louistrue)! - Behind `perf.globalInstancing`: the first frame no longer waits for the global instance plan. The streaming pre-pass used to hash the content key of every job before it dispatched the first one. It now plans in doubling stages: the first 1024 jobs are hashed, planned from their own keys and dispatched at once, and each later stage is hashed while the workers mesh the one before. A key is planned from the stage at which its count reaches the gate, and it keeps its index. Members in earlier stages stay flat (fewer than eight per key). The plan still depends only on the file. The documented event order holds: `global-key-plan` still precedes the first `jobs` event, now with the first wave's (provisional) counts, and a new `global-key-plan-complete` event (`keys`, `plannedJobs`, `firstWaveMs`, `planMs`) closes the staged plan after the last planned `jobs` event (unplanned type-geometry jobs may follow); `planIndex` on each `jobs` event is unchanged (`docs/api/wasm.md`). A held pool (a source of at least 512 MiB meshed by one worker, [#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)) still delivers its first jobs only after the whole pre-pass, so its first frame still waits for the full plan. An exact load under the plan whose first arrivals are instanced only now publishes a first frame and frames the camera while it streams, as the retained kernel does; flat geometry that follows keeps that camera (and any move the user made), and the completion refit frames both unless the user moved the camera (then it updates the bounds only). Before, an all-instanced scene showed nothing framed until its stream ended.

- [#13138](https://github.com/LTplus-AG/ifc-lite/pull/13138) [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb) Thanks [@louistrue](https://github.com/louistrue)! - Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass plans content keys only for models with at most 200,000 occurrence jobs. Key hashing runs serially on the pre-pass worker and each plan stage dispatches only once hashed, so a very large model of small elements streamed at hashing speed instead of meshing speed. Past the cap the pre-pass emits its jobs exactly as with key planning off (no `global-key-plan` events, no `planIndex`), and its `prepass-columns` event carries the new optional `globalPlanSkipped: 'job-cap'` field. The geometry pool then leaves the plan unarmed (mapped-item counts included), reports it as not applied, records a `prepass.keyPlanSkipped` trace milestone, and adds the reason as `globalPlanSkipped` to its `complete` event.

- [#13176](https://github.com/LTplus-AG/ifc-lite/pull/13176) [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in `IFGP` v1 binary GPU parametric descriptor emission (`IfcAPI.setGpuParametricEnabled`, `MeshCollection.takeGpuParametric`, `PartitionedBatch.takeGpuParametric`) for standalone `IfcExtrudedAreaSolid`, `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, and `IfcSurfaceCurveSweptAreaSolid` elements. Off by default; zero change to the default CPU path.

- [#13611](https://github.com/LTplus-AG/ifc-lite/pull/13611) [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a) Thanks [@louistrue](https://github.com/louistrue)! - Rust crates: `ProcessingRequest::cancel` now also stops the entity scan, the post-scan phases, the finish join and meshing jobs already queued, and a product already meshing stops at its resource checkpoints. `ifc-lite-geometry` adds a hidden `resource::with_cancellation` that installs a request token on the current thread. The server cancels a full parse when its handler is dropped by the request timeout or a disconnect, so the admission slot frees once native geometry work stops. The parquet routes still finish their data-model extraction first. A chunk cancelled while meshing is dropped, not emitted, and its instanced occurrences with it. The `@ifc-lite/wasm` minor carries the crates' minor release; its JavaScript API does not change.

- [#13052](https://github.com/LTplus-AG/ifc-lite/pull/13052) [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16) Thanks [@louistrue](https://github.com/louistrue)! - Rust crates: depending on `ifc-lite-export`, `ifc-lite-ffi` or `ifc-lite-wasm` no longer pulls in `zip`. These crates now depend on `ifc-lite-processing` with default features off, so its `ifczip` and `native-result-cache` features stay off unless a consumer enables them. Before, `zip`'s deflate backend switched `flate2` from miniz_oxide to zlib-rs for every crate in a downstream build. `ifc-lite-export` gains an `ifczip` feature that enables `ifc_lite_processing::unwrap_ifczip`; a crate that depends on `ifc-lite-processing` directly keeps both features on by default. A crate that depends on `ifc-lite-processing` with default features off and relied on export, ffi or wasm to turn `ifczip` or `native-result-cache` on must now enable them itself. The server still reads `.ifcZIP` uploads. The `@ifc-lite/wasm` minor carries the crates' minor release; its JavaScript API does not change.

- [#12932](https://github.com/LTplus-AG/ifc-lite/pull/12932) [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded, fuel-metered, memory-capped RDF/SPARQL/SHACL rule evaluation for extensions (`semantic.evaluate` capability, `bim.semantic.evaluate()` sandbox bridge, `@ifc-lite/wasm/semantic` metered Oxigraph WebAssembly payload, bounded SHACL-to-SPARQL compiler and runner in `@ifc-lite/semantic`, and a disposable Web Worker runner in `@ifc-lite/viewer`).

- [#13170](https://github.com/LTplus-AG/ifc-lite/pull/13170) [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4) Thanks [@louistrue](https://github.com/louistrue)! - Add compact leaf-tile sparse meshing bindings (`sparseInstallFiltered`, `meshUnboundedTileSparse`, `sparseEndTile`) to `IfcAPI`. Leaf tiles mesh through the canonical `produce_element_meshes_owned_styled` pipeline with full authored `IfcStyledItem`, `IfcRelAssociatesMaterial`, and `IfcIndexedColourMap` resolution via `resolve_prepass`, preserve cross-file `IfcRepresentationMap` instancing at `count == 1` even under RTC shifts, and pack outputs into 20 B/vertex `u16` flat pages, 16 B/vertex prototypes, and 56 B instance records.

- [#13169](https://github.com/LTplus-AG/ifc-lite/pull/13169) [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4) Thanks [@louistrue](https://github.com/louistrue)! - Add `UnboundedStreamScanner`, a stateful 64-bit streaming STEP scanner for multi-gigabyte IFC files that carries full lexical state across fixed chunks, builds monotonic 64-bit entity block runs, extracts GUID/property/type/void/style/material relationship edges, resolves chunk-local placements and `IfcRepresentationMap` hints, and emits a bounded `IfcProject` -> `IfcSite` -> `IfcBuilding` -> `IfcBuildingStorey` spatial hierarchy summary.

- [#13004](https://github.com/LTplus-AG/ifc-lite/pull/13004) [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9) Thanks [@louistrue](https://github.com/louistrue)! - Add unified sparse-arena pre-pass WASM API (`sparsePrepass`) and scan-time interned type columns (`typeIndices`, `typeStrings`) on `scanEntityIndexShard`.

### Patch Changes

- [#13057](https://github.com/LTplus-AG/ifc-lite/pull/13057) [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682) Thanks [@louistrue](https://github.com/louistrue)! - Reading an IFC file now finds where its model data starts in two cases it got wrong:
  
  - A header longer than 256 KiB but under 4 MiB, without a REFERENCE section, no longer has text in its strings read as model entities. The file schema is still read from the first 256 KiB only.
  - A record whose type is `DATA` no longer hides the records before it in a file without a header.

- [#12681](https://github.com/LTplus-AG/ifc-lite/pull/12681) [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad) Thanks [@louistrue](https://github.com/louistrue)! - An edited quantity set of an element keeps the GlobalIds of the `IfcElementQuantity` and `IfcRelDefinesByProperties` it replaces, as an edited property set already does ([#12656](https://github.com/LTplus-AG/ifc-lite/issues/12656)). A set regenerated for an element created in the session, such as a copy, gets new GlobalIds. A set still written for another element keeps its own, and a merge bake still writes fresh ones. A type object's own quantity set is copied as before, with a new GlobalId. The TypeScript exporter and the Rust step-log writer do the same.

- [#12447](https://github.com/LTplus-AG/ifc-lite/pull/12447) [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC metallic and roughness in GLB exports, including exports from the viewer's loaded meshes.

- [#13295](https://github.com/LTplus-AG/ifc-lite/pull/13295) [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b) Thanks [@louistrue](https://github.com/louistrue)! - With global instancing enabled, the streaming pre-pass avoids allocating full entities just to read geometry references. It validates complete STEP records and uses the decoder cache for large shared records. The 200,000 occurrence limit is unchanged.

- [#13587](https://github.com/LTplus-AG/ifc-lite/pull/13587) [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb) Thanks [@louistrue](https://github.com/louistrue)! - Keep opt-in GPU extrusions on the CPU when placement precision or polygon topology makes tessellation unsafe. Reject collapsed GPU cap triangles before adopting the mesh.

- [#13303](https://github.com/LTplus-AG/ifc-lite/pull/13303) [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011) Thanks [@louistrue](https://github.com/louistrue)! - The parametric slice now evaluates with ifcx-param 0.3.0. A definition that fails to load names its first invalid member by field path, which leads the diagnostic message; the message lists up to ten load errors and counts the rest. An expression the evaluator does not support yet reports code `unsupported` with its path. The derived record no longer carries `tolerance`, so the bundled `param-slice.ifcx` sample is rebaked.

- [#13094](https://github.com/LTplus-AG/ifc-lite/pull/13094) [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Recognise a slightly turned opening box as turned even when it sits far from the origin along another axis. The check that a box's bounds are the box itself now uses each axis's own f32 step instead of the step of the largest coordinate, so distance along one axis no longer hides a turn on another.

- [#12895](https://github.com/LTplus-AG/ifc-lite/pull/12895) [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b) Thanks [@louistrue](https://github.com/louistrue)! - Bolt holes and other millimetre detail no longer draw jagged ([#12879](https://github.com/LTplus-AG/ifc-lite/issues/12879)). The renderer stores vertices on a lattice of about 1 mm, and a snapped vertex moves up to 0.85 mm. An Ø18 mm hole in 36 segments has 1.6 mm edges, so its outline came out as an irregular polygon; a 1 mm pier between two openings on a rotated plate stretches by 38–95%. The lattice guard measured loss as a share of an element's area: collapsed faces ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)) and faces turned past 20° ([#11444](https://github.com/LTplus-AG/ifc-lite/issues/11444)). A hole or 1 mm clearance is a sliver of its plate's area, and snapping moves its outline mostly within the plate's plane, so neither share caught it.
  
  The guard now also counts triangles whose edges the lattice distorts. A triangle is distorted when snapping moves one end of any of its edges, relative to the other, by more than 25% of its length, and severely distorted past 35%. An element with more than 23% of its triangles distorted (or more than 15% severely distorted) stays on exact f32 vertices, in a bucket of its own; the rest of its colour still quantizes.
  
  - `@ifc-lite/renderer`: scene routing and the batch gate apply the rule. Scene snapshots move to revision 5, so a reopen does not adopt batches built under the old guard.
  - `@ifc-lite/wasm`: the compact encoder refuses such a mesh, counted under `Collapse`, so it reaches the renderer as an f32 mesh.
  - `@ifc-lite/viewer`: compact cache entries are keyed `-cg2`. An entry written before this release still holds jagged rows, so the next open misses that compact entry and parses again unless a usable exact f32 entry is already cached (exact f32 entries are kept).
  
  Elements with fine millimetre detail now take 16 more bytes per vertex. Counting triangles rather than edges keeps full weight on bolt holes and 1 mm clearances (one short rim/gap edge per triangle) without triple-counting uniformly fine hardware: across typical corpus models this moves 2.7–14.6% of vertices to f32 (4.8% on FZK-Haus, 6.0% on dental_clinic, 10.9% on skolebygg, 14.6% on Snowdon-Str), and up to 34.4% on the door-heavy ISSUE_098.

- [#12982](https://github.com/LTplus-AG/ifc-lite/pull/12982) [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e) Thanks [@louistrue](https://github.com/louistrue)! - Merging models keeps an edit to a non-container record that a later model repeats under an earlier model's GlobalId. When both models have the same source schema and length unit, the repeat is merged only if its content matches the earlier record or a copy already written with a new GlobalId; otherwise it is written with a new GlobalId and the merge warns, naming up to three of the GlobalIds. A property or quantity set compares its member properties (including nested complex properties and quantities, plus explicit unit and enumeration references on simple properties and quantities — keeping unverified references such as non-`$` `IfcPropertyReferenceValue` targets separate) — in any order for unordered sets, preserving order for ordered lists — while ordinary references on non-property records (such as `ObjectPlacement`, `Representation` or `OwnerHistory`) remain positional only. A type compares its own property sets, so a type whose property set was edited is written anew along with it. A type whose property sets only got new GlobalIds is merged, and when its sets were verified to match (same source schema and length unit), the later model's redundant copies of those sets are no longer written with nothing naming them. When keeping an edited property set apart leaves an element with two property sets of the same name from different models, both are kept and the merge names the element and the models. An element typed in two models keeps the first model's type, unless a later model typed it by an edited type: then the edited type types it, and the merge names the element, the edited type and that model ([#12741](https://github.com/LTplus-AG/ifc-lite/issues/12741)). Projects and spatial containers (site, building, storey, space and the like) still merge by GlobalId alone, and so does any repeat between models whose source schema differs. A model whose length unit differs from the first model's is still federated by default: it keeps its own project, and a repeated GlobalId is written with a new one. With `unitReconciliation: 'normalize'` or `'assume-shared'` such a model is merged, and its repeats merge by GlobalId alone; the native writer still federates under `normalize` and reports that a rescale is required.

- [#13130](https://github.com/LTplus-AG/ifc-lite/pull/13130) [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47) Thanks [@louistrue](https://github.com/louistrue)! - When two merged models type the same occurrence and the later model's type was edited (written apart with a new GlobalId, [#12648](https://github.com/LTplus-AG/ifc-lite/issues/12648)), the later model's typing now wins in both `MergedExporter` and the Rust merge. The earlier model's `IfcRelDefinesByType` loses that occurrence and is not written if left with none, so the edited type no longer ends up typing nothing. The merge warning now names each occurrence that took a later model's edited type ([#12741](https://github.com/LTplus-AG/ifc-lite/issues/12741)).

- [#13023](https://github.com/LTplus-AG/ifc-lite/pull/13023) [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609) Thanks [@louistrue](https://github.com/louistrue)! - Order local GlobalId reconciliation by source byte offset rather than ascending express ID in `MergedExporter` so intra-model duplicate GlobalIds follow the same `first_local` rule as the Rust exporter, and mark newly introduced repeated GlobalIds as unknown in `PlannerGuids` to match Rust's drop planner. When a model writes one new GlobalId on several non-relationship records, the first in source order now keeps it and the others are re-stamped, as in Rust, so a later model's matching copy unifies onto that record ([#12719](https://github.com/LTplus-AG/ifc-lite/issues/12719)). A re-stamp no longer takes a GlobalId that a later record of the same model still writes, in both the TypeScript and Rust writers and in the drop planner. The TypeScript writer now emits each model in source order, as Rust does, so every written copy of a repeated GlobalId, relationships included, gets the same re-stamped GlobalId in both writers, and the drop planner replays minting in that order.

- [#12422](https://github.com/LTplus-AG/ifc-lite/pull/12422) [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213) Thanks [@louistrue](https://github.com/louistrue)! - Merging files exported by the same authoring tool no longer writes their shared `IfcApplication` twice. When a later file's application has the same identifier, full name and version as one an earlier file wrote, compared as raw STEP text, it is dropped and its owner histories point at the earlier one. Two identical applications inside one input file stay separate, and so do applications whose raw text differs. The Rust merged writer in `@ifc-lite/wasm` does the same.

- [#12914](https://github.com/LTplus-AG/ifc-lite/pull/12914) [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72) Thanks [@louistrue](https://github.com/louistrue)! - Native door-only topology skips meshing walls with known bounds outside the reach of every door probe.

- [#12555](https://github.com/LTplus-AG/ifc-lite/pull/12555) [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Plan symbols that accompany a selected 3D product body (on either the occurrence or its type representation maps) no longer apply the representation context's WorldCoordinateSystem, matching the 3D mesher so floor-plan symbols stay aligned with rotated or offset bodies. Standalone annotations without a selected product body continue to apply the resolved WCS, and a dangling, absent, or malformed context or WCS reference still marks the symbol unresolved.

- [#13098](https://github.com/LTplus-AG/ifc-lite/pull/13098) [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep a flush recess in a wall turned by float noise on the exact route. The check that the authored recess box holds only air now forgives half a grid step along its depth, as the rectangle fallback already does, so a core face leaning a micrometre into the box no longer sends the recess through the core.

- [#13725](https://github.com/LTplus-AG/ifc-lite/pull/13725) [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50) Thanks [@louistrue](https://github.com/louistrue)! - Read past comments in a record head (`[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) /* ( */ = IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = /* c */ IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = IFCX /* ( */ (...)`) in six more readers that took the first `(` or the bytes after `=` ([#13707](https://github.com/LTplus-AG/ifc-lite/issues/13707)): the parser's pre-pass type reader (`buildEntityRefsFromIndex`), the SDK's dangling-reference check, the export's opening propagation for hidden walls, `findOuterArgs` (unit rescaling), `parseStepAttributeToken` (merge), and the Rust leading-GlobalId readers. Before, a comment in the head could type a record as `/*`, report a `#N` inside the comment as a dangling reference, drop the openings of a hidden wall, or read a GlobalId-shaped string in the comment as the record's GlobalId. `@ifc-lite/export` now exports `stepArgumentListOpenInBytes`.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. The TypeScript `StepExporter` preserves source property records for renames and leaves unselected owners of shared sets unchanged, while the native Rust `step_log` writer refuses logs with rename history as `Unsupported`.

- [#13192](https://github.com/LTplus-AG/ifc-lite/pull/13192) [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617) Thanks [@louistrue](https://github.com/louistrue)! - Carry the IFC appearance style through flat and instanced meshes so Render can apply authored transmission and reflection.

- [#13123](https://github.com/LTplus-AG/ifc-lite/pull/13123) [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0) Thanks [@louistrue](https://github.com/louistrue)! - `IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` along an `IfcPolyline` now mitre each corner, the closing corner of a closed outline included, as IfcOpenShell does. Before, the section was only turned onto the corner bisector, so every sharp corner narrowed the solid, and a straight leg between two corners came out narrower along its whole length. Curved directrices are unchanged.

- [#13108](https://github.com/LTplus-AG/ifc-lite/pull/13108) [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcSurfaceCurveSweptAreaSolid` or `IfcFixedReferenceSweptAreaSolid` with `StartParam 0., EndParam 1.` on an `IfcPolyline` of more than one segment now sweeps the whole directrix instead of its first segment. BlenderBIM and the NIST CIS/2 translator write that range for a whole outline, and IfcOpenShell draws the whole curve. Other ranges keep the polyline's own parametrisation, and `IfcSweptDiskSolid` is unchanged.

- [#12913](https://github.com/LTplus-AG/ifc-lite/pull/12913) [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be) Thanks [@louistrue](https://github.com/louistrue)! - Door and shared-wall probes can reach rooms behind walls explicitly classified as applied finishes. Partitions still stop the probes.

- [#12969](https://github.com/LTplus-AG/ifc-lite/pull/12969) [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07) Thanks [@louistrue](https://github.com/louistrue)! - Compact generated Rust `IfcType` tables (with boxed `UnknownIfcType`), `SchemaSlot` declaration masks, fixed-width exact-kernel operations, and single-threaded WASM build profile (`[profile.wasm-core]` with size optimization scoped to cold crates) to reduce single-thread WASM bundle size and native parse/geometry instruction counts with zero public API or panic-telemetry changes.

## 16.0.0

### Major Changes

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - `model_door_topology` accepts `door` to return one door with every authored boundary, so a page that lists fewer boundaries than `authored_boundary_count` can be followed up. The WASM `doorTopology` docs state that callers pass no endpoints or two positive integer space IDs. Fractional and out-of-range endpoint IDs now throw.

### Minor Changes

- [#12570](https://github.com/LTplus-AG/ifc-lite/pull/12570) [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in sampled room occupancy, shared-wall inference, and stair and ramp endpoints. Spatial routing can traverse eligible vertical connectors alongside hosted doors.

### Patch Changes

- [#12708](https://github.com/LTplus-AG/ifc-lite/pull/12708) [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419) Thanks [@louistrue](https://github.com/louistrue)! - A file whose only georeference is an `ePSet_ProjectedCRS` property set, with no `ePSet_MapConversion`, `ePSet_MapConversionScaled` or `ePSet_RigidOperation`, now reads back as that CRS (name, datum and map unit) with no placement, as an `IfcProjectedCRS` without an `IfcMapConversion` does ([#12665](https://github.com/LTplus-AG/ifc-lite/issues/12665)). The TypeScript and Rust readers agree, and `bim.georef.get()` on an edited IFC2X3 model says the same. Such a file no longer falls back to the IfcSite location, as with a lone `IfcProjectedCRS`. A blank `ePSet_ProjectedCRS` Name now counts as no name in TypeScript, as it already did in Rust: alone it declares nothing, and beside an operation set the operation's `TargetCRS` names the CRS.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Door topology accepts usable openings it used to refuse: a finely subdivided opening body no longer swaps width and depth, a cutter centred outside the host connects, and a door passes when enough contiguous width stays clear even if one reveal narrows it.

- [#12686](https://github.com/LTplus-AG/ifc-lite/pull/12686) [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db) Thanks [@louistrue](https://github.com/louistrue)! - The 2D plan symbol extraction now reads a representation in a `Plan` context, or of type `Annotation2D`, whatever its identifier. Bonsai writes a window's plan symbol as `'Body'` / `Annotation2D` in a Plan subcontext, so those symbols were skipped and the windows drew no authored symbol. Representations identified Plan, Annotation, FootPrint or Axis are read as before.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Door, shared-wall and stair and ramp room probes stop at a separate wall, or a curtain wall with its own body, touching the path from the element's centre plane to the probe point, so a thin partition flush with the face no longer lets a probe reach the room behind it. Door analysis now also meshes those elements.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Door topology reads the `Reference` shape of an opening that has no body, such as the opening left by an evaluated appearance conversion of its host wall. The door was reported as `unusable_opening` before.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Topology probes look rooms up through a bounding-volume tree over space bounds, so large models with many rooms no longer exhaust the work budget on rooms far from the door.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Door and spatial topology join a space body that rendering splits into several meshes (for example by a two-colour `IfcIndexedColourMap`), so the space stays available and doors next to it are probed.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Spatial topology pairs rooms locally along each wall, so a wall between several rooms reports each pair instead of none. Near-square ramps and stairs now connect their landings; the rising section picks the run axis.

## 15.0.0

### Major Changes

- [#12387](https://github.com/LTplus-AG/ifc-lite/pull/12387) [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7) Thanks [@louistrue](https://github.com/louistrue)! - The LandXML terrain export (`exportLandXmlTerrain`) no longer merges terrains whose coordinate systems disagree. It used to write one `CoordinateSystem` whenever their `IfcProjectedCRS` had the same `Name`, `GeodeticDatum` and `VerticalDatum`, so two UTM zones under one name, or compound CRSs that differ only in their height code (`EPSG:2056+5728` and `EPSG:2056+5703` in `Description`), were written as one and one terrain landed in the wrong frame.
  
  The declaration is now compared exactly on `Name`, `GeodeticDatum`, `VerticalDatum`, `MapProjection`, `MapZone`, and the IFC4X3 `IfcWellKnownText` (one terrain having one and the other none also counts). `MapUnit` is compared as the resolved unit, so an omitted `MapUnit` (which IFC reads as the project unit) and an explicit metre in a metre project still merge. `Description` is free text and counts only when both state a compound as their whole value (`EPSG:<h>+<v>`, `EPSG:<h>+EPSG:<v>` or the OGC compound URN) and the codes differ. Any difference refuses the export with `TERRAIN_REFUSED`, naming both terrains and the attribute. The error quotes both values, except when two WKT definitions differ: it then names the terrains but not the WKT text. A single terrain is written exactly as before.
  
  **Migration:** a selection that exported before can now fail if its terrains' CRS declarations differ in any of those attributes. Export each terrain on its own (one `exportLandXmlTerrain` call per product id, or one per group of terrains with the same declaration). If the declarations mean the same CRS, make them identical in the IFC.

### Minor Changes

- [#12569](https://github.com/LTplus-AG/ifc-lite/pull/12569) [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767) Thanks [@louistrue](https://github.com/louistrue)! - Expose hosted door topology and minimum-door routes from IFC STEP models. Door evidence includes inferred rooms and authored boundary references, and route queries exclude disputed pairs. Routing requires clear passage through the host, and found and missing routes report whether the door analysis reached its work limit.

### Patch Changes

- [#12367](https://github.com/LTplus-AG/ifc-lite/pull/12367) [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02) Thanks [@petruconduraru](https://github.com/petruconduraru)! - An IFC2X3 `IfcDiscreteAccessoryType`, `IfcFastenerType` or `IfcMechanicalFastenerType` converted to IFC4 or IFC4X3 now gets `.NOTDEFINED.` in `PredefinedType`, which those schemas require, instead of `$`. The slot did not exist in IFC2X3, so the source offers no value, and `ElementType` and every other carried value are unchanged. The TypeScript and Rust converters read one generated table of required slots whose enum has `NOTDEFINED`, so no other type changes.

- [#12664](https://github.com/LTplus-AG/ifc-lite/pull/12664) [`63b0cef`](https://github.com/LTplus-AG/ifc-lite/commit/63b0cef669d38ea692e49db9d21bd16734caa2c3) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer behind `exportStep` no longer drops a property set that something else still names when an edit detaches an element from it. An element related to the set by two relationships, another element's untouched relationship, or a type object's HasPropertySets kept a reference to the withheld set, so the file named a record it did not contain. The set is now withheld only when no surviving relationship or type object names it, as the TypeScript export already did.

- [#12398](https://github.com/LTplus-AG/ifc-lite/pull/12398) [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve members whose edge sits in an `IfcShapeRepresentation` typed `Edge` now vote for the RTC offset, so an analysis-only model written that way keeps its tubes at national-grid coordinates. A mapped source whose raw coordinates the model RTC leaves far away, because its `MappingTarget` or placement moves or turns it, is now rebased by its own anchor in f64, so mapped member tubes and mapped faces keep their precision near 5,000,000 m. Textured mapped face sets are not covered yet.

## 14.3.0

### Minor Changes

- [#12361](https://github.com/LTplus-AG/ifc-lite/pull/12361) [`0668e66`](https://github.com/LTplus-AG/ifc-lite/commit/0668e66165a5913d6e321b5c56d8905814645f6e) Thanks [@louistrue](https://github.com/louistrue)! - The GeoParquet footprint export (`ifc-lite export --format geoparquet`, `@ifc-lite/wasm/geoparquet`, and the `.bos` `Entities.parquet`) writes the resolved EPSG CRS as full PROJJSON in `geo.columns.Footprint.crs`, so GDAL, DuckDB spatial and GeoPandas read the footprints in that CRS. It had always been `null`. Definitions are bundled for the UTM zones of WGS 84, ETRS89 and NAD83 and for 15 further projected CRSs (among them EPSG:2056, 21781, 27700, 28992, 32119, 2154 and 3857). A compound CRS, a non-metre map unit or a code without a bundled definition keeps `crs: null` (unknown), now with a warning; the code is still reported as before.

- [#12295](https://github.com/LTplus-AG/ifc-lite/pull/12295) [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.
  
  - `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
  - `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
  - `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.
  
  All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.
  
  An `ePset_RigidOperation` is treated like an `IfcRigidOperation` downstream: the SDK's `bim.georef.get()` reports it as `RigidOperation` and `update` refuses it, georef-check labels it (and an `ePset_GeographicCRS`) as the rigid operation and geographic CRS it carries, and `ifc-lite site-context` refuses it as no map conversion. `bim.georef` counts the three new sets as convention sets when the reader uses them: `update` refuses while one is present (it does not edit them), and `remove` and `set` with `replace` delete every convention copy and list it. While one is present, a property edit makes `get()` report the file's own reading as `untrusted`, with a map unit no write carries. A set the reader ignores (an `ePset_GeographicCRS` beside an `ePset_ProjectedCRS`) neither georeferences the model nor blocks a write.
  
  A normalized merge (`unitReconciliation: 'normalize'`) keeps an `ePset_RigidOperation` model where it was: its coordinates stay as written when the CRS set names a MapUnit, and are rescaled as project lengths otherwise.

### Patch Changes

- [#12360](https://github.com/LTplus-AG/ifc-lite/pull/12360) [`141b44e`](https://github.com/LTplus-AG/ifc-lite/commit/141b44e8f10dd84c0f07c04266c640c6f4d3b1a3) Thanks [@louistrue](https://github.com/louistrue)! - CityJSON and the GeoParquet footprints read two more `IfcProjectedCRS` forms. A UTM zone written only in `MapProjection` as `Universal Transverse Mercator zone 32N` now resolves like `UTM zone 32N` (EPSG:32632 with WGS 84). An `IfcWellKnownText` that repeats its own top-level identifier (`ID["EPSG",2056]` and `ID["EPSG",2056,9]`) gives that code instead of being refused; different identifiers are still refused.
  
  When `MapProjection` and `MapZone` name different UTM zones (`UTM zone 33N` with `32N`), the CRS is now unresolved with a warning, where `MapZone` was taken before. A code spelled in `Name` still wins. A compound URN after other text in `Name` is still not read (other places may still state the code), and the warning now says why: the text may name an earlier CRS.

## 14.2.0

### Minor Changes

- [#12231](https://github.com/LTplus-AG/ifc-lite/pull/12231) [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export <file> --format geoparquet --out footprints.parquet` writes a GeoParquet 1.1
  file: one row per entity with its plan footprint as WKB (`Footprint`) and `FootprintBbox`, in map
  coordinates when the model's `IfcMapConversion` resolves to an EPSG CRS, else IFC world metres.
  The CRS, or a warning saying why there is none, goes to stderr. A model with no footprint is
  refused. The writer is the Rust BOS footprint exporter, shipped as its own on-demand wasm
  (`@ifc-lite/wasm/geoparquet`, `exportGeoParquet`) and exposed as `exportGeoParquet` in
  `@ifc-lite/geometry`; the default engine and the `@ifc-lite/wasm/rhino` export payload are
  unchanged.

- [#12200](https://github.com/LTplus-AG/ifc-lite/pull/12200) [`f961878`](https://github.com/LTplus-AG/ifc-lite/commit/f96187893032cea9f8dd5ff9e4d05d64f742dae8) Thanks [@louistrue](https://github.com/louistrue)! - CityJSON and the GeoParquet footprints read the EPSG code of an `IfcProjectedCRS` from every place a file states it, not only a `Name` written `EPSG:<code>`. Accepted: `Name` as `EPSG 2056`, `EPSG::2056`, an OGC URN or URL; a bare-number `Name` when `MapProjection` is `EPSG` or `Description` starts with EPSG; `MapProjection 'EPSG'` with the code in `MapZone` (Bentley OpenRoads writes `Name 'NC83'` this way); a UTM zone and hemisphere with a WGS 84, ETRS89 or NAD83 datum; EPSG CRS names such as `ETRS89 / UTM zone 32N`; and the top-level identifier of an IFC4X3 `IfcWellKnownText` (which does not replace a missing `Name`: a CRS without one stays unresolved). A label such as `NC83` alone is not looked up.
  
  A code spelled in `Name` wins over any other place; CityJSON and GeoParquet warn with the other code. Without one, places that state different codes leave the CRS unresolved, with a warning naming both.
  
  Compound OGC URNs in `Name` now give their horizontal component, where the previous reader returned the last, vertical one: `urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728` is EPSG:2056, not 5728, and `urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720` gives no CRS instead of the vertical EPSG:5720, with a warning saying why. A compound URN after text other than an `EPSG:` prefix also gives no CRS (`EPSG: <compound URN>` now resolves to its horizontal code). A URN in `Name` followed by any further text (`urn:ogc:def:crs:EPSG::2056 ex urn:ogc:def:crs:EPSG::21781`) gives no CRS, where the previous reader took the last colon-separated number. Every other `Name` form CityJSON and GeoParquet resolved gives the same code.
  
  The LandXML terrain export is unchanged: it accepts and refuses the same selections, and writes `epsgCode` only when `Name` is exactly `EPSG:<n>`, because importing LandXML names the CRS `EPSG:<epsgCode>` and a code read from elsewhere would rename it on a round trip.

- [#12287](https://github.com/LTplus-AG/ifc-lite/pull/12287) [`8fc9e9f`](https://github.com/LTplus-AG/ifc-lite/commit/8fc9e9ff3efeb1a5aa2f4929211afadeeaa9ba71) Thanks [@louistrue](https://github.com/louistrue)! - Rust-only: in `ifc-lite-export`, a `Skeleton` can place its site in the project's world through `site_placement` (or `with_site_placement`), a row-major 4x4 in metres like `NewPlacement::matrix`. The site's `IfcLocalPlacement` is written with that `Location`, `Axis` and `RefDirection`, and the building stays at the site's origin, placed relative to it. A matrix that is not a rotation and a translation (scaled, sheared, mirrored or non-finite) is refused. Without one the skeleton writes the same bytes as before.

### Patch Changes

- [#12194](https://github.com/LTplus-AG/ifc-lite/pull/12194) [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve and surface members whose topology is placed through an `IfcMappedItem` (`MappedRepresentation`) now mesh like directly represented ones: a curve member's edge becomes its tube and a surface member's face its slab, placed by the mapping once. The member's `Axis` and `Thickness` are read in the member's frame, so a rotated or uniformly scaled mapping no longer turns the tube's sides or changes the slab's thickness. A non-uniformly scaled mapping takes its mean scale. Georeferenced mapped surface members now anchor the model's RTC offset like direct ones.

- [#12201](https://github.com/LTplus-AG/ifc-lite/pull/12201) [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve members in georeferenced models keep their 10 cm tube. At coordinates near 5,000,000 m the tube's corners were narrowed to f32 at world magnitude, where f32 spacing is 0.5 m, so the tube collapsed to a flat strip. Its edge points are now rebased by the model's RTC offset in f64 before narrowing, as structural faces already were, including for a member whose edge is reached through a mapped item (with the offset taken into the mapped source's frame). A curve member whose edge sits in an `IfcTopologyRepresentation` with its georeference in the edge coordinates (origin placement) now also votes in RTC detection, so such an analysis-only model gets an offset. A curve member whose edge or map sits in an `IfcShapeRepresentation` does not vote yet.

- [#12185](https://github.com/LTplus-AG/ifc-lite/pull/12185) [`8a195ae`](https://github.com/LTplus-AG/ifc-lite/commit/8a195ae3c5839a8ed7aec300fe168032c8088488) Thanks [@louistrue](https://github.com/louistrue)! - README: the `encodeCompact` example now passes record format `2`. Without it the call encodes
  nothing, so the example returned an empty batch.

## 14.1.1

### Patch Changes

- [#11971](https://github.com/LTplus-AG/ifc-lite/pull/11971) [`fd38ecf`](https://github.com/LTplus-AG/ifc-lite/commit/fd38ecf0965f47b7e4e388e66597674aa6f5fd97) Thanks [@louistrue](https://github.com/louistrue)! - Geometry and colour now follow the IFC definitions in several places where they did not:
  
  - `IfcSweptDiskSolid` corners get a half-angle mitre, so bars and pipes keep their full section on both legs instead of tapering towards each bend. Near-reversals (rebar hooks and stirrups) are skipped or capped locally.
  - A style on the `FirstOperand` of an `IfcBooleanResult` / `IfcBooleanClippingResult` colours the result. Clipped Revit walls and beams show their authored colour instead of the material or type default.
  - Body selection follows the representation identifier: `Body` wins, `Body-FallBack` is used when there is no usable `Body`, and `Clearance`, `Box` and `Reference` are never drawn as body. `AdvancedSurface`, `SurfaceOrSolidModel` and `SectionedSurface` representations are drawn.
  - Raw-coordinate opening cutters (B-reps, face sets, surface models) are applied far from the origin in the native pass, with the local frame on or off.
  - Curved B-spline faces are trimmed to their bounds, faces on `IfcSurfaceOfLinearExtrusion` are meshed on the surface, and `IfcCurveBoundedPlane`, `IfcRectangularTrimmedSurface` and `IfcCurveBoundedSurface` body items are drawn.
  
  Mesh output changes for models that use these constructs.
  
  Rust: `TypeGeometryPlan::retain_decodable_products` keeps its signature and behaviour; the new `retain_decodable_body_products` also narrows each type's maps to Body.

## 14.1.0

### Minor Changes

- [#12097](https://github.com/LTplus-AG/ifc-lite/pull/12097) [`f5813dd`](https://github.com/LTplus-AG/ifc-lite/commit/f5813ddc520d451ac9f8bf55d586ae4c6826fd8b) Thanks [@louistrue](https://github.com/louistrue)! - Rust crates (`ifc-lite-processing`), additive. `Features::model_structure` (off by default) makes `process` emit `ProcessingSink::on_model_structure(ModelStructure)` once before the first batch: every `IfcBuildingStorey` as `BuildingStorey` (name, authored `Elevation` and resolved placement Z, both in metres) and the `IfcRelAssociatesMaterial` rows of `DataModel::materials` (layer sets included, thickness in metres), read from the pass's own scan instead of a second read of the file. `unwrap_ifczip(bytes, max_bytes)` accepts `.ifcZIP` input with the TypeScript loader's single-model rule and a bounded decompressed size, and passes other bytes through; it is on by default as the `ifczip` feature, native targets only. The crate docs include a worked example (native, default features): storeys, georeferencing and material layers from the pass, grids from one symbolic walk in the meshes' frame. The `@ifc-lite/wasm` minor carries the crates' minor release (the release derives crate versions from the npm versions plus the Rust major offset); its JavaScript API does not change.

- [#12087](https://github.com/LTplus-AG/ifc-lite/pull/12087) [`7ed3cef`](https://github.com/LTplus-AG/ifc-lite/commit/7ed3cef12e318236109543c00a69cd791cc4684e) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis members mesh from their own attributes. An
  `IfcStructuralCurveMember` is a 10 cm square tube along its edge (0.1 m at any
  length unit, was 0.2 file units wide and flat), its sides facing the member's
  local y and z with z from `Axis`. IFC2X3 members, which have no `Axis`, take
  their placement's Z (its X when vertical). An `IfcStructuralSurfaceMember` with a
  `Thickness` is a closed slab of that thickness centred on its face; without one
  it stays the bare face. Direct callers of the Rust `IfcEdgeProcessor` now get
  the capped tube instead of the flat ribbon.

- [#12096](https://github.com/LTplus-AG/ifc-lite/pull/12096) [`4765d03`](https://github.com/LTplus-AG/ifc-lite/commit/4765d03cb2489488aeb7b633090b8c3c47e8cf6b) Thanks [@louistrue](https://github.com/louistrue)! - Built with wasm-bindgen 0.2.130. The glue now keeps JS values in the externref
  table instead of a JS-side heap array, and numeric slice and `Vec` parameters
  are typed as `Float32Array | number[]` (and the like), matching what the glue
  already accepted. A JS exception caught by the engine, such as a throwing
  callback, getter or iterator, no longer strands a table slot.
  
  The default glue now imports JS shims from `pkg/snippets/`. npm installs
  already ship that directory. If you self-host by copying files, serve
  `snippets/` next to `ifc-lite.js`, or the glue fails to load.
  
  The parameter widening is the only API change (types derived with
  `Parameters<...>` see the wider union), and at runtime only invalid input
  behaves differently, freeing the arguments already copied.

### Patch Changes

- [#12080](https://github.com/LTplus-AG/ifc-lite/pull/12080) [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242) Thanks [@louistrue](https://github.com/louistrue)! - Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
  now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
  the rule and its parity vectors. The parser reports a `schema:` diagnostic for
  such files (a warning in the CLI), and re-export without conversion keeps the
  original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
  same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.

- [#12120](https://github.com/LTplus-AG/ifc-lite/pull/12120) [`b2cf69d`](https://github.com/LTplus-AG/ifc-lite/commit/b2cf69d832a8ee2d4bc2b138d979d4ab031a4953) Thanks [@louistrue](https://github.com/louistrue)! - Retained-engine THIRD_PARTY_NOTICES now name usd-brep 1.0.2 (9701dd0) and carry its updated upstream notices.

## 14.0.1

### Patch Changes

- [#11907](https://github.com/LTplus-AG/ifc-lite/pull/11907) [`a217848`](https://github.com/LTplus-AG/ifc-lite/commit/a217848a4dc9870299308f78f7cde98caa06d0db) Thanks [@louistrue](https://github.com/louistrue)! - `MeshCollection.encodeCompact` writes every record on the base lattice (2^-10 m), the one the renderer's quantized batches use. A mesh too wide for its window used to move to a 2 mm lattice, and one the 1 mm lattice collapses or crumples moved to a finer one. The f32 path draws neither of those positions, so compact geometry showed such meshes up to 1 mm off: long walls on Office_A, ISSUE_098 and ISSUE_129, and skolebygg's section view. Those meshes are now refused and reach the renderer with their source positions, so the bucket path judges them as it does with compact geometry off. The record format and the renderer's reading of older rows are unchanged.

## 14.0.0

### Major Changes

- [#11889](https://github.com/LTplus-AG/ifc-lite/pull/11889) [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default) shades faces on the same side as the f32 path, across hard edges too. A welded vertex used to store the sum of its corners' normals. The renderer orients a face by that normal wherever its screen-space derivatives are unreliable, so faces next to a hard edge could light from the wrong side. Each record now stores one authored corner normal, and its low bit says whether the triangles that vertex leads take that normal alone or interpolate it. Triangles keep their corner order, so depth ties between coincident faces fall as on the f32 path, and each triangle's first corner leads it. When that corner's shared vertex cannot lead a flat triangle, the corner draws from a vertex of its own. Smooth corners weld only with corners that store the same normal.
  
  **Breaking (`@ifc-lite/wasm`):** `MeshCollection.encodeCompact(cellSize)` without the new `format` argument now returns an empty batch instead of encoded meshes; pass `format` 2 to get records in the new layout (see docs/api/wasm.md, "Compact LOD normals"). Payloads from this encoder carry `normalModes`. Pages of older payloads keep reading their records as welded sums. `MeshCollection.encodeCompact(cellSize, format)` writes records only for a caller that asks for this format (2): a call without it, as an older `@ifc-lite/geometry` makes, now returns an empty batch and leaves the meshes on the f32 path instead of handing it records it would misread. A host that turns compact geometry on needs `@ifc-lite/renderer` and `@ifc-lite/geometry` from this release together. Nothing changes with compact geometry off: only full-detail draws of pages with `normalModes` pass first instance 1, which is the signal the shader reads.

- [#11579](https://github.com/LTplus-AG/ifc-lite/pull/11579) [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9) Thanks [@louistrue](https://github.com/louistrue)! - `?compactGeom` (off by default) comes much closer to what the f32 load draws, and keeps its memory win. It still differs where buckets draw LOD1 (compact pages have none yet) and where the f32 path keeps a whole batch exact ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)):
  
  - Quantized bucket batches now place their frame origin on the 2^-9 m lattice, so a vertex lands on the same 2^-10 m node whether it is drawn from a bucket or from a compact page. Before, the bucket lattice was offset by an arbitrary sub-step, which moved edges and flipped near-coplanar faces between the two paths.
  - A thin solid whose entire thickness would round to one lattice node stays f32 in ordinary buckets. Compact pages try a finer lattice for the same solid.
  - Compact meshes that arrive while the renderer is still probing its quantized pipelines wait, still compact, instead of being decoded to the bucket path for good. Paging no longer depends on how fast that probe finishes.
  - The spatial index and the symbolic-annotation fill lookup read a compact mesh's row (its box, its counts) instead of its arrays, which decoded every compact mesh of a load and kept the decode.
    The new `compactMeshBounds` export from `@ifc-lite/geometry/compact` reads the bounds without materializing the mesh.
    Callers that construct `CompactPayload.table` directly must append the source vertex count as the seventh value of every row. Regenerate stored six-column payloads before passing them to `compactRow`.
  - The wasm compact encoder writes each mesh's source vertex count, so the camera fit weighs a compact mesh as the f32 load weighs it, and the outlier trim drops the same far meshes.
    The WASM compact table grows from six to seven columns. Upgrade the geometry worker alongside WASM. Earlier workers assume a six-column stride and misread multi-mesh batches with the new encoder.

### Patch Changes

- [#10916](https://github.com/LTplus-AG/ifc-lite/pull/10916) [`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7) Thanks [@louistrue](https://github.com/louistrue)! - Retained meshes now have a canonical topology. The SMLib kernel listed the vertices and triangles of a Boolean result in an order that changed from run to run, could triangulate a flat face differently each time, and its coordinates themselves can differ by about one unit in the last place between runs. The retained adapter now sorts vertices and triangles, starts each triangle at its smallest vertex, and retriangulates every flat face of up to 256 vertices from its outline (a larger flat face keeps the kernel's split, see below). Every ordering and tie-break uses coordinates on a fine grid, so the same model gives the same triangles, vertex order and face keys every run, even when the kernel's last bits differ. The positions themselves are the kernel's and are never rounded, so retained mesh bytes can still differ by those last bits.
  
  The kernel's own triangulation is still kept, so it can still change from run to run, for a curved face other than a cylinder, a cylinder triangle pair whose diagonal the adapter's existing alignment or chord checks leave alone or whose two diagonals are equally long on the adapter's grid (the flip now needs a strictly shorter grid length), and a flat face the retriangulation declines (more than 256 vertices, non-manifold edges, a face whose vertices are not flat to within the coordinates' noise, two-triangle faces included, or a result that does not reproduce its triangle count and area; a warped face marked flat therefore keeps its split). The vertex order of a flat face smaller than the grid step (about 61 µm at a 2.6e6 m georeferenced offset) still follows the kernel. Native and WebAssembly builds can order a mesh differently where their coordinates differ by more than the grid step. A zero-thickness part whose coincident back-to-back flat faces would share one split keeps the kernel's flat-face split, as before, so it is published as before rather than made non-manifold.
  
  Index arrays differ from earlier releases: vertex and triangle order changes, and flat faces can be split along different diagonals. Positions and face keys are unchanged. A flat face is only re-split when all its vertices lie within 16 × machine epsilon × its largest coordinate of one plane (about 9 nm at a 2.6e6 m georeferenced offset), whatever the kernel's split, so a re-split moves at most that slab's thickness (about 18 nm there) times the face's area of volume, however many triangles the face has, and a triangle's normal tilts by at most that thickness over the triangle's smallest height. Per-face areas are unchanged to within 1e-9 relative, or, for a very thin face, to within the noise floor of 2 × machine epsilon × the largest coordinate × the face's diagonal per triangle (about 5e-10 m² per metre of face per triangle at a 2.6e6 m offset). Flat normals are recomputed from the longest of each triangle's three corner cross products, so a thin sliver keeps its true orientation. The default exact engine and default wasm are unchanged.

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): each encoded row carries its first source vertex (`anchors`), where the f32 load takes a mesh's spatial chunk, so pages group meshes by the same buckets even within half a lattice step of a chunk plane. Payloads from an older wasm build, without anchors, keep working (the first record decides, as before).

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): pages take the decisions of the bucket batches they stand in for. At the end of a stream each page is rewritten bucket by bucket and gets a LOD1 range per bucket, clustered from its own records with the bucket's cell size. The draw loop culls each part and picks its LOD on the bucket's box. Meshes whose bucket would stay exact f32 ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068), or wider than the lattice range) move to buckets. Nothing changes with compact geometry off.
  
  Compact LOD1 uses the authored corner normals retained by the encoder. Older payloads keep full detail. A stream reconciles each bucket that receives f32 meshes, including when an edit moves another mesh during the same stream.

- [#11598](https://github.com/LTplus-AG/ifc-lite/pull/11598) [`74b0c13`](https://github.com/LTplus-AG/ifc-lite/commit/74b0c13f5ee7c94c991b14c3f649c0a76d28f7a6) Thanks [@louistrue](https://github.com/louistrue)! - Swept solids whose `Directrix` is an IFC 4.3 `IfcGradientCurve` (kerbs, barriers, ducts and pavement layers along a road or rail alignment) now follow the vertical profile instead of the flat `BaseCurve` at z = 0, so they sit at the alignment's height. This applies to `IfcSurfaceCurveSweptAreaSolid`, `IfcFixedReferenceSweptAreaSolid` and `IfcSweptDiskSolid`, and sections are oriented by the curve's own tangents, so two sweeps that meet at a point share their section there. A `StartParam`/`EndParam` trim on such a curve now cuts the sweep instead of dropping the item as unsupported. On the two swept-area solids a bound is an `IfcCurveMeasureSelect`: an `IfcLengthMeasure` is a length along the 3D curve and an `IfcParameterValue` is the curve parameter. An `IfcSweptDiskSolid` bound is always an `IfcParameterValue`. Other directrix types are unchanged.

- [#11602](https://github.com/LTplus-AG/ifc-lite/pull/11602) [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0) Thanks [@louistrue](https://github.com/louistrue)! - Thin round members such as Ø12 mm rebar no longer draw with crumpled bends and a non-round section. The ~1 mm vertex lattice now also refuses an entity when more than 5% of its area turns its face by over 20° there, not only when more than 1% collapses. The renderer keeps only such entities on f32 positions, in a batch of their own colour, so the rest of that colour stays quantized. The compact encoder moves such a mesh to a finer lattice level.
  
  Cold storage remembers each batch’s original pieces so a restore keeps the rebar in f32 and the wall quantized, even when same-colour pieces of one entity arrive at different times.

- [#11596](https://github.com/LTplus-AG/ifc-lite/pull/11596) [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a) Thanks [@louistrue](https://github.com/louistrue)! - Out-of-core geometry ingest (`?perf.ooc`, off by default) keeps the parallel sharded pre-pass instead of falling back to the single-worker scan, so its first frame is no longer later than the whole-file path's. Each shard scan copies only its own byte range plus a margin of at most 64 MiB into the worker, instead of the whole file into every worker (on a file of a few tens of MiB that window can reach the end of the file for one worker), the sharded pre-pass emits the sparse facts, its sorted entity index and the styles itself, and out-of-core ingest now applies only past the small-file tier (10 MiB), where the workers' file copies it removes are worth it.

## 13.1.0

### Minor Changes

- [#11397](https://github.com/LTplus-AG/ifc-lite/pull/11397) [`a9483ae`](https://github.com/LTplus-AG/ifc-lite/commit/a9483ae86580d34d0cdc3cc1f67484736a7c1a8a) Thanks [@louistrue](https://github.com/louistrue)! - Add `MeshCollection.encodeCompact(cellSize)` and `CompactBatch`: a batch's eligible meshes as final 12-byte quantized GPU vertex records (welded on a lattice in the collection's RTC-relative frame, u16 indices, f64 boxes), so a renderer can upload them without reading a vertex. Meshes the encoder cannot take stay untouched on the f32 path. Nothing calls it yet; mesh output is unchanged.

- [#11389](https://github.com/LTplus-AG/ifc-lite/pull/11389) [`bc0ed4e`](https://github.com/LTplus-AG/ifc-lite/commit/bc0ed4ea86766bd88806f4f1bc448591bde74613) Thanks [@louistrue](https://github.com/louistrue)! - Add the opt-in global instance plan entry points: `setGlobalInstancePlan`, `addGlobalKeyPlan` and `setGlobalKeyPlanning`. With a plan installed, `processGeometryBatchPartitioned*` decides GPU instancing from model-wide facts instead of per-batch repetition. Those facts are mapped sources at or above the gate, and repeated content keys the streaming pre-pass planned. The partition appends an `IFNL` key trailer to the IFNS shard; readers that predate it ignore it. Meshing is unchanged under a plan, so flat meshes and geometry fingerprints equal the unplanned batch's. With nothing installed, output is byte-identical to before. The prepass columns event now also carries `mappedInstanceCounts`.

- [#11478](https://github.com/LTplus-AG/ifc-lite/pull/11478) [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6) Thanks [@louistrue](https://github.com/louistrue)! - Out-of-core geometry ingest, off by default. With `?perf.ooc=1` (or `globalThis.__IFC_LITE_OOC = 1`) a geometry worker holds neither the source file nor an entity index of its own: it keeps a bounded sparse arena inside wasm and, before each batch, reads the byte ranges of the records that batch's reference closure needs from the shared source buffer, resolved against the one shared index. Each worker then holds an arena that is dropped once a batch leaves it over budget (`?perf.oocBudgetMb`, 192 MiB by default) instead of a copy of the file plus an index. A load stays on the whole-file path where the arena could not give the same output (`mergeLayers`, the global instance plan, a file with annotation fill areas or reused entity ids). Meshes and instancing shards are byte-identical to the whole-file path. `@ifc-lite/wasm` gains the sparse-source API this drives (`sparseBegin`, `sparseExpand`, `sparseInstall`, `sparseMarkAbsent`, `sparseTakeMisses`, `sparseSetInverseEdges`, `sparseInvalidateDerived`, `sparseReset`, `sparseStats`, `sparseEnd`), `processGeometryBatchSparse`, `processGeometryBatchPartitionedSparse`, and `setEmitSparseFacts` for the pre-pass `sparse-facts` event. Nothing changes unless the flag is set.

- [#11264](https://github.com/LTplus-AG/ifc-lite/pull/11264) [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a) Thanks [@louistrue](https://github.com/louistrue)! - Reject unplanned STEP georeferencing edits that request an IfcMapConversion without an existing or requested IfcProjectedCRS. Both STEP writers return a missing TargetCRS error so the viewer can report the failed export ([#11259](https://github.com/LTplus-AG/ifc-lite/issues/11259)).
  
  Callers that previously handled this diagnostic as a warning must now handle the export error.

### Patch Changes

- [#11218](https://github.com/LTplus-AG/ifc-lite/pull/11218) [`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c) Thanks [@louistrue](https://github.com/louistrue)! - Reject IFC2X3 conversion of an IfcPropertyBoundedValue when neither bound can be carried, and identify the affected record and WR22 rule in the error. Keep a supported bound if its counterpart is dropped ([#11117](https://github.com/LTplus-AG/ifc-lite/issues/11117)).
  
  Rust callers can use `ifc_lite_export::try_export_merged` to receive the refusal as an error while retaining the existing string-returning merge API.

- [#11224](https://github.com/LTplus-AG/ifc-lite/pull/11224) [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa) Thanks [@louistrue](https://github.com/louistrue)! - Treat STEP comments beside unset slots as trivia during schema conversion, grid placement rewriting, map-unit normalization, anonymization and export planning ([#11149](https://github.com/LTplus-AG/ifc-lite/issues/11149)).

- [#10988](https://github.com/LTplus-AG/ifc-lite/pull/10988) [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 -> IFC4 or IFC4X3 upgrade no longer writes the IFC2X3 subtypes IFC4 deleted under their IFC2X3 names, which IFC4 readers drop:
  
  - `IfcMove` and `IfcOrderAction` are written as `IfcTask`, `TaskId` as `Identification`. `MoveFrom`, `MoveTo`, `PunchList` and `ActionID` have no slot there and are reported lost.
  - `IfcRelOccupiesSpaces`, `IfcRelAssignsTasks`, `IfcRelAssignsToProjectOrder` and `IfcRelSchedulesCostItems` are written as their IFC4 supertype. `TimeForTask` is reported lost. `IfcRelOverridesProperties` is not: as `IfcRelDefinesByProperties` it would attach the values it overrides.
  
  An IFC2X3 -> IFC4 upgrade also stops writing the other IFC2X3-only rooted types (`IfcServiceLife`, `IfcElectricalElement`, ...) under their IFC2X3 names. They become `IFCPROXY`, as on a downgrade. The remaining types on the verbatim list, including dates and annotation occurrences, keep their source records and are named in conversion diagnostics ([#10970](https://github.com/LTplus-AG/ifc-lite/issues/10970), [#10879](https://github.com/LTplus-AG/ifc-lite/issues/10879)). The attribute maps from [#10802](https://github.com/LTplus-AG/ifc-lite/issues/10802) upgrade the deleted material and profile property subtypes to `IfcMaterialProperties` and `IfcProfileProperties`, respectively.
  
  The loss report names each one. It now also lists as lossy, on any pair, a type written under a name the target does not declare (on IFC4X3 targets, [#10971](https://github.com/LTplus-AG/ifc-lite/issues/10971)). The Rust writer's warnings name proxied and verbatim records by type, downgrades included. A registry check fails when a source-only type has no route.

- [#10802](https://github.com/LTplus-AG/ifc-lite/pull/10802) [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 -> IFC4/IFC4X3 conversion writes the property subtypes IFC4 deleted as their IFC4 supertype ([#10777](https://github.com/LTplus-AG/ifc-lite/issues/10777)): `IfcExtendedMaterialProperties` and the typed material properties (mechanical, thermal, hygroscopic, general, optical, water, fuel, products of combustion) as `IfcMaterialProperties`, and `IfcGeneralProfileProperties`, `IfcStructuralProfileProperties`, `IfcStructuralSteelProfileProperties` and `IfcRibPlateProfileProperties` as `IfcProfileProperties`. Before, they kept their IFC2X3 names, which IFC4 readers cannot read. The typed subtypes keep only `Material` or `ProfileDefinition`; every measure is reported dropped by name, and the required `Properties` left `$` is counted.

- [#10911](https://github.com/LTplus-AG/ifc-lite/pull/10911) [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `convertStepLine` now returns `null` for an IFC4/IFC4X3 `IfcMaterialProperties` converted to IFC2X3 when it is called without the export's checks (the `enums` argument). It used to return the record unmapped. Without the export's records, its `Material` cannot be checked to be an `IfcMaterial`, so the record is left out. A caller that never handled `null` for this type must now.
  
  On a downgrade to IFC2X3, IFC4/IFC4X3 `IfcMaterialProperties` is written as `IfcExtendedMaterialProperties`, because its IFC2X3 namesake is abstract ([#10763](https://github.com/LTplus-AG/ifc-lite/issues/10763)). IFC2X3 takes only an `IfcMaterial` in `Material`, so the referent is resolved against the records the export writes, with edits, created records, retypes and deletions applied. An `IfcMaterial` is kept. A layer, set or member that names exactly one `IfcMaterial` points at that material. Any other record is left out and named in the export warnings and the loss report. This applies to single, subset, log and merged exports in both writers.

- [#11325](https://github.com/LTplus-AG/ifc-lite/pull/11325) [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11) Thanks [@louistrue](https://github.com/louistrue)! - Preserve GlobalId and Name when schema conversion writes an unrepresented entity as an IfcProxy. The TypeScript and Rust writers now use the same deterministic fallback when the source GlobalId is missing or invalid.
  
  Merged exports keep conversion-created proxies distinct when a GUID is shared. If a model repeats a GUID, its first emitted record retains that GUID.

## 13.0.0

### Major Changes

- [#10382](https://github.com/LTplus-AG/ifc-lite/pull/10382) [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b) Thanks [@louistrue](https://github.com/louistrue)! - Read and write georeferencing from the SDK, the CLI and the MCP server.
  
  - SDK: `bim.georef.get/set/update/remove` on headless contexts, plus `readGeoreferencing(store)`. Each write is one undo step: `mutation_undo` takes a whole write back, never part of one, and `get()` reports what the export contains, or says it cannot: when a generic edit (a positional attribute, a re-pointed `MapUnit` or conversion reference, an edited unit record, a retyped or second conversion record created through the store API) changes something the state is read from that `get()` does not interpret, `get().untrusted` lists why, a same-name unit is not carried, `update` refuses with `UNSUPPORTED_RECORD`, and a record created through the generic API blocks `set`/`update`/`remove` until it is deleted. IFC4/IFC4X3 write `IfcProjectedCRS` + `IfcMapConversion` (IFC4X3 with FactorX/Y/Z: `IfcMapConversionScaled`) through the exporter's existing georeferencing writer; IFC2X3 writes the `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets. Writes fail closed with a `GeoreferencingError` naming the missing input: no CRS, map unit, scale or factor is guessed, a model without a representation context (IFC2X3: IfcSite) is refused, an existing georeferencing is replaced only with `replace: true`, contradicting values are refused, and unknown keys are refused by `set` and `update` alike. A map unit is carried from an existing same-named CRS only when the reader resolved it. FactorX/Y/Z are accepted only for FILE_SCHEMA `IFC4X3` / `IFC4X3_ADD2` (not the IFC4X3 release candidates). `bim.export.ifc` throws when the exporter could write the session's georeferencing only in part. On IFC2X3, `Description` is written as IfcText and a CRS rename carries `ePSet_MapConversion.TargetCRS` along.
  - CLI: `ifc-lite georef show|set|update|remove`; `info` reports the model's georeferencing.
  - MCP: `georeferencing_write`; `georeferencing` now also returns the SDK shape as `georef`, including unsaved session writes.
  - Export: `StepExporter` writes `IfcMapConversionScaled` when all three factors are requested and the output FILE_SCHEMA declares it (`IFC4X3` / `IFC4X3_ADD2`; otherwise a plain `IfcMapConversion` and a warning), and edits FactorX/Y/Z on an existing scaled conversion (Rust mutation-log writer in parity). New: `isExpressibleMapUnit`, `declaresMapConversionScaled`, and `stats.georeferencingWarnings` (the warnings of the georeferencing phase).
  - Parser: the on-demand georeferencing reader now resolves a conversion-based MapUnit through its IfcMeasureWithUnit, so `US SURVEY FOOT` (as ifc-lite itself writes it) no longer reads back as METRE. `ProjectedCRS.mapUnitResolved` (new, optional) says whether `mapUnit` was read or is the METRE default for a unit the reader could not resolve, and an `IfcConversionBasedUnitWithOffset` MapUnit with a zero offset now resolves like its supertype (the Rust reader too).
  - Export: a georeferencing request that carries no plan (the viewer's own edits) and is incomplete (a new `IfcProjectedCRS` with no position, or a position missing Eastings, Northings or OrthogonalHeight) is refused with an error, in the TypeScript and the Rust writer. The viewer shows it as an export failure. A planned request (SDK, CLI, MCP) keeps the warning.
  
  Compatibility: the export package takes a major bump because incomplete new map-conversion requests now fail instead of fabricating zero coordinates. Callers creating a conversion must provide Eastings, Northings and OrthogonalHeight. The parser takes a conservative major bump because resolving FOOT, US SURVEY FOOT, zero-offset conversion-based units and their declared measure scale corrects the existing IFC unit-reading contract but changes returned unit/scale values for previously misread files; no exported name or input shape is removed. Callers must use the returned unit and scale rather than rely on the former incorrect METRE fallback for resolvable units.
  
  WASM compatibility: the public `exportStep` binding now throws when an unplanned new georeferencing request lacks a complete position, matching the TypeScript exporter refusal instead of returning bytes with fabricated zero coordinates. The WASM package therefore also takes a major bump.

### Minor Changes

- [#10736](https://github.com/LTplus-AG/ifc-lite/pull/10736) [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e) Thanks [@louistrue](https://github.com/louistrue)! - Version geometry diagnostics as schema 6 when silent rectangular cuts are measured by surface area and volume. Older payloads retain their triangle-count semantics. When a browser load combines diagnostic batches from both versions, only measured batches contribute to the schema 6 count. The WASM pipeline diagnostics report publishes the same measured count as schema 2.

### Patch Changes

- [#9386](https://github.com/LTplus-AG/ifc-lite/pull/9386) [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef) Thanks [@louistrue](https://github.com/louistrue)! - Report representation work-budget refusals separately from unsupported items and failed geometry. Diagnostics include the budget, allowance, demand and affected product/source identity, with a complete count and at most sixteen details. Budget refusals no longer inflate totalUnsupportedItems; console output includes a bounded refusal summary.

- [#10862](https://github.com/LTplus-AG/ifc-lite/pull/10862) [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c) Thanks [@louistrue](https://github.com/louistrue)! - The Rust exporter reconciles enum members in the slots of a renamed type, as the TypeScript one already did ([#10856](https://github.com/LTplus-AG/ifc-lite/issues/10856)). An IfcElectricDistributionPoint function the IFC4 board enum lacks (`.ALARMPANEL.`) becomes `.USERDEFINED.` with its name in `ObjectType`, and on the way down a board member outside IFC2X3's point enum becomes `.USERDEFINED.` with its name in `UserDefinedFunction`. No valid IFC4 or IFC4X3 board member is outside it, so this covers a member the source enum does not define either, such as IfcDistributionBoard's `.DISPATCHINGBOARD.` written on an IfcElectricDistributionBoard. In both exporters the enum policy now finds a label IFC2X3 names by the end of the enum attribute, so IFC4 `IfcDerivedUnit` and `IfcObjective` members IFC2X3 lacks keep their names in `UserDefinedType` and `UserDefinedQualifier` instead of being refused or written as `.NOTDEFINED.`.

- [#10872](https://github.com/LTplus-AG/ifc-lite/pull/10872) [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion between IFC2X3 and IFC4/IFC4X3 keeps the link between a document and its references ([#10846](https://github.com/LTplus-AG/ifc-lite/issues/10846)). An upgrade writes each reference listed in IFC2X3 `IfcDocumentInformation.DocumentReferences` into the reference's IFC4 `ReferencedDocument`, so a valid IFC2X3 source gives output that passes `IfcDocumentReference.WR1`. WR1 allows a Name or a ReferencedDocument, not both, in IFC2X3 too, so a listed reference with a Name comes only from an invalid source: its upgrade drops the Name. A reference identified only by its Name keeps it and is not linked, since IFC4 needs a Location, Identification or Name. Both cases are reported, and the loss preview lists the dropped Names. A downgrade collects the references back into `DocumentReferences`. A reference listed by two documents keeps the first, and the second listing is reported. The conversion loss report no longer lists a link the export moves. Like the structural prepasses, this needs an unedited full single-model export. A merged export does not arm it.

- [#10789](https://github.com/LTplus-AG/ifc-lite/pull/10789) [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion no longer reads a slot that holds only a comment and `$` (or `*`) as a value ([#10779](https://github.com/LTplus-AG/ifc-lite/issues/10779)). The Rust exporter stops counting such a slot in `attribute_values_dropped`, and both converters write `$` when an attribute map would have carried it.

- [#10806](https://github.com/LTplus-AG/ifc-lite/pull/10806) [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion writes `IfcMonetaryUnit.Currency` in the target's type ([#10778](https://github.com/LTplus-AG/ifc-lite/issues/10778)). IFC2X3 declares it an `IfcCurrencyEnum` (`.EUR.`), IFC4 and IFC4X3 an `IfcLabel` (`'EUR'`), and the value used to pass through unchanged, invalid in either direction. IFC5 is treated as IFC4X3. An upgrade writes the member as a label; a downgrade writes a label that names an IFC2X3 member as that member and anything else as `$`, which the IFC2X3 required-slot warning reports and the Rust exporter counts as dropped.

- [#10849](https://github.com/LTplus-AG/ifc-lite/pull/10849) [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion between IFC2X3 and IFC4/IFC4X3 writes IfcProcedure, IfcObjective and IfcDocumentInformation in the target's layout ([#10807](https://github.com/LTplus-AG/ifc-lite/issues/10807)). Their attribute lists have the same length in both schemas, so they passed through by position: an IFC2X3 `ProcedureType` landed in IFC4's `LongDescription`. Each now has a reviewed attribute map (`ProcedureType` -> `PredefinedType`, `DocumentId` -> `Identification`, an IfcMetric `BenchmarkValues` wrapped into IFC4's list); values with no target slot are reported dropped.

- [#10680](https://github.com/LTplus-AG/ifc-lite/pull/10680) [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967) Thanks [@louistrue](https://github.com/louistrue)! - For unedited, full-model exports, the Rust STEP exporter now carries IfcStructuralAction.CausedBy between IFC2X3 and IFC4 as the TypeScript one does: the upgrade writes an IfcRelAssignsToProduct named 'Causes', and the downgrade fills CausedBy from one such relationship naming one point reaction ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)).
  
  Both exporters now reject a Causes relationship as evidence for CausedBy when RelatedObjects contains a non-reference item.

- [#10717](https://github.com/LTplus-AG/ifc-lite/pull/10717) [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81) Thanks [@louistrue](https://github.com/louistrue)! - Both STEP exporters now leave IfcStructuralAnalysisModel.SharedPlacement unset on an IFC2X3 to IFC4 export when any IfcRelAssignsToGroup grouping items into that model lists a non-reference item, since the model's items are then not fully known. The readable items of such a grouping still count as grouped by that model, so another model grouping one of them gets no SharedPlacement either ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)).
  
  The TypeScript loss report for IFC4 to IFC2X3 follows the same rule: it no longer lists SharedPlacement as restored for such a model.

- [#10725](https://github.com/LTplus-AG/ifc-lite/pull/10725) [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864) Thanks [@louistrue](https://github.com/louistrue)! - Both STEP exporters now read a structural carrier property set ('IFC4 IfcStructuralLoadCase', Pset_StructuralSurfaceMemberVaryingThickness) in full or not at all ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)). A set whose relationship lists a non-reference, or that lists a property it cannot read, gives no value. It still counts as present for the objects it names, so on an IFC2X3 to IFC4 export the Rust writer no longer adds a second thickness set beside it, and a load group named by two such sets stays a load group. Property names beside a STEP comment, and a relationship or set with extra trailing slots, now read the same in both.

- [#10857](https://github.com/LTplus-AG/ifc-lite/pull/10857) [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion keeps the label of a `.USERDEFINED.` type across IFC2X3 and IFC4/IFC4X3 ([#10824](https://github.com/LTplus-AG/ifc-lite/issues/10824)). IFC2X3 holds it in `UserDefinedControlType` (IfcWorkPlan, IfcWorkSchedule), `UserDefinedProcedureType` (IfcProcedure) or `UserDefinedFunction` (IfcElectricDistributionPoint); IFC4 holds it in `ObjectType`. An upgrade writes it into an unset `ObjectType` instead of dropping it; a downgrade writes `ObjectType` into the unset IFC2X3 attribute, which IFC2X3's WHERE rule requires. A set `ObjectType` is kept and the IFC2X3 label is dropped. The Rust exporter counts the label as dropped only then; the per-type loss report still names it, since it cannot see which records carried it. IfcElectricDistributionPoint also converts in IfcElectricDistributionBoard's layout now, both ways (it kept ten attributes under the nine-attribute IFC4 type).

- [#10825](https://github.com/LTplus-AG/ifc-lite/pull/10825) [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion reports a record written with PredefinedType `.USERDEFINED.` and its label attribute (`ObjectType`, `ElementType`, `ProcessType` or `ResourceType`) unset, which the target schema's USERDEFINED rule rejects ([#10780](https://github.com/LTplus-AG/ifc-lite/issues/10780)): for example an IFC2X3 IfcWorkPlan upgraded to IFC4. The converter does not invent a label. Both exporters add a warning ("N record(s) say PredefinedType .USERDEFINED. without the label their rule needs") naming the types; the Rust exporter counts the records in `enum_values_refused`. The rule set is derived from the EXPRESS WHERE rules of IFC2X3, IFC4 and IFC4X3.

- [#10878](https://github.com/LTplus-AG/ifc-lite/pull/10878) [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion no longer writes a value the target slot's type cannot hold ([#10847](https://github.com/LTplus-AG/ifc-lite/issues/10847)). An attribute that keeps its name across IFC2X3, IFC4 and IFC4X3 can change type. An IFC2X3 `IfcCalendarDate` reference in IFC4 `IfcClassification.EditionDate`, an `IfcTimeMeasure` number in an `IfcDuration` slot, or an IFC4 `IFCDATE(...)` property value in IFC2X3 is now written as `$`, counted as dropped and named in the export warnings. Values that convert without loss are converted: an IFC4 `IfcParameterValue` is wrapped for IFC4X3's `IfcCurveMeasureSelect` and unwrapped back, and an integral count becomes an IFC4X3 INTEGER, typed (`IFCCOUNTMEASURE(3.)`) or not; a fractional typed count is dropped, and in a positional aggregate (a table row, a time series value) that empties the whole aggregate. A one-member IFC4 `IfcPropertySetDefinitionSet` becomes its member in IFC2X3. Positional aggregates (a table's cells, a time series' values, IfcPropertyTableValue's paired lists) are dropped whole rather than member by member, and a required aggregate that may be empty becomes `()` when every member is dropped. `docs/architecture/schema-value-forms.md` lists every affected slot.

## 12.3.0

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

- [#9482](https://github.com/LTplus-AG/ifc-lite/pull/9482) [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b) Thanks [@louistrue](https://github.com/louistrue)! - Export Rhino .3dm from the CLI (`--format 3dm`) and MCP (`export_3dm`). The scene builder ships as the separate `@ifc-lite/wasm/rhino` payload, loaded by `@ifc-lite/geometry`'s `exportRhinoScene` on first use, so the default engine wasm does not grow.

- [#8876](https://github.com/LTplus-AG/ifc-lite/pull/8876) [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in skipVoids geometry generation for gross hosts, preserving authored booleans and filling meshes.

### Patch Changes

- [#9246](https://github.com/LTplus-AG/ifc-lite/pull/9246) [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2) Thanks [@dependabot](https://github.com/apps/dependabot)! - Refresh bundled third-party notices to match the locked Cargo dependency closure and preserve the corresponding upstream licence texts.

- [#10396](https://github.com/LTplus-AG/ifc-lite/pull/10396) [`575b0c3`](https://github.com/LTplus-AG/ifc-lite/commit/575b0c34f4175b257d21ec69beae02fd0a7e610a) Thanks [@louistrue](https://github.com/louistrue)! - A face written as several `IfcFaceOuterBound` loops meshes as its regions on every product: a loop in no other loop is a region and a loop inside another is its opening, where the generic pipeline kept the last loop as the ring and made the earlier ones holes.

- [#10509](https://github.com/LTplus-AG/ifc-lite/pull/10509) [`428b14c`](https://github.com/LTplus-AG/ifc-lite/commit/428b14cbc58781b065e647076bc420f2c0ed8b27) Thanks [@louistrue](https://github.com/louistrue)! - Void cuts stay closed in more cases: a consolidated host that sliver cleanup or the rim weld used to tear, a prism cut through cleanup and consolidation (kept even where consolidation cannot keep it closed), a cut section welded the way the half-space cap is, and a cut chipped by a touching opening, which is now retried. An opening is bounded by its placed vertices. A sliver is split only when the split improves the result, and a narrow face whose short edge lies inside its region is kept.

- [#9243](https://github.com/LTplus-AG/ifc-lite/pull/9243) [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 export now validates where a placement places no product or several. IFC2X3 requires exactly one, IFC4 allows any number, and ifc-lite writes both cases: a column on a grid sits under a local placement below its `IfcGridPlacement`, and a blank model's site and building share one placement. On IFC2X3 export, a column with no heading and no offset in plan keeps its grid binding, folded into a single `IfcGridPlacement` that carries its height as the intersection's third offset. A column with a heading or an offset gets a plain `IfcLocalPlacement` in the grid's frame at the same position. A shared placement is copied for each further product. IFC4 and IFC4X3 exports are unchanged.

- [#9883](https://github.com/LTplus-AG/ifc-lite/pull/9883) [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2) Thanks [@louistrue](https://github.com/louistrue)! - Rhino .3dm export stamps the layers that stand for the project and the spatial structure (site, building, storey) with `IFC::GlobalId` and `IFC::Class` layer user text, and storeys with `IFC::Elevation` in metres, so a reader can rebuild the IFC spatial tree from the layer table. `RhinoLayer` in the scene manifest gains a required `userStrings` field, which `writeRhino3dm` writes with `Layer.setUserString`.

- [#9937](https://github.com/LTplus-AG/ifc-lite/pull/9937) [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis models draw more of what the file states ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Reactions draw as glyphs in their own colour (`reaction: true` on the glyph). IFC2X3 varying linear actions draw their `SubsequentAppliedLoads`, interpolated along the member. A point action with only a placement draws where that placement puts it on its curve or surface item. An `IfcRelConnectsStructuralActivity` written with its two ends swapped is read as the same link. For structural members only, the mesh pipeline now also draws topology typed `'Undefined'`, IFC2X3 members held in a bare `IfcProductRepresentation`, bare `IfcFace` surfaces, faces on an `IfcCurveBoundedPlane`, and faces made of several outer bounds (AxisVM, GeometryGym). Every other product meshes as before.

- [#10318](https://github.com/LTplus-AG/ifc-lite/pull/10318) [`16008fa`](https://github.com/LTplus-AG/ifc-lite/commit/16008fa91b391bad93b2b3920b290ac0193a7b50) Thanks [@louistrue](https://github.com/louistrue)! - A recess that stops less than a millimetre short of the far face of its host keeps the skin behind it. An 11 mm recess in a 12 mm finish layer used to be pushed through the remaining 1 mm. Two rules of the void cut read a host face within about a millimetre of a cutter cap as lying on it, and a third missed a recess that starts on a face the facet weld had rounded to the kernel grid. All three now take their bounds from the grid (61 um for the first two, half a step for the third). On a Revit wall this returns 0.140 m2 of surface and 70 cm3.

- [#9186](https://github.com/LTplus-AG/ifc-lite/pull/9186) [`61ada75`](https://github.com/LTplus-AG/ifc-lite/commit/61ada754aaac4adfbacbfd541f63e9b99d34a1c3) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Large mapped representations load again ([#9102](https://github.com/LTplus-AG/ifc-lite/issues/9102)). A product whose mapped `SurfaceModel` held 65,536 or more items, such as an `IfcFlowTerminal` with 89,023 `IfcShellBasedSurfaceModel` surfaces, lost all its geometry after 10.4 and was reported only as a dropped `IfcMappedItem`. The representation walk charged the first read of every `Items` list against its fixed work budget, so a single wide, acyclic list that 10.4 meshed completely went over the cap. Now a first read of a distinct `Items` list pays only for references that repeat an earlier one in the same list, such as `(#B,#B,…)`; its distinct items are bounded by the file itself and cost nothing. Every repeated read, the way a branching DAG fans out, still pays in full before anything is materialized, and every mapped-item attempt still pays as before, since each one expands a shared source. Cycles and pathological expansion remain bounded.

## 12.2.0

### Minor Changes

- [#8410](https://github.com/LTplus-AG/ifc-lite/pull/8410) [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19) Thanks [@louistrue](https://github.com/louistrue)! - Retained face sets can now be cut and copied. A Boolean, opening, mirrored or non-uniform copy of an `IfcTriangulatedFaceSet` or `IfcPolygonalFaceSet` stitches a closed solid from its authored triangles, up to 8,192 triangles, and keeps persistent `row(k)` face keys through the cut. An open shell or a larger set refuses `operation_unsupported` there; uncut face sets are unaffected. A retained engine now needs a worker built with the polyhedron capability. The default exact engine and default wasm are unchanged.

- [#8416](https://github.com/LTplus-AG/ifc-lite/pull/8416) [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659) Thanks [@louistrue](https://github.com/louistrue)! - Retained face sets now publish their `IfcIndexedColourMap` and `IfcIndexedTriangleTextureMap`, also through a cut. A published part carries `palette` (one entry per triangle) and `texture` (source UVs, six per triangle), each taken from the source row its persistent face key names; a new vertex at a cut interpolates its row's authored UVs. The retained viewer splits one mesh per palette colour and textures with exact's V-flipped UVs. A map exact had to repair, an unreadable row, or a texture on an `IfcPolygonalFaceSet` refuses `appearance_unsupported`; nothing publishes as a plain colour in their place. The default exact engine and default wasm are unchanged.

- [#8408](https://github.com/LTplus-AG/ifc-lite/pull/8408) [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491) Thanks [@louistrue](https://github.com/louistrue)! - Retained products can now use `IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet` bodies. An uncut face set publishes its authored triangles in full f64 with no kernel call, including open shells, and every triangle carries a persistent face key `row(k)` naming its authored row. Face sets with a texture or indexed colour palette refuse `appearance_unsupported`, and a Boolean, opening or affine copy of a face set still refuses. The default exact engine and default wasm are unchanged.

### Patch Changes

- [#8362](https://github.com/LTplus-AG/ifc-lite/pull/8362) [`fc6eceb`](https://github.com/LTplus-AG/ifc-lite/commit/fc6eceba53a538b826bc05073c2b55bb1a2fef73) Thanks [@louistrue](https://github.com/louistrue)! - Decode the prepass void and style wire arrays, collect full indexed-colour palettes, and group don't-bake occurrences through the same Rust helpers the native pipeline uses. Geometry batch output and the public API are unchanged.

- [#8367](https://github.com/LTplus-AG/ifc-lite/pull/8367) [`be22560`](https://github.com/LTplus-AG/ifc-lite/commit/be22560cb4c4c260fb08de8a960990b9f106feee) Thanks [@louistrue](https://github.com/louistrue)! - Symbolic (2D plan) extraction now finds styled items and their presentation-style-assignment wrappers in one pass over the file instead of two. The extracted lines, fills, texts and their colours are unchanged.

- [#8353](https://github.com/LTplus-AG/ifc-lite/pull/8353) [`1a3d4a8`](https://github.com/LTplus-AG/ifc-lite/commit/1a3d4a83a79bdad791125eebc64a6a69776c7b42) Thanks [@louistrue](https://github.com/louistrue)! - With merge layers on, a building element part whose aggregate relationship lists it as a bare reference instead of a list is now skipped like a listed part. Opening propagation already accepted bare references; the merge-layers part map now uses the same aggregate reading. Well-formed files produce the same geometry as before.

- [#8366](https://github.com/LTplus-AG/ifc-lite/pull/8366) [`32f8544`](https://github.com/LTplus-AG/ifc-lite/commit/32f8544d1de26a0191d75251313c2d860d910f23) Thanks [@louistrue](https://github.com/louistrue)! - `buildPrePassOnce` now builds the type-geometry sets and the material-layer index from its own scan and installs them for `processGeometryBatch`, the way the streaming pre-pass already hands them to workers. With merge layers on, part skipping reuses the same material-layer index, and skips its aggregate scan entirely when nothing is sliceable. First batches no longer re-scan the whole file for these. Geometry is unchanged. With merge layers on, the `[ifc-lite layers]` console diagnostic now prints as it already did with merge layers off.

- [#8347](https://github.com/LTplus-AG/ifc-lite/pull/8347) [`b85f83d`](https://github.com/LTplus-AG/ifc-lite/commit/b85f83d63b54a8c9c48094f1892e1f4821f0eaf0) Thanks [@louistrue](https://github.com/louistrue)! - The browser console summary of CSG and opening diagnostics is now formatted from the same `GeometryDiagnostics` the geometry batch returns, so the console and the typed diagnostics can no longer disagree ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). The headline, opening classifier, `rect_fast`, refused-reference and dropped-item lines are unchanged. The others change:
  
  - **Worst-failing hosts** lists up to 16 hosts (was 10), ordered by failure count and then by ascending product id, so the list is the same on every run. The header reads `Worst-failing hosts (N shown, by failures then id):`. Each host line no longer lists its openings' kinds.
  - **Breakdown** prints `Reason=count, …` (count descending, ties by reason) instead of a Rust debug list.
  - **By host type**, the per-type host and opening roll-up, is removed from the failure warning and from the `Opening pipeline: 0 CSG failures. N hosts with openings.` note.
  - **Silent no-op** reports the diagnostics' `silentNoOps` count, which leaves out a host that also recorded a CSG failure, and no longer lists the hosts.
  
  A batch with nothing to report still prints nothing. The returned diagnostics are unchanged.

- [#8369](https://github.com/LTplus-AG/ifc-lite/pull/8369) [`0684ccc`](https://github.com/LTplus-AG/ifc-lite/commit/0684ccc3fa758b75ef6d8fe9deb8b24e825b5983) Thanks [@louistrue](https://github.com/louistrue)! - `buildComponentFingerprints` now keys every property and quantity set on an entity. When an entity carries two or more sets of the same name, the first keeps `pset:<Name>` and each later one gets an ordinal in the prefix, such as `pset#2:<Name>` or `qset#2:<Name>`. Previously the last set overwrote the others, so an entity could be reported `modified` with an empty `changedComponents` ([#8136](https://github.com/LTplus-AG/ifc-lite/issues/8136)). Keys for entities without repeated set names are unchanged.

- [#8412](https://github.com/LTplus-AG/ifc-lite/pull/8412) [`5585ccc`](https://github.com/LTplus-AG/ifc-lite/commit/5585ccc95bcc9289ae8be4c3355323e926366f79) Thanks [@louistrue](https://github.com/louistrue)! - Diff comparisons are faster. `DiffModelHandle.compare` and `diffModels` spend less time matching entities and component hashes, no longer rebuild the default class families on every call, and pass only the options a caller set across the WASM boundary. In native timing the comparison work drops by about 60% on a 17,000-object revision and by about 70% on AC20-FZK-Haus. Results are unchanged ([#8351](https://github.com/LTplus-AG/ifc-lite/issues/8351)).

- [#8350](https://github.com/LTplus-AG/ifc-lite/pull/8350) [`83ef670`](https://github.com/LTplus-AG/ifc-lite/commit/83ef670305f048f2a236d447a55291606d18d470) Thanks [@louistrue](https://github.com/louistrue)! - Count type records whose geometry is omitted because the full decoder rejects them, as the additive `omittedTypeRecords` field of the version 1 pipeline diagnostics JSON (distinct records per load, never counted as input refusals). The native pipeline now drops the same records before scheduling instead of running jobs that can only fail, leaving mesh output unchanged, and reports them through the new defaulted `ProcessingSink::on_omitted_type_records` event.

- [#8349](https://github.com/LTplus-AG/ifc-lite/pull/8349) [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243) Thanks [@louistrue](https://github.com/louistrue)! - Scaled map-conversion normalization (the Cesium ion compatibility export) now accepts a bare `IfcTypeProduct.RepresentationMaps` reference (`#n`) and wraps that map exactly as the list form `(#n)`, matching how geometry and EntityRows already read it. It used to refuse the whole normalization with "type RepresentationMaps is not a list". Typed wrappers such as `IFCREPRESENTATIONMAP(#n)` and lists with non-reference members are still refused atomically, with no patches.

- [#8357](https://github.com/LTplus-AG/ifc-lite/pull/8357) [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7) Thanks [@louistrue](https://github.com/louistrue)! - The native pass can now report each mesh's IFC-authored finish itself ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). `ifc-lite-processing` adds `Features::finishes` (off by default) and `ProcessingSink::on_finishes`, which has a no-op default. With the feature on, `on_finishes` fires immediately before every `on_batch` with one entry per mesh, joined by the same rule `ModelFinishes` uses, from the pass's own scan and index. With the feature off, sinks and output are unchanged.
  
  The server's JSON, Parquet, optimized-Parquet and streaming routes use the event, so they no longer scan each upload a second time to find finishes. Response bodies are unchanged.

- [#8421](https://github.com/LTplus-AG/ifc-lite/pull/8421) [`0d38459`](https://github.com/LTplus-AG/ifc-lite/commit/0d38459eae8f8c7f4a286992597d2db7ec52ffe1) Thanks [@louistrue](https://github.com/louistrue)! - Two openings authored flush, whose shared edges overlap only in part, are now cut as one opening. Before the coaxial footprint union, each footprint vertex was snapped onto an earlier footprint, which closes a seam only where both ends of the shared span are vertices of the later footprint. Where one end is a corner of the earlier footprint lying on the later one's edge, that edge stayed a rounding off the corner, the union kept two prisms, and a strip of host survived between them whenever the seam was not axis-aligned in the cut frame. Every edge is now split at each other footprint's vertex within the same noise radius, so both carry the shared span with the same endpoints and the union fuses them. On ISSUE_129 slab [#12381](https://github.com/LTplus-AG/ifc-lite/issues/12381) (a rectangle against a pentagon, flush for 1.32 m) this removes 3.16 m2 of strip faces and 4 slivers.

- [#8401](https://github.com/LTplus-AG/ifc-lite/pull/8401) [`c7ddb2b`](https://github.com/LTplus-AG/ifc-lite/commit/c7ddb2b9a0aa071d6c67048dfbdf3ba32035e87c) Thanks [@louistrue](https://github.com/louistrue)! - A mapped item whose `IfcCartesianTransformationOperator3D` omits `Axis2` now follows IFC's `IfcBaseAxis`: the missing Y axis defaults to +Y projected against Axis3 and Axis1, not Axis3 × Axis1. When the two point opposite ways, which happens for example with Axis1 = −X, or with Axis3 = −Z and no Axis1, the operator is a mirror, as IfcOpenShell builds it. Before this change ifc-lite drew a 180° rotation instead, so asymmetric mapped geometry came out on the wrong side, with the right volume but the wrong position and handedness. Right-handed operators, which every exporter in the test corpora writes, give bit-identical output. The 2D operator is unchanged: IFC defines its omitted Axis2 as the orthogonal complement of Axis1.

- [#8358](https://github.com/LTplus-AG/ifc-lite/pull/8358) [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite-processing` adds `ParseResponse::from_result`, the single mapping from a `ProcessingResult` to the serialised parse response ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). The FFI DLL and the server's `POST /api/v1/parse` now both build on it. The server still adds Y-up meshes, IFC-authored finishes and symbolic data with provenance on top. The FFI buffer is unchanged byte for byte: it still carries no finishes, and a pinned test now checks that.

- [#8527](https://github.com/LTplus-AG/ifc-lite/pull/8527) [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a) Thanks [@louistrue](https://github.com/louistrue)! - Record maintainer licence elections and include pinned Emscripten author attribution in the shipped third-party notices.

- [#8370](https://github.com/LTplus-AG/ifc-lite/pull/8370) [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13) Thanks [@louistrue](https://github.com/louistrue)! - Record the maintainer's licence elections for `r-efi` (MIT) and `wide` (Zlib) in the shipped `THIRD_PARTY_NOTICES.txt`.

- [#8415](https://github.com/LTplus-AG/ifc-lite/pull/8415) [`2aa7abf`](https://github.com/LTplus-AG/ifc-lite/commit/2aa7abf2e4032783ac9d88fe31339e21013d048b) Thanks [@louistrue](https://github.com/louistrue)! - Retained geometry (opt-in, [#7955](https://github.com/LTplus-AG/ifc-lite/issues/7955)): the retained session no longer reads the whole file a second time to join authored metallic/roughness. `ifc-lite-processing` adds `ModelFinishes::from_source`, which joins finishes from the candidate scan's styled-item spans and the source's own entity index, so a large model's browser heap no longer carries a second per-entity index (on a 177 MB model, the finish join holds 38 MB instead of 143 MB). The finishes it joins are the ones the rescan joined. The default exact path and its output are unchanged.
  
  In the viewer, a model loaded with the retained kernel exports GLB from the meshes the viewer holds instead of re-meshing its file with the exact engine, so the GLB is the geometry on screen. USD, Cesium ion and the energy models (HBJSON, DFJSON) can only re-mesh the file, so their commands are disabled with a reason while a retained model is loaded, and IFC5 exports containing geometry and the georeferencing panel's KMZ button refuse an incomplete retained model. IFC4 STEP export, IFC5 changes-only export and IFC5 export with Include Geometry disabled remain available. The exact-only dialogs recheck the live policy at submission, including when a model changes kernels after opening the dialog. Models loaded with the exact kernel are unaffected.
  
  Sectioned IFC4 STEP export rebuilds geometry with the exact kernel and is refused at submission when a participating model is retained, including from an already-open dialog. The IFC ribbon stays available: unsectioned STEP and property-only IFC5 exports remain available with section planes visible. The section-export and georeferencing KMZ gates check the exported models, so an unrelated retained model does not block a selected exact model.

- [#8472](https://github.com/LTplus-AG/ifc-lite/pull/8472) [`255876e`](https://github.com/LTplus-AG/ifc-lite/commit/255876e0b9ea5e147c3cc19225445bcc40eb03c1) Thanks [@RPGAVINA](https://github.com/RPGAVINA)! - `IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` now roll a non-circular section about the directrix as ISO 10303-42 defines it, from the `ReferenceSurface` (`IfcSurfaceOfLinearExtrusion`, `IfcPlane`) or the `FixedReference`, instead of a rotation-minimising frame. Revit slab edges and light fixtures swept along an arc no longer come out rolled 90° ([#8437](https://github.com/LTplus-AG/ifc-lite/issues/8437)). Sweeps without a usable reference, and circular profiles, are unchanged.

- [#8402](https://github.com/LTplus-AG/ifc-lite/pull/8402) [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31) Thanks [@louistrue](https://github.com/louistrue)! - An opening that could not be used to cut its host left no trace in the geometry diagnostics: when its id did not decode, or its own body failed to mesh or meshed empty, the host was kept whole and nothing said why. Such an opening is now counted as one dropped item in `unsupportedItemsByType`, under the opening's type (for example `IfcOpeningElement`), or under `IfcFeatureElementSubtraction` when the id itself could not be read. It is counted once per opening per geometry router, so the CLI `diagnose-geometry` report and the viewer's load report now answer "why didn't this window get cut".
  
  Because `totalUnsupportedItems` / `unsupportedItemsByType` now count more than they did, `GeometryDiagnostics.schemaVersion` moves from 3 to 4 (count-semantics change). No field is added or renamed, and mesh output is unchanged.

- [#8427](https://github.com/LTplus-AG/ifc-lite/pull/8427) [`d8f3e69`](https://github.com/LTplus-AG/ifc-lite/commit/d8f3e69228ea51820938f540baf26db9789adbc6) Thanks [@louistrue](https://github.com/louistrue)! - Update the `zip` crate to 9.0.5 for GHSA-m665-v7pm-7grj.

## 12.1.0

### Minor Changes

- [#8285](https://github.com/LTplus-AG/ifc-lite/pull/8285) [`8a7d4ff`](https://github.com/LTplus-AG/ifc-lite/commit/8a7d4ff5bc5d095668d4e9f70cc4e8021176289f) Thanks [@louistrue](https://github.com/louistrue)! - Retained products now publish their resolved appearance. Every published part carries `color`, plus `geometryItemId` when it comes from an authored geometry item (type-map and unbound parts carry none, as in exact) and `materialName` when authored, resolved through the exact engine's own colour resolver, and `IfcAppearance` is discharged, so it is no longer listed in `obligationsUnmet` (with M4, surface normals and persistent faces also discharged, fully proved products publish `final` with no unmet obligations). A binding that carries a texture or an indexed colour palette refuses `appearance_unsupported`. The retained viewer joins the authored metallic/roughness finish. The default exact engine and default wasm are unchanged.

- [#8299](https://github.com/LTplus-AG/ifc-lite/pull/8299) [`ae8a763`](https://github.com/LTplus-AG/ifc-lite/commit/ae8a76355e8cbc167b6c6decc72b4f26a67e6ce9) Thanks [@louistrue](https://github.com/louistrue)! - Add optional retained-only GPU instancing for byte-identical rigid mapped products.
  Retained reports identify candidate instance groups from `instanceKey`; remove the
  unused raw `RetainedShapeProduct.instanceGroup` field. OBJ keeps all occurrences baked.
  Retained-only bounds and first-frame updates use the loaded source kernel; exact
  loads keep their existing shard drain, camera fitting, and milestone timing.

- [#8324](https://github.com/LTplus-AG/ifc-lite/pull/8324) [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec) Thanks [@louistrue](https://github.com/louistrue)! - Retained products publish as `final` when opening, layer and presentation proofs are complete. Products with remaining obligations retain their shape-only marker. OBJ headers, reports and the viewer reflect the same state; material bands resolve their own appearance through exact’s resolver.

- [#8266](https://github.com/LTplus-AG/ifc-lite/pull/8266) [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1) Thanks [@louistrue](https://github.com/louistrue)! - Expose explicitly owned DiffModelHandle snapshots with prepareDiffModel, compare,
  idempotent dispose and Symbol.dispose. Add stripPlacementGeometry for comparing
  the same resident models across geometry capability options, preserving exact
  JS-stripping output. Document diffModels as the per-call one-shot convenience.

- [#8302](https://github.com/LTplus-AG/ifc-lite/pull/8302) [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal-only batch fingerprint entry point for in-repo adapters and compact lossless WASM transport. The internal subpath has no semver guarantee; existing public APIs retain their behavior.

### Patch Changes

- [#8324](https://github.com/LTplus-AG/ifc-lite/pull/8324) [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec) Thanks [@louistrue](https://github.com/louistrue)! - Publish retained material bands for eligible straight and circular-axis walls, remove their shared interface caps atomically, and report layer tags, certified band volumes and `layer_caps_unresolved` refusals. Exact geometry output is unchanged.

- [#8300](https://github.com/LTplus-AG/ifc-lite/pull/8300) [`d3eb48a`](https://github.com/LTplus-AG/ifc-lite/commit/d3eb48a12d3b5982603e023961e0709c5933429d) Thanks [@louistrue](https://github.com/louistrue)! - Accept bare `IfcTypeProduct.RepresentationMaps` references in browser geometry discovery and in exported EntityRows, matching native geometry. Typed wrappers remain refused. Tabular and semantic exports now include orphan type rows for bare map references.

- [#8281](https://github.com/LTplus-AG/ifc-lite/pull/8281) [`2b62959`](https://github.com/LTplus-AG/ifc-lite/commit/2b629592f6c47cfe8958adc128b5309c0bfcf4e0) Thanks [@louistrue](https://github.com/louistrue)! - Support chained plane halfspace Differences in the opt-in retained geometry path. Preserve AgreementFlag and host-frame semantics, skip bounds-proven identity clips, and refuse a clip that consumes the host without publishing partial geometry.

- [#8322](https://github.com/LTplus-AG/ifc-lite/pull/8322) [`774052a`](https://github.com/LTplus-AG/ifc-lite/commit/774052abc729411e8b9ba8512aeaada61d9e4cb2) Thanks [@louistrue](https://github.com/louistrue)! - Include the wasm_sync Apache-2.0 licence election and the exact-release source URL template in third-party notices. Retained engine binaries remain separately staged.

- [#8320](https://github.com/LTplus-AG/ifc-lite/pull/8320) [`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af) Thanks [@louistrue](https://github.com/louistrue)! - Reset derived geometry caches and installed style finishes when a reused IfcAPI starts a new prepass or installs an entity index. Preserve source/index install ordering, staged sharded finalize finishes, diagnostics after cleanup, and persistent settings. The geometry worker re-sends style finishes after every content install, because the reset clears them.

- [#8316](https://github.com/LTplus-AG/ifc-lite/pull/8316) [`0ace993`](https://github.com/LTplus-AG/ifc-lite/commit/0ace993cc37265019ad3b3241f863caeb8179de9) Thanks [@louistrue](https://github.com/louistrue)! - Reuse completed BREP signatures across browser batches within one source epoch. Report refused input attempts and distinct refused records as additive fields in the version 1 pipeline diagnostics JSON. The Rust processing crate preserves the published constructible v1 diagnostics type and adds an extensible report wrapper.

- [#8327](https://github.com/LTplus-AG/ifc-lite/pull/8327) [`d6363d7`](https://github.com/LTplus-AG/ifc-lite/commit/d6363d7d5377b2f12620eb7ab9ddfc46a739cb58) Thanks [@louistrue](https://github.com/louistrue)! - Add analytic polygonal bounded halfspace cutters to the opt-in retained geometry path. Boxed halfspaces share plain-plane semantics and ignore Enclosure. Exact remains the default.

- [#8303](https://github.com/LTplus-AG/ifc-lite/pull/8303) [`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af) Thanks [@louistrue](https://github.com/louistrue)! - Add explicit internal retained model snapshots for repeated comparisons, with deterministic disposal and preserved opaque references.
  
  Reduce native fingerprint projection, UTF-16 conversion, sorting and comparison transport allocations without changing canonical hashes or diff outputs.
  
  Bound dense fingerprint transport chunks after the full adapter snapshot to reduce full-model live-memory and packing cost. Sparse validation order remains unchanged.
  
  Stream private packed result entries, restore keys and original references by row index in one pass, and decode typed string dictionaries without an intermediate document graph. Public calls retain explicit per-call ownership.
  
  Avoid building and rebuilding an unused native result lookup index when the destination JavaScript runtime constructs `byKey`. Native callers retain the complete indexed result.
  
  Reserve a bounded component-map capacity from validated column partitions to avoid per-row growth during model construction.

- [#8319](https://github.com/LTplus-AG/ifc-lite/pull/8319) [`8303762`](https://github.com/LTplus-AG/ifc-lite/commit/83037622abbc521cbce5764036fb33c44cbdb856) Thanks [@louistrue](https://github.com/louistrue)! - Publish mirrored and scaled retained mapped results atomically, preserving outward winding. Refuse enlarged curved results, and results with partial-arc or oblique swept surfaces, with `incomplete` before any kernel work. Exact remains the default.

- [#8329](https://github.com/LTplus-AG/ifc-lite/pull/8329) [`2f028bb`](https://github.com/LTplus-AG/ifc-lite/commit/2f028bb080e8e5a1a0fb89539480de404e425400) Thanks [@louistrue](https://github.com/louistrue)! - Share serial prepass metadata indexes and consolidate content cache lifetimes while preserving load outputs and public API signatures.

## 12.0.0

### Major Changes

- [#8109](https://github.com/LTplus-AG/ifc-lite/pull/8109) [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2) Thanks [@louistrue](https://github.com/louistrue)! - Add public Rust/WASM bindings for live value normalization, identity-map derivation, lineage assembly, and sidecar creation, validation, serialization, and inspection. Preserve JavaScript observation order and arbitrary UTF-16 code units in lineage inputs. Prepare internal diff projections and iterable adapters without changing the public diff entry points in this layer. Add the raw `diffCheckFingerprintCollections` export, which the diff facade calls after projecting a sparse fingerprint collection so host string-length errors surface where the TypeScript oracle raises them ([#8114](https://github.com/LTplus-AG/ifc-lite/issues/8114)).
  
  Breaking: the generated raw `InitOutput.diffRekeyByLineage` export changed from seven numeric ABI parameters to six, and `initSync` exposes that export. Consumers that call the raw `InitOutput` entry directly must be recompiled against the new signature; the wrapped `diffRekeyByLineage(keys, value, deleted, policy)` function keeps its signature.

### Minor Changes

- [#8289](https://github.com/LTplus-AG/ifc-lite/pull/8289) [`a74ba25`](https://github.com/LTplus-AG/ifc-lite/commit/a74ba259ba0bdf634e7ea3509a1a0b4891651988) Thanks [@louistrue](https://github.com/louistrue)! - Rust-only: in `ifc-lite-export`, a new object in an export plan can name the product it is nested in through `NewObject::nest_in` (or `with_nest_in`), such as a pipe for its port. The host can be in the source or added earlier in the same plan. IFC4 and IFC4X3 write `IfcRelNests`, extending the host's existing one when it has one. IFC2X3 connects a port to its element through `IfcRelConnectsPortToElement` and nests anything else only under a product of its own class, as its `IfcRelNests` rule requires. With no `relative_to`, a nested object is placed relative to its host. These refuse the object: a host that is missing, deleted, not a product, or not allowed by the schema; a port whose host is not an element; a nested port with a container; and a new spatial structure element, which is aggregated into its container.

- [#8123](https://github.com/LTplus-AG/ifc-lite/pull/8123) [`2b8dd0f`](https://github.com/LTplus-AG/ifc-lite/commit/2b8dd0ff13722c15f19bb720e12df3e5b358ece9) Thanks [@louistrue](https://github.com/louistrue)! - Expose RouterConfig through the Rust geometry API and keep cached instancing/execution state invalidated when router configuration changes.

- [#8284](https://github.com/LTplus-AG/ifc-lite/pull/8284) [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257) Thanks [@louistrue](https://github.com/louistrue)! - Compute world-space corner normals for retained products, smoothing within each kernel face while preserving sharp creases. Discharge SurfaceNormals and carry the normals into retained viewer meshes and OBJ exports without changing positions or triangles. The default exact engine is unchanged.

- [#8229](https://github.com/LTplus-AG/ifc-lite/pull/8229) [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62) Thanks [@louistrue](https://github.com/louistrue)! - Include orphan type-product geometry in the opt-in retained model APIs, preserving source map order, MappingOrigin placement and atomic typed refusals. Document instanced and curve-only type exclusions. Files with orphan types now yield additional retained outcomes (one per orphan type, after the product outcomes), so the retained outcome stream grows for those files.

- [#8216](https://github.com/LTplus-AG/ifc-lite/pull/8216) [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8) Thanks [@louistrue](https://github.com/louistrue)! - Cut supported openings in the opt-in retained geometry path and report typed opening refusals without partial geometry or an exact retry. Completed opening cuts and plan-proven unvoided products discharge OpeningClosure; retained OBJ exports keep the remaining presentation obligations explicit.

- [#8252](https://github.com/LTplus-AG/ifc-lite/pull/8252) [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051) Thanks [@louistrue](https://github.com/louistrue)! - Add optional retained presentation channels and reserve typed appearance/face refusals. Retained shape-only output now reports unmet SurfaceNormals, and the CLI report (still `ifc-lite.retained-report/1`) gains additive, optional per-part channels. OBJ supports optional per-corner normals; scaffold geometry and the default exact engine remain unchanged.

- [#8278](https://github.com/LTplus-AG/ifc-lite/pull/8278) [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1) Thanks [@louistrue](https://github.com/louistrue)! - Retained products now carry persistent IFC face identity: every published triangle has a source key `#item[>#opening]:role` (cap, profile side, disk wall/cap), derived from the product's own authored recipes and cross-checked against the kernel's faces, so `PersistentFaces` is no longer listed as unmet. A product whose faces cannot be proven refuses `face_provenance_unproven` (cause `unattributed` or `ambiguous`) instead of publishing a guess. The CLI report's optional per-part `faces` rows are now populated; retained OBJ geometry lines and the default exact engine are unchanged.

- [#8205](https://github.com/LTplus-AG/ifc-lite/pull/8205) [`62ae255`](https://github.com/LTplus-AG/ifc-lite/commit/62ae255524a275cf6abc6f931829e1fadc8c6cdf) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in retained model session with progressive events, reusable worker qualification, and RTC-relative flat view meshes. The default engine and retainedModel API are unchanged.

- [#8188](https://github.com/LTplus-AG/ifc-lite/pull/8188) [`921bceb`](https://github.com/LTplus-AG/ifc-lite/commit/921bceb16a8844f1186355564af894e29c979320) Thanks [@louistrue](https://github.com/louistrue)! - Expose whole-model retained shape-only results and typed refusals in the opt-in pkg-retained bundle. The default engine surface is unchanged.

- [#7914](https://github.com/LTplus-AG/ifc-lite/pull/7914) [`8821987`](https://github.com/LTplus-AG/ifc-lite/commit/882198715d5e1a700147c441b0758c174772c217) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-processing` and `ifc-lite-geometry`. Symbolic extraction (2D plan, annotation, footprint and axis symbols) now resolves each product's placement through the shared iterative placement walk and composes the full 3D product, context, mapping and conic frames before projecting to the plan. Symbols on products whose placement is tilted or points down the negative Z axis, such as curved beam axes, now land where the 3D model puts them instead of being flattened into a plan rotation. Elevations and text baselines follow the composed frame. Products with a malformed placement are dropped and counted; a dangling, wrong-type or cyclic placement keeps the existing unresolved-origin behaviour. `PlacementError::is_admission_refusal` is new and tells those two cases apart. Product and representation labels are no longer copied for products without symbols.

### Patch Changes

- [#8242](https://github.com/LTplus-AG/ifc-lite/pull/8242) [`91664f0`](https://github.com/LTplus-AG/ifc-lite/commit/91664f0d0efbdea31b6c537631431c58a974d512) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A Bonsai drawing camera (an `IfcAnnotation` with `ObjectType` `DRAWING`, carrying an `EPset_Drawing` and the camera's extent as a box body) is no longer meshed, so its extent no longer shows as a large solid block over plans, sections and 3D views. Every other `IfcAnnotation` (grid lines, texts, markup) draws as before.

- [#8218](https://github.com/LTplus-AG/ifc-lite/pull/8218) [`704aa7e`](https://github.com/LTplus-AG/ifc-lite/commit/704aa7e7e108de83e001eeea0e3104ab339c34fe) Thanks [@louistrue](https://github.com/louistrue)! - Rust-only: require explicit representation expansion budgets and refusal handling, and share bounded product-root admission across geometry and profile extraction. `NestedMaps::Expand`, `WalkRefusal`, and `WalkVisitor::refused` change their public Rust contracts; consumers must provide a work allowance and handle detailed refusals. The Rust break is recorded as break [#15](https://github.com/LTplus-AG/ifc-lite/issues/15) in `rust-major-offset.json` (Rust major 26); npm versions are unaffected. JavaScript/WASM bindings are unchanged.

- [#8209](https://github.com/LTplus-AG/ifc-lite/pull/8209) [`fd67a97`](https://github.com/LTplus-AG/ifc-lite/commit/fd67a97aa9bb4f5019f6430e6795d327fb91b613) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The f32-collapse degenerate backstop no longer opens a closed mesh. It dropped every triangle whose longest edge exceeds 1e5 times its shortest, which also matched real face triangles: the ISSUE_068 school wall [#43810](https://github.com/LTplus-AG/ifc-lite/issues/43810) has two ridge vertices 140 µm apart, so each gable side face carried a triangle with a 140 µm edge and a 21 m edge, and dropping both left 6 open edges. A mesh whose every edge is used exactly once in each direction, bit for bit, is now left alone; such a mesh cannot carry a bit-identical vertex pair or an exactly zero-area triangle, so the f32 collapse the backstop exists for still gets dropped. Over 117 fixture models 22 meshes change, each from open to closed (146 open edges to 0), and no other mesh changes.

- [#8293](https://github.com/LTplus-AG/ifc-lite/pull/8293) [`8d3ffe9`](https://github.com/LTplus-AG/ifc-lite/commit/8d3ffe9d1f6220e1fcf54201a551e94b454c03c0) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in native material-layer wall slicing while retaining unsliced defaults.

- [#8283](https://github.com/LTplus-AG/ifc-lite/pull/8283) [`853d7c9`](https://github.com/LTplus-AG/ifc-lite/commit/853d7c9781b34fb41c83425d38de58c39141fc69) Thanks [@louistrue](https://github.com/louistrue)! - The router's local geometry cache decided a hash hit by comparing positions and indices, leaving normals out on the premise that they follow from positions. They do not: normals are derived in f64 from the source coordinates and narrowed independently, so a source difference below the f32 position ULP survives in them while the positions come out byte-identical. Two rectangular openings authored at the same size, one ring coordinate at `0.7` and the other at `0.699999999999999`, are that pair. The cache served one for the other, and which of the two filled it first decided whose normals both got, so meshing one file twice in a process did not always give the same bytes. The predicate now compares every field of the mesh, and compares the per-vertex buffers bit for bit so a `-0.0` normal is no longer served for a `+0.0` one.

- [#8264](https://github.com/LTplus-AG/ifc-lite/pull/8264) [`80b18cb`](https://github.com/LTplus-AG/ifc-lite/commit/80b18cbb72f63c4a0d52b23e4c129b70c6c3e054) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The CSG kernel now returns a computed intersection point's coordinate exactly when that coordinate is an input-grid value (a multiple of 2^-16, or 2^-36 on welded seams), as it is for a point lying on an axis-aligned plane. It rounds the numerator and the denominator to f64 and then divides, as before, which can land an ulp off; when that result is within a few ulps of a grid value and an exact integer check shows the true quotient is that value, the grid value is returned instead. On the ISSUE_068 school wall [#43810](https://github.com/LTplus-AG/ifc-lite/issues/43810), with the site offset and a per-element local frame (the frame wasm `process_geometry` and the appearance router use), the ulp error left one vertex of the jamb shared by two abutting openings off the jamb's plane. The next cut then left a T-junction there, and cleanup widened it to 15 open edges. That wall is now closed in every frame.

- [#8247](https://github.com/LTplus-AG/ifc-lite/pull/8247) [`f713740`](https://github.com/LTplus-AG/ifc-lite/commit/f713740fb5b20dfef563fe99bac28be41f318998) Thanks [@louistrue](https://github.com/louistrue)! - Rust-only: in `ifc-lite-export`, records added by an export plan through `build_record` and `build_value_record` are now built in a buffer sized to the record. The records were built with `format!`, whose doubling growth left records of a few hundred bytes and up holding 1.98 to 2.00 times their length in memory, and an export keeps every such record until it writes the file. Output bytes are unchanged.

- [#8238](https://github.com/LTplus-AG/ifc-lite/pull/8238) [`8a268b6`](https://github.com/LTplus-AG/ifc-lite/commit/8a268b6750ed97823654492b708e2d7c801981d5) Thanks [@petruconduraru](https://github.com/petruconduraru)! - An `IfcGridPlacement` whose `IfcVirtualGridIntersection` has non-zero `OffsetDistances` now honours `IfcGridAxis.SameSense`. An axis with `SameSense = .F.` runs against its curve, so its offset lands on the opposite side. The intersection of the two axis lines is unchanged, and `.T.`, `.U.` and absent values keep the curve direction.

- [#8295](https://github.com/LTplus-AG/ifc-lite/pull/8295) [`e62a506`](https://github.com/LTplus-AG/ifc-lite/commit/e62a506dd6cacec073c6d4e2f1268141784d3445) Thanks [@louistrue](https://github.com/louistrue)! - GPU instancing grouped two items whose normals differ into one template, so every occurrence of the group was drawn with the template's normals. The representation identity hashed positions and indices only, and nothing after it looks at normals: the grouping pass compares the vertex count and the index buffer, the pairing check reconstructs positions, and an instanced shard carries one normals pool per template. Normals do not follow from positions — they are derived in f64 from the source coordinates and narrowed independently, so a source difference below the f32 position ULP leaves the positions byte-identical and survives in a normal's near-zero components. Two rectangular openings authored at the same size are that pair. The identity now hashes normals too, bit for bit, so the two items stay separate and each keeps its own shading. Every representation identity value changes with it; the values are in-memory only and never reach a cache key or an exported file.

- [#8114](https://github.com/LTplus-AG/ifc-lite/pull/8114) [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400) Thanks [@louistrue](https://github.com/louistrue)! - Preserve sparse fingerprint collections and host observation order across the Rust diff boundary, with catchable raw component errors and same-instance recovery ([#8042](https://github.com/LTplus-AG/ifc-lite/issues/8042)), and reject present null records like the TypeScript oracle ([#8114](https://github.com/LTplus-AG/ifc-lite/issues/8114)).

- [#8292](https://github.com/LTplus-AG/ifc-lite/pull/8292) [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26) Thanks [@louistrue](https://github.com/louistrue)! - Ship a generated THIRD_PARTY_NOTICES.txt in the @ifc-lite/wasm and @ifc-lite/cli
  packages. It is a conservative superset that also covers the opt-in retained
  engine (NVIDIA SMLib, Emscripten runtime); the retained runtime assets themselves
  are still not included in these packages and remain separately deployed. Refs [#7955](https://github.com/LTplus-AG/ifc-lite/issues/7955).
  A retained engine directory staged before this change lacks THIRD_PARTY_NOTICES.txt
  and is rejected with a message naming it; re-stage it with the current
  `scripts/stage-cli-retained-engine.mjs`.

- [#8220](https://github.com/LTplus-AG/ifc-lite/pull/8220) [`8134e00`](https://github.com/LTplus-AG/ifc-lite/commit/8134e00214d63f4214cb2532f6610666c0859aa8) Thanks [@Blogbotana](https://github.com/Blogbotana)! - At `low` and `lowest` tessellation, an `IfcSweptDiskSolid` whose outer radius is at most 20 mm (a bar up to 40 mm in diameter) is swept with a 6-sided (`low`) or 4-sided (`lowest`) ring instead of 12 or 6. The radius is compared in metres, through the file's length unit. Thicker sweeps, and every sweep at `medium` and above, are unchanged. On a 100 MB reinforced-concrete model with about 298 000 bar meshes, `low` drops from 64.5 M to 32.3 M triangles.

- [#8275](https://github.com/LTplus-AG/ifc-lite/pull/8275) [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4) Thanks [@louistrue](https://github.com/louistrue)! - The 2D plan symbol extraction now falls back to the type's `RepresentationMaps` for a product with no Plan, Annotation, FootPrint or Axis representation of its own. A furniture or sanitary occurrence typed through `IfcRelDefinesByType` whose symbol is held only on its type is drawn, placed by the occurrence's placement composed with the map's `MappingOrigin`. Products that carry their own symbolic representation are unchanged.

## 11.0.0

### Major Changes

- [#8045](https://github.com/LTplus-AG/ifc-lite/pull/8045) [`86d818c`](https://github.com/LTplus-AG/ifc-lite/commit/86d818cbb3d417f541948d0569099b221c330313) Thanks [@louistrue](https://github.com/louistrue)! - Symbolic extraction reports cancellation and resource refusal instead of returning an empty success. Both IfcAPI symbolic methods now throw on a terminal stop; successful collection shapes stay unchanged. Breaking low-level ABI: exported InitOutput.ifcapi_parseSymbolicRepresentations changes from three numeric arguments returning a number to four numeric arguments returning void. Use IfcAPI.parseSymbolicRepresentations(content), whose signature remains unchanged, instead of calling that raw WASM export.

### Minor Changes

- [#8154](https://github.com/LTplus-AG/ifc-lite/pull/8154) [`97abc5b`](https://github.com/LTplus-AG/ifc-lite/commit/97abc5bc0124ee3f13b50c3c5ac2d544245d6196) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. Export plans attribute changes to the exporting application as buildingSMART describes for IfcChangeActionEnum. Objects a plan adds get an `ADDED` owner history owned by that application. Records it changes get a `MODIFIED` history that keeps the original owner and creation date and names the application as last modifier. What counts as changed is the plan's own scope: every object it patches, every rewritten record that carries an owner history (relationships, property and quantity sets, types), and the set holding a value it edits in place. Other rewritten records (materials, shapes, placements) are not attributed separately. Untouched records stay byte-identical. The STEP header writes `originating_system` in buildingSMART's header-agreement form, `Company - Application - Version`, from the application's fields as given (an application that doesn't fit the form is never refused; the entry points that return findings report it), `ifc-lite <version>` as `preprocessor_version`, and the change time in UTC. For existing callers: a plan that changes attributable records without an application gets a finding (output bytes unchanged), a patch that writes nothing is refused ("patch changes nothing"), and `WriteReport.patched` counts only patches that wrote something.

- [#8181](https://github.com/LTplus-AG/ifc-lite/pull/8181) [`ce55b3d`](https://github.com/LTplus-AG/ifc-lite/commit/ce55b3d3df7839acd1986e5d862a39cfa4a1f187) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's Add can set an object's `LongName` (`with_long_name`, such as a space's room name beside its number in `Name`), `Tag` (`with_tag`) and `ObjectType` (`with_object_type`), and a new type's `Tag` and `ElementType` (`NewType::with_tag`, `NewType::with_element_type`). Values are written as STEP strings, escaped. A value is written only where the class has the attribute in the file's schema, and refused where it does not: `LongName` on a wall, `Tag` on a space, `ElementType` on an `IfcDoorStyle` (IFC2X3's door type, which is not an element type). A `USERDEFINED` `PredefinedType`, refused until now, is accepted when `ObjectType` (on an object) or `ElementType` (on a type) names the kind, and refused without one or with a blank one. `PropertyValue`, `NewProperty` and `NewPropertySet` keep their public paths. Plans that set none of these write the same bytes as before.

- [#8165](https://github.com/LTplus-AG/ifc-lite/pull/8165) [`1d6aa49`](https://github.com/LTplus-AG/ifc-lite/commit/1d6aa494af31ae62f9ad33611cacdfc1e7483796) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's Add can give a new product the same geometry as a product already in the source with `Representation::SameAs(source)`. The new product gets its own `IfcProductDefinitionShape` and one representation per representation of the source, in the same context with the same identifier and type, listing the source's own items. Openings that void the source are not carried; an Add that needs one declares its own. Nothing is copied, so a swept solid stays a swept solid, a mapped body stays mapped, and the source's styles apply to both. This works in IFC2X3, IFC4 and IFC4X3. The Add is refused when the source is not found, is not a product, has no representation, is deleted by the same plan, is added by the same plan, gets new geometry from a geometry patch in the same plan, or has a representation in a context or with items the plan deletes. A colour on reused geometry is refused too, since it keeps the source's colour. Plans that do not use it write the same bytes as before.

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Add section-clipped IFC export using the canonical Rust geometry pipeline and exact kernel. Preserve product identity and semantic relationships, support multiple half-spaces and whole-element mode, and expose the clipping planner through WASM.

### Patch Changes

- [#8186](https://github.com/LTplus-AG/ifc-lite/pull/8186) [`b40187e`](https://github.com/LTplus-AG/ifc-lite/commit/b40187ee85e2a72ed772072b06a22f22594963fe) Thanks [@louistrue](https://github.com/louistrue)! - Cutters that abut on the kernel's snap lattice are cut as one solid (ISSUE_068 school wall [#43810](https://github.com/LTplus-AG/ifc-lite/issues/43810): 2.28 m2 of sheets inside an opening -> 0, the surface now matches the IfcOpenShell reference). The batched subtract arranges host against cutters only, and its classifier never asked whether a cutter face lies inside another cutter, so two openings that abut in the file and reach the kernel one lattice cell apart after independent f32 roundings left the cell of host between them standing as a sheet. Facing axis-aligned cutter planes on the same or on adjacent lattice planes are now welded onto one plane and the group is unioned in one N-ary arrangement before the subtract; a union that does not come back conforming, closed and volume-exact leaves the cutters as they were. The one-cell threshold is what the snap itself can create near the origin: past 128 caller units the f32 spacing already exceeds a lattice cell, so further out the prepass is inert rather than wrong, and a seam there is left as before. Wider gaps, corner contacts and batches without a facing pair are byte-identical to before.

- [#8178](https://github.com/LTplus-AG/ifc-lite/pull/8178) [`2d7ccb7`](https://github.com/LTplus-AG/ifc-lite/commit/2d7ccb7a4bd947dd0485c15de4bbbf2a552d892d) Thanks [@louistrue](https://github.com/louistrue)! - Walls and slabs with an `IfcMaterialLayerSetUsage` are now split into one mesh per layer when their Body extrusion's `Position` is translated. Before, any non-zero `Location` skipped layer slicing, and the whole element was drawn in the first layer's colour ([#8168](https://github.com/LTplus-AG/ifc-lite/issues/8168)). The layer offset is measured in the element's own coordinate system, so a translated solid uses the same layer planes as before. Positions that rotate the solid are still not sliced, and their layer diagnostic is now `skip:not-single-unrotated-item`.

- [#8127](https://github.com/LTplus-AG/ifc-lite/pull/8127) [`eaf210f`](https://github.com/LTplus-AG/ifc-lite/commit/eaf210fe63caa9a96f5a2c7869833b6feef78aa7) Thanks [@louistrue](https://github.com/louistrue)! - Refuse malformed grid endpoints and unreadable grid or alignment placements when rendering wasm overlays.

- [#8153](https://github.com/LTplus-AG/ifc-lite/pull/8153) [`a656bff`](https://github.com/LTplus-AG/ifc-lite/commit/a656bff6863b177d3fe63a43d8faeb480030aae8) Thanks [@louistrue](https://github.com/louistrue)! - Keep a thin residual web between two openings (a gap of tens of microns, exposed by [#7942](https://github.com/LTplus-AG/ifc-lite/issues/7942)) closed. The rectangular fast path keeps its exactly closed cut when coplanar consolidation would open it. The parametric and bool2d paths now check closure on exact vertices instead of a 0.1 mm weld, so a torn cut falls through to the next path. Across all 122 test models (401,624 meshes), one mesh changes: the reported covering, now closed and matching IfcOpenShell. Not fixed here: rotated walls with such a web, and the staged bool2d gate, which still uses the 0.1 mm weld.

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Refuse section crops with incomplete product geometry or unsupported textured replacements, and preserve separate mapped-occurrence origins while clipping open surfaces.
  
  Refuse crossing axis-based alignments in the canonical planner until clipped Axis geometry can be preserved; retain whole-element and outside-exclusion support.
  
  Match presentation attachment keywords case-insensitively when refusing unsupported textured section crops.

## 10.6.2

### Patch Changes

- [#8106](https://github.com/LTplus-AG/ifc-lite/pull/8106) [`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6) Thanks [@louistrue](https://github.com/louistrue)! - Match the JavaScript runtime's Unicode class normalization in raw DiffModel comparisons, including Node 22's older tables, while retaining lossless UTF-16 and original host exception identity. Native Rust normalization and published JavaScript signatures are unchanged.

- [#8131](https://github.com/LTplus-AG/ifc-lite/pull/8131) [`14b0c89`](https://github.com/LTplus-AG/ifc-lite/commit/14b0c894b28e7d7a6f089fadb6a990f3e6cf43ac) Thanks [@louistrue](https://github.com/louistrue)! - Orphan largest-share split migrations with non-finite, negative, missing or mismatched share evidence instead of selecting an arbitrary successor. Match TypeScript and Rust validation; tied maxima also orphan without throwing.

- [#8142](https://github.com/LTplus-AG/ifc-lite/pull/8142) [`bc9cc44`](https://github.com/LTplus-AG/ifc-lite/commit/bc9cc44ca449a43b66ea125644f17d362e4b19b2) Thanks [@louistrue](https://github.com/louistrue)! - Export plans keep non-UTF-8 source records byte-identical, give an occurrence override the unit of the type record it replaces and leave an edited record's own unit alone, refuse Adds that break the spatial tree or IFC4 door/window typing, check property values against their measure type (binary literals included; aggregate types are refused), and report elements orphaned by a deleted storey and IFC2X3 types written without a relationship.

- [#8106](https://github.com/LTplus-AG/ifc-lite/pull/8106) [`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6) Thanks [@louistrue](https://github.com/louistrue)! - Preserve arbitrary UTF-16 code units in raw DiffModel columns, comparison options, and result records. Retain the staged lineage binding's scalar rejection and existing signatures until its lossless observation layer lands.

## 10.6.1

### Patch Changes

- [#8120](https://github.com/LTplus-AG/ifc-lite/pull/8120) [`cf892ea`](https://github.com/LTplus-AG/ifc-lite/commit/cf892ea4cfefb06b6f864dbe2c72899da27b0553) Thanks [@louistrue](https://github.com/louistrue)! - Rust-only presentation and glTF export additions ([#7955](https://github.com/LTplus-AG/ifc-lite/issues/7955)). The native exporter can emit canonical UVs and PNG-backed textures when requested; the default browser engine keeps the texture encoder out. New public `MeshData` and `ExportError` members require Rust major 23, recorded in `rust-major-offset.json`. The npm-facing WASM API is unchanged.

- [#8125](https://github.com/LTplus-AG/ifc-lite/pull/8125) [`60a505e`](https://github.com/LTplus-AG/ifc-lite/commit/60a505e9141f6f028ba47a65505275169fc84b5a) Thanks [@louistrue](https://github.com/louistrue)! - An element whose openings together cover it now renders nothing. When those openings could not be merged into one cutter, the cut came back empty but the element was then drawn uncut. In `ifc-lite-geometry`, a cut that empties a host with triangles now marks the host consumed, whichever cut path produced it.

- [#8105](https://github.com/LTplus-AG/ifc-lite/pull/8105) [`f5d871f`](https://github.com/LTplus-AG/ifc-lite/commit/f5d871ffc1a349e7d06e1102dbb42c6605c7ae58) Thanks [@louistrue](https://github.com/louistrue)! - Preserve JavaScript UTF-16 code units in raw diff fingerprint inputs, component keys, and sidecar JSON text without changing the public diff facade.

## 10.6.0

### Minor Changes

- [#8101](https://github.com/LTplus-AG/ifc-lite/pull/8101) [`66ee06e`](https://github.com/LTplus-AG/ifc-lite/commit/66ee06ebdffb2c609f6634a7d712838461885f36) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan can add a type with no occurrence (`Disposition::AddType`, keyed by the type's own `NewType::global_id`). In IFC4 and IFC4X3 it is declared to the project through `IfcRelDeclares`: all the types a plan adds this way share one relationship, or join the project's existing one when there is one. IFC2X3 has no `IfcRelDeclares`, so there the type is written on its own. A later Add in the same plan can be typed by it through `TypeLink::Existing`. A new type, on its own or created through `TypeLink::New`, now needs a name: `IfcTypeObject` requires one (WR1 in IFC2X3, NameRequired later), and a nameless one was written invalid before.

- [#8103](https://github.com/LTplus-AG/ifc-lite/pull/8103) [`b0412a0`](https://github.com/LTplus-AG/ifc-lite/commit/b0412a0fbd5d9722c8024416545e55272d5a050d) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's Add can give a new object its type's body instead of geometry of its own (`Representation::Mapped(MappedBody::new(transform))`). It instances the type's `Body` representation maps through `IfcMappedItem`s at a rigid transform. The type can be one in the source, so a copy of an object whose geometry comes from its type keeps that body. It can also be a new type that carries a representation (`NewType::representation` and `NewType::style`), written once as an `IfcRepresentationMap` that every occurrence shares, instead of a copy of the mesh per occurrence. A type added on its own can carry one too.

- [#8108](https://github.com/LTplus-AG/ifc-lite/pull/8108) [`e5d797b`](https://github.com/LTplus-AG/ifc-lite/commit/e5d797b284cc3458ccb423adfc6b0572aedadfe0) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's `WriteReport::removed` lists every record the plan dropped from the output, by express id, each with why it went (`RemovalReason`): the plan deletes it, an opening or projection lost its host relationship, it named a removed record through a single-valued attribute, a relationship's mandatory members were all removed, nothing referred to it any more, or a patch replaced it. The list is sorted by id, and the same plan reports the same reasons on every run. A caller reconciling its own model can read the reason instead of predicting it. It is recorded where each removal already happens, with no extra pass.

- [#8098](https://github.com/LTplus-AG/ifc-lite/pull/8098) [`e17c218`](https://github.com/LTplus-AG/ifc-lite/commit/e17c218f4cf018189fe910ec8ac723946a675233) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's added storey can carry its `Elevation` (`NewObject::elevation`, or `NewObject::with_elevation`), written as given in the project's length unit. An elevation on anything but an `IfcBuildingStorey`, or one that is not finite, is refused.

- [#8081](https://github.com/LTplus-AG/ifc-lite/pull/8081) [`208f8e1`](https://github.com/LTplus-AG/ifc-lite/commit/208f8e130b55e4a563b82b8b75486eb53860cf0d) Thanks [@louistrue](https://github.com/louistrue)! - Add the independent `@ifc-lite/wasm/diff` payload with retained Rust diff models, canonical fingerprint, sidecar and lineage bindings, and validated column/reference transport for the forthcoming diff facade. Existing diff entry points continue to use their current implementation during parity and performance qualification.
  
  Staged raw fingerprint and lineage bindings explicitly reject unpaired UTF-16 surrogates before Rust string conversion; literal replacement characters and valid surrogate pairs remain supported. Fingerprint rejection includes typed names, nested property/quantity values and object keys; ignored record extras remain outside the projection. Full arbitrary UTF-16 support remains required for the separate public facade cutover.

### Patch Changes

- [#8096](https://github.com/LTplus-AG/ifc-lite/pull/8096) [`f220166`](https://github.com/LTplus-AG/ifc-lite/commit/f2201664fb19b29feff4b1f02c8648ba7d9806c8) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. An export plan's delete no longer prunes objects or types the plan did not delete: a port nested on a deleted host stays as a free product, and a type whose occurrences are all deleted stays declared. Relationships are repaired around them, and records only the deleted objects used (placements, geometry, property sets) are still pruned. An opening or projection goes once no voids (or projects) relationship naming it is left, its host or that relationship deleted, unless the plan patches it or an Add names it, as IFC ties each to exactly one element; before, one that something else also named, such as its own property set, was kept. Deleting tens of thousands of objects that share large relationships now takes linear time instead of quadratic.

- [#8099](https://github.com/LTplus-AG/ifc-lite/pull/8099) [`fb57d67`](https://github.com/LTplus-AG/ifc-lite/commit/fb57d6796355d3d8428bfd8386d041d07b0b5313) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. When an export plan preserves an opening or projection whose host relationship its deletes take (with the host, the relationship, or a record the feature needs), the refusal now says the object has no host relationship left after the plan's deletes, instead of the generic "object is removed by this plan". A delete no longer collects referrer counts for objects and types it never prunes, parses a deleted record's attributes once instead of twice, and no longer parses a record again for every list of it that it strips.

- [#8100](https://github.com/LTplus-AG/ifc-lite/pull/8100) [`fd7545d`](https://github.com/LTplus-AG/ifc-lite/commit/fd7545da284cd845939dc6a5a31f38c209566034) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. The export plan's public structs and enums (`plan::NewObject`, `NewType`, `Extrusion`, `Patch`, `PropWrite`, `ExportPlan`, `Disposition`, `Representation`, the material and classification types, `Skeleton` and the rest) are now `#[non_exhaustive]`, so a field or variant added later is not a breaking change. Outside the crate, build a struct with its `new` constructor and finish it with the `with_*` setters or by assigning its public fields (`NewObject::new(id, IfcClass::Wall, NewPlacement::new(plan::IDENTITY)).with_container(storey)`); match the enums with a wildcard arm. The struct-like variants `PropertyValue::Measure` and `ValueUnit::Si` are `#[non_exhaustive]` too: build them with `PropertyValue::measure`, `ValueUnit::si` or `ValueUnit::si_prefixed`, and match their fields with `..`. `PropScope`, `PsetKind` and `GlobalId` are unchanged. `Refusal`, `ValidationFinding` and `DroppedRepresentation` have `new` constructors, so a caller can build the values it compares a report against. Output is byte-identical. This breaks the Rust API, so `rust-major-offset.json` records it as Rust-only break [#12](https://github.com/LTplus-AG/ifc-lite/issues/12) and the crates publish at 22.x; the npm packages change nothing.

- [#8107](https://github.com/LTplus-AG/ifc-lite/pull/8107) [`844eb7c`](https://github.com/LTplus-AG/ifc-lite/commit/844eb7cc0f4e6a9e7eb5f690626d55a43d79ff71) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. A patch on an opening or projection no longer keeps it in the output once the plan deletes its host. IFC ties each to exactly one element, so a hostless one was invalid, and a door filling it still pointed at it. It now goes with its host, the fill goes with it, and the patch is refused with the reason ("opening or projection has no host relationship left after this plan's deletes"). An Add that names it still keeps it.

- [#8115](https://github.com/LTplus-AG/ifc-lite/pull/8115) [`9519b2f`](https://github.com/LTplus-AG/ifc-lite/commit/9519b2f35770697bcb8c1993250d9dfc3f4e5e59) Thanks [@louistrue](https://github.com/louistrue)! - The streaming pre-pass (`buildPrePassStreaming`, `buildPrePassStreamingWithSourceFingerprint`, `buildPrePassStreamingSharded`, `buildPrePassStreamingShardedWithSourceFingerprint`) now honours `IFCSITE` in `disabled_types`, like every other disabled type. A disabled site is no longer scheduled as a geometry job or counted in `totalJobs`. The first site's placement still feeds `buildingRotation`, so the model keeps its frame whether or not site geometry is shown.

## 10.5.0

### Minor Changes

- [#8082](https://github.com/LTplus-AG/ifc-lite/pull/8082) [`9ecc3a5`](https://github.com/LTplus-AG/ifc-lite/commit/9ecc3a5f4d66bfb12023e17e10b10130bb332caf) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-processing`; nothing in the wasm package changes. `data_model::render::flat::resolve_pset_defs` is deprecated. Use `data_model::rows::stream_export_model`, whose rows carry resolved property and quantity sets.

- [#8075](https://github.com/LTplus-AG/ifc-lite/pull/8075) [`25a5ca2`](https://github.com/LTplus-AG/ifc-lite/commit/25a5ca28cc5837489015ed82cd6591e126fa595a) Thanks [@louistrue](https://github.com/louistrue)! - Report which property and quantity entries an occurrence inherits from its type. The Rust export model gains `stream_export_model_with_inherited`, which passes an `Inherited` value beside each row; `PropValue`, `QuantityValue` and the existing entry points keep their shape. Type property sets attached through `IfcRelDefinesByProperties` are now inherited as well as those in `HasPropertySets`, the way the browser reads them, and an unnamed inherited set is no longer folded into an unnamed occurrence set, matching the browser's merge. The Python `entity_data` adds an `inherited` key to every property, quantity and attribute dict.

- [#8092](https://github.com/LTplus-AG/ifc-lite/pull/8092) [`df73d74`](https://github.com/LTplus-AG/ifc-lite/commit/df73d74cabd968c56251fb92936b7ed7aebc6990) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's Add can give the new object a material (`NewObject::material`: an existing material record, a new `IfcMaterial`, or a new layer set) and classification references (`NewObject::classifications`: an existing reference, or a new one into an existing or new `IfcClassification`), and a property or quantity value can carry its own unit (`NewProperty::unit`: an existing unit record or a new `IfcSIUnit`). A copy that names its source's records reuses them and joins the source's `IfcRelAssociatesMaterial` or `IfcRelAssociatesClassification`. New records described the same way by several Adds are written once. A unit that does not measure its value's measure type is refused.

- [#8080](https://github.com/LTplus-AG/ifc-lite/pull/8080) [`38b4254`](https://github.com/LTplus-AG/ifc-lite/commit/38b4254c4643608d2a707a0f985c15494234d670) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export` and `ifc-lite-core`; nothing in the wasm package changes. An export plan's `Disposition::Add` now carries a typed `NewObject` and `plan::execute` builds it: class (checked against the source schema), caller-supplied GlobalId, placement, containment, aggregation and type, an extruded profile or triangle mesh body, colour, property and quantity sets, and an opening in a host. Each Add is checked in full before anything is written, and a refused Add writes nothing. `WriteReport::added` counts the objects built. In core, `guid::hash128` exposes the seed hash and `guid::encode` packs 128 bits into the 22-character IFC GlobalId form; `guid::deterministic` is their composition and its output is unchanged.

- [#8078](https://github.com/LTplus-AG/ifc-lite/pull/8078) [`be5c740`](https://github.com/LTplus-AG/ifc-lite/commit/be5c740cb9f1c57e4d1531ed574e2708839996be) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. New `plan::execute` writes an edited copy of an existing IFC file from a typed plan: per object, preserve it, delete it (repairing every relationship that named it), or patch it (rename, property and quantity writes in the file's units, placement moves and rotations). A shared property set or value is copied before it is changed, never edited in place. Anything the executor cannot do is reported as a refusal. The output keeps the source schema, is streamed in file order, and each written record is validated as it goes.

- [#8079](https://github.com/LTplus-AG/ifc-lite/pull/8079) [`cf5bc29`](https://github.com/LTplus-AG/ifc-lite/commit/cf5bc292eac4c854e303703d70e6274e6d5e4516) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. An export plan's `Patch` can now replace a product's body geometry with a triangle mesh and an optional colour. The new body is written in what the source schema can express (`IfcTriangulatedFaceSet` in IFC4 and IFC4X3, a faceted brep or surface model in IFC2X3), the old shape is never edited, and records it leaves unused are pruned while shared ones survive. Other representations dropped with the old shape are listed in `WriteReport::dropped_representations`.

- [#8095](https://github.com/LTplus-AG/ifc-lite/pull/8095) [`377be5c`](https://github.com/LTplus-AG/ifc-lite/commit/377be5c5c31ef136eb963959a6385c435d59049c) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan's added extrusion can have voids (`Extrusion::voids`), written as an `IfcArbitraryProfileDefWithVoids`; each void must lie strictly inside the profile and apart from the others. `Representation::Extrusions` writes several extruded solids as items of one `Body` representation, for a region in disjoint parts. A profile without voids is written exactly as before.

- [#8087](https://github.com/LTplus-AG/ifc-lite/pull/8087) [`61bfa85`](https://github.com/LTplus-AG/ifc-lite/commit/61bfa85b235abda0acc9746131b78434b198e059) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`. An export plan can start from nothing: `plan::skeleton` writes a new IFC4 file holding a project (SI units), a model context with a `Body` subcontext, a site and a building, and optionally an `IfcMapConversion` to a named `IfcProjectedCRS` in metres, feet or US survey feet (`MapConversion::map_unit`) and a true north. A plan of Adds runs against it like any other source. An Add can give a new type its own GlobalId (`NewType::global_id`), and places the opening it cuts at a matrix in its own frame (`NewOpening::matrix`).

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

- [#8028](https://github.com/LTplus-AG/ifc-lite/pull/8028) [`f127294`](https://github.com/LTplus-AG/ifc-lite/commit/f12729447e1fb8727daabea8df6736e845b9f15d) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in retained-geometry browser executor ([#7955](https://github.com/LTplus-AG/ifc-lite/issues/7955)), in a separate engine bundle: the default engine is unchanged. `BUILD_RETAINED=1 scripts/build-wasm.sh` builds `pkg-retained` (the published package ships only its types), and `loadRetainedEngine()` from `@ifc-lite/wasm/retained` imports a deployed copy on demand; importing the loader fetches nothing. In that engine, `IfcAPI.retainedSources(bytes, ids?)` lists the authored extrusions and swept disks the retained route can represent, and every refused source with its reason; it is read-only and starts no Worker. `new RetainedBrowserExecutor()` is the only call that loads the separately deployed SMLib bundle from `/smlib/` (see `native/smlib-adapter/README.md`) and starts its module Worker. `executor.capabilities()` selects executable families from that actual Worker's SDK capability bits and its own witnesses: curved regions and rational disks stay closed until `qualifyNumericalRoutes()` passes on that Worker. `sources.execute(index, executor, chordMetres, angleDegrees, maxBytes)` evaluates one source and returns an `unstyled_flat_source_only` display: f32 evaluation-frame buffers and f64 row-major occurrence matrices to absolute IFC Z-up world metres. It is the raw authored solid only; openings, enclosing Booleans and styles do not apply, so it is not final product geometry. `executor.cancellation().retire()` stays callable while an execution is pending. Ordinary package use and model loading never request the retained bundle or `/smlib/`, nor construct the Worker.

### Patch Changes

- [#7977](https://github.com/LTplus-AG/ifc-lite/pull/7977) [`bdfbde5`](https://github.com/LTplus-AG/ifc-lite/commit/bdfbde52b870c6835ff2284da986e199cc51c608) Thanks [@louistrue](https://github.com/louistrue)! - Rust only, in `ifc-lite-export`; nothing in the wasm package changes. The bounded single-GLB assembler, which `try_export_glb_with_stats` uses for inputs over the streaming threshold, can mesh a model once instead of twice. `GltfOptions::single_pass_budget_bytes` lets its first pass keep the model's distinct shapes up to that many bytes and write them from memory, falling back to a second meshing pass when they do not fit. The output is byte-identical. The default is 0, so nothing changes until a caller sets a budget.

- [#7639](https://github.com/LTplus-AG/ifc-lite/pull/7639) [`27a3469`](https://github.com/LTplus-AG/ifc-lite/commit/27a3469735ffd6523fb911b3dda4781bdcb5f78f) Thanks [@louistrue](https://github.com/louistrue)! - Recover omitted slab cap boundaries when a finite, positive local face collapses or reverses on conversion to mesh coordinates. The bounded constrained triangulation preserves original profile vertices and requires a complete cap with representable faces; ordinary representable triangulations retain their established output ([#7631](https://github.com/LTplus-AG/ifc-lite/issues/7631)).

- [#7760](https://github.com/LTplus-AG/ifc-lite/pull/7760) [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235) Thanks [@louistrue](https://github.com/louistrue)! - OBJ and USD exports of a model with nothing to draw now fail instead of writing an empty file. This is how GLB export already behaved.
  
  A model with no render geometry, or one whose filters hide every mesh, used to export as a header-only OBJ or a USD stage with no meshes. Both were reported as successful. `exportObj` and `exportUsd` now throw an `Error` whose message starts with `NO_RENDER_GEOMETRY`, the same error `exportGlb` throws, so `isNoRenderGeometryError` matches all three. The rest of the stack handles the error:
  
  - **CLI:** `ifc-lite export --format obj|usd` exits with "produced 0 vertices" or "produced 0 meshes" and writes no file.
  - **MCP:** the `export_obj` and `export_usd` tools return that message as a tool error.
  - **Viewer:** the USD dialog shows that message instead of the raw engine error.
  
  Data formats are unchanged. CSV, JSON, JSON-LD, IFCX, STEP, HBJSON and DFJSON still export a model without geometry, because an empty table or graph is still a valid document.
  
  `@ifc-lite/export` adds `countUsdMeshes`, the USD counterpart of `countObjVertices` and `countGlbMeshes`.
  
  In the Rust crate, `export_gltf_streaming`, `export_gltf_streaming_with_index`, `export_obj`, `export_obj_with_stats` and `export_usd` now return `Result<_, ExportError>`.

- [#7748](https://github.com/LTplus-AG/ifc-lite/pull/7748) [`9c26c31`](https://github.com/LTplus-AG/ifc-lite/commit/9c26c3134175d61efd68fa536e89ecff0bd13ca6) Thanks [@louistrue](https://github.com/louistrue)! - HBJSON and DFJSON exports now load in Honeybee and Dragonfly in three cases that they used to refuse or get wrong.
  
  - Every identifier matches the honeybee-schema / dragonfly-schema pattern `^[.A-Za-z0-9_-]+$` and is at most 100 characters. A model name or material name with non-ASCII letters (`Dämmung`, `Bürogebäude`) used to be passed through, which the schemas refuse. `.` and `-` are now kept, as Honeybee keeps them, so `Tower.v2` stays `Tower.v2`. Long names are cut to 100 characters with the thickness suffix kept, and two materials whose names only differ after that point keep separate identifiers. The model's `display_name` now keeps the name exactly as you passed it.
  - An `IfcSpace` modelled as several extruded items exports one room per item, named `R<id>`, `R<id>_1`, and so on. It used to emit every item as `R<id>`, and duplicate room identifiers make the whole model fail to load.
  - DFJSON stories are ordered by their rooms' floor heights. In a millimetre file, a storey with no declared `Elevation` used to be placed below storeys it sits above, which put the ground-contact, roof-exposure and floor-to-floor values on the wrong stories.

- [#7738](https://github.com/LTplus-AG/ifc-lite/pull/7738) [`d8c1101`](https://github.com/LTplus-AG/ifc-lite/commit/d8c110166a07e494be45e509e31db2c614b31217) Thanks [@louistrue](https://github.com/louistrue)! - HBJSON and DFJSON exports keep survey precision for georeferenced models. A space's world position was rounded to f32 before the energy exporters rebased it, so at national-grid coordinates (LV95, about 2.6e6 m) two spaces authored 4.1 m apart came out 4.25 m apart and lost their adjacency. The position now stays in f64 until the rebase. The `extractProfiles` `transform` getter is unchanged and still returns a `Float32Array`.

- [#7921](https://github.com/LTplus-AG/ifc-lite/pull/7921) [`2fbeee8`](https://github.com/LTplus-AG/ifc-lite/commit/2fbeee85d6264e1bf68c5ccbedc26e72a7cbf6bd) Thanks [@sebgoubier](https://github.com/sebgoubier)! - Fixed rebates authored flush with a wall face being cut through the whole wall when the wall sits tens of metres from the origin. The recess check compared faces with a tolerance of `thickness * 1e-5`, below the f32 rounding of the wall's vertices at that distance (4.3 µm at 51 m against 2.5 µm for a 250 mm wall), so a 190 mm rebate in a 250 mm wall was extended through the remaining 60 mm. The tolerance is now floored at the per-axis f32 noise of the bounds projected onto the extrusion axis (`PlaneEps`), so a coordinate perpendicular to the extrusion does not widen it.

- [#7940](https://github.com/LTplus-AG/ifc-lite/pull/7940) [`da8050f`](https://github.com/LTplus-AG/ifc-lite/commit/da8050f03cda78c1a40bd82f71bc30cf48151e0e) Thanks [@louistrue](https://github.com/louistrue)! - Package generated private WASM runtime helpers and validate their static dependency closure before installing a prebuilt runtime.

- [#7590](https://github.com/LTplus-AG/ifc-lite/pull/7590) [`a25c706`](https://github.com/LTplus-AG/ifc-lite/commit/a25c70603dc6596d1248ed86afadcfaeb0f6e954) Thanks [@louistrue](https://github.com/louistrue)! - IFC4x3 `IfcSectionedSolidHorizontal` with `IfcAxis2PlacementLinear` positions now places the profile's +X to the left of travel, as the placement's local +Y, instead of mirroring it to the right. Asymmetric cross-sections such as bridge pavement courses ([#7584](https://github.com/LTplus-AG/ifc-lite/issues/7584)) were shifted sideways off their deck, and their crossfall was reversed. On an `IfcGradientCurve` directrix, `DistanceAlong` is now read as horizontal station (the curve's parameter), not 3D length, and sectioned sweeps are wound outward.

- [#7613](https://github.com/LTplus-AG/ifc-lite/pull/7613) [`e143b95`](https://github.com/LTplus-AG/ifc-lite/commit/e143b95daac9a95198184f72f86582cde71e7d64) Thanks [@louistrue](https://github.com/louistrue)! - LandXML import now reads `CoordinateSystem@name` ([#7604](https://github.com/LTplus-AG/ifc-lite/issues/7604)). The parsed coordinate system, from `parseLandXmlTinBytes` and the streamed LandXML header, carries `name` beside `horizontal_datum`, `vertical_datum` and `epsg_code`. The LandXML → IFC4X3 export names `IfcProjectedCRS` by the declared EPSG code as `EPSG:<n>` when there is one, else by `CoordinateSystem@name`, else by `horizontalDatum`. A CRS with no EPSG code, such as `<CoordinateSystem name="CH1903+ / LV95"/>`, now gets its `IfcProjectedCRS` and `IfcMapConversion`. Before, a name-only declaration wrote no georeferencing, and a name with a datum was renamed to the datum, so an IFC → LandXML → IFC round trip lost the CRS name or the map conversion. Files that declare an `epsgCode` keep their `EPSG:<n>` name.

- [#7832](https://github.com/LTplus-AG/ifc-lite/pull/7832) [`2cded81`](https://github.com/LTplus-AG/ifc-lite/commit/2cded81961ac7cf61402cee8253081a89b5e9b8c) Thanks [@louistrue](https://github.com/louistrue)! - LandXML parsing refuses two inputs the terrain parser used to accept: a numeric field (`<P>`, `<F>`, a point list) with a child element inside it, which was read as the text around the element, and a character reference to a non-XML character such as `&#0;` or `&#xFFFE;`. The terrain, plan, alignment and pipe readers and the streaming session now report one text for a second root element, an unsupported version, an empty document and an unclosed document, and alignment resource limits report `LXML004` instead of `LXML009`.

- [#7746](https://github.com/LTplus-AG/ifc-lite/pull/7746) [`ccf60b6`](https://github.com/LTplus-AG/ifc-lite/commit/ccf60b6bc018d3f9aefd901a5702ab5c0ecf0ee5) Thanks [@louistrue](https://github.com/louistrue)! - LandXML ([#7693](https://github.com/LTplus-AG/ifc-lite/issues/7693)): an `assumedLinearUnit` now applies to every family a source carries, not only its TIN. A unitless plan, alignment or pipe network gets the assumed unit (flagged `assumed: true`) instead of no units, and a unitless pipe network is no longer refused with "pipe-network element requires Units". `LandXmlPipeUnitsJs` gains `assumed`, true only for root units built from the assumption; the viewer keeps it on its pipe-units record. An unknown token is refused by the plan, alignment and pipe parsers too.
  
  The numeric checks were also aligned. A parcel arc is checked with the same relative radius and length tolerances as an alignment `Curve`, so real producer arcs at georeferenced coordinates are measured instead of being kept preserved-only. A `CircCurve` may declare its arc length or its horizontal length, and a crest's radius may be written negative, as 3D-Win does. A probe at the end of an `IrregularLine` whose declared length is slightly longer than its polyline now returns the authored end instead of an error. An XML declaration can no longer hide an unsupported encoding by padding the first 1024 bytes so they end inside a character. A TIN face that repeats a vertex is kept as authored and reported in the document's warnings.

- [#7858](https://github.com/LTplus-AG/ifc-lite/pull/7858) [`8f4b790`](https://github.com/LTplus-AG/ifc-lite/commit/8f4b79057704211d1c35d33619229630df3ba310) Thanks [@louistrue](https://github.com/louistrue)! - `parseLandXmlSourceBytes`, `parseLandXmlSourceBytesWithOptions` and `parseLandXmlTinBytes` read the LandXML bytes once for every family (they used to decode, scan and parse them three or four times). `parseLandXmlSourceBytesWithOptions` now also returns the document's pipe networks (`tin.pipe_networks`), as `parseLandXmlSourceBytes` always did. No signature changes.

- [#7702](https://github.com/LTplus-AG/ifc-lite/pull/7702) [`890652f`](https://github.com/LTplus-AG/ifc-lite/commit/890652f68009c51865934ba701b1425c16431400) Thanks [@louistrue](https://github.com/louistrue)! - LandXML import now resolves character and entity references in element text ([#7680](https://github.com/LTplus-AG/ifc-lite/issues/7680)). `<P id="1">1&[#46](https://github.com/LTplus-AG/ifc-lite/issues/46);5 2 3</P>` reads northing 1.5; it was read as 15 because the reference was silently dropped. An undeclared entity such as `&custom;` in text is refused with `EntityForbidden`, as it already was in attribute values, and text references now count against `max_character_references`. The streamed import (`createLandXmlTinStreamSession`) no longer falls out of step after such a reference, which refused valid files as "unclosed XML element", and it now refuses a reference outside the root element, as the whole-file parse does.

- [#7643](https://github.com/LTplus-AG/ifc-lite/pull/7643) [`590c1bc`](https://github.com/LTplus-AG/ifc-lite/commit/590c1bc7c2d0ba45d8145929741f56dc63af4686) Thanks [@louistrue](https://github.com/louistrue)! - Keep disconnected near-coplanar facet patches on their own fitted planes to preserve opening boundaries.

- [#7861](https://github.com/LTplus-AG/ifc-lite/pull/7861) [`73d4160`](https://github.com/LTplus-AG/ifc-lite/commit/73d41608d43994845427036240f097d9e3f70393) Thanks [@louistrue](https://github.com/louistrue)! - `IfcLinearPlacement` and `IfcAlignment.Axis` are read at the positions of the schema the file declares. On IFC4X1 and IFC4X2 files an authored `CartesianPosition` (attribute 3 / 4) is now honoured, so products placed linearly are placed instead of piling at the origin, and the analytic export no longer refuses their placement chain. On IFC4X3 files the alignment directrix is no longer taken from attribute 7, which there is `PredefinedType`.

- [#7640](https://github.com/LTplus-AG/ifc-lite/pull/7640) [`44814de`](https://github.com/LTplus-AG/ifc-lite/commit/44814de7b69ed19da383b522a2d5fbfad09d82a5) Thanks [@louistrue](https://github.com/louistrue)! - Preserve existing hole-wall incidence when an extended opening cutter shares a finite manifold edge and an exact wall plane with the host, preventing a remote near-plane weld from tearing the slab.

- [#7607](https://github.com/LTplus-AG/ifc-lite/pull/7607) [`5b730c6`](https://github.com/LTplus-AG/ifc-lite/commit/5b730c6fdb9b8f12de89e772347ece03929ad28c) Thanks [@louistrue](https://github.com/louistrue)! - Correct sloped IfcBooleanResult DIFFERENCE cuts with coincident sides, including adjacent stacked cutters.
  
  Reject budget-aborted zone computations through the existing `undefined` (no split) result instead of reporting a successful empty split or whole-host remainder.

- [#8052](https://github.com/LTplus-AG/ifc-lite/pull/8052) [`495634f`](https://github.com/LTplus-AG/ifc-lite/commit/495634fa4ca5f9e967beecdbfa552d9057d732fd) Thanks [@louistrue](https://github.com/louistrue)! - Preserve complete Allplan reinforcement paths when swept-disk polylines use the exporter’s 0..1 range.

- [#7595](https://github.com/LTplus-AG/ifc-lite/pull/7595) [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66) Thanks [@louistrue](https://github.com/louistrue)! - Attribute decoders now keep a `\S\` PAGE directive's apostrophe operand inside its string, so an entity whose Name is `'Para \S\' 5'` decodes ("Para § 5") instead of failing, and its later attributes (Representation, relationship references) are read from the right slots.

- [#7597](https://github.com/LTplus-AG/ifc-lite/pull/7597) [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63) Thanks [@louistrue](https://github.com/louistrue)! - Keep a PAGE directive's apostrophe operand (`'Para \S\' 5'`) inside its STEP string in the CLI's extract, subset, validate and mutate scanners, the cost-removal reference guard, group-graph reference reads and list parsing. They closed the string at the operand, which dropped real references, shifted argument slots and read `#N` text as a reference.
  
  The geometry content hash (Rust, shipped in `@ifc-lite/wasm`) also walks STEP strings by the shared rule, so a record holding a PAGE-operand literal hashes the same as its equivalent text.

- [#7704](https://github.com/LTplus-AG/ifc-lite/pull/7704) [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582) Thanks [@louistrue](https://github.com/louistrue)! - The CSV, JSON, JSON-LD and IFCX data exports now keep property and quantity sets linked through an IFC4 `IfcPropertySetDefinitionSet`, whether written as a list `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#22](https://github.com/LTplus-AG/ifc-lite/issues/22))` or as `IFCPROPERTYSETDEFINITIONSET(([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#22](https://github.com/LTplus-AG/ifc-lite/issues/22)))`; before, every set attached that way was dropped ([#7681](https://github.com/LTplus-AG/ifc-lite/issues/7681)). JSON, JSON-LD and IFCX now keep every numeric property a number, including measures such as `IfcThermalTransmittanceMeasure` and `IfcPlaneAngleMeasure` that were exported as strings. A flattened CSV column whose `Pset_Prop` name collides with another (`Pset_A` + `B_C` and `Pset_A_B` + `C`) gets a ` (2)` suffix instead of sharing the header.

- [#7968](https://github.com/LTplus-AG/ifc-lite/pull/7968) [`7d6dea0`](https://github.com/LTplus-AG/ifc-lite/commit/7d6dea0a6d0cde8d3ef7cd3859017574f0fa83af) Thanks [@louistrue](https://github.com/louistrue)! - Keep opening-dense host walls watertight when a noise-level fold is retained during coplanar consolidation: a fold may leave its own boundary open, but not tear the rest of the host (the closed fold-free result is used instead).

- [#7976](https://github.com/LTplus-AG/ifc-lite/pull/7976) [`76d38b1`](https://github.com/LTplus-AG/ifc-lite/commit/76d38b12439a6116e66a582a41c23c7d06d7af6d) Thanks [@louistrue](https://github.com/louistrue)! - Keep large declined rings away from earcut in the coplanar consolidation. When the quality CDT declines a region of more than `EARCUT_FALLBACK_MAX_VERTICES` (4,096) vertices, the element keeps its raw kernel mesh, as it already does for any region that fails to triangulate, instead of handing the region to earcut, which can be quadratic on those rings and hold a geometry thread for minutes. Regions at or under the limit, and every other caller of the refined triangulation, are unchanged.

- [#7736](https://github.com/LTplus-AG/ifc-lite/pull/7736) [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646) Thanks [@louistrue](https://github.com/louistrue)! - STEP export with a schema change (`exportStep` with a target schema, `ifc-lite export --format step --schema …`) now trims or pads every entity whose attribute list one schema only appended to, in both directions, reading the attribute lists from the EXPRESS registry instead of a 30-type hand table ([#7683](https://github.com/LTplus-AG/ifc-lite/issues/7683)). An IFC4 or IFC4X3 model written as IFC2X3 no longer keeps the IFC4-only `Formula` on every `IfcQuantity*`, `Description`/`Category` on `IfcMaterial`, or the IFC4 tails of `IfcMaterialLayer`, `IfcMaterialLayerSet(Usage)`, `IfcTextStyle`, `IfcCurveStyle` and the door/window lining properties, so those records match the IFC2X3 schema the header declares. An IFC2X3 model upgraded to IFC4 drops `ControlElementId` from `IfcDistributionControlElement`, which IFC4 removed. IfcAlignment, IfcReferent, IfcLinearElement, IfcPositioningElement and IfcLinearPositioningElement downgraded below IFC4X3 now become a 9-attribute `IFCPROXY`, like the other alignment entities, instead of an 8-attribute one carrying the alignment's enum. All nine alignment and positioning types keep their OwnerHistory, Name, Description, ObjectType, ObjectPlacement and Representation in the proxy, and get a minted GlobalId.

- [#7024](https://github.com/LTplus-AG/ifc-lite/pull/7024) [`30c2e62`](https://github.com/LTplus-AG/ifc-lite/commit/30c2e62df1b10b971b4bacb75e421b4ee25ed251) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Preserve host corners when opening cutters coincide with existing profile holes. Analytic prism cuts and exact-kernel cuts now share reconciliation of a cutter corner one internal grid step from its host corner. The subtract weld also preserves a cutter vertex that already lies exactly on a host face instead of moving it onto a nearby face. In the MiniBIM reference model, the eight previously closed affected slabs remain closed after their opening cuts in the viewer and native pipeline. The ninth affected slab has pre-existing tears that remain unresolved; this change does not repair arbitrary input topology.

- [#7588](https://github.com/LTplus-AG/ifc-lite/pull/7588) [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d) Thanks [@louistrue](https://github.com/louistrue)! - Keep the apostrophe operand of a STEP `\S\` page directive inside its string during entity scanning. Legal page-encoded text no longer drops intervening records or produces an incorrect unterminated-string diagnostic. Preserve the Rust, TypeScript, and Blob-worker record boundaries together.

- [#7752](https://github.com/LTplus-AG/ifc-lite/pull/7752) [`bf1a4d2`](https://github.com/LTplus-AG/ifc-lite/commit/bf1a4d2a144e5d3af28b94b621f1c5340e14cb90) Thanks [@louistrue](https://github.com/louistrue)! - Refuse non-finite input in geometry ([#7678](https://github.com/LTplus-AG/ifc-lite/issues/7678)). A STEP REAL too large for the double range (`1.E400`) used to decode to infinity and reach meshes as NaN or infinite vertices: an extrusion depth, a profile dimension, a direction, a placement or a point list could all emit a broken mesh. The decoder now refuses that record for geometry, so the element fails closed, while property and quantity readers keep the value as before. `splitMeshByZones` also drops a triangle whose index is past 2^32 / 3 instead of wrapping to a wrong vertex on wasm32.
  
  A declared conversion-based length unit whose factor is not a positive finite number (`1.E400`, `0.`, a negative value or an unreadable one) is refused for geometry too: no element is meshed and no alignment, grid or symbol overlay is drawn at an invented metre scale. The pre-pass `meta` then carries `unitScale: NaN` and `unitRefused: true`; pass `unitScale` back into the batch calls unchanged, since every batch router refuses a non-finite or non-positive scale.

- [#7591](https://github.com/LTplus-AG/ifc-lite/pull/7591) [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220) Thanks [@louistrue](https://github.com/louistrue)! - Report a record holding an unescaped apostrophe (`'it's'` where STEP needs `'it''s'`) instead of silently dropping the records after it. Every entity scanner (the TypeScript fast scan, the Blob worker and the Rust/WebAssembly scan) now requires a closing quote to be followed by `,` or `)`, refuses the record at a quote that is not, and resumes at the next record that begins a line or follows a `;`. Two such apostrophes no longer swallow the records between them with nothing reported; the scan diagnostic now names "an unterminated or unescaped quoted string".

- [#8024](https://github.com/LTplus-AG/ifc-lite/pull/8024) [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve MEP occurrence identity, placement, geometry and relationship endpoints when downgrading IFC4 or IFC4X3 to native IFC2X3 base types, including IfcDuctSegment to IfcFlowSegment. Retain existing duct type assignments and reconcile target attributes by schema name.

- [#7706](https://github.com/LTplus-AG/ifc-lite/pull/7706) [`dbf11ee`](https://github.com/LTplus-AG/ifc-lite/commit/dbf11ee5344ad40ebfd3f0e87d46f3e18b6b96ad) Thanks [@louistrue](https://github.com/louistrue)! - Stop NaN coordinates from aborting the wasm module through a float sort ([#7674](https://github.com/LTplus-AG/ifc-lite/issues/7674)). Several Rust sorts used `partial_cmp(..).unwrap_or(Equal)`, which is not a total order once a NaN is present, and Rust's sort may panic on that; the wasm build aborts on panic. The clash BVH now orders split candidates exactly like `@ifc-lite/spatial`'s BVH (centre, NaN last, then input position), so a mesh with NaN-vertex triangles builds, and Rust and TypeScript build the same tree when centres tie. `SpacePlateHandle.dragVertex`, `splitEdge` and `addFace` reject a NaN or infinite coordinate with the new `NonFiniteCoordinate` edit error instead of storing it, and a plate build drops a wall segment (or, for `fromWallRects`, a whole wall rectangle) with a non-finite coordinate. Cylindrical and revolved advanced faces with infinite boundary coordinates, and sectioned solids with a NaN station, no longer abort geometry processing. The viewer recognises the new error code.

- [#7717](https://github.com/LTplus-AG/ifc-lite/pull/7717) [`65379de`](https://github.com/LTplus-AG/ifc-lite/commit/65379de4fb28d0896e144ff95b62f836627b3c6b) Thanks [@louistrue](https://github.com/louistrue)! - Bound allocation and work sized by untrusted input ([#7675](https://github.com/LTplus-AG/ifc-lite/issues/7675)):
  
  - A LandXML document whose retained source paths (extension roots and preserved-only Corridor/StringLine records) exceed 16 MiB is refused with `retained source path limit exceeded`, instead of holding unbounded memory.
  - Repeated root `CoordinateSystem` declarations now produce one counted warning (`LandXML declares N root CoordinateSystem records; retained the last declaration`); the warning text changed.
  - An IFC record that fails to parse now reports a short error (offset, the parser's error kind and at most 64 bytes of escaped context) instead of a message several times the size of the record. The text of that error changed.
  - `setMaterialLayerIndex` refuses a malformed pre-pass buffer as a whole (a not-sliceable record that carries layers, or layer counts past the layer arrays) and clears the cached index so the caller builds its own, instead of reading another record's layers or sizing an allocation from the wire.
  - The sharded geometry pre-pass reports an error to JS, rather than truncating a span, when an entity span does not fit `u32`.

- [#7827](https://github.com/LTplus-AG/ifc-lite/pull/7827) [`53f067f`](https://github.com/LTplus-AG/ifc-lite/commit/53f067f0ff5f8ee8e690f3debbc192f27316e3b9) Thanks [@louistrue](https://github.com/louistrue)! - Alignment centerline vertices now emit `+0.0` instead of `-0.0` for a zero northing, matching the grid overlay's sign of zero.

- [#7727](https://github.com/LTplus-AG/ifc-lite/pull/7727) [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2) Thanks [@louistrue](https://github.com/louistrue)! - Repeated mapped geometry coloured per triangle by an `IfcIndexedColourMap` keeps all of its colours in the viewer; when the viewer instanced repeated geometry, every occurrence used to render in one colour. The pre-pass style wire also now carries each element's material fallback as its first opaque material colour, the colour the server and exports use, instead of the first colour in the list. This only affects elements drawn through the fallback paths (no style of their own and no per-part material split).

- [#7725](https://github.com/LTplus-AG/ifc-lite/pull/7725) [`2d5333f`](https://github.com/LTplus-AG/ifc-lite/commit/2d5333ff92026401fea57bc9ba47a60f734f6c97) Thanks [@louistrue](https://github.com/louistrue)! - Return errors instead of trapping the wasm instance on bad input ([#7677](https://github.com/LTplus-AG/ifc-lite/issues/7677)). The release build aborts on a Rust panic, so each of these used to kill the whole instance:
  
  - `exportMerged` with malformed `lengths` still throws, but the `IfcAPI` handle can now be reused and freed afterwards.
  - A progress callback that calls `setGeometryProgressCallback` from inside itself no longer traps.
  - `splitMeshByZones` returns `undefined` (no split) for a zone with an `Infinity` or `NaN` parameter, or a vertex or zone corner past ±2^128, the exact kernel's coordinate bound. Past that bound it used to trap or return wrong volumes.
  - `planAppearance` with an evaluated occurrence whose shared Body has `*` as its context excludes that product.
  - A LandXML stream session closes after its first parse error, so later chunks return an error.
  - A near-zero-length LandXML irregular line returns an error.
  
  Rust crates, same release: the exact boolean kernel (`ifc_lite_geometry::kernel::arrangement`) refuses operands with a coordinate past `MAX_OPERAND_COORD` (2^128, above `f32::MAX`, so no `Mesh` operand is affected): empty result and non-conforming instead of a wrong solid. The C FFI crate `ifc-lite-ffi` now fails to compile under `panic = "abort"`, for example a plain `cargo build --release`, because its `catch_unwind` guards would be no-ops there; build it with `--profile server-release`, as its documentation already required.

- [#7638](https://github.com/LTplus-AG/ifc-lite/pull/7638) [`d4e162f`](https://github.com/LTplus-AG/ifc-lite/commit/d4e162f4b64a9755e16eca25265a4698fdca2432) Thanks [@louistrue](https://github.com/louistrue)! - Keep separated wall patches in their own source planes during CSG consolidation when their projected intervals have a strict gap. This prevents a nearby-normal plane bucket from moving a remote patch away from its neighboring faces ([#7633](https://github.com/LTplus-AG/ifc-lite/issues/7633)).

## 10.4.0

### Minor Changes

- [#6878](https://github.com/LTplus-AG/ifc-lite/pull/6878) [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7) Thanks [@louistrue](https://github.com/louistrue)! - Scan segmentation also detects cylinders ([#6870](https://github.com/LTplus-AG/ifc-lite/issues/6870)), such as columns and pipes. They are sought among the voxels clear of every plane: a seeded RANSAC from point and normal pairs per smoothly connected group, then a least-squares refit. Spheres, flat facets meeting at an angle, inside-corner creases cut by their walls, fragments whose arcs disagree from height to height, loose fits, narrow arcs, short pieces and radii under two voxels are refused; a surface found twice is reported once, and coaxial pieces separated by a short band without points are joined. Every refusal is counted in `stats`. Each cylinder reports its axis, radius, length, height range, arc coverage and inliers. The new options (`detectCylinders`, the radius, fraction, arc and length bounds, the draw, sample and group budgets) are typed in `@ifc-lite/geometry/scan-segmentation`.

- [#6903](https://github.com/LTplus-AG/ifc-lite/pull/6903) [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59) Thanks [@louistrue](https://github.com/louistrue)! - Scan-to-BIM element proposals ([#6894](https://github.com/LTplus-AG/ifc-lite/issues/6894)). `IfcAPI.proposeScanElements`, typed as `proposeScanElements` in the new `@ifc-lite/geometry/scan-proposals` entry, turns a scan segmentation report into proposed `IfcWall`, `IfcSlab`, `IfcColumn` and pipe (`IfcPipeSegment`, or `IfcFlowSegment` for IFC2X3) elements in the IFC model frame. Opposite parallel wall faces pair into walls of measured thickness; single faces get a stated default thickness behind their scanned side. Horizontal planes become floors or ceilings, a ceiling and the floor above pair into one slab, and wall and column ends snap to them. A `scanToModel` similarity maps a Y-up, decode-relative or georeferenced scan frame into the model frame. Each proposal carries a confidence, its source detections and their fit statistics.

- [#6876](https://github.com/LTplus-AG/ifc-lite/pull/6876) [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657) Thanks [@louistrue](https://github.com/louistrue)! - Detect planes in point clouds ([#6870](https://github.com/LTplus-AG/ifc-lite/issues/6870)). `IfcAPI.segmentScanPoints(positions, optionsJson)` averages the points into voxels with exact integer sums, so the result does not depend on point order. It then estimates PCA normals, grows regions from the flattest voxels, refits each region with a median/MAD trim and merges coplanar neighbours. For each plane it reports the equation, centroid, inlier count, area, in-plane extent, a horizontal/vertical/sloped hint and, when a scanner position is given, the scanned side. `@ifc-lite/geometry/scan-segmentation` exports the typed `segmentScan` wrapper (named for the whole segmentation, not only planes), which also accepts a reservoir sample with a `count`.

- [#6883](https://github.com/LTplus-AG/ifc-lite/pull/6883) [`f4d37ab`](https://github.com/LTplus-AG/ifc-lite/commit/f4d37abcd7c4fa6f41c82daf81f8f62eb8fd4ae0) Thanks [@louistrue](https://github.com/louistrue)! - Add `traceScanOutline`: closed vector rings traced from a slab of scan points in a section plane (count grid, gap-bridging morphology, contour trace, topology-preserving simplification, snapping to the point evidence, squaring to the dominant direction), with plane and world coordinates and run diagnostics ([#6871](https://github.com/LTplus-AG/ifc-lite/issues/6871)).

- [#6937](https://github.com/LTplus-AG/ifc-lite/pull/6937) [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa) Thanks [@louistrue](https://github.com/louistrue)! - Scan segmentation recovers wide round and polygonal columns ([#6893](https://github.com/LTplus-AG/ifc-lite/issues/6893)). Region growing claims a round column wider than about 0.8 m as vertical strip planes, and a polygonal column as one plane per face; rings of adjacent vertical planes about a common axis are now searched as a round column first, then tested as a regular polygon of six or more faces. A polygonal column is reported in `cylinders` with `faceted: { faces, faceNormal, apothem }` and its circumradius as `radius` (`ScanFacets` in `@ifc-lite/geometry/scan-segmentation`); round cylinders carry `faceted: null`. A column takes precedence over the planes it is made of: strips and faces leave `planes`, so a surface is reported once. Rings with a scanned floor inside (bays, niches, apses seen from the room) stay planes, as do rectangular columns and wall corners. On fine, noisy voxels the seed gate rises to the flattest 5 % of voxels, so planes and columns are found at a 2 cm voxel with 8 mm noise. `maxCylinderRadiusMetres` now defaults to 2 m (was 1.5). New stats: `seedCurvature`, `planeRings`, `planeRingsRejectedAsIrregular`, `planeRingsRejectedAsHollow`, `planesAbsorbedIntoCylinders`.

- [#6727](https://github.com/LTplus-AG/ifc-lite/pull/6727) [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6) Thanks [@louistrue](https://github.com/louistrue)! - Geometry workers now report progress from inside a long batch call, so a slow element (for example a wall with hundreds of curved openings) is no longer mistaken for a hung call. Previously the pool replaced such a worker after 45 s and skipped the element after another 90 s, so whether the element loaded depended on the user's CPU speed and the replay added up to two minutes. The kernel emits coarse progress points; `@ifc-lite/wasm` adds `setGeometryProgressCallback`, rate-limited to one call a second. Geometry output is unchanged; calls that stop reporting are still recovered as before, and any single call is still bounded at 10 minutes even while it reports progress.

- [#7398](https://github.com/LTplus-AG/ifc-lite/pull/7398) [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77) Thanks [@louistrue](https://github.com/louistrue)! - The WebAssembly entity scan now reports dropped and skipped records through `onDiagnostic`, the same as the TypeScript tokenizer ([#7393](https://github.com/LTplus-AG/ifc-lite/issues/7393)). `scanEntitiesFast` and `scanEntitiesFastBytes` still return an array, which now also carries `oversizedIdCount` and `malformedRecordCount` properties. `parseColumnar` with `wasmApi` passes both counts to `onDiagnostic` using the same messages as the tokenizer path, and to `EntityScanResult`. Each refusal is still logged to the console once.

### Patch Changes

- [#7413](https://github.com/LTplus-AG/ifc-lite/pull/7413) [`97cb49c`](https://github.com/LTplus-AG/ifc-lite/commit/97cb49c1408e8661db35e914d1a71c2909f1a1dc) Thanks [@louistrue](https://github.com/louistrue)! - Cesium ion compatibility export now supports alignment models when the map has a uniform scale other than one (for example the UTM 0.9996). `IfcAlignment`, `IfcAnnotation` and `IfcLinearPlacement` no longer refuse on this path. Each product's fresh root frame is composed through its linear placements, which are resolved strictly (an unresolvable one refuses instead of falling back to identity). Curve-only representations such as `Axis` and `FootPrint` are carried through the same scaled mapped wrapper as Body geometry. Other non-Body representations, and type geometry that no occurrence instantiates, still refuse with a listed reason.

- [#7419](https://github.com/LTplus-AG/ifc-lite/pull/7419) [`1ea1c40`](https://github.com/LTplus-AG/ifc-lite/commit/1ea1c4084c53dc941906ac7ed2d2debfa819787a) Thanks [@louistrue](https://github.com/louistrue)! - Cesium ion compatibility export with a map scale other than one (for example UTM 0.9996) no longer refuses models whose type products carry `RepresentationMaps` that no occurrence instantiates. Each such map is wrapped at type level with the same scale: it keeps its ID and owner, and its authored origin and representation move into a scaled inner map. An instance with an identity mapping target, or one written in the exported coordinates, lands on the authored map coordinates; a target copied with a translation from the original file is off by that translation times one minus the scale. A type map nested inside another uninstantiated one, or nested too deeply to leave room for the type-level wrapper and an instance, still refuses. This unblocks infrastructure models such as ACCA's Viadotto Acerno bridge.

- [#7349](https://github.com/LTplus-AG/ifc-lite/pull/7349) [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f) Thanks [@louistrue](https://github.com/louistrue)! - Cesium ion compatibility export now supports alignment models: each reached `IfcLinearPlacement` is written as the equivalent `IfcLocalPlacement` (same ID and parent, its resolved curve or `CartesianPosition` frame), because Cesium ion ignores a transformed `PlacementRelTo` for linear placements. Map-unit normalization reads unit records written with spaces after commas (`IFCSIUNIT(*, .LENGTHUNIT., $, .METRE.)`). `GeometryRouter::resolve_linear_placement_local_strict` exposes the strict local frame. Linear placements without `PlacementRelTo` still refuse atomically.

- [#6696](https://github.com/LTplus-AG/ifc-lite/pull/6696) [`caf0c30`](https://github.com/LTplus-AG/ifc-lite/commit/caf0c3077bf3b132fc60a6805eb849580d6fd5db) Thanks [@louistrue](https://github.com/louistrue)! - Preserve neutral georeferencing exports with machine-epsilon direction roundoff without unnecessary geometry normalization refusals.

- [#6697](https://github.com/LTplus-AG/ifc-lite/pull/6697) [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762) Thanks [@louistrue](https://github.com/louistrue)! - Preserve rigid map rotation through original root placement frames without wrapping representation geometry. Supported openings, fills, annotations and endpoint-local boundaries retain their coordinate ownership; TrueNorth metadata rotates with the engineering frame. Invalid or unsupported ownership still refuses atomically.

- [#6743](https://github.com/LTplus-AG/ifc-lite/pull/6743) [`ffa9be8`](https://github.com/LTplus-AG/ifc-lite/commit/ffa9be8e4164ef0d2e54806ff2a923e0fe52cef9) Thanks [@louistrue](https://github.com/louistrue)! - Reuse the sharded prepass binding's owned entity columns after file-order discovery, preserving the JavaScript inputs and borrowed Rust methods.

## 10.3.0

### Minor Changes

- [#6609](https://github.com/LTplus-AG/ifc-lite/pull/6609) [`89be760`](https://github.com/LTplus-AG/ifc-lite/commit/89be760d4eb8adba93e9f5660f6e4ceda0c507d5) Thanks [@louistrue](https://github.com/louistrue)! - Expose a retained AlignmentAxisJs evaluator with exact IFC identity metadata and f64 station frames measured in geometric horizontal metres from the physical start. Unsupported axes and out-of-range distances fail explicitly; consumers own and free the handle.

- [#6634](https://github.com/LTplus-AG/ifc-lite/pull/6634) [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in asynchronous STEP map rotation/scale normalization through a canonical Rust entity-patch planner. Preserve authored project/property units and edited attributes, with atomic warnings for unsupported coordinate consumers. Ordinary exports retain their coordinate structure.

### Patch Changes

- [#6502](https://github.com/LTplus-AG/ifc-lite/pull/6502) [`dd8e27c`](https://github.com/LTplus-AG/ifc-lite/commit/dd8e27cccbfd27cc6c16f09d66542c1c9bd17075) Thanks [@louistrue](https://github.com/louistrue)! - Place elements on IFC2X3 and IFC4 grid intersections correctly. An `IfcGridPlacement` in those schemas has no `PlacementRelTo`, so the mesher now reads its attributes in the layout the file declares and positions the element in the frame of the grid that owns the axes, instead of at the world origin.

- [#6536](https://github.com/LTplus-AG/ifc-lite/pull/6536) [`526a91b`](https://github.com/LTplus-AG/ifc-lite/commit/526a91bdf33e2be2d6167df95a68db343b5337c0) Thanks [@louistrue](https://github.com/louistrue)! - Reuse validated group retessellation when disjoint opening cutters miss a host, avoiding repeated single-cutter arrangements while preserving geometry repair and existing fallback gates.

## 10.2.0

### Minor Changes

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

- [#6060](https://github.com/LTplus-AG/ifc-lite/pull/6060) [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f) Thanks [@louistrue](https://github.com/louistrue)! - Carry draped terrain imagery into the LandXML → IFC4X3 export ([#5942](https://github.com/LTplus-AG/ifc-lite/issues/5942), mapping spec v1.4 §15.5).
  
  - `@ifc-lite/create`: `landXmlToIfc` implements mapping v1.4. A new `imagery` option records the draped image as provenance in `LandXML_Conversion` (`ImagerySourceFileName`, `ImagerySourceHash`, `ImageryPlacement`, `ImageryCrs`, `ImageryProjection`, `ImageryCoveredFraction`, and for a transcode `ImageryShippedFileName`/`ImageryShippedHash`), and the result names each written surface's `IfcGeographicElement` in `surfaceElements`.
  - `@ifc-lite/wasm`: the appearance planner (`planAppearance`) and the geometry router's textured path accept `IfcTriangulatedIrregularNetwork` bodies, the terrain subtype of `IfcTriangulatedFaceSet`, so a TIN can be textured and a textured TIN renders with its image.
  - `@ifc-lite/export`: `serializeEntityArgs`, the exporter's schema-aware serializer for freshly created entities, is exported.
  - `@ifc-lite/viewer`: a LandXML terrain draped with a file image exports as an `.ifcZIP`: the TIN textured by the appearance planner (`IfcImageTexture` + `IfcSurfaceStyleWithTextures` + `IfcIndexedTriangleTextureMap`) and the image beside it, a GeoTIFF shipped as a lossless PNG. The export dialog states the imagery, its covered fraction and an assumed unit it inherits before you commit; map-tile drapes are never exported.

- [#6047](https://github.com/LTplus-AG/ifc-lite/pull/6047) [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer behind `exportStep` now also applies `DELETE_ENTITY` (with the TypeScript exporter's reference cleanup: list slots narrowed, relationships naming a deleted entity in a single-valued slot withheld), `UPDATE_ENTITY_TYPE` (attributes re-laid-out by name, `PredefinedType` validated or written as `USERDEFINED`), `UPDATE_POSITIONAL_ATTRIBUTE` and `CREATE_ENTITY`, whose payloads travel in the log's `newEntities` member ([#5941](https://github.com/LTplus-AG/ifc-lite/issues/5941), part 2). Output stays byte-identical to `StepExporter` apart from generated GlobalIds. A `CREATE_ENTITY` whose payload is missing from `newEntities` is refused rather than dropped with the edits recorded against it.

- [#6055](https://github.com/LTplus-AG/ifc-lite/pull/6055) [`773a54f`](https://github.com/LTplus-AG/ifc-lite/commit/773a54ff450d872bc6cd49ec7e0a1108b965cf96) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer behind `exportStep` now applies a log's `georefMutations` (editing an existing `IfcProjectedCRS` / `IfcMapConversion` in place or creating them, `MapUnit` resolved to a project length unit or a new one, refused for an IFC2X3 output exactly as `StepExporter` refuses), completing the mutation vocabulary with byte parity to the TypeScript exporter ([#5941](https://github.com/LTplus-AG/ifc-lite/issues/5941)). Native hosts get `export_merged_models_with_logs`, which bakes each edited model before merging as `MergedExporter.exportAsync` does.

- [#6043](https://github.com/LTplus-AG/ifc-lite/pull/6043) [`da22190`](https://github.com/LTplus-AG/ifc-lite/commit/da22190245789a7e3240b8dbb6de5717415ac448) Thanks [@louistrue](https://github.com/louistrue)! - `exportStep` now accepts the mutation log `MutablePropertyView.exportMutations()` returns as `mutationsJson`, and writes it through a new Rust writer (`ifc_lite_export::export_step_with_log`) whose output is byte-identical to the TypeScript `StepExporter` for the same edits, apart from the GlobalIds of generated records ([#5941](https://github.com/LTplus-AG/ifc-lite/issues/5941), part 1). Property and quantity edits inside existing sets (update, delete, whole-set deletion, type-owned sets repointed through `HasPropertySets`) and root-attribute edits are applied while the source records stream through, so saving edits no longer needs the whole file in the JS heap. The older `{ attributeUpdates, propertyMutations }` payload is unchanged. A log carrying a mutation kind the writer does not apply yet, a mutation `type` it does not recognise, or an `UPDATE_ATTRIBUTE` whose `newValue` is `null` is refused rather than exported without that edit. (The TypeScript path skips an unrecognised type with a console warning and drops a null attribute edit on `importMutations`; a native save does not.)

- [#6269](https://github.com/LTplus-AG/ifc-lite/pull/6269) [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180) Thanks [@louistrue](https://github.com/louistrue)! - Expose shared Rust `IfcSweptDiskSolid` analytic descriptions and centreline measurements through the WASM engine and `GeometryProcessor`. Results preserve exact line and arc definitions in IFC Z-up absolute-world metres, with optional product STEP ID filtering and explicit unsupported diagnostics.

- [#6271](https://github.com/LTplus-AG/ifc-lite/pull/6271) [`0ae5784`](https://github.com/LTplus-AG/ifc-lite/commit/0ae5784d8251134aab778e9c86e787f2f77286cd) Thanks [@louistrue](https://github.com/louistrue)! - Expose exact extrusion source profiles and occurrence transforms through the WASM API ([#5784](https://github.com/LTplus-AG/ifc-lite/issues/5784)).

### Patch Changes

- [#6022](https://github.com/LTplus-AG/ifc-lite/pull/6022) [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4) Thanks [@louistrue](https://github.com/louistrue)! - A through-penetration between two boxes no longer reports a depth larger than the distance that actually separates them.
  
  When one box pierces clean through another (a duct through a wall, two crossing walls), the engine reports the bounding-box estimate instead of the exact box depth, because the exact depth is inflated by the piercing member's own length. For rotated boxes that estimate is inflated too, and when a member pokes out of the far face by only microns, float32 rounding decides per placement whether the pair counts as a through-penetration. A 26 mm overlap was reported as 0.026 m at one position and 0.786 m at another, depending only on where the model sat.
  
  The reported depth of a through-penetration between two boxes is now capped by the exact box depth. That distance is proven to separate the pair, so a larger number over-reports it. In the case above, both sides of the tie now report the same 26 mm, and the result is still labelled an estimate. A thin member through a thick element, where the estimate is smaller than the exact depth, is unchanged. On 11 sample models (about 370 clash records), no reported depth or label changes.

- [#6066](https://github.com/LTplus-AG/ifc-lite/pull/6066) [`443e013`](https://github.com/LTplus-AG/ifc-lite/commit/443e013ac6c1b5664a43c9b5df2e5600219c706b) Thanks [@christof2304](https://github.com/christof2304)! - IFC4x3 alignment geometry: `IfcSectionedSolidHorizontal` now accepts `IfcAxis2PlacementLinear` cross-section positions (previously every such solid was dropped), `IfcLinearPlacement` and sectioned-solid directrices on an `IfcGradientCurve` follow its vertical profile instead of sitting at z = 0, and alignment `IfcCurveSegment`s (line / circle / clothoid) are sampled densely instead of as one chord per segment.

- [#6067](https://github.com/LTplus-AG/ifc-lite/pull/6067) [`d3d2d6f`](https://github.com/LTplus-AG/ifc-lite/commit/d3d2d6fd64ef66ffb6dc4f117c188661ecfa05a5) Thanks [@christof2304](https://github.com/christof2304)! - `parseAlignmentLines` also finds IFC4x3 alignments: the centerline is read from the `'Axis'` (else `'FootPrint'`) shape representation — `IfcGradientCurve`, `IfcSegmentedReferenceCurve` or `IfcCompositeCurve` — and the alignment's `ObjectPlacement` is applied. Previously only IFC4x1 `Axis` attributes were recognised, so no IFC4x3 alignment line was drawn. The lookup lives in one canonical `locate_axis_curve`, shared with the alignment processor.

- [#6183](https://github.com/LTplus-AG/ifc-lite/pull/6183) [`c2b72b7`](https://github.com/LTplus-AG/ifc-lite/commit/c2b72b78ac6da3830267eec5f32cc6baf22055d8) Thanks [@louistrue](https://github.com/louistrue)! - Read a LandXML terrain's CRS from `CoordinateSystem/@epsgCode` (follow-up to [#5942](https://github.com/LTplus-AG/ifc-lite/issues/5942)). `epsgCode` is LandXML 1.2's attribute for the CRS code and is how producers declare it (Civil 3D 2021/2022 and 3D-Win 6.6.4 all write it); it was dropped by the parser, so every real terrain was treated as having no CRS: its imagery drape was refused, CRS federation had nothing to place it by, and the IFC4X3 export wrote no `IfcProjectedCRS`. The parser now keeps `epsgCode` (raw, unresolved), the viewer takes the horizontal CRS from it or from an `EPSG:<n>` `horizontalDatum` (neither when the two disagree), and the export names that `EPSG:<n>` as `IfcProjectedCRS.Name`.

- [#6195](https://github.com/LTplus-AG/ifc-lite/pull/6195) [`509a65e`](https://github.com/LTplus-AG/ifc-lite/commit/509a65e267ea45a4f5e8285a1e34b9b54fa70dbb) Thanks [@louistrue](https://github.com/louistrue)! - Plan-rotated walls with openings that still kept hairline seams in the viewer now come out closed. The viewer stores each element's vertices relative to its own origin. The analytic opening cut sized its vertex weld from those small stored coordinates, so vertices a few micrometres apart stayed unmerged and left T-junction seams, where the native path produced a closed wall. When such a cut is accepted but still open, it is now re-welded at the world-coordinate precision and its T-junctions are split. The result is kept only if it becomes strictly closed with its volume unchanged. Native output is unchanged.

- [#6035](https://github.com/LTplus-AG/ifc-lite/pull/6035) [`9bd4d3c`](https://github.com/LTplus-AG/ifc-lite/commit/9bd4d3c88336de33eb20d3d405989c1f2d8297cf) Thanks [@louistrue](https://github.com/louistrue)! - More plan-rotated walls with openings now come out closed in the viewer. The viewer stores each element's vertices relative to its own origin. For such walls, the wall-frame cut judged its closure before rotating back and removing degenerate slivers, and took its snap tolerance from those local coordinates. So walls the native path closed could stay open. Both decisions now use world-equivalent terms, only for elements stored this way; native output is unchanged. One case remains: a wall whose analytic cut passes its seam-tolerant check only in the viewer's frame can still keep seams there.

- [#5809](https://github.com/LTplus-AG/ifc-lite/pull/5809) [`88b454a`](https://github.com/LTplus-AG/ifc-lite/commit/88b454a10da0f27b90799cbc1469fccf9d70a2c7) Thanks [@louistrue](https://github.com/louistrue)! - National-grid tessellated, Brep and surface-model geometry now keeps centimetre detail: the model offset is removed at full precision before coordinates are reduced for rendering, including under rotated placements.

- [#6170](https://github.com/LTplus-AG/ifc-lite/pull/6170) [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer behind `exportStep` now copies a shared property or quantity set on write, as `StepExporter` does since [#5794](https://github.com/LTplus-AG/ifc-lite/issues/5794), instead of withholding the set from every element that shares it. The edited element leaves the shared relation and gets its own set that reuses the untouched source members. A type-owned set another type object still names is kept. Both writers also get two fixes. `IfcRelDefinesByProperties` is read so that its OwnerHistory no longer counts as a related object, which had kept an unshared edited set as an orphan. A property whose value is a list is now written as `IfcPropertyListValue` instead of an invalid aggregate in `IfcPropertySingleValue.NominalValue`.

- [#6420](https://github.com/LTplus-AG/ifc-lite/pull/6420) [`673cb3f`](https://github.com/LTplus-AG/ifc-lite/commit/673cb3f38c1eea117c2176565b6937538c3dfaa5) Thanks [@louistrue](https://github.com/louistrue)! - Correct the direction of descending false-sense IFC line trims in swept geometry, so meshes follow the authored first and second trim points.

## 10.1.2

### Patch Changes

- [#6018](https://github.com/LTplus-AG/ifc-lite/pull/6018) [`f30de14`](https://github.com/LTplus-AG/ifc-lite/commit/f30de14f957df133a3b6be8aa61fea934d76956a) Thanks [@louistrue](https://github.com/louistrue)! - The native (Rust) merged exporter now matches the TypeScript `MergedExporter` on decomposition parents ([#5802](https://github.com/LTplus-AG/ifc-lite/issues/5802), the Rust twin of [#5726](https://github.com/LTplus-AG/ifc-lite/issues/5726) and [#5725](https://github.com/LTplus-AG/ifc-lite/issues/5725)). `IfcRelNests` now counts against the one-parent rule, per output schema: in IFC2X3 a nest and an aggregation share `Decomposes : SET [0:1]`, so a unified part that is already aggregated no longer gets a nesting parent too. In IFC4 and later `Nests` is its own `SET [0:1]`, so a second nesting parent is refused. `drop_empty_containers` now also drops a container that the one-parent pass empties, for example a later model's Site whose only child is a Building that unified with one already parented.

- [#5943](https://github.com/LTplus-AG/ifc-lite/pull/5943) [`3396e12`](https://github.com/LTplus-AG/ifc-lite/commit/3396e1241d8111c530b546659d006a35b6a5aed6) Thanks [@louistrue](https://github.com/louistrue)! - Plan-rotated walls whose openings are cut in the wall's own frame no longer come back with T-junction seams. When that cut returns an open mesh, it is retried on operands whose coincident planes (scattered by the f32 world quantum) are snapped back onto one value. The retry is kept only if it is closed and consistently wound. Walls whose cut was already closed are unchanged.

## 10.1.1

### Patch Changes

- [#5724](https://github.com/LTplus-AG/ifc-lite/pull/5724) [`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c) Thanks [@louistrue](https://github.com/louistrue)! - Clash depths between rotated boxes no longer drift with the model's distance from the origin.
  
  Box recognition, which lets the engine report an exact box-to-box penetration depth labelled as measured, rebuilt each box's centre from absolute world coordinates along axes taken from a single triangle each. Any error in those axes was multiplied by the element's distance from the origin. A 20 mm overlap between a 50 mm curtain-wall panel and a mullion, both rotated, read 23 mm (30 mm for a three-axis rotation) 123 m from the origin. From 1 km out it fell back to the AABB estimate (0.25 m / 1.38 m), and 10 km out the panel was not recognised as a box at all.
  
  Recognition now measures from a point on the element instead of the world origin. It takes each axis from the area-weighted normals of all the faces in that direction, makes the frame exactly orthonormal starting from the most precise faces, and sizes its tolerances from the float32 noise of the coordinates, capped at 0.1 rad so noise alone never certifies a non-box. The same 20 mm overlap now reads 20.0 mm and is certified at every placement up to 10 km, where the remaining 0.4 mm is the float32 resolution of the input itself. The TypeScript and Rust/WASM kernels change identically.
  
  On eight sample models the results at their own placement are unchanged.

- [#5764](https://github.com/LTplus-AG/ifc-lite/pull/5764) [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90) Thanks [@louistrue](https://github.com/louistrue)! - Flush contacts are no longer reported as hard clashes at an element dimension depending on where the model sits.
  
  When two elements' bounding boxes overlap but no triangles cross, the engine decides between a hard clash and a face touch by checking whether a probe point lies inside both solids. For elements that meet flush, the probe (the centre of the bounding-box overlap) lies on the shared face, where the inside/outside test is decided by float32 rounding. When it came out "inside", the pair was reported as a hard clash at the bounding-box overlap, e.g. 0.5 m for two footings or 0.3 m for two walls. Moving the whole model changed which pairs that happened to.
  
  A probe now counts only when it is farther from each surface than the pair's own depth floor along the probe's direction, the same floor that decides hard vs touch. The enclosed-solid check uses the same rule, so there is one definition of "clearly inside". On the sample models this turns 87 such pairs (12 on one model, 75 on another) from hard clashes into touches. In every one, no vertex of either element lies deeper inside the other than that floor. No new hard clashes appear, and the verdicts that change when a model is moved 10 km drop on every affected model (from 145 to 75 on the largest; to 0 on another).

- [#5903](https://github.com/LTplus-AG/ifc-lite/pull/5903) [`975c430`](https://github.com/LTplus-AG/ifc-lite/commit/975c43086065cc7eaaf841d18f6f5ecbe626f0bd) Thanks [@louistrue](https://github.com/louistrue)! - A swept solid whose composite directrix has a segment the parameter reader cannot interpret (for example an arc with a negative radius) meshes again. The composite is swept whole instead of failing the element.

- [#5747](https://github.com/LTplus-AG/ifc-lite/pull/5747) [`b218ab4`](https://github.com/LTplus-AG/ifc-lite/commit/b218ab440fc09011c6bb1d39524525120e119cb1) Thanks [@louistrue](https://github.com/louistrue)! - Bare conic swept solids now use the directrix domain end when `EndParam` is omitted, and an explicit full-circle range keeps the existing mesh tessellation.

- [#5753](https://github.com/LTplus-AG/ifc-lite/pull/5753) [`6bf4181`](https://github.com/LTplus-AG/ifc-lite/commit/6bf418103e872f13666037ae4868e03468e3840c) Thanks [@louistrue](https://github.com/louistrue)! - The native (Rust) merged exporter now keeps one `IfcRelAggregates` parent per object, matching the TypeScript `MergedExporter` ([#5727](https://github.com/LTplus-AG/ifc-lite/issues/5727), the twin of [#5471](https://github.com/LTplus-AG/ifc-lite/issues/5471)). Before, it dropped a later model's aggregation only when both its parent and every member had unified into the first model. An aggregation that named a unified container and also a new object was kept whole, which gave the container a second parent and failed `IfcSpatialStructureElement.WR41`. Now any member that already has a parent in the output is removed, and the rest of the aggregation is kept. The rule runs on the final written line, after spatial and GlobalId unification, and carries across every later model. It replaces the old all-members rule.

- [#5762](https://github.com/LTplus-AG/ifc-lite/pull/5762) [`d2cfb9e`](https://github.com/LTplus-AG/ifc-lite/commit/d2cfb9e66affc2674d6de5da44ecdc5d8a76b59e) Thanks [@louistrue](https://github.com/louistrue)! - The native (Rust) STEP converter now pads `IfcCartesianPointList2D` / `IfcCartesianPointList3D` with the optional `TagList` that IFC4X3 appends, matching the TypeScript converter ([#5755](https://github.com/LTplus-AG/ifc-lite/issues/5755)). IFC4 → IFC4X3 conversion (`exportStep`, `export_merged`, the CLI) wrote these one attribute short, which `ifcopenshell.validate` rejects. It hit every IFC4 model with tessellated geometry: 26 issues (two per point list) on a two-model merge of buildingSMART samples, now 0.

- [#5689](https://github.com/LTplus-AG/ifc-lite/pull/5689) [`477c1d5`](https://github.com/LTplus-AG/ifc-lite/commit/477c1d5ef5bb5057ff12f9d074270ec2359b39e1) Thanks [@louistrue](https://github.com/louistrue)! - Preserve site-local IFC mesh detail with LV95 placements while retaining raw-world RTC rebasing.

- [#5676](https://github.com/LTplus-AG/ifc-lite/pull/5676) [`db7f991`](https://github.com/LTplus-AG/ifc-lite/commit/db7f991eb63998c65389a28e7331ac984a5448ad) Thanks [@louistrue](https://github.com/louistrue)! - Swept disks and surface-curve swept solids now honour `StartParam`/`EndParam` in the directrix's own IFC parametrisation. On a composite directrix the parameter is the running sum of each segment's span (a trimmed line's length, a trimmed arc's angle), so a partial range sweeps the authored extent instead of reading each segment as one unit. On a bare circle or ellipse the parameters are angles in the project's plane-angle unit, so `StartParam 0, EndParam 0.79` sweeps a 0.79 rad arc, not the full ring.

## 10.1.0

### Minor Changes

- [#5691](https://github.com/LTplus-AG/ifc-lite/pull/5691) [`e682e6d`](https://github.com/LTplus-AG/ifc-lite/commit/e682e6da5f939aeca5940a65dd1cd338955e9c0f) Thanks [@louistrue](https://github.com/louistrue)! - Whether a reported clash counts as "touching" no longer depends on where the model sits in world space.
  
  `isTouching` (used by the viewer's "hide touching" filter) treats a `hard` clash as a contact when its depth is within a band. That band came from the largest absolute coordinate of the clash's bounds over all three axes, times 2^-22, so a model 10 km out along X gave a vertical contact about 2.4 mm of slack from the X coordinate alone. A genuine 1 mm overlap was listed as a clash at the origin and hidden as "touching" 10 km away.
  
  Every `hard` clash now carries `depthFloor`: the float32 noise floor of its own depth along the direction that depth was measured, which is the same floor the engine classified it against (defined once in the shared clash-math source, identical in the TypeScript and Rust/WASM kernels). `isTouching` uses `max(TOUCHING_EPSILON, depthFloor)` as its default band, so reporting and classification follow one rule. An explicit `eps` still overrides it.
  
  `Clash.depthFloor` is a new optional field, set on every `hard` clash and absent on every other status. A clash without it — recorded before this release, rehydrated from BCF or JSON without it, or built by hand — keeps the previous band unchanged. The WASM `ClashRunResult` gains a `depthFloor` getter (NaN for non-hard records), and the Rust `ClashSession` gains `run_rule_with_depth_floors`; `run_rule` and `ClashRecord` are unchanged.

### Patch Changes

- [#5650](https://github.com/LTplus-AG/ifc-lite/pull/5650) [`5cfc6ff`](https://github.com/LTplus-AG/ifc-lite/commit/5cfc6ffd905db7fb512bddf1ddfa392c2156bd09) Thanks [@louistrue](https://github.com/louistrue)! - Walls whose body already contains their window voids no longer lose geometry when their openings cut the same voids again ([#5410](https://github.com/LTplus-AG/ifc-lite/issues/5410)). Revit exports voided walls as extrusions of a profile with holes and adds an `IfcOpeningElement` per window; faces disappeared, and wall above, below and between the windows was cut away. Extrusions with profile holes, including tapered extrusions and partial-depth voids, are now wound consistently, so the openings leave the wall at its authored volume. Plan-rotated walls whose openings are tessellated or boundary-represented solids without an extrusion direction are now cut in the wall's own frame.

## 10.0.1

### Patch Changes

- [#5591](https://github.com/LTplus-AG/ifc-lite/pull/5591) [`223f4d7`](https://github.com/LTplus-AG/ifc-lite/commit/223f4d71f26d074ba949f77031dc24f559da34ca) Thanks [@louistrue](https://github.com/louistrue)! - The Hard/Touch threshold for clash depths no longer depends on where the model sits in world space.
  
  A penetration depth at or below the f32 noise of the coordinates it was measured from is reported as a touch, not a hard clash. That floor used to be the largest absolute coordinate of the pair over all three axes times 2^-22, so a model 10 km out along X handed a vertical (Z-direction) contact about 2.4 mm of slack derived entirely from the irrelevant X magnitude. A genuine 2 mm overlap was a hard clash at the origin and a touch 10 km away, and near the origin the largest coordinate on any axis still set the threshold for contacts that have no component along it.
  
  Each depth candidate (the box-to-box penetration, the AABB estimate, and the crossing-vertex evidence for contained pairs) now carries the direction it was measured along, and is tested against the pair's per-axis noise projected onto that direction. The per-axis noise has two terms, both scaled by 2^-22: the axis's own coordinate magnitude (`max(1, |c|)`, the same rule as the triangle contact band), and the two elements' own sizes (each AABB's largest extent, summed), since placement and tessellation rounding grows with the element's size on every axis. The size term does not change under translation. The rule is defined once in the shared clash-math source, so the TypeScript and Rust kernels use the same floor.
  
  Measured on eight sample models: no pair becomes a new hard clash at the models' own placement, 15 hard clashes of 1.9 to 6 micrometres become touches, and the verdicts that change when the whole model is moved 1 km or 10 km along X drop on three of the models (none increase).

- [#5564](https://github.com/LTplus-AG/ifc-lite/pull/5564) [`0576221`](https://github.com/LTplus-AG/ifc-lite/commit/0576221cbd57276bce8da8d709045e2ae398a0df) Thanks [@louistrue](https://github.com/louistrue)! - Clash detection no longer reports flush and coplanar contacts as hard clashes because f32 rounding pushed two coincident surfaces a ULP through each other, and the verdict for such a pair no longer depends on where the model sits in world space.
  
  The triangle-triangle test both kernels share decided "touching" on an exact floating-point tie: a separating axis counted only if one triangle's projection ended at or before the other's began. Vertices reach the clash kernel as f32, so two surfaces authored flush land on the same or on adjacent f32 values, and which one a rigid translation of the model decides. One ULP either way turned a contact into a crossing, and a crossing sent the pair to the depth path, where it could come out as a hard clash at an AABB estimate the size of an element. The same tie decided every coplanar pair: for two coplanar triangles all the axes the test had are the shared normal, so it could not see an in-plane gap at all — a 20 mm clearance between a rotated panel and mullion was reported as a 1.38 m hard clash at the origin.
  
  Overlap within the f32 quantisation band of the tested axis now counts as contact. The band is per coordinate axis (`max(1, |c|) * 2^-22`, the scale the precision floor already uses) and projected onto each tested axis, so a coordinate axis orthogonal to it contributes nothing however far from the origin the model is. The edge-edge axis cutoff is now relative to the edge lengths, so axes between short edges are no longer all discarded below ~1 mm.
  
  On the buildingSMART Infra-Bridge sample this moves 48 of the 50 CLI-default hard clashes to touch (each measured at a mesh distance of at most 1.4e-6 m); no pair appears or disappears. A genuine penetration larger than the f32 resolution of its own coordinates is still reported as hard.

- [#5571](https://github.com/LTplus-AG/ifc-lite/pull/5571) [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0) Thanks [@louistrue](https://github.com/louistrue)! - IFC4X3 output now declares `FILE_SCHEMA(('IFC4X3_ADD2'))`, the ISO 16739-1:2024 identifier, instead of the bare `IFC4X3` ([#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351)). ifc-lite already wrote IFC4X3_ADD2's attribute layouts. IfcOpenShell, and the buildingSMART Validation Service built on it, resolves the bare `IFC4X3` token to a later development schema whose layouts differ (`IfcTriangulatedFaceSet`/`IfcTriangulatedIrregularNetwork` put `Closed` before `Normals`, and `IfcMapConversion` has 10 attributes instead of 8), so it rejected conformant files because of the identifier alone.
  
  This applies wherever ifc-lite chooses the identifier: `IfcCreator` with `Schema: 'IFC4X3'`, a `StepExporter` conversion to `IFC4X3`, a `MergedExporter` export to `IFC4X3`, and the Rust STEP and merged exporters (CLI, wasm) when given an explicit IFC4X3 target. A re-export that does not change schema still keeps the source file's own `FILE_SCHEMA` token verbatim. The Rust STEP exporter now follows the TypeScript rule for that too: an explicit target that does not change the schema family keeps the source token rather than writing the target label. The `schema` options still take `'IFC4X3'`, and ifc-lite reads both identifiers as IFC4X3.
  
  `ProjectParams.FileSchemaIdentifier` (added in `@ifc-lite/create` 2.9.0 as the opt-in for this) is deprecated: IFC4X3 output is declared `IFC4X3_ADD2` without it, so it no longer changes the output. It still refuses a `Schema` other than `'IFC4X3'`, and is removed at the next major ([#5562](https://github.com/LTplus-AG/ifc-lite/issues/5562)).
  
  `@ifc-lite/data` exports `fileSchemaIdentifier(schema)`, which maps a schema family to the identifier a writer declares. It is the single source for the TypeScript writers.

- [#5565](https://github.com/LTplus-AG/ifc-lite/pull/5565) [`69dceea`](https://github.com/LTplus-AG/ifc-lite/commit/69dceeac3743944ad476e4338d38712f5cd1f12d) Thanks [@louistrue](https://github.com/louistrue)! - Every opening now hides with the Openings toggle and draws in the translucent opening overlay ([#5409](https://github.com/LTplus-AG/ifc-lite/issues/5409)). An opening with an authored style (Revit writes grey onto opening geometry through `IfcIndexedColourMap` and `IfcStyledItem`) rendered as an opaque solid, and the opaque, repeated ones were sent to the GPU-instanced shard, which carries no class, so the toggle could not hide them. `IfcOpeningElement` and its subtypes now always take the opening overlay colour, and no class the viewer toggles as a whole class (spaces, zones, openings, virtual elements, site and terrain, annotations) is ever instanced, so each toggle reaches every occurrence of its class. `IfcOpeningStandardCase` now follows the Openings toggle too. Cached geometry from earlier builds is re-tessellated once.

## 10.0.0

### Major Changes

- [#5363](https://github.com/LTplus-AG/ifc-lite/pull/5363) [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c) Thanks [@louistrue](https://github.com/louistrue)! - Fix a clash rule whose B side matches nothing running as a self-clash of A on the WASM backend. A rule that named a B side (by `b` selector or by `membersB`) which resolved to zero elements reported A-vs-A pairs instead of no clashes; on an MEP-only model a "pipes vs building elements" rule returned 1,892 pipe-vs-pipe false positives. The TS backend was already correct, so the two backends disagreed.
  
  The cause was an ambiguous kernel contract rather than a missing check: `ClashSession::run_rule` encoded "self-clash" as an *empty* `group_b`, so "the caller named no B side" and "the caller named a B side that matched nothing" arrived as the same call. The orchestrator had the distinction (`number[] | null`) and carried it correctly all the way to the FFI boundary, where marshalling flattened both to a zero-length array.
  
  Self-clash is now an explicit absence: `group_b` is `Option<&[u32]>` in Rust and a nullable `Uint32Array` on the `ClashSession.runRule` binding. `None`/omitted is a self-clash; `Some`, **including an empty array**, is a two-sided rule. This also fixes a latent second instance of the same conflation, where a two-sided rule whose B indices were all out of range was filtered down to an empty list and became a self-clash.
  
  `@ifc-lite/clash` users are unaffected except that the bug is gone — `WasmClashEngine` and the `ClashRule` type are unchanged, and omitting `b` is still how you ask for a self-clash.
  
  **Breaking for direct `@ifc-lite/wasm` consumers only:** `ClashSession.runRule(groupA, groupB, …)` previously treated an empty `groupB` as a request for a self-clash. It now treats it as a B side with no members, which yields no clashes. Callers relying on the old encoding must pass `undefined` (or `null`) for `groupB` instead of an empty `Uint32Array`.

### Patch Changes

- [#5411](https://github.com/LTplus-AG/ifc-lite/pull/5411) [`2523acc`](https://github.com/LTplus-AG/ifc-lite/commit/2523acc5881252316439de2f69f7fab4266d559f) Thanks [@louistrue](https://github.com/louistrue)! - A wall or slab is no longer left with an open hole next to an opening that does not actually reach it ([#5362](https://github.com/LTplus-AG/ifc-lite/issues/5362)). When the exact cut finds that an opening and its host do not overlap (for example an opening that ends flush on the wall face, placed more than about 32 m from the origin), the rectangular fallback cut no longer removes the host faces under the opening's bounding box. Across the public fixture corpus, 28 hosts improve and 25 of them are now closed, and their volumes match IfcOpenShell.

- [#5456](https://github.com/LTplus-AG/ifc-lite/pull/5456) [`5909977`](https://github.com/LTplus-AG/ifc-lite/commit/5909977e0631cc242c421b5ded6c887acadd92ba) Thanks [@louistrue](https://github.com/louistrue)! - Stop reporting an IfcAnnotation's curves and text as dropped geometry ([#5389](https://github.com/LTplus-AG/ifc-lite/issues/5389)). An annotation's `Annotation2D` / `Surface2D` representation is meshed only for its fill areas; the curve sets, polylines and text literals beside them are drawn by the symbolic-annotation layer, but they were still walked by the mesher and counted as dropped representation items, so a clean model warned "missing or incomplete" (293 items on AC20-FZK-Haus). They are now skipped in those representations, the fills still mesh, and an unsupported item in a Body representation is still reported. Mesh output is unchanged.

- [#5277](https://github.com/LTplus-AG/ifc-lite/pull/5277) [`c8fcbfb`](https://github.com/LTplus-AG/ifc-lite/commit/c8fcbfbfcc8e45526ef93c84ee8a254df586c10b) Thanks [@louistrue](https://github.com/louistrue)! - The Rust clash kernel's per-triangle bounds now propagate a NaN vertex the way the TypeScript kernel does. Before, it built finite bounds from the triangle's other two vertices, so a corrupted triangle stayed queryable in the WASM backend while the TypeScript backend excluded it.

- [#5341](https://github.com/LTplus-AG/ifc-lite/pull/5341) [`3166183`](https://github.com/LTplus-AG/ifc-lite/commit/31661831c8137f31aa6c3b0da286832ed6e16a7b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The native (Rust) STEP exporter now reports the invalid IFC4 file that a schema downgrade from IFC4X3 or IFC5 produces when it leaves `$` in a slot IFC4 requires, such as `IfcProjectedCRS.Name` ([#5307](https://github.com/LTplus-AG/ifc-lite/issues/5307), the Rust twin of [#5202](https://github.com/LTplus-AG/ifc-lite/issues/5202)). The report is `StepStats::ifc4_required_slots_unfilled` for single-model export and a `stats.warnings` entry for merged export. The converter never invents a value. It reads the same generated IFC4 required-slot table as the TypeScript exporter; `scripts/generate-ifc4-required-slots.mjs` now writes both languages in one pass.

- [#5348](https://github.com/LTplus-AG/ifc-lite/pull/5348) [`87d62bc`](https://github.com/LTplus-AG/ifc-lite/commit/87d62bca61704029b92882f2dd280dd497a77bd7) Thanks [@louistrue](https://github.com/louistrue)! - LandXML parcel area for multi-loop parcels now follows geometry, not winding ([#5179](https://github.com/LTplus-AG/ifc-lite/issues/5179)). Disjoint `CoordGeom` loops are separate parts and their areas add. A loop counts as a hole only when it is nested inside another loop of the same parcel, and an island inside a hole counts as a part again. Two equal, disjoint loops wound in opposite directions no longer cancel to zero and get dropped as a "zero-area boundary".

- [#5259](https://github.com/LTplus-AG/ifc-lite/pull/5259) [`be636b4`](https://github.com/LTplus-AG/ifc-lite/commit/be636b414c11e7c5b77c2b98d0e916822ac39d09) Thanks [@louistrue](https://github.com/louistrue)! - Keep IFC2X3 `IfcProxy` and `IfcEquipmentElement` entities in the deferred geometry batch. Retiring the legacy type table had silently moved both into the eager first-frame batch, unlike the `IfcBuildingElementProxy` and `IfcDistributionElement` types they used to be classified as.

- [#5343](https://github.com/LTplus-AG/ifc-lite/pull/5343) [`e6f46cb`](https://github.com/LTplus-AG/ifc-lite/commit/e6f46cbaf7d2ea515296f40497556b2b31bc5bd2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the Rust fast coordinate readers accepting a corrupted STEP numeric literal. A dropped comma, `1.52.3`, used to parse as `1.52` and then misread the leftover `.3` as the next coordinate, shifting every later component by one position. `nan`/`inf` were read as coordinates, and a corrupt last value became `z = 0`. Every fast reader (`get_cartesian_point_fast`, `get_polyloop_coords_cached`, `parse_coordinates_direct`/`_f64` and their comment-aware twins) now reads each number through one shared STEP numeric-literal grammar. On a corrupt literal the whole point or list is dropped, the same as the full tokenizer does with the record. A comment after a value is still accepted. Rust sibling of [#5193](https://github.com/LTplus-AG/ifc-lite/issues/5193).

- [#5444](https://github.com/LTplus-AG/ifc-lite/pull/5444) [`76d1119`](https://github.com/LTplus-AG/ifc-lite/commit/76d1119fb1573ef81f50d03c04026be3c83674ce) Thanks [@louistrue](https://github.com/louistrue)! - The native (Rust) STEP exporter now reconciles enum members the target schema does not define, matching the TypeScript exporter ([#5365](https://github.com/LTplus-AG/ifc-lite/issues/5365)). The same generated decisions apply: `.USERDEFINED.` with the member name in the label slot, else `.NOTDEFINED.`, else `$` for an optional attribute, else refused (kept as written and reported). They are counted in `StepStats::enum_values_lost` and `StepStats::enum_values_refused`, and named in merged-export warnings. The table (`rust/export/src/generated/enum_reconciliation.rs`) is written by `scripts/generate-enum-reconciliation.mjs` in the same pass as the ledger.

- [#5261](https://github.com/LTplus-AG/ifc-lite/pull/5261) [`897eb6c`](https://github.com/LTplus-AG/ifc-lite/commit/897eb6c15342ad20a032b40fcb803559bf1a10f7) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcSweptDiskSolid` (rebar/piping) meshing producing an all-NaN mesh when the directrix has a duplicate consecutive point — a plain authoring artefact, such as two composite-curve segments sharing an endpoint. The rotation-minimising frame's tangent computation now skips duplicate directrix samples when differencing (leading, interior, and trailing cases), instead of taking the norm of a zero-length vector. A directrix whose points all coincide now meshes nothing instead of a flat disc, and one with a non-finite coordinate is reported as a geometry error.

- [#5361](https://github.com/LTplus-AG/ifc-lite/pull/5361) [`177f6d1`](https://github.com/LTplus-AG/ifc-lite/commit/177f6d18decd296ab6c25e7ec1d8200e461ceda0) Thanks [@louistrue](https://github.com/louistrue)! - Closed solids no longer come out of the mesher with a T-junction crack when source hygiene drops a sub-grid sliver whose apex the neighbouring faces still use ([#5313](https://github.com/LTplus-AG/ifc-lite/issues/5313)). This affects a profile with a near-collinear vertex, such as a tiny arc on a large circle, and brep faces with collinear loop points. The triangle across the dropped sliver is now split at that apex. Across the public fixture corpus, 6,088 element meshes that were open are now closed. Boolean operands (void hosts and opening cutters) keep the previous hygiene, so void-cut output is unchanged, and so do face sets with a multi-colour `IfcIndexedColourMap`, whose triangles are coloured by index.

## 9.3.0

### Minor Changes

- [#5113](https://github.com/LTplus-AG/ifc-lite/pull/5113) [`51c36ec`](https://github.com/LTplus-AG/ifc-lite/commit/51c36ecd9051769be7762d711bff705ef76866aa) Thanks [@louistrue](https://github.com/louistrue)! - Expose constrained LandXML terrain topology origin and preserved-only refusal diagnostics.

- [#5103](https://github.com/LTplus-AG/ifc-lite/pull/5103) [`3b0c496`](https://github.com/LTplus-AG/ifc-lite/commit/3b0c496bc2789c56812bfce40021e2beb2eb830e) Thanks [@louistrue](https://github.com/louistrue)! - Expose COGO, parcel, and plan-feature LandXML semantics through the canonical WASM document.

- [#5099](https://github.com/LTplus-AG/ifc-lite/pull/5099) [`9b910f4`](https://github.com/LTplus-AG/ifc-lite/commit/9b910f4ad0a187addead0f578b81e332287f0ea3) Thanks [@louistrue](https://github.com/louistrue)! - Retain bounded LandXML horizontal-alignment source semantics, canonical Rust-evaluated curve and clothoid overlay samples, exact station probes, and authored cant and superelevation inspection.

- [#5126](https://github.com/LTplus-AG/ifc-lite/pull/5126) [`30984b4`](https://github.com/LTplus-AG/ifc-lite/commit/30984b4abecb838c132e5823ad51455a6ee0c15a) Thanks [@louistrue](https://github.com/louistrue)! - Accept bounded LandXML 1.0 and 1.1 source grammars alongside 1.2, preserving declared-version provenance and reporting known namespace/version mismatches explicitly.

- [#5102](https://github.com/LTplus-AG/ifc-lite/pull/5102) [`bde27c5`](https://github.com/LTplus-AG/ifc-lite/commit/bde27c581e242f8479147e865b17a5ff6a0dc436) Thanks [@louistrue](https://github.com/louistrue)! - Expose validated LandXML PipeNetwork records in the canonical WASM document
  contract, and render inspectable, model-qualified pipe routes through the
  viewer’s normal primary and federated load path.

- [#5101](https://github.com/LTplus-AG/ifc-lite/pull/5101) [`b6ac473`](https://github.com/LTplus-AG/ifc-lite/commit/b6ac4730babff9ba78fa06bae8f98c14958c0cea) Thanks [@louistrue](https://github.com/louistrue)! - Retain LandXML 1.2 alignment profiles, vertical curves, cross-sections, and roadway source associations in `parseLandXmlTinBytes` results, including bounded capability diagnostics for missing source data and preserved-only corridor records.

- [#5161](https://github.com/LTplus-AG/ifc-lite/pull/5161) [`b9d0ff6`](https://github.com/LTplus-AG/ifc-lite/commit/b9d0ff6eab8dca015497c6e8e0598b81ee81a43d) Thanks [@louistrue](https://github.com/louistrue)! - Expose a quota-governed resumable LandXML terrain stream through
  `IfcAPI.createLandXmlTinStreamSession`, with encoding-aware input, bounded
  typed semantic fragments, and explicit cancellation cleanup.

- [#5084](https://github.com/LTplus-AG/ifc-lite/pull/5084) [`86ffd75`](https://github.com/LTplus-AG/ifc-lite/commit/86ffd751cc783dfc4ee7a9b55508d5c75b844178) Thanks [@louistrue](https://github.com/louistrue)! - Preserve durable LandXML terrain source records alongside render meshes: stable
  surface/point/face IDs, boundary, breakline and contour overlays, explicit
  TIN/GRID/volume render states, and bounded vendor-extension metadata.
  Keep IFC export fail-closed for source-only terrain while retaining JSON mutation deltas.

- [#5229](https://github.com/LTplus-AG/ifc-lite/pull/5229) [`829b566`](https://github.com/LTplus-AG/ifc-lite/commit/829b566988aabe0ed3676b7df6082d3169df8830) Thanks [@louistrue](https://github.com/louistrue)! - LandXML units are required consistently, and an assumed unit is auditable ([#5175](https://github.com/LTplus-AG/ifc-lite/issues/5175)).
  
  A numeric, renderable TIN surface must declare `LandXML/Units` with a `linearUnit`. That rule previously lived only in the streaming session, so the same unitless file refused on one parse path and rendered on the other; it is now one shared check both paths call, and the `LXML009` message names the missing element and attribute. A surface that draws nothing — preserved-only, faceless-refused, or a TIN whose faces are all hidden — still parses without units, unchanged.
  
  `LandXmlParseOptionsJs.assumedLinearUnit` lets a caller supply a unit for a source that declares none, including on `createLandXmlTinStreamSession`. It is opt-in, refuses an unknown token rather than defaulting to meters, and loses to a declared `<Units>` with a warning. Units carry `assumed: boolean` so a consumer can always tell an operator's assumption from the producer's own declaration.

- [#5071](https://github.com/LTplus-AG/ifc-lite/pull/5071) [`18833c8`](https://github.com/LTplus-AG/ifc-lite/commit/18833c86af7d8ff9699970c4440d90b2235ef2f7) Thanks [@louistrue](https://github.com/louistrue)! - Expose bounded raw-byte LandXML 1.2 TIN ingestion through `IfcAPI.parseLandXmlTinBytes`, including stable `LXML` diagnostics and XML encoding handling in Rust, and route viewer LandXML loading through the canonical WASM-backed path.

### Patch Changes

- [#5150](https://github.com/LTplus-AG/ifc-lite/pull/5150) [`a11c090`](https://github.com/LTplus-AG/ifc-lite/commit/a11c090d0c86a9241bb67ce42822be5b6a631196) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an `IfcAdvancedBrep`/`IfcAdvancedBrepWithVoids` face that fails to triangulate (e.g. a holed planar face earcut cannot fill without silently closing the authored opening) aborting the whole solid. It is now skipped like `FaceBasedSurfaceModelProcessor` already does, so the rest of the solid's faces still mesh.

- [#5131](https://github.com/LTplus-AG/ifc-lite/pull/5131) [`3eaf48c`](https://github.com/LTplus-AG/ifc-lite/commit/3eaf48cd8cf10ee117be4086f78224a21e4960c8) Thanks [@louistrue](https://github.com/louistrue)! - Keep a cut result's sub-millimetre slivers when the stray-shard sweep reads both sides of their centroid as outside the host: a flush cap grazing the host by a few µm leaves such a strip connected to the closed skin, and dropping it tore ISSUE_068 [#1401204](https://github.com/LTplus-AG/ifc-lite/issues/1401204) open. The centroid verdict now carries the same 1 mm clearance the vertex verdict already had.

- [#5120](https://github.com/LTplus-AG/ifc-lite/pull/5120) [`816114a`](https://github.com/LTplus-AG/ifc-lite/commit/816114ad21120e3bd84394e080c44e6679ae959d) Thanks [@louistrue](https://github.com/louistrue)! - `rust/export/src/schema_convert.rs` (the native/WASM STEP export path) now has a fallback for an IFC4-only entity type with no representation at all in an IFC2X3 target, mirroring the TypeScript exporter's `resolveUnrepresentedEntity`: a rooted type (e.g. `IfcStructuralCurveReaction`, `IfcTriangulatedFaceSet`) becomes an `IFCPROXY` placeholder instead of passing through unchanged under an invalid type name, and a non-rooted type (a representation item or resource type referenced positionally) now returns a clear error from `exportStep`/`exportStepJson` instead of silently shipping an invalid IFC2X3 file. `exportMerged`'s federated path is a documented, separate follow-up (mirrors the TS exporter's own scope boundary on that path).

- [#5114](https://github.com/LTplus-AG/ifc-lite/pull/5114) [`3be90af`](https://github.com/LTplus-AG/ifc-lite/commit/3be90af6fa5b0446f6077ddff92873f68b58a7c0) Thanks [@louistrue](https://github.com/louistrue)! - Port the structural-analysis IFC2X3 rename fixes to the Rust schema converter (`rust/export/src/schema_convert.rs`, used by the native/WASM export path): `IfcStructuralLoadCase`, `IfcStructuralCurveAction` and `IfcStructuralSurfaceAction` now map to `IfcStructuralLoadGroup`/`IfcStructuralLinearAction`/`IfcStructuralPlanarAction` instead of silently passing through under their IFC4-only type names.

## 9.2.0

### Minor Changes

- [#5020](https://github.com/LTplus-AG/ifc-lite/pull/5020) [`3a47a0c`](https://github.com/LTplus-AG/ifc-lite/commit/3a47a0c2bb70966741882f8a0bae996823b9881f) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcEdgeCurve` and `IfcOrientedEdge` geometry on `IfcStructuralCurveMember` representations. Curved members now reuse the bounded canonical edge samplers and honor both `SameSense` and `Orientation`, while cyclic file-authored edge references fail deterministically instead of recursing.

- [#5026](https://github.com/LTplus-AG/ifc-lite/pull/5026) [`50c23d4`](https://github.com/LTplus-AG/ifc-lite/commit/50c23d4321252a2fafff41e085e64e351c2cdb31) Thanks [@louistrue](https://github.com/louistrue)! - Render schema-prescribed `IfcFaceSurface` reference geometry for
  `IfcStructuralSurfaceMember`, including face holes, winding, product placement,
  and project length units ([#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)).

### Patch Changes

- [#4980](https://github.com/LTplus-AG/ifc-lite/pull/4980) [`faadbb4`](https://github.com/LTplus-AG/ifc-lite/commit/faadbb409bc67bb5ace32757db050dd0ed83814f) Thanks [@louistrue](https://github.com/louistrue)! - Bound `IfcBSplineCurveWithKnots` / `IfcBSplineSurfaceWithKnots` degree and control-point count so a file-supplied value that was previously unbounded can no longer hang the geometry kernel ([#4901](https://github.com/LTplus-AG/ifc-lite/issues/4901)). The Cox-de Boor basis-function evaluation is also now memoized instead of naively recursive, which is exponential in the degree, so legitimate B-spline curves and surfaces tessellate identically but faster; a file that still exceeds the (generous) bound now fails loudly per-element instead of stalling the whole load.

- [#5033](https://github.com/LTplus-AG/ifc-lite/pull/5033) [`531246a`](https://github.com/LTplus-AG/ifc-lite/commit/531246a1a9f53ea6b66f7f1d140c7df268adc242) Thanks [@louistrue](https://github.com/louistrue)! - Close the remaining low-detail architecture wall boundaries from [#3977](https://github.com/LTplus-AG/ifc-lite/issues/3977) by conforming raw consolidation triangles to peer seam vertices and applying canonical degenerate cleanup before accepting a watertight conformed candidate.

- [#4988](https://github.com/LTplus-AG/ifc-lite/pull/4988) [`dce19f5`](https://github.com/LTplus-AG/ifc-lite/commit/dce19f57399b9e75901fa5c4283adf781681301e) Thanks [@louistrue](https://github.com/louistrue)! - Fixed a consolidation-only mesh tear ([#3914](https://github.com/LTplus-AG/ifc-lite/issues/3914)): `consolidate_coplanar`'s plane-bucketing step re-derived each triangle's supporting plane from its f32-rounded vertices, which could straddle the `POS_QUANT` rounding boundary for a rotated/tilted face and split one physical kernel plane into two adjacent buckets that the cross-bucket seam-conform pass (tangential-only) could not stitch back together. `kernel::mesh_bridge::tris_to_mesh` (the kernel boolean's sole `Mesh` producer) now tags every output triangle with its f64 supporting plane, computed before the f32 cast; `consolidate_coplanar` merges exactly the adjacent-bucket-pair case those tags identify as one kernel plane, leaving every other bucket (the overwhelming majority) untouched. A mesh without tags (anything that went through a weld/merge/transform since, or a synthetic/test mesh) is byte-identical to before.

- [#5003](https://github.com/LTplus-AG/ifc-lite/pull/5003) [`0e8a421`](https://github.com/LTplus-AG/ifc-lite/commit/0e8a4217514dcfacc7c488a230de244288428e1b) Thanks [@louistrue](https://github.com/louistrue)! - Fixed open boundaries when a narrow, vertically extruded opening trims the mitred tip of a plan-rotated wall ([#3977](https://github.com/LTplus-AG/ifc-lite/issues/3977)). Wall-like hosts whose cutters all carry an authored vertical extrusion direction are now cut in the wall-local frame, while inferred directions and non-wall hosts remain on the established path. The local-frame rectangular fast path also preserves each cutter's authored penetration axis so a partial-thickness vertical slot is not extended through the wall.

- [#5039](https://github.com/LTplus-AG/ifc-lite/pull/5039) [`86dafce`](https://github.com/LTplus-AG/ifc-lite/commit/86dafced6e166889514a8514a23419659d0e7ce6) Thanks [@louistrue](https://github.com/louistrue)! - Fixed a wall tear introduced by the [#3977](https://github.com/LTplus-AG/ifc-lite/issues/3977) local-frame selector (0e8a42175): a rectangular cutter whose authored extrusion runs along the wall normal was handed that depth verbatim, so an antiparallel (-Z) opening flipped the rectangular cut's cap extension and left the host open (rvt01 `[#10191](https://github.com/LTplus-AG/ifc-lite/issues/10191)` went from 0 to 15 open edges in the watertightness census). Only cutters authored across the wall (vertical strips) keep their own axis now; wall-normal cutters use the established +Z fallback again. Also restored the `csg_capture` feature build, which had missed `Mesh.plane_tags` ([#4988](https://github.com/LTplus-AG/ifc-lite/issues/4988)).

- [#4962](https://github.com/LTplus-AG/ifc-lite/pull/4962) [`bab4e30`](https://github.com/LTplus-AG/ifc-lite/commit/bab4e30f438ac0bb585ea00a62a1a98a8221bede) Thanks [@louistrue](https://github.com/louistrue)! - Lowered the Rust `LARGE_COORD_THRESHOLD_METERS` gate (the single home every crate reads to decide whether a model needs an RTC re-base before its geometry is cast to f32) from 10 km to 1 km. A model whose coordinates sit in the 1-10 km band — a common survey-grid site layout — previously got no RTC shift and had its vertices quantized to a ~0.26-0.5 mm f32 lattice, visible as z-fighting speckle at flush joins ([#4934](https://github.com/LTplus-AG/ifc-lite/issues/4934)). Models already past 10 km are unaffected; models in the 1-10 km band get a new RTC anchor and, as a one-time consequence, a new `placementFrameKey` on first load after upgrading.
  
  The viewer's `apps/viewer/src/hooks/geometryCacheKey.ts` `GEOMETRY_OUTPUT_REVISION` was bumped alongside this (2, was 1) so a 1-10 km model already cached under the old gate is a cache miss and re-tessellates with the corrected pre-pass output on the next load, rather than serving the old un-rebased meshes indefinitely.

- [#5019](https://github.com/LTplus-AG/ifc-lite/pull/5019) [`24b2416`](https://github.com/LTplus-AG/ifc-lite/commit/24b24167e7213ed8f8c8d92211ec38c7221b9a11) Thanks [@louistrue](https://github.com/louistrue)! - Fixed opening cuts that could lose wall geometry after an intermediate boolean difference inherited union-specific plane consolidation tags. Difference and intersection output now use the established geometric plane derivation; precise kernel plane tags remain enabled for unions.

- [#5014](https://github.com/LTplus-AG/ifc-lite/pull/5014) [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f) Thanks [@louistrue](https://github.com/louistrue)! - Generate the Rust `IfcType` discriminant universe from IFC4X3, the IFC4 family including IFC4X1, and IFC2X3 so supported legacy entity keywords retain their exact IFC names. Keep schema-version-specific attribute metadata separate and preserve the existing geometry classification mappings.

- [#4996](https://github.com/LTplus-AG/ifc-lite/pull/4996) [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325) Thanks [@louistrue](https://github.com/louistrue)! - Generate crate-private IFC2X3 and IFC4 Rust registries alongside the canonical IFC4X3 registry. Exported entity attributes now use the source file's declared schema for positional names, while retaining metadata for transitional entities absent from the bundled EXPRESS inputs.

## 9.1.0

### Minor Changes

- [#4842](https://github.com/LTplus-AG/ifc-lite/pull/4842) [`12482c5`](https://github.com/LTplus-AG/ifc-lite/commit/12482c5f64c1298782508d536af65c4b30c342b2) Thanks [@louistrue](https://github.com/louistrue)! - Expose the mesh producer's exact RTC frame, persist it in cache format v20, and let grid, alignment, and symbolic overlay extraction use that frame instead of independently voting on coordinate shifting.

## 9.0.1

### Patch Changes

- [#4752](https://github.com/LTplus-AG/ifc-lite/pull/4752) [`0635737`](https://github.com/LTplus-AG/ifc-lite/commit/06357376a7badddf9359e0663999964948504e6e) Thanks [@louistrue](https://github.com/louistrue)! - The opening exit-cap's far-field suppression draws the 10 km large-coordinate line where the rest of the engine draws it (`coord_is_large`: strictly greater, any axis, absolute value) instead of comparing `>=` against the constant itself. A host whose farthest vertex sits at exactly 10 000 m is no longer treated as unrepresentable, so its clearance push is decided by the ray probe like any other host's. The watertightness census is byte-identical to `main` over all 112 swept models.

- [#4750](https://github.com/LTplus-AG/ifc-lite/pull/4750) [`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76) Thanks [@louistrue](https://github.com/louistrue)! - Fixed a STEP export to IFC2X3: it kept `$` in every slot IFC2X3 requires a value in other than `OwnerHistory`, which [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686) covered. IFC4 made attributes optional that IFC2X3 declares mandatory, so a valid IFC4 record legitimately carries `$` there: an IFC4 footing written `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCFOOTING('2O2Fr$t4X7Zf8NOew3FLOH',$,'F',$,$,$,$,$,$);` came out of an IFC2X3 export unchanged, with `$` in the mandatory `PredefinedType`, which a strict IFC2X3 reader rejects ([#4714](https://github.com/LTplus-AG/ifc-lite/issues/4714)).
  
  Each slot now gets a recorded policy, driven by a generated table (`scripts/generate-ifc2x3-required-slots.mjs`, from the EXPRESS-derived IFC2X3 schema registry) rather than a hand-kept list: an enum whose IFC2X3 declaration has a `NOTDEFINED` member takes `.NOTDEFINED.`, a BOOLEAN takes `.F.`, and everything else keeps `$` and is counted. Nothing is invented: no measure, label, identifier or entity reference is fabricated, and an enum without a `NOTDEFINED` member — `IfcBuildingStorey.CompositionType`, for one — keeps `$` rather than being guessed. The table also feeds the `IfcDoorType` -> `IfcDoorStyle` attribute remap, replacing the four-entry map each language kept by hand.
  
  The count reaches the caller through the channels [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686) added: `StepExportResult.stats.warnings` and `MergeExportResult.stats.warnings` in TypeScript, `MergedStats.warnings` and the new `StepStats.required_slots_unfilled` count in Rust.
  
  Also fixes the property sets the Rust `export_step` synthesizes from `property_mutations`. They are built after the emit loop and never went through the converter, so an IFC2X3 export with property mutations wrote `$` in their `OwnerHistory` even when the file had one to point them at. They now go through the same fill, including when the source is already IFC2X3 and no conversion runs.
  
  A record whose attribute count is not the one IFC2X3 declares is left untouched and not counted: its slots were never reconciled to that list, so writing into one could land on the wrong attribute.
  
  `convertStepLine` now applies these defaults on every conversion to IFC2X3, including the argument forms that pass no fill object. The fill object is still how a caller gets the `OwnerHistory` reuse and the counts; the slots the schema itself can settle no longer depend on passing one. A call whose source schema already IS IFC2X3 still returns the line untouched, in TypeScript: it converts nothing. The Rust `export_step` does cover that case for the records it synthesizes, as described above.
  
  This supersedes one sentence of 4.3.1's entry for [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686), which said of `convertStepLine` that "called without one it behaves as before". That was true when it shipped and is not any more: called without a fill, what it loses now is the `OwnerHistory` reuse and the counts, not the schema's own defaults.

- [#4778](https://github.com/LTplus-AG/ifc-lite/pull/4778) [`6fa3d14`](https://github.com/LTplus-AG/ifc-lite/commit/6fa3d1425a822c5dcc3f0e811b809791eea163da) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed `rust/processing`'s space/zone property resolver silently dropping an `IfcRelDefinesByProperties` relationship whose `RelatingPropertyDefinition` is a grouped `IfcPropertySetDefinitionSet` (schema-legal, written in STEP as `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#22](https://github.com/LTplus-AG/ifc-lite/issues/22))` rather than a single `#id`). `collect_rel_defines_by_properties_link` now reads that slot with `get_refs`, which accepts both a bare reference and a list, instead of `get_ref`, which only recognises a bare reference. This is the same root cause as issue [#4772](https://github.com/LTplus-AG/ifc-lite/issues/4772) / PR [#4773](https://github.com/LTplus-AG/ifc-lite/issues/4773) (`apps/server`'s `extract_relationship`) — an independent second site. Currently inert: `MeshData::properties` has no downstream reader (`rust/wasm-bindings/src/zero_copy/mesh.rs` drops it; the viewer reads properties from the TS parser worker), so this is preventive rather than user-facing today.

- [#4798](https://github.com/LTplus-AG/ifc-lite/pull/4798) [`be17583`](https://github.com/LTplus-AG/ifc-lite/commit/be175830fb938af4dde6c1f6990b1faa194c8771) Thanks [@louistrue](https://github.com/louistrue)! - The RTC (relative-to-centre) anchor is now sampled from one window: every geometry-bearing entity of the file, in file order, up to the sampler's 50-usable-sample cap. It used to be whatever job list the caller happened to hold, so a single model could be re-based to several different anchors: `buildPrePassOnce` sampled 25 simple + 25 complex jobs, the streaming pre-pass the first 50 it had buffered, the native pipeline its own (optionally priority-sorted) schedule, and the grid / alignment / symbolic overlays every geometry entity in file order. Measured on the fetched fixture corpus, the overlays and `buildPrePassOnce` disagreed by 2.1 m on `ara3d/ISSUE_098_R8_F1_MAB_AR_M3_XX_XXX_MO_7000.IFC`, 5.2 m on `various/rvt01.ifc` and 349 m on `issues/859_linear_placement_of_signal.ifc`, which is how far off the meshes those files' grid and alignment lines were drawn. Those three now agree exactly, on `buildPrePassOnce`, on the native pipeline and on the overlays.
  
  One case is unchanged and still open: the STREAMING pre-pass emits its frame mid-scan, before the file has been read, so it can only sample the part its index covers. On a model whose head does not represent the rest of the file it still picks a different anchor from the overlays, exactly as it did before. Closing that means handing the emitted frame to the overlay parse APIs rather than having them re-derive it, which is a change to the overlay wire contract; it is recorded on issue [#4611](https://github.com/LTplus-AG/ifc-lite/issues/4611).
  
  The anchor a given model resolves to can therefore change. It is still subtracted from the vertices and reported as `rtcOffset`, so world positions are unaffected; only the frame the vertices are expressed in moves.

## 9.0.0

### Major Changes

- [#4644](https://github.com/LTplus-AG/ifc-lite/pull/4644) [`d03e3ce`](https://github.com/LTplus-AG/ifc-lite/commit/d03e3ce4a01dffb60d8951a3ac13f17db37c3415) Thanks [@louistrue](https://github.com/louistrue)! - Three geometry results no longer look like success when they are not. `splitMeshByZones` returns `undefined` for a mesh that encloses no volume (no valid triangles, or a degenerate shell) instead of a split whose `sumErrorRel` is 0 and `remainderFailed` is false, and the viewer's zone export refuses that element rather than publishing it as split. `meshOutline2d` still returns `undefined` for a mesh with no footprint, but throws when the mesh has more than 50 000 projected triangles (the outline was not computed) or when `axis` is not 0, 1 or 2; the viewer already falls back to its TypeScript silhouette on a throw, so drawings are unchanged and the refusal is logged. Inside the engine, a batched opening cut now reports whether it cut or why it was rejected, instead of returning the uncut host for the router to compare against by triangle count and a 0.1 % volume test.
  
  **Migration:** check `splitMeshByZones`'s result for `undefined` before reading it (it is typed `ZoneSplitJs | undefined`) and treat that as "no split". Wrap `meshOutline2d` in `try`/`catch`: it now throws for a mesh over the 50 000-triangle budget and for an `axis` outside 0 to 2, where it used to return `undefined`.

- [#4650](https://github.com/LTplus-AG/ifc-lite/pull/4650) [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b) Thanks [@louistrue](https://github.com/louistrue)! - Remove `exportKmz`, which wrapped GLB bytes in a KMZ that Google Earth cannot load. Use `exportKmzFromMeshes`, which embeds the supported COLLADA model format.

- [#4642](https://github.com/LTplus-AG/ifc-lite/pull/4642) [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7) Thanks [@louistrue](https://github.com/louistrue)! - `setEntityIndex`, `finalizePrepassStyles` and `buildPrePassStreamingSharded` now throw when their parallel column arguments disagree in length, instead of trapping the worker instance (`panic=abort`) or silently doing nothing. A rejected `setEntityIndex` also drops the previous file's index, content caches and pipeline diagnostics before it throws, so a worker reused across loads no longer resolves the next file's references through the previous file's byte offsets. Calling `setEntityIndex` with empty columns now clears the index, and the next batch scans its bytes. The geometry worker no longer replays a rejected entity index when it re-initialises its IfcAPI.
  
  **Migration:** callers must be ready for `setEntityIndex`, `finalizePrepassStyles` and `buildPrePassStreamingSharded` to throw on columns of unequal length (`finalizePrepassStyles` needs exactly four colour floats per id). A caller that used `setEntityIndex` with empty columns as a no-op that kept the current index must stop doing so: it now clears the index.

### Minor Changes

- [#4737](https://github.com/LTplus-AG/ifc-lite/pull/4737) [`56cc096`](https://github.com/LTplus-AG/ifc-lite/commit/56cc09672219d33e094b81d419d360ca3ec6e26e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `IfcStructuralCurveMember` now renders. A structural analysis model's curve members carry their geometry as an `IfcTopologyRepresentation` typed `'Edge'` holding an `IfcEdge`, and both halves of that were unreachable: the representation filter selected only `IfcShapeRepresentation`s whose type named a body, and no processor was registered for `IfcEdge`. Every structural curve member therefore meshed to zero triangles and never reached the viewer at all. Each member's edge is now tessellated as a thin two-triangle ribbon between its `EdgeStart` and `EdgeEnd` vertex points, so an analysis model shows its members instead of loading empty.
  
  Scoped deliberately: only plain `IfcEdge` on an `IfcStructuralCurveMember` (including `IfcStructuralCurveMemberVarying`). `IfcOrientedEdge`, `IfcEdgeCurve`, `IfcStructuralSurfaceMember` and the `'Vertex'`-typed representations on `IfcStructuralPointConnection` are still unhandled and still mesh empty.

### Patch Changes

- [#4730](https://github.com/LTplus-AG/ifc-lite/pull/4730) [`b1a22d7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a22d721e4873883badbdb637630ea0ff88ea82) Thanks [@louistrue](https://github.com/louistrue)! - The batched opening cut's volume check now reads the host and the cut result about the host's one reference point. It used to read each about its own bounding-box centre, so on a host with an open crack, a batch whose cut moved the bounding box carried the crack's reading into the removed volume, and a correct batch could be rejected for the slower per-opening fallback.

- [#4639](https://github.com/LTplus-AG/ifc-lite/pull/4639) [`aef7203`](https://github.com/LTplus-AG/ifc-lite/commit/aef7203665f5374f2e867aa4bd43f26ef517c578) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcBooleanResult` whose `Operator` is `$` (or anything that is not an enum) is no longer executed as a DIFFERENCE. UNION and INTERSECTION are as legal there, so the host comes back un-cut and an `UnknownBooleanOperator` diagnostic is recorded. `IfcBooleanClippingResult`, where DIFFERENCE is the only legal operator, still clips. A boolean chain whose intermediate result meshes empty no longer ends early for UNION: `UNION(empty, B)` now renders `B`, and the emptied operand is recorded once.

- [#4724](https://github.com/LTplus-AG/ifc-lite/pull/4724) [`2343871`](https://github.com/LTplus-AG/ifc-lite/commit/2343871ceed4f42503e770c0a4e593e8827e9f91) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `detect_schema_version` (`rust/processing/src/processor/schema_detection.rs`) searching the file for `IFC4`/`IFC4X3` case-sensitively. ISO 10303-21 makes STEP keywords and identifiers case-insensitive, so `FILE_SCHEMA(('ifc4'))` is a legal header — and it was not merely undetected, it silently fell through to the `"IFC2X3"` fallback. That value passes schema validation with no warning and then gates behaviour downstream: the viewer's IFC4 authoring target check and appearance-panel gate both treat `"IFC2X3"` as "not IFC4", so a lowercase-header IFC4/IFC4X3 model was silently excluded from appearance authoring.
  
  The search now folds case via the shared `ifc_lite_core::parser::find_keyword`, the same rare-letter-anchored byte scan `find_ifcproject_keyword` uses ([#4498](https://github.com/LTplus-AG/ifc-lite/issues/4498)) — anchoring the "IFC4" needle on its rarest letter (`F`) rather than its leading `I`, since every IFC keyword and GUID in the file is dense in `I`. The raw-byte, anywhere-in-file predicate and the "IFC4X3 anywhere wins over IFC4" precedence ([#3987](https://github.com/LTplus-AG/ifc-lite/issues/3987)) are unchanged; this is not a header parser.
  
  Part of the case-sensitivity class tracked in [#4497](https://github.com/LTplus-AG/ifc-lite/issues/4497)/[#4498](https://github.com/LTplus-AG/ifc-lite/issues/4498); this instance is [#4661](https://github.com/LTplus-AG/ifc-lite/issues/4661).

- [#4744](https://github.com/LTplus-AG/ifc-lite/pull/4744) [`5f3a915`](https://github.com/LTplus-AG/ifc-lite/commit/5f3a915bc061d4155fb80a6f195b845f4a147a6b) Thanks [@louistrue](https://github.com/louistrue)! - Coplanar face consolidation after an opening cut no longer fills small real openings on large faces. It used to drop any hole or face region smaller than 1e-4 of its plane's total area, which on a 200 m² slab or wall face removed a 10 x 10 cm penetration. That size test now applies only to rings whose mean width is under the existing 2⁻¹² metre noise limit, so real openings are kept regardless of face size. The width comparison is converted from file units to metres, giving metre- and millimetre-authored IFC the same physical cutoff.

- [#4671](https://github.com/LTplus-AG/ifc-lite/pull/4671) [`8d6df23`](https://github.com/LTplus-AG/ifc-lite/commit/8d6df23e670fbdd771643631d8960db6af99c6da) Thanks [@louistrue](https://github.com/louistrue)! - The void router's "did this cut change the host" check now reads the host and the cut result about the host's one reference point. It used to read each about its own bounding-box centre, so on a host with an open crack, an end cut that kept the triangle count and moved the bounding box could shift the crack's reading by as much as the volume it removed, and a real cut was judged unchanged and thrown away for a fallback.

- [#4709](https://github.com/LTplus-AG/ifc-lite/pull/4709) [`d731f16`](https://github.com/LTplus-AG/ifc-lite/commit/d731f16988996bcba5f5ef01283cdf1c8ab041ba) Thanks [@louistrue](https://github.com/louistrue)! - An entity index installed with `setEntityIndex` whose byte span runs past the source content no longer aborts the worker instance. The raw-bytes and polyloop fast paths now treat such a span as a missing record, and a full decode of it reports an invalid byte span, as other out-of-range spans already did.

- [#4745](https://github.com/LTplus-AG/ifc-lite/pull/4745) [`b5920f3`](https://github.com/LTplus-AG/ifc-lite/commit/b5920f316c6dd27030f8b2390deb803a0b9deef8) Thanks [@louistrue](https://github.com/louistrue)! - The near-coplanar facet weld that runs before an opening cut now writes back only the vertices it welds; every other vertex keeps its input position. It used to rewrite every vertex of the host once anything welded, so two distinct corners within 0.1 mm of each other, on faces it never welded, were merged onto one position.

- [#4728](https://github.com/LTplus-AG/ifc-lite/pull/4728) [`74ba2f2`](https://github.com/LTplus-AG/ifc-lite/commit/74ba2f24e664b37b96e871620fbfdbab653042f3) Thanks [@louistrue](https://github.com/louistrue)! - `exportGlbFromMeshes` and `exportKmzFromMeshes` now refuse the same malformed index input, with the same `MALFORMED_MESH_INPUT` error ([#4684](https://github.com/LTplus-AG/ifc-lite/issues/4684)). A mesh whose index count is not a multiple of 3 used to come out of `exportGlbFromMeshes` as a TRIANGLES primitive with that count, which glTF 2.0 does not allow; `exportKmzFromMeshes` quietly trimmed the partial triangle. An index naming a vertex outside its mesh was already refused by `exportGlbFromMeshes`, but `exportKmzFromMeshes` dropped that triangle and reported success with the face missing. Both writers now check each mesh's index block through one predicate in the `ifc-lite-export` crate. The viewer always passes whole, in-range triangles, so only a caller bug sees the new error.

- [#4710](https://github.com/LTplus-AG/ifc-lite/pull/4710) [`c53b946`](https://github.com/LTplus-AG/ifc-lite/commit/c53b946b5411d613fb5316f48fd03949cf656f75) Thanks [@louistrue](https://github.com/louistrue)! - Every from-bytes GLB export in the `ifc-lite-export` Rust crate now refuses a model with nothing to render ([#4685](https://github.com/LTplus-AG/ifc-lite/issues/4685)). `try_export_glb_streaming_bounded` and `try_export_glb_streaming_bounded_with_index` returned a zero-mesh GLB as success on an empty visible set, although the `try_` prefix reads as fail-closed; that GLB is not valid glTF (`accessors`, `bufferViews`, `meshes` and `nodes` are empty arrays where the schema requires at least one item, and `buffers[0].byteLength` is 0). They now return `ExportError::NoRenderGeometry`, decided after the first pass so an empty model no longer pays for the second meshing pass.
  
  The fail-open from-bytes entry points are removed in favour of their `try_` twins: `export_glb` (use `try_export_glb`), `export_glb_with_stats` (use `try_export_glb_with_stats`), `export_glb_streaming_bounded` and `export_glb_streaming_bounded_with_index` (use the `try_` versions, which also return `ExportError::TooLarge` where these panicked). `export_glb_with_stats_with_index` is renamed `try_export_glb_with_stats_with_index` and returns a `Result`. This is a Rust API break that rides the pending crate major; the wasm `exportGlb` binding already called `try_export_glb` and behaves as before.

- [#4729](https://github.com/LTplus-AG/ifc-lite/pull/4729) [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP export to IFC2X3 keeping `$` in `OwnerHistory`, which IFC2X3 requires on every `IfcRoot` entity but IFC4 leaves optional. An IFC4 wall written `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'Wall',$,$,[#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#30](https://github.com/LTplus-AG/ifc-lite/issues/30),$,$);` came out of an IFC2X3 export as `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'Wall',$,$,[#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#30](https://github.com/LTplus-AG/ifc-lite/issues/30),$);`, which a strict IFC2X3 reader rejects ([#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686)).
  
  The downgrade now points a `$` OwnerHistory at the first `IfcOwnerHistory` the export writes. That covers every converted record, the `IFCPROXY` placeholder the converter writes for an entity with no IFC2X3 form, and overlay-created records in `StepExporter`. A record that names its own owner history keeps it. `MergedExporter` and the Rust `export_merged` use each model's own owner history, or one an earlier model wrote.
  
  No owner history is invented. When the export writes none (the file has none, or a filtered export does not reach it), the slot stays `$` and the export says so: `StepExportResult.stats.warnings` and `MergeExportResult.stats.warnings` in TypeScript, `MergedStats.warnings` and the new `StepStats.owner_history_unfilled` count in Rust. `convertStepLine` takes the fill as an optional fifth argument; called without one it behaves as before.

- [#4664](https://github.com/LTplus-AG/ifc-lite/pull/4664) [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix JSON-LD and STEP export silently exporting the whole model when an active isolation filter matches zero entities — the last two formats still carrying the null-vs-empty collapse that [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) removed for GLB and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) for OBJ.
  
  Measured on `hello-wall.ifc` before the fix: a zero-match `jsonld` export was byte-identical to a whole-model one (1491 bytes, 9 `@graph` nodes both ways), as was `step` (79580 bytes, 1045 entities both ways), while a real `IfcWall` filter narrowed correctly to 1 node / 46 entities. The two calls were in fact indistinguishable, because the signature could not express the difference.
  
  The `exportJsonld` / `exportStep` wasm bindings took a bare slice and mapped an empty one back to "no filter." Both bindings now use `Option<Vec<u32>>` (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), exposed as `Uint32Array | undefined` in `GeometryProcessor` and `IfcLiteBridge`. JSON-LD's stable Rust `JsonLdOptions::included: Vec<u32>` field keeps its existing shape and behavior for downstream callers; the additive `export_jsonld_with_filter` entry point carries the explicit optional filter used by wasm. An active-but-empty filter now yields an empty `@graph` and a header-only STEP file instead of the whole model. `ifc_lite_export::export_step_json` already took an `Option` and needed no change; only the binding above it did.
  
  Mirroring the same-PR follow-up [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) each needed: `ifc-lite export --format jsonld|step` (`packages/cli/src/commands/export-rust-formats.ts`) used to pass an explicit empty `Uint32Array` whenever no `--type`/`--storey`/`--where`/`--limit` filter was requested, which under the new convention would read as "isolation active, matches nothing" and fail-close every unfiltered export. Both branches now pass `undefined` when their filter is inactive. There is no MCP or viewer caller to update: the MCP server exposes no JSON-LD or STEP export tool, and the viewer's STEP path is the TypeScript `StepExporter`, not this binding.
  
  Also closes the guard asymmetry these two formats had with their siblings. `obj` and `gltf`/`glb` each carry a second, independent check on the produced artifact, so neutering the CLI's shared zero-match guard still leaves them failing closed; `jsonld` and `step` had that guard and nothing else. `@ifc-lite/export` gains `countJsonldNodes` and `countStepEntities` (`packages/export/src/zero-content.ts`) — both writers emit a valid, non-zero-byte document even when every entity is filtered out (JSON-LD keeps its `@context`, the STEP writer regenerates its ISO-10303-21 header), so a byte-length check cannot see an empty export and node/entity count is the content signal. The CLI's `jsonld` and `step` branches now `fatal()` when either comes back 0.
  
  That second check is reachable on its own, not only behind the zero-match guard: `ifc-lite export --format jsonld --type IfcProject` matches an entity but produces no `@graph` node, and used to write that empty document as a reported success.

- [#4674](https://github.com/LTplus-AG/ifc-lite/pull/4674) [`9f32c63`](https://github.com/LTplus-AG/ifc-lite/commit/9f32c63083c9341871adac1d645c533c7afcac87) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Generate `rooted_type::LEGACY_ROOTED_TYPES` (which entity names IFC4X3 dropped or renamed but that carry a GlobalId in IFC2X3/IFC4) instead of hand-keeping it.
  
  `rust/export/src/rooted_type.rs`'s own doc comment already said this 54-name list was "independently re-verified ... by walking each name's parent chain ... re-verify the same way (or regenerate from a diff of those three tables) rather than editing this list ad hoc." `scripts/generate-legacy-rooted-types.mjs` ([#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203)) now performs exactly that diff: it walks the same EXPRESS-derived `@ifc-lite/data` IFC2X3/IFC4 entity tables `scripts/generate-legacy-attribute-names.mjs` already reads, keeping a name whose parent chain reaches `IfcRoot` and that `rust/core/src/generated/schema.rs`'s `from_str` cannot resolve, and writes `rust/export/src/generated/legacy_rooted_types.rs`. The generated list is byte-identical to the hand-kept one it replaces (54 names, 0 conflicts between IFC2X3 and IFC4) — a pure provenance change, not a behavior change. `rooted_type::LEGACY_ROOTED_TYPES` keeps its path and shape (`&[&str]`), now re-exported from the generated module rather than defined inline; every existing caller (`is_rooted_type`, `rooted_type_parity.rs`'s cross-language fixture, `dump_rooted_type_sweep.rs`) is unaffected.
  
  This is one slice of [#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203) (generate the Rust type universe from EXPRESS, not by hand); `rust/core/src/legacy_entities.rs`'s base-type mapping and a per-schema-version `IfcType`/`from_str` are unchanged and not attempted here — see the PR description for what remains.

- [#4657](https://github.com/LTplus-AG/ifc-lite/pull/4657) [`eb1b2b1`](https://github.com/LTplus-AG/ifc-lite/commit/eb1b2b1704d0ad5c8a0ee546871e8a266eb53955) Thanks [@louistrue](https://github.com/louistrue)! - Preserve opening-union semantics in mixed planar and residual cuts by applying mandatory overlap corrections after residual cutting. Retry unsafe compositions with the full opening set on the original host.
  
  Skip residual work when mandatory correction support is disabled, and publish route diagnostics only for accepted compositions.

- [#4678](https://github.com/LTplus-AG/ifc-lite/pull/4678) [`4091265`](https://github.com/LTplus-AG/ifc-lite/commit/4091265e59279c87444d13f1d25537c00a430797) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A 3-operand union (`union_many`) no longer tears depending on which order the operands were supplied in. `promote_operands_mutually` welds operands in array order, so which operand a caller places first could decide whether a third operand ever reconciled with the other two; the committed [#3913](https://github.com/LTplus-AG/ifc-lite/issues/3913)/[#3916](https://github.com/LTplus-AG/ifc-lite/issues/3916) sweep measured 136 of 882 configurations torn, all caller-order-dependent, with a closed result always reachable under some other ordering of the same 3 operands. `union_many` now retries the other orderings of a 3-operand union only when the caller's own order comes back open (checked the same way a real caller's `consolidate_coplanar` output is checked), keeping the caller's order unchanged whenever it already closes. The sweep now measures 0 of 882 torn under every ordering. Unions of 2 or 4+ operands are unaffected.

- [#4722](https://github.com/LTplus-AG/ifc-lite/pull/4722) [`ec446fd`](https://github.com/LTplus-AG/ifc-lite/commit/ec446fd10b5e09724d88be75400119c1456afe6a) Thanks [@louistrue](https://github.com/louistrue)! - A nested boolean or `IfcCsgSolid` operand that meshes empty because an operand inside it has no mesher is now recorded once. The level above used to add an `EmptyOperand` diagnostic on top of the inner `UnsupportedOperand`, so boolean failure counts were inflated and the reason breakdown named the consequence next to the cause.

- [#4711](https://github.com/LTplus-AG/ifc-lite/pull/4711) [`5ae670d`](https://github.com/LTplus-AG/ifc-lite/commit/5ae670d9701623b98414aafbedc3e8606db9bfa3) Thanks [@louistrue](https://github.com/louistrue)! - The grid lines, alignment lines and symbolic overlays now choose their RTC offset with the same fallback ladder and frame selector as the browser meshes ([#4665](https://github.com/LTplus-AG/ifc-lite/issues/4665)). They used their own detector, which had no placement-bounds fallback, and the symbolic overlay tested the offset against 10 km a second time. A model whose elements give the sampler no placement to read, with a bbox corner past 10 km, had its meshes shifted by the bbox centre while `parseGridLines`, `parseAlignmentLines` and `parseSymbolicRepresentations` (and the server's `symbolic_data`) were not shifted, so they drew up to the full offset away from the meshes. Models the sampler can read are unchanged. On native, `symbolic_data` still does not remove the site translation and rotation that site-local meshes drop ([#4706](https://github.com/LTplus-AG/ifc-lite/issues/4706)).

- [#4668](https://github.com/LTplus-AG/ifc-lite/pull/4668) [`bbedaf6`](https://github.com/LTplus-AG/ifc-lite/commit/bbedaf629c635e102a3f65e2f7ba3feb77300d98) Thanks [@louistrue](https://github.com/louistrue)! - Validate analytic prism cuts with host-frame partition conservation and geometric contact bounds instead of treating open fragments as closed solids. Defer consolidated no-ops before refinement can turn them into a spurious cut. Check the final audited result against independent cutter and host volume bounds with local mesh quantization tolerance.

- [#4643](https://github.com/LTplus-AG/ifc-lite/pull/4643) [`a4e04e7`](https://github.com/LTplus-AG/ifc-lite/commit/a4e04e7868d6950e0139145319265788699d0afd) Thanks [@louistrue](https://github.com/louistrue)! - The browser pre-pass now chooses the RTC frame through the same selector as the server pipeline ([#4611](https://github.com/LTplus-AG/ifc-lite/issues/4611)). A model whose only coordinate evidence is the placement-bounds scan, with a bbox corner past 10 km and the bbox centre inside it, is now re-based by that centre in the browser (`needsShift` is true), as the server already did; before, the browser cast those coordinates straight to f32. The browser pre-pass reports `rtcOffset` as zero whenever `needsShift` is false, and `MeshCollection.hasRtcOffset()` now answers whether any offset was applied (it can be under 10 km) instead of whether the offset is past 10 km. Server output and the `mesh_coordinate_space` strings (`site_local`, `model_rtc`, `raw_ifc`) are unchanged.

- [#4632](https://github.com/LTplus-AG/ifc-lite/pull/4632) [`1f0f2ad`](https://github.com/LTplus-AG/ifc-lite/commit/1f0f2ad8fd3476cb705b0d32e00d07f874705088) Thanks [@louistrue](https://github.com/louistrue)! - The void router's before/after volume gates and the reported clash intersection volume no longer depend on where the model sits. Both used to sum about the world origin. On native, where positions are absolute, a site 9 km out could shift a host's reading by 2 % when it carried a 1 mm crack, and the clash volume by 2e-5 relative. Both now sum about the operand's bounding-box centre, and a before/after difference reads both meshes about the host's centre so an untouched crack cancels. The analytic prism cutter's partition check still sums about the host-local origin ([#4627](https://github.com/LTplus-AG/ifc-lite/issues/4627)).

- [#4739](https://github.com/LTplus-AG/ifc-lite/pull/4739) [`c3492d1`](https://github.com/LTplus-AG/ifc-lite/commit/c3492d188d9353778dcb62e491cc8b1987d93767) Thanks [@louistrue](https://github.com/louistrue)! - A single opening cut now takes "did it cut the host" from the geometry kernel, instead of the void router guessing from the triangle count and a 0.1 % volume change. A small real cut that kept the triangle count, such as a thin mitre at a wall end, was read as no cut and thrown away, and the wall rendered un-cut. A cutter that never reaches the host is handled as before.

- [#4670](https://github.com/LTplus-AG/ifc-lite/pull/4670) [`7f31b01`](https://github.com/LTplus-AG/ifc-lite/commit/7f31b014f917ac038a316867673528810d9ba46a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A model whose `IfcSite` placement carries a rotation no longer loses every instancing group. Repeated geometry — occurrences of one `IfcRepresentationMap`, the `IfcMappedItem` case — was shipped once per occurrence on any such model, because the pipeline dropped each mesh's instancing metadata rather than account for the site-frame rotation baked into its vertices. That rotation now travels to the collator as a basis: a new `collate_refs_in_basis` conjugates the relative transform it EMITS by that basis as well as the one it checks, so a consumer that reads the transform back places the occurrence in the frame its vertices are in. `collate_refs_verified_in` stays as it was — its basis still steers only the verification — so an existing Rust caller keeps the output it had. The glTF exporter and both Parquet routes pass the model's own baked frame; the browser shard path passes none and its bytes are unchanged. A translation-only site placement was already fixed in [#4176](https://github.com/LTplus-AG/ifc-lite/issues/4176) and is unaffected.

- [#4720](https://github.com/LTplus-AG/ifc-lite/pull/4720) [`9df0f93`](https://github.com/LTplus-AG/ifc-lite/commit/9df0f936e291c509c5914a8418535b1dae505517) Thanks [@louistrue](https://github.com/louistrue)! - A STEP comment (`/* ... */`) inside a coordinate or index list, or between attributes, is now skipped by the fast readers instead of read as data. A digit in a comment inside an `IfcCartesianPointList3D` no longer becomes an extra coordinate that shifts every vertex after it, a comma or apostrophe in a comment no longer shifts the attributes the quick spatial tree reads from `IfcRelAggregates` and the containment relationships, and a comment beside a `-0` in `IfcSite.RefLatitude` or `RefLongitude` no longer loses the southern or western sign.

- [#4642](https://github.com/LTplus-AG/ifc-lite/pull/4642) [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7) Thanks [@louistrue](https://github.com/louistrue)! - Reject mismatched entity-index, streaming-prepass, and style colour columns at the WebAssembly boundary, and clear stale output pointers when the native parser rejects or panics.

- [#4708](https://github.com/LTplus-AG/ifc-lite/pull/4708) [`478b5fb`](https://github.com/LTplus-AG/ifc-lite/commit/478b5fba37108dd0cf19cd2f71d71158e204f42f) Thanks [@louistrue](https://github.com/louistrue)! - A bare entity reference written where a list is expected now colours the 3D mesh. An `IfcStyledItem` whose `Styles` is `[#20](https://github.com/LTplus-AG/ifc-lite/issues/20)` instead of `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`, the same inside an IFC2X3 `IfcPresentationStyleAssignment`, and a bare `IfcSurfaceStyle.Styles` rendered in the default colour, while the 2D symbolic overlay already read a bare reference as a one-element list. Native processing and the browser WASM batch now share the single `DecodedEntity::get_refs` rule, including representation walks and the material chain's `IfcStyledRepresentation.Items`.

- [#4718](https://github.com/LTplus-AG/ifc-lite/pull/4718) [`6f5e74b`](https://github.com/LTplus-AG/ifc-lite/commit/6f5e74b028d4e8a2b94b05ead18163dd0c46ce9a) Thanks [@louistrue](https://github.com/louistrue)! - A typed value whose name a file writes in lowercase or CamelCase, such as `ifcreal(1.5)` or `IfcNormalisedRatioMeasure(0.2)`, now reads the same as the uppercase spelling. STEP keywords are case-insensitive, but the decoder kept the file's spelling and its consumers compared it against uppercase names. The JSON, JSON-LD and IFC5 exporters emitted `ifcreal(1.5)` as the string `"1.5"` with a `type` of `"ifcreal"` instead of the number 1.5 with `IFCREAL`, and page appearance refused to preserve a surface style rendering with a lowercase measure ("Unsupported rendering SELECT measure"). The decoder now folds the name to its EXPRESS spelling once, so every consumer, and every exported `type` field, sees `IFCREAL`. Files that already write uppercase keywords are unaffected.

## 8.0.1

### Patch Changes

- [#4641](https://github.com/LTplus-AG/ifc-lite/pull/4641) [`c5c462e`](https://github.com/LTplus-AG/ifc-lite/commit/c5c462ec54535acd818375f33ffe3ea61d5981fb) Thanks [@louistrue](https://github.com/louistrue)! - Mesh `IfcSweptDiskSolid` side walls facing outward (they faced into the tube while the caps faced out) and cut `InnerRadius` as a bore instead of meshing a hollow pipe as a solid rod. Also: the batched void cut keeps a welded cutter in its batch after the host has already been cut, the silent-no-op diagnostic counts rectangular openings the same way on every cut path, a layer part nested under a geometry-less assembly is skipped by the merge-layers toggle like a direct child, and a withheld clash pair reports the axis that actually failed the resolution check, so its thickness is always below the required band.

## 8.0.0

### Major Changes

- [#4547](https://github.com/LTplus-AG/ifc-lite/pull/4547) [`ad4672f`](https://github.com/LTplus-AG/ifc-lite/commit/ad4672fc9007f8ac86076f123a1e6020b04af7b6) Thanks [@louistrue](https://github.com/louistrue)! - PDF vector conversion (F8, [#4406](https://github.com/LTplus-AG/ifc-lite/issues/4406)) is now fidelity-gated. `IfcAPI.preparePdfVectorPage` returns a canonical `fidelity` report beside the convertible paths — omission kinds (text, images, clipping, transparency, patterns and shadings, dashes, round caps/joins, curved strokes, hairlines, hidden optional content, annotation appearances, unknown operators) with counts, page-space extents and visibility, plus `exact`, `rasterOnly` and a digest binding the verdict — replacing the previous `stateQualified`, `geometryReady`, `pendingGeometry` and `diagnostics` fields. `IfcAPI.planPdfFillAnnotation` takes `propertySetGlobalId`, `propertyRelationGlobalId` and `acceptedFidelitySha256`: an exact page plans directly, a page with visible omissions plans only when the request quotes the digest of the displayed report, a raster-only page refuses, and every created annotation carries an `IfcLite_PdfVectorConversion` property set recording the source PDF digest, page, CropBox, UserUnit, rotation, decoder, calibration, tolerance in metres and the accepted verdict. The decoder wire format adds typed `clip`, `text`, `image`, `shading`/pattern, `graphicsState`, form/group/annotation scope and marked-content operations.
  
  The viewer's PDF vectors representation shows the report before preparing geometry: exact pages continue, partial pages need the "Create a partial conversion" acknowledgement, and raster-only pages disable the action with a raster-reference message.
  
  **Migration:** callers must read `fidelity` instead of the removed `stateQualified`, `geometryReady`, `pendingGeometry` and `diagnostics` fields. Calls to `planPdfFillAnnotation` must also allocate and pass `propertySetGlobalId` and `propertyRelationGlobalId`, and pass the displayed report's digest as `acceptedFidelitySha256` when accepting a partial conversion.

- [#4539](https://github.com/LTplus-AG/ifc-lite/pull/4539) [`0d8c5da`](https://github.com/LTplus-AG/ifc-lite/commit/0d8c5dac6175255d12ce758fe69c177af849dd03) Thanks [@louistrue](https://github.com/louistrue)! - Refuse registered mesh transfer observations that lie behind the IFC face. `planMeshTransfer` requires an explicit `maxBehindMetres` (bounded by `maxDistanceMetres`) and reports `unknownBehindSamples`: a same-facing scan surface deeper than that limit behind the face, such as the far side of a thin wall or furniture beyond it, keeps the existing appearance instead of being painted through. Coplanar captures are tolerated within f64 rounding under a zero limit.
  
  **Migration:** every `planMeshTransfer` request must now set a finite `maxBehindMetres` in the inclusive range from `0` through `maxDistanceMetres`; `0` accepts only coplanar or in-front observations.

- [#4558](https://github.com/LTplus-AG/ifc-lite/pull/4558) [`6cc1b43`](https://github.com/LTplus-AG/ifc-lite/commit/6cc1b4362ed7ab2e909b81995bd7d4d99bc268d0) Thanks [@louistrue](https://github.com/louistrue)! - Registered scan transfer accepts RGB point clouds. `MeshTransferRequest.source` is a tagged union (`{kind:'mesh', …}` replaces `sourceMesh`; `sourceImage` is optional and mesh-only) and the new `planPointTransfer(content, requestJson, rgba, positions, colors, normals, stations)` takes up to 2,000,000 points as binary arguments. Each sample is a least-squares plane through the points around it, never the nearest colour; the plan records its orientation source (`source-normals`, `viewpoints` or `target-referenced`), refuses a payload that does not match it, keeps opposite thin-wall faces apart under every orientation source for captures outside the solid (target self-occlusion) and, without an orientation, attributes a capture inside the solid to its nearest face only (the behind bound is capped at half the item's thickness; a capture in front of the face is preferred over one inside it), counts `unknownSparseSamples`, and reports `budget.workUsed` against the fixed work budget. The prepared digest moves to v4 and binds the point bytes.
  
  **Migration:** mesh callers must replace the top-level `sourceMesh` field with `source: { kind: 'mesh', ...sourceMesh }` and keep the required `sourceImage` at the request's top level. Point-cloud callers use `source: { kind: 'points', ... }`, omit `sourceImage`, and pass the point payload through `planPointTransfer`.

### Minor Changes

- [#4545](https://github.com/LTplus-AG/ifc-lite/pull/4545) [`624bfa3`](https://github.com/LTplus-AG/ifc-lite/commit/624bfa3b7d1d636a6142af984613eb5bd79c09b4) Thanks [@louistrue](https://github.com/louistrue)! - Add reviewable face masks to opted-in evaluated occurrence appearance planning (`AppearanceRequest.faceMasks`). Every conversion now reports a `surfaceFingerprint` for its evaluated surface at its current placement (express ids excluded, so a renumbered export keeps a mask; a placement edit generally reports it stale); a mask bound to that fingerprint splits the authored Body into a textured `IfcTriangulatedFaceSet` and a retained face set that keeps the source style, under the same wrapper. A mask whose surface changed is an explicit `Face selection is stale` exclusion, never a silent reuse of triangle ordinals. The evaluated policy also accepts any uniquely owned Body whose representation type permits tessellation (SweptSolid, Brep, CSG, Clipping and similar), including a solid Body a type's representation map references, instead of mapped occurrences only.

- [#4595](https://github.com/LTplus-AG/ifc-lite/pull/4595) [`4eef3be`](https://github.com/LTplus-AG/ifc-lite/commit/4eef3be61bcc6fea16fb1a4376a7d7340ab5dc69) Thanks [@louistrue](https://github.com/louistrue)! - Convert qualified positive-pattern dashed PDF strokes on closed straight subpaths into styled IFC annotation fill geometry. The closing edge continues the dash cycle, with capped closure seams for PDF 1.0–1.7 and joined first/last on-dash pieces for PDF 2.0. Unknown versions and PDF 1.x single-dash full loops remain explicit omissions. Explicit close-path and close-and-stroke operators share the behavior, including paths that mix open and closed subpaths.

- [#4581](https://github.com/LTplus-AG/ifc-lite/pull/4581) [`94074df`](https://github.com/LTplus-AG/ifc-lite/commit/94074df5c7e53557e45dd838ce22990c19544df8) Thanks [@louistrue](https://github.com/louistrue)! - Convert qualified positive-pattern dashed PDF strokes on open straight subpaths into styled IFC annotation fill geometry. Dash phase, odd-pattern repetition, per-subpath reset, vertex joins, caps and complete affine calibration are preserved; closed, curved and zero-containing dash forms remain explicit fidelity-report omissions. Combined fill and dashed-stroke paints still refuse atomically when multiple dash-run boundaries create crossings outside the current fill-region qualifier.

- [#4563](https://github.com/LTplus-AG/ifc-lite/pull/4563) [`6295f8b`](https://github.com/LTplus-AG/ifc-lite/commit/6295f8b58ee5f85be27470463e4f333f5aa11b35) Thanks [@louistrue](https://github.com/louistrue)! - Convert solid straight PDF strokes with round caps or round joins into bounded polygonal `IfcAnnotation` contours. Arc subdivision is measured after the complete PDF-to-model affine transform, so the requested metric tolerance also covers nonuniform scale, reflection and shear; unsupported dashes, hairlines and curved centrelines retain their fidelity-report omissions.

- [#4609](https://github.com/LTplus-AG/ifc-lite/pull/4609) [`f7ea57f`](https://github.com/LTplus-AG/ifc-lite/commit/f7ea57f0555ca77695e28e41cfcfb0e9e7e3a2bb) Thanks [@louistrue](https://github.com/louistrue)! - Accept registered PDF subregions only when complete painted geometry stays within the selected boundary, and qualify separated collinear vector segments used by real architectural floor plans.

### Patch Changes

- [#4606](https://github.com/LTplus-AG/ifc-lite/pull/4606) [`0bd9521`](https://github.com/LTplus-AG/ifc-lite/commit/0bd9521554b616c101ab61425d6dc46beb3e904d) Thanks [@louistrue](https://github.com/louistrue)! - Make evaluated-surface face-mask fingerprints placement-invariant and identical between native and WebAssembly appearance planners. Pure object translations now retain a reviewed face selection, while geometry and topology edits continue to report it stale.

- [#4605](https://github.com/LTplus-AG/ifc-lite/pull/4605) [`7562e5b`](https://github.com/LTplus-AG/ifc-lite/commit/7562e5b3f62ec57ca49cd412e35489bbf9e2ee6e) Thanks [@louistrue](https://github.com/louistrue)! - Boolean operands now dispatch from the same built-in processor table the geometry router uses, so every representation item the engine can mesh is also a valid `IfcBooleanResult` / `IfcBooleanClippingResult` operand ([#4560](https://github.com/LTplus-AG/ifc-lite/issues/4560)). The boolean path previously kept its own six-type list; a cutter of any other type — `IfcPolygonalFaceSet` first of all, which Bonsai/IfcOpenShell emits for a wall clipped by a roof, but also tapered, surface-curve and sectioned sweeps, advanced breps, spheres and TINs — meshed empty, and the host rendered un-cut (the wall ran up to the ridge) with only an `UnsupportedOperand` diagnostic. Unregistered types still resolve to an empty operand and record `UnsupportedOperand`.

- [#4612](https://github.com/LTplus-AG/ifc-lite/pull/4612) [`9a7710c`](https://github.com/LTplus-AG/ifc-lite/commit/9a7710c9c66e2285aeb215aec5600dfbce1b070e) Thanks [@louistrue](https://github.com/louistrue)! - Restore stable mixed-opening geometry when multiple planar footprints are followed by residual 3D cuts. Public and pure 2D subtraction retain correct union semantics; only mixed residual composition temporarily uses its prior parity behavior because the unioned intermediate could turn an established small seam into hundreds of open edges.

- [#4589](https://github.com/LTplus-AG/ifc-lite/pull/4589) [`535055e`](https://github.com/LTplus-AG/ifc-lite/commit/535055ed47af49a22bc04788a1ff7e5755a54933) Thanks [@louistrue](https://github.com/louistrue)! - `exportKmzFromMeshes` now throws (`NO_RENDER_GEOMETRY`) when no triangle survives, instead of returning a small archive around a COLLADA document the 1.4.1 schema rejects, and throws `MALFORMED_MESH_INPUT` when a declared vertex or index count runs past its buffer, where it previously shipped the archive with every later mesh missing. `exportGlbFromMeshes` now refuses an index whose value is at or past its own mesh's vertex count (`MALFORMED_MESH_INPUT`), where it previously wrote the out-of-range value into the GLB and reported success.

- [#4616](https://github.com/LTplus-AG/ifc-lite/pull/4616) [`a3aaaf0`](https://github.com/LTplus-AG/ifc-lite/commit/a3aaaf0832b0924237841075f37e76391ef200a2) Thanks [@louistrue](https://github.com/louistrue)! - Keep PDF omission extents in the documented path-coordinate frame while using conservative painted-stroke bounds for crop safety.

## 7.0.0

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

- [#4498](https://github.com/LTplus-AG/ifc-lite/pull/4498) [`6fe4fc8`](https://github.com/LTplus-AG/ifc-lite/commit/6fe4fc8ddac8cbc18f3556fa7bfa778bf6115928) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EntityDecoder::length_unit_scale`/`plane_angle_to_radians` (`rust/core/src/decoder.rs`) and their `find_ifcproject_id_inner` fallback (`rust/processing/src/prepass.rs`) comparing the scanned `IFCPROJECT` keyword case-sensitively. A file whose keywords are lowercase or CamelCase (STEP keyword case is not significant) silently defaulted the length-unit scale to `1.0` instead of the declared value — a 1000x error on a millimetre model feeding curve tessellation, appearance/texture mapping, and unit conversion.
  
  `georeferencing_candidate_type` (`rust/processing/src/georeferencing.rs`) had the same defect: it classified `IfcMapConversion`, `IfcProjectedCRS`, `IfcPropertySet` and `IfcSite` candidates with a case-sensitive `match`, so a lowercase- or CamelCase-keyword file reported no georeferencing at all despite carrying complete `IfcMapConversion` data. It is the gate for both the standalone extractor and the native geometry scan, so both paths were affected.
  
  `find_ifcproject_id` also stopped on the first `#<id>=IFCPROJECT(` it could backtrack to, including one written inside a STEP string literal, and returned that id — which then fails the resolver's own `IFCPROJECT` type check and restores the same silent 1.0 default. It now requires the `#` to actually start a record (preceded, across trivia, by `;` or the start of input). Matching the keyword case-insensitively widened this pre-existing hazard from uppercase decoys to ordinary lowercase prose in a description or comment, so it is fixed here.
  
  The same scan now prefilters on the keyword's `J` rather than its leading `I`: every IFC keyword starts with `I` and GUIDs are dense in `I`/`i`, so the lead-byte scan hit on nearly every record. On a 20 MB project-less file this measured 7.6-13.1 ms against 0.33-0.36 ms for the `J` prefilter (and 0.8-1.0 ms for the case-sensitive `memmem` it replaced).
  
  This is one part of a broader case-sensitivity class tracked in issue [#4497](https://github.com/LTplus-AG/ifc-lite/issues/4497); the remaining sites are enumerated in the PR.

- [#4495](https://github.com/LTplus-AG/ifc-lite/pull/4495) [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop silently dropping a legacy (IFC2X3/IFC4, removed-by-IFC4X3) entity's own attributes from the Rust attribute exporter.
  
  `rust/export/src/model_props.rs`'s `render_attributes` read `entity.ifc_type.attribute_names()`, and `entity.ifc_type` is decoded via a bare `IfcType::from_str` in the tokenizer — `Unknown` for any legacy entity, whose `attribute_names()` is `&[]`. So a legacy product or type product (`IFCDOORSTYLE`, `IFCPROXY`, `IFCSLABSTANDARDCASE`, …) already got a correctly-typed, correctly-meshed row — `model.rs` resolves the row's DISPLAY type legacy-aware — but every own-class attribute on that row (`IfcDoorType.OperationType`, `IfcBuildingElementProxy`'s attributes, …) silently vanished from the attribute export, for all 26 names `legacy_entities.rs` already resolves.
  
  The fix is not "use the resolved base type's attribute names" — that is unsafe. `IFCDOORSTYLE` (IFC2X3/IFC4) ends `…, OperationType, ConstructionType, ParameterTakesPrecedence, Sizeable`; its resolved base type `IfcDoorType` (IFC4X3) ends `…, PredefinedType, OperationType, ParameterTakesPrecedence, UserDefinedOperationType` — same length, different names from index 8 on, so borrowing the base type's names would rename `Sizeable`'s value to `UserDefinedOperationType` instead of merely dropping it.
  
  `scripts/generate-legacy-attribute-names.mjs` ([#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203)) generates `rust/core/src/generated/legacy_attribute_names.rs`: each legacy entity's OWN positional attribute names, read from the same EXPRESS-derived tables the TypeScript side already generates (`packages/data/src/ifc-schema/generated/entities-ifc2x3.ts`, `entities-ifc4.ts`) — not a new EXPRESS parser, and not an approximation. `render_attributes` now consults this table first and falls back to the modern enum's `attribute_names()` unchanged for every name the generated schema already resolves, so an ordinary IFC4X3 class's export is untouched.
  
  This addresses one half of [#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203) (generating attribute data per schema version for the classes IFC4X3's `from_str` cannot resolve). It does not change `IfcType::from_str` itself, which still returns `Unknown(u32)` for these names — only the attribute-export path now has a version-correct answer. `legacy_entities.rs` and `rooted_type.rs`'s `LEGACY_ROOTED_TYPES` are unchanged and not attempted for deletion in this PR.
  
  Fix a case-sensitivity gap review caught in the lookup this change added. `legacy_attribute_names` matched the STEP keyword exactly, while `legacy_aware_ifc_type` (used to resolve the row's DISPLAY type) normalises case first — so a lowercase-typed legacy entity (`ifcproxy`) resolved the same display type as its uppercase form but MISSED the exact-match lookup, falling through to the resolved base type's `attribute_names()` instead. That silently relabelled the row's own attribute values under the base type's names (`IfcBuildingElementProxy`'s `Tag`/`PredefinedType` instead of `IfcProxy`'s own `ProxyType`/`Tag`) rather than merely dropping them — worse than the pre-fix empty-list behaviour this same change set out to fix. `legacy_attribute_names` now reuses the same `normalise_uppercase` helper `legacy_aware_ifc_type` already uses, so the two legacy lookups cannot diverge on case handling again.

## 6.5.0

### Minor Changes

- [#4463](https://github.com/LTplus-AG/ifc-lite/pull/4463) [`069020f`](https://github.com/LTplus-AG/ifc-lite/commit/069020f0ef51e8908c6fe86e6c3da011418d42d8) Thanks [@louistrue](https://github.com/louistrue)! - Carry qualified direct representation-item provenance on symbolic fills. The viewer uses matching mesh owner and item identities through the canonical federation mapping to omit duplicate 3D fill overlays while retaining the original 2D drawing primitives.

- [#4384](https://github.com/LTplus-AG/ifc-lite/pull/4384) [`934d4e8`](https://github.com/LTplus-AG/ifc-lite/commit/934d4e819a0399b8f0b7d99b9c056e595e55cca5) Thanks [@louistrue](https://github.com/louistrue)! - Add canonical captured textured mesh planning for IFC4 and IFC4X3, preserving UV seams and image ownership in a bounded IfcBuildingElementProxy creation plan.

- [#4419](https://github.com/LTplus-AG/ifc-lite/pull/4419) [`e844910`](https://github.com/LTplus-AG/ifc-lite/commit/e844910ce1b09db412687aa1a864649b8d77e4f6) Thanks [@louistrue](https://github.com/louistrue)! - Include the bounded canonical source mesh and RTC frame in opted-in occurrence appearance plans so renderer integrations can materialize individual instances without inferring IFC geometry from rounded GPU transforms.

- [#4410](https://github.com/LTplus-AG/ifc-lite/pull/4410) [`cd0e214`](https://github.com/LTplus-AG/ifc-lite/commit/cd0e214cccbf81787a0b9c07735982cb101bad62) Thanks [@louistrue](https://github.com/louistrue)! - Add an explicit evaluated-occurrence policy to native image and PDF appearance planning for supported, uniquely owned mapped bodies. Preserve product identity and shared type graphs, and return conversion provenance in the same atomic appearance plan.

- [#4456](https://github.com/LTplus-AG/ifc-lite/pull/4456) [`d4648ad`](https://github.com/LTplus-AG/ifc-lite/commit/d4648adb76466633733236087e527ff3e3780d81) Thanks [@louistrue](https://github.com/louistrue)! - Allow explicitly opted-in occurrence appearance conversion to preserve evaluated opening cuts, with bounded original opening geometry in the native plan. Add reversible companion presence transitions to renderer appearance transactions so preview, cancellation and history restore exact original geometry.

- [#4302](https://github.com/LTplus-AG/ifc-lite/pull/4302) [`35fa016`](https://github.com/LTplus-AG/ifc-lite/commit/35fa016128b1c660ff822e6638d3274da68ebe09) Thanks [@louistrue](https://github.com/louistrue)! - Add measured native-source plane calibration that preserves IFC-world scale across raster crop, rotation and DPI changes.

- [#4279](https://github.com/LTplus-AG/ifc-lite/pull/4279) [`c80a6cc`](https://github.com/LTplus-AG/ifc-lite/commit/c80a6cc2450252293761bf00174703e2bfd2483f) Thanks [@louistrue](https://github.com/louistrue)! - Expose the shared appearance planner as IfcAPI.planAppearance with bounded JSON output. Browser consumers can prepare image/UV edits in a cancellable worker while preserving the live IFC source buffer.

- [#4452](https://github.com/LTplus-AG/ifc-lite/pull/4452) [`994cf95`](https://github.com/LTplus-AG/ifc-lite/commit/994cf950ab7a09613460f68f9ad16196b0bb64e1) Thanks [@louistrue](https://github.com/louistrue)! - Support bounded qualified quadratic/cubic curved fills in PDF annotation plans. Calibrated subdivision preserves declared metric precision, while unresolved curved intersections, control-hull overlaps, contacts and exhausted budgets refuse the entire page.

- [#4449](https://github.com/LTplus-AG/ifc-lite/pull/4449) [`a1d41d8`](https://github.com/LTplus-AG/ifc-lite/commit/a1d41d8187e564606d556e46c9a96a8022797234) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded native planning for complete opaque straight-edge PDF fill pages as colored IFC annotations, including holes, CropBox clipping and paint order. Unsupported painted content and uncertain quantized topology refuse the whole plan.

- [#4457](https://github.com/LTplus-AG/ifc-lite/pull/4457) [`68a6af8`](https://github.com/LTplus-AG/ifc-lite/commit/68a6af8c58f27895327ca0cf2b218ea15bd14050) Thanks [@louistrue](https://github.com/louistrue)! - Create qualified solid straight PDF strokes as styled IFC annotation fill geometry through the existing PDF annotation planner. Supports butt/square caps, bevel/miter joins and miter limits under affine calibration; unsupported or collapsed stroke geometry refuses the entire page.

- [#4438](https://github.com/LTplus-AG/ifc-lite/pull/4438) [`f55a14e`](https://github.com/LTplus-AG/ifc-lite/commit/f55a14ec02d5a08e22bbd06dd960edc057aa9877) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded PDF vector graphics-state preparation with source/operator provenance and explicit unsupported-content diagnostics. This preparation API does not create IFC entities or claim geometry conversion fidelity.

- [#4416](https://github.com/LTplus-AG/ifc-lite/pull/4416) [`d39d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/d39d9a499a3fbc81650bfab7562b6d89df4a53f8) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded registered textured-mesh appearance planning with explicit coverage,
  frozen source/target bindings, nearest-surface refusal and preserved unknown albedo.
  Reuse the page atlas and canonical IFC material/geometry planning path.

- [#4405](https://github.com/LTplus-AG/ifc-lite/pull/4405) [`52532e0`](https://github.com/LTplus-AG/ifc-lite/commit/52532e01ed9513cd49144f935fd282c19158339d) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded proper-rigid scan correspondence registration through `IfcAPI.registerScanCorrespondences`, with explicit asset/frame identities, fit-only solving, disjoint held-out observations, and separate residual reports. This computes a transform; it does not align a loaded model or certify scan accuracy.

- [#4272](https://github.com/LTplus-AG/ifc-lite/pull/4272) [`d4e7b99`](https://github.com/LTplus-AG/ifc-lite/commit/d4e7b99baa4349f1ae096fc2f194e46a8049ccb9) Thanks [@louistrue](https://github.com/louistrue)! - Add shared Rust appearance planning for direct IFC4/IFC4X3 triangulated surfaces. Existing UV, planar and box mappings produce atomic host-edit plans and canonical triangle-corner preview coordinates without changing the source model.

- [#4331](https://github.com/LTplus-AG/ifc-lite/pull/4331) [`227a93c`](https://github.com/LTplus-AG/ifc-lite/commit/227a93cd166376b76c9feaa74e7f7fad27f5c941) Thanks [@louistrue](https://github.com/louistrue)! - Add a bounded effective IFC appearance catalog for canonical product classes and type memberships, with shared worker cancellation and source-revision validation.

- [#4354](https://github.com/LTplus-AG/ifc-lite/pull/4354) [`379852a`](https://github.com/LTplus-AG/ifc-lite/commit/379852a658bae039f312dcb8547629703891d2f9) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded finite-page appearance compositing with per-item PNG atlases that preserve original albedo outside calibrated page bounds.

- [#4362](https://github.com/LTplus-AG/ifc-lite/pull/4362) [`6138db1`](https://github.com/LTplus-AG/ifc-lite/commit/6138db1220bd148f8226c922255441a2047d2c6b) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded native creation plans for calibrated textured IfcAnnotation planes with canonical geometry and explicit spatial containment.

### Patch Changes

- [#4432](https://github.com/LTplus-AG/ifc-lite/pull/4432) [`c5e583e`](https://github.com/LTplus-AG/ifc-lite/commit/c5e583e3c25349753dc415184359eba08db9c8ae) Thanks [@louistrue](https://github.com/louistrue)! - Render supported polygonal IfcAnnotation fill areas through canonical geometry processing, preserving holes, placement, model units and solid fill colours while keeping auxiliary building-type footprints absent.

- [#4442](https://github.com/LTplus-AG/ifc-lite/pull/4442) [`8ccd02d`](https://github.com/LTplus-AG/ifc-lite/commit/8ccd02dfa431b9194d7936b8966b5aabf4c34694) Thanks [@louistrue](https://github.com/louistrue)! - Refuse annotation/captured-object names and appearance image paths that the mutation STEP writer would reinterpret as structural tokens. Share the same guard with preserved page material names; ordinary names remain unchanged.

- [#4387](https://github.com/LTplus-AG/ifc-lite/pull/4387) [`e776543`](https://github.com/LTplus-AG/ifc-lite/commit/e77654353eba7281429a2dbe7c7d973b3bbf0d9f) Thanks [@louistrue](https://github.com/louistrue)! - Preserve supplied captured-image repeatS/repeatT sampler flags in authored IFC and canonical meshes.

- [#4413](https://github.com/LTplus-AG/ifc-lite/pull/4413) [`32429a1`](https://github.com/LTplus-AG/ifc-lite/commit/32429a1e460fc4efee4c334037ac49a8738a5e0f) Thanks [@louistrue](https://github.com/louistrue)! - Emit evaluated occurrence appearance creations in contiguous allocator order, including when a private conversion is excluded. Rebind generated IFC references and page image provenance together so atomic host application can accept the composite plan.

- [#4464](https://github.com/LTplus-AG/ifc-lite/pull/4464) [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366) Thanks [@louistrue](https://github.com/louistrue)! - Fix the fast STEP entity scan swallowing the next record when one is missing its own `;`. `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2)=IFCB(2)` with no terminator used to run on to the *next* record's `;`, so `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCA(1);\n#2=IFCB(2)\n#3=IFCC(3);\n#4=IFCD(4);` yielded `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`, `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2)` (with a byte span covering all of `[#3](https://github.com/LTplus-AG/ifc-lite/issues/3)`), and `[#4](https://github.com/LTplus-AG/ifc-lite/issues/4)`, with `[#3](https://github.com/LTplus-AG/ifc-lite/issues/3)` gone and `malformedRecordCount` still `0`. The same shape with a truncated last record absorbed the file's `ENDSEC;` footer into that record and still reported success.
  
  The scan is now bounded to the record's own body by two ISO 10303-21 grammar rules: the last significant byte before the terminator must be the `)` closing the parameter list, and no `=` may appear before it outside a string or comment (`=` occurs only in `entity_instance_name '=' record`). A record that fails either rule is dropped and reported, and the scan resumes at the `)` closing its own parameter list, so one bad record costs one record. Stopping instead would have cost far more: a shard whose scanner stops hands back no handoff, and the stitch then discards every later shard, turning one missing `;` into the loss of the whole tail of the model on the sharded viewer path (measured: 40 records in, 19 out). An unterminated string or comment still has nothing to resume from, so that case stops exactly as before.
  
  Applied to all three hand-duplicated copies of the scan: `tokenizer.ts`, the Web Worker's `scan-worker-source.ts`, and the Rust `EntityScanner` behind the wasm path, which is why `@ifc-lite/wasm` is bumped alongside the parser.
  
  A record with no closing `)` at all is dropped the same way rather than ending the scan: its literals and comments all closed, so the bytes after it are still readable and the scan re-hunts from past its `#`. Only a literal or comment that never closes leaves nothing to resume from, and that still stops the scan as before.

- [#4178](https://github.com/LTplus-AG/ifc-lite/pull/4178) [`be64c7c`](https://github.com/LTplus-AG/ifc-lite/commit/be64c7c3e0a8895869c459a798c2d1163f23c1b9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an opening void's CSG-complexity classification (issue [#635](https://github.com/LTplus-AG/ifc-lite/issues/635)'s high-vertex AABB fallback) reading raw mesh vertex count instead of triangle count. The raw position-buffer length also counts per-`IfcFace` vertex duplication the faceted-brep mesher emits, and welding merges duplicate vertex slots without changing triangle count, so the same cutter geometry could land on either side of the classification threshold depending purely on how redundantly its vertices happened to be stored. Triangle count is invariant to that, so an opening now classifies the same way regardless of authoring or weld state.

- [#4190](https://github.com/LTplus-AG/ifc-lite/pull/4190) [`37f44ac`](https://github.com/LTplus-AG/ifc-lite/commit/37f44ac632f54322b89c7813723cad7e8e2b1ba5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix five gaps where a malformed STEP REAL (e.g. `1.E400`, which parses to `f32::INFINITY`) could survive as non-finite coordinates into the symbolic 2D extraction paths used for drawing/section views, rather than being dropped as unrenderable: `IfcAnnotationFillArea` boundary-ring extraction (`fill.rs`), `IfcGridAxis` endpoint sampling (`grid.rs`, drops the whole axis rather than a single point), `IfcTextLiteral` placement (`text.rs`, drops the whole text item), a circle push after ambient-placement transform (`push_circle` in `output_cap.rs`, which re-checks finiteness post-transform even though `items.rs` already validates the local center) and an `IfcTrimmedCurve` near-collinear-chord fallback (`trimmed_curve.rs`, guarded the same way its sibling arc-tessellation branch already was). All five now route through the same finite-or-drop convention as the already-guarded `items.rs` polyline/curve paths, so a malformed file can no longer push `Infinity`/`NaN` through the WASM boundary into `Drawing2DState`.

- [#4460](https://github.com/LTplus-AG/ifc-lite/pull/4460) [`5268ba3`](https://github.com/LTplus-AG/ifc-lite/commit/5268ba33f60577d0707ac5dcfdf3ab45a16e9bd0) Thanks [@louistrue](https://github.com/louistrue)! - Preserve one integer lattice across PDF vector fill/stroke composition so correctly registered paint touching the page CropBox does not spuriously fail after intermediate floating-point roundtrips. Original endpoint/topology qualification and stage budgets remain enforced.

- [#4443](https://github.com/LTplus-AG/ifc-lite/pull/4443) [`2ab5f15`](https://github.com/LTplus-AG/ifc-lite/commit/2ab5f15a60f22cb1ed8f066ff2f41b37e4f76698) Thanks [@louistrue](https://github.com/louistrue)! - Preserve host image textures and UV coordinates when retained openings have only non-subtractive Reference representations. Mixed Body/Reference openings continue through canonical subtraction.

- [#4436](https://github.com/LTplus-AG/ifc-lite/pull/4436) [`6ff9efa`](https://github.com/LTplus-AG/ifc-lite/commit/6ff9efaf184d466639516c2728024aa23a2f6b33) Thanks [@louistrue](https://github.com/louistrue)! - Honor non-subtractive IFC opening Reference representations. Already-cut hosts retain their geometry, and openings containing both Body and Reference representations subtract only their Body shapes.

- [#4423](https://github.com/LTplus-AG/ifc-lite/pull/4423) [`8f8b017`](https://github.com/LTplus-AG/ifc-lite/commit/8f8b0179be76fea8cb7f21b34bb6408084e410af) Thanks [@louistrue](https://github.com/louistrue)! - Require observed interior raster texels before a scan appearance transfer can be applied. Report centroid observations separately so sparse centroid-only coverage cannot produce an applicable atlas containing only the old appearance.

- [#4414](https://github.com/LTplus-AG/ifc-lite/pull/4414) [`a88027b`](https://github.com/LTplus-AG/ifc-lite/commit/a88027b9ae642da850a3515d8eef83d750b655b3) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical appearance atlas preparation internally across surface samplers.
  Existing finite-page API, metadata and encoded image output remain unchanged.

- [#4448](https://github.com/LTplus-AG/ifc-lite/pull/4448) [`8198c44`](https://github.com/LTplus-AG/ifc-lite/commit/8198c44e0297657f7775a3ee6bd10855bd23c132) Thanks [@louistrue](https://github.com/louistrue)! - Extract native product-authoring metadata, source context and placement preparation from the shared textured creator so additional geometry representations can reuse it. Existing creator APIs and output behavior remain unchanged.

- [#4176](https://github.com/LTplus-AG/ifc-lite/pull/4176) [`7934571`](https://github.com/LTplus-AG/ifc-lite/commit/7934571755febaae5287cc4a876bcf2c8b8b2463) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a `site_local`-tier model (an `IfcSite` placement with a non-identity translation, the common case for a model imported with a georeferenced offset) discarding instancing metadata for every mesh even when the site placement carries no rotation. `produce_element_meshes` used to drop `MeshData.instance`/`local_bounds`/`local_to_world` whenever a site-local rotation matrix was present at all; a translation-only site placement never rotates positions (`convert_mesh_to_site_local` already no-ops on an identity rotation block), so the captured transform was never invalidated and the metadata is now kept. A rotated site placement still drops it — extending instancing to that case needs the renderer to instance in the site frame too and is tracked separately ([#4118](https://github.com/LTplus-AG/ifc-lite/issues/4118)).

- [#4455](https://github.com/LTplus-AG/ifc-lite/pull/4455) [`ae85338`](https://github.com/LTplus-AG/ifc-lite/commit/ae8533851faa4fe9508d36cfb1a2ca99c240ec7b) Thanks [@louistrue](https://github.com/louistrue)! - Allow larger registered mesh appearance transfers using bounded nearest-first queries and chart-local texture padding. Preserve unknown target appearance and explicit memory refusals while increasing the aggregate transfer work allowance.

## 6.4.0

### Minor Changes

- [#4004](https://github.com/LTplus-AG/ifc-lite/pull/4004) [`58504e7`](https://github.com/LTplus-AG/ifc-lite/commit/58504e7ad1cb5377e2ab48fe212a5d14998fccf9) Thanks [@louistrue](https://github.com/louistrue)! - Add reusable-output Rust decoder helpers while preserving allocating wrappers, reduce discarded transient metadata values, and join expired-cache disposal before native processing returns.

- [#4005](https://github.com/LTplus-AG/ifc-lite/pull/4005) [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af) Thanks [@louistrue](https://github.com/louistrue)! - Expose combined Rust geometry classification flags and avoid repeated lexical/schema work while preserving canonical names, legacy mappings and malformed-record diagnostics.

- [#4014](https://github.com/LTplus-AG/ifc-lite/pull/4014) [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b) Thanks [@louistrue](https://github.com/louistrue)! - Share an exact full-source fingerprint from the existing prepass through a fresh optional per-load cell. Preserve previous Rust and JavaScript methods, worker scheduling, parser fallback and partial/final source identity.

- [#4009](https://github.com/LTplus-AG/ifc-lite/pull/4009) [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10) Thanks [@louistrue](https://github.com/louistrue)! - Add installed-source shard scanning and style resolution methods. Reuse matching load-session source bytes and binding-owned index columns, preserve the borrowed Rust index API, and transfer already-owned mesh getter buffers without redundant copies.

### Patch Changes

- [#4006](https://github.com/LTplus-AG/ifc-lite/pull/4006) [`9dd8ba1`](https://github.com/LTplus-AG/ifc-lite/commit/9dd8ba133f4d261b3ebc9d37fbf8962a63890b8c) Thanks [@louistrue](https://github.com/louistrue)! - Reuse per-mesh topology bookkeeping and compact filtered triangle indices in place while preserving geometry output, traversal order and retained buffer bounds.

- [#4002](https://github.com/LTplus-AG/ifc-lite/pull/4002) [`85089b1`](https://github.com/LTplus-AG/ifc-lite/commit/85089b1ccbf43d7d9982cd8a2f7c31de8e2207df) Thanks [@louistrue](https://github.com/louistrue)! - Share immutable built-in geometry processor setup while preserving custom processor replacement and independently owned diagnostics.

- [#4058](https://github.com/LTplus-AG/ifc-lite/pull/4058) [`e409924`](https://github.com/LTplus-AG/ifc-lite/commit/e40992485dd2a0c845225be237c65fd12603d689) Thanks [@louistrue](https://github.com/louistrue)! - Preserve triangle orientation when rotating flat IFC meshes into viewer coordinates. The rotation preserves handedness, so reversing indices made face winding disagree with the transformed normals and with instanced geometry. Apply the same orientation-preserving convention to simplification and native Y-up exports. Viewer caches created before this correction are invalidated and rebuilt on the next IFC open. Previously exported geometry retains its stored indices and needs regeneration to receive the correction.

- [#4052](https://github.com/LTplus-AG/ifc-lite/pull/4052) [`96ea5f0`](https://github.com/LTplus-AG/ifc-lite/commit/96ea5f08e4872cb50fe9eac7a9878ff607eb3f4a) Thanks [@louistrue](https://github.com/louistrue)! - Publish completed geometry affinity chunks while computing subsequent routing keys, preserving job order and existing chunk boundaries.

## 6.3.0

### Minor Changes

- [#3921](https://github.com/LTplus-AG/ifc-lite/pull/3921) [`09f9419`](https://github.com/LTplus-AG/ifc-lite/commit/09f941947666f567cd1fd6fd362041e048868434) Thanks [@louistrue](https://github.com/louistrue)! - Reduce shared Rust loading work with compact entity indexes, immutable schema classification and model-scoped BREP signatures. Avoid retaining unrelated property sets during georeferencing discovery.
  
  The Rust crates add a bounded direct-address index and an opaque model-scoped BREP signature cache. Supplied hash indexes and the WASM JavaScript API remain compatible. The minor bump carries the additive Rust API release, whose version is derived from the highest npm workspace package version.

## 6.2.0

### Minor Changes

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

- [#3694](https://github.com/LTplus-AG/ifc-lite/pull/3694) [`ce8ca9f`](https://github.com/LTplus-AG/ifc-lite/commit/ce8ca9f3b8fd51ed89a9c21a275f00d63c240875) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractProfiles` silently dropped any element whose `IfcExtrudedAreaSolid` (direct or via `IfcMappedItem`) failed to extract, or whose mapped-item chain exceeded the extractor's depth limit — the only trace was a Rust `diag_debug!` call compiled out of the shipped wasm build (neither `debug_geometry` nor `observability` is enabled there), so a dropped wall or slab was simply missing from the generated 2D construction drawing with no signal at all. `ProfileCollection` now exposes `skippedExpressIds`, the express IDs of every element dropped during extraction, empty on a clean model.

- [#3678](https://github.com/LTplus-AG/ifc-lite/pull/3678) [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `IfcAPI.exportHbjsonWithStats(content, name)`, returning `{ content: Uint8Array; stats: HbjsonStats }` — the HBJSON bytes plus the export's coverage stats (`spaces`, `rooms`, `skipped`, `apertures`, `doors`, `shades`, `constructions`, `interiorAdjacencies`), computed in the same pass. Lets a caller tell whether a "successful" HBJSON export silently dropped `IfcSpace` volumes as degenerate. The existing byte-only `exportHbjson` is unchanged.

### Patch Changes

- [#3854](https://github.com/LTplus-AG/ifc-lite/pull/3854) [`f283c62`](https://github.com/LTplus-AG/ifc-lite/commit/f283c62da53d672d590322edd3351e7b71724757) Thanks [@louistrue](https://github.com/louistrue)! - Boolean-operand drops now reach `GeometryDiagnostics` instead of vanishing ([#3821](https://github.com/LTplus-AG/ifc-lite/issues/3821)).
  
  `BooleanClippingProcessor::take_failures` had no caller outside tests, so everything the boolean processor recorded — an unsupported operand, an `EmptyOperand` cutter, an unknown `IfcBooleanResult` operator — accumulated in a buffer nothing read, and a load whose booleans had all degraded reported zero failures. The unsupported-first-operand case recorded nothing at all: `process_operand_with_depth` returned an empty mesh for an operand type it has no branch for, and the element's item silently disappeared from the 3D view. The router now drains its processors' logs through `take_csg_failures`, so the wasm batch path, the native pipeline and `ifc-lite diagnose-geometry` all surface these, and the unsupported operand is recorded under the new `UnsupportedOperand` reason label naming the operand's IFC type. Mesh output is unchanged — this is observability, not a geometry change.
  
  `ifc-lite diagnose-geometry` and `export --diagnostics` render `failuresByReason` verbatim, so their "Failures by reason" section gains an `UnsupportedOperand` row on affected models. `productsWithFailures` also stops counting the synthetic unattributed bucket as a product: records swept from a boolean processor's own log have no owning element, and reporting them as one product made a model with no attributed failure read as "1 product failed". Their failures still count in the totals and the reason breakdown.

- [#3377](https://github.com/LTplus-AG/ifc-lite/pull/3377) [`8904273`](https://github.com/LTplus-AG/ifc-lite/commit/890427360361fba5232bef614371fe69d9528e47) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Three places in `rust/` hand-rolled "skip a STEP `/* ... */` comment" and answered an unterminated `/*` three different ways. The entity scanner (`rust/core`) already refused rather than read past it; the `IfcTriangulatedFaceSet` CoordIndex reader (`rust/geometry`) instead silently consumed the rest of the entity's bytes looking for a close that would never come. Neither of those two had a reason to differ from the other — both are walking already-located record bytes, not a header prescan — so this collapses them onto one shared rule, `ifc_lite_core::skip_step_comment`, which refuses. The geometry crate's CoordIndex reader now refuses the same way the scanner already did, instead of scanning past the end of a corrupt record.
  
  `rust/export`'s STEP HEADER prescan answers the same question differently on purpose (an unterminated `/*` there is treated as ordinary text, because a header prescan that swallows every later record has lost the schema, which is worse than the malformed input deserves) — see the doc comment on `source_header::Lex::skip_comment_at`. That call site now finds a *closed* comment's end via the same shared function too; only its own unterminated-comment answer stays its own.

- [#3616](https://github.com/LTplus-AG/ifc-lite/pull/3616) [`7b79a93`](https://github.com/LTplus-AG/ifc-lite/commit/7b79a93f80afe104ebe3e20ae742af26b48b21a2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ProjectUnits` resolving a conversion-based unit whose `ConversionFactor.UnitComponent` is itself a conversion-based unit (a real-world chain, e.g. `YARD` defined as 3 `FOOT` where `FOOT` is 0.3048 metre) or a derived unit, rather than a bare/prefixed `IfcSIUnit`.
  
  `IfcMeasureWithUnit.UnitComponent` is typed `IfcUnit` — any `IfcNamedUnit` or `IfcDerivedUnit`, not just `IfcSIUnit` — but `conversion_factor_scale` (`rust/core/src/project_units/mod.rs`) only recognised a plain `IFCSIUNIT` component and silently fell back to a component scale of `1.0` for anything else. For the YARD/FOOT chain this resolved `si_scale` to `3.0` instead of the spec-correct `0.9144`, a ~3.3x error with no error reported — the unit still resolved, just to the wrong magnitude. The fix resolves the `UnitComponent` through the same recursive `resolve_unit_by_ref_depth` dispatcher already used for `IFCDERIVEDUNIT` elements, so a chained conversion-based (or derived) component composes correctly; the existing SI and prefixed-SI-component cases are unchanged (both already covered by tests).
  
  This is `ifc-lite-core`'s `ProjectUnits` resolver, exported from the crate for `@ifc-lite/wasm` consumers; it has no in-tree Rust caller yet (no CLI/server path wires it up today). The parallel TypeScript resolver (`packages/parser/src/project-units.ts`) has the identical gap but is out of scope here — it is the target file of two other in-flight PRs.

- [#3444](https://github.com/LTplus-AG/ifc-lite/pull/3444) [`55b69fb`](https://github.com/LTplus-AG/ifc-lite/commit/55b69fbac09155f4cc9c8b2eecba17fd84067c32) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Correction to the `6.0.0` entry for [#2987](https://github.com/LTplus-AG/ifc-lite/pull/2987). That entry ends:
  
  > `ifc_lite_core::encode_ifc_string` already implemented the correct directive encoding. This change reimplements that encoding inline in the writer rather than calling it, so the two now agree but remain separate code paths.
  
  That is false. `ifc_lite_export::step_text::escape` and `ifc_lite_core::encode_ifc_string` diverge on four character classes: the apostrophe, the reverse solidus, control characters (the C0 range plus DEL), and everything in U+0080..U+00FF. Only the last of those four is part of the non-ASCII population [#2987](https://github.com/LTplus-AG/ifc-lite/issues/2987) was about; the other three are ASCII, and the CJK and emoji that entry names agree exactly. They agree on the rest of printable ASCII, and everywhere above U+00FF, where both take the same `\X2\`/`\X4\` directive form. Measured on current `main` (`rust/export/src/step_text.rs::escape` vs `rust/core/src/step_encoding.rs::encode_ifc_string`):
  
  | input | `step_text::escape` | `encode_ifc_string` |
  |---|---|---|
  | `'` (U+0027) | `''` (doubled) | `'` (unchanged) |
  | TAB (U+0009) | ` ` (one space) | `\X\09` |
  | `\` (U+005C) | `\\` (doubled) | `\X\5C` |
  | `Ä` (U+00C4) | `\X2\00C4\X0\` | `\X\C4` |
  
  Swept over U+0000..U+02FF, comparing the two functions on every single-character input:
  
  | range | differ |
  |---|---|
  | printable ASCII U+0020..U+007E | 2 of 95 — exactly `'` (U+0027) and `\` (U+005C) |
  | control characters U+0000..U+001F and DEL U+007F | 33 of 33 |
  | U+0080..U+00FF | 128 of 128 |
  | U+0100..U+02FF | 0 of 512 |
  
  One branch accounts for the Latin-1 block: `encode_ifc_string` has an `else if cp <= 0xFF { \X\{cp:02X} }` arm that `escape` does not, so the whole supplement takes a different directive form.
  
  `encode_ifc_string` also never doubles the apostrophe, so its output is not safe to embed as a STEP string literal body.
  
  This corrects the documentation only. The two encoders still disagree; nothing about their behaviour has changed here. See [#3300](https://github.com/LTplus-AG/ifc-lite/issues/3300).

- [#3870](https://github.com/LTplus-AG/ifc-lite/pull/3870) [`59fae4c`](https://github.com/LTplus-AG/ifc-lite/commit/59fae4cb4c4841b27cbe26a618648407d74d2326) Thanks [@louistrue](https://github.com/louistrue)! - Every boolean op's accept path in `ClippingProcessor` (`subtract_mesh`, `subtract_mesh_many`, `union_mesh`/`union_meshes`, `intersection_mesh`) validates the kernel result for finiteness and index bounds only, so a torn result is accepted as success — issue [#3440](https://github.com/LTplus-AG/ifc-lite/issues/3440). A prior change added the closure audit as a reject signal behind the off-by-default `csg_topology_gate` feature, because its predicate reads OPEN edges and a tessellated host carries those benignly.
  
  This adds the reading that has no such excuse. `edge_multiplicity_defects` (new, in `router/voids/prism_cut/closure_checks.rs` alongside the existing predicates, not a fresh definition of watertightness elsewhere) counts UNSIGNED triangle uses per undirected edge on the same 0.1 mm grid and reports two defects the existing audits are structurally blind to: an edge used by more than two triangles, and an edge used twice the same way round. Both audits tally edges with a SIGNED count and pass when everything nets to zero, so an edge used four times — two each way — cancels to exactly zero and reads as closed. An edge used ONCE is deliberately not a defect here; that is the open reading, and the one benign tessellation trips.
  
  Wired at the same four accept paths behind a new `csg_manifold_gate` feature, separate from `csg_topology_gate` so a census can attribute a flip to one defect class rather than to whichever gate fired first. Under the feature a rejected result falls back exactly as an existing `KernelOutputInvalid` already does at each site — un-cut host, empty mesh, or plain merge — and records the new `BoolFailureReason::NonManifoldRejected { over_used, same_direction }` through the same `take_csg_failures` channel. Never an `Err`, so no element errors out of the pipeline.
  
  That is a statement about the return type, and for three of the four seams it is also the user-visible outcome. It is NOT for `intersection_mesh`, whose existing `KernelOutputInvalid` fallback is `Mesh::new()`: an `IfcBooleanResult` with `.INTERSECTION.` that trips the gate renders as nothing, not as un-cut geometry. The corpus census sweeps `IfcRelVoidsElement` hosts, so its "every rejected host is still cut" result says nothing about that seam, and no fixture reaches it. The gate inherits the wiring `csg_topology_gate` already has there rather than inventing a different one, but nobody should read the measurement as covering it. Another reason the feature is opt-in.
  
  Runtime geometry is unchanged for `@ifc-lite/wasm`, which does not enable `csg_manifold_gate`. One default-build diagnostic does change: `union_mesh` and `union_meshes` now audit only a mesh the kernel actually produced, so a union with an empty operand, or one whose kernel result was discarded and already recorded as `KernelOutputInvalid`, no longer also records a `KernelError` open-topology note about the operand it handed back. That record was describing a boolean that never ran. No mesh changes; one spurious failure entry stops appearing. The Rust crate's API does change. `BoolFailureReason` is re-exported from `ifc-lite-geometry`'s root and is not `#[non_exhaustive]`, so the new variant breaks any downstream exhaustive `match`. Measured, not assumed: `cargo semver-checks --release-type minor` reports "semver requires new major version: 3 major and 0 minor checks failed" on `ifc-lite-geometry` — `enum_variant_added` for `NonManifoldRejected` (this change) and for `OpenTopologyRejected` ([#3717](https://github.com/LTplus-AG/ifc-lite/issues/3717)), plus `function_parameter_count_changed` on `aggregate_diagnostics` ([#3766](https://github.com/LTplus-AG/ifc-lite/issues/3766)). Two of the three are already on main and were never recorded, so the release lane was blocked before this change; all three sit in the same unpublished window, so one bump covers them. `rust-major-offset.json` goes 2 → 3 accordingly and the manifests are re-synced with `scripts/sync-versions.js`, which is the repo's only way to say "the crates need a major here" while the npm packages take a patch.
  
  It was tried as a default and the measurement says not yet. Over the fixture corpus (115 models, 2071 void hosts) the gate rejects 110 hosts and every one is still cut by a downstream fallback — which looked sufficient. It is not: on this repo's own pinned quality fixtures the fallback is WORSE than the tear it replaces. `issue_098_reveal_wall` goes from ~42 to 380 unpaired edges, `issue_098_v5c` from ~108 to 416, and `issue_960_segmented_roof_clip` grows back the full-height seam sliver that test exists to catch. Rejecting a torn result only helps when what replaces it is better, so the fallback path is what has to be fixed before this can flip.

- [#3717](https://github.com/LTplus-AG/ifc-lite/pull/3717) [`9f945d1`](https://github.com/LTplus-AG/ifc-lite/commit/9f945d1e2193cb27e5471f5272496b2791975ede) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ClippingProcessor`'s four boolean-op accept paths (`subtract_mesh`, `subtract_mesh_many`, `union_mesh`/`union_meshes`, `intersection_mesh`, in `rust/geometry/src/csg/`) validated a kernel result for finiteness and index bounds only, so a torn (non-manifold / open-edge) result was accepted and shipped silently — issue [#3440](https://github.com/LTplus-AG/ifc-lite/issues/3440). A prior change added a non-gating diagnostic record for this (`BoolFailureReason::KernelError`, informational only, still shipped in every build). This adds the second step the issue prescribes: a REJECT signal, but gated behind a new, off-by-default `csg_topology_gate` Cargo feature that no downstream crate enables — not `debug_geometry` / `csg_capture` / `observability`, which the native server already turns on in production, so wiring a behaviour change through any of those would have flipped real hosts today.
  
  Without the feature this is a no-op with no measurable cost: the gate function's default-build body never runs the closure predicate, it only returns `false`. With `--features csg_topology_gate` (a `cargo test`/`cargo build` opt-in for CI or census measurement) a torn result is rejected the same way an existing `KernelOutputInvalid` result already is — falling back to the un-cut host / an empty mesh / a plain merge — and records the new `BoolFailureReason::OpenTopologyRejected` reason through the same `take_csg_failures` / per-host diagnostics channel the informational record already used.
  
  Reuses `directed_closed` / `closed_or_hairline` (`router/voids/prism_cut/closure_checks.rs`) — the analytic prism-cut path's own accept/reject predicate — rather than adding a fourth definition of watertightness to the crate, per the issue's explicit direction.
  
  Not on any default or production build path: `ifc-lite-wasm`'s own feature set does not enable `csg_topology_gate`, so this ships no observable change to `@ifc-lite/wasm` consumers. Flagged as a patch because it is a new, currently-inert opt-in surface on the underlying Rust crate that this package's release process versions together.

- [#3684](https://github.com/LTplus-AG/ifc-lite/pull/3684) [`3d11231`](https://github.com/LTplus-AG/ifc-lite/commit/3d11231806fec3047c9ed32b9d095be3abe60c2f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed `ifc-lite export --format ifcx` (and any other caller of the Rust IFC5/IFCX exporter) minting a brand-new node path for every product instead of using its IFC `GlobalId`. An element converted from IFC to IFCX lost its original identity — a BCF topic, diff, or any other reference keyed on the source model's GlobalId could no longer find it in the converted file. The exporter now reuses the entity's own GlobalId as its IFCX path when it has one (mirroring the TS exporter, which already did this), falling back to the deterministic synthesized path only for entities with no GlobalId (e.g. the `IfcProject` root).

- [#3655](https://github.com/LTplus-AG/ifc-lite/pull/3655) [`7160b73`](https://github.com/LTplus-AG/ifc-lite/commit/7160b73d573e276e390f62c065b66eb80862c1c5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite export --format step` (and `ifc-lite convert --schema IFC2X3`, both backed by the Rust `wasm` export path) silently corrupting every `IfcDoorType`/`IfcWindowType` on an IFC4/IFC4X3 → IFC2X3 downgrade instead of mapping it to its real IFC2X3 target.
  
  `schema_convert.rs`'s `map_4_to_2x3` had no entry for `IFCDOORTYPE`/`IFCWINDOWTYPE`, so `convert_entity_type` left the type name unchanged and the line was emitted as an unrecognized `IFCDOORTYPE`/`IFCWINDOWTYPE` in an IFC2X3-schema file — invalid STEP, and losing the fact that IFC2X3 has a real target for both: `IfcDoorStyle`/`IfcWindowStyle`. This is the Rust twin of the TS `packages/export/src/schema-converter.ts` fix ([#3653](https://github.com/LTplus-AG/ifc-lite/issues/3653)); the two converters previously disagreed on this case.
  
  `map_4_to_2x3` now maps `IFCDOORTYPE`/`IFCWINDOWTYPE` to `IFCDOORSTYLE`/`IFCWINDOWSTYLE`. Their attribute lists only partially overlap by name (IFC4 inserted `ElementType`/`PredefinedType` ahead of the attributes it kept), so a new `by_name_attr_remap_names` + `remap_attrs_by_name` pair reconciles them by attribute NAME rather than the generic positional trim, preserving `GlobalId`/`Name`/`Description`/`HasPropertySets`/`RepresentationMaps`/`Tag`/`OperationType`/`ParameterTakesPrecedence` and `$`-ing out only the attributes IFC2X3's `IfcDoorStyle`/`IfcWindowStyle` genuinely don't carry under that name. This is a deliberately narrow allowlist scoped to exactly these two types; every other rename in `map_4_to_2x3` keeps its existing positional trim/pass-through behavior unchanged.

- [#3609](https://github.com/LTplus-AG/ifc-lite/pull/3609) [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the glTF/GLB exporter (`export_glb_from_meshes`, the streaming/bounded and type-library-instanced paths) copying an element's `IfcColourRgb`-sourced colour straight into `pbrMetallicRoughness.baseColorFactor` and `emissiveFactor`. Those two glTF fields are defined in LINEAR colour space (glTF 2.0 spec), while `IfcColourRgb` is authored perceptually — the sRGB convention every BIM colour picker (and IfcOpenShell/BlenderBIM) uses. Without the sRGB→linear transfer function, the emitted GLB rendered too bright/washed-out in any spec-compliant external viewer (Blender, three.js, Cesium — the point of exporting glTF at all). The writer now applies the standard IEC 61966-2-1 decode to the R/G/B channels only; alpha (opacity, not a light quantity) and `alphaMode` are unchanged, and metallic/roughness factors were never colour and stay untouched.

- [#3699](https://github.com/LTplus-AG/ifc-lite/pull/3699) [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityScanner`'s HEADER skip (`rust/core/src/parser/scanner_header.rs`) matched the `DATA;` section marker inside a STEP `/* ... */` comment. ISO 10303-21 allows a comment wherever whitespace is allowed, the HEADER included, so `HEADER; /* DATA; [#99](https://github.com/LTplus-AG/ifc-lite/issues/99)=IFCWALL($); */ ENDSEC; DATA; [#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL($);` ended the marker search inside the comment and started the entity scan there: `[#99](https://github.com/LTplus-AG/ifc-lite/issues/99)`, a record the file does not declare, came back alongside the real `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`. The search already skipped quoted strings for exactly this reason; it now skips complete comments the same way, through the shared `skip_step_comment`.
  
  An unterminated `/*` in the HEADER gets the same answer as a missing marker, so the scan starts at the top and `next_entity` meets the same comment, which reports it through the `malformed_record_start` channel rather than silently returning nothing. A headerless partial file whose records precede a bad comment still scans those records.

- [#3596](https://github.com/LTplus-AG/ifc-lite/pull/3596) [`74d76bb`](https://github.com/LTplus-AG/ifc-lite/commit/74d76bb52d03397734022855c9cbcd6bdef38632) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The structured JSON and JSON-LD exporters (`rust/export`'s `export_json`/`export_jsonld`, reachable via `@ifc-lite/geometry`'s `GeometryProcessor.exportJson`/`exportJsonld` and the CLI's `--format jsonld`) no longer silently turn a non-finite quantity or numeric property into JSON `null`.
  
  A STEP `REAL` literal with an extreme exponent (e.g. `1.0E400`) parses to `f64::INFINITY` without erroring in the decoder, so it is reachable from real, if adversarial, input, not just a computed value. `serde_json`'s `Number::from_f64` returns `None` for a non-finite float, and `json!`/`Value::from` map that to `Value::Null` — the value silently vanished, indistinguishable in the output from the quantity being absent. `finite_json_number` now falls back to the value's `f64::to_string()` form (`"inf"`/`"-inf"`/`"NaN"`) instead, so the measurement survives as a string rather than disappearing. A plain finite value is unaffected — it still serializes as a JSON number.

- [#3648](https://github.com/LTplus-AG/ifc-lite/pull/3648) [`456d189`](https://github.com/LTplus-AG/ifc-lite/commit/456d1898cdfdc1e31b145777b0f33bad203cc62a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The Wavefront OBJ exporter (`export_obj` / `exportObj`) now skips a mesh carrying a non-finite (`NaN`/`Infinity`) position, normal, or per-mesh origin instead of writing it into the `.obj` text verbatim. OBJ's `v`/`vn` tokens have no lexical form for a non-finite number, and because the exporter folds the per-mesh origin into every position, a single non-finite origin poisoned every vertex of that mesh. This mirrors `usd::mesh_emittable`, the sibling from-bytes exporter over the same `process_geometry` source, and the from-meshes `mesh_input::scrub_nonfinite` gate already applied to GLB/COLLADA/KMZ.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3766](https://github.com/LTplus-AG/ifc-lite/pull/3766) [`4b043d4`](https://github.com/LTplus-AG/ifc-lite/commit/4b043d4e77345e77532c328ddd62d58c39b6bbe8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Report a refused express-id `#<digits>` reference (an id above `u32::MAX`, issue [#3421](https://github.com/LTplus-AG/ifc-lite/issues/3421)) instead of dropping it with no trace — a follow-up to merged [#3740](https://github.com/LTplus-AG/ifc-lite/issues/3740), which migrated three REFERENCE readers (`rust/geometry/src/router/content_hash.rs`, `rust/export/src/step_text.rs`, `rust/processing/src/prepass.rs`) off wrapping onto the shared `parse_express_id`, but only refused the value; nothing said so.
  
  - `content_hash.rs`'s per-item content-hash walk now counts a refused child reference on the router (`GeometryRouter::take_content_hash_oversized_ref_drops`), surfaced through `GeometryDiagnostics.oversizedRefDrops` (additive field, no schema bump) on both the wasm and native geometry passes, and additionally logged at `console.warn` on the wasm path. The dedup hash itself stays correct either way — an oversized ref already folds the same fixed sentinel a genuinely-missing reference uses — this only adds the missing signal.
  - `step_text.rs`'s `refs_in_line` gained a counting variant (`refs_in_line_counted`) used by the two reachability-closure callers (`export_step_with_stats`'s filtered-export closure, and the merged exporter's `resolve_included`). A refusal is surfaced in `StepStats.refused_refs` and in `MergedStats.warnings` respectively; it never excludes anything reachable, since the referenced record — being unrepresentable — could never itself be a real entity in the store.
  - `prepass.rs`'s `find_ifcproject_id` now reports a refused `IFCPROJECT` id through the same sink the definition scanner uses for issue [#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395) (`ifc_lite_core::parser::report_oversized_ids`), since that refusal is on the record's own id, not a reference — left unreported it would silently default the file's unit scales the way issue [#1367](https://github.com/LTplus-AG/ifc-lite/issues/1367) did for the "no project found" case.

- [#3699](https://github.com/LTplus-AG/ifc-lite/pull/3699) [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The Rust twin of [#3695](https://github.com/LTplus-AG/ifc-lite/issues/3695)'s TS fix, landing alongside it: `EntityScanner::find_entity_end` (`rust/core`) has no byte to resume from when a record opens a `'` string or a `/* ... */` comment that never closes, so the scan stops there, correctly, but until now with no trace of why. A truncated download, a failed export, or a lossy round-trip through another tool could silently drop every entity after the break on the WASM/native load path, so which path a user hit decided whether they knew their model was incomplete.
  
  `EntityScanner` now exposes `malformed_record_start()`, and every index-building whole-file scan reports it through the existing `report_oversized_ids` sink: `columnar_index.rs`, `decoder.rs`, the streaming processor (`rust/processing/src/processor/mod.rs`), the wasm sharded-prepass path (`rust/wasm-bindings/src/api/gpu_meshes/prepass.rs`), and the wasm parsing entry points (`rust/wasm-bindings/src/api/parsing.rs`), via `ifc_lite_core::report_malformed_records` and the combined `report_scan_diagnostics` convenience both call. The behaviour is unchanged on purpose: an unterminated string leaves no reliable resume point, so the scan still stops there rather than guessing past it, only the silence is fixed.
  
  The native sharded parallel scan (`rust/processing::build_entity_index_parallel`, files 8MB+) now also attributes a malformed stop to the shard whose real (resynchronised) region actually contains it, distinguishing it from a false stop a shard's speculative mid-record start can produce, and reports it once, stitched, exactly like the existing [#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395) oversized-id refusal count, byte-identical to the serial scanner's truncation point.
  
  The wasm-bindings columns event (`buildPrePassOnce`'s sharded/columns path) now also carries `malformedRecordFound` alongside the existing `oversizedIdCount`. This is the wasm half only: the TS side does not read this field yet, and wiring the browser host to surface it is a separate, following change.
  
  Two gaps are explicitly NOT covered here, and are deferred to follow-up issues: the browser's sharded pre-pass (`scan_shard_classified_with_refusals` / `stitchShards`) discards a shard's malformed-record offset entirely, so a malformed stop on that path stays silent; and `parse_stream` (`rust/core/src/streaming.rs`) plus the server's `/parse/json` handler run whole-file scans that report neither the [#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395) oversized-id count nor a malformed stop.

- [#3400](https://github.com/LTplus-AG/ifc-lite/pull/3400) [`0b13e2d`](https://github.com/LTplus-AG/ifc-lite/commit/0b13e2d89b51608c2be3425ba2e5c95bfb8c0e5e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The cross-bucket seam conform (`rust/geometry/src/csg/consolidate/conform`) gained a step that snaps a ring vertex a bucket already carries onto a seam candidate's exact position when the two are within `CONFORM_TOL` but not bit-identical — closing a sub-CONFORM_TOL disagreement between two buckets that land the same physical corner on floats a few µm apart ([#3353](https://github.com/LTplus-AG/ifc-lite/issues/3353)). That step's own `region.changed` flag also controls whether `emit_plans` reuses pass 1's cached triangulation or re-runs `triangulate_polygon_with_holes_refined` from scratch, and that re-run is not guaranteed to reproduce the cached triangle set bit-for-bit even when the ring moved by nothing that matters.
  
  Measured directly on `ara3d/ISSUE_171_IfcSurfaceCurveSweptAreaSolid.ifc` hosts [#528](https://github.com/LTplus-AG/ifc-lite/issues/528) and [#1290](https://github.com/LTplus-AG/ifc-lite/issues/1290): every one of [#528](https://github.com/LTplus-AG/ifc-lite/issues/528)'s 82 candidate snaps was a same-corner disagreement of 2.1e-9 units or less — double-precision noise from two independently-computed transform chains, not a real seam gap — and applying even the smallest of them still forced the re-triangulation and dropped a triangle through the needle backstop, tearing a previously watertight solid. [#1290](https://github.com/LTplus-AG/ifc-lite/issues/1290) showed the same noise band alongside genuine µm-scale corrections, with a ~140x gap between the two and nothing in between.
  
  The snap now also requires that the candidate be distinguishable from the current position at the mesh's own output precision (`Mesh.positions` is f32): a move invisible at that precision cannot be the fix for a real T-junction, so refusing it costs nothing, while a µm-scale correction remains visible and still fires. `tri_is_needle` and `CONFORM_TOL` are unchanged.
  
  Re-run of the triangulation-invariance census (`cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance`): 0 regressed against the golden (down from 2 before this floor).
  
  **Follow-up:** the f32-visibility check above was originally compared in the ring's own LOCAL 2D plane coordinates (deltas from the plane's `origin`), not the ABSOLUTE 3D position the mesh actually quantizes to f32 (`origin + u_axis * p.x + v_axis * p.y`, computed later when the ring is lifted to 3D and stored). f32 precision (ULP) scales with a value's magnitude: near a local origin of zero the two frames coincide, but on a georeferenced host (`origin` at a large easting/northing) the local-frame comparison read almost every in-tolerance candidate as "f32-distinguishable" even though its absolute, mesh-emitted position collided with the current vertex — letting exactly the invisible snaps through that this guard exists to refuse, on exactly the coordinate range this codebase targets. `snap_near_duplicates` now takes the plane's basis (`origin`, `u_axis`, `v_axis`) and compares both points' absolute 3D reconstruction, componentwise, at f32. Small-coordinate (near-zero `origin`) behavior is unchanged; the module's existing behavioral tests keep their original assertions.

- [#3411](https://github.com/LTplus-AG/ifc-lite/pull/3411) [`c4dafbf`](https://github.com/LTplus-AG/ifc-lite/commit/c4dafbf418810c519d49d5739bfedb2da41651b0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `snap_near_duplicates` (`rust/geometry/src/csg/consolidate/conform/snap.rs`) decided whether a candidate snap would duplicate an existing ring vertex, or collide with another vertex's own chosen candidate, by scanning the live `ring` array as the pass proceeded. A vertex processed earlier in iteration order showed its NEW (already-snapped) position to that check; one not yet reached still showed its ORIGINAL position — so whether a given snap was accepted or refused, and which of two vertices independently choosing the same candidate point got to keep it, depended on which index the ring walk reached first, not on the ring's actual geometry. The same physical ring, stored starting from a different index, could snap differently.
  
  The function is now split into two phases that only ever read pre-pass snapshots. Phase 1 picks each vertex's nearest in-tolerance, f32-visible candidate from a snapshot of the ring taken before any vertex moves. Phase 2 accepts a chosen candidate only if it does not duplicate another vertex's ORIGINAL position, and — when two or more vertices independently chose the exact same candidate point — only the one strictly closer to it (by squared distance to its own original position) may use it; an exact tie means none of them may, since there is then no unambiguous winner without depending on iteration order.
  
  Two tests pin this: one asserts the same ring, walked in reverse storage order, produces the same physical result; the others exercise two vertices (adjacent and non-adjacent) independently choosing the same candidate and assert the tie-break resolves deterministically rather than by traversal-order luck.

- [#3675](https://github.com/LTplus-AG/ifc-lite/pull/3675) [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Every entity scanner now treats a STEP `/* ... */` comment as trivia INSIDE a record, not only between records.
  
  ISO 10303-21 allows a comment anywhere whitespace is allowed, and real exporters emit them mid-record. Two spec-legal shapes misparsed, silently:
  
  - `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1) /* was [#7](https://github.com/LTplus-AG/ifc-lite/issues/7) */ = IFCWALL(...);` — the scanners wanted `=` straight after the instance name, so the record produced no entity at all.
  - `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('a', /* pending; revise */ $);` — the semicolon-terminated scanners ended the record at the `;` inside the comment, so the byte span handed to every downstream decoder was truncated. An apostrophe inside a comment (`/* don't reuse */`) flipped the same scanners' quote parity and swallowed the terminator entirely, dropping the record.
  
  The fix lands on all four scanners at once, because they must agree on what a record is: `StepTokenizer.scanEntities`, `StepTokenizer.scanEntitiesFast`, the inline scan worker, and Rust's `EntityScanner` (which feeds `build_entity_index`, the sharded pre-pass, and the wasm `scanEntitiesFast`/`scanEntitiesFastBytes` entry points). The three TypeScript scanners share one `skipTrivia` helper in `step-lexing.ts`; Rust mirrors it as `skip_step_trivia`, and each side's comment names the other as its matched pair.
  
  The two skips compose in one direction only, and both directions are now pinned by tests: a string literal is taken first, so a `/*` inside one is literal text; a comment is then taken as a whole region, so a quote, a semicolon or a parenthesis inside it is comment text. `Rust`'s record-terminator scan widens `memchr2` to `memchr3` to see comment openers; a comment-free file costs one extra comparison per SIMD block there, and one extra byte test per whitespace run in the TypeScript scanners. Measured on `schependomlaan.ifc` (714,485 records) and `ISSUE_068_ARK_NUS_skolebygg.ifc` (945,194 records), entity counts, mesh counts, vertex and triangle counts are identical and the parse-phase timings move in both directions within run-to-run noise.
  
  An unterminated comment is still refused rather than run to end of input, unchanged on both sides.

- [#3675](https://github.com/LTplus-AG/ifc-lite/pull/3675) [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A STEP `/* ... */` comment preceding an attribute value is now trivia when the value is decoded, not just when the entity's byte span is scanned.
  
  PR [#3675](https://github.com/LTplus-AG/ifc-lite/issues/3675) fixed the SCANNER: a comment inside a record no longer truncates or drops the entity. It deliberately left the ATTRIBUTE-DECODE layer unfixed (issue [#3673](https://github.com/LTplus-AG/ifc-lite/issues/3673)) — with a correct span, decoding still read the comment's own text as part of the value it precedes. `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('a', /* rev; b */ $)` decoded the second attribute as the string `"/* rev; b */ $"` instead of `null`, and a comment before a genuinely unset `$` made `has_non_null_attribute` report it as set.
  
  Fixed on every decoder PR [#3675](https://github.com/LTplus-AG/ifc-lite/issues/3675) named as comment-blind:
  
  - The TypeScript `EntityExtractor`'s attribute splitter and its nested-list parser, reusing `StepTextScan` (`step-lexing.ts`) rather than a third hand-rolled comment skip.
  - Rust's nom tokenizer (`parse_entity`): its whitespace combinator now shares `skip_step_trivia` with the scanners, so a comment between attributes is skipped the same way whitespace always was.
  - Rust's `EntityScanner::has_non_null_attribute`: the leading-whitespace probe and the comma-separator walk both now treat a comment as a region, so a `,`, `'` or `(` inside one no longer moves the attribute index or looks like the value.
  
  Composition is unchanged in both directions: a `/*` inside a string literal is still text, and a `'`, `;`, `(` or `,` inside a comment is still text, never structure. A comment-free record decodes byte-identically to before.

- [#3626](https://github.com/LTplus-AG/ifc-lite/pull/3626) [`2a2c73f`](https://github.com/LTplus-AG/ifc-lite/commit/2a2c73fc95044c5e6823f0dbc55f5e2c7a87a948) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An element whose material is associated on its `IfcTypeObject` (e.g. `IfcRelAssociatesMaterial` targeting an `IfcWallType`) rather than on the occurrence itself is now coloured by that type's material in the shared prepass resolver (native and browser), unless the occurrence carries its own `IfcRelAssociatesMaterial` (occurrence overrides type). Previously `resolve_prepass` built `element_to_material` only from direct occurrence associations, so a type-associated material was recorded under the type's own express id and never reached any occurrence — a common authoring pattern (material attached at the type) rendered every such element in the default type colour instead of its material's appearance.

- [#3591](https://github.com/LTplus-AG/ifc-lite/pull/3591) [`2213431`](https://github.com/LTplus-AG/ifc-lite/commit/22134312e50d7f2dbe5d45928740eef5f6ffa241) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Close the Rust residual left by the `@ifc-lite/parser` fix for `IfcSite.RefLatitude`/`RefLongitude` silently flipping a southern/western legacy-site georeference to northern/eastern when a writer signs a zero-magnitude compound-plane-angle degree token, e.g. `(-0, 30, 0)` for 0°30'S. The TS fix matched IEEE-754 negative zero directly (`parseFloat('-0') === -0`); the bundled Rust STEP tokenizer parses `IfcCompoundPlaneAngleMeasure` components through `i64`, which has no negative-zero representation, so the sign is lost before it ever reaches `compound_plane_angle_to_degrees`. `extract_from_site` now recovers it by re-scanning the entity's raw record bytes for the literal `-0` token on the `RefLatitude`/`RefLongitude` attribute pair only, instead of reworking the shared integer tokenizer that every other STEP integer attribute goes through.

- [#3420](https://github.com/LTplus-AG/ifc-lite/pull/3420) [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096) Thanks [@louistrue](https://github.com/louistrue)! - The Rust entity scanner no longer wraps an express id that does not fit `u32` ([#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395)).
  
  `EntityScanner::parse_u32_fast` accumulated the digit run with `wrapping_mul`/`wrapping_add`, so `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)` was yielded as id `1`, indistinguishable from a real entity and already wrapped before any JavaScript guard could see it. This scanner feeds `scanEntitiesFast`/`scanEntitiesFastBytes` (the default scan on Node, where there is no `Worker`), `ColumnarIndex::from_scan`, `build_entity_index` and the streaming pre-pass, so a TypeScript-only fix would have left the defect live on every one of those loads.
  
  The record is skipped instead, and the scan continues past it rather than ending there. `EntityScanner::skipped_oversized_ids()` reports how many were skipped, and the wasm `scanEntitiesFast`/`scanEntitiesFastBytes` entry points warn to the console when the count is nonzero. Digit runs of nine characters or fewer, which is every real file, keep the unchecked accumulation, so the hot path is unchanged: measured on a 137.5 MB, 1,600,000-record synthetic file, the scan output is byte-identical and the timing is unchanged within noise.

- [#3556](https://github.com/LTplus-AG/ifc-lite/pull/3556) [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the bundled Rust STEP string decoder's `\S\` escape to honor the `\P?\` code page a string literal selects (ISO 10303-21 6.4.3), instead of always treating the result as ISO 8859-1. See the `@ifc-lite/encoding` changeset in this release for the full description — `ifc_lite_core::decode_ifc_string` had the identical bug as its TypeScript counterpart and is fixed the same way, with both pinned to the same shared code-page test vectors.

## 6.1.1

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

## 6.1.0

### Minor Changes

- [#3210](https://github.com/LTplus-AG/ifc-lite/pull/3210) [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d) Thanks [@louistrue](https://github.com/louistrue)! - Carry representation-item identity across the wasm boundary, and stop delivering material ids in the same field.
  
  `MeshData` gains two DISJOINT fields. `geometryItemId` is always the `IfcRepresentationItem` a mesh was tessellated from, so a host can drill from a rendered piece into an `IfcWindow`'s pane or frame and navigate to that entity in source. `materialId` is always the `IfcMaterial` whose layer a mesh slices. Never both — a consumer that ignores the distinction still cannot read one as the other.
  
  The router already kept each item's STEP id and it already reached the server REST payload; `MeshDataJs::from_mesh_data` did not copy it, so the browser never saw it. And for material-layered walls and slabs the same field carried the layer's `IfcMaterial` id, so following it to source landed on the wrong entity with nothing to warn the caller.
  
  `geometryClass === 3` cannot discriminate the two: it is stamped from a static material-index check made before the geometry runs, while the layered path can bail at runtime and emit representation-item submeshes under that class. The discriminator therefore lives on `SubMeshCollection`, set where the layered slabs are built.
  
  Neither field is ever `0`. `IfcMaterialLayer.Material` is optional, so an air gap reaches the mesher as `material_id 0` — that is the decoder's "no reference" sentinel, not an entity, and STEP instance names start at `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`. Twelve slabs of `duplex.ifc` reported `IfcMaterial #0` before this was filtered at the setter. An air-gap slab is still meshed; it simply reports no material.
  
  Both fields cross the boundary, both wasm converters carry them, the REST wire shape and `convertServerMesh` carry them, and the cache format gains them at v14 — without that, a cache-restored session silently lost the identity.
  
  BREAKING FOR THE RUST CRATE, and this changeset cannot express it. `ifc-lite-processing` is published to crates.io (`scripts/release-crates.mjs`), `MeshData` gains a public field, and `with_style_metadata(self, material_name, geometry_item_id)` becomes `with_style_metadata(self, material_name, source_id, id_is_material)` — two caller-supplied arguments to three. Both break downstream, and both are demonstrated in-repo: the added field broke the `MeshData` struct literal in `rust/export/src/usd/tests.rs`, and the new argument broke the call in `rust/processing/src/element.rs`. `scripts/sync-versions.js` derives the Cargo workspace version from the highest npm package version, so a `minor` here ships 6.0.1 → 6.1.0 and a consumer pinned to `ifc-lite-processing = "6"` breaks on `cargo update`. This was ungated when the paragraph was written and is not any more. `scripts/check-rust-semver.mjs` ([#3216](https://github.com/LTplus-AG/ifc-lite/issues/3216)) asks `cargo-semver-checks` what bump each crate's API change requires, compares it with the bump the derived version actually carries over the crate's latest crates.io release, and fails when the version is the smaller of the two — and its lint set recognises BOTH breaks named above, a field added to a `pub` struct that callers construct literally and a changed argument count. It runs as the `Rust crate semver` lane on PRs and again before the crates.io publish. The remedy it leaves for a break like this one is `rust-major-offset.json`, which advances the Rust major without inventing an npm major.

### Patch Changes

- [#3299](https://github.com/LTplus-AG/ifc-lite/pull/3299) [`da266c1`](https://github.com/LTplus-AG/ifc-lite/commit/da266c1138767208f193083eb8b39d48e34b9a5d) Thanks [@louistrue](https://github.com/louistrue)! - Resolve geometry-job types legacy-aware in all three browser pre-pass discovery paths, so a job's label agrees with the gate that admitted it.
  
  Seven sites across `styling/prepass.rs`, `gpu_meshes/prepass.rs` and `gpu_meshes/prepass_discovery.rs` resolved a job's type with a bare `IfcType::from_str`, which knows only the current schema. A keyword a newer schema dropped came back `IfcType::Unknown(crc32)`, while the gate that admitted the job (`has_geometry_by_name`) resolved it legacy-aware. The label and the gate disagreed.
  
  **Scope, stated precisely: this is a consistency fix, not a user-visible one.** The label these sites compute does not currently reach the wire. `emit_jobs_chunk` writes three slots per job (`id`, `start`, `end`) and drops the type, and the worker re-derives it from the record with `legacy_aware_ifc_type_from_record`, which is where [#3179](https://github.com/LTplus-AG/ifc-lite/issues/3179) was actually fixed. So the wrong labels were dead data. What this changes is that the field stops being an `Unknown` waiting to surface the moment anything reads it, and the two branches of the same walk stop contradicting each other.
  
  The sites are reachable rather than theoretical: enumerating `LEGACY_ENTITY_NAMES` against `has_geometry_by_name` gives 22 keywords that reach these branches and are `Unknown` under the bare resolver. Measured against the generated per-version tables, they split:
  
  - **10 IFC4-only**, removed in IFC4X3: the `StandardCase` / `ElementedCase` family
  - **7 IFC2X3-only**: `IFCEQUIPMENTELEMENT`, `IFCELECTRICDISTRIBUTIONPOINT`, `IFCELECTRICALELEMENT`, the two edge-feature leaves, the two `...ActionVarying` leaves
  - **2 in both**: `IFCPROXY`, `IFCBUILDINGELEMENT`
  - **3 in neither**: the IFC4X3 stratum leaves
  
  The seventh site is the reason this is worth doing now: it is in the sharded column-discovery walk, and its sibling branch eight lines above already resolves legacy-aware, under a comment stating that the label can never disagree with the gate that admitted it. The geometry-job branch below it was the counterexample to that comment.

- [#3190](https://github.com/LTplus-AG/ifc-lite/pull/3190) [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Render the type geometry of IFC2X3 `IfcDoorStyle`, `IfcWindowStyle` and `IfcBuildingElementType`, which every pass silently dropped.
  
  `schema_helpers.rs` states the rule: a pass that *classifies* a keyword must resolve it through `legacy_aware_ifc_type`, because `DecodedEntity.ifc_type` is a bare `IfcType::from_str` and is deliberately literal. Six type-geometry candidate gates did not — the native processor, the streaming and sharded browser pre-passes, the sharded discovery pass, the styling pre-pass, and the attribute export's type-product pass. Five of the six ran `IfcType::from_str(keyword).is_subtype_of(IfcTypeProduct)` behind an `ends_with("TYPE") || ends_with("STYLE")` pre-filter. The sixth, the sharded discovery pass, ran neither: it re-labels a span some other pass already flagged, so it pushed a bare `IfcType::from_str(keyword)` unconditionally and put `Unknown` on the wire instead of dropping the entity.
  
  For the three IFC2X3 type products IFC4X3 dropped, `from_str` answers `Unknown`, `Unknown` is a subtype of nothing, and the entity was discarded before it could become a job. They also carry `has_geometry: false` in `legacy_entities.rs`, so the ordinary product route did not reach them either. An IFC2X3 file that authors its door geometry on an `IfcDoorStyle`'s `RepresentationMaps` — the IFC2X3 spelling of the [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) orphan-type case — rendered nothing at all, in the browser, the CLI and every exporter alike.
  
  The six gates now share one predicate, `ifc_lite_core::type_product_ifc_type`, so a keyword one admits and another drops is no longer expressible. Sweeping the generated schema catalog and the whole legacy table shows it widens by exactly those three keywords and narrows nowhere; none of the three is also an ordinary geometry job or an `IfcProduct`, so nothing is double-counted, and no bundled fixture contains one, so no existing mesh or element count moves.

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

- [#3297](https://github.com/LTplus-AG/ifc-lite/pull/3297) [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737) Thanks [@louistrue](https://github.com/louistrue)! - STEP header scanning now treats a `/* ... */` comment as trivia, in both halves. ISO 10303-21 allows a comment wherever whitespace is allowed, so a header carrying one is ordinary input rather than malformed input.
  
  Three things were wrong, and each lost more than the comment it came from. An apostrophe inside a comment (`/* John's export */`) inverted quote state for the rest of the file, so no record was found and the whole header was lost. A comment between a keyword and its `(` dropped that record. A comma inside a comment read as an argument separator and shifted every later field along, so `originatingSystem` came back holding the preprocessor version.
  
  On the Rust side the cost is the exported file, because `export_step` falls back to its own defaults whenever `parse_source_header` returns nothing. One comment in a header was enough to turn this:
  
  ```text
  FILE_DESCRIPTION(('ViewDefinition [CoordinationView_V2.0]'),'2;1');
  FILE_NAME('export.ifc','2024-01-01T00:00:00',('Ann'),('Acme Ltd'),'ifc-lite','TheirSystem','contract-77');
  FILE_SCHEMA(('IFC4X3'));
  ```
  
  into this:
  
  ```text
  FILE_DESCRIPTION(('Exported from ifc-lite'),'2;1');
  FILE_NAME('export.ifc','',(''),(''),'ifc-lite','ifc-lite','');
  FILE_SCHEMA(('IFC4'));
  ```
  
  Author, organization, authorization and time stamp are emptied, the description is overwritten, `originatingSystem` becomes `ifc-lite`, and the file is converted to the wrong schema.
  
  `detect_schema` decides which schema a file is converted to on export, and had four separate ways to answer wrongly. A commented-out declaration (`/* was FILE_SCHEMA(('IFC2X3')); */`) was read as the real one. A comment after the keyword put its first apostrophe forward as the label, so `FILE_SCHEMA /* Jane's */ (('IFC4X3'))` reported `s */ ((` and wrote that into the exported header. A record with no label at all borrowed the next record's first string, so `FILE_SCHEMA(()); FILE_NAME('leak.ifc',...)` reported `leak.ifc`. And a label containing a doubled apostrophe was cut off at the escape, so `FILE_SCHEMA(('IFC''4X3'))` reported `IFC`.
  
  Keyword matching in the TypeScript reader now folds ASCII case per character rather than uppercasing a copy of the text. Indexing a copy shifted every offset after a value whose uppercase is longer, so a header describing `Straße` lost its entire `FILE_NAME` record, and a full Unicode fold read an unquoted `ENDſEC` as `ENDSEC` and truncated the header there. The Rust reader already folded per byte.
  
  One behaviour is now stricter, in the TypeScript reader only. Whitespace between a record keyword and its `(` is ASCII, which is what ISO 10303-21 means, where it previously accepted any Unicode space separator. A header written with `U+00A0` there resolved before and does not now. That is the answer the Rust half already gave, so the two agree rather than one being widened to match the other.
  
  The last-resort schema scan folds ASCII too, for the same reason. It only runs when no `FILE_SCHEMA` identifier resolves at all, and it uppercased the first 2000 bytes before looking for `IFC5` / `IFC4X3` / `IFC4` / `IFC2X3` as substrings. `ı` uppercases to `I`, so a description mentioning `ıFC5` selected IFC5 for a file that never said so. That input now falls through to the IFC4 default instead. Lower-case prose still resolves.
  
  The one thing this gives up is a Turkish-locale lowercasing: `ıfc4x3` written in free header prose used to resolve to IFC4X3 and now does not. ISO 10303-21 tokens are ASCII, and this scan only runs for a file that declares no resolvable schema at all, so the trade is one exotic spelling against the false positives above.

- [#3283](https://github.com/LTplus-AG/ifc-lite/pull/3283) [`24c7abc`](https://github.com/LTplus-AG/ifc-lite/commit/24c7abc6510f2e469992c0e76554471bf1cfe296) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop erasing the source file's HEADER on a Rust-side STEP export.
  
  `exportStep` (and the `ifc-lite export --format step` CLI that calls it) wrote a header built entirely from constants:
  
  ```
  FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
  FILE_NAME('','',(''),(''),'ifc-lite','ifc-lite-export','');
  ```
  
  Two of those are wrong values rather than merely missing ones. The `FILE_DESCRIPTION` item is a model-view-definition claim, so a file authored against `ViewDefinition [CoordinationView_V2.0]` came back asserting a different MVD; and ISO 10303-21 gives `FILE_NAME`'s `time_stamp` as the file's creation date-time, which `''` is not. The author, organization, authoring system and authorization the source stated were dropped outright, so a round trip through the CLI erased the model's provenance.
  
  The TypeScript writer `buildStepHeader` had preserved all of this since it was written; nothing held the two halves together, so the Rust port never gained it. It now reads the source header (a port of `parseSourceHeader`) and applies the same precedence field for field: an explicit option wins, else the source's value, else the documented default. `StepOptions` gains `filename` and `time_stamp`, and its four header strings become optional so "not stated" is expressible.
  
  One documented difference remains: given no explicit stamp, the TypeScript half stamps the current time and the Rust half carries the source's stamp forward, because `SystemTime::now` is unavailable on the `wasm32-unknown-unknown` target this exporter ships to. Both agree whenever a caller states a stamp.
  
  The halves are now pinned to shared cross-language vectors (`rust/export/tests/fixtures/step_header_vectors.json`), whose expectations are written from ISO 10303-21 and each case's own source file rather than from either implementation.

- [#3273](https://github.com/LTplus-AG/ifc-lite/pull/3273) [`d470d76`](https://github.com/LTplus-AG/ifc-lite/commit/d470d768cea3eb18dbb9c1138e128bc23ebfca68) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Pad the attributes a newer schema appended when the Rust STEP converter upgrades a file.
  
  `convertStepLine` in `packages/export` has padded the trailing optional attributes newer schemas ADD since [#1416](https://github.com/LTplus-AG/ifc-lite/issues/1416) — `PredefinedType` on `IfcWall` / `IfcBeam` / `IfcOpeningElement`, `IfcMaterial`'s `Description` and `Category`, and 61 more. Its Rust port never got the fix, and the Rust port is what `exportStep` runs, so `ifc-lite export --format step --schema IFC4` on an IFC2X3 source wrote entities one or more positional attributes short. That is an invalid IFC4 file, and strict readers reject it. Verbatim, before:
  
  ```
  [#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('0aBcDeFgHiJkLmNoPqRsTu',$,'W1',$,$,$,$,'tag');
  ```
  
  and after:
  
  ```
  [#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('0aBcDeFgHiJkLmNoPqRsTu',$,'W1',$,$,$,$,'tag',$);
  ```
  
  Padding applies only where the source schema's positional attribute NAME list is a strict PREFIX of the target's — the same restriction the TypeScript half enforces at run time. Entities that reorder or insert mid-list (`IfcMaterialProperties` goes from `[Material]` to `[Name, Description, Properties, Material]`) are left untouched, because a trailing `$` there would shove existing values into the wrong and type-invalid slots.
  
  The two implementations are now pinned to one shared fixture, `rust/export/tests/fixtures/schema_upconvert_sweep.json`, whose rows are derived from the generated buildingSMART attribute tables and which NAMES every padded type rather than counting them — a count floor stays silent exactly when a row is dropped.

- [#3235](https://github.com/LTplus-AG/ifc-lite/pull/3235) [`ffe80a7`](https://github.com/LTplus-AG/ifc-lite/commit/ffe80a76ab269b6ce8abe52a9ebc7bd16c184db5) Thanks [@louistrue](https://github.com/louistrue)! - `MeshCollection.takeMesh(i)` now leaves a DEFAULT mesh behind rather than a metadata-bearing husk.
  
  `takeMesh` is read-once by contract and moves the vertex data out. It used to move the buffers field by field and copy the scalars, so a second read of the same index still reported the real `expressId`, `color`, `geometryClass`, `origin`, `localBounds` and `localToWorld` alongside empty buffers. It now moves the whole struct, so a second read reports `expressId 0`, `color [0,0,0,0]`, `geometryClass 0`, `origin [0,0,0]` and no bounds.
  
  This only affects a consumer that calls `takeMesh(i)` and then reads metadata for the same `i` again. That second read is affected whether it goes through `takeMesh` or `get`, because the data is gone from the collection either way. `get` on an index never taken is unaffected. The documented contract was already read-once and the in-repo streaming path takes each index exactly once, so nothing here changes. Read the metadata before taking, or use `get` for every read of that index.
  
  The change comes from collapsing three hand-written 21-field copies of `MeshDataJs` into a derived `Clone`, which is what removes the per-field edit cost that [#3199](https://github.com/LTplus-AG/ifc-lite/issues/3199) paid three times over.

## 6.0.1

### Patch Changes

- [#3178](https://github.com/LTplus-AG/ifc-lite/pull/3178) [`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping six concrete IFC2X3 products from mesh and attribute export, and remove an alias row that named no entity.
  
  `rust/core/src/legacy_entities.rs` is the table every classification pass is told to consult instead of a bare `IfcType::from_str`. It held 21 arms. Diffing `@ifc-lite/data`'s IFC2X3/IFC4 tables against the generated IFC4X3 enum — the method `merged.rs` already documents — turns up six concrete `IfcProduct` subtypes that carry both a placement and a representation and were in neither: `IfcElectricalElement`, `IfcElectricDistributionPoint`, `IfcChamferEdgeFeature`, `IfcRoundedEdgeFeature`, `IfcStructuralLinearActionVarying`, `IfcStructuralPlanarActionVarying`.
  
  A name the table misses resolves to `IfcType::Unknown`, and `Unknown` is a subtype of nothing. The attribute exporter keeps a row only if the type reaches `IfcProduct`, and `has_geometry_by_name` refuses `Unknown` outright, so an IFC2X3 file containing one of these lost it from the attribute export and from meshing at once. The two passes agreed, on dropping it — which is why nothing looked wrong. Each new arm maps to its own supertype from the older schema rather than to a generic proxy.
  
  The `IfcElectricDistributionPoint` arm was spelled `IFCELECTRICALDISTRIBUTIONPOINT`, with an "AL" no IFC2X3 entity has. It could never match a real file, and a Rust test asserted `has_geometry_by_name` on the same misspelling, so the table and its test certified each other while describing nothing.
  
  That misspelling had spread. [#2883](https://github.com/LTplus-AG/ifc-lite/issues/2883) mirrored it into `@ifc-lite/parser`'s `ENTITY_NAME_ALIASES` on the stated premise that it was "real, deprecated IFC2X3 syntax", and two tests plus a comment in `@ifc-lite/query` were then written against the mirror — five artifacts agreeing with each other about an entity that does not exist. The alias row is removed rather than respelled, because the correctly spelled name is in `ENTITIES_IFC2X3` and already resolves through `IfcFlowController` to `IfcDistributionElement` with no alias at all; that is also exactly what the new Rust arm answers. The dependents now assert the real name, plus a negative on the misspelling so restoring the alias turns them red.
  
  Fixing the table exposed a second live defect. The construction-projection filter from [#979](https://github.com/LTplus-AG/ifc-lite/issues/979) read `entity.ifc_type`, which the decoder fills with a bare `from_str` — so every legacy spelling of a feature element arrived as `Unknown` and passed straight through. Measured on AC20-FZK-Haus with its 17 openings respelled to `IFCOPENINGSTANDARDCASE`: 33 spurious void cross-sections in the floor plan before, none after.
  
  `scripts/check-legacy-entity-coverage.mjs` now runs that diff on every PR, in both directions: a concrete legacy product with no arm fails, and so does an arm whose key names no entity in any bundled schema.

- [#3124](https://github.com/LTplus-AG/ifc-lite/pull/3124) [`cf84055`](https://github.com/LTplus-AG/ifc-lite/commit/cf840556aa529ba220ee1121a4c943ce05c3713b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop merged STEP export from leaving duplicate GlobalIds on IFC4.3 stratum entities.
  
  `export_merged` reconciles GlobalIds so that two federated models sharing an element emit that element's 22-character id once, not twice — a duplicate GlobalId is an IFC spec violation. Deciding whether a line's first attribute *is* a GlobalId means asking whether the entity type derives from `IfcRoot`, and the Rust side asked with a bare `IfcType::from_str`.
  
  The generated enum is derived from IFC4X3 alone and models the three stratum leaves only by their abstract base: `IfcSolidStratum`, `IfcVoidStratum` and `IfcWaterStratum` are all folded into `IfcGeotechnicalStratum`. `from_str` therefore answered `Unknown` for the names authoring tools actually write, and `Unknown` is a subtype of nothing, so reconciliation skipped them. Merging two infrastructure models that share a terrain or soil layer produced a file with the same GlobalId twice — while the `IfcWall` on the next line was reconciled correctly. The lookup now goes through `legacy_aware_ifc_type`, the same resolution every other classifying pass in the workspace is required to use.
  
  The JS classifier in `@ifc-lite/export` never had the bug: it resolves those names through `ENTITY_NAME_ALIASES`, the mirror of `rust/core/src/legacy_entities.rs`, and answered rooted all along. So this was a live cross-language disagreement, and both halves of the parity gate added in [#3015](https://github.com/LTplus-AG/ifc-lite/issues/3015) were green throughout — because the sweep's universe was built from Rust's own two tables, and a name known only to an alias table appears in neither. A universe that cannot name a type cannot compare it.
  
  Two structural changes close that, rather than three rows being added by hand. The sweep's universe now includes `ifc_lite_core::LEGACY_ENTITY_NAMES`, a newly enumerable form of the legacy table whose contents are re-derived from the lookup's own source text and asserted equal, so an arm added without a name fails the test. And `rooted_type_parity.rs` now asserts WHICH rows the fixture holds, not just how many: previously 31 rows could be deleted — including the three the unit tests call load-bearing — and both languages stayed green on the remainder at `901 > 900`, so a disagreement could be made to disappear by deleting the row that carried it.
  
  Measured across the whole 936-name universe, Rust and JS disagreed on 3 names before and 0 after.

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

- [#3182](https://github.com/LTplus-AG/ifc-lite/pull/3182) [`5b89621`](https://github.com/LTplus-AG/ifc-lite/commit/5b89621c048e1a6bd1e121038ea2f14e82938372) Thanks [@louistrue](https://github.com/louistrue)! - Label legacy IFC keywords with their resolved type in the browser, not `"Unknown"`.
  
  The native pipeline resolves a legacy keyword through `legacy_entities.rs` and labels the node with its real base type. The browser path did not: the jobs wire carries only `(id, start, end)`, so `batch.rs` rebuilt the type from `entity.ifc_type` — the decoder's bare `IfcType::from_str` — and a legacy keyword that reached that path arrived as `Unknown` with the Unknown default colour. The 22 `legacy_entities.rs` arms that carry geometry are fixed here, among them `IfcProxy`, the eight `*StandardCase` variants, both `*ElementedCase`, `IfcEquipmentElement`, the three IFC4X3 strata leaves and the six [#3172](https://github.com/LTplus-AG/ifc-lite/issues/3172) added. Type-exact visibility rules and styling consumers skipped them, and nothing threw.
  
  `IfcDoorStyle` and `IfcWindowStyle` are NOT fixed by this change. The pre-passes gate type-geometry candidates on a bare `IfcType::from_str(name).is_subtype_of(IfcTypeProduct)`, which is false for any keyword IFC4X3 dropped, so both are discarded before a geometry job exists and never reach the corrected line. That is the same defect one layer up; [#3187](https://github.com/LTplus-AG/ifc-lite/issues/3187) enumerates the sites.
  
  It cannot be recovered from the decoded value: `IfcType::Unknown` stores a CRC32 hash, not the name. It is recomputed from the record instead, which the batch already holds — a short scan to the first `(`, paid only by entities the decoder could not name.
  
  Fixing it surfaced a second defect. `extract_entity_type_name` did not trim, so `[#71](https://github.com/LTplus-AG/ifc-lite/issues/71)= IFCCOLUMN(` — legal STEP, and what buildingSMART's own `column-straight-rectangle-tessellation.ifc` writes on all 26 of its entity lines — yielded `" IFCCOLUMN"` with a leading space, matching no lookup. The function had no production caller, so its broken contract had never been exercised. `extract_entity_type_name` is `pub` in `ifc-lite-core`, so that is a behaviour change on a published Rust surface: it now returns the trimmed name, and `None` rather than `Some(" ")` for a record with only whitespace between `=` and `(`.

## 6.0.0

### Major Changes

- [#3115](https://github.com/LTplus-AG/ifc-lite/pull/3115) [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330) Thanks [@louistrue](https://github.com/louistrue)! - CSV: numeric cells export as numbers. **The formula guard's default changed.**
  Pass `exemptNumbers: false` to `escapeCsvCell` / `guardSpreadsheetFormula` to
  keep the old behaviour.
  
  **Read this first if you consume `@ifc-lite/export`.** The CWE-1236 guard
  prefixes a leading `=`, `+`, `-`, `@`, TAB or CR with `'` so a spreadsheet reads
  the cell as text. It now makes one exception by default: a cell that is *wholly*
  a signed number is left alone. Nothing in your code has to change for the
  behaviour to change, which is why this is called out here rather than in a
  footnote.
  
  The exception cannot weaken the guard. The exempted language contains only
  `+ - . e E` and the digits `0-9`, which cannot spell a function name, a cell
  reference or a `(`. `=`, `@`, TAB and CR are never exempted, `-0.35=cmd` is not
  wholly a number and stays guarded, and a leading invisible character defeats the
  exemption rather than the guard, so `<ZWSP>-1` is still prefixed.
  
  **What it costs.** The default has to guess from the text, because most callers
  hand it a bare string, and guessing gets identifiers wrong: a `+`-prefixed phone
  number is wholly numeric as text, so it is written bare and Excel renders
  `4.1791E+10` with the `+` gone. `-007` becomes `-7`. Both were previously kept
  exactly, as `'`-prefixed text.
  
  The viewer's Lists CSV does not guess, because it has the value itself: it
  exempts a cell when the value really is a number and guards it otherwise, so a
  phone number stays text there and a measure stays summable even in a column that
  also holds text. So this cost applies to the writers that only ever see strings,
  which is the CLI, the SDK, MCP, the compare report, search results, zone tables
  and `@ifc-lite/lists`' own CSV. Pass `exemptNumbers: false` to opt any of them
  out.
  
  **Why the exception exists.** `@ifc-lite/lists` had exempted numbers since [#1772](https://github.com/LTplus-AG/ifc-lite/issues/1772)
  ("`-0.35` exported as `'-0.35` and broke Excel SUM()") while every other writer
  guarded them, so the same list exported two ways did not match. The policy is
  now one default rather than eleven call-site decisions that drift.
  
  **The viewer's Lists CSV stopped formatting numbers before writing them.** It
  ran every value through the display formatter, which calls `toLocaleString()` on
  integers. Under en-US that wrote `"-1,000"`, quoted because of the comma, so the
  column stopped summing. Under a locale that groups with `.` it wrote a bare
  `-3.000`, which a spreadsheet in a `,`-grouping locale reads back as **-3**, a
  silent 1000x error in a quantity column. Exempting numbers fixes neither, since
  neither string is wholly numeric in the locale that produced it. CSV is
  machine-readable output, so it now writes the number, matching what the XLSX
  writer always did. PDF, which a human reads, is unchanged.
  
  Two consequences of that, both deliberate. Unit-converted values now show their
  full double precision (3 ft in metres is `0.9144000000000001`, not `0.9144`),
  which is the same value the XLSX export already carried, so the two agree. And grouping a
  list by a numeric column used to hard-code that column as non-numeric in the
  schedule/pivot export, where the grouping value is the *only* place the value
  appears; it wrote `"'-3,000"` and nothing else for -3000. Schedule grouping
  columns now inherit `numeric` and carry the raw value, falling back to the group
  label where a bucket holds values that merely format alike.
  
  **The numeric test no longer backtracks.** It was
  `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/`, quadratic on a failing match and
  reached only after a trigger matched, so `-` plus 60k digits took ~1.8s. IFC
  property text is attacker-controllable, which made that a denial of service on
  an export. It is a linear scan now, and lives in `@ifc-lite/encoding` (no
  dependencies, already depended on by both callers) as the new `isWhollyNumeric`
  export, so there is one copy per language rather than one per package. The
  accepted language is unchanged, checked by sweeping every string up to four
  characters over the alphabet it is built from against the old regex.

- [#3051](https://github.com/LTplus-AG/ifc-lite/pull/3051) [`5781e5c`](https://github.com/LTplus-AG/ifc-lite/commit/5781e5c2998111926683419d27f8efa3519de7c6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `exportStep` silently discarding the caller's edits when `mutationsJson`
  fails to parse.
  
  `export_step_json` (`rust/export/src/step.rs`) fell back to
  `serde_json::from_str(mutations_json).unwrap_or_default()`: a malformed or
  version-mismatched `mutationsJson` payload became an empty `MutationsJson`
  rather than an error, so the WASM binding returned a normal-looking, fully
  re-parseable STEP file with none of the caller's attribute/property edits
  applied. There was no way to tell that result apart from "the caller genuinely
  passed no mutations" — the failure was indistinguishable from success.
  
  `export_step_json` now returns `Result<String, String>` (BREAKING for the Rust
  crate `ifc-lite-export`, its only caller is this crate's `exportStep` wasm
  binding) and the wasm binding throws (`exportStep: <message>`) on a malformed
  payload instead of swallowing it, matching `exportGlb`'s existing fail-closed
  contract on this same API. An empty `mutationsJson` string is unaffected and
  still exports with no mutations applied.
  
  No change to `exportStep`'s JS signature or its behavior on valid input.

### Minor Changes

- [#3111](https://github.com/LTplus-AG/ifc-lite/pull/3111) [`0ea7167`](https://github.com/LTplus-AG/ifc-lite/commit/0ea7167a6bd96d5b5e12e7e5a8c5615ab0b7c3b2) Thanks [@louistrue](https://github.com/louistrue)! - Share repeated shapes in the bounded (streaming) GLB assembler, and stream STEP export.
  
  Above the streaming threshold the assembler used to give up on rep-identity instancing, on the grounds that it "needs every occurrence co-resident". The vertex data does; the decision does not. `collate_refs` reads nothing off a mesh's geometry but its length, so what a group needs is an identity and a placement, and those fit in the plan the bounded path already keeps.
  
  Measured on a 1.05 GB building-services model, 320,688 elements, same machine and same binary shape either side:
  
  | | before | after |
  |---|---|---|
  | glTF | 1.82 GB | 1.14 GB |
  | meshes | 226,506 | 109,236 |
  | triangles | 32,273,344 | 19,778,131 |
  | peak RSS | 6.02 GB | 5.36 GB |
  | wall | 16.20 s | 15.95 s |
  
  Grouping follows `collate_refs` exactly: a rep identity whose occurrences disagree about vertex or index count goes out flat, all of it. That refusal is a safety property rather than an oversight, because `rep_identity` is only the RepresentationMap entity id for a mapped item, so two occurrences of one map clipped differently but landing on the same counts are a group whose members are not one shape.
  
  f32 output only. A quantized shared mesh carries a non-uniform dequant scale that cannot fold into a rotating placement without breaking `Matrix4.decompose`, so quantized output still goes out flat.
  
  Also adds `export_step_to_writer` to the `ifc-lite-export` Rust crate (it is not exposed through the wasm bindings, so npm consumers cannot call it), which emits each record as it is read instead of returning the whole file as a `String`. On a 1 GB model that removes a gigabyte of output from the peak. It buffers internally, so a caller passing a bare `File` does not pay two syscalls per record.
  
  Output is byte-identical for models with no shareable shapes.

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

### Patch Changes

- [#3102](https://github.com/LTplus-AG/ifc-lite/pull/3102) [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - CSV cell escaping now has one implementation per language
  
  `@ifc-lite/export` gains `escapeCsvCell` and `guardSpreadsheetFormula`. Every
  CSV writer in the SDK, CLI and MCP now calls them instead of carrying its own
  copy of the RFC 4180 quoting and the CWE-1236 spreadsheet formula-injection
  guard.
  
  Two behaviour changes come with that, in the copies that were behind:
  
  - The formula trigger is looked for **past** any leading invisible characters
    (Unicode `Cf` + `Z`: BOM, zero-width space, LTR mark, non-breaking space,
    U+2028/U+2029, ordinary spaces). The copies in the CLI, MCP and the SDK's
    CSV export tested it anchored at offset 0, so a crafted IFC value such as
    `﻿=HYPERLINK(...)` was exported unguarded.
  - Those invisibles are looked past, not deleted. The one hardened copy removed
    them, and its character class included U+0020, so leading spaces were stripped
    from exported cells — RFC 4180 §2.4 says spaces are part of the field.
  
  Cells with no leading invisible and no formula trigger are unchanged.
  
  The Rust exporter (`ifc_lite_export::csv_cell`) carries the matching
  implementation, and both are pinned to one shared table of test vectors so the
  two languages cannot drift apart.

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

- [#3007](https://github.com/LTplus-AG/ifc-lite/pull/3007) [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the native (Rust) merged/federated IFC exporter emitting duplicate GlobalIds.
  
  `export_merged_with_stats` (`rust/export/src/merged.rs`) only ID-offsets each
  subsequent model's STEP entity instance names (`[#123](https://github.com/LTplus-AG/ifc-lite/issues/123)`) and rewrites the
  `#`-references that point at them. `GlobalId` is a separate 22-character IFC
  GUID attribute on every `IfcRoot` entity, untouched by that offset. Federating
  two models that share an element -- the same file merged twice, a shared
  grid, a linked type -- emitted that element's GlobalId twice into one file, a
  spec violation independent of the exporter's other parity gaps (tracked in
  [#2951](https://github.com/LTplus-AG/ifc-lite/issues/2951)).
  
  Every model after the first is now checked for a GlobalId already emitted by
  an earlier model; a collision gets a fresh, deterministic GlobalId minted for
  it (seeded from the original id and the source model's index, so output is
  reproducible) rather than being written through unchanged. This mirrors the
  "keep + re-stamp" branch of `MergedExporter`'s GlobalId reconciliation in
  `packages/export/src/merged-exporter.ts` -- the branch that always applies
  here, since the Rust path does not yet do the unit/spatial unification that
  lets the JS path's other branch drop-and-remap a duplicate onto one shared
  instance instead. That unification work remains open under [#2951](https://github.com/LTplus-AG/ifc-lite/issues/2951); this change
  only removes the duplicate-GlobalId defect for the offsetting path Rust
  already has.

- [#3007](https://github.com/LTplus-AG/ifc-lite/pull/3007) [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the native (Rust) merged/federated IFC exporter's GlobalId-collision fix
  mistaking ordinary model strings for GlobalIds and corrupting them.
  
  `leading_guid` in `rust/export/src/merged.rs` identified an entity's GlobalId
  by scanning for the first quoted token anywhere on its STEP line, then
  excluding a fixed list of non-`IfcRoot` entity types whose first attribute is
  itself a string. Both parts were unsound: a non-rooted entity whose first
  attribute is not a string (e.g. `IFCMATERIALLAYER`, whose 4th attribute is
  `Name`) could still expose a later quoted string to the scan regardless of
  the denylist, and the denylist itself was missing several non-rooted types
  (`IFCMATERIALLAYER`, `IFCMATERIALLAYERSET`, and others). When that
  coincidentally 22-character, GlobalId-charset string collided with a real
  GlobalId already emitted, the exporter silently rewrote it -- corrupting
  ordinary model data such as a material layer's `Name`.
  
  GlobalId identification is now positional and type-checked instead: the
  quoted token must be the entity's true first attribute (only whitespace
  allowed between `(` and the quote), and the entity's type must actually
  derive from `IfcRoot`, checked against `rust/core`'s generated schema
  (`IfcType::is_subtype_of(IfcType::IfcRoot)`) rather than a hand-maintained
  denylist that can drift out of sync with it.

- [#3007](https://github.com/LTplus-AG/ifc-lite/pull/3007) [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the native (Rust) merged/federated IFC exporter still missing GlobalIds
  on older-schema (IFC2X3/IFC4) models after the recent GlobalId-misidentification
  fix.
  
  `leading_guid` in `rust/export/src/merged.rs` checks whether an entity's type
  derives from `IfcRoot` via `IfcType::is_subtype_of`, resolved against
  `rust/core`'s generated schema table -- which is generated from IFC4X3 only.
  A rooted entity type that exists in IFC2X3 and/or IFC4 but was dropped or
  renamed in IFC4X3 (`IFCPROXY`, `IFCDOORSTYLE`, `IFCWINDOWSTYLE`, the IFC4
  `*STANDARDCASE`/`*ELEMENTEDCASE` variants, and others -- 54 in total)
  resolves to `IfcType::Unknown`, which is never a subtype of anything, so its
  GlobalId was skipped entirely. Merging two such models sharing one of these
  entities (a shared door/window style, a shared `IFCPROXY`, etc.) emitted that
  GlobalId twice into one file -- the same defect the schema-derived check was
  meant to close, just on older files.
  
  `leading_guid` now also treats an `Unknown`-resolved type as rooted when it
  matches a small supplemental table of IFC2X3/IFC4-only rooted types (derived
  by diffing `@ifc-lite/data`'s per-schema entity tables against the
  IFC4X3-only generated schema). Anything genuinely unrecognised is still
  treated as non-rooted, so the corruption the misidentification fix closed
  stays closed.

- [#3095](https://github.com/LTplus-AG/ifc-lite/pull/3095) [`bea50bd`](https://github.com/LTplus-AG/ifc-lite/commit/bea50bd7bca7fdf69f01076ebb96a31b8e797a46) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Put the symbolic annotation/grid overlay in the same coordinate frame as the meshes it is drawn over.
  
  The symbolic extractor re-based its plan coordinates by the wrong component of the model RTC offset — the offset's Z (elevation) was subtracted along the northing axis — and never re-based the elevation it reports as `worldY` at all. Both mistakes are invisible for a model near the origin, where the offset is (0,0,0), and neither had test cover. For a georeferenced model the mesh pipeline re-bases every vertex by the whole offset, so annotations, dimension text, fill areas and grid bubbles were drawn a northing away from the building, at an elevation that no longer matched any storey; the plan view's grid section-clip compared that unshifted elevation against a re-based cut band, so the visible grid belonged to the wrong storey or to none.
  
  The offset now travels as one `RenderFrameRebase` with private components and two named conversions (`plan`, `elevation`) instead of two loose floats threaded through six modules, so no call site can reach for the wrong axis. The viewer half matches: the storey-table elevation that `buildParseResult` falls back to when a placement carries no Z is re-based to the same frame as the extractor's `worldY`, since both feed one set of buckets lifted into one scene.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The viewer's colour resolver no longer aborts the worker on a cyclic mapped
  item. `find_color_for_geometry` chased `IfcMappedItem ->
  IfcRepresentationMap -> MappedRepresentation.Items` with no depth cap and no
  visited set, and a three-entity file whose mapped representation lists the
  mapped item itself was enough to overflow the stack. The resolver runs while
  the browser batches GPU meshes, for every element with a representation in any
  file that carries geometry styles, and a Rust stack overflow aborts rather than
  raising a catchable panic, so the tab's worker died with no error to report.
  
  The chase is bounded in both dimensions, because a depth cap alone only trades
  the abort for a hang — `k` items each leading back into the cycle cost
  `O(k^depth)` decodes. It now stops at 32 hops — the same cap the
  mapped-item traversals in `ifc-lite-geometry`'s `router::processing` and
  `ifc-lite-processing`'s `element` use, which [#2873](https://github.com/LTplus-AG/ifc-lite/issues/2873) has since consolidated into
  one `MAX_MAPPED_ITEM_DEPTH` in `ifc-lite-core` that all three now import — and
  records the depth each item was explored at, so a cycle is broken while an item legitimately reached again from
  a shorter branch is still resolved — a plain visited set silently lost that
  item's authored colour.
  
  Nothing catchable surfaces at the bound: the resolver returns `None`, so the
  element renders in its fallback colour instead of its authored one. Geometry is
  unaffected — the router builds the mesh regardless — and the rest of the file
  resolves normally.

- [#2958](https://github.com/LTplus-AG/ifc-lite/pull/2958) [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Symbolic (2D) extraction no longer aborts the process on a cyclic or
  explosively branching representation-item graph. `extract_symbolic_item`
  followed file-supplied item references with no depth cap, no cycle guard and no
  work budget, so a self-referential item overflowed the stack — an abort rather
  than a catchable panic, killing the load outright.
  
  Three bounds now travel with the walk: a depth cap of 32, a path-scoped
  re-entry check that breaks cycles, and a budget of 200,000 revisits (first
  visits are free, since their number is bounded by the file; only revisits can
  fan out exponentially).
  
  The depth cap and the path guard drop the offending sub-tree and nothing else:
  those items produce no symbolic geometry, while the rest of the walk continues
  normally. The revisit budget is wider than a sub-tree — it is held per
  top-level representation item and never restored, so once it is exhausted every
  later revisit in that same walk returns early too, and legitimate geometry
  reached by a revisit after the cycle is lost with it. Cheap termination is
  exactly why the path guard is there, and
  `a_cycle_must_not_starve_the_geometry_that_follows_it` pins it. Each top-level
  item starts with a fresh budget, so the loss stops at that item's walk. A
  malformed file therefore loads with part of its 2D content missing rather than
  taking the process down.

- [#2987](https://github.com/LTplus-AG/ifc-lite/pull/2987) [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the Rust STEP writer (`ifc-lite-export`'s `step_text::escape`, used by `export_step`/`merged.rs`) writing non-ASCII characters as raw UTF-8 bytes instead of ISO 10303-21 `\X2\`/`\X4\` control directives — the same defect and fix as the TS-side `@ifc-lite/export`/`@ifc-lite/data` change. `ifc_lite_core::encode_ifc_string` already implemented the correct directive encoding. This change reimplements that encoding inline in the writer rather than calling it, so the two now agree but remain separate code paths.

- [#3103](https://github.com/LTplus-AG/ifc-lite/pull/3103) [`e43582b`](https://github.com/LTplus-AG/ifc-lite/commit/e43582b069007c6c2c932f6981743a80630fe217) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Carry `IfcAnnotationFillArea` hatching style across the WASM boundary instead of dropping it.
  
  `SymbolicRepresentationCollection::from_data` builds each fill with `SymbolicFillArea::new`, which defaults to unhatched, and never applied the style — so `has_hatching`, `hatch_spacing`, `hatch_angle`, `hatch_angle_secondary` and `hatch_line_width` were reset on every fill on the way to the browser. Both ends of that wire already handle hatching: the canonical `ifc_lite_processing::SymbolicFillArea` carries all five fields and round-trips them through the JSON path (including the NaN-as-`null` sentinel for an absent cross-hatch angle), and the viewer reads all five straight off this object in `apps/viewer/src/lib/overlay-parse/symbolic-flat.ts`. Only the converter in between forgot them, which contradicts its own doc comment's promise that the browser and the HTTP server produce identical symbol streams. `with_hatching`, the builder written for exactly this, had no caller anywhere in the tree.
  
  No rendering changes today: the extractor (`rust/processing/src/symbolic/fill.rs`) currently emits `has_hatching: false` unconditionally, so the drop was latent — it would have surfaced as "hatching works on the server, renders solid in the browser" the moment `IfcFillAreaStyleHatching` resolution was wired up on the extractor side. The absent secondary angle is routed back through `Option` rather than passed on as a bare NaN, so `0.0` (a real cross-hatch at 0 rad) stays distinguishable from "no cross-hatch".
  
  `from_data` moves to a sibling `symbolic_from_data.rs` alongside a new `symbolic_tests.rs` covering the whole conversion field by field — it is the one part of that file with a failure story of its own, and nothing but a test can see a hand-written transcription between two parallel struct families transpose a pair or leave a field behind.

## 5.0.0

### Major Changes

- [#2766](https://github.com/LTplus-AG/ifc-lite/pull/2766) [`0ed2582`](https://github.com/LTplus-AG/ifc-lite/commit/0ed2582b71973fa6d16307999ed2ea59f7a2db3f) Thanks [@louistrue](https://github.com/louistrue)! - BREAKING for the Rust crate `ifc-lite-export`: `GltfOptions` gains
  `tessellation_quality: TessellationQuality` and becomes `#[non_exhaustive]`.
  
  `GltfOptions` was an exhaustive struct with public fields, so adding a field
  already breaks every downstream struct literal. That is a major however it
  ships. Taking the break once and pairing it with `#[non_exhaustive]` makes it
  the last of its kind: every field added after this one is a minor. Build with
  `GltfOptions::default()` and the new `with_*` methods, which is the shape
  `ModelOptions` already uses, because `non_exhaustive` forbids every struct
  expression from outside the crate and `..Default::default()` is one of them.
  The fields stay public, so reading one or assigning to one still compiles.
  
  No JavaScript surface changes. `exportGlb` keeps its signature and its output
  is byte-identical, since the viewer's export states `Medium` explicitly. The
  major rides this package because the Cargo workspace version follows the
  highest npm version after `changeset version`, and that is what publishes the
  crates.

## 4.7.0

### Minor Changes

- [#2573](https://github.com/LTplus-AG/ifc-lite/pull/2573) [`33eb685`](https://github.com/LTplus-AG/ifc-lite/commit/33eb685de6c1578727587d87af5c3cd4a30a4122) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `clashIntersectionSolid` — the overlap VOLUME of a clashing pair, as a solid.

  Clash presentation today marks the contact _point_. A point cannot show how deep an overlap is, what shape it has, or which direction it runs. BIMcollab Zoom and Solibri instead draw the intersection volume as an opaque solid inside two ghosted parents, which reads at a glance. This is the engine half of that: given the world-space triangles of two clashing elements, return the mesh of their actual overlap.

  It runs on the existing pure-Rust exact CSG kernel — the same arrangement that cuts opening voids — through `BoolOp::Intersection`, which the kernel already implements. No new geometry code, and no need for the `A − (A − B)` derivation: intersection is a first-class kernel op. A new `ifc_lite_geometry::intersection_solid` wraps it; the wasm export is a thin binding over that.

  On demand, one pair per call. Nothing in the detection sweep touches it, so scan cost is unchanged. Measured on a road/bridge certification model via an internal test harness that enumerates 88 candidate pairs over a 48-element test-only allowlist (the CLI at defaults finds 50 clashes on the same model, with the shipped exclusions applied), one `intersection_solid` call costs a median of 0.59 ms and a max of 38.6 ms release-build; the max is a 264-triangle railing against a beam, and every pair not involving those railings is under 10 ms. Computing all 88 harness pairs eagerly would have cost 216 ms.

  Results carry f64 positions rather than the f32 the mesh pipeline uses elsewhere, because the caller reports a volume: on the analytic rotated-box oracle the f64 path returns exactly 9.375 m³ where the f32 round-trip returns 9.374999882.

  **The result is gated, and often absent.** The kernel snaps input coordinates to a `2^-16 m ≈ 15.26 µm` grid and treats faces inside `near_band_from_extent` as coplanar. Inside that band a thin overlap is resolved as a contact, not a solid, and the returned volume is _exactly 2/3_ of the truth — measured at world offsets 0, 10, 100 and 1000 m, at every tessellation. A −33 % solid is worse than no solid, because it looks plausible. So `intersection_solid` returns a solid only above 4× that band, where the volume is exact to f64, and otherwise reports why: `no-overlap`, `below-kernel-resolution` (with the measured thickness and the depth that would have been needed), `empty-operand` or `budget-exhausted`. Callers should keep the existing contact marker whenever `isSolid` is false.

  How often that happens is the honest headline. The CLI at defaults finds 50 clashes on the bridge model (8 of them `IfcBeam`×`IfcBeam`, all authored bearing details rather than coordination defects); the coverage breakdown below is not that number — it comes from the internal harness's 88 candidate pairs over its 48-element allowlist, which bypasses the shipped element adapter and applies no void/host or spatial-container exclusions. Of those 88 harness pairs, **30 yield a solid, 54 return `no-overlap` and 4 `below-kernel-resolution`**. The 54 are pairs whose interpenetration is below the snap grid; their reported sub-micron distances land on the `f32` ULP at each pair's coordinate magnitude, so they are quantization noise rather than a measured graze — not evidence either way of a coordination issue. For those, no intersection solid exists at this kernel's resolution and the viewer will fall back to the contact marker. The feature helps most where clashes are deep; the largest solid found was 0.0727 m³ between two crossing beams.

  **The gate is rotation-invariant for box pairs.** Its thickness measurement was originally taken against the world axes, which is only the penetration depth when the contact normal happens to be parallel to one — and a building grid rotated off the world frame is the common case, not the exception. Rotating the oracle's own 15–122 µm slab overlaps rigidly by an oblique angle (an isometry: the same overlap, the same answer required) made every one of them clear the gate, returning volumes of 36 % to 103 % of the truth and drifting with tessellation. The gate now measures along the pair's candidate contact normals, derived analytically from the operands' own face planes — the classical 15 OBB separating-axis candidates when both operands present a box frame — with the world axes always kept in the set, so the measure can only ever get stricter, never looser. For an operand that is not a box the set stays the world axes: that is conservative, not correct, and is documented as such in the code. On the bridge model every one of the 88 harness pairs returns a byte-identical outcome before and after, so this closes a reachable correctness hole without moving any number that was already right.

  Verified against an analytic oracle before any wiring: axis-aligned and rotated boxes with hand-derived expected volumes, asserted at 12, 48 and 192 triangles per operand (and at every mixed pair of those) so a tessellation-sampling artifact cannot pass — the failure mode a previous clash depth metric shipped with. Degenerate inputs are covered: coplanar touching faces, sub-micron grazes, disjoint pairs and empty operands all return a reason rather than a sliver or a crash.

### Patch Changes

- [#2536](https://github.com/LTplus-AG/ifc-lite/pull/2536) [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Replace the mesh-depth "measurement" with a real one, box-exact, for hard clashes.

  PR [#2536](https://github.com/LTplus-AG/ifc-lite/issues/2536) was held on review with a measured refutation: `TriMesh.maxPenetrationInto` (the `'mesh'`-labelled depth introduced by `clash-mesh-penetration-depth.md` / `clash-distance-provenance.md` in this same release) measures the distance from the nearest crossing-triangle VERTEX to the other solid's surface — an O(edge length) sampling artifact. On two 2x2x2 boxes overlapping exactly 1.5 m, tessellated at 12/48/192 triangles per element, it reported **0.03 / 0.50 / 0.07**, all labelled `'mesh'` — a sampling artifact that converges to 0 under retessellation, the opposite of what a depth metric should do, while the AABB estimate (labelled `'estimate'`) was the correct 1.5 m the whole time. The labelling had it backwards.

  This is fixed by removing `maxPenetrationInto` and replacing it with `obbPenetrationDepth` (`packages/clash/src/engine-ts/obb.ts`, `rust/clash/src/obb.rs`): when BOTH elements of a hard-clash pair are, within floating tolerance, rectangular boxes (`detectObb` — 3 mutually orthogonal face-normal families, 2 offset planes each, triangulation-independent), the reported depth is the minimum translation distance along a separating axis — the classical two-OBB penetration depth (Gottschalk), computed over the 15 canonical candidate axes (each box's 3 face normals plus the 9 pairwise cross products). This is provably exact for boxes, deterministic, and — because it is derived from the box's face-plane geometry rather than its triangulation — provably unchanged by retessellation; an analytic-oracle test suite (`obb.test.ts`, `tests.rs`) reproduces the maintainer's 0.03/0.50/0.07 numbers against the OLD metric, then asserts the NEW metric reports the true 1.5 m at all three tessellations, plus a 45°-rotated-box case with an independently-derived expected value and a barely-overlapping (5 mm) control.

  **This narrows what the engine claims to measure.** When either element is not a box, there is no certified box-box depth, and the pair falls back to the AABB estimate — labelled `'estimate'`, honestly, not `'mesh'`. This is a real, known regression relative to the removed probe for a handful of non-box shapes (e.g. a concave L-shaped member contained in another element): the reported depth goes back to being a bounding-box dimension rather than the shape's true penetration, exactly as it was before [#1866](https://github.com/LTplus-AG/ifc-lite/issues/1866), and the test suite (`boundaries.test.ts`, `engine.test.ts`, `tests.rs`) now documents this residual explicitly rather than hiding it behind an artifact that only looked right. A non-box depth metric — the maintainer's other suggested option, an intersection-volume-derived depth — is future work; the divergence-theorem machinery already used for the shape-signature work in this package is a plausible starting point, but deriving a _distance_ (not a volume) from it for non-convex solids needs its own design and did not fit in this correction.

  On a real model (AC20-FZK-Haus, 282 total distances across hard/clearance/touch), 9 pairs (3.2%) are now certified `'mesh'` (all box-box); the remaining 273 (96.8%) are `'estimate'`, numerically identical to the pre-[#1866](https://github.com/LTplus-AG/ifc-lite/issues/1866) baseline. This is a far smaller, more conservative change surface than the held PR's 71/282 relabelling, and none of the certified 9 can exhibit the sampling-artifact failure mode — the code path that produced it no longer exists.

  Both kernels changed identically (`obb.ts` / `obb.rs`, bit-identical `OBB_EPS = 1e-6` and axis-projection arithmetic), and the differential suite asserts `distanceKind` parity on every fixture. `TriMesh.distanceToSurface` and `containsPoint` are kept — they are exact, independently tested primitives, just no longer on this hot path.

  **Follow-up (review): a thin member piercing clean through another box was still mislabelled `'mesh'`, at up to 5.5x the true depth.** The box-box minimum translation distance is the wrong quantity for a through-penetration (a duct through a wall, a beam through a slab): it is dominated by the piercing member's own extent along the shared axis, not by the material actually crossed. A 0.4x0.4x2 m duct centred through a 5.0x0.2x3.0 m wall reported **1.1 m** (the duct's own half-length plus the wall's half-thickness) where the true wall thickness is **0.2 m** — and, unlike the pre-[#2536](https://github.com/LTplus-AG/ifc-lite/issues/2536) estimate, it carried the `'mesh'` label a coordinator would trust. `isThroughPenetration` (`obb.ts` / `obb.rs`) now detects this shape — one box's cross-section strictly inside the other's footprint along a shared axis, extending past it on both ends — and declines to certify it, falling back to the AABB estimate exactly as before [#2536](https://github.com/LTplus-AG/ifc-lite/issues/2536) existed. Only attempted when the two boxes share a common frame (every axis of one parallel to an axis of the other); at a generic relative rotation the box-box MTD is unchanged. Also closed: `detectObb` could certify a non-watertight mesh (e.g. a slab exported without its top face) as a zero-thickness box, because a face family whose triangles are all coplanar passed the 2-plane test with no positive extent — a positive-extent guard now rejects it.

  **Follow-up (review): the cross-axis degeneracy guard is now scale-relative, not absolute.** `obbPenetrationDepth` rejected a near-degenerate cross-product candidate with an absolute `len > 1e-6` test and divided by any accepted `len` unconditionally. At large operand scale that absolute cutoff fails in both directions, verified against an exact-rational-arithmetic oracle over all 15 candidates: for two 2000 km near-parallel beams meeting edge-to-edge, the dropped common normal IS the minimum-translation axis, so the min over the remaining axes reported a certified 0.45 m depth for a 0.02 m edge contact (22x); and a disjoint pair of the same beams reported a 0.055 m penetration because the only separating axis of the 15 was the dropped one. Each candidate's verdict now carries a noise bound derived from the operands themselves (the summed half-extents of both boxes plus the center offset, times `8 * EPS / len` - the projection error the `1/len` normalisation can amplify); a verdict inside its own band is skipped, which in a separating-axis test is the conservative direction (skipping a candidate can only fail to find a separation, never invent one), and a verdict outside the band is kept whatever `len` is. Identical change in both kernels (`obb.ts` / `obb.rs`), pinned by mirrored beam fixtures that fail on the old guard with bit-identical wrong values in TS and Rust.

- [#2598](https://github.com/LTplus-AG/ifc-lite/pull/2598) [`2421442`](https://github.com/LTplus-AG/ifc-lite/commit/2421442363c5adf39d9405bf7a0e16b72adc73d1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix half-space plane clipping (`IfcHalfSpaceSolid`/`IfcPolygonalBoundedHalfSpace`
  subtracts, layered-material band splitting) dropping or misclassifying geometry far
  from the model origin. `ClippingProcessor` classified each triangle vertex against
  the clip plane with a fixed `epsilon = 1e-6`, while mesh vertices are f32-native
  and the plane is f64 end to end. The two callers work in different frames — the
  half-space path clips inside `BooleanProcessor::process`, in the representation
  item's local, pre-scale, file-unit coordinates (the plane decoded in f64 from
  `IfcAxis2Placement3D` before `apply_placement` or unit scaling run), whereas the
  layered-material path clips an already-scaled, already-placed mesh against
  interface planes built in metres — but the f32/f64 mismatch is the same in both.
  Once a coordinate passes
  16 m from the origin, the f32 rounding step exceeds that fixed epsilon, so a
  vertex meant to sit exactly on the plane (e.g. a cut
  flush with a box face) could land on the wrong side of it — non-monotonically, since
  it depends on which way the rounding lands rather than on distance alone. A unit-box
  flush cut at 1e-6 lost its entire cross-section at a 100.7 m offset and again at a
  50000.7 m offset, while surviving at 1000.7 m and 5000.7 m in between.

  `clip_mesh` now scales the classification epsilon to the coordinate magnitude of the
  **mesh being clipped** (`2⁻²²`, the f32 ULP fraction), floored at the original `1e-6`
  constant. Only the mesh contributes: the plane is f64 end to end and carries no
  rounding noise, and its stored point is an arbitrary representative of the plane, so
  letting it size the tolerance would make two descriptions of the same half-space clip
  differently. The magnitude is tracked **per axis** and projected onto the clip plane's
  own unit normal — `eps(n) = max(1e-6, |nₓ|·noiseₓ + |n_y|·noise_y + |n_z|·noise_z)` — rather
  than collapsed to a single max over all three axes. The tolerance is compared against
  a signed distance measured along one normal, so each coordinate's rounding noise
  enters it weighted by that axis's normal component, and an axis orthogonal to the
  normal contributes nothing. A max over all axes instead sizes the tolerance to the
  operand's distance from the local origin along whichever axis happens to be largest,
  even when that axis is irrelevant to the plane being tested: a site-offset model at
  x = 1e6 mm clipped by a horizontal plane through a wall spanning z = 0..3000 mm got
  0.238 mm where the real f32 rounding step at that z is 2.4e-4 mm — about 1000x too
  loose on the only axis that matters, letting genuinely separated geometry classify
  as on-plane. Same formulation as `ProjectedPlaneEps`/`epsForPlane` in
  `@ifc-lite/clash`'s contact narrow phase.

  Note the projected form is not uniformly tighter than a max over axes: for a unit
  normal the weighted sum is bounded by `√3 · max` and reaches it for a body-diagonal
  normal, so such a plane gets a `√3`-looser tolerance. That is the correct worst case
  when all three axes' rounding errors align. The tolerance is also invariant under
  negating the plane normal (each component enters as `|nᵢ|`), which the layered path
  depends on: it clips one remainder with `+n` and `-n` and welds the two halves, so a
  direction-dependent epsilon would leave a gap or an overlap at every material
  interface. Evidence for all of the above is
  synthetic (constructed box/slab/triangle fixtures at the stated offsets); no corpus
  model has been shown to change output as a result.

  Two things deliberately left alone. `ClippingProcessor::clip_triangle` — public API
  with no in-tree production caller — keeps the flat `1e-6`, so external callers of
  that entry point still get the pre-fix tolerance until it is migrated. And the floor
  is still a raw constant never rescaled by `unit_scale`, so its physical size depends
  on the caller's frame; below the ~4.19-unit crossover where the floor rather than the
  projected term wins, a metre-authored and a millimetre-authored file can pick
  epsilons differing by `4.194 / E` for a real-world amplitude of `E` metres (~4x at
  1 m, ~42x at 0.1 m, unbounded as `E` shrinks). Both sides stay sub-micrometre.
  Rescaling that floor is its own change with its own corpus evidence.

  This does not reuse the exact CSG kernel's `near_band_from_extent` helper
  (`kernel::mesh_bridge`): that helper's floor is `8·SNAP_GRID` ≈ 1.22e-4, sized for
  its own snap grid, and its scaling term only exceeds that floor past ~512 m — so for
  ordinary building-scale models it would have replaced the old `1e-6` with a flat
  122x-looser epsilon everywhere, not a magnitude-proportional one.

- [#2681](https://github.com/LTplus-AG/ifc-lite/pull/2681) [`f5c96c5`](https://github.com/LTplus-AG/ifc-lite/commit/f5c96c581eebfcc627be96de0670c9540b61623f) Thanks [@louistrue](https://github.com/louistrue)! - Fix the exact CSG kernel welding genuinely separate surfaces together in models
  placed far from the project origin. The kernel's near-coplanar band
  (`near_band_from_extent`) sized itself from ONE scalar extent, the max
  |coordinate| over all three axes of both operands, and then compared that band
  against a PERPENDICULAR distance to a specific plane. A signed plane distance is
  `dot(v - p, n)`, so each axis's f32 rounding noise enters it weighted by that
  axis's normal component and an axis orthogonal to the normal contributes
  nothing; collapsing to the max therefore sized the band from an axis the plane
  never sees.

  A georeferenced model 10 km out in X, cut by a Z-normal plane, got a ~2.4 mm
  band derived entirely from the X magnitude where the real f32 rounding step in Z
  is the ~122 um floor. Surfaces a genuine 2 mm apart fell inside it, were
  reconciled as flush, and thin cuts collapsed: the same 2 mm recess that cuts
  correctly at the origin returned the uncut slab 10 km out (volume
  0.3000030517580399 instead of 0.29968), i.e. the recess vanished from the
  result.

  The band is now kept PER AXIS and projected onto the plane's own normal,
  `sum_i |n_i| * extent_i * 2^-22`, floored at the unchanged `8 * SNAP_GRID` snap
  scatter envelope. This is the formulation already adopted for the CSG clipper's
  plane epsilon (`csg/plane_eps.rs`), the clash narrow phase
  (`packages/clash/src/contact/narrow-phase.ts`) and the section cutter
  (`packages/drawing-2d/src/section-cutter.ts`), not a fourth one. Comparisons are
  made in the `|n|`-scaled space, so no normal is normalised and no square root is
  taken: determinism (byte-identical native == wasm) is unchanged, as is behaviour
  at the origin.

- [#2536](https://github.com/LTplus-AG/ifc-lite/pull/2536) [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add the `distanceKind` getter to `ClashRunResult` (`rust/wasm-bindings/src/api/clash.rs`) that `@ifc-lite/clash`'s wasm engine reads.

  Without this changeset `@ifc-lite/clash` would publish depending on `@ifc-lite/wasm: workspace:^`, which npm can satisfy with a pre-existing `@ifc-lite/wasm` build that lacks the getter — `wasm-kernel.ts` would then read `undefined` off the result and throw reading an out-of-range index, on the first clash. This bumps `@ifc-lite/wasm` alongside `@ifc-lite/clash` so the published dependency range only ever resolves to a build that has the field.

## 4.6.0

### Minor Changes

- [#2574](https://github.com/LTplus-AG/ifc-lite/pull/2574) [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `clashIntersectionSolid` — the overlap VOLUME of a clashing pair, as a solid.

  Clash presentation today marks the contact _point_. A point cannot show how deep an overlap is, what shape it has, or which direction it runs. BIMcollab Zoom and Solibri instead draw the intersection volume as an opaque solid inside two ghosted parents, which reads at a glance. This is the engine half of that: given the world-space triangles of two clashing elements, return the mesh of their actual overlap.

  It runs on the existing pure-Rust exact CSG kernel — the same arrangement that cuts opening voids — through `BoolOp::Intersection`, which the kernel already implements. No new geometry code, and no need for the `A − (A − B)` derivation: intersection is a first-class kernel op. A new `ifc_lite_geometry::intersection_solid` wraps it; the wasm export is a thin binding over that.

  On demand, one pair per call. Nothing in the detection sweep touches it, so scan cost is unchanged. Measured on a road/bridge certification model via an internal test harness that enumerates 88 candidate pairs over a 48-element test-only allowlist (the CLI at defaults finds 50 clashes on the same model, with the shipped exclusions applied), one `intersection_solid` call costs a median of 0.59 ms and a max of 38.6 ms release-build; the max is a 264-triangle railing against a beam, and every pair not involving those railings is under 10 ms. Computing all 88 harness pairs eagerly would have cost 216 ms.

  Results carry f64 positions rather than the f32 the mesh pipeline uses elsewhere, because the caller reports a volume: on the analytic rotated-box oracle the f64 path returns exactly 9.375 m³ where the f32 round-trip returns 9.374999882.

  **The result is gated, and often absent.** The kernel snaps input coordinates to a `2^-16 m ≈ 15.26 µm` grid and treats faces inside `near_band_from_extent` as coplanar. Inside that band a thin overlap is resolved as a contact, not a solid, and the returned volume is _exactly 2/3_ of the truth — measured at world offsets 0, 10, 100 and 1000 m, at every tessellation. A −33 % solid is worse than no solid, because it looks plausible. So `intersection_solid` returns a solid only above 4× that band, where the volume is exact to f64, and otherwise reports why: `no-overlap`, `below-kernel-resolution` (with the measured thickness and the depth that would have been needed), `empty-operand` or `budget-exhausted`. Callers should keep the existing contact marker whenever `isSolid` is false.

  How often that happens is the honest headline. The CLI at defaults finds 50 clashes on the bridge model (8 of them `IfcBeam`×`IfcBeam`, all authored bearing details rather than coordination defects); the coverage breakdown below is not that number — it comes from the internal harness's 88 candidate pairs over its 48-element allowlist, which bypasses the shipped element adapter and applies no void/host or spatial-container exclusions. Of those 88 harness pairs, **30 yield a solid, 54 return `no-overlap` and 4 `below-kernel-resolution`**. The 54 are pairs whose interpenetration is below the snap grid; their reported sub-micron distances land on the `f32` ULP at each pair's coordinate magnitude, so they are quantization noise rather than a measured graze — not evidence either way of a coordination issue. For those, no intersection solid exists at this kernel's resolution and the viewer will fall back to the contact marker. The feature helps most where clashes are deep; the largest solid found was 0.0727 m³ between two crossing beams.

  **The gate is rotation-invariant for box pairs.** Its thickness measurement was originally taken against the world axes, which is only the penetration depth when the contact normal happens to be parallel to one — and a building grid rotated off the world frame is the common case, not the exception. Rotating the oracle's own 15–122 µm slab overlaps rigidly by an oblique angle (an isometry: the same overlap, the same answer required) made every one of them clear the gate, returning volumes of 36 % to 103 % of the truth and drifting with tessellation. The gate now measures along the pair's candidate contact normals, derived analytically from the operands' own face planes — the classical 15 OBB separating-axis candidates when both operands present a box frame — with the world axes always kept in the set, so the measure can only ever get stricter, never looser. For an operand that is not a box the set stays the world axes: that is conservative, not correct, and is documented as such in the code. On the bridge model every one of the 88 harness pairs returns a byte-identical outcome before and after, so this closes a reachable correctness hole without moving any number that was already right.

  Verified against an analytic oracle before any wiring: axis-aligned and rotated boxes with hand-derived expected volumes, asserted at 12, 48 and 192 triangles per operand (and at every mixed pair of those) so a tessellation-sampling artifact cannot pass — the failure mode a previous clash depth metric shipped with. Degenerate inputs are covered: coplanar touching faces, sub-micron grazes, disjoint pairs and empty operands all return a reason rather than a sliver or a crash.

## 4.5.1

### Patch Changes

- [#2539](https://github.com/LTplus-AG/ifc-lite/pull/2539) [`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the wasm panic hook so it actually survives `new IfcAPI()`: every realm was constructing an
  `IfcAPI` before doing any work, and `IfcAPI::new()` called `console_error_panic_hook::set_once()`
  directly — which owns its own `Once` and unconditionally replaces whatever panic hook is currently
  installed. That silently overwrote the panic-location-stashing hook installed at module init,
  so `globalThis.__ifclite_wasm_panic` was never written and the source-location attribution added
  for [#2527](https://github.com/LTplus-AG/ifc-lite/issues/2527) was inert in production. `IfcAPI::new()` now calls the crate's own idempotent
  `set_panic_hook()`, which no-ops if the stashing hook is already installed.

  This is a runtime behavior change for the published `@ifc-lite/wasm` package: every uncaught Rust
  panic now stashes `{ location, at }` on the realm's JS global (source location only, sanitised of
  build-machine paths — never the panic message) for the duration of the panic hook's lifetime, where
  downstream consumers (the viewer's error tracking) can read and consume it.

## 4.5.0

### Minor Changes

- [#2579](https://github.com/LTplus-AG/ifc-lite/pull/2579) [`6d09c4a`](https://github.com/LTplus-AG/ifc-lite/commit/6d09c4a768a9caa1600fb6db38d0e80ec8051aee) Thanks [@louistrue](https://github.com/louistrue)! - `splitMeshByZones(positions, indices, zones, footprints?, footprintCounts?)` cuts one element into one closed solid per location zone, plus the remainder (issue [#2508](https://github.com/LTplus-AG/ifc-lite/issues/2508) item 2).

  Everything is in the caller's frame, and positions cross as f64: the split's whole value over an AABB estimate is exactness, and an f64 to f32 round trip at the boundary would put a crack back into every shared zone plane. A zone is an oriented box by default, or a vertical prism when its `footprintCounts` entry is non-zero.

  Each result carries its own enclosed volume, and the handle carries `sumErrorRel` - how far the pieces are from summing to the whole. That is the invariant the issue puts above every other for this feature, and it is exposed rather than enforced: the expected cause of a failure is zones that overlap each other, and a number the caller can show beats a silent refusal.

## 4.4.1

### Patch Changes

- [#2556](https://github.com/LTplus-AG/ifc-lite/pull/2556) [`b10224f`](https://github.com/LTplus-AG/ifc-lite/commit/b10224f6541212227fc011ba1184fd52ad206447) Thanks [@mpancera](https://github.com/mpancera)! - Write the IFCX header version under `ifcxVersion`, so exported files can be read back. The Rust IFC5 exporter emitted `header.version`, but readers look for `header.ifcxVersion` — the key buildingSMART's own reference files use and the one `@ifc-lite/ifcx` requires. Every file `ifc-lite export --format ifcx` produced was therefore rejected by our own parser with "Invalid IFCX file: missing or invalid header.ifcxVersion", which also meant an exported file could not be opened in the viewer. Every other IFCX writer in the repo (the TS `ifc5-exporter`, `packages/ifcx`'s writer, the layer-stack publish path) already used `ifcxVersion`; the Rust exporter was the only outlier. Verified by changing only that header key on an exported file, leaving the rest of the document untouched: it goes from rejected to parsed.

## 4.4.0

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

## 4.3.1

### Patch Changes

- [#2068](https://github.com/LTplus-AG/ifc-lite/pull/2068) [`d85ef9b`](https://github.com/LTplus-AG/ifc-lite/commit/d85ef9bb725843f682463496e7a8f2d2ab9b83f1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop dropping the geometry of an `IfcMappedItem` nested inside another mapped item's representation.

  `process_mapped_item_cached` walked the items of a `RepresentationMap`'s mapped representation and `continue`d past every item that was itself an `IfcMappedItem`, as a guard against unbounded recursion on a malformed model. The nested item's geometry contributed nothing, silently: the map's cached source mesh held only its direct solids.

  Its sibling walker `collect_submeshes_from_item_inner` — the per-style sub-mesh path the viewer takes for a normal occurrence — has always recursed into nested mapped items, bounded by `MAX_MAPPED_ITEM_DEPTH` plus a per-walk visited set. So the same file rendered differently depending on which of the two walkers processed it. Paths in the shipping product that take the cached one:

  - Type-product geometry (`IfcTypeProduct` `RepresentationMaps` with no instantiating occurrence, [#957](https://github.com/LTplus-AG/ifc-lite/issues/957)/[#961](https://github.com/LTplus-AG/ifc-lite/issues/961)). The type's own items are walked directly and a mapped item among them is processed, but a mapped item nested one level deeper inside it was dropped, so part of the type's body was missing from the render and from every export fed by it.
  - Void cutters and the void probes. An `IfcOpeningElement` whose body is a mapped representation is meshed through this path to build the cutter; a nested mapped item inside the map left the cutter truncated or empty, so the opening was cut short or not cut at all and the host rendered solid.

  - The whole-element fallback. When the sub-mesh walker yields nothing for an element, meshing falls back to `process_element`, which walks representation items through this path.

  The cached path now recurses like its sibling, under the same `MAX_MAPPED_ITEM_DEPTH` cap and a visited set, so a cyclic or absurdly deep mapped-item chain still terminates instead of overflowing the stack. The recursive result is already unit-scaled with its own `MappingTarget` applied, so composing the outer level's transform over the merge reproduces the nesting algebra the sub-mesh walker applies per sub-mesh.

  When one of those bounds does cut a walk short, the mesh it produces is no longer published to the model-wide source cache. That cache is keyed on the `IfcRepresentationMap` id alone, but with recursion a source's mesh also depends on the depth at which the walk reached it — a source first met near the cap loses everything below it, and caching that would serve the short mesh to a later occurrence that entered at depth 0 and would otherwise walk the whole chain. The existing guard could not catch this: a depth-truncated mesh is non-empty and trips no CSG budget. Sources whose walk ran to completion are cached exactly as before.

## 4.3.0

### Minor Changes

- [#1988](https://github.com/LTplus-AG/ifc-lite/pull/1988) [`e4782e8`](https://github.com/LTplus-AG/ifc-lite/commit/e4782e8362c0899d0df1070d5eafb70ef18481b6) Thanks [@louistrue](https://github.com/louistrue)! - `MeshCollection.geometryAabbValues`: per-entity world bounding boxes from the geometry-hash pass.

  A new read-only member on the committed type surface (`packages/wasm/pkg/ifc-lite.d.ts`), so this is additive public API. Nothing was removed or renamed.

  Six `f64` per entry, `[minX, minY, minZ, maxX, maxY, maxZ]`, in `geometryHashIds` order — entry `i` occupies `[6*i, 6*i+6)`, so the array is always exactly `6 * geometryHashCount` long. An entity with a hash but no box reserves its six slots as `NaN` rather than shortening the array, which would mis-attribute every later entry. Populated only when `IfcAPI.setComputeGeometryHashes()` is on, the same switch that gates the hashes; empty otherwise, so nothing is computed when the diff feature is off.

  The box is in the WebGL Y-up frame, like every other box, position, origin and placement crossing this boundary. It carries absolute world coordinates (the file's RTC folded back in) while `positions` are RTC-relative, so a consumer comparing the two folds `rtcOffset*` in. See `docs/api/wasm.md`.

  Why: a changed geometry hash conflates _moved_, _reshaped_ and _re-tessellated_ into one bit, which is what makes the diff engine's `moved` match kind a guess. The box separates them — same extent at a new centre is a move, a different extent is a reshape, an identical box with a different hash is retriangulation.

  Two companions ship alongside it, same switch, same index-parallel rule, same NaN-means-absent convention: `MeshCollection.geometryVolumeValues` (enclosed volume in m³) and `MeshCollection.geometryClosureFlags` (packed topology verdict). A divergence-theorem volume needs a closed, consistently wound surface, so a volume is emitted ONLY where the entity produced exactly one segment and that segment was exactly one closed, orientable component — `NaN` otherwise, which is roughly a third of entities by design. The flags name which clause failed (bit 0 closed, 1 orientable, 2 single component, 3 one segment; `0x0F` is exactly the set carrying a volume), because a refusal without a reason is not actionable. A clear bit means NOT PROVED rather than proved-false: an element whose mesh was edited after the verdict was taken (the f32-collapse degenerate backstop drops triangles, which opens their neighbours) has bits 0-2 retracted and ships no volume.

### Patch Changes

- [#1977](https://github.com/LTplus-AG/ifc-lite/pull/1977) [`59792cc`](https://github.com/LTplus-AG/ifc-lite/commit/59792cc7d15bba68708a88475861f499f7b15647) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Skip the content-dedup signature walk on large single-instance faceted BREPs ([#1909](https://github.com/LTplus-AG/ifc-lite/issues/1909)). A model consisting of one large `IfcFacetedBrep` took ~30 s to reach geometry where web-ifc does open + geometry in ~2.85 s. The cost was not exact arithmetic — a faceted BREP never enters the exact kernel — but a duplicate full traversal: `item_dedup_key` walked every face, bound, loop and point to build a dedup key, mirroring the mesher's own traversal, for a key that cannot pay off when there is exactly one instance.

  `item_dedup_key` now skips the signature walk for an `IfcFacetedBrep` above `FACETED_BREP_DEDUP_FACE_LIMIT` (20,000 faces), determined from the shell reference and face-list length without decoding any points.

  Dedup and GPU instancing are **not** disabled for large repeated geometry — only the pre-mesh, item-level cache is skipped. `get_or_cache_by_hash` (post-mesh, sampled, O(1) in mesh size) and `direct_rep_identity` still run, so two structurally identical large BREPs still mesh identically and still share a `rep_identity`. That is asserted by test rather than reasoned about, since trading a load-time win for a rendering regression would be a bad bargain. What is genuinely lost is the mesh-skip-on-cache-hit optimisation for a >20k-face item that really is duplicated.

  Measured with a deterministic counter rather than wall-clock: on a synthetic 980,000-face BREP, dedup on did 5,880,000 point-cache accesses against 2,940,000 with it off — exactly 2.00× — and 1.00× after the fix.

  An end-to-end suite verdict **cannot** be produced for this change and none is claimed: the largest BREP across all 163 fixtures is 8,848 faces, so nothing in the corpus crosses the gate, and a base-vs-branch A/B swings with run order. That finding, and the instruction not to repeat the experiment, are recorded in the perf lever ledger. The 20,000 threshold is a judgement call chosen an order of magnitude clear of realistic repeated parts (connection plates and bolts run to low hundreds of faces), not a measured optimum.

- [#2025](https://github.com/LTplus-AG/ifc-lite/pull/2025) [`40e9c59`](https://github.com/LTplus-AG/ifc-lite/commit/40e9c5931fab27b0de05655e08804562dd794389) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the world geometry hash invariant to `IfcRelVoidsElement` statement order ([#2019](https://github.com/LTplus-AG/ifc-lite/issues/2019)).

  Each host's opening list was accumulated in file order (and extended in hashmap-iteration order during aggregate propagation), then subtracted sequentially by the void CSG kernel. Sequential cuts are not associative — every pass snaps f64 to f32 — so two exports of the same design that differ only in the order of their `IFCRELVOIDSELEMENT` statements produced numerically different, geometrically equivalent meshes, and therefore different world geometry hashes for walls, wall standard cases and coverings.

  Since that hash is the "did this element's shape or position change" signal, a re-export that merely reordered statements reported a false _changed_ in Compare. Opening lists are now sorted by express id before the cut.

  What this buys, precisely: the hash is stable under any reordering that preserves express ids — which is what [#2019](https://github.com/LTplus-AG/ifc-lite/issues/2019) measured — and under a monotone renumber such as a merge offset, since neither changes the openings' relative order. It is **not** stable under an arbitrary id permutation: if a re-export renumbers two openings so their relative order flips, the sorted sequence changes and the hash moves with it. Express ids are themselves a property of the byte layout, so this narrows the dependency rather than removing it. Surviving a cross-tool re-export needs an id-independent canonical key — opening GlobalId, or a geometric key — which is worth its own issue.

  Note for consumers treating the hash as a stable content address: elements whose `IFCRELVOIDSELEMENT` statements were not already in ascending express-id order hash differently once, after which the value is stable under the reorderings above. Measured against the committed corpus that is 283 of 5,577 voided hosts, roughly 5%.

- [#1970](https://github.com/LTplus-AG/ifc-lite/pull/1970) [`af869bd`](https://github.com/LTplus-AG/ifc-lite/commit/af869bd6c8133d8d13c9d62edecf04c37baa0245) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Render geometry attached to any representationless spatial container, not just `IfcBuilding` ([#1910](https://github.com/LTplus-AG/ifc-lite/issues/1910)). [#1969](https://github.com/LTplus-AG/ifc-lite/issues/1969) exempted `IfcBuilding` class-wide, which covers terrain/DGM exports that hang an `IfcShellBasedSurfaceModel` off the building. A DGM attached to an `IfcBuildingStorey` — or to any other container still blocked by name — still rendered nothing.

  The exception is instance-level rather than class-level: a spatial container is admitted **only when that specific instance's `Representation` attribute is non-null**. Containers normally carry a null representation, so every file that works today takes the byte-identical prior path; the gate only permits a job that the overwhelmingly common case never creates.

  Applied at all three discovery paths, which is the part that had to be got right: the serial scanner, the sharded column classifier (`buildPrePassStreamingSharded` supplies precomputed class columns and never consults the serial branch), and `combined_pre_pass` behind `buildPrePassOnce`. Missing any one of them would have produced geometry that renders under some load paths and not others — and on the sharded path, behaviour varying with how many workers the browser spun up. `scan_shard_classified`'s class bytes stay byte-identical to the serial classification for every entity outside the exception, preserving the sharded-merge guarantee.

  Geometry hashes are untouched: `geom_hash` is deliberately RTC-invariant and all 9 of its tests pass unchanged, so no determinism manifest moves.

  **This renders geometry that was previously skipped, so some models will draw more than before and take longer doing it.** That is the point of the change, but it is a behaviour change and not only a bug fix. The committed `AB22.ifc` infrastructure fixture is the worked example: it carries ten `IfcFacilityPart` entities — roadway, shoulders, roadside parts — and every one has a non-null `Representation`. All ten were silently skipped before and are now meshed. For identical input its clash count goes from 19 to 75, the 56 new pairs all involving the newly-meshed road surfaces, and the model takes roughly twice as long to process (measured ~180-205 ms before, ~380-450 ms after).

  Files whose spatial containers carry no representation — the overwhelmingly common case — are unaffected and take the byte-identical prior path. But an infrastructure model that hangs geometry off `IfcFacilityPart`, which is exactly the shape this change exists to support, will render more and cost more.

  The per-entity cost of the gate itself is one memoised name lookup plus, only for the handful of names that pass it, one attribute-presence scan; that part is not measurable against run-to-run noise. The cost above is the meshing of geometry that should always have been drawn.

- [#1990](https://github.com/LTplus-AG/ifc-lite/pull/1990) [`c868444`](https://github.com/LTplus-AG/ifc-lite/commit/c868444e94348a34cbea2b130968a6c7affc474e) Thanks [@louistrue](https://github.com/louistrue)! - fix(geometry): apply `IfcRepresentationMap.MappingOrigin`, and fix the operator frame/scale gaps around it

  An `IfcMappedItem`'s transform is `MappingTarget · MappingOrigin`: the mapped
  items are authored in the mapping source's coordinate system, whose placement
  inside the map IS `MappingOrigin` (attribute 0), so it composes innermost — the
  same order IfcOpenShell uses. The mesh path never read that attribute at all: it
  resolved the map straight to its `MappedRepresentation` and applied only the
  `MappingTarget` operator. Any map with a non-identity origin therefore placed
  every occurrence at the wrong spot, and because the origin sits INSIDE the
  target, a scaling target multiplied the error (a `Scale = 1000` target turns a
  1 mm origin offset into a 1 m miss). Both mapped-item paths (the single-mesh
  `process_mapped_item_cached` and the per-style sub-mesh collector), the void
  fast-path probes, and the 2D drawing profile extractor now compose it; the 2D
  symbolic path already did, which is where the composition order is pinned.

  The void probes had been deferring any non-identity-origin opening to the exact
  kernel _specifically because_ the mesh path dropped the origin, to keep the fast
  path bit-consistent with the rendered geometry. They now compose the origin
  themselves and keep the fast path.

  Three smaller defects in the same operator code, found while confirming the
  above:

  - `IfcCartesianTransformationOperator2DnonUniform` keeps `Scale2` at attribute 4
    (the 2D forms have no `Axis3`), but the parser read the 3D layout: `Scale2`
    came from the nonexistent attribute 5, so Y silently fell back to the X scale,
    and attribute 4 (a REAL) was fed to the `Axis3` direction parse.
  - `Axis2` was never read. A mirroring frame — `Axis2` anti-parallel to
    `Axis3 × Axis1`, which some exporters write — was silently un-mirrored into a
    right-handed one. `Axis2` is now honoured via `IfcSecondProjAxis` semantics
    (projected perpendicular to Z and X). An `Axis2` that AGREES with the
    right-handed frame keeps the exact cross-product bits, so output for every
    well-formed operator is bit-identical.
  - The 2D drawing profile extractor ignored `Scale2`/`Scale3` entirely, so a
    non-uniform operator collapsed to its X scale on all three axes there while
    the 3D mesh honoured them, and the symbolic 2D path dropped `Scale` outright
    (a metre-authored map instantiated at `Scale = 1000` into a millimetre model
    drew its plan symbols 1000x too small while the 3D mesh was correct).

  No fixture in the corpus changes: all 51,662 `IfcRepresentationMap` records
  across the 63 test models carry an identity `MappingOrigin`, and every operator
  in them is uniform with a consistent `Axis2`.

- [#2028](https://github.com/LTplus-AG/ifc-lite/pull/2028) [`8967a03`](https://github.com/LTplus-AG/ifc-lite/commit/8967a033704a7edbb03140291df7a8536d3dd892) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the 2D symbolic transform (floor-plan / annotation rendering) to represent a mirroring `IfcMappedItem` MappingTarget ([#1994](https://github.com/LTplus-AG/ifc-lite/issues/1994)). `Transform2D` (`rust/processing/src/symbolic/transform.rs`) stored its linear block as a `(cos_theta, sin_theta)` similarity — rotation + uniform scale + translation — which has no reflection component, so a MappingTarget whose `Axis2` disagrees with the right-handed perpendicular of `Axis1` drew its plan symbols un-mirrored while the 3D mesh path (fixed in [#1990](https://github.com/LTplus-AG/ifc-lite/issues/1990)) mirrored correctly. `Transform2D` now carries a full 2x2 linear block (`m00, m01, m10, m11`), and `parse_cartesian_transformation_operator` derives handedness from `Axis2` the same way `router/transforms/operator.rs` does for the 3D path, so both paths agree.

  Non-mirroring geometry (rotation, uniform scale, translation, identity) is bit-equivalent to before. Text/annotation glyphs stay non-mirrored under a mirroring transform by construction: their direction reads only the local X-axis column, which a mirroring `Axis2` never touches.

  Impact is low — no model in the 63-model test corpus carries a mirroring operator — so this is a correctness fix demonstrated by a hand-authored fixture, not an observed rendering failure.

## 4.2.2

### Patch Changes

- [#1969](https://github.com/LTplus-AG/ifc-lite/pull/1969) [`8793ffd`](https://github.com/LTplus-AG/ifc-lite/commit/8793ffd4948840fbd96bf745d8e9db71e139d350) Thanks [@louistrue](https://github.com/louistrue)! - Render geometry attached directly to `IfcBuilding` ([#1910](https://github.com/LTplus-AG/ifc-lite/issues/1910)). Terrain/DGM exports hang an `IfcShellBasedSurfaceModel` straight off the building rather than off a dedicated element. `is_non_geometric_spatial` blocked `IfcBuilding`, so `has_geometry_by_name` returned false, the building never became a geometry job, and the model loaded with correct metadata and hierarchy but rendered nothing at all.

  The reported `(0,0,0)` RTC offset is a consequence, not the cause: with no job to sample, RTC detection had nothing to look at and fell through to the placement-bounds scan, which sees only the origin placements such files use. Once the building is sampled, the existing raw-vertex probe in `sample_element_translation` reads its first vertex and re-bases correctly — no change to RTC detection itself was needed.

  `IfcBuilding` now joins `IfcSpace`, `IfcSite` and `IfcSpatialZone` in the exempt set, the same fix `IfcSpatialZone` got in [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) once Revit Family/Dynamo exports were found emitting it with a body. The gate only _permits_ meshing — a building with no representation still produces nothing, which is the overwhelmingly common case — so the cost is one abandoned job per building. `IfcBuildingStorey` and the `IfcFacility`/`IfcFacilityPart` families stay blocked; no exporter has been observed giving them a body.

  Perf verdict: mesh, vertex and triangle counts are byte-identical on every fixture in the perf suite (none of their buildings carries a representation), and the end-to-end suite total moved 2043 ms → 2034 ms (−0.4%, within noise) measured base-vs-branch with `scripts/perf/probe.sh --suite`, including the heavy-CSG Holter Tower model. The added work is one `is_subtype_of` inside `has_geometry_by_name`, which memoises per distinct type name, so it runs once per type per process.

## 4.2.1

### Patch Changes

- [#1886](https://github.com/LTplus-AG/ifc-lite/pull/1886) [`8ba490e`](https://github.com/LTplus-AG/ifc-lite/commit/8ba490e6f64ce2ee9c564ff4c8b5be454d4f64b3) Thanks [@louistrue](https://github.com/louistrue)! - Stop the geometry kernel emitting NaN vertex normals.

  `Triangle::normal()` normalized the edge cross product unconditionally. A zero-area
  triangle — three collapsed or exactly collinear vertices — has a zero-length cross
  product, so that was `0.0 / 0.0`: NaN in all three components. `add_triangle_to_mesh`,
  its only production caller, wrote those NaNs straight into `Mesh::normals` for every
  triangle `ClippingProcessor::clip_mesh` emits, which is the half-space clip and the
  material-layer slicing path.

  The mesh-hygiene pass did not clean them up, because it was never meant to:
  `clean_degenerate` / `drop_thin_triangles` rewrites only `indices`. The degenerate
  triangle disappears from the index buffer while its three vertices stay in
  `positions` / `normals` as unreferenced orphans, still carrying NaN. On
  `tests/models/ara3d/duplex.ifc` that shipped 81 NaN normal components across 6 of 622
  meshes — all of them material-layer wall slices, all on vertices no triangle
  references.

  A degenerate triangle now gets `(0, 0, 1)`, the same undefined-normal convention
  `csg::normals::calculate_normals` and the average-normals weld already use, stated in
  the kernel's Z-up frame. Non-degenerate triangles are bit-identical: `try_normalize(0.0)`
  computes exactly what `normalize()` did for every non-zero cross product. Measured over
  duplex.ifc, the only meshes whose output moves are those same 6, and the triangle count
  is unchanged (39,334 in both).

  NaN normals were not merely cosmetic. They are unrepresentable in any consumer that
  hashes or serializes the mesh — every NaN bit pattern collapses to a single quiet NaN,
  so two different meshes could hash alike — and they defeat vertex welding, since
  `NaN != NaN` keeps coincident vertices from merging.

## 4.2.0

### Minor Changes

- [#1865](https://github.com/LTplus-AG/ifc-lite/pull/1865) [`35c157d`](https://github.com/LTplus-AG/ifc-lite/commit/35c157d9a0513f368e83c4884465b5ad162c6ba0) Thanks [@louistrue](https://github.com/louistrue)! - Expose general 2D boolean operations over contour sets: `union2d`,
  `difference2d`, `intersection2d`, `resolve2d` and the `Contours2D` handle they
  operate on.

  Until now the only `i_overlay` capability crossing the wasm boundary was the
  fixed-purpose `meshOutline2d`, which unions one mesh's projected triangles into
  a silhouette. Anything that needed to combine two silhouettes — analytic
  hidden-surface removal, screen tiling, footprint overlap — had to bolt a second
  2D geometry engine onto the same pipeline, with different winding, precision and
  robustness semantics than the outlines it was consuming.

  `Contours2D.fromMeshOutline(outline)` adopts a `meshOutline2d` result directly,
  so an outline round-trips through a boolean without leaving the library.

  The results keep **every** disjoint output shape with its holes, grouped via
  `shapeOffsets()`. That is the difference from the internal `subtract_2d`, which
  collapses to the largest shape — correct for the single extrusion profile it
  serves, silent geometry loss for a difference that splits its subject into
  islands (a wall seen past a column is two visible slivers, not one).

  Winding is the contract: the fill rule is always NonZero and input winding is
  respected rather than normalised. Because it is NonZero, winding is relative — a
  counter-clockwise ring covers area, and a clockwise ring creates a hole only
  where it cancels positive winding (a lone clockwise ring still fills). That
  matches what `meshOutline2d` emits and what SVG `fill-rule="nonzero"` renders, so
  holes survive a round trip. Callers holding raw, arbitrarily-wound contours that
  all mean "covered" must normalise them CCW first.

  Degenerate input is dropped, not fatal: rings under 3 vertices or carrying any
  non-finite coordinate are discarded, an explicitly repeated closing vertex is
  tolerated, and every empty-operand combination has a defined answer.

  Resolves [#1863](https://github.com/LTplus-AG/ifc-lite/issues/1863).

### Patch Changes

- [#1877](https://github.com/LTplus-AG/ifc-lite/pull/1877) [`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09) Thanks [@louistrue](https://github.com/louistrue)! - Report mesh-level penetration depth for contained contact pairs. When one element's AABB is contained in the other's, hard-clash findings previously reported the AABB signed gap (how deep the small box sits inside the big one) as the penetration depth, overstating depth for designed face contacts such as opening fills. Both the TS and WASM kernels now measure the depth at the crossing triangles' vertices (max point-to-surface inside the other solid), falling back to the AABB estimate only when no such vertex lies inside.

- [#1916](https://github.com/LTplus-AG/ifc-lite/pull/1916) [`401ab18`](https://github.com/LTplus-AG/ifc-lite/commit/401ab1842662c4e8ca26eae01b879f0290962b6d) Thanks [@louistrue](https://github.com/louistrue)! - Fix hairline cracks in void-cut geometry. `consolidate_coplanar` re-triangulates each
  coplanar plane bucket independently, and its collinear simplify could drop a boundary
  vertex that the abutting bucket keeps — leaving the shared edge spanned by one long
  edge on one side and two short ones on the other. That T-junction renders as a
  hairline crack under DoubleSide.

  The pass now conforms seams across buckets. What separates a genuine seam vertex from
  an `i_overlay` phantom is the simplify's own judgment read across buckets: a real seam
  vertex is a hard corner in the abutting bucket, so it survives that bucket's simplify;
  a phantom is near-collinear in every bucket that touches it and is dropped everywhere.
  Today's output is emitted first and the conformed mesh is taken only when it is fully
  watertight, so a host can never come out worse than before.

  Measured over 116 fixtures and 1355 void-hosting elements: total unmatched boundary
  edges 18252 to 17792, elements with any tear 238 to 199, and elements whose body is a
  closed solid yet not watertight 80 to 41. Also unifies the analytic prism cut's new
  crossing vertices at ulp scale, which fixes the case where two host faces sharing an
  edge computed the same point one float step apart.

- [#1925](https://github.com/LTplus-AG/ifc-lite/pull/1925) [`b716fd7`](https://github.com/LTplus-AG/ifc-lite/commit/b716fd7b045c918dc1bd2ecc1da6fed21e59f110) Thanks [@louistrue](https://github.com/louistrue)! - Bump the pinned wasm-bindgen family to 0.2.126 (js-sys/web-sys 0.3.103,
  wasm-bindgen-futures 0.4.76, wasm-bindgen-test 0.3.76). They move together because
  js-sys and web-sys pin wasm-bindgen exactly.

  This unblocks gate 1 of the WASM wide-arithmetic tripwire: wasm-bindgen 0.2.106's
  bundled `walrus` parser could not read a wide-arithmetic code section, so the
  `pkg-wide` bundle failed to build at all. It builds now.

  No API or behaviour change for consumers. The generated TypeScript surface is
  unchanged — 557 normalised signature units, identical before and after; the large
  `ifc-lite.d.ts` diff is indentation, member ordering and newly emitted doc comments.
  The pinned wasm32 mesh-determinism manifest still matches, so emitted mesh bytes are
  unchanged. Default, threaded and wide bundles all build and pass their litmus checks.

## 4.1.4

### Patch Changes

- [#1832](https://github.com/LTplus-AG/ifc-lite/pull/1832) [`62f0d4f`](https://github.com/LTplus-AG/ifc-lite/commit/62f0d4fe8178af6eb09f0a0efc7486da8725a8d0) Thanks [@louistrue](https://github.com/louistrue)! - Scope the prism void fast path's post-cut sliver refinement to the cut region.

  The refinement exists to repair high-aspect corner slivers a cut emits at an opening rim ([#1007](https://github.com/LTplus-AG/ifc-lite/issues/1007)), but it scanned the whole host — so on models whose walls are legitimately full of long-thin authored faces (thin steel), it also bisected geometry the cut never created, inflating triangle output and paying the full lockstep fixpoint on every analytic-cut host. Holter Tower geometry drops ~3430ms → ~3180ms in wasm with ~10k fewer output triangles; ISSUE_098 improves ~19% natively. Unscoped callers (the exact kernel) keep their byte-identical one-split-per-round behaviour.

## 4.1.3

### Patch Changes

- [#1820](https://github.com/LTplus-AG/ifc-lite/pull/1820) [`74b9cd2`](https://github.com/LTplus-AG/ifc-lite/commit/74b9cd2ae0c8bd7888536c882baf809dd4f9e5d8) Thanks [@louistrue](https://github.com/louistrue)! - fix(geometry): void fast-path no longer drops a host's local-frame origin (misplaced walls)

  The analytic prism / coaxial-union void fast paths ([#1806](https://github.com/LTplus-AG/ifc-lite/issues/1806)/[#1815](https://github.com/LTplus-AG/ifc-lite/issues/1815)) run `consolidate_coplanar` on their re-triangulated cut host. That helper rebuilt the mesh into a bare buffer whose `origin`, `rtc_applied`, and [#1474](https://github.com/LTplus-AG/ifc-lite/issues/1474) world-capture defaulted to zero, silently discarding the host's per-element local-frame `origin`. For a local-frame host (the wasm default, `origin != 0`) the whole voided element was then placed at the world origin — e.g. AC20-FZK-Haus's opening-bearing ground-floor walls floated ~6 m off the building. `consolidate_coplanar` only re-triangulates coplanar faces in place, so it now carries the input mesh's frame metadata onto the output (mirroring `refine_high_aspect_slivers`'s `rebuilt_like`); world-frame callers (`origin == 0`, the exact kernel) are unaffected. The fast paths' perf and triangle output are unchanged.

## 4.1.2

### Patch Changes

- [#1815](https://github.com/LTplus-AG/ifc-lite/pull/1815) [`b016b1d`](https://github.com/LTplus-AG/ifc-lite/commit/b016b1dae1a09921acd6f82d42c9f4eeb57310a5) Thanks [@louistrue](https://github.com/louistrue)! - perf(geometry): coaxial footprint union for overlapping opening clusters (i129)

  Openings whose cutter prisms OVERLAP cannot join the disjoint-cutter batch and otherwise fall to the O(N) sequential exact-kernel path — the dominant remaining void cost on opening-dense slabs (ISSUE_129 has hosts with 47/39/34/29/24 openings whose prisms overlap). This clusters overlapping cutters (union-find on the extended-AABB graph, using the same 1 mm pad as the batch so touching-but-disjoint cutters stay separate) and, for a COAXIAL cluster (all cutters share one penetration axis), recovers the removed solid cheaply and exactly: the depth axis is sliced at every cutter's authored z-boundary and, within each slab, the cutters' true cap footprints are unioned in ONE i_overlay pass and re-extruded (watertight CDT caps, holes and all) into pairwise-disjoint prisms fed to the existing `subtract_mesh_many`. A partial-depth / blind cutter is never stretched to a through-cut (it only contributes to the slabs it authored); a non-coaxial or self-check-failing cluster routes to the overlap-safe 3D `union_many`, and any cluster that fails a guard is left unconsumed for the exact kernel — so the emitted mesh is never worse than exact. On ISSUE_129 this takes native geometry from ~1.12 s to ~1.07 s at 10 threads with no per-element verdict regression on the IfcOpenShell correctness harness (and a warn:volume element resolved to pass); ISSUE_098 is unchanged. Gate `IFC_LITE_VOID_UNION=0` to force the sequential path. Default ON on native and wasm.

- [#1806](https://github.com/LTplus-AG/ifc-lite/pull/1806) [`ef0743d`](https://github.com/LTplus-AG/ifc-lite/commit/ef0743dd970a844f5190fadb9717ff792cded31a) Thanks [@louistrue](https://github.com/louistrue)! - perf(geometry): analytic prism (stepped-extrusion) void subtraction on the host mesh

  Subtract rectangular and rebated (stepped) prism openings — the dominant expensive void cut on CSG-heavy masonry models — analytically on ANY host mesh (faceted-brep, clipped, multi-item), instead of running the exact mesh-arrangement kernel. The cutter must weld to a closed manifold whose facets are all parallel or perpendicular to one depth axis; its per-slab cross-sections are sliced into a stepped-extrusion stack, then the host triangles are decomposed by a conforming per-triangle CDT constrained by the exact host∩cutter seam segments, and each cutter face's reveal cap is triangulated and classified by ray parity against the host solid. Every cut passes hard self-checks — an f64 volume identity (outside + inside == host, 0 < removed <= cutter volume) and a closed-surface audit stricter than the exact kernel's own output — or the host defers to the exact kernel with its full opening set (residual openings compose through the same recursion contract as the 2D path). On ISSUE_098-class models this takes native geometry from ~3.9 s to ~2.4-2.6 s at 10 threads, past web-ifc, with no per-element verdict regression on the IfcOpenShell correctness harness. Gate `IFC_LITE_PRISM_CUT=0` to force the exact kernel. Default ON on native and wasm.

- [#1806](https://github.com/LTplus-AG/ifc-lite/pull/1806) [`ef0743d`](https://github.com/LTplus-AG/ifc-lite/commit/ef0743dd970a844f5190fadb9717ff792cded31a) Thanks [@louistrue](https://github.com/louistrue)! - perf(geometry): 2D opening-subtraction fast path for extruded hosts

  Wire IfcOpenShell's `boolean-attempt-2d` technique into the void-cutting pipeline. For an extruded host whose openings penetrate straight through the extrusion depth (parallel to the host axis), the exact 3D mesh-boolean is replaced by a cheap 2D polygon difference on the host profile plus a re-extrude of the holed profile. Per-opening hybrid: eligible through-openings take the 2D path, ineligible ones (perpendicular sleeves, partial-depth recesses) fall to the exact kernel on the re-extruded host, so one ineligible opening no longer forfeits a host's cheap ones. Every host reconciles by bounds + volume against the real mesh and self-checks watertight before it is emitted; any doubt defers to the exact kernel with the full opening set, so geometry output is equivalent (validated against the IfcOpenShell correctness harness — no per-element verdict regression). Gate `IFC_LITE_VOID_2D=0` to force the exact kernel. Default ON on native and wasm.

## 4.1.1

### Patch Changes

- [#1802](https://github.com/LTplus-AG/ifc-lite/pull/1802) [`eb414a4`](https://github.com/LTplus-AG/ifc-lite/commit/eb414a4aa62f81434911df41a7b1d6ccf6f054c3) Thanks [@louistrue](https://github.com/louistrue)! - Geometry-correctness fixes from the T1-T6 vs IfcOpenShell sweep ([#1788](https://github.com/LTplus-AG/ifc-lite/issues/1788)):

  - Batched void subtraction now verifies the lenient (non-conforming) batch against the sum of per-cutter intersection volumes instead of re-running the sequential subtract chain. The chain re-jitters its own seams cut-over-cut and under-cuts multi-void walls, so a perfect batch was being rejected in favour of the broken sequential fallback — leaving one Poroton wall opening entirely uncut (ISSUE_098 T6 `fail:opening-not-cut`) and fragmenting/drifting the volume of five sibling walls.
  - A void cut that keeps the host's triangle count but moves its volume (a miter/end cut replacing a 12-tri box with another 12-tri box) is no longer misread as "no change" — previously the perfect cut was discarded and the [#635](https://github.com/LTplus-AG/ifc-lite/issues/635) AABB fallback carved the cutter's world-axis box instead (ISSUE_129 `IGC_MUR` wedge wall).
  - New stray-shard sweep after void cutting: faces with no original-host material on either side (misclassified extended-cutter fragments up to ~1 m off a plan-rotated wall's plane, invisible to the world-AABB clip) are provably not part of `host − openings` and are dropped, with vertex arrays compacted so bounds/hull readers no longer see the shards.
  - Profile smooth-curve simplification (RDP) now caps its epsilon at an absolute 10 mm (converted through the file's length unit) instead of scaling unboundedly with profile size — a 2.5 m curved slab's correctly-tessellated 4-arc boundary was being decimated from ~60 to 17 points (ISSUE_098 `1AR_PAV_CS008` slabs, voxel-IoU 0.64 vs IfcOpenShell). Window-scale openings are unaffected.

## 4.1.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

- [#1793](https://github.com/LTplus-AG/ifc-lite/pull/1793) [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4 `IfcImageTexture` surface textures from `.ifcZIP` containers ([#1781](https://github.com/LTplus-AG/ifc-lite/issues/1781)).

  - parser: new `unwrapIfcZipWithResources` surfaces sibling raster images (the files `IfcImageTexture.URLReference` points at) alongside the model entry, keyed by lowercased basename; `unwrapIfcZip` is unchanged.
  - geometry/wasm: `IfcImageTexture` now resolves to a lightweight reference (`textureId` = the `IfcSurfaceTexture` express id, URL, repeat flags) instead of being dropped — the host decodes the image once per id, so a 4096² JPEG shared by dozens of face sets is decoded and uploaded exactly once. `IfcIndexedTriangleTextureMap` with a null `TexCoordIndex` (the SketchUp IFC Manager export shape) now maps UVs 1:1 with the face set's coordinates per spec. Textured face sets on ORDINARY occurrences (direct `Body` items, not just type-product representation maps) now carry UVs + texture through the sub-mesh path, and blob/pixel texture decodes are Arc-shared instead of cloned per face set.
  - renderer: textured meshes with an external image reference render through the existing WebGPU textured pipeline via a refcounted shared-texture registry (one GPU texture per `textureId`, uploaded from the viewer-decoded `ImageBitmap`); per-mesh [#961](https://github.com/LTplus-AG/ifc-lite/issues/961) blob/pixel uploads are unchanged.
  - viewer: `.ifcZIP` loads decode sibling images with `createImageBitmap` and attach them to arriving meshes; textured models skip the binary geometry cache (which cannot persist textures yet) instead of silently losing textures on the second open.

## 4.0.1

### Patch Changes

- [#1776](https://github.com/LTplus-AG/ifc-lite/pull/1776) [`2d2a2fb`](https://github.com/LTplus-AG/ifc-lite/commit/2d2a2fb672bba182bc57e3f59c2da4909583fa49) Thanks [@louistrue](https://github.com/louistrue)! - Harden wasm geometry against malformed input (panic=abort there takes down the whole worker instance):

  - A cyclic `FirstOperand` chain in a boolean clipping result (an entity referencing itself) no longer loops forever with unbounded memory growth; the chain walk tracks visited ids and breaks on a repeat.
  - `remove_internal_membrane` no longer panics on NaN axis extents produced by non-finite file coordinates (uses NaN-safe `total_cmp`).
  - Out-of-range `CoordIndex` values no longer wrap/truncate to arbitrary valid-looking vertices; index parsing saturates to an out-of-range sentinel and triangulation drops the affected vertex via a checked multiply.

- [#1770](https://github.com/LTplus-AG/ifc-lite/pull/1770) [`2cd5f43`](https://github.com/LTplus-AG/ifc-lite/commit/2cd5f439d202894fde34961cc4b3bfbe9ad2d140) Thanks [@louistrue](https://github.com/louistrue)! - Cut wasm exact-CSG geometry time 20-31% (measured on five CSG-heavy models, byte-identical output). wasm32 has no native 128-bit multiply, so the FixedInt exact-predicate tier's u64-limb schoolbook multiplies lowered every partial product to a `__multi3` libcall; the kernel now dispatches to a u32-digit schoolbook on wasm32 (`u32*u32->u64` = one `i64.mul`). Native builds keep the u64/u128 path verbatim. Both digit widths are pinned bit-identical by a new differential fuzz across all supported widths.

## 4.0.0

### Major Changes

- [#1722](https://github.com/LTplus-AG/ifc-lite/pull/1722) [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978) Thanks [@louistrue](https://github.com/louistrue)! - Sharded pre-pass stage 2: columns-driven discovery + column-based styles flatten.

  The shard scan now classifies every record (geometry job, type candidate, project/site, all support-span kinds), so the pre-pass fills its collectors from the stitched class columns in ~100ms and never byte-scans the file — meta and ALL job chunks arrive right after the stitch instead of behind a multi-second scan. The styles finalize keeps the shard-merged geometry styles as columns end to end (`flat_styles_rgba8_from_geometry_columns`): no 4M-entry hashmap seed, no hashmap rebuild in the flatten, byte-identical wire output. Same flag (`__IFC_LITE_SHARD_SCAN`), same serial fallback. BREAKING (@ifc-lite/wasm): `buildPrePassStreamingSharded` gains a required `index_classes` parameter (the class column is what makes columns discovery possible).

### Minor Changes

- [#1720](https://github.com/LTplus-AG/ifc-lite/pull/1720) [`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440) Thanks [@louistrue](https://github.com/louistrue)! - Sharded pre-pass: parallel entity-index scan + parallel styles resolution for large fresh loads (`__IFC_LITE_SHARD_SCAN`).

  Idle geometry workers scan byte shards of the file (`scanEntityIndexShard`, wrapping the byte-identical `scan_shard` primitive plus a per-record prepass-class column), the host stitches the full entity index in under a second on a 19M-entity model, styled-item spans resolve as parallel slices on the workers (`resolveStyledItemsShard`, first-wins merge in file order), support spans come from the class column, and the canonical flatten (`finalizePrepassStyles`) seeds the merged styled maps BEFORE the material-chain resolution so output matches the serial resolver. The pre-pass itself starts after the stitch with the prebuilt index (`buildPrePassStreamingSharded`): no inline index build, full-index RTC resolution, no redundant index export. Stream-end defers while job chunks are queued behind the asynchronously finalized styles event.

  Measured on an 883 MB / 19.1M-entity CATIA model (3 workers): first visible geometry 14.3s -> 10.4s (-28%), stream complete 22.4s -> 15.4s (-31%), with identical final render stats. Flag off = the serial path, byte-for-byte.

## 3.0.15

### Patch Changes

- [#1689](https://github.com/LTplus-AG/ifc-lite/pull/1689) [`c953b98`](https://github.com/LTplus-AG/ifc-lite/commit/c953b9835bdcd59398d57f800721ab8c9b09753a) Thanks [@louistrue](https://github.com/louistrue)! - Binary-search the shared entity-index columns instead of building a per-worker
  hashmap ([#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682)).

  Every wasm worker (N geometry workers + prepass + parser) that receives the
  pre-scanned entity index via `setEntityIndex` used to materialize a private
  `FxHashMap<u32, (usize, usize)>`. hashbrown rounds the bucket count up to the
  next power of two, so a 19.1 M-entity model allocates `2^25` buckets ≈ 436 MB
  **per worker realm**, rebuilt in every realm. The delivered representation is
  already three `u32` columns (ids / starts / lengths).

  The worker now stores a compact `ColumnarEntityIndex` — three sorted `u32`
  columns with a `binary_search` lookup — ≈ 229 MB for the same model, no
  power-of-two rounding and no `(usize, usize)` widening. The producer emits the
  columns already sorted by id, so consumers take an O(n) already-sorted check
  and skip the argsort; a producer that ever emits out of order is handled by a
  one-time stable argsort. Duplicate express ids resolve last-in-file-order-wins,
  matching the previous `FxHashMap::insert` semantics.

  Measured on the native per-element geometry profiler (`csg_model_profile`,
  profiling build, best of 3), binary search is **faster**, not a regression,
  with byte-identical triangle counts:

  | model                               | FxHashMap | columnar | Δ geometry |
  | ----------------------------------- | --------- | -------- | ---------- |
  | schependomlaan (49 MB)              | 115 ms    | 94 ms    | -18%       |
  | Holter Tower (177 MB, 60,669 elems) | 827 ms    | 711 ms   | -14%       |
  | O-S1-BWK (342 MB)                   | 517 ms    | 457 ms   | -12%       |

  Native / server paths that can exceed the 4 GiB `u32` offset ceiling keep the
  `usize`-carrying `EntityIndex` hashmap unchanged.

## 3.0.14

### Patch Changes

- [#1696](https://github.com/LTplus-AG/ifc-lite/pull/1696) [`41794cd`](https://github.com/LTplus-AG/ifc-lite/commit/41794cde27d31904773bf2042eb0a0331aadf770) Thanks [@louistrue](https://github.com/louistrue)! - Point the remaining old docs links at https://ifclite.dev/docs/: the project templates scaffolded by create-ifc-lite, and the committed wasm pkg README (wasm-pack's copy of the root README, refreshed to the current one).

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

- [#1659](https://github.com/LTplus-AG/ifc-lite/pull/1659) [`633882f`](https://github.com/LTplus-AG/ifc-lite/commit/633882fa15940f5faddb9dcb32031fcf3f38e287) Thanks [@louistrue](https://github.com/louistrue)! - Hoist the item-dedup mesh clone out of the shared cache's lock. `process_representation_item`'s content-dedup cache is a single `Arc<Mutex<FxHashMap>>` hit by every element; on a dedup miss it inserted `Arc::new(mesh.clone())` — a full mesh deep-copy that Rust evaluates _inside_ the acquired lock, so under a multi-worker pool every miss serialized the pool behind one another's mesh copies. Clone into the Arc before taking the lock so the critical section is just the map insert. Byte-identical (the cache is pure memoization); most visible on high-core servers processing unique geometry (many misses, high contention).

- [#1653](https://github.com/LTplus-AG/ifc-lite/pull/1653) [`40ac0a8`](https://github.com/LTplus-AG/ifc-lite/commit/40ac0a85d5aaac1b6fed9ad96b3e2f9d0378d65b) Thanks [@louistrue](https://github.com/louistrue)! - Two byte-identical cold-load micro-optimizations found by profiling the post-parse-optimization pipeline:

  - **SIMD schema detection.** Schema-version detection walked the whole file with a naive per-position `content.windows(n).any(|w| w == b"IFC4X3")` (then again for `IFC4`) — for an IFC2X3 file both scans traverse every byte and fail. Swapped to `memchr::memmem::find`, the same predicate with a SIMD scan. This sat in an untimed gap between phase counters, so it hid from the per-phase profile; measured **-14% total load on a 47 MB IFC2X3 model**, less on IFC4.
  - **Skip the no-op sliver-refine pass.** `refine_high_aspect_slivers` runs after every voided host; on a clean cut (no high-aspect slivers, the common case) it still built a per-round edge→triangle `BTreeMap` and scanned it only to discover there was nothing to split. It now does one O(T) aspect scan first and returns the mesh unchanged when no triangle exceeds the sliver threshold — byte-identical to the former `changed_any == false` return — and uses an `FxHashMap` for the vertex-canonicalization lookup (ids are insertion-ordered, map never iterated). A few percent on void-heavy architectural models.

  Output is byte-identical (mesh/vertex/triangle counts unchanged across the fixture set; no mesh-determinism manifest change).

- [#1654](https://github.com/LTplus-AG/ifc-lite/pull/1654) [`47bf759`](https://github.com/LTplus-AG/ifc-lite/commit/47bf759b1b801d44f6a0ba7408f65d368096cb04) Thanks [@louistrue](https://github.com/louistrue)! - Faster browser cold load on RepresentationMap models: the streaming pre-pass's orphan-type-geometry collection ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)) ran a SECOND full `EntityScanner` walk over the whole file — a flagged `[#962](https://github.com/LTplus-AG/ifc-lite/issues/962)` TODO — whenever the model contained an `IfcRepresentationMap` (every Revit/Tekla mapped-item export, where the fast-path substring bail-out does not fire). The main scan already stashes the `IfcMappedItem` spans; it now also stashes the `IfcTypeProduct` candidate spans (with their `IfcType` resolved from the scanner's type name), and `collect_type_geometry_jobs_from_spans` builds the orphan-type jobs from those spans instead of re-walking the file — the same span-reuse pattern as the material-layer and referenced-map builders. Byte-identical: same referenced set, same candidates in file order, same unreferenced-map filter (verified on the fixture corpus plus orphan/referenced synthetic cases). Removes one whole-file scan from time-to-first-geometry on affected models.

## 3.0.13

### Patch Changes

- [#1660](https://github.com/LTplus-AG/ifc-lite/pull/1660) [`84cd5aa`](https://github.com/LTplus-AG/ifc-lite/commit/84cd5aa3b59bfb5cb5599423f22406f56f3c0e6c) Thanks [@louistrue](https://github.com/louistrue)! - Repair the residual void-cut tearing on the densest faceted-BREP splayed-reveal walls (ara3d ISSUE_098 Poroton Ventilata, wall `3FceP9AqX1_92g5eDdrV5C`). Where many windows batch onto one wall face, the incremental channel recovery leaves a few constraints unforced (a self-touching "figure-8" channel the boundary walk can't traverse), which rejected the whole batched cut to the sequential re-jitter path and re-fragmented the wall.

  Two kernel additions: (1) a robust Sloan ordered-traversal fallback (`recover_via_traversal`) that forces those constraints by walking the crossed triangles in segment order, immune to the pinch; and (2) a volume-safe batched-difference accept (`subtract_many`) that keeps the exact (cleaner) batched cut when its removed volume matches a sequential reference, and only falls back to sequential when it would over/under-cut. The dense wall drops from ~2072 to ~108 open edges with its removed volume unchanged; the [#1167](https://github.com/LTplus-AG/ifc-lite/issues/1167) rotated-wall under-cut and the full CSG corpus stay green.

- [#1673](https://github.com/LTplus-AG/ifc-lite/pull/1673) [`2c52076`](https://github.com/LTplus-AG/ifc-lite/commit/2c5207631c3dbc164ffde0147a3cd71104006d36) Thanks [@louistrue](https://github.com/louistrue)! - CATIA walls no longer disappear (issue [#1661](https://github.com/LTplus-AG/ifc-lite/issues/1661)). Two geometry fixes: (1) representations whose `RepresentationType` is an empty string now fall back to the `RepresentationIdentifier` for body filtering - CATIA writes `IFCSHAPEREPRESENTATION(#ctx,'Body','',(items))`, and the empty type vetoed the entire representation, meshing the element to zero triangles. (2) Advanced-face edge loops now sample every curved edge-geometry type (trimmed curves over circle/ellipse/B-spline bases, rational B-splines, ellipses, composite curves, polylines) instead of collapsing them to a single vertex, and the B-spline edge sampler reads KnotMultiplicities/Knots at their schema positions (an off-by-one meant real-file B-spline edges never sampled).

- [#1678](https://github.com/LTplus-AG/ifc-lite/pull/1678) [`a90182b`](https://github.com/LTplus-AG/ifc-lite/commit/a90182bac110fdd4c15b8b51866e31deefc0378e) Thanks [@louistrue](https://github.com/louistrue)! - Package metadata hygiene: correct the @ifc-lite/codegen license field to MPL-2.0 (the source has always carried MPL headers; the MIT value was a scaffolding accident) and give it a files allowlist so the npm tarball ships dist, schemas, and README instead of the whole package directory. Add the missing publishConfig, homepage, and bugs fields to codegen, embed-protocol, embed-sdk, and wasm, and homepage/bugs to create-ifc-lite, matching the rest of the workspace.

## 3.0.12

### Patch Changes

- [#1658](https://github.com/LTplus-AG/ifc-lite/pull/1658) [`5e1fe56`](https://github.com/LTplus-AG/ifc-lite/commit/5e1fe568b007f5f434db5f585e90551979f32aae) Thanks [@louistrue](https://github.com/louistrue)! - Fix a void-cut tear on faceted-BREP window cutters with splayed/stepped reveals (the ara3d ISSUE_098 plan-rotated Poroton wall, and the same defect class on any wall whose openings are `IfcFacetedBrep` reveal prisms). The exact mesh-arrangement kernel left the cut non-watertight — jagged flap triangles bridging the openings.

  Root cause: near-coplanar tri-tri intersections mis-record constraints whose interned points keep a cutter vertex's own 3D identity, sitting mm-to-cm off the face they constrain. Inserting them into that face's 2D CDT collapses two distinct 3D vertices onto one 2D location (when the segment runs along the drop axis) and pulls the face's sub-triangles off its plane, so the centroid inside/outside classification then keeps faces lying outside the host.

  Two fixes: (1) `retriangulate::triangulate` now drops any constraint whose endpoints project to the same 2D point under the face's drop axis, or lie farther than 1 mm off the face's own plane — a genuine in-plane constraint always has 2D extent and sits on the plane within f32/snap noise (tens of µm), so none are dropped. (2) The disjoint-cutter batching gate welds the extended cutter to bit-exact closure before the `mesh_is_closed_exact` check, so a geometrically-watertight faceted cutter whose shared-edge f32 coords differ in bits after the placement transform can still join a batch (avoiding the sequential per-cut f32 re-jitter).

  The splayed reveals are preserved (no box-cut approximation). The full pinned CSG corpus is unperturbed. Atomic box-minus-one-cutter goes from 28 to 0 unpaired edges; the 7-window wall from ~2534 to ~42 (5 of 7 windows fully watertight; the remaining two are a deeper batched multi-component classification residual, tracked separately).

## 3.0.11

### Patch Changes

- [#1646](https://github.com/LTplus-AG/ifc-lite/pull/1646) [`74d868b`](https://github.com/LTplus-AG/ifc-lite/commit/74d868b317f9328b670d9bbbcf5aa0dd3cb26838) Thanks [@louistrue](https://github.com/louistrue)! - Faster STEP parsing: resolve IfcSpace/IfcZone property sets on demand instead of eagerly decoding every property atom during the scan. The single-threaded processor scan (`process_geometry`, shared by the CLI, server and glTF/GLB export) previously ran a full `decode_at` on every `IfcPropertySet`, `IfcRelDefinesByProperties` and `IfcProperty*` entity — ~23-25% of all entities on a property-rich model — purely to annotate the handful of spaces/zones that carry `space_zone_properties`. The scan now only stashes the `IfcRelDefinesByProperties` spans; the lookup phase bails when the model has no space/zone and otherwise decodes only the property sets a space/zone actually references (and the property atoms those sets list), resolving each by id through the completed entity index. Parse is single-threaded, so this shaves the time-to-first-geometry gate on parse-bound models: measured entity-scan phase -64% to -69% and total load -31% to -32% on two large architectural models (47 MB / 169 MB), tapering to ~0 on geometry-bound (steel) models. Output is byte-identical for STEP-valid input (every entity has a unique express id, which the standard requires) — verified by diffing `space_zone_properties` and mesh geometry across the full fixture corpus (121 models, no mesh-determinism manifest change), and the resolved property sets are type-gated to genuine `IfcPropertySet` entities. The live viewer meshing path (`produce_element_meshes`) does not use this function and is unchanged.

- [#1648](https://github.com/LTplus-AG/ifc-lite/pull/1648) [`dc9834d`](https://github.com/LTplus-AG/ifc-lite/commit/dc9834d4bf2cb66398e05b074c6c2cc5519c49f2) Thanks [@louistrue](https://github.com/louistrue)! - Faster load: build the material-layer index from the `IfcRelAssociatesMaterial` spans the main scan already stashed, instead of re-walking the whole file. The native `process_geometry` path (CLI, server, glTF/GLB export) called `MaterialLayerIndex::from_content`, a redundant single-threaded full-file scan for the exact entities the scan loop already collects into `prepass_spans`. Switching to the existing byte-identical `from_spans` (the wasm streaming pre-pass already uses it for the same reason) removes that extra pass — measured -15% total load on a 47 MB architectural model, -9% on a 169 MB model, -6% on a 54 MB model, ~0 on geometry-bound (steel) models. Output is byte-identical (mesh/vertex/triangle counts unchanged across the fixture set; no mesh-determinism manifest change).

- [#1647](https://github.com/LTplus-AG/ifc-lite/pull/1647) [`e3ff310`](https://github.com/LTplus-AG/ifc-lite/commit/e3ff31030426546d258727482901b2ac073b8cc6) Thanks [@louistrue](https://github.com/louistrue)! - Faster cold load in the browser: bulk-copy the streaming pre-pass's entity-index export instead of writing it one entry at a time. The pre-pass ships the completed entity index to the geometry workers (they idle until it arrives, then stop re-scanning the file), and it filled three `Uint32Array`s with a per-entry `set_index` loop — three JS↔WASM boundary crossings per entity, ~8.4M FFI calls on a 2.8M-entity model, all on the workers' critical path. The index is now packed into three contiguous Rust buffers and handed to JS in one bulk `Uint32Array::from` copy each (matching the void/style exports beside it). Measured: the entity-index event reaches the workers ~11% sooner on a 169 MB model (360 ms → 321 ms) and ~9% sooner on a 47 MB model, pulling stream-complete in accordingly; the saving scales with entity count. Byte-identical: the workers zip `ids[i]`/`starts[i]`/`lengths[i]` into a map, so iteration order carries no meaning.

## 3.0.10

### Patch Changes

- [#1641](https://github.com/LTplus-AG/ifc-lite/pull/1641) [`729ea8b`](https://github.com/LTplus-AG/ifc-lite/commit/729ea8b75e60677d152c07438c29ede1b2d60a9d) Thanks [@louistrue](https://github.com/louistrue)! - Instance multi-item `IfcMappedItem` sources with per-occurrence `MappingTarget`s ([#1623](https://github.com/LTplus-AG/ifc-lite/issues/1623) follow-up). The submesh path baked each occurrence's `MappingTarget` into the vertices and then RE-HASHED the post-target geometry into `rep_identity`, so every distinct target got a unique id and occurrences sharing a `RepresentationMap` but differing by target never collated — the whole per-occurrence-target class (Tekla assemblies, multi-part MEP, metering skids) rendered flat, and GLB-export instancing ([#1443](https://github.com/LTplus-AG/ifc-lite/issues/1443), which composes `local_transform`) was disabled for it. Phase 2 don't-bake only covers single-solid sources, leaving these on the flat path. Now the target is recorded in `InstanceMeta.local_transform` (composed for nested maps) while `rep_identity` keeps the canonical, pre-target content hash, so those occurrences collate under one template per source solid. The materialized/flat output is byte-for-byte unchanged (only the always-on instance metadata changes); mesh-determinism and ifcopenshell parity are unaffected. Salvaged from @Blogbotana's [#1624](https://github.com/LTplus-AG/ifc-lite/issues/1624).

- [#1630](https://github.com/LTplus-AG/ifc-lite/pull/1630) [`a1748d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1748d120fe3d33035db268131678a3a0ef74dde) Thanks [@louistrue](https://github.com/louistrue)! - Fail gracefully on models that exceed the browser's WebAssembly memory ceiling instead of a bare `unreachable executed` crash. The streaming prepass copies the whole file into wasm linear memory and builds the entity index alongside it; on wasm32 (4GB address space) a ~3GB+ model can't fit, so the allocator aborted with an opaque trap. Two changes: (1) cap the entity-index up-front reservation (`content.len() / 50` reserved ~1GB of hash slots for a ~4GB file, on top of the resident file — that alone blew the budget before the scan; now capped, a rare huge model grows the map via rehash instead of aborting), which lifts the practical browser ceiling and lowers peak memory for every large model; (2) when the prepass still traps on a very large file, surface an actionable error ("This model is X GB, which exceeds the browser's ~3GB WebAssembly ceiling — open it in the desktop app") rather than the cryptic wasm trap. Ordinary (<2GB) models are unaffected (their reservation stays under the cap; the error helper never fires).

## 3.0.9

### Patch Changes

- [#1628](https://github.com/LTplus-AG/ifc-lite/pull/1628) [`8c01c19`](https://github.com/LTplus-AG/ifc-lite/commit/8c01c19a09d9fa550329ad482b7a3ddf2b5c9d96) Thanks [@louistrue](https://github.com/louistrue)! - Add an instanced output path for the native geometry pipeline ([#1623](https://github.com/LTplus-AG/ifc-lite/issues/1623) Phase 2, opt-in via `StreamingOptions.enable_instancing`, default off). IfcMappedItem-heavy models materialized EVERY occurrence into a full flat mesh (e.g. 43M triangles from ~9M unique on a 462MB plant model). With instancing armed, a repeated single-solid source is meshed ONCE as a template + per-occurrence `InstanceRecord` transforms (`ProcessingResult.instances`) instead of baking each occurrence's vertices — a ~29s materialize kill / 3.3GB->1GB on that model class (synthetic-64 fixture: 98.4% fewer materialized vertices). Byte-identical: the instanced render (`rel_k · template`) equals the flat baked world triangles (< 1um, proven by a test), the default flat path is unchanged (`enable_instancing` off; `InstanceMeta`/`instance` are serde-skipped and out of the geometry hash; mesh-determinism manifests unchanged, no re-pin), and hard cases (void-cut hosts, multi-item/nested-mapped sources, type geometry) route to flat. The browser wasm partitioned path is not yet wired to consume the occurrences (a clean follow-up); it never arms `enable_instancing`, so its behaviour is unchanged.

- [#1625](https://github.com/LTplus-AG/ifc-lite/pull/1625) [`6b9418d`](https://github.com/LTplus-AG/ifc-lite/commit/6b9418d2bbd6765d33c60ecf04eb47362c8b856a) Thanks [@louistrue](https://github.com/louistrue)! - Share the IfcMappedItem source cache across a model instead of per element. `process_mapped_item_cached` meshed each mapped source once but cached it in the router's per-element `RefCell`, and a fresh router is built per element — so each unique `IfcRepresentationMap` source was re-meshed once per owning element. A model-wide shared registry (`Arc<Mutex<FxHashMap<u32, Arc<Mesh>>>>`, mirroring the existing `ItemDedupCache`) meshes each source once per load (schependomlaan: 899 mapped-source mesh ops -> 317 unique = 2.84x fewer; the win scales with heavy per-source geometry — e.g. faceted-brep-steel plant models re-meshing the same source across many owning elements). Byte-identical (pure memoization of deterministic source-coord meshes keyed by the model-stable RepresentationMap id; mesh-determinism manifest unchanged, a cross-router-hit == per-router-baseline test asserts identical vertices/indices/normals/instance_meta). Deadlock-safe: the lock is held only for the map get/insert; the source mesh is built outside any lock, so it's never held across faceted-brep's nested `par_iter`. Foundation for the instanced-output path ([#1623](https://github.com/LTplus-AG/ifc-lite/issues/1623)), and it also cuts the browser's redundant re-mesh (per-worker session cache).

## 3.0.8

### Patch Changes

- [#1612](https://github.com/LTplus-AG/ifc-lite/pull/1612) [`aee7a41`](https://github.com/LTplus-AG/ifc-lite/commit/aee7a41f2aff94c60bfe3db40a2fe2ead4ca5cff) Thanks [@louistrue](https://github.com/louistrue)! - Replace three naive full-file substring probes with SIMD `memchr::memmem::find`. `IFCMATERIALLAYERSET` / `IFCINDEXEDCOLOURMAP` / `IFCINDEXEDTRIANGLETEXTUREMAP` presence were tested with `content.windows(K).any(|w| w == KW)` (O(n\*k)); each geometry worker runs these over the WHOLE file on its first batch call, so on a 200-340MB model they cost ~100-400ms per worker of pure redundant scanning (and it multiplies with worker count). `memmem::find` is the SIMD O(n) equivalent and byte-identical (same "does this keyword appear" boolean). Part of removing per-worker O(file) redundancy on the cold-load critical path.

- [#1615](https://github.com/LTplus-AG/ifc-lite/pull/1615) [`4c179e0`](https://github.com/LTplus-AG/ifc-lite/commit/4c179e0706168efee5232c9a5e013826757a4345) Thanks [@louistrue](https://github.com/louistrue)! - Hoist the per-worker prepass builds onto the cold-load critical path. On a streaming load each of the N geometry workers independently re-walked the whole 200-340MB file on its first batch to build the `MaterialLayerIndex` (fires on the default Model view for layered architectural models), the referenced-`IfcRepresentationMap` set, and the instantiated-type set ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)) — 3xN concurrent full-file walks, the mechanism behind the per-worker warmup that anti-scales the pool. These are now computed ONCE from spans in the prepass's single existing scan (no extra walk) and shipped to workers via new `setReferencedRepmaps` / `setInstantiatedTypeIds` / `setMaterialLayerIndex` setters, exactly like the entity index. Byte-identical: `MaterialLayerIndex::from_spans` feeds the identical spans through the shared insert step (order-sensitive Sliceable rule preserved) and the id-sets are membership-only; proven by a `from_content == from_spans == from_flat(from_spans.to_flat())` test and the mesh-determinism manifest (no re-pin). The lazy per-worker build remains as a fallback when the injected columns are absent (native + non-streaming paths unchanged). The per-triangle indexed-colour-map is deliberately NOT hoisted (its payload scales with triangle count, so shipping it would add bandwidth on the colour-mapped files it targets).

- [#1620](https://github.com/LTplus-AG/ifc-lite/pull/1620) [`84dfd17`](https://github.com/LTplus-AG/ifc-lite/commit/84dfd17a6d3eaeb62a78bdac97a88479a47503e7) Thanks [@louistrue](https://github.com/louistrue)! - Copy the source file into each geometry worker's wasm heap ONCE per load instead of on every batch call. The wasm-bindgen glue `passArray8ToWasm0` malloc+memcpy'd the whole file into the worker heap on every `processGeometryBatch*` call; batches adapt down to 64 jobs on CSG-dense huge files, so a 722MB model made ~600 calls/worker x ~17-37ms = **~10s/worker (fast) to ~16-22s/worker (weak hardware)** of pure copy — a top cold-load cost. New `setSourceBytes(data)` stores the bytes once (wasm-bindgen hands the single JS->wasm copy straight into an `Arc<Vec<u8>>` on `IfcAPI`), and `processGeometryBatchFromSource` / `processGeometryBatchPartitionedFromSource` resolve the held bytes and delegate to their existing twins (zero-copy at that boundary). The worker installs the source once (alongside the entity index), replays it on binary-split recovery, and releases it at stream-end; the legacy data-taking methods are untouched as the fallback for native / non-streaming / older callers. Byte-identical (the FromSource path meshes the same slice; a real-wasm-boundary contract test deep-equals both paths across all mesh arrays + instanced shards; mesh-determinism no re-pin). Peak memory unchanged (the per-call copy already grew linear memory; holding one persistent copy stays below the in-batch peak).

## 3.0.7

### Patch Changes

- [#1592](https://github.com/LTplus-AG/ifc-lite/pull/1592) [`a07b316`](https://github.com/LTplus-AG/ifc-lite/commit/a07b3164547f1d80b457719c97944cb361a5186a) Thanks [@louistrue](https://github.com/louistrue)! - Make `DecodedEntity.attributes` an `Arc<Vec<AttributeValue>>` so cloning a decoded entity is a refcount bump instead of a deep clone of the whole attribute tree. The decoder deep-clones on every cache insert AND every cache hit (`decode_at`/`decode_by_id`), which was a large share of the allocator traffic in both parse and geometry on big models. Decoded attributes are never mutated after construction, so the sharing is sound and the read-through getters are unchanged. Byte-identical (mesh-determinism manifest unchanged, no re-pin). Measured ~8% faster total / ~10% parse / ~12% entity-scan on schependomlaan (47MB, 714k entities), scaling with entity count; it also cuts per-worker re-decode cost in the browser.

- [#1596](https://github.com/LTplus-AG/ifc-lite/pull/1596) [`fda0735`](https://github.com/LTplus-AG/ifc-lite/commit/fda0735f4a91f5dd5f70b516cb1513779ed897d9) Thanks [@louistrue](https://github.com/louistrue)! - Make `IfcType::from_str` allocation-free on the hot path. It previously called `s.to_uppercase()` (a `String` allocation) on every invocation, and it is called once per scanned entity (millions of times on large models). STEP entity keywords are already uppercase ASCII, so the common case now matches the input slice directly and only rare lowercase/non-ASCII input allocates an owned uppercase copy. Byte-identical: a pure-uppercase-ASCII input equals its own `to_uppercase()`, so both the recognized-type match arms and the `Unknown(crc32_hash(..))` fallback produce the same result. A profiling `sample` attributed ~5% of busy CPU to this allocation on a 109k-element model.

- [#1607](https://github.com/LTplus-AG/ifc-lite/pull/1607) [`c543da0`](https://github.com/LTplus-AG/ifc-lite/commit/c543da00c7e2d8ea195de3b1e5275dde51e12d2f) Thanks [@louistrue](https://github.com/louistrue)! - Reuse per-worker scratch buffers in the mesh-assembly funnel. `orient_mesh_outward` and `weld_indexed` allocated fresh maps/Vecs once per mesh (~100k+ times on a big model); they now take + put back a `thread_local!` scratch buffer (cleared before each use), turning allocate-fill-free cycles into allocate-once-clear-many. `thread_local!` makes it per-worker-thread by construction, so it is safe inside faceted-brep's nested `par_iter` (no shared-buffer race, no re-entrant borrow) and needs no lock. Byte-identical (buffer reuse only; the fill sequence and output order are unchanged; mesh-determinism manifest passes with no re-pin). Measured ~3.7-3.8% off the geometry phase. Both files stay under the 400-line module-size limit (no ratchet bump).

- [#1589](https://github.com/LTplus-AG/ifc-lite/pull/1589) [`aad9af0`](https://github.com/LTplus-AG/ifc-lite/commit/aad9af02d3e524b3d8ea14e07d521a0a382e958b) Thanks [@louistrue](https://github.com/louistrue)! - Add a byte-identical parallel STEP entity-index builder (`build_entity_index_parallel`) and wire it into the native exporters + large-model GLB geometry path. The single-threaded scan (entity byte-offsets) is a large fraction of load on big models; this scans the DATA section on all cores using a speculative-chunk + handoff-stitch protocol (chunk 0 starts at the exact header-skip boundary; later chunks start speculatively via `EntityScanner::new_at`, and a serial O(N) stitch drops each chunk's speculative prefix by binary-searching the previous chunk's validated handoff, with a serial-rescan fallback). The concatenated file-ordered stream reproduces the serial builder exactly, so the index is byte-identical (same keys, spans, and last-wins on duplicate ids), guarded by the mesh-determinism manifest and the `_with_index` GLB byte-identical tests. Measured 2.2-2.5x on the index build (schependomlaan 49MB / a 183MB / a 208MB model); it is memory-bandwidth-bound, so it approaches the ~4x Amdahl ceiling on higher-bandwidth hosts. wasm stays serial (rayon runs inline on wasm), so the browser path is unchanged; this speeds the native binaries (FFI bridge, Python wheel, CLI-native harnesses).

- [#1601](https://github.com/LTplus-AG/ifc-lite/pull/1601) [`08fef99`](https://github.com/LTplus-AG/ifc-lite/commit/08fef99b5b1ffa2561cb4049efbd51f15d6daad9) Thanks [@louistrue](https://github.com/louistrue)! - Add a per-worker placement-transform cache. `get_placement_transform_with_depth` recursively resolves each element's IfcLocalPlacement chain (parent PlacementRelTo \* local RelativePlacement) to a world `Matrix4<f64>` with no memoization, and the router is rebuilt fresh per element, so shared storey/building/site placement chains were recomposed for every one of a model's elements. The resolved transform is now memoized per worker (keyed by `placement.id`, stored as a `[f64;16]` column-major memo on the decoder, adopted/returned via the existing per-worker `WorkerCacheGuard`), so shared parent chains compose once per worker instead of once per element. Byte-identical: for a well-formed acyclic placement DAG the transform is a pure function of `placement.id`, and only the real computed transforms (local/linear/grid) are cached (never the depth-guard/identity fallbacks), so `Matrix4::as_slice` <-> `from_column_slice` round-trips bit-for-bit (mesh-determinism manifest passes with no re-pin). The per-worker slot is acquired with `try_lock` (the [#1587](https://github.com/LTplus-AG/ifc-lite/issues/1587) non-reentrancy discipline) so a faceted-brep nested `par_iter` work-steal cannot self-deadlock. Measured ~6.4% off the geometry phase (larger on deep-hierarchy models); helps the browser, where each worker resolves placements per element.

## 3.0.6

### Patch Changes

- [#1587](https://github.com/LTplus-AG/ifc-lite/pull/1587) [`6025276`](https://github.com/LTplus-AG/ifc-lite/commit/6025276f8287f44a0627a13f222377a2e6691176) Thanks [@louistrue](https://github.com/louistrue)! - Fix a native multithreaded self-deadlock in `process_geometry`. The persistent per-worker CartesianPoint cache is a `Vec<Mutex<FxHashMap>>` indexed by `rayon::current_thread_index()` and locked across the whole element job; faceted-brep triangulation nests a rayon `par_iter`, so a worker blocked at that nested join can work-steal another element job onto its own thread index and re-lock the non-reentrant `Mutex` it already holds, deadlocking the pool (reproduced reliably on faceted-brep-heavy models). The cache is now acquired with `try_lock`, and the rare re-entrant work-stolen job falls back to a throwaway cache. Output is byte-identical (the cache is pure memoization of deterministic coordinates, so a miss just re-decodes). The browser meshes single-threaded per worker and was never affected; this corrects the native path (FFI / Python wheel / native harnesses).

## 3.0.5

### Patch Changes

- [#1579](https://github.com/LTplus-AG/ifc-lite/pull/1579) [`1d53646`](https://github.com/LTplus-AG/ifc-lite/commit/1d536460663b8ce607fb648ab2e996ac445ff651) Thanks [@louistrue](https://github.com/louistrue)! - Faster STEP parsing: the entity scanner's `find_entity_end` now uses a SIMD `memchr2` scan for the record terminator instead of a per-byte loop. It runs on every entity of every model, through both the entity-index build and the processor scan loop (they share the scanner), and parse is single-threaded, so it directly reduces time-to-first-geometry. Measured: isolated scanner walk -36% to -64%, full parse phase -12% to -30%, total load -8% to -19% across a range of models (small architecture to a 218 MB MEP model). Output is byte-identical (no mesh-determinism manifest change).

- [#1584](https://github.com/LTplus-AG/ifc-lite/pull/1584) [`fcbb667`](https://github.com/LTplus-AG/ifc-lite/commit/fcbb6679dd752f5b8be670c6a9e2d3fdc0b57e3d) Thanks [@louistrue](https://github.com/louistrue)! - Faster mesh orientation: `orient_mesh_outward` (run on every element and sub-mesh to make faceted-brep / merged-body winding consistent and outward) built its edge adjacency in a `FxHashMap<(u32,u32), Vec<usize>>` — one tiny heap `Vec` per welded edge, ~1.5 allocations per triangle, rebuilt from scratch per mesh. That per-edge `Vec` is replaced with an inline fixed-capacity incidence record (two triangle slots + a true count), and the weld/edge maps are pre-reserved. A boundary edge has one incident triangle and a manifold edge exactly two; non-manifold edges (count > 2) are skipped before the slots are read, so only the first two triangles are ever consulted — in the same scan order as before. Output is byte-identical (no mesh-determinism manifest change; verified against the previous implementation across an exhaustive cube-flip + millions of random-topology meshes). It removes ~1.3M tiny allocations per pass on a mesh-heavy model and measures a ~14% faster geometry phase / +16% mesh throughput there (structural steel, Tekla / Revit faceted-brep — the models where CSG is not the bottleneck).

- [#1583](https://github.com/LTplus-AG/ifc-lite/pull/1583) [`7c65f23`](https://github.com/LTplus-AG/ifc-lite/commit/7c65f232952dcf0c1f7f6ebee3605fd556323035) Thanks [@louistrue](https://github.com/louistrue)! - Faster STEP parsing: build the entity index in a single file walk instead of two. The pipeline previously scanned the whole file once in `build_entity_index` and again in the processor scan loop (both drive the same `EntityScanner`). The index is now built inline during the existing scan loop, so the file is traversed once. Parse is single-threaded, so this shaves the time-to-first-geometry gate; the saving is one full scanner traversal and scales with file size (measured -9% on the entity-scan phase and -7% on total load for a 47 MB model; larger on bigger files). Output is byte-identical (no mesh-determinism manifest change): the inline index is provably the same map `build_entity_index` produced, and the scan-phase decoder only needs local `decode_at` (no index) until the completed index is installed before the first reference resolution.

## 3.0.4

### Patch Changes

- [#1562](https://github.com/LTplus-AG/ifc-lite/pull/1562) [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db) Thanks [@louistrue](https://github.com/louistrue)! - Weld per-face-duplicated faceted-brep vertices at the mesh SOURCE instead of per export. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicates every shared corner once per incident face (~3-6x). That collapse now happens once, at the single per-element mesh funnel (`build_mesh_data` in `produce_element_meshes`), so every element -- render, GLB/OBJ export, and analysis -- arrives welded in its `MeshData`, and the previously separate per-export welds (from-bytes `to_yup` and the viewer's from-meshes GLB path) are removed as redundant. The weld keys on the exact position plus a quantized normal, so creases (a cube corner shared by three faces with distinct normals) stay split and flat/crease shading is preserved; world triangles, winding, and the world AABB are unchanged. It is deterministic and byte-identical cross-arch (native == wasm32, positions and topology identical, only the documented libm-trig normals differ), and closes the volume/watertightness gap for non-voided faceted breps on the render path (voided elements already welded via the coplanar-facet pass). The mesh-output determinism manifests are re-pinned for the one affected battery element (the round column [#500](https://github.com/LTplus-AG/ifc-lite/issues/500), an extruded circular profile: 216 -> 144 vertices, triangle count unchanged).

## 3.0.3

### Patch Changes

- [#1553](https://github.com/LTplus-AG/ifc-lite/pull/1553) [`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d) Thanks [@louistrue](https://github.com/louistrue)! - Shrink GLB exports by welding per-face-duplicated vertices. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicated every shared corner once per incident face (~3-6x) -- the direct cause of the ~8x-larger GLBs seen on structural (faceted-brep-heavy) models versus reference extractors. Exports now collapse vertices that share an identical position and coinciding normal at the single glTF write funnel, then remap indices. World triangles, the world AABB, and flat/crease shading are preserved exactly (creases keep distinct normals and stay split); the weld is deterministic and cross-arch, applies to every GLB path (in-memory, streaming, bounded, and the viewer's from-meshes export), and leaves `process_geometry` output and the mesh-output determinism manifests untouched.

## 3.0.2

### Patch Changes

- [#1541](https://github.com/LTplus-AG/ifc-lite/pull/1541) [`e8997ea`](https://github.com/LTplus-AG/ifc-lite/commit/e8997ea79a473c443e524151fea4ad9470a4f42d) Thanks [@louistrue](https://github.com/louistrue)! - Fix shredded geometry in georeferenced IFC4.3 infrastructure models (e.g. Quadri/Trimble road exports). RTC-offset detection sampled a bogus `(0,0,0)` world position for origin-placed, curve-only entities such as `IfcAlignmentSegment` (their only representation is an axis curve, so no body vertex could be read). Those spurious origin votes outnumbered the handful of large-coordinate solids and dragged the detected re-basing offset to zero, so vertices at national-grid magnitudes (~166 km) were cast to f32 with ~16 mm quantization and small features (signals, kerbs) rendered mangled. Curve/axis-only elements now abstain from the RTC sample when they have no meshable body representation, letting the real solids anchor the offset; body elements at the origin still cast their "no shift" vote. Fixes [#1526](https://github.com/LTplus-AG/ifc-lite/issues/1526).

## 3.0.1

### Patch Changes

- [#1531](https://github.com/LTplus-AG/ifc-lite/pull/1531) [`307e56f`](https://github.com/LTplus-AG/ifc-lite/commit/307e56f71ec869e648c15075ce0144235e231ec6) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` solids. Round HVAC duct elbows — a circular profile swept along a trimmed circular-arc directrix, how Revit exports IFC4.3 duct bends — had no geometry processor registered and were silently dropped from the model. They now mesh as swept tubes (a rotation-minimising frame carries the section along the directrix, exact for the circular cross-sections these fittings use). Fixes [#1485](https://github.com/LTplus-AG/ifc-lite/issues/1485).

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

- [#1499](https://github.com/LTplus-AG/ifc-lite/pull/1499) [`6a515ba`](https://github.com/LTplus-AG/ifc-lite/commit/6a515ba31bbe31bb6f018f7476cc9616e4691448) Thanks [@louistrue](https://github.com/louistrue)! - Add `IfcAPI.getPipelineDiagnostics()`: a structured, versioned per-load diagnostics object (schemaVersion + summed geometry wall time, mesh/triangle counts, degenerate-backstop drops, and CSG failure aggregates) accumulated across every `processGeometryBatch*` call and reset on load boundaries. Complements the existing `diagnoseGeometry` channel; always on (cheap counters, JS clock so it is wasm-safe). Native geometry diagnostics also gain structured `tracing` coverage behind a default-off `observability` cargo feature; default builds are byte-unchanged.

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

- [#1495](https://github.com/LTplus-AG/ifc-lite/pull/1495) [`66f31ac`](https://github.com/LTplus-AG/ifc-lite/commit/66f31acb761209f7cf78e83ef01c02a1ec3dc13a) Thanks [@louistrue](https://github.com/louistrue)! - Quantized GLB exports now route through the bounded streaming assembler above the 64 MB threshold too (byte-identical to the in-memory quantized layout on models without instanceable groups), and the wasm crate is clippy-clean: the dead colour/parse-event/JS-helper functions were removed and the remaining mechanical warnings fixed.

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

## 2.14.0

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

## 2.13.4

### Patch Changes

- [#1404](https://github.com/LTplus-AG/ifc-lite/pull/1404) [`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC2X3 `ePset_MapConversion` / `ePset_ProjectedCRS` georeferencing so the authored EPSG code is read (not a fallback `EPSG:4326`), and route those models into the Cesium / federation pipeline.

  IFC2X3 has no native `IfcMapConversion`/`IfcProjectedCRS`, so tools like `ifc-georeferencer` store georeferencing in property sets per the buildingSMART guide. Three bugs dropped these models to the legacy `IfcSite` lat/long (`EPSG:4326`), so two files differing only by CRS (`EPSG:7415` RD+NAP vs `EPSG:28992` RD) both displayed the same wrong CRS:

  - The pset-name match was case-sensitive (`ePSet_`/`EPset_`) and missed the real-world `ePset_` casing — now matched case-insensitively in both the TS (`extractGeoreferencing`) and Rust (`GeoRefExtractor`) extractors.
  - The ePSet path never read `ePset_ProjectedCRS.Name` (nor `MapConversion.TargetCRS`), so the EPSG code was discarded — now surfaced, with typed `IFCLABEL(...)`/`IFCLENGTHMEASURE(...)` values unwrapped.
  - The viewer's on-demand extractor never loaded the property sets at all — now pulls in the georef ePSets + their values (only when no `IfcMapConversion` exists, deferred-atom safe).

  The viewer's Cesium/federation gate accepts the `ePSetMapConversion` source, and ePSet offsets are scaled by the project length unit (millimetres for these files) so the model reprojects to the correct location instead of ~1000× out of range. The offline reproject fallback for the compound `EPSG:7415` (datum reported as `RD`) now carries the Kadaster `+towgs84` shift.

## 2.13.3

### Patch Changes

- [#1397](https://github.com/LTplus-AG/ifc-lite/pull/1397) [`7b265f4`](https://github.com/LTplus-AG/ifc-lite/commit/7b265f4c900a020cd4566e9abcc84bc792576812) Thanks [@louistrue](https://github.com/louistrue)! - Fix arched (degree-trimmed arc) openings rendering as full circles on Revit/EDM exports ([#1367](https://github.com/LTplus-AG/ifc-lite/issues/1367)). These exporters write entity records with a space after the `=` (`[#1593796](https://github.com/LTplus-AG/ifc-lite/issues/1593796)= IFCPROJECT(`) and place `IFCPROJECT` plus the unit chain near the file tail. The streaming meta resolver's `find_ifcproject_id` searched for the literal `=IFCPROJECT(` (no space), so it found no project and the unit assignment silently defaulted (length → metres on a millimetre model, plane-angle → radians on a degree model). With the angle treated as radians, an `IfcTrimmedCurve` arc trimmed at `65.91°`/`114.08°` swept ~48 radians (~7.6 full turns), so an arched window opening cut a full-circle "void sphere" through the wall. The project scan now tolerates whitespace around `=`, and the plane-angle resolver reports an unresolved partial-index chain as "retry on a full index" (mirroring the length resolver) instead of masking it as the radian default, so a degree unit whose `IFCMEASUREWITHUNIT` lands past the streaming gate still resolves.

## 2.13.2

### Patch Changes

- [#1342](https://github.com/LTplus-AG/ifc-lite/pull/1342) [`c7c58c0`](https://github.com/LTplus-AG/ifc-lite/commit/c7c58c09e40fe40be5cc14cadf95beac18130ea5) Thanks [@louistrue](https://github.com/louistrue)! - Decode STEP string escapes (`\X2\`, `\X4\`, `\X\`, `\S\`, `\P\`) in the Rust parser so entity names and property values surface as native UTF-8, matching the TypeScript `decodeIfcString`. Previously the Rust/CLI/server path left the escapes literal (a name stored as `Name\X2\00FC\X0\` came through unescaped), while the browser parser decoded them, so the two paths disagreed on non-ASCII text. The Rust and TS decoders are now pinned to one shared test-vector fixture so they cannot drift.

- [#1351](https://github.com/LTplus-AG/ifc-lite/pull/1351) [`18187fa`](https://github.com/LTplus-AG/ifc-lite/commit/18187facd6fa6fec15a23ef5e3263353730c5d8b) Thanks [@louistrue](https://github.com/louistrue)! - Sample `IfcSweptDiskSolid` directrix arcs in full 3D. A directrix segment that is an `IfcTrimmedCurve` over an `IfcCircle`/`IfcEllipse` was sampled through the 2D conic path and lifted with `z = 0`, dropping the arc's out-of-plane component. Rebar bend arcs (Tekla `IfcReinforcingBar` bodies) live in the XZ plane, so the flattened arc landed in the wrong plane and twisted the swept tube — L-bars grew a spurious hook and U-bars crumpled (issue [#1348](https://github.com/LTplus-AG/ifc-lite/issues/1348)). The arc is now sampled against the conic's real 3D placement (centre + X/Y axes), honouring parameter and cartesian trim bounds. Fixes [#1348](https://github.com/LTplus-AG/ifc-lite/issues/1348) and the geometry half of [#1350](https://github.com/LTplus-AG/ifc-lite/issues/1350).

## 2.13.1

### Patch Changes

- [#1311](https://github.com/LTplus-AG/ifc-lite/pull/1311) [`207a4fb`](https://github.com/LTplus-AG/ifc-lite/commit/207a4fba4b86b2db67e8784b4d7b05a52cd86960) Thanks [@louistrue](https://github.com/louistrue)! - Reconstruct per-layer section fills from open (cap-free) material-layer bands. The geometry slicer no longer caps the layer interface planes — capping doubled each shared interface into a coincident, non-watertight "ghost face" sheet and ~tripled the triangle count on layered walls. With the interfaces left open, the 2D section's polygon builder is now bidirectional (each open band closes at the interface chord) and, for 3+ layer walls, stitches the disconnected end strips of an interior layer (which has no wall face) back into a closed fill at the interface chords — so every layer keeps its section fill.

  Harden that reconstruction on OPENING-cut walls so the 3D section cap covers every layer (no more wall-reads-hollow in section view). An opening splits each layer into disconnected solid chunks; the old greedy nearest-endpoint stitch hopped an interior layer's strip to the strip ACROSS the opening, emitting one self-overlapping polygon that bridged the void and failed to fill. Closure now runs along the interface lines (the principal/length axis of the band, so it is robust to rotated walls): endpoints are paired CONSECUTIVELY along each interface line, which closes each solid chunk and leaves the opening between chunks empty. Ambiguous layouts fall back to the previous stitch, so no case is made worse.

  Add an opaque base-cap backstop so a 3D section cut can NEVER read see-through, even on a wall the per-layer reconstruction cannot resolve. For each multi-material entity the builder also emits its full closed cross-section (the watertight union of the bands always closes, so this needs no interface stitching), carried in a new `Drawing2D.layerBaseCutPolygons` that ONLY the 3D section overlay consumes (the flat 2D drawing, SVG export, and measure/snap paths are untouched). The overlay draws this opaque base first and the per-layer colours over it, so the colours show where they reconstruct and solid cut material shows everywhere else.

  Fix multilayer walls reading HOLLOW in normal (uncut) 3D, not just in section. The renderer backface-culled material-layer slices on the assumption their winding was reliably outward — correct for the OLD closed per-layer slabs (the cull hid their coincident interface caps). Since the slabs became open bands whose union is the wall's watertight outer skin (no caps), and IFC winding is not reliably outward, culling dropped inward-wound faces and punched holes, so the wall looked like a thin see-through shell. Layer slices now render DOUBLE-SIDED like all other IFC geometry: every face of the watertight skin draws, so the wall reads solid. With no coincident caps left there is nothing to z-fight, so the cull that motivated the special pipeline is removed (the `GEOM_CLASS_LAYER_SLICE` tag stays — it now only marks per-layer section fills).

## 2.13.0

### Minor Changes

- [#1322](https://github.com/LTplus-AG/ifc-lite/pull/1322) [`9544b4d`](https://github.com/LTplus-AG/ifc-lite/commit/9544b4d4c2b3502994d59f4af13cfb1661e87044) Thanks [@Blogbotana](https://github.com/Blogbotana)! - GLB export: add a `lit` option (default `true`) so exported models render with
  standard PBR lighting in external viewers instead of flat `KHR_materials_unlit`.
  `GeometryProcessor.exportGlb(.., lit?)` and `exportGlbFromMeshes(meshes, includeMetadata?, lit?)`
  now emit lit materials by default; pass `lit: false` for the previous flat,
  apparent-colour look. Normals were always written — only the unlit material
  extension suppressed shading. ([#1321](https://github.com/LTplus-AG/ifc-lite/issues/1321))

## 2.12.0

### Minor Changes

- [#1295](https://github.com/LTplus-AG/ifc-lite/pull/1295) [`cd466b9`](https://github.com/LTplus-AG/ifc-lite/commit/cd466b940545697fa0e933a2154208d9c0f8cc9f) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Skip tiny detail cuts in the preview tessellation tiers ([#1286](https://github.com/LTplus-AG/ifc-lite/issues/1286)).

  In the `Lowest`/`Low` tessellation tiers, an `IfcBooleanResult` DIFFERENCE whose
  cutter's max dimension is below 10% of the host's (a small steel cope/notch, a
  minor detail recess) is now skipped and the host renders un-cut. On
  boolean-heavy Tekla steel models the exact `subtract` per cut dominates load
  time and almost every cut is such a small local notch, so dropping them in the
  preview tiers recovers Manifold-class load times (170_KM geometry ~7.6 s →
  ~1.1 s, ~6.9×) with no parallelism and full determinism. `Medium` (the default)
  and finer keep every cut — byte-identical to before. The threshold is tunable
  natively via `IFC_LITE_FAST_CUT_RATIO`.

## 2.11.1

### Patch Changes

- [#1270](https://github.com/LTplus-AG/ifc-lite/pull/1270) [`df607ef`](https://github.com/LTplus-AG/ifc-lite/commit/df607effd3a4cf2e0fb2898e14cb385df6d8e8d0) Thanks [@louistrue](https://github.com/louistrue)! - Bump the wasm package for the rotated-wall void-overcut fix ([#1167](https://github.com/LTplus-AG/ifc-lite/issues/1167)). The fix is
  Rust geometry code compiled into `@ifc-lite/wasm`, but its original changeset
  bumped only `@ifc-lite/geometry` — so the package that actually carries the
  compiled fix never got a release. This patch bumps `@ifc-lite/wasm` (and
  cascade-patches `@ifc-lite/geometry`, which depends on it) so consumers pinning
  the wasm package receive the corrected geometry. Also includes the [#1259](https://github.com/LTplus-AG/ifc-lite/issues/1259)/[#1270](https://github.com/LTplus-AG/ifc-lite/issues/1270)
  review follow-ups: per-opening frame gating in the local-frame cut, faithful
  per-cutter depth direction, and a both-bounds finiteness check.

## 2.11.0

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

## 2.10.0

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

## 2.9.1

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

## 2.9.0

### Minor Changes

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - Add two interactive editing operations to `SpacePlateHandle` (the persistent space-topology editor):

  - `dissolveVertex(v)` — dissolve a degree-2 vertex, welding its two incident edges into one straight edge between the neighbours (the inverse of `splitEdge`). Rejects wall junctions (degree ≥ 3) and welds that would duplicate an edge.
  - `addFace(coords, source)` — author a new room face from a flat ring `[x0, y0, x1, y1, …]`; winding is normalised to CCW and the room becomes its own connected component. Rejects rings that are too short, self-intersecting, or near-zero area.

  Backed by new `dissolve_vertex` / `add_face` operations in the `ifc-lite-geometry` `space_dcel` core.

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - `SpacePlateHandle` gains `fromWallRects(rectCoords, snapTolerance, minArea)`: build
  a plate from each wall's footprint **rectangle** (4 corners, wall-major) instead of
  its centreline. Rooms are detected as the bounded **gaps between** the rectangles
  (a face is a room iff its centroid is outside every rectangle), so the room
  boundary lands on the wall faces with no centreline distribution bias — then each
  room is LIFTED to its wall axis, so the returned plate is a normal centreline plate
  whose room outlines are the wall axes and whose vertices are the editable nodes.
  Every edit op (drag / split / merge) therefore acts directly on what's displayed,
  and `netOutline(face, inset)` recovers the inner (net) / outer (gross) faces.

  Room classification is now a stable per-face flag set once at build and carried
  through edits (split inherits it, merge ORs it) — so dragging a vertex or cutting a
  room can no longer silently re-classify faces into phantom rooms.

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - Extend `SpacePlateHandle` (the persistent space-topology editor) with orphan
  removal and engine-computed wall-boundary outlines:

  - `removeEdge(edge)` — remove a wall, choosing the right semantics from its two
    faces: union two real rooms, or delete a bridge/spur wall and auto-clean the
    orphaned inner lines + nodes it leaves; a real enclosing wall is refused.
  - `prune()` — sweep the plate clean (dangling spur walls, isolated nodes,
    redundant collinear nodes); returns how many elements were pruned. Build also
    auto-prunes so derived plates start as just their rooms.
  - `netOutline(face, inset)` — the room outline offset to the net (inner) or
    gross (outer) wall face, using each edge's own wall half-thickness with
    topology-aware shared-edge pinning (no fuzzy edge↔wall matching).

## 2.8.1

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

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Per-element local frame: eliminate f32 "fan" corruption on building-scale and georeferenced models.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (a model whose extent reaches ~200 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there, so vertices closer than one ULP collapse to the same value and the triangles joining them fan out as long needles across the model. Lowering the global RTC threshold is the wrong lever (it is reserved for >10 km federation re-basing), and a single global recentre still leaves the model genuinely spanning ~200 m.

  Each element's vertices are now stored RELATIVE to a per-element `MeshData.origin` (the f64 AABB centre, snapped to the kernel reconcile grid `1/65536 m`), so the f32 coordinates stay element-small and collapse-free at any building or georef scale; the world position is `origin + position`. The renderer reconstructs world space with a per-batch model-matrix translate around a single shared scene origin (so abutting elements in different colour batches stay bit-coincident with no seam z-fighting), and the selection-highlight / GPU-picker buffers replicate the batch's exact f32 path so highlights are bit-coincident with no depth bias. The local frame is ON for the wasm (viewer) path and opt-in for native/server, so determinism snapshots and server output stay absolute-coordinate byte-identical.

  Every world-space consumer of element geometry now folds `origin` (`world = origin + position`): camera/scene bounds, the CPU raycast + BVH narrow phase, snap detection, the section cutters (CPU + GPU), the BIM↔scan deviation BVH, the spatial index, clash (world-frame triangles fed to both the TS and Rust kernels), the glTF / IFC5 / Parquet exporters, the Cesium GLB overlay, the construction-projection outline + storey-band derivation, and the federation alignment / mesh-duplicate paths. `MeshData.origin` is serialized in the geometry cache (format version 6, which auto-heals stale entries). Position differences (normals, edge vectors, areas) are origin-invariant and unchanged.

  This composes with the sub-grid sliver hygiene pass: the local frame removes the f32-storage fans, and `Mesh::clean_degenerate` removes the sub-grid slivers the finer-grained CSG host emits.

## 2.8.0

### Minor Changes

- [#1070](https://github.com/LTplus-AG/ifc-lite/pull/1070) [`ee899f5`](https://github.com/LTplus-AG/ifc-lite/commit/ee899f5c7ad4d58ce1915ca1c7b3a91477bd099d) Thanks [@louistrue](https://github.com/louistrue)! - Accept IFC files that contain non-UTF-8 string bytes instead of rejecting or
  sanitizing the whole file (fixes [#1023](https://github.com/LTplus-AG/ifc-lite/issues/1023)).

  Raw-byte scanning, the pre-pass, and geometry-processing APIs now operate on
  byte slices, so files exported by BIM tools with Latin-1/Windows-1252
  characters (e.g. `é`, `ä`, `°`) load instead of erroring out. Invalid bytes are
  decoded lossily per field — only the affected string is touched — and the
  original raw bytes are preserved for callers that want to re-decode them. No
  full-file UTF-8 validation is performed, so large/memory-mapped files are not
  penalized.

  Note for Rust crate consumers — this is a breaking change to the
  `ifc-lite-core` public API: `EntityScanner`, `EntityDecoder`,
  `build_entity_index`, `parse_entity`, and `parse_stream` now accept
  `T: AsRef<[u8]> + ?Sized` (e.g. `&[u8]`, `&str`, `Vec<u8>`, mmap buffers)
  instead of `&str`. Existing `&str` callers continue to compile; code that
  relied on the input being `&str` should switch to byte slices.

## 2.7.0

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

## 2.6.1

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

## 2.6.0

### Minor Changes

- [#1025](https://github.com/LTplus-AG/ifc-lite/pull/1025) [`c003017`](https://github.com/LTplus-AG/ifc-lite/commit/c0030175e82f194183b60492c1de34eca6b5d691) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Expose the consumer-configurable tessellation quality ([#976](https://github.com/LTplus-AG/ifc-lite/issues/976)) on the SDK/WASM surface. `IfcAPI.setTessellationQuality('lowest' | 'low' | 'medium' | 'high' | 'highest')` selects the detail level applied by every subsequent `processGeometryBatch` call, and `@ifc-lite/geometry`'s `GeometryProcessor` accepts a `tessellationQuality` constructor option plus a `setTessellationQuality()` runtime setter that forward the level to the main-thread, streaming and worker-pool WASM paths. Unset / `'medium'` reproduces the engine's historical densities byte-for-byte, so existing consumers see no change; lower levels coarsen curved geometry for throughput, higher levels reduce faceting on pipes / cylinders / NURBS at a proportional triangle-count cost.

## 2.5.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

## 2.5.0

### Minor Changes

- [#1022](https://github.com/LTplus-AG/ifc-lite/pull/1022) [`7bd0459`](https://github.com/LTplus-AG/ifc-lite/commit/7bd045963b1339a35bd73d1aad18ff29de7db692) Thanks [@louistrue](https://github.com/louistrue)! - feat(spaces): interactive Space Sketch (DCEL) editor + headless generation

  A topology-aware space editor built on a persistent half-edge (DCEL) plate in
  the Rust geometry core, exposed via a stateful `SpacePlateHandle` wasm binding:

  - **Derive** rooms from a storey's walls, **drag** a shared vertex (both rooms
    follow), **split** a room between corners _or_ new nodes added anywhere on a
    wall, **merge** rooms across a shared wall, with undo/redo, and **bake** to
    real `IfcSpace` (via the existing `addSpace` path).
  - **Wall-axis recognition fixes** in `@ifc-lite/create`: read the extractor's
    reliable entity type instead of the columnar table's `'Unknown'` sentinel
    (every `Curve2D` Axis polyline — e.g. all of AC20-FZK-Haus — was skipped), and
    a body-footprint fallback (face sets, `IfcFacetedBrep`, vertically-extruded
    rect / arbitrary / IndexedPolyCurve profiles) for walls without an Axis.
  - Viewer "Space Sketch" tool: storey list with resolved names, auto-derive on
    selection, auto-escalating + manual snap tolerance to close centreline corner
    gaps.
  - **Headless generation** — derive IfcSpace across storeys from the CLI
    (`ifc-lite generate-spaces`), the SDK (`bim.spaces.generate`), or as a library
    function (`generateSpaces` from `@ifc-lite/create`), with auto-escalating snap,
    storey-datum ("slab") floor-to-floor heights, and rectangular corner cleanup
    ported into the TS detector.
  - **Production-grade baked spaces** — every derived `IfcSpace` now carries
    `Qto_SpaceBaseQuantities` (GrossFloorArea / NetFloorArea / GrossPerimeter /
    Height / GrossVolume, schema-aware) and an `IfcRelSpaceBoundary` per bounding
    wall. Generated spaces are stamped with `ObjectType 'IfcLite:GeneratedSpace'`,
    and a re-run skips a model that already contains them (idempotent; `--force`
    to override).

## 2.4.2

### Patch Changes

- [#1013](https://github.com/LTplus-AG/ifc-lite/pull/1013) [`1ff05f2`](https://github.com/LTplus-AG/ifc-lite/commit/1ff05f2637ce20e8b57ebc21e7d0b05da270a1e1) Thanks [@louistrue](https://github.com/louistrue)! - Fix inside-out shading on extruded solids whose outer profile is authored counter-clockwise (e.g. the AC20-FZK-Haus roof slab). `create_side_walls` stored the inward in-plane normal regardless of the loop winding, so under the renderer's normal-based, double-sided lighting the side faces shaded as if lit from inside. The side-wall normal is now oriented outward via the profile's signed area, so it agrees with the (already-outward) triangle winding. CW outer loops and holes are byte-identical to before; caps were already winding-independent. The tapered (`IfcExtrudedAreaSolidTapered`) path is oriented the same way for consistency.

## 2.4.1

### Patch Changes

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

## 2.4.0

### Minor Changes

- [#989](https://github.com/LTplus-AG/ifc-lite/pull/989) [`1effb90`](https://github.com/LTplus-AG/ifc-lite/commit/1effb900edd0a70db75f90839a4cc9f8fecb8d5e) Thanks [@louistrue](https://github.com/louistrue)! - Add `meshOutline2d(positions, indices, axis, flipped)` — a winding-robust 2D
  footprint outline of a triangle mesh for construction projection ([#979](https://github.com/LTplus-AG/ifc-lite/issues/979)). It
  projects every triangle to the section plane and unions the areas via
  `i_overlay`, so the footprint is correct regardless of the mesh's (unreliable)
  triangle winding — unlike normal-based silhouette extraction. Returns a
  `MeshOutlineJs` handle exposing the contour rings plus the element's extent
  along the cut axis for band classification.

- [#998](https://github.com/LTplus-AG/ifc-lite/pull/998) [`b6f352f`](https://github.com/LTplus-AG/ifc-lite/commit/b6f352f75e1431cf926eca0dcb3344aead140c2f) Thanks [@louistrue](https://github.com/louistrue)! - Add a 3D **Model / Types** view switch (turns the [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) type geometry into a feature).

  The viewer mesh path (`processGeometryBatch`) now always emits an `IfcTypeProduct`'s `RepresentationMap` geometry, tagging each mesh with a `geometryClass`: `0` = occurrence, `1` = orphan type (no occurrence — buildingSMART annex-E showcase files), `2` = instanced type-library shape (a type linked to an occurrence via `IfcRelDefinesByType`). `MeshDataJs.geometryClass` (wasm) and `MeshData.geometryClass` (`@ifc-lite/geometry`) carry it across the boundary.

  The viewer's Visibility menu gains a Model/Types segmented control. **Model** (default) shows occurrences + orphan types and hides class‑2 type-library shapes — so the AC20/ArchiCAD "duplicate boxes at the wrong position" never appear. **Types** shows the type library (classes 1 + 2 at their map origins) and hides occurrences. The switch re-filters the cached mesh set instantly (no reload) and the choice persists across reloads.

  The native `process_geometry` path is unchanged — it still suppresses instanced-type geometry so server/CLI/SDK exports never duplicate it.

### Patch Changes

- [#994](https://github.com/LTplus-AG/ifc-lite/pull/994) [`35413b9`](https://github.com/LTplus-AG/ifc-lite/commit/35413b9efd0178cff6022f2b1092ac532868d6cd) Thanks [@louistrue](https://github.com/louistrue)! - Fix duplicate geometry rendered at wrong positions for ArchiCAD/AC20-style IFC files (regression from [#957](https://github.com/LTplus-AG/ifc-lite/issues/957)/[#962](https://github.com/LTplus-AG/ifc-lite/issues/962) "type-only geometry").

  The [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) orphan-`IfcTypeProduct` pass rendered a type's `IfcRepresentationMap` whenever no `IfcMappedItem` referenced it. But real-world exporters (e.g. ArchiCAD AC20: `AC20-FZK-Haus`, `C20-Institute-Var-2`) attach a `RepresentationMap` to nearly every door/window/furniture **type** while the **occurrence** carries its own direct body geometry — the type and occurrence are linked only by `IfcRelDefinesByType`, so the map is referenced by no `IfcMappedItem`. Every such type was therefore mis-classified as "orphan" and double-rendered at its `MappingOrigin`, producing a cluster of duplicate boxes at the wrong position (e.g. ~140 spurious meshes in `AC20-FZK-Haus`).

  Type-only geometry is now rendered only when the type has **no occurrence** — i.e. it is not the `RelatingType` of any `IfcRelDefinesByType`. The genuinely-orphan buildingSMART annex-E "tessellated shape with style" case (a type with no occurrence) still renders. Fixed across both mesh pipelines (the native `process_geometry` path and the viewer `buildPrePass*` + `processGeometryBatch` path) plus the render-time gate, with regression tests on both.

## 2.3.0

### Minor Changes

- [#939](https://github.com/LTplus-AG/ifc-lite/pull/939) [`90060b7`](https://github.com/LTplus-AG/ifc-lite/commit/90060b7eaad7a07bdab13907c1b52bb24fbc8597) Thanks [@louistrue](https://github.com/louistrue)! - Expose per-entity geometry hashes from `processGeometryBatch`:
  `IfcAPI.setComputeGeometryHashes(enabled, tolerance)` plus the
  `MeshCollection.geometryHashCount` / `geometryHashIds` / `geometryHashValues`
  getters. RTC-invariant and opt-in (off by default, so normal rendering pays
  nothing); consumed by the model-diff / compare feature to detect per-element
  geometry changes across revisions.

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

- [#962](https://github.com/LTplus-AG/ifc-lite/pull/962) [`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719) Thanks [@louistrue](https://github.com/louistrue)! - Render type-only tessellated geometry that has no occurrence ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)).

  buildingSMART annex-E "tessellated shape with style" files (and similar IFC
  type libraries) attach their geometry to an `IfcXxxType` via `RepresentationMaps`
  with no product instance, so the model displayed empty. The geometry now renders
  for any `RepresentationMap` that no `IfcMappedItem` instantiates — both in the
  native `process_geometry` path and the browser's `processGeometryBatch` viewer
  path — without double-rendering normally-instanced typed products. (The reported
  "unsupported `IfcBlobTexture`" was a red herring: the blob parses fine and the
  surface style falls back to its base colour; the geometry now renders flat white.
  Full texture rendering is tracked separately.)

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

## 2.1.6

### Patch Changes

- [#959](https://github.com/LTplus-AG/ifc-lite/pull/959) [`e293b3e`](https://github.com/LTplus-AG/ifc-lite/commit/e293b3eb106b0f179372a3075629a74c7bb12df6) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcIndexedColourMap` per-triangle colours being ignored in the viewer ([#858](https://github.com/LTplus-AG/ifc-lite/issues/858)).

  The browser geometry path (`processGeometryBatch`) only carried one dominant
  colour per tessellated face set, so a face set whose `ColourIndex` assigns
  different colours to different triangles rendered as a single solid colour. The
  per-palette-group split (shared with the native processor) is now applied on the
  WASM batch path too, so multi-coloured `IfcTriangulatedFaceSet` geometry renders
  with all its authored colours again.

## 2.1.5

### Patch Changes

- [#955](https://github.com/LTplus-AG/ifc-lite/pull/955) [`30235c9`](https://github.com/LTplus-AG/ifc-lite/commit/30235c90d922e12d383a6d9f60c028984709001b) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: tessellate `IfcTrimmedCurve` arcs whose bounds are `IfcCartesianPoint`s ([#953](https://github.com/LTplus-AG/ifc-lite/issues/953)). When a profile's trimmed conic uses `MasterRepresentation = .CARTESIAN.` (the trims are points, not `IfcParameterValue`s), the bounds were dropped — the arc defaulted to a full circle that, with `SenseAgreement = .F.`, wrapped to a zero-length arc and collapsed the profile to flat triangles. The cartesian bounds are now inverted through the circle's placement into parametric angles, with `MasterRepresentation` selecting parameter-vs-cartesian and a fallback to whichever flavour is authored. Restores the semicircular wall profiles in `Roof-01_BCAD`.

## 2.1.4

### Patch Changes

- [#949](https://github.com/LTplus-AG/ifc-lite/pull/949) [`9d9b344`](https://github.com/LTplus-AG/ifc-lite/commit/9d9b344c0234fcbc51279e2afa85bc04f0b12f09) Thanks [@louistrue](https://github.com/louistrue)! - Geometry correctness: seven fixes found by the IFC-vs-IfcOpenShell sweep ([#943](https://github.com/LTplus-AG/ifc-lite/issues/943)), each verified on both the Manifold and legacy BSP CSG kernels.

  - `IfcPolygonalBoundedHalfSpace` clip now removes the side the `AgreementFlag` designates as material (party/outside walls no longer collapse to a sliver).
  - Trimmed `IfcLine` basis on `IfcSurfaceOfRevolution` honours its cartesian trim (revolved fixtures were ~9.5× oversized).
  - Opening-cut epsilons scale with coordinate magnitude, so thin walls at building-scale coordinates are actually cut through instead of left sealed.
  - `IfcCShapeProfileDef` uses `Width` (not `Girth`) for the flange.
  - Radius-aware arc tessellation for trimmed conics — large-radius curved walls render smooth instead of faceted.
  - `IfcL/U/T/IShapeProfileDef` honour `FilletRadius` / `EdgeRadius` (rounded steel-section root fillets and toes).

- [#949](https://github.com/LTplus-AG/ifc-lite/pull/949) [`9d9b344`](https://github.com/LTplus-AG/ifc-lite/commit/9d9b344c0234fcbc51279e2afa85bc04f0b12f09) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: fix ~0.5 m vertex jitter on georeferenced models ([#948](https://github.com/LTplus-AG/ifc-lite/issues/948)). When a model's world offset lives in spatial-structure placements emitted late in the file (e.g. a Revit/French export with `IfcSite` at the end), `buildPrePassStreaming` detected the RTC offset from the partial index built up to the first ~50 geometry jobs, missed the offset, and the ~8×10⁶ m coordinates were cast to f32 (~0.5 m grid) before reaching the GPU. The streaming pre-pass now re-detects against a full index when the partial pass finds no offset and the `IfcSite` has not yet been scanned, so vertices are shifted local before the f32 cast. Gated so origin-local / early-site models do not pay for a second index build.

- [#949](https://github.com/LTplus-AG/ifc-lite/pull/949) [`9d9b344`](https://github.com/LTplus-AG/ifc-lite/commit/9d9b344c0234fcbc51279e2afa85bc04f0b12f09) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: a rotated/engulfing opening no longer over-cuts its host wall ([#947](https://github.com/LTplus-AG/ifc-lite/issues/947), advanced_model [#555433](https://github.com/LTplus-AG/ifc-lite/issues/555433), which collapsed to a ~1.5%-volume sliver). When a non-rectangular opening's bounding box engulfs the wall but its real profile excludes it, the kernel returns the un-cut host — which is correct — so the void router now keeps that result instead of falling back to a rectangular AABB cut that would delete the wall. High-poly openings rejected by the BSP operand cap (issue-635) still receive the AABB box, so genuinely-complex voids are not left uncut.

## 2.1.3

### Patch Changes

- [#920](https://github.com/LTplus-AG/ifc-lite/pull/920) [`5b34809`](https://github.com/LTplus-AG/ifc-lite/commit/5b348091ac9094a25aaa685fe0674bad4ba4be06) Thanks [@louistrue](https://github.com/louistrue)! - Unify IFC mesh styling between the browser and backend rendering paths ([#913](https://github.com/LTplus-AG/ifc-lite/issues/913)).

  Colour resolution now lives in one shared place (`ifc_lite_processing::style`);
  the browser bindings delegate to it instead of carrying their own copy, so the
  two Rust paths can no longer drift:

  - Default type colours come from a single table. The four types that diverged
    render consistently now — `IfcCurtainWall` (glass blue), `IfcStairFlight`,
    `IfcFurnishingElement` (light wood), `IfcBuildingElementProxy`.
  - `IfcIndexedColourMap` is honoured end to end, including the per-triangle split
    ([#663](https://github.com/LTplus-AG/ifc-lite/issues/663) / [#858](https://github.com/LTplus-AG/ifc-lite/issues/858)), restoring per-triangle fidelity dropped in the [#874](https://github.com/LTplus-AG/ifc-lite/issues/874) pipeline
    unification.
  - Material-appearance styling (`IfcRelAssociatesMaterial` → material chain,
    [#407](https://github.com/LTplus-AG/ifc-lite/issues/407)) and the window frame/glass transparent-vs-opaque split resolve
    identically in both paths, and mapped (`IfcMappedItem`) sub-geometry inherits
    its underlying style.

## 2.1.2

### Patch Changes

- [#899](https://github.com/LTplus-AG/ifc-lite/pull/899) [`9defd29`](https://github.com/LTplus-AG/ifc-lite/commit/9defd2925812b64012e6391c1c541bcf11af312a) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Centre parameterised profiles on their bounding box.

  `IfcUShapeProfileDef`, `IfcLShapeProfileDef` and `IfcTShapeProfileDef` were
  generated from a corner instead of centred on their bounding box, so channels were
  offset by half the flange width, angles by half their leg lengths and tees by half
  their depth. The base profile is now centred before the swept-area `Position`
  placement is applied, matching the symmetric profiles (I-shape, rectangle, …) and
  the IfcOpenShell/Tekla/Revit convention.

## 2.1.1

### Patch Changes

- [#895](https://github.com/LTplus-AG/ifc-lite/pull/895) [`94d9116`](https://github.com/LTplus-AG/ifc-lite/commit/94d91161abc58b5804bd979d841d7475714ee5ad) Thanks [@louistrue](https://github.com/louistrue)! - Fix model federation: two models now load co-located at the correct scale
  instead of one being flung ~20 km away, dwarfed, or hanging on "Processing
  geometry".

  **Federation alignment (the regression).** When a model has no
  `IfcMapConversion` we synthesise a `source: 'siteLocation'` georeference from its
  `IfcSite` `RefLatitude`/`RefLongitude`/`RefElevation` so it can still be pinned on
  the location map. Since [#658](https://github.com/LTplus-AG/ifc-lite/issues/658) the federated add-model path treated that synthetic
  georef as real and ran it through the projected-CRS affine alignment — but its
  coordinates are geographic degrees plus a raw, un-unit-scaled site elevation, not
  projected metres. For the BIMcollab ARC/STR sample (which share a site GUID but
  carry `RefElevation` `0` vs `20000` mm) the height term placed the architectural
  model ~20 km below the structural one. Federation alignment now requires _true_
  georeferencing (`IfcMapConversion` + `IfcProjectedCRS`, via
  `hasStandardGeoreferencing`); site-location-only models stay in their own local
  frames where they already overlay correctly.

  **Unit scale.** The streaming geometry pre-pass (`buildPrePassStreaming`)
  resolved `unitScale` from a _partial_ entity index — only the rows up to the
  first `IFCPROJECT`. Many real exports (Revit) place `IFCPROJECT` and its
  `IFCUNITASSIGNMENT` _after_ the bulk of the geometry, so the assigned
  `IFCSIUNIT` wasn't indexed yet, `decode_by_id` failed, and resolution silently
  fell back to the metres default — rendering a millimetre model 1000× too large.
  The pre-pass now tries the partial index first (fast path for unit-first files)
  and falls back to a _complete_ index when the unit chain isn't yet decodable, so
  the scale is correct regardless of entity ordering. New
  `try_extract_length_unit_scale` in `ifc-lite-core` distinguishes "not yet
  resolvable from this index" from a genuine metres default; covered by unit tests.

  **Ingest watchdog (viewer).** The added-model ingest path
  (`parseStepBufferViewerModel`) gains the same size-aware stream watchdog the
  single-model loader already had, so a stalled geometry stream surfaces a
  recoverable error instead of hanging forever at "Processing geometry (N meshes)".
  The watchdog plus its iterator teardown are extracted into a shared
  `watchedGeometryStream` / `boundedIteratorReturn` helper (used by both loaders):
  the teardown is now bounded so an abandoned generator parked on the very stall
  the watchdog escaped can't re-wedge cleanup and swallow the timeout error.

  **Camera framing.** When a second model is added, the viewport now unions the
  bounds of all visible models and refits, so federated models are framed together
  instead of the camera staying on the first model.

## 2.1.0

### Minor Changes

- [#887](https://github.com/LTplus-AG/ifc-lite/pull/887) [`175f8e3`](https://github.com/LTplus-AG/ifc-lite/commit/175f8e3ed93acba35f2efcb57993dd137ff7a241) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4x3 `IfcGridPlacement` so products laid out on a structural grid
  land on their grid-axis intersections instead of stacking at world origin
  (issue [#883](https://github.com/LTplus-AG/ifc-lite/issues/883)).

  The fix is in the shared `ifc-lite-geometry` Rust crate, so it ships on both
  surfaces that compile it: the WebAssembly build (`@ifc-lite/wasm`) and the
  native server binary downloaded by `@ifc-lite/server-bin` (pinned to its own
  package version, so it needs the bump to pull a rebuilt binary). The desktop
  app (Tauri) and the Docker server image compile the same crate and pick the
  fix up through their own build pipelines.

  The placement resolver dispatched only on `IfcLocalPlacement` and
  `IfcLinearPlacement` — every other placement type fell through to identity.
  The reporter's `ifcgrid.ifc` placed 25 `IfcColumn`s via
  `IfcGridPlacement → IfcVirtualGridIntersection`, so they all collapsed onto
  the same spot instead of spreading across the grid.

  This change:

  - Recognises `IfcGridPlacement` in the placement resolver. `PlacementRelTo`
    (the grid's own placement) composes exactly like `IfcLocalPlacement`;
    `PlacementLocation (IfcVirtualGridIntersection)` is resolved by reading the
    two referenced `IfcGridAxis` curves, intersecting them in the grid plane,
    applying the per-axis lateral `OffsetDistances` (each axis shifted along its
    left normal) and the optional elevation, then composing `parent * local`.
  - Implements full `IfcGridPlacementDirectionSelect` coverage for
    `PlacementRefDirection`: an `IfcDirection` sets local +X directly; an
    `IfcVirtualGridIntersection` points local +X from the placement location to
    that second intersection; null / unresolved inherits the grid orientation.

  Out of scope (documented in code):

  - Grid axes are treated as straight lines (chord of the first→last curve
    sample); curved axes would need arc-length sampling.

  Regression coverage:

  - `grid_placement_tests` in `rust/geometry/src/router/transforms.rs` — inline
    unit tests that assert the resolved transform directly: the axis-intersection
    origin, both `PlacementRefDirection` variants, the `OffsetDistances`
    perpendicular shift + elevation, and `PlacementRelTo` composition. No
    committed fixture (per AGENTS.md §9); the unit tests are self-contained.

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

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Centralize IFC STEP entity scan selection behind a typed scanner helper, remove the unused duplicate `parseEntityOnDemand` implementation, keep the legacy `parse()` adapter on the shared scan path, route LOD exports through shared/adaptive ingestion paths, persist cache entity-index columns to avoid cache reload rescans, and update public docs away from legacy sync parse/geometry paths.

## 1.21.0

### Minor Changes

- [#871](https://github.com/LTplus-AG/ifc-lite/pull/871) [`cf01790`](https://github.com/LTplus-AG/ifc-lite/commit/cf01790e6b1859916d2f7df2b70ad0f562821416) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4x3 `IfcLinearPlacement` so products placed at a station along
  an `IfcAlignment` land on the alignment instead of at world origin
  (issue [#859](https://github.com/LTplus-AG/ifc-lite/issues/859)).

  The placement resolver previously dispatched only on `IfcLocalPlacement`
  — every other placement type fell through to identity. The reporter's
  `linear-placement-of-signal.ifc` (railway track with signals, signs and
  referents authored via `IfcLinearPlacement`) showed the obvious symptom:
  only one signal rendered, all stacked at world origin, instead of the
  dozens authored at varying stations along the gradient curve.

  This change:

  - Recognises `IfcLinearPlacement` in the placement resolver and resolves
    it by walking `RelativePlacement (IfcAxis2PlacementLinear)` →
    `Location (IfcPointByDistanceExpression)` → sampling the `BasisCurve`
    at `DistanceAlong`, then composing the curve-aligned frame with the
    authored lateral / vertical / longitudinal offsets. Falls back to the
    optional `CartesianPosition (IfcAxis2Placement3D)` when sampling fails
    rather than collapsing to identity.
  - Adds an `IfcGradientCurve` arm to `ProfileProcessor::get_curve_points`
    that delegates to the `BaseCurve` (attr 2). Without this every linear
    placement on a gradient curve errored out at the curve walker.
  - Adds an `IfcCurveSegment` (IFC4x3) fallback inside the composite-curve
    walker: emit each segment's `Placement.Location` as a sparse polyline
    sample and let the new linear-distance sampler interpolate between
    segment starts. For the railway fixture's long line segments this is
    exact at segment boundaries and within a few metres elsewhere — already
    a vast improvement over "all at origin". Per-segment parent-curve
    evaluation is follow-up scope.

  Out of scope (logged as follow-ups under [#859](https://github.com/LTplus-AG/ifc-lite/issues/859)):

  - Full `IfcGradientCurve` vertical evaluation so signals snap to the
    authored z grade instead of inheriting the base curve's z.
  - Per-segment `ParentCurve` sampling inside each `IfcCurveSegment` for
    sub-segment accuracy on clothoid / arc segments.

  Regression coverage:

  - `rust/geometry/tests/issue_859_linear_placement.rs` — drives the
    reporter's fixture. Asserts `Route Indicator_01` ([#3020](https://github.com/LTplus-AG/ifc-lite/issues/3020), station
    353.1 m) and `Route Indicator_02` ([#3031](https://github.com/LTplus-AG/ifc-lite/issues/3031), station 853.1 m) land in MGA
    projected territory (∼452 600 / 4 539 528 etc.) instead of world
    origin, with a measured separation within 10 m of the authored 500 m.
    Pre-fix both centroids collapsed to ≈ (0, 0, 0).

  Fixture `tests/models/issues/859_linear_placement_of_signal.ifc`
  (228 KB) added to the manifest.

## 1.20.0

### Minor Changes

- [#861](https://github.com/LTplus-AG/ifc-lite/pull/861) [`cc28f46`](https://github.com/LTplus-AG/ifc-lite/commit/cc28f4675b7cdca67ff6c97a6461337e17468fd2) Thanks [@louistrue](https://github.com/louistrue)! - Replace the in-tree BSP CSG kernel with Manifold (elalish/manifold) in
  the wasm build, matching the native path. Fixes the `RangeError: too
much recursion` / `unreachable executed` failures on degenerate IFC
  geometry (notably issue [#841](https://github.com/LTplus-AG/ifc-lite/issues/841) House.ifc) at the cost of ~250 KB added
  to the wasm bundle.

  The previous status — Manifold blocked on `wasm32-unknown-unknown` by
  upstream `wasm-cxx-shim` libc++ issues — was resolved in
  `wasm-cxx-shim` v0.5.0 / `manifold-csg-sys` 3.5.100 (May 2026). Flip
  `rust/wasm-bindings/Cargo.toml` to depend on
  `ifc-lite-geometry/manifold-csg-wasm-uu` and provision the
  cross-toolchain on Vercel via `scripts/vercel-install.sh`:

  - `dnf install clang20 lld20 cmake` from AL2023.
  - Fetch matching `libcxx-N.N.N.src.tar.xz` headers from the LLVM
    release page; cached under `/vercel/cache/wasm-cxx/` so subsequent
    deploys reuse them.

  Local dev: `brew install llvm lld` on macOS, `apt install clang-20
lld-20 libc++-20-dev libc++abi-20-dev` on Debian/Ubuntu. The
  wasm-cxx-shim toolchain file auto-detects standard install paths.

  `docs/architecture/geometry-pipeline.md` updated to reflect the new
  status, build prerequisites, and runtime properties (single-threaded
  on wasm, no exception runtime).

  Same correctness as the native Manifold path; wasm bundle grows from
  ~1.5 MB to ~1.7 MB after the existing `wasm-opt -O3` pass.

  ## Post-process for visual quality

  Manifold's raw output splits previously-single coplanar faces into
  many adjacent strips along the cutter boundary, and the verts on
  those strip boundaries are emitted as distinct (numerically
  near-coincident) topological points. Shipping that to the renderer
  as-is gave two visible artefacts on the PR's first deploy preview
  (`02_BIMcollab_Example.ifc`):

  1. **Scar lines on coplanar surfaces** — visible horizontal striations
     on walls / slabs / roofs where adjacent strips had slightly
     different vertex normals after per-vertex averaging.
  2. **Stretched sliver triangles** — long red "rays" shooting out of
     the building from rare boundary-intersection degenerate
     triangles.

  `manifold_to_mesh` now does a post-process pass:

  - Compute initial per-vertex face normals.
  - `Mesh::welded(1 µm position, 1 mrad normal)` — collapses pure
    numerical-noise duplicates while preserving crisp corner verts
    (perpendicular faces meeting at a point have distinct normals and
    stay separate).
  - Re-derive area-weighted normals on the welded mesh.

  The 1 µm tolerance is file-unit-relative (the CSG runs on the router's
  pre-scaled mesh) so it's safe for both metre and millimetre IFCs. An
  earlier attempt at the broader `Mesh::welded_by_position` collapsed
  legitimate distinct verts on rounded sanitary geometry and regressed
  `bath_csg_solid_test::subtracted_a_cavity` from ~0.55 m³ to 0.0326 m³;
  the normal-aware variant keeps the bath intact.

  Follow-up scope: a crease-angle smooth-group pass would make hard
  corners (wall-meets-floor) shade crisply while keeping coplanar
  surfaces uniform. The current post-process softens those corners
  slightly because position-only welding can't tell a real corner
  vertex from a numerical-noise duplicate without the normal-eps gate,
  and the gate's threshold is too tight to catch all the noise on
  boundary-coincident input.

- [#852](https://github.com/LTplus-AG/ifc-lite/pull/852) [`eada6ad`](https://github.com/LTplus-AG/ifc-lite/commit/eada6ad841d0dd5179088a8ba0b2bc6783d33e8d) Thanks [@louistrue](https://github.com/louistrue)! - Expose full 2D symbol data in the server's `ParseResponse` at parity
  with the browser-side parser (issue [#843](https://github.com/LTplus-AG/ifc-lite/issues/843)). The server now ships the
  same primitives the browser does: `IfcGrid` axis lines + bubble + tag
  glyphs, `IfcAnnotation` polylines, `IfcIndexedPolyCurve`,
  `IfcCircle` disks, `IfcEllipse` tessellations, `IfcTrimmedCurve` arcs
  with `PLANEANGLEUNIT` scaling + sense-agreement + wrap-around,
  `IfcCompositeCurve` recursion, `IfcGeometricSet` /
  `IfcGeometricCurveSet` recursion, `IfcMappedItem` with `MappingOrigin`

  - `MappingTarget` transform composition, `IfcTextLiteral` /
    `IfcTextLiteralWithExtent` with placement composition / `BoxAlignment`
    / cap-height derived from extent box, `IfcAnnotationFillArea` with
    outer ring + optional hole rings, and `IfcStyledItem` colour
    resolution (`IfcTextStyle` → `IfcColourRgb`, `IfcFillAreaStyle` →
    `IfcColourRgb`).

  The full 2 100-line extractor that used to live in
  `rust/wasm-bindings/src/api/symbolic.rs` has been moved into
  `ifc_lite_processing::symbolic` as the canonical implementation.
  Both pipelines now call the same function:

  - HTTP server: `extract_symbolic_data(&content) -> SymbolicData`
    serialised under `symbolic_data` in `ParseResponse`.
  - WASM bindings: `IfcAPI.parseSymbolicRepresentations(content)` is now
    a thin wrapper that calls `extract_symbolic_data` and converts the
    result into the existing `SymbolicRepresentationCollection`
    `wasm_bindgen` type via a new `from_data()` constructor.

  Net effect: zero behaviour change for the JS side (the
  `SymbolicRepresentationCollection` API surface is unchanged) but the
  server response now carries every primitive the renderer can paint,
  not just the scaffolding subset that the first cut had been
  deliberately scoped to.

  Coordinate handling at parity:

  - Per-product `ObjectPlacement` resolution via `IfcLocalPlacement`
    chain (translations accumulate after rotation by parent, rotations
    accumulate to orient symbols).
  - Per-representation `ContextOfItems.WorldCoordinateSystem` is
    composed in when present and non-trivial.
  - Auto-detected RTC offset is subtracted (same threshold the mesh
    pipeline uses).
  - Y-axis flip (`y → -y`) to match the renderer's section-cut coord
    convention.

  P1 review feedback from chatgpt-codex on the original commit
  (`symbolic.rs:181` — "Apply placements before emitting symbolic
  coordinates") was already addressed by an earlier commit on this
  branch (`ac72f039`) and remains addressed here: placements flow
  through `resolve_object_placement` for every entity.

  Regression coverage:

  - `rust/processing/tests/issue_843_symbolic_data.rs` — original
    three tests updated for the new behaviour. Grid extraction also
    emits axis lines + bubble texts now; the annotation-only count is
    filtered by `representation = "Annotation"`.
  - `rust/processing/tests/issue_843_symbolic_parity.rs` — four new
    tests driving a richer synthetic IFC4 file that exercises every
    new primitive family: `IfcCircle` disk, `IfcTextLiteralWithExtent`
    text, `IfcAnnotationFillArea` fill, `IfcEllipse` tessellation.
  - Full `cargo test -p ifc-lite-geometry --tests`: 267 passed,
    0 regressions.

### Patch Changes

- [#847](https://github.com/LTplus-AG/ifc-lite/pull/847) [`df912ca`](https://github.com/LTplus-AG/ifc-lite/commit/df912cafb1f3632abadee5134324165e5c1a084f) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcRationalBSplineSurfaceWithKnots` /
  `IfcBSplineSurfaceWithKnots` surfaces and `IfcSphere` CSG primitives
  when they appear directly under a `'Surface3D'` shape representation
  (issue [#842](https://github.com/LTplus-AG/ifc-lite/issues/842)).

  The B-spline tessellator (Cox-de Boor + rational weights) already
  existed for surfaces nested inside `IfcAdvancedFace`, but standalone
  surface items had no processor registered and `Surface3D`
  representations were filtered out at the router. Wire the same
  tessellator behind a `BSplineSurfaceProcessor`, add a `SphereProcessor`
  for the remaining `IfcCsgPrimitive3D` leaf used in the reporter's
  fixture, and allow `'Surface3D'` representations through the
  representation-type allow-list in `process_element` /
  `process_element_with_submeshes`.

  Regression coverage:

  - `rust/geometry/tests/issue_842_bspline_and_sphere.rs` — full pipeline
    against the reporter's NURBS marker fixture, asserting that the proxy
    containing the two 5×5 rational B-spline patches plus nine IfcSphere
    markers produces both surface tessellation and sphere meshes spanning
    the expected X extent.

  Fixture `tests/models/issues/842_rational_bspline_surface.ifc` added
  to the manifest (5.7 KB).

- [#849](https://github.com/LTplus-AG/ifc-lite/pull/849) [`9e2a644`](https://github.com/LTplus-AG/ifc-lite/commit/9e2a6440ff658f0c5fd58fc23d193fb8ddd897a4) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcAlignment` directrix curves and confirm `IfcGeographicElement`
  terrain meshes load (issue [#844](https://github.com/LTplus-AG/ifc-lite/issues/844)).

  `IfcGeographicElement` already routes through the standard pipeline —
  its `'Body','Tessellation'` representation hits the existing
  `TriangulatedFaceSetProcessor`. The issue was only ever the
  `IfcAlignment` side: in IFC4X1 the alignment carries its curve in a
  dedicated `Axis` (`IfcAlignmentCurve`) attribute and the file's
  `Representation` is typically `$`, so `process_element` bailed before
  reaching any geometry.

  Add `IfcAlignmentProcessor` that consumes the Axis curve via the
  existing `AlignmentCurve` evaluator (full IFC4X1 horizontal + vertical
  parser already used by `SectionedSolidHorizontalProcessor`) and
  samples it at 1 m intervals into a thin triangulated ribbon centred on
  the directrix. Short-circuit `process_element` for `IfcAlignment` so
  the missing-representation path falls through to the ribbon processor.

  Regression coverage:

  - `rust/geometry/tests/issue_844_terrain_and_alignment.rs` — drives the
    reporter's IFC4X1 fixture. Verifies both `IfcGeographicElement` [#30](https://github.com/LTplus-AG/ifc-lite/issues/30)
    (Terrain) tessellates and `IfcAlignment` [#59](https://github.com/LTplus-AG/ifc-lite/issues/59) (the 'A1' alignment,
    8 horizontal + 24 vertical segments) renders as a ribbon spanning
    more than 2 m on its longest axis.

  Fixture `tests/models/issues/844_terrain_and_alignment.ifc` (530 KB)
  added to the manifest.

- [#851](https://github.com/LTplus-AG/ifc-lite/pull/851) [`b2d6f2a`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6f2a023935446ae8e9b7dc6e436dedd1555ad) Thanks [@louistrue](https://github.com/louistrue)! - Propagate `IfcRelVoidsElement` cuts to aggregated parts so
  `IfcWallElementedCase` walls (and any host whose body lives on its
  aggregated children) actually show the authored openings (issue [#845](https://github.com/LTplus-AG/ifc-lite/issues/845)).

  The reporter's fixture is the canonical IFC4
  `ifcwallelementedcase` model: an `IfcWall` with no body
  representation that aggregates a track frame plus drywall panels via
  `IfcRelAggregates`. The openings are authored directly against the
  wall, so the existing void path ran the cut against an empty host
  mesh — the kernel logged "Rectangular cut SILENT NO-OP" and the
  window/door cutouts never reached the panel geometry that actually
  covers them.

  Build a parent → children index from `IfcRelAggregates` during the
  entity scan and, after the void index is collected, breadth-first
  push every opening on a host down through the aggregation tree
  (visited-set cycle guard, deduplicate against authored direct voids).
  Each aggregated leaf now sees the openings and clips its mesh against
  them.

  Regression coverage:

  - `rust/processing/src/processor.rs` — four `propagate_voids_to_aggregated_parts`
    unit tests cover the full sub-tree walk, dedup against authored
    voids, aggregate cycles, and no-op when the host has no parts.
  - `rust/processing/tests/issue_845_wall_elemented_case.rs` — drives the
    reporter's fixture through `process_geometry` and asserts both
    drywall panel meshes ([#145](https://github.com/LTplus-AG/ifc-lite/issues/145) Panel Forward, [#146](https://github.com/LTplus-AG/ifc-lite/issues/146) Panel Reverse) end
    up with substantially more triangles than the pristine 12-tris
    slab — proof the openings now carve into them.

  Fixture `tests/models/issues/845_wall_elemented_case.ifc` (25 KB)
  added to the manifest.

- [#848](https://github.com/LTplus-AG/ifc-lite/pull/848) [`4632362`](https://github.com/LTplus-AG/ifc-lite/commit/46323626deed90ac5d5221569831ea6fcd6e0889) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcRevolvedAreaSolid` rendering when the solid's `Position` is not
  identity or the revolution axis is offset from the profile origin
  (issue [#846](https://github.com/LTplus-AG/ifc-lite/issues/846)).

  The old `RevolvedAreaSolidProcessor` had two bugs:

  1. It ignored the `Position` (`IfcAxis2Placement3D`) attribute that
     places the swept solid's coordinate system in the enclosing
     representation. The profile and axis values were used as-if in the
     final object coord system.
  2. It misused the 2D profile vertex `(x, y)` as `(radius, height)`
     along the axis — only correct when the axis runs through the
     profile origin along the profile's Y axis. For the reporter's beam
     the axis sits 1.3 m offset from the profile and points along −Y,
     so the old code produced a tiny ring near the axis line instead of
     the authored 45° I-beam sweep.

  The fix applies `parse_axis2_placement_3d` to lift the swept-solid
  local coords into the surrounding object frame and rotates each
  profile vertex around the axis line using a proper Rodrigues
  decomposition into parallel and perpendicular components relative to
  the axis direction.

  Second follow-up: after the cap topology was fixed by earcut, the rendered
  I-beam profile still came out as a smooth blob because the side quads and
  caps shared profile-ring vertices — the viewer's vertex-normal averaging
  blended the flange face normal with the perpendicular web face normal at
  every sharp 90° crease in the IPE200 cross-section. Flat-shade the whole
  revolved solid (per-triangle vertex duplication, each triangle carries its
  own face normal) so creases stay crisp.

  Regression coverage:

  - `rust/geometry/tests/issue_846_revolved_beam.rs` — drives the reporter's
    beam-varying-extrusion-paths fixture. Asserts beam [#227](https://github.com/LTplus-AG/ifc-lite/issues/227) sweeps an arc
    ≥ 0.9 m long with a ≥ 0.15 m perpendicular profile extent, that beam
    [#210](https://github.com/LTplus-AG/ifc-lite/issues/210) (plain extrusion) is unaffected, that the cap triangulation is
    manifold (no edge shared by 3+ triangles), and that the mesh ships
    per-triangle normals so the renderer can't re-smooth the creases.

  Fixture `tests/models/issues/846_revolved_beam.ifc` (4.4 KB) added to
  the manifest.

  This PR was branched on top of PR [#847](https://github.com/LTplus-AG/ifc-lite/issues/847) (issue [#842](https://github.com/LTplus-AG/ifc-lite/issues/842) — IfcRationalBSplineSurfaceWithKnots),
  so the manifest update here also carries an `issues/842_rational_bspline_surface.ifc`
  entry inherited from that base. Once [#847](https://github.com/LTplus-AG/ifc-lite/issues/847) lands on `main` and this PR
  rebases, the 842 entry will already be on main and the diff collapses to
  just the 846 entry. Documented per PR [#848](https://github.com/LTplus-AG/ifc-lite/issues/848) review (coderabbit Minor) so
  the scope of the manifest delta is clear.

- [#870](https://github.com/LTplus-AG/ifc-lite/pull/870) [`14d69d3`](https://github.com/LTplus-AG/ifc-lite/commit/14d69d3359a0415d7bc8798411483a9f47c75ff3) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcTriangulatedIrregularNetwork` (terrain TIN) representations
  (issue [#859](https://github.com/LTplus-AG/ifc-lite/issues/859) follow-up to PR [#866](https://github.com/LTplus-AG/ifc-lite/issues/866)).

  PR [#866](https://github.com/LTplus-AG/ifc-lite/issues/866) stopped `IfcSolidStratum` (and the other concrete
  `IfcGeotechnicalStratum` leaves) from being silently dropped at
  `has_geometry_by_name`. That uncovered a second silent failure: the
  stratum's body is typically an `IfcTriangulatedIrregularNetwork`, and
  the geometry router rejected it with
  `"Unsupported representation type: IfcTriangulatedIrregularNetwork"`
  because no processor was registered for the type — the user's
  `UT_Tin_in_MGA_56.ifc` reached the viewer with 0 meshes and an empty
  viewport.

  `IfcTriangulatedIrregularNetwork` is a subtype of
  `IfcTriangulatedFaceSet`. It adds an optional `ClosedOrOpen` list at
  the tail but inherits Coordinates / Closed / CoordIndex in the same
  attribute slots — so the existing `TriangulatedFaceSetProcessor` is
  correct for TIN as-is. The fix:

  - Adds `IfcTriangulatedIrregularNetwork` to
    `TriangulatedFaceSetProcessor::supported_types()` so the router
    registers it against the same processor.
  - Extends the `IfcTriangulatedFaceSet | IfcPolygonalFaceSet` match
    arms in `router/processing.rs` (RTC detection / large-coord checks)
    and `router/layers.rs` (no-position geometry list) to also include
    TIN.
  - Adds TIN to `core::fast_parse::should_use_fast_path` so the
    direct-byte CoordIndex parser is used on real terrain meshes.

  Regression coverage:

  - `rust/geometry/tests/issue_859_tin_irregular_network.rs` — builds a
    minimal in-memory IFC4x3 file with an `IfcGeographicElement` whose
    body is a 2-triangle TIN, asserts the router produces a mesh with
    the authored bbox and triangle count. Pre-fix the call errored at
    the dispatch layer.

## 1.19.2

### Patch Changes

- [#839](https://github.com/LTplus-AG/ifc-lite/pull/839) [`8c1632c`](https://github.com/LTplus-AG/ifc-lite/commit/8c1632ceb63ff4cfdbac4f2936d54d2d3a7e2f1b) Thanks [@louistrue](https://github.com/louistrue)! - Improve IFC annotation legibility in 3D (issue [#812](https://github.com/LTplus-AG/ifc-lite/issues/812) follow-up):

  - **All annotation text now billboards to the camera.** Previously only
    IfcGridAxis tags rebuilt in the screen-aligned basis; IfcAnnotation
    text (dimensions, leader labels, room tags) kept its authored
    in-plane orientation. In oblique views that text collapsed to a
    smeared sliver of pixels — the "distorted dimension labels in
    FZK-Haus" symptom from the issue. The shader path was already
    per-instance billboard-aware, so the change is just a flag flip at
    upload time; anchor and alignment are unchanged.

  - **Grid bubbles no longer paint a white disc behind the tag.** The
    bubble interior is now transparent, so geometry behind a grid line
    reads through the bubble in 3D. The black outline ring (◯) and tag
    glyph are unchanged — the white ● fill instance has been removed
    from `emit_bubble`, which also drops one text instance per bubble.

  - **Annotation text no longer z-fights coplanar surfaces.** Now that
    every glyph billboards, the quad faces the camera with zero depth
    slope across its screen extent — which means the text pipeline's
    `depthBiasSlopeScale: -0.5` contributes ~0 and only the small `-4`
    constant survives, not enough to beat MSAA jitter on a label drawn
    exactly on a wall/floor face (visible as dimension digits strobing
    against terrain in 3D). The symbolic-overlay text shader now applies
    the same `clip.z + 5e-5 * clip.w` reverse-Z nudge the section-2D
    line pipeline already uses — depth-format-independent, slope-
    independent, and large enough to clear coplanar jitter without
    pulling the label visibly off the surface.

- [#840](https://github.com/LTplus-AG/ifc-lite/pull/840) [`231e494`](https://github.com/LTplus-AG/ifc-lite/commit/231e494e7ee920c5219d7fa5c5c6dde4c2bced2a) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcOpeningElement` punching through the entire wall when the
  authored opening pokes past one wall face (issue [#832](https://github.com/LTplus-AG/ifc-lite/issues/832)).

  `router/voids.rs::extend_opening_along_direction` is a Revit/ArchiCAD
  heuristic that stretches an opening AABB along its own extrusion axis
  to make sure the AABB clip lands cleanly on both wall faces. It was
  designed for the "opening modelled too short" pattern — opening fully
  inside the wall in extrusion direction. When an opening is _offset_
  so part of it sticks out one face (e.g. a 1 m × 1 m × 0.2 m opening
  positioned so its 0.2 m depth straddles the wall's +X face at exactly
  the wall-thickness boundary), the heuristic over-extended through
  the wall and the AABB clip removed BOTH the touched and untouched
  wall faces — the "punched-through slot" the bug reporter saw on
  wall [#222](https://github.com/LTplus-AG/ifc-lite/issues/222) in `ifc-opening.ifc`.

  The fix adds a gate that bails out of the extension when the
  opening's projection on its own extrusion axis pokes past either
  wall projection — comparing projections (not raw coords) so the
  sign of the extrusion direction is irrelevant. The author's bite
  is preserved verbatim and the AABB clip only removes the wall
  material the opening actually intersects.

  Regression coverage:

  - `rust/geometry/tests/issue_832_opening_representations.rs` — full
    pipeline test against the reporter's 5-wall fixture, asserting
    each wall ends up with a bounded hole and the wall faces the
    opening doesn't reach remain pristine 2-triangle rectangles.
  - `router::voids::reveal_tests::test_extend_opening_skipped_when_opening_pokes_past_wall`
    — direct unit test pinning the new gate, covering both `+X` and
    `-X` extrusion-direction polarity.
  - The existing [#604](https://github.com/LTplus-AG/ifc-lite/issues/604) "exact-match coplanarity pad" regression
    (`test_extend_opening_pads_past_wall_on_exact_match`) still passes
    unchanged — the new gate intentionally does not fire when the
    opening fits exactly inside the wall.

  Fixture `tests/models/issues/832_opening_representations.ifc` (11 KB,
  SHA-256 `0a81eda40a3b…`) added to the manifest. The bytes need to be
  uploaded to the `fixtures-v1` GitHub Release via `pnpm fixtures:upload`
  once merged.

- [#838](https://github.com/LTplus-AG/ifc-lite/pull/838) [`279d897`](https://github.com/LTplus-AG/ifc-lite/commit/279d897dd6e28214930a6b0fffe01dd813141ee0) Thanks [@louistrue](https://github.com/louistrue)! - `GeometryRouter::get_or_cache_by_hash` now performs a full equality
  check on every hash hit before reusing the cached `Arc<Mesh>` (issue
  [#833](https://github.com/LTplus-AG/ifc-lite/issues/833)). The previous fast path returned a hash match without checking
  geometry, on the theory that `FxHasher`'s 64-bit output collides only
  ~1 in 2^64. Under wasm32 codegen on `schependomlaan.ifc`, two slabs
  with mirrored rectangular cross-sections (a 7.43 m × 3 m profile in
  +X+Y vs −X−Y) hashed to the same value: the second slab's local mesh
  was silently replaced by the first, and after placement the slab
  rendered as a "floating" mesh 7.43 m off the building. Native x86_64
  hashes both meshes distinctly, which is why the bug only surfaced in
  the browser — the regression was invisible to the Rust integration
  tests until we forced a collision in the new
  `router::caching::tests::collision_does_not_silently_swap_meshes`
  test.

  On a true match (the cache's intended fast path — repeated geometry
  across N storeys, instanced doors / windows) we still return the
  shared `Arc`, so dedup behaviour is preserved. On a false-positive
  hash hit we return a fresh `Arc` without overwriting the existing
  entry, so subsequent identical lookups continue to dedupe.

- [#836](https://github.com/LTplus-AG/ifc-lite/pull/836) [`d83fc42`](https://github.com/LTplus-AG/ifc-lite/commit/d83fc424a6b9d2a786e2dfaabe1dc2fb8746d07c) Thanks [@louistrue](https://github.com/louistrue)! - `IfcSectionedSolidHorizontal` now renders with full directrix curve
  evaluation (issue [#828](https://github.com/LTplus-AG/ifc-lite/issues/828)). The IFC4x1 infrastructure entity — used for
  road / bridge / alignment models with varying cross-sections — was
  previously erroring "Unsupported representation type". The new
  `SectionedSolidHorizontalProcessor` plus the `crate::alignment`
  evaluator sweep each profile along the actual `IfcAlignmentCurve`:

  - **Horizontal alignment** — `IfcLineSegment2D`, `IfcCircularArcSegment2D`,
    and `IfcTransitionCurveSegment2D` (linear-curvature clothoid;
    Bloss / cubic-parabola / sine / cosine subtypes degrade to a
    clothoid with matching endpoint curvatures, which is geometrically
    continuous instead of a jump). Each segment's StartPoint /
    StartDirection / SegmentLength is taken as authoritative — the
    evaluator does not assume segments are pre-joined.
  - **Vertical alignment** — `IfcAlignment2DVerSegLine`,
    `IfcAlignment2DVerSegParabolicArc`, and `IfcAlignment2DVerSegCircularArc`.
    Circular vertical curves use the parabolic approximation
    `z ≈ z₀ + g₀·s + ±s²/(2R)`, sub-mm-accurate for typical highway radii.
  - **Plane-angle unit conversion** — `StartDirection` values are scaled
    via `EntityDecoder::plane_angle_to_radians()`, so files declaring
    `PLANEANGLEUNIT = .DEGREE.` (like the issue's fixture) get the right
    geometry.
  - **Mesh construction** — each station gets a placement frame with
    `+X` perpendicular-right of travel and `+Z` along global up
    (FixedAxisVertical=true; cant/superelevation TODO). Side walls are
    one quad per profile edge per station pair with flat-shaded face
    normals; caps are earcut triangulations of the start and end
    profiles. A topology change (varying vertex count between adjacent
    cross-sections) closes the current sub-sweep with a cap and reopens
    a new one.
  - **Falls back gracefully** when the directrix isn't an
    `IfcAlignmentCurve` (e.g. an arbitrary polyline) to a straight
    sweep along the body's local +Y axis.

  Two profile types in the same fixture are also closed out:

  - **`IfcAsymmetricIShapeProfileDef`** — six steel-girder profiles
    used this entity. Added a 12-point CCW builder with independent
    top/bottom flange widths and thicknesses; the IFC4 WR3 fallback
    (`TopFlangeThickness ← BottomFlangeThickness`) applies when the
    optional attribute is `$`. Fillet radii and flange slopes are
    parsed but ignored (same posture as the symmetric I-shape).
  - **`IfcMirroredProfileDef` with implicit operator.** Per IFC4 §8.6.2.21
    this subtype writes `$` for `Operator` and reflects the parent
    about its local Y-axis. The previous code errored "Operator not
    found"; it now short-circuits with an explicit X-mirror plus
    contour-winding reversal. `IfcDerivedProfileDef` with a null
    operator is now treated as identity instead of failing.

  Regression tests:

  - `every_sectioned_solid_horizontal_in_fixture_lofts` — all 16
    sectioned solids in the fixture loft to non-empty meshes
    (pre-fix: 9/16).
  - `sectioned_solid_horizontal_lofts_pier_69` — pier [#69](https://github.com/LTplus-AG/ifc-lite/issues/69) has the
    expected curved bounds (~134 m principal span, several metres
    of lateral deflection that would be zero for a straight sweep,
    ~10+ m vertical from the parabolic sag at the far end).
  - Three alignment-evaluator unit tests pin the line-segment, arc, and
    parabolic-vertical math against the fixture's authored numbers.

## 1.19.1

### Patch Changes

- [#834](https://github.com/LTplus-AG/ifc-lite/pull/834) [`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84) Thanks [@louistrue](https://github.com/louistrue)! - Three IFC geometry fixes plus a Dutch / metric-export properties-panel fix.

  - **[#820](https://github.com/LTplus-AG/ifc-lite/issues/820) — `IfcTrimmedCurve` parameter values now respect `PLANEANGLEUNIT`.**
    `process_trimmed_conic` previously called `.to_radians()` unconditionally,
    silently shrinking a 240° arc to ~4° on files that declare
    `IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)` (e.g. the Renga-exported
    `RadianValuesOverPI.ifc` wall whose trim values are `5.7596`/`9.9484`
    radians). Added `extract_plane_angle_to_radians` to `ifc_lite_core::units`
    and a lazy lookup on `EntityDecoder` so the right scale (1.0 for RADIAN
    files, π/180 for DEGREE conversion-based units) is applied without
    per-call IFC scanning.

  - **[#821](https://github.com/LTplus-AG/ifc-lite/issues/821) — `IfcBooleanResult.DIFFERENCE` falls back to the un-cut host when
    the subtract emits an empty mesh from a non-empty host.** Revit IFC2x3
    exports (e.g. `TallBuilding.ifc`) sometimes author top-trim
    `IfcPolygonalBoundedHalfSpace` planes that land exactly on the wall's top
    with `AgreementFlag = .T.`, making the spec-strict half-space material
    region exactly cover the wall body — the strict subtract returns nothing
    and the wall vanishes. Production viewers (BIMVision, IfcOpenShell) revert
    to the host in this case; the processor now does the same and records the
    loss as `BoolFailureReason::DifferenceEmptiedHost` so it surfaces in CSG
    diagnostics rather than disappearing silently.

  - **[#819](https://github.com/LTplus-AG/ifc-lite/issues/819) — `IfcTriangulatedFaceSet` flat-shades by default.** Without
    per-vertex `Normals` the downstream normal accumulator was smooth-averaging
    face normals across every shared vertex, smearing crisp facet edges into
    muddy gradients on faceted geometry (visible on the
    `IFC4TessellationComplex.ifc` dome compared to BIMVision's flat-shaded
    render). The processor now duplicates vertices per-triangle and writes
    per-face normals, matching what `IfcPolygonalFaceSet` already does and
    the IfcOpenShell / web-ifc default.

  - **Layer thickness display in the properties panel** (`MaterialCard`)
    showed "60.0 m" for a 60 mm prefab slab on `LENGTHUNIT=MILLI.METRE`
    files. `material-resolver` now multiplies the raw `IfcMaterialLayer.LayerThickness`
    by `store.lengthUnitScale` before storing it, so `formatThickness` sees a
    proper metres value and reports "60.0 mm".

  Adds three regression tests pinned to fixtures under `tests/models/issues/`:

  - `issue_819_triangulated_normals.rs`
  - `issue_820_trimmed_curve_planeangleunit.rs`
  - `issue_821_difference_emptied_host.rs`

  Catalogue updated; fixtures will be uploaded to the `fixtures-v1` release.

- [#835](https://github.com/LTplus-AG/ifc-lite/pull/835) [`ee6dbae`](https://github.com/LTplus-AG/ifc-lite/commit/ee6dbaedcc205b08728fa3e235bc3028d32b65e3) Thanks [@louistrue](https://github.com/louistrue)! - Resolve element colours that are authored via the `IfcMaterial` chain
  (orphan `IfcStyledItem` → `IfcStyledRepresentation` →
  `IfcMaterialDefinitionRepresentation`).

  Files like schependomlaan.ifc and the bulk of ArchiCAD / Revit IFC2x3
  exports don't attach `IfcStyledItem` to the geometry items themselves —
  they attach styles to the underlying `IfcMaterial`. The streaming prepass
  (`buildPrePassStreaming`) already folds those resolved colours into
  `geometry_styles` keyed by the element's own express ID, but
  `resolve_element_color` previously only looked them up by traversing the
  representation chain and never checked the element-keyed entries. The
  data sat unused and every such element rendered as the per-type grey
  default.

  `resolve_element_color` now:

  1. Walks the representation chain as before (direct `IfcStyledItem` on a
     geometry item — including `IfcMappedItem` recursion via
     `find_color_for_geometry` — wins by IFC precedence).
  2. Falls back to `geometry_styles.get(&entity.id)` for the element-keyed
     material-chain colour the prepass already computed.

  Verified on `tests/models/ara3d/duplex.ifc`: 371 of 486 meshes (76%) now
  pick up authored material colours (22 distinct colours from the IFC's
  materials palette) instead of falling through to default grey. Direct
  `IfcStyledItem`-on-geometry-item still wins where present.

  Adds five inline unit tests to `rust/wasm-bindings/src/api/styling.rs`
  covering: empty styles → None, direct-only, material-only, both (direct
  wins), unrelated → None.

## 1.19.0

### Minor Changes

- [#659](https://github.com/LTplus-AG/ifc-lite/pull/659) [`f209e34`](https://github.com/LTplus-AG/ifc-lite/commit/f209e342c306041ea045bc108595676efa671eec) Thanks [@louistrue](https://github.com/louistrue)! - Render IfcAnnotation 2D representations as a 3D drawing-layer overlay
  (closes [#653](https://github.com/LTplus-AG/ifc-lite/issues/653)). Implements the BIMVision-style "model + annotations =
  engineering drawing" effect described by the OP.

  What's covered:

  - **Rust WASM**: new `SymbolicText` and `SymbolicFillArea` types
    carried alongside the existing symbolic polyline output. The parser
    walks `IfcTextLiteralWithExtent.Placement` and
    `IfcAnnotationFillArea.OuterBoundary`/`InnerBoundaries` (across
    `IfcPolyline` and `IfcIndexedPolyCurve`).
  - **TS hook**: `useSymbolicAnnotationsRichData()` returns 3D-lifted
    texts + fills with per-storey resolution. Module-level parse cache
    is now keyed on `byteLength + FNV-1a fingerprints of head/mid/tail`,
    so federated views with same-size IFCs no longer alias each other.
    Storey elevation handling distinguishes "no authored elevation"
    from "elevation = 0.0" (the previous sentinel collapsed both to
    the fallback Y).
  - **Renderer**: two new WebGPU pipelines — `SymbolicFillPipeline`
    (ear-clipping triangulation with rightmost-vertex bridge-edge
    hole stitching, premultiplied-alpha blend) and
    `SymbolicTextPipeline` (Canvas2D glyph atlas → instanced WebGPU
    quads). Both declare matching MSAA sample count + the 2-color-
    target attachment shape used by the main render pass, and run with
    reverse-Z `greater-equal` depth compare so they composite correctly
    against the scene.
  - **Viewport wiring**: `Viewport.tsx` calls the new hook unconditionally
    whenever the user enables the IFC Annotations toggle — no section-
    plane gating, since annotations are a free-floating drawing layer.

  Deferred (no behaviour change, follow-up):

  - `IfcStyledItem` → `IfcFillAreaStyleHatching` resolution. The parser
    stubs in a default opaque dark-grey solid fill; the renderer is
    ready to consume a hatch style once the styled-item index lands.

## 1.18.0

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

- [#803](https://github.com/LTplus-AG/ifc-lite/pull/803) [`b0b19ad`](https://github.com/LTplus-AG/ifc-lite/commit/b0b19ad2ea205813e599cac02c964ecdb315c6b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix the wedge-shaped Z-fight artifact on the door-glass panel
  of Revit-exported `IfcDoor` fixtures (issue [#674](https://github.com/LTplus-AG/ifc-lite/issues/674) true root cause,
  PR [#802](https://github.com/LTplus-AG/ifc-lite/issues/802)).

  `process_planar_face` in `advanced_face.rs` triangulated each
  `IfcFaceBound` of an `IfcAdvancedFace` as an independent solid
  polygon, ignoring the IFC 4.3 schema's `IfcFaceOuterBound` vs
  inner-bound distinction. For a face with one outer rectangle +
  one inner hole rectangle (the door panel's glass cutout), this
  emitted:

  - outer ring: 2-tri solid quad covering the whole face
  - inner ring: 2-tri solid quad covering the hole, with the
    schema-imposed reversed winding → opposite normal

  Identical plane, opposite normals, overlapping in the cutout's
  footprint. The WebGPU pipeline runs `cullMode: 'none'`, so the
  canceling pair rendered as the visible wedge.

  Fix: identify the outer bound (preferring the typed
  `IfcType::IfcFaceOuterBound`, falling back to the first bound for
  files that emit only `IfcFaceBound`), treat siblings as holes,
  honour the per-bound orientation flag, and call the existing
  `triangulate_polygon_with_holes` helper once — the same pattern
  the FacetedBrep path in `brep.rs` already uses.

  Door panel [#712](https://github.com/LTplus-AG/ifc-lite/issues/712) on the issue-604 fixture now emits 32 triangles
  (matching IfcOpenShell's reference), up from 24 pre-fix. The
  same broken code path was the fallback for every other surface
  type in `advanced_face.rs` (B-spline edge cap, cylindrical /
  conical / spherical / toroidal / surface-of-linear-extrusion
  fallbacks); all of those now also produce correct annular
  triangulations on faces with inner bounds.

- [#803](https://github.com/LTplus-AG/ifc-lite/pull/803) [`b0b19ad`](https://github.com/LTplus-AG/ifc-lite/commit/b0b19ad2ea205813e599cac02c964ecdb315c6b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix the door-handle bend rendering with the lever floating
  detached from the rosette on Revit-exported `IfcDoor` fixtures
  (issue [#674](https://github.com/LTplus-AG/ifc-lite/issues/674) redux, PR [#799](https://github.com/LTplus-AG/ifc-lite/issues/799)).

  `process_surface_of_revolution_face` in `advanced_face.rs` read
  `surface.get(1)` for the axis placement, but per IFC 4.3 the
  `IfcSurfaceOfRevolution` schema is:

  IfcSweptSurface (parent)
  0 SweptCurve
  1 Position (optional IfcAxis2Placement3D)
  IfcSurfaceOfRevolution (child)
  2 AxisPosition (IfcAxis1Placement)

  Revit exports `IFCSURFACEOFREVOLUTION(#sc,$,#ap)` — slot 1 is
  null. Reading slot 1 returned None, the fallback
  `(Point3::origin(), +Z)` kicked in, and the angular-extent
  calculation projected boundary points around (0,0,0) instead of
  the true revolution axis. The bend swept ~13° through the wrong
  region of space and the bulb ended up pointing "down and outward"
  from the rosette.

  Switched to `surface.get(2)`. AABB on the door fixture lands at
  x=[115, 245] y=[67, 122] vs IfcOpenShell's [120, 250] / [70, 120]
  (5 mm offset from tessellation density). The bulb now rotates
  through the correct quadrant and the handle connects.

## 1.17.0

### Minor Changes

- [#655](https://github.com/LTplus-AG/ifc-lite/pull/655) [`a6637a4`](https://github.com/LTplus-AG/ifc-lite/commit/a6637a41d948ec17841a0ac62586f627d0bb21fa) Thanks [@louistrue](https://github.com/louistrue)! - CSG primitive support + BSP CSG quality overhaul (issue [#780](https://github.com/LTplus-AG/ifc-lite/issues/780)):

  - **Renders the buildingSMART IFC 4.3 bath reference (`bath_csg_solid.ifc`)
    and similar `IfcCsgSolid` geometry.** Three new entity processors:

    - `IfcBlock` — axis-aligned box CSG primitive.
    - `IfcCsgSolid` — pass-through that unwraps `TreeRootExpression` to the
      matching `IfcBooleanResult` or `IfcCsgPrimitive3D` processor.
    - `IfcRoundedRectangleProfileDef` — rectangle with fillet-arc corners.
      These appear in IFC 4.3 reference content and in CSG-style authored
      models that previously emitted no geometry.

  - **BSP CSG pipeline overhaul.** Three coupled fixes that drop the bath
    reference from 189 to 59 triangles with zero sliver artifacts on the
    WASM (Manifold-free) build:

    1. **Coplanar pre-merge** in `ClippingProcessor::mesh_to_polygons`
       reassembles each input mesh's per-plane triangle clusters into
       convex N-gon polygons before BSP runs. Stops BSP from splitting
       host face diagonals at every extended cutter wall plane (the
       "spike triangle" defect on the bath).
    2. **Post-BSP coplanar consolidation** (`consolidate_coplanar`)
       re-unions per-plane fragments via the same `i_overlay` 2D union
       the rest of the codebase already uses for `bool2d::union_contours`,
       then earcuts the result with hole support — so annular faces (bath
       rim around the cavity opening) come out clean.
    3. **Collinear-vertex simplification** strips phantom vertices that
       BSP's extended planes insert on host outline edges. Without this,
       earcut emits one sliver triangle per phantom; with it, host faces
       untouched by the cutter collapse back to their original quads.

  - **Solid-solid `IfcBooleanResult.DIFFERENCE` now runs on the WASM
    build.** Previously gated to `manifold-csg` only and silently returned
    the un-cut host on the wasm32 target. The legacy BSP path already had
    its own `OperandTooLarge` guardrail (128-polygon cap with
    `BoolFailure` logging), so the conservative skip was unnecessary —
    small solid-solid cuts (e.g. CSG primitives) now subtract correctly.

  - **Dead code removal in `rust/geometry/src/csg.rs` (~470 lines).**

    - `remove_degenerate_triangles` — was nuking the bath cavity floor
      because its "strictly inside host bounds AND small ⇒ artifact"
      heuristic is structurally wrong for closed cavities. Replaced by
      the new consolidation pipeline that handles the same sliver class
      without the false positives.
    - `extract_opening_profile` — never called anywhere.
    - `clip_mesh_with_box` — deprecated wrapper around `subtract_box`, no
      callers.
    - `remove_triangles_inside_bounds` — never wired up, kept "for future
      rectangular openings" since 2024.

  - **Cross-fixture CSG quality regression** (`csg_quality_regression.rs`).
    Pins zero spike triangles (aspect ratio > 50:1) on AC20-FZK-Haus
    gable walls ([#60012](https://github.com/LTplus-AG/ifc-lite/issues/60012) / [#67828](https://github.com/LTplus-AG/ifc-lite/issues/67828), chained polygonal-bounded half-space
    clips) and on the bath fixture. Three pre-existing spike sources in
    the rectangular-opening path (duplex window [#6426](https://github.com/LTplus-AG/ifc-lite/issues/6426), advanced_model
    walls [#553010](https://github.com/LTplus-AG/ifc-lite/issues/553010) / [#612315](https://github.com/LTplus-AG/ifc-lite/issues/612315)) are pinned `#[ignore]`d with their current
    spike counts so they become tightening gates once that separate path
    is cleaned up.

  - **Stale `bool_failure_test::*_records_operand_too_large` tests
    updated.** They depended on 36 stacked-at-same-position box triangles
    exceeding a 24-polygon cap. The cap was raised to 128 in PR [#648](https://github.com/LTplus-AG/ifc-lite/issues/648) and
    the new coplanar merge collapses stacked-coincident boxes anyway;
    replaced with 30 distinct-position boxes (180 face polygons) so the
    cap-rejection path is genuinely exercised.

### Patch Changes

- [#795](https://github.com/LTplus-AG/ifc-lite/pull/795) [`bb3123a`](https://github.com/LTplus-AG/ifc-lite/commit/bb3123adcd751f4c27b4457156e2d0bae3b40e56) Thanks [@louistrue](https://github.com/louistrue)! - Fix walls sticking through curved roof slabs on AC20-Institute-Var-2
  (issue [#583](https://github.com/LTplus-AG/ifc-lite/issues/583), PR [#789](https://github.com/LTplus-AG/ifc-lite/issues/789)). The chained-polygonal-bounded-half-space code
  path used to mesh-merge every cutter in an `IfcBooleanClippingResult`
  chain into one combined cutter before running a single BSP CSG
  subtract. When the chain contained overlapping or duplicate prisms
  (Wand-010 has four chained cutters including an exact duplicate at
  `x = [17, 25]`), the merge of two closed solids occupying the same
  volume was non-manifold by construction and BSP produced sliver
  artefacts that left ~0.4-2.7 m of wall sticking through the roof.

  The fix follows the web-ifc model: drop the batching, let chains fall
  through the standard recursive single-cutter path. Each per-step
  cutter is a single closed manifold prism, structurally eliminating
  the non-manifold-cutter root cause. Two long-standing
  `IfcPolygonalBoundedHalfSpace` issues that the batched path was
  masking were also fixed: the prism now extrudes along the cutter
  Position's `+Z` axis (per the IFC 4.3 spec, not the plane's material-
  side direction), and the polygon winding is reversed against
  `Position.Z` to match the cap reversal in `build_tilted_prism_mesh`.

- [#795](https://github.com/LTplus-AG/ifc-lite/pull/795) [`bb3123a`](https://github.com/LTplus-AG/ifc-lite/commit/bb3123adcd751f4c27b4457156e2d0bae3b40e56) Thanks [@louistrue](https://github.com/louistrue)! - Fix the broken door-handle silhouette on Revit-exported `IfcDoor`
  fixtures (issue [#674](https://github.com/LTplus-AG/ifc-lite/issues/674), PR [#793](https://github.com/LTplus-AG/ifc-lite/issues/793)). `process_surface_of_revolution_face`
  collapsed each profile point's radial vector to
  `radius = sqrt(rx² + ry²)`, discarding the sign of the projection
  onto `axis_x`. Profiles that sat entirely on the `-axis_x` half of
  the axis frame — for example the Revit door-handle bulb, an
  `IfcCircle` arc whose centre is offset 15 mm from the revolution
  axis on the bar side — got mirrored to the `+axis_x` ray and rendered
  180° away from where they should sit, leaving a visible gap between
  the lever bar and the rosette.

  The sweep now rotates the profile's actual `(rx, ry)` 2D radial
  vector through the sweep angle, so profiles offset to either side of
  the axis stay on their side. Triangle counts are unchanged
  (repositioning, not re-sampling).

- [#655](https://github.com/LTplus-AG/ifc-lite/pull/655) [`a6637a4`](https://github.com/LTplus-AG/ifc-lite/commit/a6637a41d948ec17841a0ac62586f627d0bb21fa) Thanks [@louistrue](https://github.com/louistrue)! - Geometry correctness fixes from the calibration-report sweep (PR [#655](https://github.com/LTplus-AG/ifc-lite/issues/655)):

  - **W410x60 / wide-flange profile area is now correct to within arc-sampling
    noise.** Revit authors I-beams as `IfcArbitraryClosedProfileDef` whose
    composite curve mixes long polyline edges with short fillet-arc edges;
    the over-tessellated-curve detector was misclassifying the mix as a smooth
    curve and RDP was slicing across the polyline corners, adding ~4.3 % to
    the swept volume. Now gated on a longest-edge/diagonal ratio so mixed-
    geometry profiles bypass simplification entirely.

  - **Walls authored with `IfcExtrudedAreaSolid` profiles whose aspect ratio
    exceeds 100:1 no longer emit as hollow tubes.** The cap-skip threshold
    caught normal residential interior walls (115 mm × 12 m = ratio 103),
    dropping their top/bottom faces. Raised to 10000:1 — only genuinely
    pathological profiles trigger the skip now.

  - **Opening extension no longer wipes the wall when the opening's
    extrusion axis maps to the wall's long axis.** Two new gates skip the
    extension heuristic when (a) the opening already spans the wall in the
    extrusion direction (advanced_model [#553010](https://github.com/LTplus-AG/ifc-lite/issues/553010), a 300 mm horizontal slot),
    and (b) the wall extends further along the extrusion direction than the
    opening's longest dimension (advanced_model [#612315](https://github.com/LTplus-AG/ifc-lite/issues/612315), a 115 mm column
    whose Position transform rotates +Z onto the wall's 11.8 m long axis).
    Six previously-failing calibration walls now produce correct cuts.

  - **New `Mesh::welded()` and `Mesh::welded_by_position()` APIs** on the
    Rust mesh type for opt-in vertex deduplication. Default emission stays
    unwelded triangle soup so GPU consumers keep per-face flat normals;
    call sites that need a manifold mesh (volume queries, CSG, watertight
    checks) can opt in. Welding the duplex M_Fixed window drops vertex
    count from 180 → 48 (3.75×) and pushes manifold-edge fraction from
    32 % to 95 %. JS-side exposure is a separate follow-up.

## 1.16.10

### Patch Changes

- [#605](https://github.com/louistrue/ifc-lite/pull/605) [`1d6e99b`](https://github.com/louistrue/ifc-lite/commit/1d6e99bb23f67e20a192f362ba65ee73a8180f69) Thanks [@louistrue](https://github.com/louistrue)! - Fix the three Revit-door geometry defects called out in #604: opening-cut
  slivers when the opening's depth equals the host wall's depth, missing door
  handle hardware (`IfcAdvancedBrep` over `IfcSurfaceOfRevolution` and
  `IfcCylindricalSurface`), and broken door glazing. The opening extension now
  overshoots the wall by a unit-independent pad whose floor is strictly above
  the rectangular clipper's epsilon, surfaces of revolution are tessellated
  from their generator profile and recovered angular extent, and circular edge
  boundaries are sampled along the arc instead of collapsing to two-point
  loops.

- [#648](https://github.com/louistrue/ifc-lite/pull/648) [`b6e83d3`](https://github.com/louistrue/ifc-lite/commit/b6e83d3ac4f04fe7c439bf282a25963c6db0b909) Thanks [@louistrue](https://github.com/louistrue)! - Fix `IfcBooleanClippingResult` on walls clipped by `IfcPolygonalBoundedHalfSpace` (issue #635).

  Three related fixes that together restore correct geometry on walls whose body is a chained `IfcBooleanClippingResult`:

  1. **Round-window voids reach the post-clip mesh.** The `IfcOpeningElement` cut path now runs against the boolean-clipped wall mesh rather than the un-clipped extrusion, so windows and doors are subtracted from the actual visible wall body.
  2. **Polygonal-bounded half-space orientation.** The cutter prism is built by extruding the polygon along Position's Z-axis (per the IFC spec) instead of along the slope plane normal — gable walls #60012 and #67828 in AC20-FZK-Haus now narrow to a peak and span the full wall length at the bottom (was: inverted, point-down).
  3. **Chained polygonal half-space clips compose correctly.** When two `IfcPolygonalBoundedHalfSpace` cuts are stacked (one per gable side), the cutter prisms are now MERGED into a single mesh and applied in ONE BSP CSG op. Previously the first cut's output exceeded `MAX_CSG_POLYGONS_PER_MESH`, causing the second cut to silently drop and leaving a flat horizontal cap at the gable apex.

  Round-window opening profiles are also simplified before triangulation so AC20-style 36-segment circles fit under the CSG polygon budget instead of falling back to a square hole. CSG kernel diagnostics (`take_failures`) now surface every silent skip — including the `PolygonalBoundedHalfSpaceFallback` path — so callers can warn on geometry loss.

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

- [#575](https://github.com/louistrue/ifc-lite/pull/575) [`b8a8206`](https://github.com/louistrue/ifc-lite/commit/b8a82062c4392d05224561dda8a2767a8b7b1857) Thanks [@louistrue](https://github.com/louistrue)! - Add regression tests for non-box `IfcOpeningElement` classification (#547). PR #640 already routes low-tessellation non-rectangular openings (trapezoids, chamfered rectangles, beveled windows, coarse arcs) through CSG via `is_rectangular_box_mesh` + `infer_opening_frame`. This change adds end-to-end coverage that loads inline IFC fixtures and asserts the cut respects the actual opening profile (trapezoid narrow-edge boundary vertices appear in the voided wall, and many tessellated-box openings on a single wall are all cut without the CSG-budget cap silently dropping any).

## 1.16.9

### Patch Changes

- [#640](https://github.com/louistrue/ifc-lite/pull/640) [`8408c88`](https://github.com/louistrue/ifc-lite/commit/8408c88c4c0a1e848fade6c60474952eca1a4149) Thanks [@louistrue](https://github.com/louistrue)! - Fix diagonal and roof-window opening cuts. Oblique multilayer wall parts keep
  their opening soffits within the actual wall geometry, BRep roof openings
  preserve their full sloped opening frame instead of falling back to world axes,
  and roof windows on shallow-slope roofs are no longer routed through unstable
  full CSG by a too-aggressive "vertical extrusion ⇒ floor opening" heuristic —
  classification is now per-item based on whether the opening mesh is actually a
  clean rectangular box.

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

## 1.16.8

### Patch Changes

- [#610](https://github.com/louistrue/ifc-lite/pull/610) [`f3d8b1d`](https://github.com/louistrue/ifc-lite/commit/f3d8b1d3d7c15488ebd0bdd2b44c0ed4cb25254a) Thanks [@louistrue](https://github.com/louistrue)! - Two follow-ups to the `IfcSweptDiskSolid` trim-param fix from #606, plus the rebuilt WASM artifact that actually lands the trim-param logic at runtime (CI does not rebuild the WASM binary; consumers were still on the pre-#606 binary).

  - **Junction-point dedup is now coordinate-aware.** When concatenating trimmed composite-curve segments, the previous implementation unconditionally dropped the first point of each subsequent segment — fine when adjacent segments share a coordinate-identical junction vertex, but it silently distorted directrices whose adjacent segments meet at non-coincident endpoints (model drift, mismatched cartesian points). The first point is now dropped only when it coincides with the last point already collected (`< 1e-6`), preserving the gap otherwise.

  - **Cross-section frame no longer flips at sharp bends.** `SweptDiskSolidProcessor` was re-picking the perpendicular `up` vector at every cross-section based on `tangent.x.abs() < 0.9`; consecutive tangents that straddled the threshold flipped the sign of `perp1`, so the same vertex index pointed to opposite angular positions on consecutive rings — visible as a twisted / flat-ribbon tube at L-bends and rebar hooks. Replaced with a Rotation-Minimising Frame: `up` is chosen once for the first sample, and each subsequent frame is propagated by the minimum rotation that aligns the previous tangent onto the current tangent (Rodrigues). Adds three unit tests covering straight-line invariance, 90° L-bend non-flip, and degenerate-input handling.

- [#606](https://github.com/louistrue/ifc-lite/pull/606) [`7d3a40b`](https://github.com/louistrue/ifc-lite/commit/7d3a40b5268491325b8496fc56181818b2141e6e) Thanks [@joepaddock-uk](https://github.com/joepaddock-uk)! - Honor `IfcSweptDiskSolid.StartParam` / `EndParam` for `IfcCompositeCurve` and `IfcPolyline` directrices. Previously these were silently ignored, so a swept disk solid like `IFCSWEPTDISKSOLID(#dir, 0.0095, $, 0., 1.)` with a 3-segment composite-curve directrix swept the entire curve instead of just segment `[0,1]` — most visible in rebar models authored by Revit/Tekla, where bars rendered 3-5× their real length with end hooks unfolded into the bar geometry.

  The dispatch now honors trim parameters for the two directrix types whose IFC parameterisation is unambiguous from the entity:

  - `IfcCompositeCurve` (and subtypes via `is_subtype_of`): segment-index based, each segment contributes 1.0 to the parameter.
  - `IfcPolyline`: point-index based, each segment between consecutive points contributes 1.0.

  Boundary segments are truncated by linear interpolation along the sampled polyline (exact for piecewise-linear input). Out-of-range params clamp; inverted ranges (`StartParam ≥ EndParam`) produce empty geometry. Other directrix types (`IfcLine`, `IfcCircle`, `IfcTrimmedCurve`, `IfcBSplineCurve`) still ignore trim — their parameterisations are length / angle / knot-based and need separate handling — flagged as a known limitation.

  Adds 11 unit tests in `profiles::tests` covering: full-range identity, exact-half boundaries, strict-interior comparisons, two-point partial trim, fractional multi-segment trim with dedup, out-of-range clamping, inverted ranges, `SameSense=F` reverse-then-trim semantics, and direct-polyline-directrix paths.

## 1.16.7

### Patch Changes

- [#596](https://github.com/louistrue/ifc-lite/pull/596) [`945bb30`](https://github.com/louistrue/ifc-lite/commit/945bb30061ca044f4a51001f7299c17350ce99cf) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcSolarDevice` (and any future `IfcEnergyConversionDevice` / `IfcDistributionElement` subtype) without code changes.

  The geometry pipeline previously gated entities through a hand-maintained leaf-level whitelist (`has_geometry_by_name`) and a hand-maintained leaf-level "secondary priority" blacklist (`is_simple_geometry_type`). New IFC4X3 subtypes silently fell through both — `IfcSolarDevice`, which inherits from `IfcEnergyConversionDevice`, was the latest casualty (PR #585).

  Both functions now derive their answer from the EXPRESS inheritance graph via `IfcType::is_subtype_of`, so any subtype of an already-supported parent is picked up automatically. The legacy IFC2x3 / removed-in-IFC4x3 names not in the modern enum are resolved through the existing `legacy_entities` registry, which already carries a `has_geometry` flag per entry.

  `has_geometry_by_name` also moved out of `rust/core/src/generated/schema.rs` (which is marked "DO NOT EDIT — auto-generated") into a new sibling module `schema_helpers.rs`, so a future re-run of `@ifc-lite/codegen` won't wipe it.

  Co-authored with @geronimi73 (PR #585).

- [#572](https://github.com/louistrue/ifc-lite/pull/572) [`18c6a37`](https://github.com/louistrue/ifc-lite/commit/18c6a37f1cc1426daa32ee60457dd0580a5257f5) Thanks [@louistrue](https://github.com/louistrue)! - Restore inner reveal faces for window and door openings cut from walls, with axis-clamped quads that work for any wall orientation. Rebuilds the WASM bundle with the new reveal generation and defensive guards (full cross-axis overlap check + orthogonal-axis clamp) so multi-layer wall sub-meshes never receive floating reveal quads and skipped openings from the triangle-cap safety path don't leave phantom interior faces.

## 1.16.6

### Patch Changes

- [#563](https://github.com/louistrue/ifc-lite/pull/563) [`7a6eb5e`](https://github.com/louistrue/ifc-lite/commit/7a6eb5e249a00a61d4e7b5574e017c949b083966) Thanks [@louistrue](https://github.com/louistrue)! - Slice single-solid walls by `IfcMaterialLayerSetUsage` so each layer renders in its own material colour. Sub-millimetre layers fold into their thicker neighbour so the clipper never sees degenerate interfaces, and slicing bails cleanly when the representation isn't a single item with an identity Position (multi-item reps, MappedItems, or translated extrusions fall through to the unsliced path).

- [#563](https://github.com/louistrue/ifc-lite/pull/563) [`7a6eb5e`](https://github.com/louistrue/ifc-lite/commit/7a6eb5e249a00a61d4e7b5574e017c949b083966) Thanks [@louistrue](https://github.com/louistrue)! - Subtract voids per sub-mesh so multi-layer walls keep their layer colours after opening cuts (#541). Previously merging the void subtraction onto the combined mesh collapsed all per-item style information, so doors and windows in material-segmented walls came out uniformly coloured.

## 1.16.5

### Patch Changes

- [#565](https://github.com/louistrue/ifc-lite/pull/565) [`7000011`](https://github.com/louistrue/ifc-lite/commit/7000011d6eb372c2dadf7c82f6e76a0583c6abc1) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild WASM bindings for model-level RTC and georeferenced federation alignment fixes.

## 1.16.4

### Patch Changes

- [#519](https://github.com/louistrue/ifc-lite/pull/519) [`643b30f`](https://github.com/louistrue/ifc-lite/commit/643b30ff031d389fe0cb1caf7de6989d79629e4b) Thanks [@louistrue](https://github.com/louistrue)! - Fix geometry processing hang on models with 500K+ geometry elements

  Cache entity index from buildPrePassOnce and reuse it across processGeometryBatch calls, eliminating redundant full-file scans. Cap batch count at 30 to prevent excessive per-batch overhead for models with very high geometry element counts.

## 1.16.3

### Patch Changes

- [#526](https://github.com/louistrue/ifc-lite/pull/526) [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e) Thanks [@louistrue](https://github.com/louistrue)! - Restore toNativeBuffer in native-bridge and add Tauri stub aliases to desktop vite config.

## 1.16.2

### Patch Changes

- [#502](https://github.com/louistrue/ifc-lite/pull/502) [`05fd49f`](https://github.com/louistrue/ifc-lite/commit/05fd49f3fded214c5c5f59c61b0b55fcb7457f7b) Thanks [@louistrue](https://github.com/louistrue)! - Fix large direct `GeometryProcessor.processStreaming()` and `processInstancedStreaming()` calls by switching oversized IFC inputs to the existing byte-based WASM pre-pass and batch pipeline instead of decoding the entire file into a single JavaScript string first, and expose the supporting byte-based instanced batch API from `@ifc-lite/wasm`.

## 1.16.1

### Patch Changes

- [#474](https://github.com/louistrue/ifc-lite/pull/474) [`7a1aeb7`](https://github.com/louistrue/ifc-lite/commit/7a1aeb7fabdb4b9692d02186fe4254fc561bece4) Thanks [@louistrue](https://github.com/louistrue)! - Fix advanced face tessellation: add rational B-spline (NURBS) weight support, SameSense winding correction, and knot vector validation

## 1.16.0

### Minor Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Add LOD geometry generation, profile projection for 2D drawings, and streaming server integration

### Patch Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Fix I-beam profile shading with corrected circular profile detection threshold, two-sided lighting, and winding reversal for mirrored profiles

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC4X3 RTC offset detection by using both simple and complex geometry jobs for sampling

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Fix multilayer wall parts not getting window/door cutouts by propagating void relationships from parent walls to child IfcBuildingElementPart entities

## 1.15.0

### Minor Changes

- [#439](https://github.com/louistrue/ifc-lite/pull/439) [`a672eec`](https://github.com/louistrue/ifc-lite/commit/a672eec196ec77b0229b0953f9a1b59991f814a6) Thanks [@louistrue](https://github.com/louistrue)! - Remove wasm-bindgen-rayon thread infrastructure and rebuild WASM binary without atomics/shared-memory. Pin wasm-bindgen to 0.2.106. Add `parseMeshesSubset`, `buildPrePassOnce`, and `processGeometryBatch` APIs for parallel Web Worker geometry processing. Enable WASM SIMD128 for faster geometry math. Fix exponential triangle growth in rectangular opening clipping by merging adjacent openings. Add NaN guards and bounds checks in clipping code. Reduce boolean recursion depth limit to prevent stack overflow.

## 1.14.6

### Patch Changes

- [#432](https://github.com/louistrue/ifc-lite/pull/432) [`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9) Thanks [@louistrue](https://github.com/louistrue)! - Regenerate the WASM bindings with support for `IfcDerivedProfileDef` and `IfcMirroredProfileDef` profile transforms so derived swept profiles render correctly.

- [#432](https://github.com/louistrue/ifc-lite/pull/432) [`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9) Thanks [@louistrue](https://github.com/louistrue)! - Include the generated `pkg/snippets` worker helper files in the published `@ifc-lite/wasm` package so bundlers can resolve the wasm-bindgen rayon import at runtime.

## 1.14.5

### Patch Changes

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix large model loading with streaming columnar parser, inline scan worker, and improved geometry bridge. Refactor relationship graph for better memory efficiency and add spatial index builder utilities.

- [#412](https://github.com/louistrue/ifc-lite/pull/412) [`f0da00c`](https://github.com/louistrue/ifc-lite/commit/f0da00c162f2713ed9144691d52c75a21faa18dd) Thanks [@louistrue](https://github.com/louistrue)! - Refactor void clipping helpers, material styling, and submesh color resolution for improved readability and maintainability.

## 1.14.4

### Patch Changes

- [#368](https://github.com/louistrue/ifc-lite/pull/368) [`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8) Thanks [@louistrue](https://github.com/louistrue)! - Fix arc angle wrapping for profiles crossing the 0°/360° boundary

## 1.14.3

### Patch Changes

- [#330](https://github.com/louistrue/ifc-lite/pull/330) [`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45) Thanks [@louistrue](https://github.com/louistrue)! - Remove the unused `@ifc-lite/parser` runtime dependency from `@ifc-lite/mutations`, switch `@ifc-lite/server-bin` postinstall to a safe ESM dynamic import, and refresh the published `@ifc-lite/wasm` bindings and binary so the npm package stays in sync with the current Rust sources.

## 1.14.2

## 1.14.1

### Patch Changes

- [#283](https://github.com/louistrue/ifc-lite/pull/283) [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607) Thanks [@louistrue](https://github.com/louistrue)! - fix: support large IFC files (700MB+) in geometry streaming

  - Add error handling to `collectInstancedGeometryStreaming()` to prevent infinite hang when WASM fails
  - Add adaptive batch sizing for large files in `processInstancedStreaming()`
  - Add 0-result detection warnings when WASM returns no geometry
  - Replace `content.clone()` with `Option::take()` in all async WASM methods to halve peak memory usage

## 1.14.0

## 1.13.0

## 1.12.0

## 1.11.3

## 1.11.1

## 1.11.0

### Patch Changes

- [#232](https://github.com/louistrue/ifc-lite/pull/232) [`ca7fd20`](https://github.com/louistrue/ifc-lite/commit/ca7fd2015923e5a1a330ccbc4e95d259f9ce9c6f) Thanks [@louistrue](https://github.com/louistrue)! - Fix window rendering and interaction regressions for multi-part tessellated elements. The WASM geometry pipeline now correctly triangulates `IfcIndexedPolygonalFaceWithVoids` (including inner loops) and respects optional `PnIndex` remapping, restoring correct window cutouts and subelement colors. Renderer picking, CPU raycasting, and selected-mesh lazy creation now handle all submesh pieces per element/model instead of collapsing to a single piece, and selected highlights are rendered after transparent passes so glass receives the same selection highlight as frames.

## 1.10.0

### Minor Changes

- [#203](https://github.com/louistrue/ifc-lite/pull/203) [`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8) Thanks [@louistrue](https://github.com/louistrue)! - Add visual enhancement post-processing (contact shading, separation lines, edge contrast) and fix geometry parsing / entity type resolution

  **Renderer — visual enhancements:**

  - Add fullscreen post-processing pass (`PostProcessor`) with depth-based contact shading and object-ID-based separation lines for improved visual clarity between adjacent elements
  - Add configurable edge contrast enhancement via shader uniforms with adjustable intensity
  - New `VisualEnhancementOptions` API with independent quality presets (`off` / `low` / `high`), intensity, and radius for contact shading, separation lines, and edge contrast
  - Automatically disable expensive effects on mobile devices

  **Renderer — render pipeline changes:**

  - Add second render target (`rgba8unorm` object ID texture) to all render pipelines (opaque, transparent, overlay, instanced) for per-entity boundary detection
  - Expand vertex format from 6 to 7 floats (position + normal + entityId) across all pipelines and the picker
  - Encode entity IDs into the object ID texture via 24-bit RGB encoding in fragment shaders
  - Depth texture now created with `TEXTURE_BINDING` usage for post-processor sampling
  - Edge contrast rendering made conditional via uniform flags (`flags.z` / `flags.w`) instead of always-on

  **Renderer — geometry & scene:**

  - `GeometryManager` interleaves entity ID into the 7th float of each vertex buffer
  - `Scene` batching writes entity IDs per-vertex into merged buffers for instanced rendering

  **Data — entity type system expansion:**

  - Add ~30 new `IfcTypeEnum` entries: chimney, shading device, building element part, element assembly, reinforcing bar/mesh/tendon, discrete accessory, mechanical fastener, flow controller/moving device/storage device/treatment device/energy conversion device, duct/pipe/cable segments, furniture, proxy, annotation, transport element, civil element, geographic element
  - Add ~11 new type definition enums: pile type, member type, plate type, footing type, covering type, railing type, stair type, ramp type, roof type, curtain wall type, building element proxy type
  - Map `*StandardCase` variants (e.g. `IFCSLABSTANDARDCASE`, `IFCCOLUMNSTANDARDCASE`) to their base enum values for correct grouping
  - Expand `TYPE_STRING_TO_ENUM` and `TYPE_ENUM_TO_STRING` maps with all new types
  - Add new `ifc-entity-names.ts` with 888-line UPPERCASE → PascalCase lookup table (all IFC4X3 entity names) for correct display of any IFC entity type
  - Add `rawTypeName` field to `EntityTableBuilder` storing normalized type name as string index
  - `getTypeName()` now falls back to `rawTypeName` for types not in the enum, eliminating "Unknown" display for valid IFC types

  **Parser:**

  - Add diagnostic `console.debug` logging for spatial entity extraction and `console.warn` on extraction failures

  **WASM / Rust geometry engine:**

  - Replace overly broad geometry entity filter (`starts_with("IFC") && !ends_with("TYPE") && ...`) with explicit whitelist of ~120 IfcProduct subtypes in `has_geometry_by_name`, preventing non-product entities (e.g. `IfcDimensionalExponents`, `IfcSurfaceStyleRendering`) from being sent to geometry processing
  - Add `SolidModel` to the accepted representation types in the geometry router (6 match arms)
  - Use smooth per-vertex normals for extruded circular profiles (cylinder side walls) with `is_approximately_circular_profile` heuristic that detects circular vs polygonal profiles by coefficient of variation of radii from centroid
  - Increase circle tessellation from 24 to 36 segments for profiles (circle, circle hollow, trimmed curve, ellipse)
  - Increase swept disk solid tube segments from 12 to 24 for smoother pipes
  - Fix `PolygonalFaceSet` processing: generate flat-shaded meshes with per-face normals via `build_flat_shaded_mesh` and fix closed-shell winding orientation via `orient_closed_shell_outward`
  - Improve geometry extraction statistics: separate "no representation" (expected) from actual processing failures in diagnostic logging
  - Add `console.debug` logging for entities skipped due to missing representation

  **Viewer app:**

  - Add visual enhancement state to Zustand UI slice with 10 configurable properties (enabled, edge contrast enabled/intensity, contact shading quality/intensity/radius, separation lines enabled/quality/intensity/radius)
  - Wire `VisualEnhancementOptions` through `Viewport`, `useAnimationLoop`, and `useRenderUpdates` via memoized ref pattern
  - Show IFC type name instead of "Unknown" for spatial entities with generic names in the tree hierarchy
  - Expand `useThemeState` hook with all visual enhancement selectors

## 1.9.0

## 1.8.0

## 1.7.0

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

- ed8f77b: ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility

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

- ed8f77b: ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names

- ### Bug Fixes

  - **Fixed IFC elevation units**: IFC files store elevation values in the file's native units (e.g., mm), but they were being displayed as meters without conversion. Now properly extracts and applies length unit scale from IFCPROJECT -> IFCUNITASSIGNMENT -> IFCSIUNIT/IFCCONVERSIONBASEDUNIT, supporting SI prefixes (MILLI, CENTI, etc.) and imperial units (FOOT, INCH).
  - **Fixed IFCMEASUREWITHUNIT scale**: When extracting conversion factors from IFCMEASUREWITHUNIT, the ValueComponent is now correctly multiplied by the UnitComponent's scale factor (e.g., INCH defined as 25.4mm = 0.0254m).
  - **Fixed missing IFCUNITASSIGNMENT handling**: Added guards against missing IFCUNITASSIGNMENT attributes to prevent parsing errors.

- ### Improvements

  - **Optimized WASM build configuration**: Removed unnecessary compilation flags and streamlined WASM build process for better performance and smaller binary size (~10% reduction).
  - **Improved WASM memory management**: Enhanced WASM JavaScript bindings for better memory management and performance.
  - **Removed unused threading dependencies**: Removed unused rayon threading imports and configurations, simplifying the WASM package.
  - **Simplified Vite configuration**: Refactored Vite configuration for WASM handling, removing unnecessary file copying and exclusion logic.

## 1.2.0

### Minor Changes

- [#39](https://github.com/louistrue/ifc-lite/pull/39) [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **2D Profile-Level Boolean Operations**: Implemented efficient 2D polygon boolean operations for void subtraction at the profile level before extrusion. This provides 10-25x performance improvement over 3D CSG operations for most openings and produces cleaner geometry with fewer degenerate triangles.

  - **Void Analysis and Classification**: Added intelligent void classification system that distinguishes between coplanar voids (can be handled efficiently in 2D) and non-planar voids (require 3D CSG). This enables optimal processing strategy selection.

  - **Enhanced Void Handling**: Improved void subtraction in extrusions with support for both full-depth and partial-depth voids, including segmented extrusion for complex void configurations.

  ### Improvements

  - **WASM Compatibility**: Replaced `clipper2` (C++ dependency) with `i_overlay` (pure Rust) for WASM builds, eliminating C++ compilation issues and ensuring reliable WASM builds.

  - **Performance**: Profile-level void subtraction is significantly faster than 3D CSG operations, especially for floors/slabs with many penetrations.

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility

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

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names
