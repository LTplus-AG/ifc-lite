# ifcx-param examples

Definitions, data packages and two IFCX files that follow the
[spec sketch](../spec-sketch.md). Each document declares `form`. Source documents write
expressions as text with a leading `=` ([Expression forms](../spec-sketch.md#expression-forms));
canonical documents are RFC 8785 bytes and must not be reformatted, since their digests are
over exactly those bytes. The IFCX files embed the canonical form of every definition and
package they use.

| File | Release | Form | Notes |
|---|---|---|---|
| [wall-basin.json](wall-basin.json) | v1.0 | source | Worked example: catalog table, ports, envelope, no host. Document digest `sha256-d1ff10172151ff333d31975846fb111bb63613dc22f536b9023636ef40af87e1`. |
| [wall-basin-catalog.json](wall-basin-catalog.json) | v1.0 | canonical | Catalog package: `input` and `article` columns. Document digest `sha256-436a2e854c60ef0b498cbb54ddd1c2f40f2930b8d641ce84b01a803c473751e2`. |
| [pipe-elbow.json](pipe-elbow.json) | v1.0 | source | Lookup table with `keys`, revolve, `arc3` axis, two ports. Document digest `sha256-568054599efbe811c584031c89cd48670ee3e92e95f67ac12a9af9ad25dad82c`. |
| [lever-handle.json](lever-handle.json) | v1.0 | canonical | Nested hardware. Document digest `sha256-c9337ed27ec69e49d3b4fc19d0e012a0a672b5397cb2b7a4fa714e2c154a50ad`, pinned by the window and the door. |
| [catalog-products.ifcx](catalog-products.ifcx) | v1.0 | | Three basins (two rows, one shared baked `Body`) and one elbow, with type nodes, catalog fields, ports, embedded definitions and package. |
| [casement-window.json](casement-window.json) | v1.1 preview | source | Hosted window: datums, slot, keyed handles, `Void`, plan symbols. Document digest `sha256-41e97dc8de3483d1c281aafe4a123a698a653f98f782d97b6482f18fab692794`. |
| [casement-in-wall.ifcx](casement-in-wall.ifcx) | v1.1 preview | | Window in a plain wall: `BodyBase`, cut `Body`, `Void`, generated handles, embedded window and handle definitions. |
| [interior-door.json](interior-door.json) | v1.1 preview | source | Hosted door with handing, swing, two shared handles and a catalog package. |
| [interior-door-catalog.json](interior-door-catalog.json) | v1.1 preview | canonical | Catalog package with `input`, `property` and `article` columns. Document digest `sha256-c475596e21b60a18ddd3a6130b6bc8be5505ba6d1c47e083a54e07d8dd4d8f49`. |
| [wall.json](wall.json) | v1.2 draft | source | Path input, layer set, levels, join clips, interface output. |
| [railing.json](railing.json) | v1.3 draft | source | Path functions, nested `repeat` over `element`. |
| [stair.json](stair.json) | v1.3 draft | source | Derived pitch frame, nested elements. |

## What was run

On 2026-12-04. The editor's generation and check scripts are not part of the repository.

1. **Generation.** `node build.mjs <examples> <schemas>` lowers every source definition to
   canonical form with a provisional lowering of the text grammar, writes the canonical
   packages and handle, bakes the meshes and writes both IFCX files. All 7 source
   definitions lower without error (wall 22, railing 31, stair 47, window 148, door 86, basin 23,
   elbow 27 expressions). A second run produced byte-identical files.
2. **Recomputation from the file alone.** `node verify.mjs <file.ifcx>` recomputes, with
   the preimages in the [sketch](../spec-sketch.md#hashes): embedded document paths and
   canonical form; every baked node's `outputDigest`, content path and non-empty payload;
   each record's `outputDigest` map; `inputsHash` and `sourceHash` of every parametric node;
   the plain wall's `cuts` and `sourceHash`; pinned `id@version` against the document;
   catalog package, row values and `articleNumber`; generated child paths.

   ```
   catalog-products.ifcx: 51 checks, 0 failures
   casement-in-wall.ifcx: 46 checks, 0 failures
     generated child handle:sash1 -> c79d1f0d-8531-5a03-ac5b-b70f4e291478, GlobalId 37dHyDXJ5Q0wnRjmzEAHHu
   ```
3. **ifc-lite parser.** `parseIfcx` from `packages/ifcx/dist` built at ifc-lite 07846545df,
   printing entities, `DefinesByType` links and meshes:

   ```
   catalog-products.ifcx
   entities 11 {"IfcSanitaryTerminal":5,"IfcPipeFitting":2,"IfcBuildingStorey":1,"IfcProject":1,"IfcMaterial":2}
   meshes 4   (3 basins: 42 vertices, 76 triangles each; elbow: 288 vertices, 576 triangles)

   casement-in-wall.ifcx
   entities 10 {"IfcWindowType":1,"IfcDiscreteAccessory":2,"IfcWindow":1,"IfcWall":1,"IfcProject":1,"IfcMaterial":4}
   type IfcWindowType W15H12 -> DefinesByType ["IfcWindow aad3cf1a-bd58-4c55-825a-21ebfacaa264"]
   meshes 5   (wall 32/48, window 104/156 and 16/24, handles 24/36 twice)
   ```
4. **bSI reference validator**, buildingSMART/IFC5-development at 1a63082. Single-file
   load with schema validation on and nothing fetched, `LoadIfcxFile(file, true, true)`
   from `src/ifcx-core/workflows`; then the layer stack builder over the network.

   ```
   catalog-products.ifcx: validator errors: 0; layer stack BUILD OK
   casement-in-wall.ifcx: validator errors: 0; layer stack BUILD OK
   ```
5. `python3 -m json.tool` on all 12 files: all parse.

Mesh checks against the hand numbers: basin `B600` 0.043435 m³ (analytic 0.043441, the
tail is a 16-gon); elbow 6.453e-6 m³ (Pappus 6.666e-6, 8 × 16 segments); window frame
0.04402 m³ and glass 0.025872 m³, both exact; wall 4.5 m³ uncut, 3.96 m³ cut.

## Open points

1. **Type link for MEP classes fails in ifc-lite.** The bar "type link resolves" is met
   for the window, not for `catalog-products.ifcx`: ifc-lite recognises a node as a type
   only for architectural classes (`packages/data/src/types.ts`), so the
   `IfcSanitaryTerminalType` and `IfcPipeFittingType` nodes parse as occurrences
   (5 `IfcSanitaryTerminal`, 2 `IfcPipeFitting`, no `DefinesByType`). M1a work item, with
   surfacing parameter values as properties.
2. **Type-node geometry.** ifc-lite suppresses type geometry only for STEP-derived types,
   so a baked child on an IFCX type node would render at the origin. The examples keep
   baked children on occurrences, as the sketch requires; ifc-lite should still suppress
   it (M1a).
3. **Illustrative values.** Canonical bytes, evaluation digests and every hash depend on
   the AST lowering, an M0 deliverable; they were computed with a provisional lowering and
   will change. Meshes are an illustrative bake rounded to 1 µm with 16 and 8 × 16 segment
   counts, not the normative segment-count rules.
4. **2D bake carrier.** How one child carries several styled curve sets is open, so the
   v1.1 preview bakes `Body` only; `FootPrint@PLAN_VIEW` is not in the file.
5. **No article number on the elbow type.** Its table has no `article` column, so
   `ifclite::param::catalog` has `manufacturer` and `uri` only.
6. **Property keys.** `bsi::ifc::prop::ArticleNumber`, `NominalDiameter`, `Elevation`,
   `NumberOfRiser`, `NumberOfTreads`, `RiserHeight` and `TreadLength` are assumed to exist
   in `prop@v5a`. Not checked.
7. **URIs.** `example.org/*` URIs (definition `uri`, `dict/prop/*`) resolve nowhere. The
   material class URIs for CERAMIC and COPPER are unchecked. The elbow's nominal size
   should cite the ETIM feature in bSDD once its URI is confirmed (M1b).
8. **Hand conventions.** The mapping of `hinge` to `IfcDoorTypeOperationEnum`
   `SINGLE_SWING_LEFT`/`RIGHT`, and the window's own hinge convention, are not checked
   against IFC handing or EN 12519. Window panel operation is not mapped.
9. **v1.2 and v1.3 drafts.** Findings against `wall.json`, `railing.json` and `stair.json`
   wait until those releases are planned: the wall needs the join seam to supply `joins`
   and an op that outlines a layer band in plan; the stair's tread class and stringer are
   placeholders; the railing assumes `frameAt` clamps `s` within 1e-9 m of the path ends;
   the remaining detail findings on these drafts are deferred. The railing's default gap
   check was fixed.
