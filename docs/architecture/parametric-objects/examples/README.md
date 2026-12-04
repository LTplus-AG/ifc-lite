# ifcx-param examples

Definitions, data packages and two IFCX files that follow the
[spec sketch](../spec-sketch.md). Each document declares `form` and `kind` and is identified
by `id` and `version`. Source documents write expressions as text with a leading `=`
([Expression forms](../spec-sketch.md#expression-forms)). Canonical documents are RFC 8785
bytes and must not be reformatted, since their digests are over exactly those bytes. The IFCX
files embed the canonical form of every definition and package they use.

| File | Release | Form | Notes |
|---|---|---|---|
| [wall-basin.json](wall-basin.json) | v1.0 | source | Worked example: ETIM MC000287 classification and frame, catalog table, optional input, ports with `code`, two envelopes, no host. Document digest `sha256-f0b90591bcd6ae64403138554fee6cf1fc42bb364418c2898a5d04a2cc1c0bf1`. |
| [wall-basin-catalog.json](wall-basin-catalog.json) | v1.0 | canonical | Catalog package: `input` columns, a null cell, and `article`, `gtin`, `gln`, `status`, `successor`, `validFrom`, `validTo` and `text` roles. Document digest `sha256-a19579457e620d62c5d58d554788c455b3a73a3a8e9a211b898338fea03e909f`. |
| [pipe-elbow.json](pipe-elbow.json) | v1.0 | source | Lookup table with `keys`, revolve, origin at the centreline intersection, two ports, `NominalDiameter`. Document digest `sha256-aeb7649c6d7ef9ac7864ae07d0fa7e43a97f76c7bcbfeceab8797f30fc3704e2`. |
| [lever-handle.json](lever-handle.json) | v1.0 | canonical | Nested hardware. Document digest `sha256-63ac6cceb71302c1174037091f131aee94b13aa1f06eb01a87eca267d3e3f387`, pinned by the window and the door. |
| [catalog-products.ifcx](catalog-products.ifcx) | v1.0 | | Three basins (two rows, one shared baked `Body`) and one elbow, with type nodes, classification, catalog fields, ports, `Clearance` envelopes, embedded definitions and package. |
| [casement-window.json](casement-window.json) | v1.1 preview | source | Hosted window: datums, slot, keyed handles, `Void`, plan symbols. Document digest `sha256-80ff655c00e42009e95b7362ac500ee1d5b8c9e5067547bd1bf2611add437b1c`. |
| [casement-in-wall.ifcx](casement-in-wall.ifcx) | v1.1 preview | | Window in a plain wall: `BodyBase`, cut `Body`, `Void`, generated handles, embedded window and handle definitions. |
| [interior-door.json](interior-door.json) | v1.1 preview | source | Hosted door with handing, swing, two shared handles and a catalog package. |
| [interior-door-catalog.json](interior-door-catalog.json) | v1.1 preview | canonical | Catalog package with `input` and `article` columns. Document digest `sha256-aed5b44622bb89ab75cf72c94e0745565ad8c647639a61f9219882b8e9871c20`. |
| [wall.json](wall.json) | v1.2 draft | source | Path input, layer set, levels, join clips, interface output. |
| [railing.json](railing.json) | v1.3 draft | source | Path functions, nested `repeat` over `element`. |
| [stair.json](stair.json) | v1.3 draft | source | Derived pitch frame, nested elements. |

The scripts that generate and check these files are in [tools/](tools/README.md).

## What was run

Steps 1 to 3 and 5 ran offline. Step 4 used the network in two places: the stock schemas
(`ifc@v5a`, `prop@v5a`, `usd@v1`) were fetched once from ifcx.dev before generation, and the
layer stack check fetches them again.

1. **Generation.** `node tools/build.mjs . <schemas> <log>` lowers every source definition
   with the [lowering rules](../spec-sketch.md#lowering), writes the canonical packages and
   handle, bakes the meshes and writes both IFCX files. All 7 source definitions lower
   without error (wall 22, railing 31, stair 47, window 148, door 86, basin 29, elbow 25
   expressions). The five v1.0 flex cases pass bit-exact with the example tool's scalar
   evaluator. A second run produced byte-identical files and an identical log.
2. **Recomputation from the file alone.** `node tools/verify.mjs <file.ifcx>` recomputes,
   with the preimages in the [sketch](../spec-sketch.md#hashes): embedded document paths,
   canonical form and identity fields; flex cases of definitions without host context;
   every baked node's `outputDigest` over its own attributes, content path and non-empty
   mesh; each record's `outputDigest` map, `inputsHash`, `sourceHash` and `dependencies`;
   the plain wall's `cuts`; pinned `id@version`; properties, ports and `Clearance` meshes
   re-evaluated; classification; catalog package identity and every role column of the
   row; generated child paths.

   ```
   catalog-products.ifcx: 140 checks, 0 failures
   casement-in-wall.ifcx: 58 checks, 0 failures
     flex example.org/windows/casement: skipped, reads host context
     generated child handle:sash1 -> c79d1f0d-8531-5a03-ac5b-b70f4e291478, GlobalId 37dHyDXJ5Q0wnRjmzEAHHu
   ```
3. **ifc-lite parser.** `IFCX_DIST=<dist> node tools/check-ifclite.mjs <file.ifcx>` with
   `parseIfcx` from `packages/ifcx/dist` built at ifc-lite 07846545df, whose
   `packages/ifcx/src` is identical to this branch:

   ```
   catalog-products.ifcx
   entities 11 {"IfcSanitaryTerminal":5,"IfcPipeFitting":2,"IfcBuildingStorey":1,"IfcProject":1,"IfcMaterial":2}
   meshes 4   (3 basins: 42 vertices, 76 triangles each; elbow: 288 vertices, 576 triangles)

   casement-in-wall.ifcx
   entities 10 {"IfcWindowType":1,"IfcDiscreteAccessory":2,"IfcWindow":1,"IfcWall":1,"IfcProject":1,"IfcMaterial":4}
   type IfcWindowType W15H12 -> DefinesByType ["IfcWindow aad3cf1a-bd58-4c55-825a-21ebfacaa264"]
   meshes 5   (wall 32/48, window 104/156 and 16/24, handles 24/36 twice)
   ```

   `Clearance` children carry `usd::usdgeom::visibility` set to `invisible` and produce no render mesh.
4. **bSI reference validator**, buildingSMART/IFC5-development at 1a63082.
   `IFC5_DEV=<checkout> npx --yes tsx tools/check-bsi.ts <file.ifcx>` runs the single-file
   load with schema validation on and nothing fetched (`LoadIfcxFile(file, true, true)`).
   `tools/check-bsi-stack.ts` runs the layer stack builder over the network.

   ```
   catalog-products.ifcx: validator errors: 0; layer stack BUILD OK
   casement-in-wall.ifcx: validator errors: 0; layer stack BUILD OK
   ```
5. `JSON.parse` on all 12 files: all parse.

Mesh checks against the hand numbers: basin `B600` 0.043435 m³ (analytic 0.043441, the
tail is a 16-gon); elbow 6.453e-6 m³ (Pappus 6.666e-6, 8 × 16 segments); window frame
0.04402 m³ and glass 0.025872 m³, both exact; wall 4.5 m³ uncut, 3.96 m³ cut.

## Open points

1. **Type link for MEP classes fails in ifc-lite.** ifc-lite recognises a node as a type
   only for architectural classes (`packages/data/src/types.ts`), so the basin and elbow
   type nodes parse as occurrences (5 `IfcSanitaryTerminal`, 2 `IfcPipeFitting`, no
   `DefinesByType`). M1a work item, with surfacing parameter values as properties.
2. **Type-node geometry.** ifc-lite suppresses type geometry only for STEP-derived types,
   so a baked child on an IFCX type node would render at the origin. The examples keep
   baked children on occurrences, as the sketch requires; ifc-lite should still suppress
   it (M1a).
3. **Illustrative values.** Every value was computed with V8's `Math.sin`, `Math.cos` and
   `Math.tan`, not the pinned reference math library, and with a lowering that M0 will fix.
   Digests, the elbow's 45° setback and the meshes will change. Meshes are rounded to 1 µm
   with 16 and 8 × 16 segment counts, not the normative segment-count rules.
4. **2D bake carrier.** How one child carries several styled curve sets is open, so the
   v1.1 preview bakes `Body` only; `FootPrint@PLAN_VIEW` is not in the file.
5. **`NominalDiameter` is not in `prop@v5a`.** The file declares its schema inline (Real,
   Length). `Elevation`, `NumberOfRiser`, `NumberOfTreads`, `RiserHeight` and `TreadLength`
   in the v1.2 and v1.3 drafts are also absent from `prop@v5a`.
6. **ETIM choices not verified against MC data.** The basin's connection type `CT000001`
   (pipe end), the elbow's `CT000017` (pipe sleeve), every `nominalSize` string and the
   basin's port codes are plausible readings, not checked against a manufacturer's MC
   export. The bSDD `etim-mc/2025` list has no copper pipe elbow class, so the elbow has
   no `classification`.
7. **URIs.** `example.org/*` URIs resolve nowhere. The material class URIs for CERAMIC and
   COPPER are unchecked. GTIN and GLN values use the GS1 demonstration prefix 952.
8. **Hand conventions.** The mapping of `hinge` to `IfcDoorTypeOperationEnum`
   `SINGLE_SWING_LEFT`/`RIGHT`, and the window's own hinge convention, are not checked
   against IFC handing or EN 12519. Window panel operation is not mapped.
9. **v1.2 and v1.3 drafts.** Findings against `wall.json`, `railing.json` and `stair.json`
   wait until those releases are planned: the wall needs the join seam to supply `joins`
   and an op that outlines a layer band in plan; the stair's tread class and stringer are
   placeholders; the railing assumes `frameAt` clamps `s` within 1e-9 m of the path ends.
