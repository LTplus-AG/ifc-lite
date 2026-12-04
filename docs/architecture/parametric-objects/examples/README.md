# ifcx-param examples

Definitions and one IFCX file that follow the [spec sketch](../spec-sketch.md). Definition
files are in source form: expression fields are text with a leading `=` (sketch section
[Expression forms](../spec-sketch.md#expression-forms)). Publishing canonicalises them to
the AST form. Two files are already canonical; their bytes must not be reformatted, since
the digests below are over exactly those bytes.

| File | Status | Notes |
|---|---|---|
| [casement-window.json](casement-window.json) | complete | The worked example of the sketch. Type-checked by hand. |
| [lever-handle.json](lever-handle.json) | complete, canonical | Document digest `sha256-d67af689208919945c938faba70b1438a4182db2e6a380f9ee3caf7b5a19f67b`, pinned by the window and the door. |
| [casement-in-wall.ifcx](casement-in-wall.ifcx) | complete | IFCX carrier: core and generated schemas, type, plain wall host with `BodyBase`, occurrence, `Void`, derived records, generated handle children, embedded handle definition. |
| [interior-door.json](interior-door.json) | complete | Hosted door with handing, swing, two shared handles and a catalog package. |
| [interior-door-catalog.json](interior-door-catalog.json) | complete, canonical | Data package with input and property columns. Document digest `sha256-6214959bb2e716710ee17e58f296708301982c099e1feaf7cfb198380102c200`. |
| [pipe-elbow.json](pipe-elbow.json) | complete | Lookup table, revolve, `arc3` axis, two ports. |
| [wall.json](wall.json) | draft: depends on M3 specification | Path input, layer set, levels, join clips, interface output. |
| [railing.json](railing.json) | draft: depends on M3/M4 specification | Path functions, nested `repeat` over `element`. |
| [stair.json](stair.json) | draft: depends on M4 specification | Derived pitch frame, nested elements. |

All files parse as JSON (`python3 -m json.tool`).

## What was checked

- Every expression in every definition parses under the sketch grammar, and the
  expressions of the window, door and elbow were type-checked by hand against the rules in
  the sketch.
- In `casement-in-wall.ifcx`, these values were recomputed from the file alone with the
  preimages in the sketch: every `outputDigest` against its stored payload, the
  occurrence's and the handles' `inputsHash`, the wall's cut list against the composed
  `Void` and transform, the generated child paths, the embedded definition's node path,
  and the core schema `integrity`. Every `ifclite::` key in the file has a schema entry.

## Open points

1. **Illustrative values.** Evaluation digests, `sourceHash` and body keys (and so the
   baked node paths of the window and handles) depend on the AST lowering of the text
   grammar, which is an M0 deliverable. The values in the IFCX file were computed with a
   provisional lowering and will change.
2. **Stub meshes.** The window `Body.*`, `FootPrint@PLAN_VIEW`, handle `Body` and wall
   `Body` nodes carry empty payloads. Their digests are over those stubs. The `Void` and
   wall `BodyBase` meshes are real boxes.
3. **Unrestricted Objects.** The core schema types `derived.outputDigest`, `derived.context`,
   `derived.outputs` and the slot value's `values` as `Object` without
   `objectRestrictions`. Whether the alpha validator accepts that is unconfirmed (M0).
4. **Import URIs and integrity.** The core schema URI under `ifclite.dev` and the
   per-definition schema URIs under `example.org` are proposed; nothing is published there.
   The `sha256-<hex>` form of `integrity` follows this standard's digest form and must be
   checked against the IFCX `ImportNode.integrity` format.
5. **Property keys.** `bsi::ifc::prop::ArticleNumber`, `NominalDiameter`, `Elevation`,
   `NumberOfRiser`, `NumberOfTreads`, `RiserHeight` and `TreadLength` are assumed to exist
   in `prop@v5a`. Not checked.
6. **Hand conventions.** The mapping of `hinge` to `IfcDoorTypeOperationEnum`
   `SINGLE_SWING_LEFT`/`RIGHT`, and the window's own hinge convention, are not yet checked
   against the IFC definition of handing or EN 12519. Window panel operation
   (`IfcWindowPanelProperties`) is not mapped.
7. **URIs.** `example.org/dict/prop/*` are publisher-minted property URIs used where no
   bSDD property fits; they resolve nowhere. The elbow's nominal size should cite the
   ETIM feature in bSDD once its URI is confirmed (M1b).
8. **Draft classes.** The wall needs the M3 join seam to supply `joins`; per-layer plan
   hatches need an op that outlines a band along a path; layer-priority cleanup is out of
   v1. The stair's tread class (`IfcMember`, `USERDEFINED`) and the stringer geometry are
   placeholders. The railing assumes `frameAt` clamps `s` within 1e-9 m of the path ends.
