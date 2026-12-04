# ifcx-param examples

Definitions, data packages and two IFCX files that follow the
[spec sketch](../spec-sketch.md). Each document declares `form` and `kind` and is identified
by `id` and `version`. Source documents write expressions as text with a leading `=`
([Expression forms](../spec-sketch.md#expression-forms)). Canonical documents are RFC 8785
bytes and must not be reformatted, since their digests are over exactly those bytes. The IFCX
files embed the canonical form of every definition and package they use.

| File | Release | Form | Notes |
|---|---|---|---|
| [wall-basin.json](wall-basin.json) | v1.0 | source | Worked example: ETIM MC000287 classification and frame, catalog table, optional input, ports with `code`, two envelopes, no host. Document digest `sha256-66938d0185fb373ac2f87b7a40ed76b474c0405c09aaa5facf8e810ba6e5afe4`. |
| [wall-basin-catalog.json](wall-basin-catalog.json) | v1.0 | canonical | Catalog package: `input` columns, a null cell, `article`, `gtin`, `gln`, `status`, `successor`, `validFrom`, `validTo` and `text` roles, and a `property` column. Document digest `sha256-f34c87fcd8b4c3238dcaa199450043b951096eda87113a2962bdce5e52114fea`. |
| [pipe-elbow.json](pipe-elbow.json) | v1.0 | source | Pinned lookup package, revolve, origin at the centreline intersection, two ports, nominal diameter under the publisher key `org.example::prop::NominalDiameter`. Document digest `sha256-c768539bac5dfd8d13295abc73cc8d602f64745cd44bfdf564809476513a3130`. |
| [pipe-elbow-dims.json](pipe-elbow-dims.json) | v1.0 | canonical | Lookup package with `keys` and `lookup` columns, read by the elbow. Document digest `sha256-4410dbcc6a276be625bfe9f7545c63bfef6a5582af5314f103a684a8a7c7b2f0`. |
| [lever-handle.json](lever-handle.json) | v1.0 | canonical | Nested hardware. Document digest `sha256-304c23bed51decaec839fa4f6ed093d25c0988d8c412128d5155bf3a2bf9321b`, pinned by the window and the door. |
| [catalog-products.ifcx](catalog-products.ifcx) | v1.0 | | Three basins (two rows, one shared baked `Body`) and one elbow, with type nodes, classification, catalog fields, ports, `Clearance` envelopes, embedded definitions and both packages. No imports. |
| [casement-window.json](casement-window.json) | v1.1 preview | source | Hosted window: datums, slot, keyed handles, `Void`, plan symbols. Document digest `sha256-20f49241063f22fe7df7c60986be75a37c46c7fb8dcf4821ddabbbea8260919d`. |
| [casement-in-wall.ifcx](casement-in-wall.ifcx) | v1.1 preview | | Window in a plain wall: `BodyBase`, cut `Body`, `Void`, generated handles, embedded window and handle definitions. No imports. |
| [interior-door.json](interior-door.json) | v1.1 preview | source | Hosted door with handing, swing, two shared handles and a catalog package. Document digest `sha256-e7c3ad94227ca84e5a92c19cf7b116256574d4aeb355d72feb88a04f9d81b4f6`. |
| [interior-door-catalog.json](interior-door-catalog.json) | v1.0 (used by the v1.1 preview) | canonical | Catalog package with `input` and `article` columns. Document digest `sha256-aed5b44622bb89ab75cf72c94e0745565ad8c647639a61f9219882b8e9871c20`. |
| [wall.json](wall.json) | v1.2 draft | source | Path input, layer set, levels, join clips, interface output. |
| [railing.json](railing.json) | v1.3 draft | source | Path functions, nested `repeat` over `element`. |
| [stair.json](stair.json) | v1.3 draft | source | Derived pitch frame, nested elements. |

Each document's `language` names the lowest release whose constructs it uses
([Release](../spec-sketch.md#definition-documents)); a later one would load with a lint warning.
The basin, elbow, handle and the three packages declare `ifcx-param/1.0`, the window and door
`ifcx-param/1.1`, the wall `ifcx-param/1.2`, and the railing and stair `ifcx-param/1.3`. A derived
record's `language` is its definition's.

The scripts that generate and check these files are in [tools/](tools/README.md).

## What was run

Steps 1, 2, 4 and 5 ran natively on 2026-12-04 on the current files, in a standalone copy of this
folder, following [tools/README.md](tools/README.md). Step 3 ran on an earlier casement file, as it
says. Every step ran offline after the stock schemas
(`ifc@v5a`, `prop@v5a`, `usd@v1`) were fetched once from ifcx.dev; the build copies them
inline and the files carry no imports.

1. **Generation.** `node tools/build.mjs . "$EXT/schemas" "$EXT/build.log"`. All 7 source
   definitions lower without error (wall 22, railing 31, stair 47, window 156, door 86, basin
   29, elbow 25 expressions). The 13 flex cases of the basin, elbow, window and door pass
   bit-exact with the example evaluator, the window's and door's with the host
   context each case states. The tools do not run the flex cases of the v1.2 and v1.3 drafts.
   A second run matched the committed files byte for byte.
2. **Recomputation from the file alone.** `node tools/verify.mjs <file.ifcx>`
   ([what it checks](tools/README.md#what-verifymjs-checks)):

   ```
   catalog-products.ifcx: 285 checks, 0 failures
   casement-in-wall.ifcx: 194 checks, 0 failures
     generated child handle:sash1 -> c79d1f0d-8531-5a03-ac5b-b70f4e291478, GlobalId 37dHyDXJ5Q0wnRjmzEAHHu
   ```

   `node tools/selftest.mjs .` ([cases](tools/selftest.mjs)): every case
   is caught or correctly ignored as stated, `157 cases, 0 disagreements`, exit 0. This
   selftest is the only check of the example tool's lowering. `build.mjs` and `verify.mjs` share
   code, so a pass shows that the files are consistent with that code, not that the code follows
   the sketch. A separate program written from the sketch alone is the cross-check.
3. **ifc-lite parser.** ifc-lite is an open-source IFC toolkit.
   `IFCX_DIST=<dist> node tools/check-ifclite.mjs <file.ifcx>` with `parseIfcx` from a
   `packages/ifcx/dist` built from a checkout whose `packages/ifcx/src` is identical to this
   branch. This step ran before the window and door moved to `ifcx-param/1.1` and the window's
   `Height` moved to its type node, and has not been re-run on the current casement file:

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
4. **bSI reference validator**, buildingSMART/IFC5-development at 1a63082:
   `tools/check-bsi.mts` on each file and `tools/check-bsi-federate.mts` on both.

   ```
   catalog-products.ifcx: validator errors: 0, exit 0
   casement-in-wall.ifcx: validator errors: 0, exit 0
   example-catalog-products then example-casement-in-wall: loaded, roots 2
   example-casement-in-wall then example-catalog-products: loaded, roots 2
   ```

   The validator checks attribute values against their schemas (types and array items); it
   checks nothing about parametric meaning. The two files carry identical descriptors for the 15 schema keys they share. With the
   inline `ifclite::param::derived` or `usd::usdgeom::mesh` schema removed, each file's check
   exits 1.
5. `python3 -m json.tool` on all 13 files: all parse.

Mesh checks against the hand numbers, from the `mesh … volume` lines that step 1 writes to
`$EXT/build.log` (signed volume of the baked triangles): basin `B600` 0.043435 m³
(analytic 0.043441, the tail is a 16-gon); elbow 6.453e-6 m³ (Pappus 6.666e-6, 8 × 16 segments);
window frame 0.04402 m³ and glass 0.025872 m³, both exact; wall 4.5 m³ uncut, 3.96 m³ cut.

## Open points

M0 and M1a are [milestones](../implementation.md#milestones) of the implementation plan; neither
has a date.

1. **Type link for MEP classes fails in ifc-lite.** ifc-lite recognises a node as a type
   only for architectural classes (`packages/data/src/types.ts`), so the basin and elbow
   type nodes parse as occurrences (5 `IfcSanitaryTerminal`, 2 `IfcPipeFitting`, no
   `DefinesByType`). M1a work item, with surfacing parameter values as properties.
2. **Type-node geometry.** ifc-lite suppresses type geometry only for STEP-derived types,
   so a baked child on an IFCX type node would render at the origin. The examples keep
   baked children on occurrences, as the sketch requires; ifc-lite should still suppress
   it (M1a).
3. **Illustrative values.** Every value was computed with V8's `Math.sin`, `Math.cos` and
   `Math.tan`, not a pinned reference math library (none is chosen yet), and with a lowering
   that M0 will fix.
   Digests, the elbow's 45° setback and the meshes will change. Meshes are rounded to 1 µm
   with 16 and 8 × 16 segment counts, not the normative segment-count rules; the sketch's
   [Meshes](../spec-sketch.md#meshes) section describes what the tools write.
4. **2D bake carrier.** How one child carries several styled curve sets is open, so the
   v1.1 preview bakes `Body` only; `FootPrint@PLAN_VIEW` is not in the file.
5. **Properties `prop@v5a` lacks.** The elbow's nominal diameter uses the publisher key
   `org.example::prop::NominalDiameter`, declared inline (Real, Length), until a standard key
   exists. `Elevation`, `NumberOfRiser`, `NumberOfTreads`, `RiserHeight` and `TreadLength` in
   the v1.2 and v1.3 drafts are also absent from `prop@v5a` and still use `bsi::` keys.
6. **ETIM choices not verified against MC data.** The basin's connection type `CT000001`
   (pipe end), the elbow's `CT000017` (pipe sleeve), every `nominalSize` string and the
   basin's port codes are plausible readings, not checked against a manufacturer's MC
   export. The bSDD `etim-mc/2025` list has no copper pipe elbow class, so the elbow has
   no `classification`. The basin is a solid box with example data; it shows the carrier,
   not MC conformance.
7. **URIs.** `example.org/*` URIs resolve nowhere. The material class URIs for CERAMIC and
   COPPER are unchecked. GTIN and GLN values use the GS1 demonstration prefix 952.
8. **Hand conventions.** The mapping of `hinge` to `IfcDoorTypeOperationEnum`
   `SINGLE_SWING_LEFT`/`RIGHT`, and the window's own hinge convention, are not checked
   against IFC handing or EN 12519. Window panel operation is not mapped.
9. **v1.2 and v1.3 drafts.** Findings against `wall.json`, `railing.json` and `stair.json`
   wait until those releases are planned: the wall needs the join seam to supply `joins`
   and an op that outlines a layer band in plan; the stair's tread class and stringer are
   placeholders; the railing assumes `frameAt` clamps `s` within 1e-9 m of the path ends.
10. **Hash cases no example covers.** The `sourceHash` rules for non-empty slot `values`, a
    mirrored child (`handedness: mirrored`), a context read by a bare name and a context read
    only by `isBound` have no example and no hash vector.
