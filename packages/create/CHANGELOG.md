# @ifc-lite/create

## 12.0.1

### Patch Changes

- [#16183](https://github.com/LTplus-AG/ifc-lite/pull/16183) [`a5e59ff`](https://github.com/LTplus-AG/ifc-lite/commit/a5e59ffb452adb4c67e217b551853d6dc0cd27f0) Thanks [@louistrue](https://github.com/louistrue)! - Files written with `LengthUnit: 'FOOT'` previously used metres, so if you supplied metre dimensions with that choice, the same numbers now produce a model 0.3048 times the previous size. Use `METRE` to keep the old size or give dimensions in feet. Unknown units still use metres and now produce one warning.

- [#16215](https://github.com/LTplus-AG/ifc-lite/pull/16215) [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a) Thanks [@louistrue](https://github.com/louistrue)! - Validate `entity_create` entity classes and positional STEP attributes against the loaded model's active IFC schema before mutating the overlay, and serialize schema-declared STEP `BINARY` slots as ISO 10303-21 binary literals.
  
  **Behavior changes:**
  - `entity_create` now refuses invalid inputs that it previously accepted (plain un-dotted enum strings such as `"DIFFERENCE"` or `"AREA"`, surplus positional arguments, omitted mandatory attributes, `"*"` on non-derived attributes, non-positive lengths/radii, malformed or unbalanced-quote `BINARY` literals, wrong 1D/2D list shapes such as non-3D rows in `IfcCartesianPointList3D`, unresolved or wrong-type `#N` references and `SELECT` members, ambiguous bare scalars, and unsupported aggregate-valued `SELECT` members such as `IfcComplexNumber`).
  - Unknown IFC classes (e.g. `IfcWallx`), classes absent from the active model schema, and abstract supertypes in that schema now return `INVALID_INPUT` instead of `INTERNAL_ERROR`.
  - Validated `[typeName, value]` tuples and explicit `IFCTYPE(...)` tokens in `SELECT` slots are normalized to `{ typed: { type, value } }` before staging (preserving exact integer digits beyond `Number.MAX_SAFE_INTEGER`) so accepted values survive `model_save` intact instead of exporting as `$`.
  - `@ifc-lite/export` now serializes `BINARY` / `IfcBinary` attribute slots (such as `IfcPixelTexture.Pixel` and `IfcBlobTexture.RasterCode`) and typed `IfcBinary` markers as ISO 10303-21 double-quoted binary literals (`"0FF"`) rather than single-quoted STEP strings.
  - `@ifc-lite/create`'s STEP record reader now preserves ISO 10303-21 `BINARY` literals (bare, in lists, and typed `IFCBINARY(...)`) when copying records.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`10e2113`](https://github.com/LTplus-AG/ifc-lite/commit/10e2113c512d6184c9a0e282568fa182b28ced54), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/geometry@12.2.0
  - @ifc-lite/ifcx@8.0.2
  - @ifc-lite/mutations@8.0.1
  - @ifc-lite/export@13.0.1

## 12.0.0

### Major Changes

- [#15986](https://github.com/LTplus-AG/ifc-lite/pull/15986) [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87) Thanks [@louistrue](https://github.com/louistrue)! - `addIfcElementQuantity` (and `ifc-lite create --qset`) now refuses a negative length, area, volume, count, weight or time, which the IFC schemas forbid. On refusal it throws before adding the set, so nothing of the set stays in the file; IFC4X3 `IfcQuantityNumber` may still be negative.
  
  Error message: `Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0`
  
  Migration (`@ifc-lite/create` 11 → 12): validate physical quantities are `>= 0` and omit unknown/sentinel values instead of passing `-1` (or use `IfcQuantityNumber` in IFC4X3 for signed dimensionless values):
  
  ```ts
  const quantities = raw.filter((q) => q.Kind === 'IfcQuantityNumber' || q.Value >= 0);
  if (quantities.length > 0) {
    creator.addIfcElementQuantity(wallId, { Name: 'BaseQuantities', Quantities: quantities });
  }
  ```

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

### Patch Changes

- [#15961](https://github.com/LTplus-AG/ifc-lite/pull/15961) [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal helper for resolving a product's placement scale from its owning IFC project.

- [#16065](https://github.com/LTplus-AG/ifc-lite/pull/16065) [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48) Thanks [@louistrue](https://github.com/louistrue)! - A material layer set usage that names no layer set no longer takes its length unit from the elements of another usage without one.
- Updated dependencies [[`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282), [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`2c9236a`](https://github.com/LTplus-AG/ifc-lite/commit/2c9236a9a81a3866e8e0a0634fc73dc5d718544a), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/export@13.0.0
  - @ifc-lite/ifcx@8.0.1
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 11.1.0

### Minor Changes

- [#15953](https://github.com/LTplus-AG/ifc-lite/pull/15953) [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now copy what was drawn in it, also after the room refreshes: with Duplicate, Paste, Array, Copy to storeys and Offset. A copy has its own shape, its doors, windows and openings, and its properties and quantities, and is in the owner's IFC export. Until now every copy was refused once the room refreshed, about a second after the last edit, and a wall with a door could not be copied at all. An element of the shared file, or one that was moved or turned in the room, is not copied, and a notice says why.
  
  A grid drawn in a shared room stays visible in 3D after the room refreshes, and drawing snaps to its axes at the right place in files that are not in metres.
  
  `@ifc-lite/create`: the copy functions read the elements that a model rebuilt from a shared room has records of, `extractGridAxesForStorey` uses the length unit of the shared file for such a model, and `addStoreyInStore` writes `Elevation` in the shared file's native length unit.
  
  Earlier versions could not copy records rebuilt from a shared room. For these newly supported sources, `copyProductInStore`, `copyBatchInStore` and `copyToStoreysInStore` count each non-predefined property set, quantity set and their members once per copy before deduplication. If the total exceeds 50,000, the call throws and rolls back all its copies. Split large batches into smaller calls when individual copies fit. Each call starts with a fresh limit. Ordinary file records and elements still in the editor’s local overlay do not count toward it.
  
  `@ifc-lite/mutations`: `StoreEditor.getSharedEntityRecord(id)` exposes one rebuilt room record for read-only relationship integrity checks.

### Patch Changes

- Updated dependencies [[`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/export@12.0.1
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/geometry@12.1.3

## 11.0.0

### Major Changes

- [#15561](https://github.com/LTplus-AG/ifc-lite/pull/15561) [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e) Thanks [@louistrue](https://github.com/louistrue)! - Doors, windows and openings go to the right place in walls stored as meshes (`IfcTriangulatedFaceSet`, `IfcPolygonalFaceSet`). In an L-shaped, T-shaped, stepped or curved mesh wall, the door stands in the wall and the cut is as deep as the wall at that spot. Before, both came from the box around the whole wall.
  
  Breaking: `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore` now throw for such a wall where they already do for an extruded one: on a corner, leg or step, or where another part of the same wall lies in line with the opening. `editHostedElementInStore` refuses to move or widen an opening to such a place, or to one where it would no longer cut through.
  
  In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can throw the same errors for placements in mesh walls that used to succeed. Catch them and choose a new position. The CLI passes them through to scripts using `ifc-lite eval` or `ifc-lite run`. The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.
  
  `resolveHostAnchor` returns `hostOutlines` for these walls too. The box around the wall is used, as before, if a mesh of it is open, has slanted faces or a shaft through it, or if parts of a mesh overlap or share an edge. The same goes for a wall whose meshes together have more than 20,000 faces or points, or more than 2,000 points in their outlines.
  
  In the plan view of the Model workspace, the wall under the cursor is chosen where walls meet, also if its mesh has a point in the middle of its top or the wall is L-shaped or curved.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A door, window or opening placed in an L-shaped, T-shaped, stepped or curved wall now goes into the wall at that spot. Before, the middle and the thickness of the box around the whole wall were used: the door stood beside the wall, and its opening was cut as deep as the box. The preview in the Model workspace follows the same rule. Plain, mitred and layered walls keep their results along their whole length, also with cavities of up to 0.5 m. Solids further apart than that count as two walls, and an opening through both is refused. A layer that starts or ends more than 0.5 m before the wall does, other than at a mitre, counts as a step.
  
  Breaking are these refusals of `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore`, which now throw:
  
  - The opening lies on a corner, a leg or a step of more than 1 cm in the wall, where the wall has no single thickness.
  - The entire opening lies in a gap between two solids of the wall.
  - Another part of the same wall lies in line with the opening, as in a C-shaped wall, so the cut would have to stop between the two.
  
  `editHostedElementInStore` refuses to move or widen an opening to such a place, if the opening cut its wall cleanly before. As an opening keeps its depth, it also refuses a place where the opening would no longer cut through, such as a thicker part or further along a curved wall. A move that would leave the centre of a door or window outside the wall is refused even when its opening is deep enough.
  
  What to change: if your code places, moves or widens openings by itself, catch these errors, and choose another `Offset`, on a straight stretch of the wall and clear of its other parts. They are plain `Error`s; the messages begin with "The wall has a corner, leg or step here", "Another part of this wall lies in line with the opening" and "The opening does not cut through the wall there". A gap gives "There is a gap in the wall here" and a misplaced filling gives "The door or window would stand outside the wall". For a change of wall thickness, place a new opening there instead of moving the old one. Increasing `CutDepth` cannot move a door or window across the wall.
  
  In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can now throw for placements that used to succeed. Catch these errors and choose a new position as described above.
  
  The CLI passes these errors through to scripts using `ifc-lite eval` or `ifc-lite run`. With `eval --type`, each affected entity gets an `error` field.
  
  The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.
  
  The refusals need the wall's outline in plan. `resolveHostAnchor` reads it from bodies that are extruded vertically and have no holes in their profile, and returns it as the new optional `hostOutlines`. For other walls, such as meshes, the box around the wall is used as before.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Creating or copying IFC records now preserves names, descriptions, tags and other text that looks like STEP syntax. A name that looks like an entity reference stays text even when a copy gets its own geometry.
  
  Breaking change for scripts using `editStructuralEntityInStore` in `@ifc-lite/create`. Use `null` instead of `"$"` to clear an optional text field. For example, `{ Description: null }` clears the description and `{ Description: "$" }` stores a literal dollar sign. Builders and structural text edits also preserve reference-like strings, `.A.` and `*` as text. Named edits and raw positional tokens are unchanged.

### Minor Changes

- [#15727](https://github.com/LTplus-AG/ifc-lite/pull/15727) [`c20a82a`](https://github.com/LTplus-AG/ifc-lite/commit/c20a82a81b9596dc4535cc7270335ad579671e05) Thanks [@louistrue](https://github.com/louistrue)! - Write the product data of IFCX files with ifcx-param data in the IFC4 and IFC4.3 export.
  
  `exportParametricIfcx` now writes property sets with typed values and their units, standard properties that a definition names, catalogue entries with accessories, ports, materials, classifications and a reference to the definition. An error in the data of one entity drops that entity with a report. The export still stops when the file has no `IfcProject`, when a spatial node has a transform that IFC cannot hold, and when two entities would have the same GlobalId. A baked part that names no material gets the default of its definition when the file has a node for it, and else none, with a report.
  
  The export reports elements with no storey and uses the first storey of their building in tree order. Inputs follow the type edge for the class of the occurrence.

- [#15867](https://github.com/LTplus-AG/ifc-lite/pull/15867) [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21) Thanks [@louistrue](https://github.com/louistrue)! - Write extruded and revolved solids in the IFC4 and IFC4.3 export of IFCX files with ifcx-param data.
  
  `exportParametricIfcx` takes an `evaluator`, and `ifcxParamEvaluator` in `@ifc-lite/ifcx` makes one of the package `ifcx-param`. Extrusions, blocks and revolutions become `IfcExtrudedAreaSolid` and `IfcRevolvedAreaSolid`; a body with a cut or union is written as a mesh, as a whole, and a notice names the operation. `ifc-lite convert --ifcx-mode products --ifcx-geometry solids` does the same on the command line. An occurrence that pins another definition than its type is now left out with a report, and a type no longer passes on its name, classification or IFC attributes to its occurrences.

- [#15744](https://github.com/LTplus-AG/ifc-lite/pull/15744) [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844) Thanks [@louistrue](https://github.com/louistrue)! - In a file with several projects, moving, turning, resizing, copying, splitting or cutting an element is refused when its project has another length unit than the first project, or one that cannot be read. The same goes for new elements and storeys in such a project, for attaching the top of an element, and for giving an element or a type a material layer set. A plain material can still be assigned. The lengths would otherwise be written in the wrong unit, for example 1 mm instead of 1 m. Files with one project, and projects with the same length unit, are edited as before. `assertElementUnit` is the check itself, for code that writes lengths of its own.
  
  `geometry_bbox` converts the sizes of such elements into the length unit of the file, names that unit in the new field `unit`, and lists the elements whose sizes it cannot convert.

- [#15914](https://github.com/LTplus-AG/ifc-lite/pull/15914) [`1e42db6`](https://github.com/LTplus-AG/ifc-lite/commit/1e42db6eef35dc95a3188551244d4a05306c7ae7) Thanks [@louistrue](https://github.com/louistrue)! - Editors who join a shared room get wall joins: a wall they draw or copy with Offset joins the walls drawn in the room and can end on the side of a wall of the shared file. At a corner with a wall of the file the new wall stays unjoined, with a notice, because only the person who shared the file can change that wall. Doors, windows and openings placed in a room stay visible and in the export when a join changes only the ends of their wall.

### Patch Changes

- [#15696](https://github.com/LTplus-AG/ifc-lite/pull/15696) [`e234f03`](https://github.com/LTplus-AG/ifc-lite/commit/e234f031957ae43bd3c67582c812069920262025) Thanks [@louistrue](https://github.com/louistrue)! - Refuse axis splits that cross hosted openings, reassign openings on split linear elements, and compute exact interpolated splits and prismoidal volumes for tapered linear extrusions.

- [#15815](https://github.com/LTplus-AG/ifc-lite/pull/15815) [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106) Thanks [@louistrue](https://github.com/louistrue)! - Speed up enclosed-area detection, in-store style application, and IfcCreator authoring on large models with 2D spatial indexing for corner snapping, T-junction splits, and crossings, O(1) half-edge linking, cached emitter contexts, and O(1) overlay liveness checks.

- [#15688](https://github.com/LTplus-AG/ifc-lite/pull/15688) [`602015c`](https://github.com/LTplus-AG/ifc-lite/commit/602015cee8f2ee01d5065f5d5788fc534142e10a) Thanks [@louistrue](https://github.com/louistrue)! - Refuse non-manifold concave slab splits and multi-item Body edits, and preserve `IfcRectangleProfileDef.Position.RefDirection` rotation when resolving and splitting slabs.

- [#15409](https://github.com/LTplus-AG/ifc-lite/pull/15409) [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9) Thanks [@louistrue](https://github.com/louistrue)! - An export no longer drops properties when the edit session has no property reader. With `new MutablePropertyView(null, id)`, or with the empty `store.properties` table of a parsed file, a STEP export wrote an edited set with the edited property alone and lost the type that property has in the file. An IFCX export left out the properties of every element. The exporters now read them from the store they export, so an edit keeps the other members and their types. `IfcxWriter` does the same with the `properties` table it is given, which it used to ignore beside such a view. A reader set by the caller is never replaced, and the view is not changed by an export.
  
  STEP, IFCX and Parquet exports refuse edits made without a reader when they would change a predefined set or rename a set or property ambiguously. An export can also refuse a safe edit, for example when replacing an ordinary set twice beside a predefined set of the same name, or combining edits with detaches and renames. Undo the affected edits and repeat them with the reader connected.
  
  In a view without a reader, an explicit property or quantity deletion made before a reader is attached is now kept as a deletion (unless the whole set is already masked), so connecting a reader later or exporting keeps the member deleted instead of showing the file's value again — also after undo and redo, after the session was saved and opened again, and from an imported journal. `getEffectiveChanges()` lists such a deletion. `deleteProperty` still returns `null` for a property such a view cannot see. `MutablePropertyView.hasPropertyBase()` is now `false` for a property table without rows. `MutablePropertyView.refuseBlindEdits()` is new: an exporter of your own can call it with the sets of the file to refuse the same edits.
  
  Copying or splitting an element without a reader keeps the other properties and quantities when one member was deleted. After restoring a session, edits to members of an ordinary set created explicitly beside a predefined set of the same name can still be exported.

- [#15773](https://github.com/LTplus-AG/ifc-lite/pull/15773) [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate the first-edit reverse-reference scan stall on large IFC models by indexing per-block reference Bloom filters during off-thread block compression, carrying them through SharedArrayBuffer and OPFS snapshots, resolving reverse references on demand with early exit on shared leaves, keeping placement-dependent lookups scoped, and switching to one full scan once lookups by ID have cost as much, so deleting a storey or retiring a shape never reads the file once per record.

- [#15621](https://github.com/LTplus-AG/ifc-lite/pull/15621) [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264) Thanks [@louistrue](https://github.com/louistrue)! - Shorten the pause on the first move or rotation of an element in a large model. Checking who else uses its placement now reads only the STEP records whose class can refer to a placement, in one pass. `sourceReferencers` and `effectiveReferencers` also accept a function that selects the classes to read.

- [#15759](https://github.com/LTplus-AG/ifc-lite/pull/15759) [`7db3773`](https://github.com/LTplus-AG/ifc-lite/commit/7db3773cefdbdaebff76fedf9b7170742b4ae3bb) Thanks [@louistrue](https://github.com/louistrue)! - Moving a window now carries parts placed on it, such as a handle, and updates the opening in the wall. Moving an assembly or slab also carries a wall with its openings and fillings when they share the same placement chain.

- [#15711](https://github.com/LTplus-AG/ifc-lite/pull/15711) [`c1e379c`](https://github.com/LTplus-AG/ifc-lite/commit/c1e379ca5e84d51922c95dcc382cfe2fb321c786) Thanks [@louistrue](https://github.com/louistrue)! - Prepare IFC4 and IFC4.3 property set rules for IFCX export. Include the licence for the buildingSMART data used to derive the rules.

- [#15860](https://github.com/LTplus-AG/ifc-lite/pull/15860) [`ff0f5c9`](https://github.com/LTplus-AG/ifc-lite/commit/ff0f5c9ad24674833ca060230cb32326d76b0f9c) Thanks [@louistrue](https://github.com/louistrue)! - Speed up LandXML export for long vertical profiles and large alignment networks by checking elevations in order and indexing curve and alignment lookups. Profile ordering and refusal messages stay the same.

- [#15886](https://github.com/LTplus-AG/ifc-lite/pull/15886) [`e672bf7`](https://github.com/LTplus-AG/ifc-lite/commit/e672bf705a502b4d084696599599a33aba0a652b) Thanks [@louistrue](https://github.com/louistrue)! - Changing a type's material layers or retyping many walls now avoids repeatedly copying growing lists of occurrences that share a layer set or material usage.

- [#15768](https://github.com/LTplus-AG/ifc-lite/pull/15768) [`4c5d2f2`](https://github.com/LTplus-AG/ifc-lite/commit/4c5d2f2f3ed82b5bc31ac3962e24774eaf78ea37) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts in profile section reading and IDS Studio sidecar parsing without changing runtime behaviour or public APIs.

- [#15701](https://github.com/LTplus-AG/ifc-lite/pull/15701) [`d3a2665`](https://github.com/LTplus-AG/ifc-lite/commit/d3a2665aa25f49afc9be585d3c78bcd807401cd7) Thanks [@louistrue](https://github.com/louistrue)! - Move, Rotate and Align carry parts placed relative to the edited IFC element when their placement can be moved safely. Move and Rotate previews show the carried parts. Generated rooms refit when a carried room divider such as `IfcWallElementedCase` moves. Wall cuts follow a carried roof or slab. The commands still refuse when an unselected element shares a placement record they would write, or when the edit would break an opening or wall join.

- [#15709](https://github.com/LTplus-AG/ifc-lite/pull/15709) [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9) Thanks [@louistrue](https://github.com/louistrue)! - After `createPropertySet` or `createQuantitySet` over a set added in the session, `getPropertyValue` and `getQuantityMutation` no longer find the members that the new set replaced, also in a view without a file reader. Lookup and list now agree. The replaced edits are kept, so undo brings them back, and they count again if a reader that is attached later finds the set in the file. In a view without a property reader, `getPropertyMutation` still returns such an edit.
  
  Code that reads the sets of the file itself can pass `{ includeReplaced: true }` to `getQuantityMutation` to find these edits. The quantity readers of the parser, the update of wall quantities after a height change, copies of elements and the STEP and Parquet exports do so. If you call `getQuantityMutation` for quantities you read from the file with a view without a quantity reader, pass it too.

- [#15505](https://github.com/LTplus-AG/ifc-lite/pull/15505) [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". For older rooms or missing shared records, the tools explain when the owner needs to share the file in a new room.
  
  The owner’s IFC export keeps explicit property units sent with a new element, including millimetres in a metre project. The viewer reports properties it cannot apply because of their unit.
  
  `@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.
  
  `@ifc-lite/rules`: filters and rules read a new element in the schema of the shared file, so `InteriorOrExteriorSpace` of a space is found in an IFC2X3 model.
  
  `@ifc-lite/create`: a flat roof in an IFC2X3 model gets its `ShapeType`, which IFC2X3 requires. Until now the attribute was missing and the exported file was not valid.

- [#15753](https://github.com/LTplus-AG/ifc-lite/pull/15753) [`45c174c`](https://github.com/LTplus-AG/ifc-lite/commit/45c174cbaa8011887b2a068e1083bf55421914e0) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now add stairs and railings, in the schema and units of the shared file. Until now both tools refused with a message that they need an IFC2X3, IFC4 or IFC4X3 model, although the shared file was one. The owner's file gets the same stair, flight and railing as when the owner adds them. Their 3D shape is not drawn in the room yet: they are in the tree and in the owner's file.
  
  `@ifc-lite/create`: a column can be placed on a grid that was added in a shared room, also after the model was built again from the room. Until now `gridIntersectionPlacement` did not find the axes of such a grid.

- [#15861](https://github.com/LTplus-AG/ifc-lite/pull/15861) [`2b10da6`](https://github.com/LTplus-AG/ifc-lite/commit/2b10da6a206f1349ebd7b6cf93fabb71f39756cf) Thanks [@louistrue](https://github.com/louistrue)! - Speed up room planning on large layouts by validating each existing footprint once per linking pass and limiting containment checks to footprints that span the candidate point's height in the floor plan.

- [#15915](https://github.com/LTplus-AG/ifc-lite/pull/15915) [`36ebc4b`](https://github.com/LTplus-AG/ifc-lite/commit/36ebc4be6102bf0d04b41fc1fbdf2488a8b65c78) Thanks [@louistrue](https://github.com/louistrue)! - Curtain walls, doors, windows and openings that someone adds after joining a shared room are now drawn in 3D for everyone in the room. A wall gets the hole of its door, window or opening, which follows when the door, window or opening is moved or resized, and undo closes it again. Stairs and railings are drawn the same way. Until now these elements were in the tree and in the owner's file, but not on screen.
  
  `@ifc-lite/create`: geometry frame reads unwrap `{ real }` dimension tokens so curtain wall members and railings resolve their shapes, and placement attribute reads resolve shared-room records without source file bytes so moves on rotated storeys follow the storey axes.

- [#15505](https://github.com/LTplus-AG/ifc-lite/pull/15505) [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692) Thanks [@louistrue](https://github.com/louistrue)! - Editors who join a shared room can place doors, windows and openings in walls, and openings in slabs, with a shared placement and readable body. In a room shared with an older version, an opening in a slab of the file is refused with a message to share the file again in a new room. A move of the wall or slab carries the opening. If the wall or slab is deleted or its body changes, the room keeps the hosted records for Undo and names the omitted item in the viewer and IFC export warnings. Material and type assignments remain editable after the room rebuilds.

- [#15767](https://github.com/LTplus-AG/ifc-lite/pull/15767) [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps every property set of an element or a type that has several sets of one name. After an edit in one of them, a type could lose the other set, and the sets lost their GlobalIds, their descriptions and the value types of properties nobody had edited. Each set is now written with its own, wherever valid and distinct GlobalIds tell the sets apart.
  
  A copy of an element with an edited property now keeps the other properties of that set as the file has them, also where the edit view reads the file only. Values with bounds came back empty, and lists, tables and nested properties came back as text.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - `resolveEffectiveEntityRecord` and `effectiveMetadataRecord` now apply `EntityTypeMutation.predefinedType` (matching `StepExporter`: known enum symbol, `.USERDEFINED.` + `ObjectType`/`ElementType` fallback, or clearing an out-of-domain carried enum). The new piece of a split element now carries the `PredefinedType` of the original (including elements drawn or reassigned in the current session, `.ROOF.`, `.USERDEFINED.`, and unset `$` across IFC2X3 and IFC4). A new room also takes over `CompositionType` and `ElevationWithFlooring` and keeps `Pset_SpaceCommon.IsExternal` in sync with `.EXTERNAL.`. A generated room that was marked as manual by editing its `ObjectType` by attribute name is no longer redrawn when a wall moves, and one marked as generated is.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.
  
  Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.
  
  `@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.

- [#15556](https://github.com/LTplus-AG/ifc-lite/pull/15556) [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4) Thanks [@louistrue](https://github.com/louistrue)! - Splitting a room now carries all non-area properties of the original room's `Pset_SpaceCommon` (such as `PubliclyAccessible`, a custom `Reference`, or `IsExternal = true` when `PredefinedType` is unset) onto the new room. When a room has one saved `Pset_SpaceCommon` record, the new room's set reuses its non-area property records so list, enumerated, bounded, table, reference and complex properties keep their IFC class and values on export (if a room has multiple distinct saved sets both named `Pset_SpaceCommon`, structured properties fall back to flattened values as the exporter already does for duplicate set names). `@ifc-lite/export` also reads overlay-created `IfcPropertySet` base records on copy-on-write so editing one property on such a set keeps its untouched members. When the room's `PredefinedType` is `.EXTERNAL.`, `IsExternal` stays `true` on the new room; `GrossPlannedArea` and `NetPlannedArea` continue to be recalculated in the project's own area unit for the new room's footprint.

- [#15559](https://github.com/LTplus-AG/ifc-lite/pull/15559) [`671d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/671d9a4b4d180321fdf04d5c2f0458580904102f) Thanks [@louistrue](https://github.com/louistrue)! - Keep new storeys and walls at their preview height across STEP export and reopen, including after a level edit at a shared placeholder origin. Use the source model's own height offset when ordering, separating and adding floors in buildings without placements.

- [#15742](https://github.com/LTplus-AG/ifc-lite/pull/15742) [`b1bb697`](https://github.com/LTplus-AG/ifc-lite/commit/b1bb697b12eb949869c508bc1a1b80942ec0d1b6) Thanks [@louistrue](https://github.com/louistrue)! - Splitting a tapered beam, column or member now writes the added piece with the representation type `AdvancedSweptSolid`. It was written as `SweptSolid`, which IFC4 and IFC4X3 do not allow for tapered solids. The shape does not change.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1), [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`2b54c6c`](https://github.com/LTplus-AG/ifc-lite/commit/2b54c6cb5e3fcbeaf1eefae313691c6f9def0538), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1e2476c`](https://github.com/LTplus-AG/ifc-lite/commit/1e2476cbc44ca41971d0c0ea72745fe476b04dcc), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`0c5640e`](https://github.com/LTplus-AG/ifc-lite/commit/0c5640e3641873eebe9e8e18f28646b567a4386b), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`3a74eed`](https://github.com/LTplus-AG/ifc-lite/commit/3a74eedb44e682aa5f5d335bcae23379701eecc7), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`458fe95`](https://github.com/LTplus-AG/ifc-lite/commit/458fe95c42743ddaf71d7fcf8088d82fe3c1a374), [`6695389`](https://github.com/LTplus-AG/ifc-lite/commit/6695389e7baae81c10979dbb6303bf947c4ecefd), [`740dce5`](https://github.com/LTplus-AG/ifc-lite/commit/740dce51780374d24c180c9386a598a46f1fe9b6), [`94702e2`](https://github.com/LTplus-AG/ifc-lite/commit/94702e2e45b50a632e91a8cf81521d27f28adc7d), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`58ef165`](https://github.com/LTplus-AG/ifc-lite/commit/58ef16544f60e9087c0c0f8f6816e83a175c0176), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`6c4fe46`](https://github.com/LTplus-AG/ifc-lite/commit/6c4fe46f301ec2f471a2971c93c62f56c1f5b84d), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c9fe4ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9fe4ec0d0d5634a9a9994cd8bfcc2a0cfd533b4), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`ec70aef`](https://github.com/LTplus-AG/ifc-lite/commit/ec70aef9636596560556aaedd080d3356950f459), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`f3244ee`](https://github.com/LTplus-AG/ifc-lite/commit/f3244eef1d3800999cfe5e9100f47f40bc48bb73), [`112aa12`](https://github.com/LTplus-AG/ifc-lite/commit/112aa12e48555b55c2a87f6ffd7a3569634ff7bb), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`e09e13c`](https://github.com/LTplus-AG/ifc-lite/commit/e09e13cc410ed58fcf11538dc2c42e5ec1b0f552), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`b90f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/b90f3d3448760e41691335a10a5c21aab4c3688a), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1e519b7`](https://github.com/LTplus-AG/ifc-lite/commit/1e519b73eb04006549e034437aab601a177d3be4), [`e1d7173`](https://github.com/LTplus-AG/ifc-lite/commit/e1d71734ab2f5475c0ce0406df3c90fecd466803), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/export@12.0.0
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/encoding@2.6.1

## 10.0.1

### Patch Changes

- [#15448](https://github.com/LTplus-AG/ifc-lite/pull/15448) [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39) Thanks [@louistrue](https://github.com/louistrue)! - Copy shared placement records before moving or rotating an element.
  
  Real IFC files frequently share a single `(0, 0, 0)` `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` across many elements and spatial containers, and duplicating an element also shares `IfcDirection` records between the original and the copy. Moving or rotating one such element previously mutated the shared record in place, silently shifting or turning unrelated elements (and sometimes the site, building, and storeys) in exported IFC files while the live 3D view only moved the selected element.
  
  Files exported by earlier versions after moving, repositioning, or rotating elements with shared placement records may contain wrongly moved or turned elements. Comparing exported element placements against the original file (or checking whether `IfcSite`, `IfcBuilding`, or `IfcBuildingStorey` moved from their original coordinates) reveals affected exports.
  
  `translateProduct`, `setProductPosition`, `rotateProductYaw`, `resizeRectangleWall`, and the viewer's move, position, rotate, attached-target, and generated-room placement actions now clone any shared `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` first in one undoable batch so only the edited element (and its unambiguously owned openings, fillings, and non-spatial parts) moves or rotates.

- [#15386](https://github.com/LTplus-AG/ifc-lite/pull/15386) [`614de15`](https://github.com/LTplus-AG/ifc-lite/commit/614de15fef6580f1504ecaf301e6be14433326ef) Thanks [@louistrue](https://github.com/louistrue)! - Refresh model trees and spatial membership faster when many elements have unsaved property edits.

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.

- [#15435](https://github.com/LTplus-AG/ifc-lite/pull/15435) [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8) Thanks [@louistrue](https://github.com/louistrue)! - Enter edit mode faster with a selected element. Looking up a wall join or hosted opening now reads only the relevant STEP relationships. Reverse reference readers accept an optional source class.
- Updated dependencies [[`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6ef634e`](https://github.com/LTplus-AG/ifc-lite/commit/6ef634eae6d44c1caa7d9b2e8cef741e9223cad1), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`5680b61`](https://github.com/LTplus-AG/ifc-lite/commit/5680b61237effa2792d59e8c5a05fa7e665b3f02), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07), [`084ad84`](https://github.com/LTplus-AG/ifc-lite/commit/084ad844fcf94142d7bd1db7fb1278f5df629553)]:
  - @ifc-lite/ifcx@6.2.1
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/export@11.1.0
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/geometry@12.1.1

## 10.0.0

### Major Changes

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Leave nothing of a refused set behind, and refuse whole numbers a STEP file cannot hold.
  
  - A property or quantity set without a name, or for which no valid GlobalId can be made, no longer leaves its values in the file. A missing name now gives an error that says so.
  - An IFC4X3 cost count, and an `IfcInteger` or IFC4X3 `IfcCountMeasure` cost value, from 1e21 on now gives an error. It was written as `1e+21`, which is not a valid number in a STEP file.
    **Breaking:** `addIfcCostValue`, `addIfcMeasureWithUnit`, `addIfcPhysicalQuantity`, `addCostValueToStore` and `addCostQuantityToStore` throw for such a value. If you need one that large, write a cost value or a measure as `IfcReal` and an IFC4X3 quantity as `IfcQuantityNumber`; both take it. All smaller values work as before.
  - Changing a wall's height calculates the right net area and volume when its quantity set was deleted and written again. The new values were read in the unit of the deleted set.
  - Splitting an element reads its quantities from the file fewer times.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - Adding or copying an element is now refused when the file declares a length unit that cannot be read. When you add an element, the message names the length unit. When you copy one, the message says that the element has no placement to copy from. Until now the lengths were written as if the file were in metres. A file that declares no length unit is still in metres.
  
  **Breaking for `@ifc-lite/create`:** functions that need the length unit of an opened model now throw for such a file, for example `resolveSpatialAnchor` and `resolveDuplicateSource`. The result of `resolveAuthoringAnchor` throws when its `lengthUnitScale` is read. If your code opens files from others, catch the error and show its message. To edit such a file, correct its length unit first and open it again.
  
  In `@ifc-lite/sdk`, the `bim.store` methods that add or copy an element now refuse such a file in the same way, with the same messages.

### Minor Changes

- [#15270](https://github.com/LTplus-AG/ifc-lite/pull/15270) [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066) Thanks [@louistrue](https://github.com/louistrue)! - Add AGS 4 ground investigation to IFC4X3 conversion (`parseAgs4`, `ags4ToIfc`, `IfcCreator.geotechnical()`, `bim.create.fromAgs4` / `bim.create.parseAgs4`, and `ifc-lite convert <file.ags>`). Reads AGS 4 boreholes (`LOCA`/`HDIA`), geological layers (`GEOL`), samples (`SAMP`), in-situ and lab tests (`ISPT`, `LNMC`, `LLPL`, `LDEN`, `TRIG`, `TRIT`, `GCHM`, `SCPT`, `IVAN`), water levels (`WSTG`, `WSTD`, `MONG`, `MOND`), and `UNIT`/`TYPE`/`ABBR` rows; writes IFC4X3 `IfcBorehole` and `IfcGeotechnicalStratum` entities with geometry, materials, property sets, base quantities, `IfcProjectedCRS` + `IfcMapConversion` georeferencing, spatial/aggregation links, explicit input limits, and complete unused-group reporting.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - A space inside another space now has a storey as soon as the file is opened ([#14643](https://github.com/LTplus-AG/ifc-lite/issues/14643)).
  
  `spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting.
  
  `effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey of the file that is not connected to the project never counts. `effectiveStoreyId` returns `undefined` for the elements on such a storey. A storey created in the session counts while it or the new building above it has no parent yet, also when its building was deleted in the session. For this, `EffectiveSpatialContext` has a new optional function `isCreated`. A caller that builds its own context and leaves it out gets no storey for a new storey until the storey is connected to the project.
  
  `resolveDuplicateSource` follows the same rule. A storey of the file that is not connected to the project counts once a relationship added in the session connects it.
  
  The server parses a file again the next time a client uploads it, so that its rooms get their storeys. A model opened only by its hash answers `404` until you upload the original file again.

- [#15249](https://github.com/LTplus-AG/ifc-lite/pull/15249) [`335167a`](https://github.com/LTplus-AG/ifc-lite/commit/335167a3690fbf47868981fa30bd9fdc58f7a660) Thanks [@louistrue](https://github.com/louistrue)! - A new room gets its areas and its volume in the project's own units ([#14947](https://github.com/LTplus-AG/ifc-lite/issues/14947)). They were written in m² and m³, so in a file that measures in square feet a room of 12 m² was saved as 12 ft² instead of 129.17 ft². When the file names an area unit that cannot be read, the room goes without areas, and without its volume when the volume unit cannot be read, because their unit would be unknown. This also holds for the new rooms of a split. `SpatialAnchor` has a new optional `readMeasureUnitScale` for this.
  
  `previewTypeLayerImpact` returns the net floor area of a room in m², as documented, or `null` when its unit cannot be read. Before, it returned the number in the unit of the file.
  
  The script template that checks spaces no longer prints m², m³ and m over its room schedule. The values are in the units of the file, and the report now says so. The hints for the planned areas in the property editor no longer say m² either.

### Patch Changes

- [#15140](https://github.com/LTplus-AG/ifc-lite/pull/15140) [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a) Thanks [@louistrue](https://github.com/louistrue)! - Deleting only the relationship between an opening and its wall now also deletes the opening, as the Rust writer does.
  
  IFC requires each opening, projection and surface feature to belong to an element, so the file was not valid with the relationship alone gone. The feature now goes with its last `IfcRelVoidsElement`, `IfcRelProjectsElement` or `IfcRelAdheresToElement`, and stays while another element still has it. A door or window in the opening stays where it is. One undo brings everything back, and the viewer takes the feature out of the 3D view and the tree ([#14854](https://github.com/LTplus-AG/ifc-lite/issues/14854)).
  
  Deleting an element that has thousands of such features, such as the markings of a road, no longer takes time that grows with the square of their number. A malformed relationship that names another element, such as a wall, as the opening no longer deletes that element.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an element now also deletes the projections and surface features attached to it.
  
  An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).
  
  `@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - `reserveExpressIds(store, highest)` keeps ids up to `highest` out of those given to new entities, for a store whose earlier versions used ids it no longer has. `configureExpressIdAllocator` takes a third argument, `limit`, whose `mayGive` says whether an id is the model's to give and whose `onDraftRefused` reports an edit refused in a draft. `runAtomic` and `prepareAtomic` take a second argument, `'edit'` or `'trial'`, which says whether a draft is a real edit: a trial, such as a preview, is refused the same and reports nothing (the default of `prepareAtomic`). With such a limit, creating an entity past the last one throws the new `ExpressIdsExhaustedError` and changes nothing.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an ordinary property set by name no longer hides a predefined set of the same name, such as `IfcDoorLiningProperties`.
  
  Copying or splitting an element no longer fails when it has a predefined set and an ordinary set of the same name, and the last property of the ordinary set was deleted.
  
  `deletePropertySet(entityId, name, { besidePredefined: true })` deletes the ordinary sets of a name that a predefined set also has. Without the option, such a deletion is still refused.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - Relations naming several property sets: carrying an element's sets over to its copy a second time no longer adds a second relation for a quantity set the copy already has, and a relation the STEP export adds never takes the GlobalId of another record in the file, whatever its class, also when that GlobalId was edited in the session.

- [#15200](https://github.com/LTplus-AG/ifc-lite/pull/15200) [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab) Thanks [@louistrue](https://github.com/louistrue)! - **Deleting a room now keeps what is in it.** Furniture, other elements and rooms inside the deleted room move to the space around it, or to the storey, and one undo puts everything back. Before, they stayed in the saved file without a storey. Merging a room into another had the same fault: rooms inside the merged room now move the same way, and its elements move to the room that takes over its area. An element that already has another place, such as an assembly, keeps only that one.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joins a shared room now sees the quantities of a file in the file's own units, for example 3000 mm, and no longer as 3000 m. This holds for each model in the room, also in feet and inches. A file without a unit assignment is read in metres, as its owner sees it. If the assignment is broken, its units count as unknown. A kind of unit the file does not define, a file whose projects use different units, and a room shared by an older version show the number without a unit, unless the room still holds the file and its units can be read from it. Even then, a kind of quantity of which some have a unit of their own is shown without a unit in a room shared by an older version. In a list with other models, a number whose unit is not known has a question mark and is not added up. The measuring tool leaves such quantities out of its totals too, and both say so.
  
  A quantity with a unit of its own is converted into the unit of the file when the file is shared: 3 m arrive as 3000 in a millimetre file, and no longer as 3. If it cannot be converted, it is shown in its own unit, or without a unit if that is not known, and an export by someone who joined keeps it as the file has it if nobody changed it. In a room shared by an older version, an edit of such a quantity is converted when it is exported, or left out with a warning when its unit cannot be read.
  
  If the project's unit assignment is removed or replaced in this session, the units count as unknown and are no longer those of the file as it was opened.
  
  `ModelSlotRecord` has a new optional field `units`, where `null` marks a unit that the file declares but that cannot be read. New in the parser: `declareProjectUnits`, `declaredProjectUnits`, `measureUnitTypes`, `ProjectUnits.unitForType` and `ProjectUnits.isUnreadable`. In `@ifc-lite/create`, nothing is written in SI any more where a shared file declares a unit that cannot be read, and no new element at all where none of its units is known.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - Lengths written to a model that was joined through a shared room are now in the unit of the shared file: 3 m is 3000 in a millimetre file, and no longer 3. If the file's length unit is not known or cannot be read, nothing that needs it is written, and the message says why.

- [#15200](https://github.com/LTplus-AG/ifc-lite/pull/15200) [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab) Thanks [@louistrue](https://github.com/louistrue)! - **Merging a room into another now keeps what the merged room belonged to.** The remaining room takes its place in zones and other groups, for the systems that serve it, and with the elements and finishes that refer to it. Nothing is listed twice if the remaining room was already there.
  
  Its space boundaries move to the remaining room, and their surfaces stay in the same place. A surface of a kind that cannot be moved is left out, and the boundary itself stays. Boundaries between the two rooms are removed.

- [#15200](https://github.com/LTplus-AG/ifc-lite/pull/15200) [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab) Thanks [@louistrue](https://github.com/louistrue)! - Splitting or merging rooms, or giving a room a new boundary, now updates `GrossPlannedArea` and `NetPlannedArea` in `Pset_SpaceCommon` together with the measured areas. This happens only if the planned area was equal to the measured one before; a planned area with another value stays, without a message. A new room from a split gets its own areas as planned areas. In a session without a property reader, the planned areas keep their old values.
  
  An imported room's `NetVolume` follows its net area in the same way, so it is never larger than the gross volume.
  
  Splitting a room with the split tool now also updates the measured areas, perimeters and volume of the original room. Before, they kept the values of the whole room. The split tool measures the drawn outline: for a room drawn at the inner faces of its walls, the gross area and volume no longer include the share of the walls.
  
  These areas and volumes are now written in the project's own units, for example square feet, also when rooms change through the room layout. A planned area that has its own unit in the file keeps that unit. If the file's area or volume unit cannot be read, the original room keeps its old values for it, and the new room gets none. In a model opened from a shared room, the units it was shared with are used. If it was shared without any units, splitting or merging rooms, or giving a room a new boundary, is refused with a message and changes nothing. The same happens if the length unit cannot be read.

- [#15322](https://github.com/LTplus-AG/ifc-lite/pull/15322) [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a) Thanks [@louistrue](https://github.com/louistrue)! - A property or quantity set `Q:X` with the member `A` and a set `Q` with the member `X:A` no longer share one value ([#14841](https://github.com/LTplus-AG/ifc-lite/issues/14841)). Before, an edit, an undo or a deletion of one could change or remove the other, and `Q` could list a quantity of `Q:X`. This holds for every character in a name. Renames that were refused with "the paths share a storage key" now work.
  
  Records in `setOverlay` keep their format and get the mark `ownRows: true`: all their rows belong to the set they name. Saved sessions and journals of earlier versions still open, and their journal decides which set each stored row belongs to. Earlier versions can show, change or lose values of two such sets in a session or journal saved by this version, sometimes without a message. Open such work with this version or a later one.
  
  An imported deletion of a quantity that the view does not show yet is undone with the rows of that view.
  
  A copied element also keeps the data type of a property when a deleted property of another set has the same joined name.
  
  The properties panel marks only the edited one as edited, and the bSDD card offers a member that only the other set has.

- [#15175](https://github.com/LTplus-AG/ifc-lite/pull/15175) [`3b0854a`](https://github.com/LTplus-AG/ifc-lite/commit/3b0854aab0df4ef5e4962c0d5dea984428ec72ab) Thanks [@louistrue](https://github.com/louistrue)! - A storey added in a shared room now stays under its building for every participant, for late joiners, and in downloaded STEP and IFCX files, and undo/redo removes or restores it consistently ([#15103](https://github.com/LTplus-AG/ifc-lite/issues/15103)). Existing relationship records edited by an overlay delta are materialized with bounded, schema-aware reference normalization, `runMirrorEntityCreate` emits canonical IFC class names via `normalizeIfcTypeName`, STEP `{ real }` wrappers on `IfcBuildingStorey.Elevation` normalize to JSON numbers at the typed STEP-to-room boundary without altering custom IFCX attributes, unpublishable room edits surface a notice instead of dropping silently, and `duplicateInStore` refuses spatial structure sources so it cannot emit an orphan storey.

- [#15200](https://github.com/LTplus-AG/ifc-lite/pull/15200) [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab) Thanks [@louistrue](https://github.com/louistrue)! - A new piece from a split takes its name from the element as it will be saved, also when the name or GlobalId was edited in the session or written as literal text. It never takes a GlobalId that the session gave another record.

- [#15200](https://github.com/LTplus-AG/ifc-lite/pull/15200) [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab) Thanks [@louistrue](https://github.com/louistrue)! - **A piece split off from a room or element now stays in the groups of the original.** It joins the same zones, spatial zones, systems and other groups, and the systems that serve a room also serve its new pieces. Before, only the piece that kept the original's identity was in them.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - `syncRoomLayoutInStore` gives every part of a room its own room when one layout change cuts it into three or more. Before, only one new room was created and the other parts belonged to no room. The original room keeps the largest part, and each new room gets its own GlobalId, the metadata and its measured areas. A change that splits one room and merges another into one of the parts no longer leaves the merged room behind with its old outline.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - Splitting a room no longer lists the new room in two `IfcRelAggregates`, which made the saved file invalid. The new room is now part of exactly one parent, the same as the original: its storey, or the space that groups the original on that storey. A parent the original was given in the session counts, also when `RelatingObject` was edited by name. If the same layout change merges that space away, the new room is part of the storey. This holds for room layout edits and for the split tool.

- [#15146](https://github.com/LTplus-AG/ifc-lite/pull/15146) [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking change for quantity replay ([#15116](https://github.com/LTplus-AG/ifc-lite/issues/15116)).** When a target lacks `setQuantityInFileUnit`, `replayQuantityMutation` now throws before writing a quantity if its unit symbol would change the recorded size. For example, a file may define `ft` as 0.3 m while a write-only target interprets it as 0.3048 m. Existing callers can encounter this after recording a new edit.
  
  If you wrap a `MutablePropertyView`, forward `setQuantityInFileUnit` to the same view. Otherwise, handle the exception and report the refused edit. Retrying with the bare symbol can change the measurement.
  
  **Other fixes**
  
  - A copy of a quantity no longer takes another unit of the same name when its own unit was deleted. It is saved without a unit, and the export warns.
  - Resetting the unit of a renamed property no longer shows that of a predefined set with the name of its source.
  - After `restoreSetOverlay`, edits of single members that the snapshot does not have are marked `undone`, so an exported journal leaves them out.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. The same goes for an area or volume unit that the file leaves out next to a length unit that cannot be read. A list gives such numbers without a unit. Where its column has a known unit, or a quantity has an unreadable unit of its own, the list shows the number as `3000 ?` and leaves it out of sums, with a notice. A rule with a bound in SI on such a value, and a list condition on a number shown as `3000 ?`, stop with a message that names the value instead of passing or failing on the bare number. A list condition on a number in the project's unit still compares the numbers as the file has them. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. A property that was copied with an element keeps the size of its unit in such rules. The parser adds `fileUnitByName`, `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.

- [#15178](https://github.com/LTplus-AG/ifc-lite/pull/15178) [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a) Thanks [@louistrue](https://github.com/louistrue)! - Split internal leaf modules (`ifc-input-error`, `table-data-store-accessors`, `filter-group-rule-shape`) and direct barrel re-exports, and read `IfcBuildingStorey.Elevation` directly from its schema-invariant slot 9 so browser bundlers tree-shake generated IFC schema tables and optional evaluation engines out of viewer cold boot without changing public APIs.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`0847da9`](https://github.com/LTplus-AG/ifc-lite/commit/0847da9ac2c863aea6dc478c1e1a784b986daab7), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`d6a0144`](https://github.com/LTplus-AG/ifc-lite/commit/d6a01442799d73da299dafa02b6319a0c0690f11), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7), [`3203f2c`](https://github.com/LTplus-AG/ifc-lite/commit/3203f2c14a696aba24b4a766f2cd384c53b336d7), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`43dd4c7`](https://github.com/LTplus-AG/ifc-lite/commit/43dd4c70c4b735f1d8003a3031737a51a24acc29), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba91ba6`](https://github.com/LTplus-AG/ifc-lite/commit/ba91ba6033565a2fe85ba10b574324039de414b8), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`f0526e8`](https://github.com/LTplus-AG/ifc-lite/commit/f0526e86d4d225a5b19d576fae776b4fec234c8f), [`2c264ea`](https://github.com/LTplus-AG/ifc-lite/commit/2c264ea4ebc57f12c15b1fc6516b239c5767a10e), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f088688`](https://github.com/LTplus-AG/ifc-lite/commit/f088688ca67967c17b632277ecb579c844c01c42), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`442f74c`](https://github.com/LTplus-AG/ifc-lite/commit/442f74cf0671a6285ba8a90ca183f2cf5382f350), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`f661f4c`](https://github.com/LTplus-AG/ifc-lite/commit/f661f4c856a08bdde513de960e1bd40855b639c5), [`0f48367`](https://github.com/LTplus-AG/ifc-lite/commit/0f48367f2333bb0c291ef5da864375619fb00847), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/export@11.0.0
  - @ifc-lite/geometry@12.1.0
  - @ifc-lite/ifcx@6.2.0

## 9.0.0

### Major Changes

- [#14885](https://github.com/LTplus-AG/ifc-lite/pull/14885) [`c3cd210`](https://github.com/LTplus-AG/ifc-lite/commit/c3cd210a18dff47eeaac6f8780b0cbaa08e19000) Thanks [@louistrue](https://github.com/louistrue)! - Write a quantity count with a fraction as the IFC version allows, when creating IFC files.
  
  `addIfcElementQuantity` no longer rounds an `IfcQuantityCount`. IFC2X3 and IFC4 allow a fraction, so `2.5` is now written as `2.5` instead of `3`. This also applies to `ifc-lite create --qset`, which writes IFC4.
  
  Breaking are these refusals, which now throw:
  
  - A count with a fraction in IFC4X3, which allows whole numbers only: `2.5` was written as `3`.
  - A `Kind` that is not a quantity class of the IFC version. Such text was written into the file as it was. Upper and lower case and outer blanks do not matter.

- [#14780](https://github.com/LTplus-AG/ifc-lite/pull/14780) [`0709363`](https://github.com/LTplus-AG/ifc-lite/commit/0709363622ed58c60469de554cf2586c5e3680eb) Thanks [@louistrue](https://github.com/louistrue)! - Write text under a numeric property type as a number when creating IFC files.
  
  `addIfcPropertySet` and `ifc-lite create --pset` wrote the text `"12.5"` declared as `IfcReal` as `IFCREAL('12.5')`, which is not valid IFC. It is now `IFCREAL(12.5)`, blank text is written as no value (`$`), and any other text, a fraction such as `"2.5"` under `IfcInteger` included, is refused with an error that names the property and its type. A whole number given as text keeps every digit under an integer type, and also under `IfcCountMeasure` and `IfcNumericMeasure`. A refused value leaves nothing of its property set in the file. A number under another integer type than `IfcInteger`, for example `IfcPositiveInteger`, is now written without a decimal point. Very small property values, given as text or as a number, are no longer written as zero: `1e-11` was written as `IFCREAL(0.0)` and is now `IFCREAL(1.E-11)`.
  
  Breaking is the refusal: under a numeric type, text that is no number now throws. Under an integer type, so do text with a fraction, NaN (real types refused it already), and numbers or text with an exponent from 1e21; a whole number written out in plain digits may be longer. `ifc-lite create --pset` then ends with exit code 1 and writes no file.

- [#14836](https://github.com/LTplus-AG/ifc-lite/pull/14836) [`b83225c`](https://github.com/LTplus-AG/ifc-lite/commit/b83225c82750bd37ad829754ae5c6ccdeefecd6d) Thanks [@louistrue](https://github.com/louistrue)! - Write element quantities whole or not at all, and refuse numbers that cannot be written as declared, when creating IFC files.
  
  A quantity that `addIfcElementQuantity` refuses no longer leaves the quantities before it in the file. Small lengths, areas, volumes, weights and times (below 0.000001) keep their value: `1e-11` was written as `0.0` and is now `1.E-11`.
  
  Breaking are these refusals, which now throw:
  
  - A quantity count that is not a finite number, like the other quantities. `NaN` was written as `NaN`, which is not valid IFC, `null` was written as `0`, and a count given as text (`"5"`) was accepted.
  - A quantity count from 1e21, which cannot be written as a whole number here.
  - A number with a fraction under an integer type in a property set: `2.5` as `IfcInteger` was written as `IFCINTEGER(3)`. A whole number such as `2.0` is still written, and `IfcCountMeasure` and `IfcNumericMeasure` keep their fraction.
  
  `ifc-lite create` with such a value in `--qset` or `--pset` then ends with exit code 1 and writes no file.

### Patch Changes

- [#14713](https://github.com/LTplus-AG/ifc-lite/pull/14713) [`c60805f`](https://github.com/LTplus-AG/ifc-lite/commit/c60805f608389bcb040bac2029cb7afd0cc7fd6e) Thanks [@louistrue](https://github.com/louistrue)! - Copying or splitting an element no longer fails when a set was detached by its GlobalId and another set with the same name has taken over that GlobalId since.

- [#14686](https://github.com/LTplus-AG/ifc-lite/pull/14686) [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff) Thanks [@louistrue](https://github.com/louistrue)! - Replaying an exported journal with `importMutations` now restores what a whole-set edit (`createPropertySet`, `deletePropertySet`, `createQuantitySet`) recorded in `setOverlay`, so a copied element gets its adjusted values and its deleted members stay deleted. An edited set copied beside a predefined set of the same name no longer makes the whole import fail, nor does a recorded detach that names a predefined set. An element that was deleted and restored is no longer deleted by the replay. Journals from earlier versions still import. A copy keeps a predefined set that a replayed detach names, since such a detach never applies.
  
  Replaying, undoing or redoing a whole-set edit of a quantity set no longer changes the edits of a set whose name starts with the same text and a colon, such as `Q:Extra` beside `Q`. Where both can mean the same row, as with `Extra:A` of `Q` and `A` of `Q:Extra`, and in sessions saved by earlier versions, undo and redo work as before. One exception: a value that was written for one of the two sets and then removed under the name of the other can stay removed.
  
  Where a set, or a member that the record names, has a colon in its name, another set could mean the same row. Unless the record marks the row as another set's, a replay then writes only the plain values of the record, as before, for property and quantity sets: a copied element with such a set does not get its adjusted values or deletions back.
  
  An edit that was imported and exported again still replays only what the first session changed: `setOverlay.recorded` keeps its first recorded state. A record whose stored state cannot be used, for example because of a malformed row, is replayed from its own properties or quantities. Undoing the deletion of a whole set still leaves that deletion in the exported journal, as before.

- [#14693](https://github.com/LTplus-AG/ifc-lite/pull/14693) [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b) Thanks [@louistrue](https://github.com/louistrue)! - A copied, mirrored or split element or room that shares several property sets through one `IfcRelDefinesByProperties` now saves them as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` in IFC4 and IFC4X3. Before, STEP export wrote the bare list `(#a,#b)`, which the schema does not allow and strict readers reject. This holds for every such relation created or edited in a session, whichever form the opened file used.
  
  STEP export to IFC2X3, which has no such list, now writes one relation per set. Before, converting an IFC4 file dropped the sets of a typed list and left a bare one in place.
  
  A rewritten relation that repeats a set now names it once, and one that comes down to a single set names it as a plain reference.
  
  Saving an opened file again and `serializeSubset` now keep its `IfcRelDefinesByProperties` in the order the file has them. Both sorted them by number before, so a relation that an earlier save split could change places with a later one, and the next edit by name would reach the wrong one of two sets with the same name.
- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f), [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/geometry@12.0.1
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0
  - @ifc-lite/export@10.0.1

## 8.0.0

### Major Changes

- [#13610](https://github.com/LTplus-AG/ifc-lite/pull/13610) [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that holds more than 256 attributes, or more than 16,777,216 values counting every list member, is refused with an error that names it and the limit. The Rust decoder and the TypeScript readers refuse at the same width, and the Rust decoder counts the record with its other refused records. No IFC entity has more than 27 attributes, and one face set may still hold about 4 million triangles. `@ifc-lite/encoding` exports the check as `stepRecordWidthRefusal`.
  
  Breaking for a record over either limit: copying it in `@ifc-lite/create` and `readStepRecord` in `@ifc-lite/validate` now throw, and so does `planSectionExport` in `@ifc-lite/wasm` for a file that holds one.

### Minor Changes

- [#14551](https://github.com/LTplus-AG/ifc-lite/pull/14551) [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2) Thanks [@louistrue](https://github.com/louistrue)! - Export IFCX files with ifcx-param data as IFC4 and IFC4.3.
  
  `exportParametricIfcx` in `@ifc-lite/create` writes product types, occurrences, stored geometry, placements and the spatial structure, with the same GlobalIds in every export, and reports everything it leaves out. Properties, catalogue entries, ports, materials and classifications are not written yet, and are reported. `readExportScene` in `@ifc-lite/ifcx` reads the content for it. The IFCX reader now also recognises a type node of a `StandardCase` class, such as `IfcWallStandardCase`, and no longer draws it as an element. That is a node which another one inherits as its type, or which has `ifcxparam::row` or `ifcxparam::catalog` and no type of its own.

### Patch Changes

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A copied shape or quantity record keeps typed integers beyond 2^53 exactly. `IFCINTEGER(1234567890123456789)` was written back as `IFCINTEGER(1234567890123456800)`. A `{ typed }` attribute value can now carry such an integer as text, and its digits are written unchanged.

- [#14617](https://github.com/LTplus-AG/ifc-lite/pull/14617) [`39fd8b6`](https://github.com/LTplus-AG/ifc-lite/commit/39fd8b6056d4401af986fd943695449981954130) Thanks [@louistrue](https://github.com/louistrue)! - Copying an element keeps every property and quantity set that remains after one of several same-named sets was detached by its GlobalId, and a split piece gets the first one that remains. Previously the new element lost every set of that name.

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A duplicated or mirrored element keeps the property edits of its source. When the property set was saved in the file, a changed, added, renamed or deleted property came back on the copy with the value from the file. A property or quantity set deleted from the source no longer shows on its duplicate in the viewer either.
  
  An element can have an ordinary property set with the same name as one of its read-only predefined sets, such as a door lining. The ordinary set is copied with its edits too, and the predefined one stays as it is. `MutablePropertyView.createPropertySet` takes an optional last argument `besidePredefined` for this; without it, such a name is refused as before.

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - Splitting or copying an element whose property set was edited in the session keeps the integers beyond 2^53 in that set. An untouched `IFCINTEGER(1234567890123456789)` was written to the new element as `IFCINTEGER(1234567890123456800)`. An integer property value set as text, such as `'1234567890123456789'`, is now written with exactly those digits.

- [#14620](https://github.com/LTplus-AG/ifc-lite/pull/14620) [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f) Thanks [@louistrue](https://github.com/louistrue)! - Keep every property set when one `IfcRelDefinesByProperties` names several ([#14583](https://github.com/LTplus-AG/ifc-lite/issues/14583)).
  
  In an IFC4 file one relation can attach several sets at once, as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or a bare list. STEP export in `@ifc-lite/export` did not index such relations. An edited set was written beside its old version, a deleted property or set stayed in the file, and an element that shared the relation could lose a set and be left with a reference to a record that was never written.
  
  The export now reads every set of a relation, in both spellings. When an element leaves only some of the sets, it gets a relation of its own for the ones it keeps. All other elements stay on the original relation, with every set in its place. Deleting a set, or hiding elements in a visible-only export, also no longer leaves a typed list naming a record that is not in the file.
  
  Splitting a wall, slab, column, beam or room in `@ifc-lite/create` no longer gives the new piece a set that was deleted on the source, or a second set of a name it already has, when the relation names several sets.

- [#14544](https://github.com/LTplus-AG/ifc-lite/pull/14544) [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4) Thanks [@louistrue](https://github.com/louistrue)! - Read an entity reference written in an edit the way the saved file does. A type, element or placement set as `' [#20](https://github.com/LTplus-AG/ifc-lite/issues/20) '` or `'#020'` was exported as a valid reference, but the open session did not find the entity until the file was reopened.

- [#14527](https://github.com/LTplus-AG/ifc-lite/pull/14527) [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820) Thanks [@louistrue](https://github.com/louistrue)! - Keep an element's type in an edit view when the file writes the type of its `IfcRelDefinesByType` row as a one-item list, such as `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`. The type's properties and quantities now match a read without a view. Assigning another type moves the element out of such a row, a copied element keeps its type, and a mirrored door gets a mirrored type. Mirroring a door also saves its new type and relationship with entity references instead of plain numbers, so the door keeps a type in every file. Assigning a classification extends a row that lists it this way, and an export after a retype removes the assignments that no longer fit.
  
  The parser exports `relatingValue`, which returns the reference inside such a list.
- Updated dependencies [[`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/export@10.0.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/geometry@12.0.0
  - @ifc-lite/encoding@2.6.0

## 7.0.0

### Major Changes

- [#14477](https://github.com/LTplus-AG/ifc-lite/pull/14477) [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29) Thanks [@louistrue](https://github.com/louistrue)! - An edit can no longer give a room in a space plate more than 16,384 corners ([#14200](https://github.com/LTplus-AG/ifc-lite/issues/14200)). A call that would do so now throws an error whose `name` is `TooManyVertices`, and the plate stays as it was:
  
  - `@ifc-lite/wasm`: `SpacePlateHandle.addFace`, `splitEdge`, `mergeFaces` and `removeEdge`.
  - `@ifc-lite/create`: `applyLayoutOp`, for `split` and `remove`. `storeyFootprintFaceInStore`, when the storey's rooms, merged into one outline, have more corners than that; leftover inner walls count too.
  - `@ifc-lite/sdk`: `roomCommand`, for `footprint` and `edit`, now rejects in the same cases.
  
  These calls used to return for such a room, so handle the error: check `error.name === 'TooManyVertices'`, keep the plate, and tell the user to simplify the outline or to keep the wall between the two rooms. A room with up to 16,384 corners stays valid, but a `split` adds a corner for each end that lies on a wall between two corners. A room with 16,383 or 16,384 corners can therefore not be cut from one such point to another.
  
  In Rust, `SpacePlate::add_face`, `split_edge`, `merge_faces` and `remove_edge` return the new variant `EditError::TooManyVertices`. Add it to any exhaustive `match` on `EditError`.
  
  The viewer names the reason in the user's language when it refuses a layout edit or a footprint because of this limit.

### Patch Changes

- [#14117](https://github.com/LTplus-AG/ifc-lite/pull/14117) [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031) Thanks [@louistrue](https://github.com/louistrue)! - Read `IfcGridAxis` curves written as `IfcIndexedPolyCurve`, the form Revit's IFC4 export uses. `parseGridAxes`, `parseGridLines`, `parseSymbolicRepresentations` and `extractGridAxesForStorey` previously skipped these axes, so such a model showed no grid.

- [#14420](https://github.com/LTplus-AG/ifc-lite/pull/14420) [`d125b19`](https://github.com/LTplus-AG/ifc-lite/commit/d125b1962eded60b0eb22f99de809d6a57c61ee0) Thanks [@louistrue](https://github.com/louistrue)! - Separate placement reference parsing from editing so the viewer can read placements without loading the attachment editing code at startup.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`e4d7904`](https://github.com/LTplus-AG/ifc-lite/commit/e4d790488a9511dcc218608f64c2a40963a8a1f9), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`099359d`](https://github.com/LTplus-AG/ifc-lite/commit/099359d4f316d93b56b61a7a5b45de5a141d4dd7), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/export@9.0.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/data@7.4.0
  - @ifc-lite/mutations@5.2.0

## 6.4.2

### Patch Changes

- [#13981](https://github.com/LTplus-AG/ifc-lite/pull/13981) [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1) Thanks [@louistrue](https://github.com/louistrue)! - Split `@ifc-lite/create` geometry and element type definitions and extract the `@ifc-lite/data` upstream properties parser from `generate-ifc-schema.ts` into bounded sibling modules under 400 lines.
- Updated dependencies [[`2d56233`](https://github.com/LTplus-AG/ifc-lite/commit/2d5623321da7b4437befe49852b1bf760f8244e8), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40)]:
  - @ifc-lite/export@8.0.2
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0

## 6.4.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`0804524`](https://github.com/LTplus-AG/ifc-lite/commit/0804524a72ff76be829c9be1c32aeb86b8f4b369), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40), [`68fef86`](https://github.com/LTplus-AG/ifc-lite/commit/68fef86f208f46b5391bbff38e84986e78e23d14), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/export@8.0.1
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/mutations@5.1.0

## 6.4.0

### Minor Changes

- [#13360](https://github.com/LTplus-AG/ifc-lite/pull/13360) [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6) Thanks [@louistrue](https://github.com/louistrue)! - Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `[#9](https://github.com/LTplus-AG/ifc-lite/issues/9)`. The edit survives STEP export and preserves other materials that share the original style. In `@ifc-lite/mutations`, `createEntity` (`StoreEditor.addEntity`) and `setPositionalAttribute` snapshot nested arrays and plain-object markers on write so later caller edits to retained arrays or markers cannot alias stored overlay records or bypass the attribute exposure barrier. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.
  
  `EffectiveSourceRecord` adds an optional `unreadable?: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.

- [#13357](https://github.com/LTplus-AG/ifc-lite/pull/13357) [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f) Thanks [@louistrue](https://github.com/louistrue)! - Add `addRelConnectsElementsToStore`, which writes an `IfcRelConnectsElements` between two existing elements and refuses when the pair is already connected in either direction (including by `IfcRelConnectsPathElements` or `IfcRelConnectsWithRealizingElements`). `@ifc-lite/export` exposes `serializeStepValue`, `StoreEditor.isForStore` checks that a store belongs to an editor, and overlay snapshots now restore literal STEP strings in entity attributes.
  
  `EntityExtractor` accepts STEP comments on either side of `=` in an entity record.

### Patch Changes

- [#13274](https://github.com/LTplus-AG/ifc-lite/pull/13274) [`ac6cded`](https://github.com/LTplus-AG/ifc-lite/commit/ac6cdedb24f4adfe88f5f7afaac56a6ee3eaed43) Thanks [@louistrue](https://github.com/louistrue)! - Extract low-level geometry/profile STEP emitters and profiled structural element emitters from `IfcCreator` into `ifc-creator-geometry.ts` and `ifc-creator-profiles.ts` with no public API change.

- [#13278](https://github.com/LTplus-AG/ifc-lite/pull/13278) [`e35c982`](https://github.com/LTplus-AG/ifc-lite/commit/e35c982b7e6ccee56a78beec848b3cc0a6a26ab5) Thanks [@louistrue](https://github.com/louistrue)! - Extract preamble/material and opening/door/window/ramp/railing STEP emitters from `IfcCreator` into `ifc-creator-preamble.ts` and `ifc-creator-openings.ts` with no public API change.

- [#13279](https://github.com/LTplus-AG/ifc-lite/pull/13279) [`96c7527`](https://github.com/LTplus-AG/ifc-lite/commit/96c7527f7363b4653df8a796ffaf30ef15d5b2a5) Thanks [@louistrue](https://github.com/louistrue)! - Extract secondary/generic element emitters and scheduling relationship emitters from `IfcCreator` into `ifc-creator-elements.ts` and `ifc-creator-scheduling.ts` with no public API change.

- [#13280](https://github.com/LTplus-AG/ifc-lite/pull/13280) [`5a2a460`](https://github.com/LTplus-AG/ifc-lite/commit/5a2a460b48e0880d212c94e27343fe38ebab4230) Thanks [@louistrue](https://github.com/louistrue)! - Extract primary structural element STEP emitters (walls, slabs, columns, beams, stairs, roofs) from `IfcCreator` into `ifc-creator-structural.ts` with no public API change.

- [#13281](https://github.com/LTplus-AG/ifc-lite/pull/13281) [`68de1db`](https://github.com/LTplus-AG/ifc-lite/commit/68de1db6a3ea4dd40cf5e9b06d2a9275eb52749c) Thanks [@louistrue](https://github.com/louistrue)! - Extract `IfcCreatorState` into `ifc-creator-state.ts` and shrink `IfcCreator` to a 215-line delegation facade with no public API change.

- [#13408](https://github.com/LTplus-AG/ifc-lite/pull/13408) [`9fda95c`](https://github.com/LTplus-AG/ifc-lite/commit/9fda95c0c22e4c272ce9d495c6d41638d41a62e1) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Grid extraction and wall-join ordering no longer load `MutablePropertyView` at runtime, so the viewer keeps the mutation runtime out of its startup bundle. Grid extraction now accepts any overlay exposing the named-edit readers, and wall-join lookups without a view still use the bounded source-inverse path. `@ifc-lite/export` adds `sourceReferencers(store)` for that source-only lookup.

- [#12790](https://github.com/LTplus-AG/ifc-lite/pull/12790) [`b4f72e4`](https://github.com/LTplus-AG/ifc-lite/commit/b4f72e4b479e0c8c8da2ebda336f3a12a86c483b) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A grid contained in one storey now also applies to the other storeys of the same building, so `extractGridAxesForStorey` (and the plan pane that draws its axes and bubbles) shows it on every storey plan ([#12775](https://github.com/LTplus-AG/ifc-lite/issues/12775)).

- [#12999](https://github.com/LTplus-AG/ifc-lite/pull/12999) [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in `lazyIndexes` parse option (default false; `WorkerParser` and `parseColumnar`). Without it every load keeps plain `Map`s exactly as before. With it, pre-pass column parses back `byType` with a lazy columnar `LazyByTypeMap`, borrow SharedArrayBuffer pre-pass columns instead of copying them, and `WorkerParser` requests the `columns-by-type-v1` worker transport, whose on-demand relationship maps arrive as CSR-packed `LazyPackedIdListMap`s. A `keys()` + `get(type)` walk over a `LazyByTypeMap` costs O(entities), not types x entities. Also forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.

- [#13613](https://github.com/LTplus-AG/ifc-lite/pull/13613) [`87be167`](https://github.com/LTplus-AG/ifc-lite/commit/87be167b54badc92a0c3cc936ac6f10c8a9a6e6e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `auto-space-detect` geometry and face-walking helpers under the 400-line ceiling.

- [#13566](https://github.com/LTplus-AG/ifc-lite/pull/13566) [`84f3825`](https://github.com/LTplus-AG/ifc-lite/commit/84f3825611681739cb11a851b3ee56541a6e833b) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `in-store/extract-walls.ts` below the 400-line ceiling (`extract-walls-representations.ts` and `extract-walls-footprint.ts`) with zero public API or behavior change.
- Updated dependencies [[`c3a7141`](https://github.com/LTplus-AG/ifc-lite/commit/c3a7141436100f8f65964314bee2727ac4c6c5ad), [`22f29a5`](https://github.com/LTplus-AG/ifc-lite/commit/22f29a5990c5902ce99e149e397603dd41bb0d12), [`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`8934d5c`](https://github.com/LTplus-AG/ifc-lite/commit/8934d5c0cb84518e68749503e4ba9f7f1be9405f), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`3476a41`](https://github.com/LTplus-AG/ifc-lite/commit/3476a414a16f8cd9c801f0b52d61f8e2404db254), [`4d80942`](https://github.com/LTplus-AG/ifc-lite/commit/4d80942c2cd40bb6654bb3ebe172caf6950827e7), [`d9f0893`](https://github.com/LTplus-AG/ifc-lite/commit/d9f089396cfe4429172d852789546bc51b6203d1), [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b), [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`40d6d7a`](https://github.com/LTplus-AG/ifc-lite/commit/40d6d7a9291243f26df6c872a881752ae8890420), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`c0778da`](https://github.com/LTplus-AG/ifc-lite/commit/c0778da4bb37fa54a3f001441a2d7bc3323fb223), [`41d3089`](https://github.com/LTplus-AG/ifc-lite/commit/41d30898e8fb35dbfc0cd88ca89afdf33f3e0afb), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`dead1c5`](https://github.com/LTplus-AG/ifc-lite/commit/dead1c51bec3382da8d0d4a8600645cb8dcfca6b), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`5b2721a`](https://github.com/LTplus-AG/ifc-lite/commit/5b2721a0287ebaff6e58e1c2680eefef8beefc83), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`ebe76c2`](https://github.com/LTplus-AG/ifc-lite/commit/ebe76c291781b8a194642c0c01bcecc9edf13b50), [`33f57c0`](https://github.com/LTplus-AG/ifc-lite/commit/33f57c0f139f4e03473e979ecb78a29652f2ccb5), [`d9e1d84`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1d84bf650e4637d96a87ddb4b11e7f3d88813), [`07a4ae0`](https://github.com/LTplus-AG/ifc-lite/commit/07a4ae010216a8692680e1864097926adabf87dd), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`a2e0f9d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e0f9d1076cda1c6d1f4c19a7e040bee942a051), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`109a856`](https://github.com/LTplus-AG/ifc-lite/commit/109a85609c9d8d04f195f10d735c30e9594ffd3f), [`7406b3f`](https://github.com/LTplus-AG/ifc-lite/commit/7406b3fa6a29cb55f2a7842025690e14b0d33bdb), [`ca1572f`](https://github.com/LTplus-AG/ifc-lite/commit/ca1572ffbfa47a59b67b29e8d7f0385d6fa9639a), [`24135e8`](https://github.com/LTplus-AG/ifc-lite/commit/24135e882b7790c3a27b38027ddfa4cdbf722307)]:
  - @ifc-lite/export@8.0.0
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1

## 6.3.0

### Minor Changes

- [#12528](https://github.com/LTplus-AG/ifc-lite/pull/12528) [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Deleting a wall, door or other product no longer leaves records that only it
  used, each invalid in the exported file. Its shape, its placement, an opening
  that voided it (with that opening's own shape and placement) and a material
  layer set usage that only it was associated with are removed with it. A door
  or window that filled the removed opening stays and only loses its fill
  relationship. Undo of the delete restores every one of those records and redo
  removes them again. `bim.store.removeEntity`, the MCP `entity_delete` tool, the
  CLI and the viewer delete all go through the new `removeProductInStore`.

### Patch Changes

- [#12522](https://github.com/LTplus-AG/ifc-lite/pull/12522) [`676905f`](https://github.com/LTplus-AG/ifc-lite/commit/676905fd9a217a1490781674d21820ac946caca0) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Duplicating or copying an element in an IFC2X3 model now exports a valid file.
  The copy gets its own shape and shape representations instead of sharing the
  source's, and joins the source's existing property relationship instead of
  adding a second one for the same property set, as IFC2X3 allows only one of
  each. IFC4 and later models are unchanged.

- [#12511](https://github.com/LTplus-AG/ifc-lite/pull/12511) [`ca9ba3a`](https://github.com/LTplus-AG/ifc-lite/commit/ca9ba3ad41aeafb7b2e0a94e2de9f8b91d4d5ffc) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Replacing an element's material (`bim.store.assignMaterial`, the inspector's material picker) no longer leaves the old `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage` in the model. A usage is the per-occurrence record, and once its association is replaced nothing points at it, so the export failed `ifcopenshell.validate` ("AssociatedTo: SET [1:?] ... ()"). The usage goes with the association it belonged to; a usage another element still uses, and a shared material or layer set, stay.

- [#12638](https://github.com/LTplus-AG/ifc-lite/pull/12638) [`e6cc118`](https://github.com/LTplus-AG/ifc-lite/commit/e6cc11838c97d853929ff8ef6e2fd445efb03da7) Thanks [@louistrue](https://github.com/louistrue)! - Moving an element to another storey, when its containment relationship also lists other elements, now exports the split-off `IfcRelContainedInSpatialStructure` with its OwnerHistory as an entity reference (`[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)`). It was written as the integer `12`, which IfcOpenShell rejects as not an `IfcOwnerHistory`. Relationships that move whole were not affected.
- Updated dependencies [[`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`0fd9dc4`](https://github.com/LTplus-AG/ifc-lite/commit/0fd9dc43e7be1bc0c9f1cbbf99d105b1e7bef543), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515), [`fa1fd8a`](https://github.com/LTplus-AG/ifc-lite/commit/fa1fd8ab4678ee426fecb15ee6ec151e810cebee)]:
  - @ifc-lite/export@7.1.2
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/mutations@4.2.2

## 6.2.0

### Minor Changes

- [#11617](https://github.com/LTplus-AG/ifc-lite/pull/11617) [`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator.addElement` and `addAxisElement` now write each product with its schema's full attribute list. A generic `IfcSpace` gets `LongName`, `CompositionType`, `PredefinedType` and `ElevationWithFlooring` instead of a 7-attribute record. The STEP keyword is always written upper case. Types the generic writers cannot place in a storey correctly are refused with an error instead of producing invalid relationships. That covers groups (`IfcZone`, `IfcSystem`, `IfcGroup`), which are not products, and spatial elements other than `IfcSpace` (`IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcFacilityPart`, …). Abstract entities, feature elements (`IfcOpeningElement`), types the target schema does not define and `USERDEFINED` without an `ObjectType` are refused too, and every refusal throws before any record is written. The sandbox `bim.create.addElement`/`addAxisElement` pass these refusals through to scripts, and their descriptions say which types the writers accept.

- [#11587](https://github.com/LTplus-AG/ifc-lite/pull/11587) [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785) Thanks [@louistrue](https://github.com/louistrue)! - `HeadlessBackendOptions.guidRandom` (also `openModel(bytes, { backend: { guidRandom } })`) seeds every GlobalId a headless session authors. Fresh sessions with the same model and seed produce the same IFC `DATA` section when edits and exports run in the same order. Each export that generates property sets advances the random source, so repeated exports in one session can produce different GlobalIds for those property sets. `@ifc-lite/create` already took a seeded `SpatialAnchor.guidRandom`, but the SDK never passed one: it now rides on the model resolution (`CostStoreModelResolution.guidRandom`) into every anchor the store backends resolve, into copy, duplicate, array, mirror, split (joins included), trim and extend, retype layer usages, classification, room create and edit, roof, storey add and storey delete, and structural derivation. The seed also reaches the property sets `export.ifc()` writes. The create operations that resolved their own anchor or wrote GlobalIds without one (`addHostedElementInStore`, `addStoreyInStore`, `applyStoreyDelete`, `reassignElementsToStoreyInStore`, `mirrorElementsInStore`, `copyToStoreysInStore`, `addClassificationInStore`, `assignClassificationInStore`, `createRoomsInStore`, `syncRoomLayoutInStore`, `editFootprintRoofInStore`, `trimExtendElementInStore`) take a trailing optional `AuthoringGuidOptions`, `EditTarget` takes `guidRandom` (so edits that re-create wall joins, such as move, resize and wall section, and layer-usage splits on retype are seeded), `resolveWallJoinAnchor` takes it as a third argument, `ElementSplitOptions` takes `guidRandom`, `CopyBatchOptions` takes `guidRandom` beside `duplicate`, so a seeded copy, array or storey copy keeps the source Name and only an explicit `duplicate` renames it, and `GroupStoreContext` takes `guidRandom`. Shared store backends that support structural relationship operations also use the seed for those operations. Omitting `guidRandom` uses the platform CSPRNG when Web Crypto is available and falls back to `Math.random` otherwise.

### Patch Changes

- [#11578](https://github.com/LTplus-AG/ifc-lite/pull/11578) [`342ea0f`](https://github.com/LTplus-AG/ifc-lite/commit/342ea0f7314e6c193a34220e3b31f33fc2943224) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator.addIfcSpace` now aggregates the space under its storey with `IfcRelAggregates` instead of listing it in the storey's `IfcRelContainedInSpatialStructure`, which `IfcRelContainedInSpatialStructure.WR31` and `IfcSpatialStructureElement.WR41` reject (IFC2X3, IFC4 and IFC4X3). This matches what the in-store `addSpaceToStore` already wrote. An `IFCSPACE` made through the generic `addElement` or `addAxisElement` is aggregated the same way.
- Updated dependencies [[`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`85303b7`](https://github.com/LTplus-AG/ifc-lite/commit/85303b7953440b66b43aaa5653aa8dcb0181121a), [`7899ace`](https://github.com/LTplus-AG/ifc-lite/commit/7899ace0390b09956df2c52086d71793d24b1bbe), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`52b0440`](https://github.com/LTplus-AG/ifc-lite/commit/52b0440a96cb8af6b0430456e4770d45e4737c8c), [`99ef479`](https://github.com/LTplus-AG/ifc-lite/commit/99ef479bfd922dd2257357a1b59def1c42c5057c), [`b0e48c5`](https://github.com/LTplus-AG/ifc-lite/commit/b0e48c55aecb80f7680ce78064cb4f01c77635e1), [`88a28fe`](https://github.com/LTplus-AG/ifc-lite/commit/88a28fee98fa5b78f127834e8eda952f70b841a3), [`8465f08`](https://github.com/LTplus-AG/ifc-lite/commit/8465f086e3510e903440dbbf6e17acacbfbacd60), [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`fe3af00`](https://github.com/LTplus-AG/ifc-lite/commit/fe3af00f03370c5e979ab68a7f0e256d46776eae), [`0f03408`](https://github.com/LTplus-AG/ifc-lite/commit/0f0340808f474c498d462889a4d5b8874622638b), [`2d8aea8`](https://github.com/LTplus-AG/ifc-lite/commit/2d8aea843a38cc7c9f6e3aeab7926c3e9f92725d), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092), [`44a4c34`](https://github.com/LTplus-AG/ifc-lite/commit/44a4c34bb16d90c54cfa4d2fb445e3e02abe9d24), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`19390b0`](https://github.com/LTplus-AG/ifc-lite/commit/19390b0bc5754707cf303bfbfbfe467c6933bcb6), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`650d7ab`](https://github.com/LTplus-AG/ifc-lite/commit/650d7abe64d9726670ecbf882332b69f7a02a01f), [`d5f0c37`](https://github.com/LTplus-AG/ifc-lite/commit/d5f0c3780bf12d2f85b6b8c561bd6d35cb73bd0c), [`907fdea`](https://github.com/LTplus-AG/ifc-lite/commit/907fdea1aac6bef209635d7dee2ba0cb8c283dad), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`b87ec15`](https://github.com/LTplus-AG/ifc-lite/commit/b87ec15fc30de65d3802e2f02ef94a4d21f75839), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90), [`b36e49c`](https://github.com/LTplus-AG/ifc-lite/commit/b36e49c3ec69dc6d5fda3be3624fc6e456eb0909), [`a3c9e30`](https://github.com/LTplus-AG/ifc-lite/commit/a3c9e30b544db1fb3958615077b3da550d56a9ce)]:
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/export@7.0.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0

## 6.1.1

### Patch Changes

- Updated dependencies [[`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`4d5c3c6`](https://github.com/LTplus-AG/ifc-lite/commit/4d5c3c652634dfb32ec4bd32bcf878a26fa6b119), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`f21465f`](https://github.com/LTplus-AG/ifc-lite/commit/f21465fa926def147ec1019be816d4620c9028bc), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6), [`7e86803`](https://github.com/LTplus-AG/ifc-lite/commit/7e86803e82b335f308e101e8d14151de3139fc57), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`36885cd`](https://github.com/LTplus-AG/ifc-lite/commit/36885cd9d173483553b88a1c5588b165eedc37f9), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a), [`5b6ff10`](https://github.com/LTplus-AG/ifc-lite/commit/5b6ff10e17a202e3212a511f6a1285d010ab3b81), [`356ece7`](https://github.com/LTplus-AG/ifc-lite/commit/356ece76880b114fa7bc3a8f85779c927bea1885), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/export@6.0.0
  - @ifc-lite/geometry@8.4.0
  - @ifc-lite/parser@11.0.1

## 6.1.0

### Minor Changes

- [#11164](https://github.com/LTplus-AG/ifc-lite/pull/11164) [`1a933af`](https://github.com/LTplus-AG/ifc-lite/commit/1a933af1c00a82b706a180f4b23e3e083e5b0514) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `polygonArea(ring)`, `pointInPolygon(x, y, ring)` and the `PolygonRing` type are exported. They are the shoelace area and even-odd containment test the room, slab, space, structural and base-quantity builders measure with, now one module instead of five private copies, so a caller checking a room outline against the same rules as `detectEnclosedAreas` and `offsetRoomFootprint` no longer re-implements them.

- [#11168](https://github.com/LTplus-AG/ifc-lite/pull/11168) [`ef4d13e`](https://github.com/LTplus-AG/ifc-lite/commit/ef4d13e83c98b0a19c0be44e96973705151099e1) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `editHostedElementInStore` (and `bim.store.editHostedElement`) no longer leaves the door or window's previous `IfcProductDefinitionShape` behind after a size edit. The old shape kept referencing the representation the new `IfcRepresentationMap` maps, so the export had a product shape with no `ShapeOfProduct` and a representation owned twice, both refused by schema validation; repeated resizes also kept the previous mapping wrappers. The retirement the mirror and stair edits already did inline is now one helper, `retireProductShape(store, editor, shapeId)`, which is exported for callers that remove a product with `StoreEditor.removeEntity` and want its now-unused shape and representations gone too. Records anything else still references (shared type maps, contexts, styled items) are kept.

- [#10671](https://github.com/LTplus-AG/ifc-lite/pull/10671) [`79a3e8c`](https://github.com/LTplus-AG/ifc-lite/commit/79a3e8cd0a3998cbb674b7f25457f20f3b355fb8) Thanks [@louistrue](https://github.com/louistrue)! - `ExistingAnalysisModel` (in a structural derivation plan's `existingAnalysisModels`) carries `memberIds`, the structural members the analysis model groups, read from the live session. `ifc-lite derive-structural --json` reports them too.

### Patch Changes

- [#10552](https://github.com/LTplus-AG/ifc-lite/pull/10552) [`1d6fccf`](https://github.com/LTplus-AG/ifc-lite/commit/1d6fccf36771a30dfee6d67ac04a320accc47b7e) Thanks [@louistrue](https://github.com/louistrue)! - `derive-structural` guesses fewer supports on flat members at the lowest level. When at least two bearing points hold a flat run (apart, and not all on one line unless the run is), only they get supports, so a truss tie rests on its heels and its overhangs stay cantilevers. A column drawn from a ground beam's top face (more than the tolerance above the lowest level) does not make its node a bearing point. If two other bearing points hold the beam and nothing holds that node from below, the node gets no guessed support. Check columns on ground beams.

- [#10420](https://github.com/LTplus-AG/ifc-lite/pull/10420) [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2) Thanks [@louistrue](https://github.com/louistrue)! - Reduce per-record attribute observer allocations and remove replaced authored geometry from the mutation journal without scanning unrelated session history. Bound the frozen entity snapshot memo while preserving held snapshots, exported mutations, detached drafts and compound undo order.
  
  Enumerate created IDs without materializing attribute snapshots during export index and collision checks.
  
  Add a constant-time relative creation-order query so bounded relationship lookups preserve canonical order after retargeting and inside nested drafts.
  
  Index requested positional reference slots with an unresolved bucket, and narrow opening host/fill reads while preserving conservative malformed-host refusals.
  
  Maintain ID-only storey planning inventories across geometry edits and unchanged atomic drafts. Plan exceptional placements and unequal-delta attachment groups in detail while retaining the complete moved product list, refusal and undo contracts. Expose a bounded, disposable entity-change cursor for derived inventories.
  
  Keep read-only derived inventories request-scoped so hierarchy dependency tracking stays correct without retaining mutation subscriptions for temporary views.
  
  Read attachment metadata GUIDs through borrowed snapshots during export so a save does not make later transactions copy every authored product as a mutable alias.
  
  Invalidate planning classifications when product GUIDs or placement classes change, preserving unresolved attachment notices and unreadable-placement refusals.
  
  Avoid cold reference-projection allocations for small relationship classes while bounding direct lookup work.
  
  Release completed transaction indexes and collect evicted read snapshots during synchronous sessions, while preserving retained draft views and already exposed mutable aliases.
  
  Keep borrow and exposure state in the shared attribute barrier to avoid duplicate weak-collection lookups and cache metadata allocations.
  
  Keep attribute barriers on their owning records as non-enumerable metadata, avoiding a session-wide weak-table insertion during a bounded edit. Metadata stays out of cloned and exported records.
  
  Clone appended mutation-journal rows as one detached batch instead of invoking serialization separately for each new mutation.
  
  Avoid typed-map work when both override indexes are empty and reuse the sparse draft's known map kind for positional reference queries.
  
  Classify sparse source opening candidates through canonical effective entity metadata before resolving their payloads, preserving unresolved candidates, retypes and refusal behavior.

- [#10693](https://github.com/LTplus-AG/ifc-lite/pull/10693) [`b888736`](https://github.com/LTplus-AG/ifc-lite/commit/b8887367aaa740c5e0584138d4273ce98ca5d9a5) Thanks [@louistrue](https://github.com/louistrue)! - Hosted placement walks a small `IfcRelVoidsElement` class when both the authored and effective void counts are at most 32 canonically instead of building the source projection, querying reference slots and classifying overrides. The first window or door in an authored session no longer compiles and runs that machinery; larger classes keep the bounded candidate path.

- [#10759](https://github.com/LTplus-AG/ifc-lite/pull/10759) [`97de03a`](https://github.com/LTplus-AG/ifc-lite/commit/97de03ad7c9a2ed240e744aee19d9b911338466b) Thanks [@louistrue](https://github.com/louistrue)! - Derive now uses the stated IFC2X3 centre of gravity of T, U, C and asymmetric I profiles, under the rule it already applied to L profiles ([#10377](https://github.com/LTplus-AG/ifc-lite/issues/10377)). The value is the distance from the centre of the bounds, as the IFC2x3 TC1 text defines it for each type. It is used only when it is within 10% of the computed offset and that reading can be told apart from a distance measured from the outer edge. The sign always comes from the computed centroid, so an asymmetric I with the wider flange on top keeps +y where TC1, which assumes the wider flange at the bottom, says -y. Each type, the L included, is read only at its IFC2X3 attribute count, so an IFC4 asymmetric I's BottomFlangeEdgeRadius, which reuses the old slot, is never taken for a centre of gravity.
- Updated dependencies [[`3b2e398`](https://github.com/LTplus-AG/ifc-lite/commit/3b2e3985a97d3d21b44337a33cc8fe7aef477c91), [`73a0edd`](https://github.com/LTplus-AG/ifc-lite/commit/73a0eddfae97a8376a7cb706010b43479c99be0e), [`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`f3e347e`](https://github.com/LTplus-AG/ifc-lite/commit/f3e347ead2176f7120d5a2e0ffc572c141bfa7ad), [`5669c62`](https://github.com/LTplus-AG/ifc-lite/commit/5669c625b64fb2b9c5f58f006e9197ff4e363c1d), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`073de01`](https://github.com/LTplus-AG/ifc-lite/commit/073de014d989c750e5930b205cc35d87d8570a0c), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`d17f7cc`](https://github.com/LTplus-AG/ifc-lite/commit/d17f7cc862444e00c5bd6e9e060a19e32200e57e), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`25de928`](https://github.com/LTplus-AG/ifc-lite/commit/25de928d55302ac75b40d2d241a13e819b0aea51), [`57b3409`](https://github.com/LTplus-AG/ifc-lite/commit/57b34097c81a8819715065bfaef71078d3478806), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`4e1436b`](https://github.com/LTplus-AG/ifc-lite/commit/4e1436bb25b66d68cd63916a4c6211f82b65c61b), [`c535b22`](https://github.com/LTplus-AG/ifc-lite/commit/c535b221a0c0ed237e7ec83637df5fb308c0138b), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`60f75bf`](https://github.com/LTplus-AG/ifc-lite/commit/60f75bf1f8418cf4f1598c8cc570de55209ee268), [`70568d4`](https://github.com/LTplus-AG/ifc-lite/commit/70568d4e0ea03c785bc0ed7d3338f354a361b347), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`b0639bb`](https://github.com/LTplus-AG/ifc-lite/commit/b0639bba6b01401b222f70bbec54f006a732ab4e), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`1264e71`](https://github.com/LTplus-AG/ifc-lite/commit/1264e71f714ef36e347b658b897e09a22294b3d2), [`d96b53a`](https://github.com/LTplus-AG/ifc-lite/commit/d96b53a32480683d51c6137f586385e123c93421), [`306b41c`](https://github.com/LTplus-AG/ifc-lite/commit/306b41cb17c43557c416b1d498a68de727fe125c), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca), [`d706d3b`](https://github.com/LTplus-AG/ifc-lite/commit/d706d3b345155c06028a372bc27533fe7e492267)]:
  - @ifc-lite/export@5.0.0
  - @ifc-lite/geometry@8.3.0
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/parser@11.0.0

## 6.0.0

### Major Changes

- [#9819](https://github.com/LTplus-AG/ifc-lite/pull/9819) [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9) Thanks [@louistrue](https://github.com/louistrue)! - Add schema-aware structural scalar edits and ownership-aware structural removal. Required direct dependents refuse removal; relationships detach or retain surviving members, and shared resources stay live. Generic entity editing and removal keep their existing behavior.
  
  IFC2X3 curve members stop emitting an unreferenced axis direction. `StructuralCurveMemberBuildResult.axisDirectionId` is now optional because IFC2X3 has no Axis attribute.

- [#10131](https://github.com/LTplus-AG/ifc-lite/pull/10131) [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a) Thanks [@louistrue](https://github.com/louistrue)! - Add standard roof-plane slab quantities and typed pitch properties on geometric slabs aggregated under the roof. Keep the roof area quantities and measure its geometry through the aggregate. Keep measurements coherent through edits, sharing and history.
  
  Footprint roofs no longer place geometry on `IfcRoof.Representation`. Traverse their aggregated slab parts to measure the whole roof; `RoofBuildResult.shapeRepId` and `productShapeId` identify the first plane. Opening anchors resolved for a roof plane include its owning `roofId`, so a cut immediately withholds unmeasured net quantities.
  
  Unequal roof pitches meet on shared mitred faces without a thickness step. Clipped plane quantities, perpendicular thickness, plumb eaves and per-edge styles are preserved through editing, copying and export/reopen.

- [#10132](https://github.com/LTplus-AG/ifc-lite/pull/10132) [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish hosted type operations with matching labels, refuse incomplete low-level copy associations before writing, and follow independently indexed nested ancestors. Preserve beam top-face defaults, expose the attached element kind in storey notices, and diagnose invalid raw opening dimensions without fabricating quantities.
  
  Validate parsed type membership against the source before extending a relationship, and expose bounded source spans for builder integrity checks.

### Minor Changes

- [#9216](https://github.com/LTplus-AG/ifc-lite/pull/9216) [`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7) Thanks [@louistrue](https://github.com/louistrue)! - Walls, slabs, roofs, columns and beams authored in the Model workspace now carry base quantities ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). `deriveAuthoredBaseQuantities` reads `Qto_WallBaseQuantities`, `Qto_SlabBaseQuantities`, `Qto_RoofBaseQuantities`, `Qto_ColumnBaseQuantities` and `Qto_BeamBaseQuantities` off an overlay-created element's live geometry, so they follow every resize, split, door cut and undo with nothing to refresh, and net values subtract openings. Installed as the mutation view's quantity base, they reach the Properties and Measure panels and the STEP export alike. A derived set's GlobalId, and its relationship's, are named from the element, so exporting the same model twice writes the same file. A loaded file's elements are unchanged. `QuantityExtractor` now also receives the asking view and the entity id before aliasing.

- [#10130](https://github.com/LTplus-AG/ifc-lite/pull/10130) [`53c9f6c`](https://github.com/LTplus-AG/ifc-lite/commit/53c9f6c7a7e2a163a4ba64278a2cb9701d3a33b2) Thanks [@louistrue](https://github.com/louistrue)! - Refit copied and inserted-storey attachments from physical floor frames, include vertical copy offsets on the same storey, resolve inherited spatial homes, and skip equal-elevation storeys when following the next level. Add an optional physical floor height to attachment binding plans. Wall height refits update existing quantities once from a pre-edit snapshot, including SDK-derived quantity bases.

- [#9409](https://github.com/LTplus-AG/ifc-lite/pull/9409) [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236) Thanks [@louistrue](https://github.com/louistrue)! - Add planar mirror with hosted cuts and door handedness, classification creation and assignment, SDK store methods, and MCP tools.

- [#9406](https://github.com/LTplus-AG/ifc-lite/pull/9406) [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b) Thanks [@louistrue](https://github.com/louistrue)! - Join coincident wall-chain endpoints automatically, carry grid-bound products when their grid moves, and enable native edge alignment in the headless CLI.
  
  Keep implicit wall joins best-effort: refused joins leave the wall added and report notices on the returned SDK entity reference. Explicit joins still refuse atomically.
  
  Share finite schema-name snapshots while indexing wall endpoints and reading a wall, and reuse the creation anchor for implicit joins to reduce cold overhead when no walls join.
  
  Discover implicit wall joins through a session endpoint index rather than rereading every wall for each addition. Commit index additions with their owning SDK/viewer transaction and invalidate on other model edits.
  
  When sliding a joined wall, extend or trim neighbours on their existing axes instead of rotating them. Recompute end cuts against the moved face; refuse parallel, non-finite, collapsed or reversed intersections atomically with an explanatory error. Rotations retain their existing corner carry.
  
  Maintain wall endpoints during public raw creation so the first ordinary wall addition does not rescan a raw-authored session. Incomplete geometry and intervening edits invalidate the cache.

- [#9407](https://github.com/LTplus-AG/ifc-lite/pull/9407) [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc) Thanks [@louistrue](https://github.com/louistrue)! - Copies never drop or silently mis-attach an element ([#9352](https://github.com/LTplus-AG/ifc-lite/issues/9352)). `bim.store.copyElements`, `arrayElements` and `copyToStoreys` return one ref per selected element per transform: a door selected with its wall used to be copied with the wall but left out of the result, so a copied floor came back one element short. New `copiesOfSelection` maps a selection to its copies. A copy whose top cannot follow its new storey is listed in its ref's `unattachedTops` (also in `copyToStoreysInStore`'s per-storey result, the MCP copy tools and a viewer toast); a copy whose placement cannot be read is now cleared and listed instead of staying attached at the wrong height. `copyProductInStore` writes the copy and its attachment re-bind atomically. `auto` attaches a level beam whose top face meets the storey above. The viewer's `bim.store.addCurtainWall` and `addColumnOnGrid` apply `TopConstraint` as headless does.

- [#9461](https://github.com/LTplus-AG/ifc-lite/pull/9461) [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c) Thanks [@louistrue](https://github.com/louistrue)! - `copyBatchInStore` takes a `shape` option . With `shape: 'own'`, a copy of an element read from the file gets its own shape records, read from the file's STEP text, instead of sharing the source's `IfcProductDefinitionShape`, so the copy and its source can be edited apart. Representation contexts and representation maps stay shared. A shape over the copy bound (50,000 records) refuses the copy rather than falling back to sharing. For valid shape graphs, the default, `'shared'`, keeps the existing sharing policy and output size. Both modes now refuse cyclic or unreadable session-created shape graphs atomically instead of producing dangling references.

- [#9306](https://github.com/LTplus-AG/ifc-lite/pull/9306) [`6f123aa`](https://github.com/LTplus-AG/ifc-lite/commit/6f123aa059aaf1552f578f0ecabcf108e82a21e2) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator` accepts `FileName` and `FileDescription` project options for the STEP header's `FILE_NAME.name` and `FILE_DESCRIPTION.description` (one string or several list entries). Without them the header is unchanged (`'created.ifc'`, `'Created by ifc-lite'`). Values longer than the 256 characters ISO 10303-21 allows, and an empty description list, are rejected.

- [#9358](https://github.com/LTplus-AG/ifc-lite/pull/9358) [`d1c04bb`](https://github.com/LTplus-AG/ifc-lite/commit/d1c04bb65dec24294dacf04f5dbd21dc10c6d64b) Thanks [@louistrue](https://github.com/louistrue)! - **Output change:** `IfcCreator.addIfcWall` now writes `PredefinedType` `.NOTDEFINED.` by default in IFC4 and IFC4X3 output. It used to write `.STANDARD.`, which buildingSMART deprecates from IFC4 on. IFC2X3 output is unchanged, because IFC2X3 `IfcWall` has no PredefinedType. In IFC4X3 output, `addIfcSpace` now defaults to `.NOTDEFINED.` instead of `.INTERNAL.`, which IFC4.3.2.0 deprecates (use `Pset_SpaceCommon.IsExternal`). Its IFC4 and IFC2X3 output is unchanged.
  
  New optional `PredefinedType` on `WallParams`, `SlabParams`, `ColumnParams`, `BeamParams` and `SpaceParams`. Each value is checked against the target schema's own enumeration: for example, `RETAININGWALL` is accepted in IFC4X3 and refused in IFC4. A deprecated value (`STANDARD` or `POLYGONAL` for walls, `ELEMENTEDWALL` in IFC4) throws an error that lists the current values. `USERDEFINED` requires `ObjectType`. A value passed where the schema has no such attribute, such as an IFC2X3 wall or column, also throws. Defaults for slabs (`FLOOR`), columns (`COLUMN`) and beams (`BEAM`) are unchanged.

- [#9774](https://github.com/LTplus-AG/ifc-lite/pull/9774) [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32) Thanks [@louistrue](https://github.com/louistrue)! - Derive a structural analysis model from the physical one ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Beams, columns and members become curve members on their axis; slabs and walls become surface members on their mid-plane; member ends within a tolerance (default 0.05 m) share a node; a free member end moves along its own axis to meet another member's axis within a reach (default half that member's section plus the tolerance), and a member met in its interior is split, so beam-column joints on centroid axes become shared nodes; the report lists every moved end and every free end; footings and piles carry supports, or the nodes at the lowest level of the whole load-bearing structure do when no footing exists, flagged as guessed. Every member and node is linked to its physical element with `IfcRelAssignsToProduct`, and elements that already have a structural counterpart are skipped, so a second run writes nothing. `@ifc-lite/create` exports the three steps (`readStructuralDerivationFacts`, `planStructuralDerivation`, `applyStructuralDerivation`); `bim.store.planStructuralDerivation` and `bim.store.deriveStructuralAnalysisModel` are wired in the headless backend (`ifc-lite eval` and `run` scripts); the CLI adds `ifc-lite derive-structural`. A model that already has an analysis model is refused unless `whenAnalysisModelExists: 'add'` (CLI `--analysis-model-exists add`) derives the missing members into a new one. The plan carries that refusal (`plan.refusal`), so a caller can report it before applying. Apply checks the whole plan before its first write and writes in one atomic edit, so a refused plan writes nothing. Works on IFC2X3, IFC4 and IFC4X3. `@ifc-lite/parser` exports `effectiveStructuralView(store, view)`, the one adapter from an editable overlay to the structural read model, now shared by the viewer and the derivation. It also exports `effectiveStoreyResolver(store, context)`, which resolves the storeys of many products under one set of session edits without rebuilding the edited parent maps per product.

- [#10080](https://github.com/LTplus-AG/ifc-lite/pull/10080) [`e33f11b`](https://github.com/LTplus-AG/ifc-lite/commit/e33f11b6dc49f869f016ee2fb31215772ae2eef9) Thanks [@louistrue](https://github.com/louistrue)! - Save markup into model now includes the 2D drawing's dimensions, and reopening a saved model restores them. `@ifc-lite/create` adds `addDimensionMarkupToStore`, and `addDrawingMarkupToStore` takes `dimensions2D`. A dimension becomes an `IfcAnnotation` tagged `IfcLite:Markup:Dimension` with the dimension as drawn: the dimension line, extension lines, ticks and value text. It keeps the measured value in `Qto_IfcLiteMarkup.Distance`, and its offset, orientation, text override, snapped elements and drawing cut in `Pset_IfcLiteMarkup`. Lengths are written in the model's own unit. A restored dimension keeps its cut, so on another cut it still shows dimmed and stays out of exports.
  
  Saving markup into a reopened model now replaces the dimensions it restored instead of adding a second copy. Restored markup of every kind now comes back at the points it was saved at, no longer mirrored and shifted by the model's storey placement.

- [#9213](https://github.com/LTplus-AG/ifc-lite/pull/9213) [`7a98150`](https://github.com/LTplus-AG/ifc-lite/commit/7a98150d8512c300595606bfaad2c71fe17cad56) Thanks [@louistrue](https://github.com/louistrue)! - In the Model workspace, a new floor slab's top sits at the level and it extrudes down, so walls and columns start on it, and a thickness edit or push/pull keeps the top in place ([#9198](https://github.com/LTplus-AG/ifc-lite/issues/9198)). `addSlabToStore` takes an optional `ExtrudedDirection` of `[0, 0, 1]` (the default) or `[0, 0, -1]`, which hangs the slab from `Position`. A split keeps a hung slab's pieces hung.

- [#9221](https://github.com/LTplus-AG/ifc-lite/pull/9221) [`dfe517f`](https://github.com/LTplus-AG/ifc-lite/commit/dfe517f05880005f4865f784c5b9b38feebf0705) Thanks [@louistrue](https://github.com/louistrue)! - Copy, paste, duplicate and array now work on an element placed on a grid ([#9199](https://github.com/LTplus-AG/ifc-lite/issues/9199)). A copy binds to the grid crossing it lands on, so an array at the bay spacing stays on the grid. A copy that lands on no crossing comes free as a plain storey-placed element, and the viewer says how many came free. This covers assemblies with a grid-bound part. `CopyProductResult` gains `boundToGrid` and `cameFree`, and `gridAxisIntersections` moves from the viewer's snap source to `@ifc-lite/create`.

- [#10343](https://github.com/LTplus-AG/ifc-lite/pull/10343) [`055ca50`](https://github.com/LTplus-AG/ifc-lite/commit/055ca50e382e00b6fdda6e82ad13b70b85692fc0) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator` with `Schema: 'IFC2X3'` now writes schema-valid IFC2X3:
  
  - **Elements:** doors, windows, openings, plates, members and curtain walls use IFC2X3 attribute layouts. Proxies write `$` for `CompositionType` instead of `.NOTDEFINED.`, and piles write `.NOTDEFINED.` instead of the IFC4-only `.DRIVEN.`.
  - **Generic writers:** `addElement` and `addAxisElement` write every attribute after `Tag` from the target schema:
    - The classification slot (`PredefinedType`, or IFC2X3 `CompositionType` / `ShapeType`) gets the caller's value, checked against its enum. `NOTDEFINED` becomes `$` where the enum lacks it.
    - Other optional slots, such as IfcDoor `OverallHeight`, are `$`.
    - A `PredefinedType` on an entity without a classification slot, or a value outside its enum, throws.
  - **Profiles and materials:** I/L/T/U/C profiles and materials (`IfcMaterial`, `IfcMaterialLayer`, `IfcMaterialLayerSet`) use IFC2X3 layouts.
  - **Styles and placements:** `IfcStyledItem` references an `IfcPresentationStyleAssignment`, and site, building and storeys nest their placements as IFC2X3 requires.
  - **Scheduling:** tasks write the IFC2X3 `IfcTask` layout, and sequences write a zero `TimeLag`. Task times, task `LongDescription` and `PredefinedType`, lag durations, work schedules and work plans have no IFC2X3 form here, so they now throw a clear error instead of writing invalid records.
  
  **New errors (IFC2X3 only, plus the generic-writer check):** `addIfcTask` with task times, `LongDescription` or `PredefinedType`, `addIfcRelSequence` with `TimeLag`, `addIfcWorkSchedule`, `addIfcWorkPlan`, and `addElement` / `addAxisElement` with a `PredefinedType` the target entity cannot hold. Each previously wrote invalid IFC.
  
  IFC4 and IFC4X3 fixes:
  
  - `IfcUShapeProfileDef` gains its missing `FlangeSlope` slot.
  - A generic `IfcFlowSegment` no longer gets a `PredefinedType` it doesn't have.

- [#9340](https://github.com/LTplus-AG/ifc-lite/pull/9340) [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d) Thanks [@louistrue](https://github.com/louistrue)! - Storey levels drive the elements that depend on them ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). Columns (grid-bound ones included), beams, members and curtain walls now follow their top attachment through a storey edit, like walls: a column takes the new height, a level beam rises with the storey above, a brace keeps its foot and reaches the new level, and a curtain wall is laid out again at the new height with every part kept. A railing that runs up a refit stair is stretched with it. A wall's top can attach to a slab's underside and follows the slab's storey. `IfcLite_StoreyAttachment.TopBinding` records whether a storey attachment is relative ("home storey + 1": an inserted storey re-binds it, a copy to another storey attaches to the storey above its new one) or explicit (it stays on its storey); records written before it read as relative when they name the next storey above, explicit otherwise. New: `setTopConstraintInStore` (`bim.store.setTopConstraint`), `planStoreyAdd` (`bim.store.planAddStorey`), `copyToStoreysInStore` (`bim.store.copyToStoreys`, one undoable copy to several storeys, results per storey), and a `TopConstraint` option on `bim.store.addWall`, `addColumn`, `addColumnOnGrid`, `addBeam`, `addMember` and `addCurtainWall`, whose `auto` default attaches an element drawn up to the storey above. Elements with no attachment record keep their height.

- [#9737](https://github.com/LTplus-AG/ifc-lite/pull/9737) [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2) Thanks [@louistrue](https://github.com/louistrue)! - Add structural surface member, curve connection and surface connection builders with schema-aware boundary conditions and planar topology. On `bim.store` they are optional backend methods, so existing custom backends still type-check; calling one on a backend without it throws "not available on this backend".

- [#9860](https://github.com/LTplus-AG/ifc-lite/pull/9860) [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6) Thanks [@louistrue](https://github.com/louistrue)! - Add missing schema-aware structural builder variants, reusable loads and eccentric connection conditions, with lazy SDK/viewer authoring.
  
  This is an additive API change. Existing valid IFC inputs remain supported; the new refusals reject malformed, non-finite, or schema-invalid inputs rather than removing supported exports or behavior. Distribution validation applies to the new curve-action API.

- [#10518](https://github.com/LTplus-AG/ifc-lite/pull/10518) [`165704a`](https://github.com/LTplus-AG/ifc-lite/commit/165704a9df87ab035dddc88b75b028da067c6308) Thanks [@louistrue](https://github.com/louistrue)! - Carry physical through-openings, including plan-box profiles extruded in the wall plane, into derived analytical surface members, reporting unsupported openings in the plan. Support validated inner face bounds through the surface member builder's Openings parameter.
  
  Keep rejected openings separate from skipped physical elements in report counts, CLI output and viewer review. Accept opening standard cases, respect derive tolerance at the true plate faces, and exclude carried holes when checking member contact.

- [#9935](https://github.com/LTplus-AG/ifc-lite/pull/9935) [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252) Thanks [@louistrue](https://github.com/louistrue)! - Retyping a wall or slab that was drawn with a layered type now gives it the new type's layers ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). Such an element places its type's `IfcMaterialLayerSet` through an `IfcMaterialLayerSetUsage` of its own, and `bim.store.assignType` left that usage on the OLD type's set, so the element kept the old build-up and thickness: a 230 mm wall retyped to a 150 + 50 mm type stayed 230 mm in the model and in the exported IFC. `assignType` now re-points the usage at the new type's layer set first (`followTypeLayersOnRetypeInStore`, exported from `@ifc-lite/create`), re-centring a wall on its axis and splitting a usage shared with an element that is not being retyped; the body then takes the new total. An element whose layers differ from its old type keeps them, and a new type without layers changes nothing. In the viewer, "New type…" on a selected element starts the new type with the layers the element inherits, so "Apply to Type" reaches it, and the layers of one cut element that share a colour now fill per material in 2D drawings.

- [#9356](https://github.com/LTplus-AG/ifc-lite/pull/9356) [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5) Thanks [@louistrue](https://github.com/louistrue)! - Roofs by footprint ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). `addRoofToStore` and `bim.store.addRoof` take `EdgeSlopes` (radians, one per footprint edge; 0 is a gable end) and `Overhang` (metres) on the rectangle and polygon forms. A hip, gable, mono-pitch, L-, T- or U-shaped roof is built from a weighted straight skeleton of the footprint: one `IfcRoof` with a plumb-cut solid per plane and its `HIP_ROOF`, `GABLE_ROOF`, `SHED_ROOF` or `FREEFORM` type. Each sloped edge is a pivot line at the base height. Footprints that are neither convex nor rectilinear are refused with a reason, as are slopes over 85° and overhangs that cross the eaves. The definition is recorded as `IfcLite_RoofFootprint`, and the planes report `Qto_RoofBaseQuantities`. New: `editFootprintRoofInStore` (`bim.store.editRoof`) changes one edge's slope, all slopes, the overhang or the thickness and rebuilds the planes as one atomic, undoable edit. The flat rectangle and polygon forms are unchanged.
  
  Angles are radians. Values above π/2 receive a degree-conversion hint; smaller numbers intended as degrees cannot be distinguished from radians.

- [#9446](https://github.com/LTplus-AG/ifc-lite/pull/9446) [`8011ae0`](https://github.com/LTplus-AG/ifc-lite/commit/8011ae0486553f9cda0e605d3354b620ff887237) Thanks [@louistrue](https://github.com/louistrue)! - Draw hip, gable and mono-pitch roofs with per-edge slopes and overhangs in the Roof HUD. Expose the shared roof planner for geometry-consistent previews.

- [#9035](https://github.com/LTplus-AG/ifc-lite/pull/9035) [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring in a loaded model ([#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `@ifc-lite/create` can now add, rename, re-level (by elevation or floor-to-floor height) and delete `IfcBuildingStorey` in a parsed model, with geometry following the storey. Contents move through real placement writes. Contents placed outside the storey's placement chain get their own lift, and other storeys' products are held in place. Every invalid outcome is refused before anything is written, including a duplicate `GlobalId` (relationships included) and a reviewed plan the model has moved on from (`editStorey` / `deleteStorey` take it as `expected`; refused with code `stale`). A storey beyond the 50,000-product planning limit is refused with code `tooLarge`, and deleted products no longer count as a storey's contents. `bim.store` exposes the same operations (`listStoreyLevels`, `addStorey`, `renameStorey`, `planStoreyEdit`, `editStorey`, `planStoreyDelete`, `deleteStorey`). `@ifc-lite/export` exports `effectiveReferencers`, the live reverse-reference lookup `editOwnershipRefusal` already used; it now also rescans edited deferred property atoms.

- [#9036](https://github.com/LTplus-AG/ifc-lite/pull/9036) [`94b6c80`](https://github.com/LTplus-AG/ifc-lite/commit/94b6c808d4e623af8ff1c16451f65d1ff0f0108b) Thanks [@louistrue](https://github.com/louistrue)! - Storey edits now drive spacing-dependent geometry ([#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). Walls attached to the storey above, recorded as `IfcLite_StoreyAttachment.TopConstraint` or by Revit's `Constraints` › `Top Constraint`, follow their storey, and their base quantities are kept true. Fixed-height walls keep their height. A stair that lands on a re-levelled storey is refit to whole risers, keeping its identities; `editStairDimensionsInStore` accepts `NumberOfRisers`. A storey added above binds walls drawn attached before it existed. Every late refusal, such as an opening above a wall's new top or a rise that no flight fits, is reported by the dry-run plan before anything is written.

- [#9662](https://github.com/LTplus-AG/ifc-lite/pull/9662) [`91e8816`](https://github.com/LTplus-AG/ifc-lite/commit/91e88161834bebb81d71daef3c5d1b6d28862d8b) Thanks [@louistrue](https://github.com/louistrue)! - The structural builders now write IFC2X3 instead of refusing it. `addStructuralAnalysisModelToStore` leaves out `SharedPlacement`, `addStructuralCurveMemberToStore` leaves out `Axis`, and `addStructuralPointConnectionToStore` leaves out `ConditionCoordinateSystem` and writes each boundary stiffness as a plain measure (`-1.` rigid, `0.` free, the IFC2X3 convention). `addStructuralLoadGroupToStore` writes `LOAD_CASE` as an `IfcStructuralLoadGroup` and refuses `SelfWeightCoefficients`, which IFC2X3 cannot store. The point and linear action builders write `DestabilizingLoad` (default `.F.`), `CausedBy` and, for linear actions, `ProjectedOrTrue` (`.TRUE_LENGTH.`), in IFC2X3 order. IFC2X3 requires every analysis model and load group to have exactly one `IfcRelAssignsToGroup`, every point connection to connect a member, and every action to apply to one item, so a file validates once each group gets all its objects in a single `assignToStructuralGroupInStore` call and the other relationship builders have run. `bim.store` still refuses IFC2X3 for structural authoring. IFC4 and IFC4X3 output is unchanged.

- [#9930](https://github.com/LTplus-AG/ifc-lite/pull/9930) [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4) Thanks [@louistrue](https://github.com/louistrue)! - Two more structural model checks ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). `structural-unconnected-member` reports a structural member with no `IfcRelConnectsStructuralMember`, in a file where other members are connected; `ifc-lite validate` now lists it too. `structural-axis-drift` reports a curve member whose end lies more than `axisDriftTolerance` (default 0.05 m, `DEFAULT_AXIS_DRIFT_TOLERANCE`) off the axis of the physical element it is assigned to, with the `distance` in metres. It runs when `structuralConsistencyIssues(store, { physicalAxes })` is given each element's axis; `@ifc-lite/create` reads them with `structuralPhysicalAxes(store)`, by the structural derivation's rules.

- [#10173](https://github.com/LTplus-AG/ifc-lite/pull/10173) [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8) Thanks [@louistrue](https://github.com/louistrue)! - Structural derivation records provenance, and a new check reports derived members whose physical element moved ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). `applyStructuralDerivation` writes an `IfcLite_StructuralDerivation` property set on each curve member: the element's GlobalId and its analytical line at derive time (`PlannedCurveMember.physicalAxis`), recorded in metres in the storey's axes, so moving a storey or site that carries both the element and the member reports nothing. With `physicalAxes`, `structuralConsistencyIssues` adds the `structural-stale-item` rule: a member whose recorded element's line now lies more than `staleTolerance` (default 1 mm) from the record. A move along the element's own axis is reported, which `structural-axis-drift` cannot see. Members without a record are not checked. `PlannedCurveMember.physicalAxis` is optional: a plan without it applies as before and writes no record.

- [#9729](https://github.com/LTplus-AG/ifc-lite/pull/9729) [`d45ace6`](https://github.com/LTplus-AG/ifc-lite/commit/d45ace6b65a63b2fce1acb6e650e9bc54d8a4bd3) Thanks [@louistrue](https://github.com/louistrue)! - `addStructuralPointConnectionToStore` accepts a number as spring stiffness in `BoundaryCondition`, and refuses a non-finite one. On IFC4 and IFC4X3 each stiffness is now written as a typed SELECT member (`IFCBOOLEAN(.T.)`, `IFCLINEARSTIFFNESSMEASURE(1000.)`) instead of a bare `.T.`/`.F.`, and a number is no longer turned into a boolean. IFC2X3 writes numbers verbatim; its fixed/free output is unchanged.

- [#9423](https://github.com/LTplus-AG/ifc-lite/pull/9423) [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26) Thanks [@louistrue](https://github.com/louistrue)! - Compute generated room areas inside joined wall faces and keep their outlines and quantities with moved boundaries in one undo operation. Derive door, window, grid column, stair and curtain wall base quantities; read opening schedule dimensions from OverallWidth and OverallHeight when quantities are absent.
  
  Retain custom room detection settings across reopen, pair gross and net perimeters with their respective areas, reject unsupported quantity derivations, and measure mesh wall thickness perpendicular to its live axis. Opening dimension fallback is shared by schedule and export columns.
  
  SDK CSV/JSON exports also fall back to native opening dimensions when quantities are absent, while keeping explicit quantities. Retain an explicitly zero room snap tolerance during boundary updates.
  
  Wall transforms own their atomic draft and return notices when generated rooms must be retained after topology changes. Opening schedules, SDK exports and quantity derivation include StandardCase subtypes.

- [#9463](https://github.com/LTplus-AG/ifc-lite/pull/9463) [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd) Thanks [@louistrue](https://github.com/louistrue)! - Editing a shared wall type's layers now regenerates the whole building it describes, as one undo step (Part of [#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). When a layered type sizes its occurrences (`applyLayerThicknessInStore`, behind `assignType` and `assignMaterial`), the generated rooms those walls bound take their new outline and net area in the same edit. A loaded wall or slab whose body changes also has its file's base quantity set updated in the same edit: Width, the volumes and whatever else the new body changes, while a value the edit did not change keeps the file's own measure. That holds for an imported model and for one exported and reopened.
  
  New functions:
  
  - **`typeLayerScopeInStore(target, typeId)`** splits a type's occurrences into those that inherit its layers and those that differ. An occurrence inherits when it has no material of its own, or when its own IfcMaterialLayerSetUsage places the type's layer set. `typeLayerSetInStore` reads the type's set.
  - **`retargetInheritingLayerUsagesInStore(target, typeId, newLayerSetId)`** points the inheriting usages at a type's new layer set, keeping a centred wall centred. A type layer edit then reaches walls drawn with their own usage too. A usage shared with an element that does not inherit is split, so the inheriting walls move to the new set and the other element keeps the old one; what the impact preview plans is what the edit applies.
  - **`takeLayerThicknessOutcome(editor)`** names every element whose body changed: the resized occurrences, the walls joined to them, their openings and the rooms. It also lists each occurrence that could not follow, such as a third-party body that is not a plain extrusion, with the reason.
  - **`previewTypeLayerImpact(target, typeId, thickness)`** reports the same thing without applying it, so a host can show the impact before Apply. It covers which occurrences resize, which differ from the type, which joined walls, openings and rooms change, and each room's net area before and after.
  
  `addElementTypeToStore` now also writes IfcSpatialElementType subtypes, so an IFC4 or IFC4X3 space can be given an IfcSpaceType.
  
  Rewriting a joined wall loaded from a file (a resize, a reshape, a join) no longer leaves the file's replaced Axis representation behind unreferenced. That broke IfcShapeModel.WR11, so the export of an edited loaded model failed express validation. The replaced representation is removed once nothing references it, together with its curve and points.
  
  In the viewer:
  
  - A type-scope layer edit (the Layers section's Type target, and reviewed `material.layers` with scope type) redraws every occurrence of the type, the walls joined to them and the generated rooms. Undo and Redo redraw them again.
  - Walls drawn while a type and a layer default are both active now place the type's layer set. A type without layers adopts the default when nothing it types disagrees. A later type edit therefore reaches those walls.
  - Before Apply, the Layers section says how many elements of the type will change and how many differ from it.
  - Any occurrence that keeps its previous body is named on screen with the reason.
  - "New type…" works on a space.

- [#9412](https://github.com/LTplus-AG/ifc-lite/pull/9412) [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7) Thanks [@louistrue](https://github.com/louistrue)! - Types now drive geometry ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)):
  
  - **Layered types size their walls and slabs.** `bim.store.assignType` brings each typed wall or slab to the total thickness of its effective layer set. So does `bim.store.assignMaterial` when it gives a type a new layer set. Both resize in the same undo step. An occurrence's own layer set usage still wins over its type's, and a body that is not a plain extrusion keeps its shape. The helpers are `applyLayerThicknessInStore`, `effectiveLayerSetThickness` and `typeOccurrencesInStore`.
  - **Placed doors and windows are typed.** `addHostedDoor` and `addHostedWindow`, and every caller of `addHostedElementInStore`, type the new door or window with an `IfcDoorType` or `IfcWindowType` named for its size, such as `Door 900 × 2100`. A live type of that name is reused. A custom operation or partitioning becomes `USERDEFINED` plus its description, as on the door itself. Pass `TypeId` to use a type of your own; IFC2X3 fills stay untyped.
  - **Materials carry their colour.** `addMaterial({ Color })` takes a hex string or 0..1 channels and writes an `IfcMaterialDefinitionRepresentation` with a styled surface colour.
  - **Copies keep one type relationship.** Copying a typed element now extends the type's `IfcRelDefinesByType` instead of adding a second one, which IFC forbids.
  - **IFC2X3 surface styles are schema-valid.** `IfcSurfaceStyleShading` is written with its colour alone, and a transparent colour uses `IfcSurfaceStyleRendering`. This applies to `bim.style` as well as material colours. In the viewer, adding a coloured material fences undo the way a layer set does, so undo can't strand its appearance records.

- [#9284](https://github.com/LTplus-AG/ifc-lite/pull/9284) [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f) Thanks [@louistrue](https://github.com/louistrue)! - New opt-in viewer setting, "Update quantities of edited elements" ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). It is off by default and saved in the browser. You can turn it on in Settings → General or on the Quantities tab. When it is on, changing the shape of a loaded wall, slab, roof, column or beam recomputes that element's base quantity set from its new geometry. The same derivation that authored elements use does the work. The Properties and Measure panels show the new values, the STEP export writes them, and the refreshed set is labelled "Updated from geometry". When it is off, loaded files read and export as before.
  
  A refresh only replaces a `Qto_*BaseQuantities` (or IFC2X3 `BaseQuantities`) set the file already has. It never adds one. If you edit or delete a quantity yourself, your edit still wins, and undo takes back the refresh along with the edit.
  
  New API:
  - `@ifc-lite/create` exports `withRefreshedBaseQuantities`, `refreshedBaseQuantitySet`, `refreshedBaseQuantitySets` and `hasRefreshableBaseQuantities`.
  - `@ifc-lite/mutations` adds `MutablePropertyView.setQuantityBaseRevisions` / `getQuantityBaseRevisions` and the `QuantityBaseRevision` type. A view's quantity base uses them to name the sets it reads differently from the file.
  - `@ifc-lite/export` writes the named sets the same way it writes an edited set.

- [#9575](https://github.com/LTplus-AG/ifc-lite/pull/9575) [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0) Thanks [@louistrue](https://github.com/louistrue)! - Attach wall tops to roof undersides, including pitched roofs. Refit wall tops when a slab or roof moves, keeping the target move and dependent geometry in one undoable edit.
  
  Expose attachment refresh for custom hosts that write target placements directly.

- [#9764](https://github.com/LTplus-AG/ifc-lite/pull/9764) [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196) Thanks [@louistrue](https://github.com/louistrue)! - Add constant structural planar and surface actions, point, curve and surface reactions, and result groups with assigned reactions and a load-group reference.

### Patch Changes

- [#10105](https://github.com/LTplus-AG/ifc-lite/pull/10105) [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit curtain-wall V-grid offsets during height edits and export modelling layout and storey attachment records with deterministic GlobalIds.

- [#9308](https://github.com/LTplus-AG/ifc-lite/pull/9308) [`34ea288`](https://github.com/LTplus-AG/ifc-lite/commit/34ea288d47295a7f03dbbc7008a618c9826f73fc) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator` now writes non-ASCII text (names, descriptions, property values, author) as ISO 10303-21 `\X2\…\X0\` / `\X4\…\X0\` directives instead of raw UTF-8, by delegating its string escaping to `escapeStepString` from `@ifc-lite/data`. `'Gartentür'` is written as `'Gartent\X2\00FC\X0\r'`. Readers that decode STEP as ISO-8859-1, as the standard assumes, previously saw mojibake. ASCII-only output is unchanged.

- [#9098](https://github.com/LTplus-AG/ifc-lite/pull/9098) [`b792acf`](https://github.com/LTplus-AG/ifc-lite/commit/b792acf540770dad934bc7c96a205428d959f445) Thanks [@louistrue](https://github.com/louistrue)! - Curtain wall panels are now glass. `addCurtainWallToStore` gives every panel a shared translucent `IfcSurfaceStyle`, so the wall reads as glazing in the viewer and in the exported file. The viewer's re-mesh also picks up styles authored in the session, which it used to ignore until the model was exported and reloaded.

- [#10497](https://github.com/LTplus-AG/ifc-lite/pull/10497) [`036a655`](https://github.com/LTplus-AG/ifc-lite/commit/036a655955bfde75720b4fc23e6f667240162d9e) Thanks [@louistrue](https://github.com/louistrue)! - Derive reads `IfcAsymmetricIShapeProfileDef` sections ([#10377](https://github.com/LTplus-AG/ifc-lite/issues/10377)). Their bounds are the wider flange by the overall depth, and the member is idealised through the section's centroid, not the middle of the bounds. The bottom flange is taken at the bottom because the viewer's profile reader draws it there; no authoring file states it. An omitted TopFlangeThickness is the bottom flange's. A profile derive cannot idealise (a missing or non-positive width, thickness or web, an unreadable TopFlangeThickness, or a depth under the two flange thicknesses) is refused with its own reason instead of being read as symmetric. The geometry reader refuses only the depth case; derive also refuses a section with no web or flange, which has no centroid worth an axis. Before, derive refused every such profile as unsupported.

- [#9832](https://github.com/LTplus-AG/ifc-lite/pull/9832) [`25d868a`](https://github.com/LTplus-AG/ifc-lite/commit/25d868a507f3d582fcfbdab2bf879a3025bbfd26) Thanks [@louistrue](https://github.com/louistrue)! - Structural derivation ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)): every member whose axis passes through a joint is split there, not only the one a free end met, so beams crossing at a column both end on its node; a member running along the joining one is not split. Apply refuses a hand-edited plan whose member starts and ends on the same node, or whose end points are not its nodes' positions, and writes nothing. `ifc-lite derive-structural` can report more curve members than before on models with crossing beams.

- [#10414](https://github.com/LTplus-AG/ifc-lite/pull/10414) [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit literal STEP strings, including dollar and asterisk labels, when copying structural thickness aspects. Existing omitted and derived marker inputs keep their meanings.

- [#9411](https://github.com/LTplus-AG/ifc-lite/pull/9411) [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4) Thanks [@louistrue](https://github.com/louistrue)! - Publish synchronous authoring transactions and compound undo from touched overlay entries instead of copying the entire session. Index authored references for copy source resolution, add entity-scoped effective changes, and reuse schema name snapshots in relationship reads.

- [#9355](https://github.com/LTplus-AG/ifc-lite/pull/9355) [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7) Thanks [@louistrue](https://github.com/louistrue)! - Share authored base quantity extraction between the viewer and headless SDK. CLI and MCP sessions now read and export wall, slab, roof, column and beam base quantities from live authored geometry while preserving loaded quantity sets.

- [#10111](https://github.com/LTplus-AG/ifc-lite/pull/10111) [`d3ae509`](https://github.com/LTplus-AG/ifc-lite/commit/d3ae509dee0051a686a6ec216c18c68d3e8659fa) Thanks [@louistrue](https://github.com/louistrue)! - Rebind relative top constraints when their storey is deleted, preserving the floor offset. Refit slab-bound column, beam and member tops during direct moves and viewer gizmo edits.
  
  Keep direct-move results consistent with the fitted placement, refuse unreadable floor targets and invalid deletion destinations, and refit copied walls to footprint roof planes.

- [#9111](https://github.com/LTplus-AG/ifc-lite/pull/9111) [`6b14db9`](https://github.com/LTplus-AG/ifc-lite/commit/6b14db99d3404cc12088f629bda6c4e6e1b5df6a) Thanks [@louistrue](https://github.com/louistrue)! - Copy refusals are written for people. An element on a grid intersection now says why it cannot be copied or arrayed, and no copy refusal names an internal express id.

- [#9970](https://github.com/LTplus-AG/ifc-lite/pull/9970) [`d315fd3`](https://github.com/LTplus-AG/ifc-lite/commit/d315fd340c41a18090b68cc856234765a88b7cbd) Thanks [@louistrue](https://github.com/louistrue)! - Avoid reading unrelated products' top attachments when moving an element that cannot be an attachment target. Slab and roof moves still refresh all dependent tops.

- [#9556](https://github.com/LTplus-AG/ifc-lite/pull/9556) [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8) Thanks [@louistrue](https://github.com/louistrue)! - Keep per-operation authoring cost independent of session size. Read-only borrows (`readNewEntity`, `readNewEntities`, `readNewEntitiesOfType`, `getNewEntitiesReferencing`) now return frozen copies, so a write through one throws instead of silently bypassing the reference index. Inside a transaction they read unmodified rows without copying them into the draft. New `hasNewEntity` and `getNewEntityCount` answer without reading payloads. The express-id watermark is computed once per store. The effective entity index reads created rows on demand. Re-mesh context roots find created relationships through the reference index. Copy batches resolve each source's storey once. Effective metadata reads borrow rows and use one schema-name snapshot per overlay revision.

- [#9460](https://github.com/LTplus-AG/ifc-lite/pull/9460) [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5) Thanks [@louistrue](https://github.com/louistrue)! - Preserve shared property definitions when copying saved elements to another storey and copying the pasted elements again.

- [#8491](https://github.com/LTplus-AG/ifc-lite/pull/8491) [`a5504d1`](https://github.com/LTplus-AG/ifc-lite/commit/a5504d1647ae1799b302a2555e7051cb988689ea) Thanks [@scks1](https://github.com/scks1)! - `rotateProductYaw` no longer refuses a parsed element whose `IfcAxis2Placement3D` leaves `RefDirection` implicit (`IFCAXIS2PLACEMENT3D(#p,$,$)`), the form exporters that omit default axes emit routinely, and neither do `transformElementsInStore` or the viewer's rotate. The implicit slots are first written explicitly with the frame they stand for — `Axis` as `(0,0,1)` when it too is implicit, `RefDirection` as the `firstProjAxis(Axis)` fill — through the caller's editor, so an atomic or compound caller groups the materialisation and the rotation into one undo step. Placements that already carry an explicit `RefDirection` still rotate in place, now keeping a tilted direction's in-plane length; a vertical `RefDirection` is refused before any write ([#8446](https://github.com/LTplus-AG/ifc-lite/issues/8446)).

- [#9398](https://github.com/LTplus-AG/ifc-lite/pull/9398) [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/create` and `@ifc-lite/sdk` now declare `sideEffects` ([#9200](https://github.com/LTplus-AG/ifc-lite/issues/9200)), so bundlers can drop the modules an app imports through the package index but never uses. `@ifc-lite/create` declares `false`. `@ifc-lite/sdk` names only its index: loading it registers the parser's schema check with `@ifc-lite/mutations`, which must still run whenever the SDK loads.
  
  New in `@ifc-lite/sdk`: `createModellingStoreBackendWithoutStoreys(resolve)` builds every modelling method except the storey ones (type `ModellingStoreBackendMethodsWithoutStoreys`), for a host that supplies its own storey methods. A bundle that calls only this factory leaves the storey planners out. `createModellingStoreBackend` is unchanged: it is that factory plus `createStoreyStoreBackend`.
  
  The viewer builds its startup modelling methods with the new factory, because its `bim.store` storey methods already come from its own history-tracked storey adapter, which loads on first use. It also keeps the QuickJS runtime core out of its eager `sandbox` chunk; the runtime now loads with the first script run. Nothing changes at runtime.

- [#10114](https://github.com/LTplus-AG/ifc-lite/pull/10114) [`f31ebfe`](https://github.com/LTplus-AG/ifc-lite/commit/f31ebfed250944df593761201b6809d04ca43c8b) Thanks [@louistrue](https://github.com/louistrue)! - Support equal-pitch roof footprints with arbitrary reflex angles, with coverage and export/reopen checks. Keep unequal pitches at inside corners under an overhang refused.

- [#9896](https://github.com/LTplus-AG/ifc-lite/pull/9896) [`77e8dab`](https://github.com/LTplus-AG/ifc-lite/commit/77e8dabc11c8e001b6822d95a19ee4afefa33308) Thanks [@louistrue](https://github.com/louistrue)! - Recognize supported IfcSlab subtypes in the shared slab extrusion reader used by hosted shaft placement.

- [#9976](https://github.com/LTplus-AG/ifc-lite/pull/9976) [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0) Thanks [@louistrue](https://github.com/louistrue)! - A data store now says what backs it, separately from its schema. `IfcStoreBase.sourceKind` is `'step'` for a parsed STEP file and `'tabular'` for a store a reader built from finished tables (IFCX). `iterateEffectiveEntities` and `countEffectiveEntityTypes` walk the entity table of a `'tabular'` store, where they used to do so only for a store labelled `'IFC5'`. `EffectiveEntitySource` gains `sourceKind` and keeps `schemaVersion` as a deprecated fallback: when `sourceKind` is absent, an `'IFC5'` label still selects the entity table, so a caller that passes the label alone gets the rows it used to get. An explicit `sourceKind` overrules the label. The paths that need STEP records (`export.ifc`, the changes export and its schedule splice, ion upload and its model list, wall joins, hosted openings, stairs and railings, trim/extend, carried joins, curtain walls, remeshing, the IDS worker, the alignment section, the analytic source decoder and registry publishing) refuse a tabular store whatever its schema label. Two sites of the same class still decide by the label alone and are left for a follow-up: the main Export dialog's STEP and merged branches (`ExportDialog.tsx`), and the collab share seed (`share-scope.ts`). Neither is reachable until a reader builds a tabular store under a non-IFC5 label. Loading and exporting STEP and IFCX files is unchanged.
  
  `declareLengthUnitScale` takes the unit's source as an optional third argument, so a reader whose file declares its unit is no longer reported as defaulted.

- [#10226](https://github.com/LTplus-AG/ifc-lite/pull/10226) [`b8a6eb2`](https://github.com/LTplus-AG/ifc-lite/commit/b8a6eb271d723d30895d10b99715dc2b2dd50924) Thanks [@louistrue](https://github.com/louistrue)! - Removing an `IfcStructuralCurveAction` keeps its borrowed load; in loaded files, that load may remain after the action is removed and can be removed separately.

- [#10375](https://github.com/LTplus-AG/ifc-lite/pull/10375) [`f7c35e3`](https://github.com/LTplus-AG/ifc-lite/commit/f7c35e31174a16d997fd5363e678b5859ff1926f) Thanks [@louistrue](https://github.com/louistrue)! - Structural derivation places a curve member on the centroid of an asymmetric section (L, T, U, C, or an exact arbitrary outline) instead of the centre of its bounds, so a derived angle brace no longer sits about 24 mm off the line the authoring tool drew.

- [#10429](https://github.com/LTplus-AG/ifc-lite/pull/10429) [`8eed486`](https://github.com/LTplus-AG/ifc-lite/commit/8eed4868e31bdb5f376373f405a94f20f4238229) Thanks [@louistrue](https://github.com/louistrue)! - Derive uses an L profile's stated `CentreOfGravityInX/Y` (which includes its fillets) for the member axis when it agrees with the computed centroid within 10%; a value that does not agree is ignored, and so is one on a thin angle where an offset from the centre and a distance from the outer edge are within 20% of each other and the stated value cannot say which it is. T, U and C profiles keep the computed centroid.

- [#10152](https://github.com/LTplus-AG/ifc-lite/pull/10152) [`02d151e`](https://github.com/LTplus-AG/ifc-lite/commit/02d151ec5117d5c484f7d4171284b720c4401e52) Thanks [@louistrue](https://github.com/louistrue)! - `editStructuralEntityInStore` accepts `IfcConnectionPointEccentricity`, the `ConnectionConstraint` of a structural member connection, so `EccentricityInX/Y/Z` can be edited. `removeStructuralEntityInStore` still refuses it: remove the relationship that owns it.

- [#10157](https://github.com/LTplus-AG/ifc-lite/pull/10157) [`23dbe53`](https://github.com/LTplus-AG/ifc-lite/commit/23dbe53840ef02091a53afe2b2bd0e5a131a9770) Thanks [@louistrue](https://github.com/louistrue)! - `removeStructuralEntityInStore` now removes shape aspects that describe a removed member's product shape, such as the `VaryingThicknessLocation` aspect `addStructuralSurfaceMemberToStore` copies onto an IFC2X3 `IfcStructuralSurfaceMemberVarying`. Before, they survived and kept the member's shape and topology alive. An aspect of another product's shape is kept.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`41a22de`](https://github.com/LTplus-AG/ifc-lite/commit/41a22de54b9e0a44340b7de08cfe878511bc7acd), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`fc03027`](https://github.com/LTplus-AG/ifc-lite/commit/fc0302759de14482ad4cfa1a4c6d68666d296b49), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`5af1f4b`](https://github.com/LTplus-AG/ifc-lite/commit/5af1f4bd53d22d354bc5a01fcae14231c83b83a5), [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`f549c19`](https://github.com/LTplus-AG/ifc-lite/commit/f549c1931835922b866b9a32f095f10af8376b9a), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`46c2836`](https://github.com/LTplus-AG/ifc-lite/commit/46c2836224d8bcbaec3080fd06cb34a1208b1d4a), [`8ac4b63`](https://github.com/LTplus-AG/ifc-lite/commit/8ac4b630e17e53b892c144d27f1da9a7c93f70e1), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`99340ce`](https://github.com/LTplus-AG/ifc-lite/commit/99340cef8f61ef400c62437d51c7c78bd5507799), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/export@4.14.0
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/geometry@8.2.0

## 5.1.3

### Patch Changes

- [#8167](https://github.com/LTplus-AG/ifc-lite/pull/8167) [`3b86b72`](https://github.com/LTplus-AG/ifc-lite/commit/3b86b727288b4d53851b5dd1588d252009c3abff) Thanks [@louistrue](https://github.com/louistrue)! - `extractGridAxesForStorey` now returns each grid axis's ends in authored order: an `IfcGridAxis` with `SameSense = .F.` has its start and end swapped, so `a` is the authored start. The order is decided by one internal helper, `readGridAxisEnds`, which `addColumnOnGridToStore` and the viewer's native-grid certification share. The curve's own `IfcTrimmedCurve.SenseAgreement` is still not read.
- Updated dependencies [[`5943cc2`](https://github.com/LTplus-AG/ifc-lite/commit/5943cc28d1b3725ca84dd4d9e7f3e60e867f9fac), [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243), [`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0), [`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650)]:
  - @ifc-lite/export@4.13.3
  - @ifc-lite/geometry@8.1.0
  - @ifc-lite/parser@9.9.0

## 5.1.2

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/export@4.13.0

## 5.1.1

### Patch Changes

- [#7805](https://github.com/LTplus-AG/ifc-lite/pull/7805) [`b2d6a29`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6a29145d58f6fbc77dbdc2b0e1c2c5a3b6577) Thanks [@louistrue](https://github.com/louistrue)! - LandXML-to-IFC accepts a profile CircCurve whose declared length is written to three decimals, with the same rule `rust/landxml` applies: `max(1e-6·L, min(5e-4, 2e-4·L))` against the arc or horizontal length, replacing the flat 1 cm. A centimetre of disagreement on a long curve is now refused too.

- [#7825](https://github.com/LTplus-AG/ifc-lite/pull/7825) [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241) Thanks [@louistrue](https://github.com/louistrue)! - One `PlacementRelTo` chain walker for TypeScript. `@ifc-lite/data` now exports `walkPlacementChain` (iterative, visited set, no depth cap), pinned to the Rust resolver by shared vectors in `rust/geometry/tests/fixtures/placement_chain_vectors.json`. The placement walkers in `create` (storey chain, storey frame, element transform frames, host geometry frame), `export` (anonymised-export root finder, LOD0 world matrices), `cli` (`--storey` selection) and the viewer (compare world placement, storey elevation) now use it, so a legal chain longer than the old 64/128/256/10 000-link caps resolves instead of being dropped, and a cycle is refused everywhere. `extractPlacementElevation` promotes a 2D `Location` to z = 0 like the Rust reader.

- [#7597](https://github.com/LTplus-AG/ifc-lite/pull/7597) [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63) Thanks [@louistrue](https://github.com/louistrue)! - Keep a PAGE directive's apostrophe operand (`'Para \S\' 5'`) inside its STEP string in the CLI's extract, subset, validate and mutate scanners, the cost-removal reference guard, group-graph reference reads and list parsing. They closed the string at the operand, which dropped real references, shifted argument slots and read `#N` text as a reference.
  
  The geometry content hash (Rust, shipped in `@ifc-lite/wasm`) also walks STEP strings by the shared rule, so a record holding a PAGE-operand literal hashes the same as its equivalent text.

- [#7704](https://github.com/LTplus-AG/ifc-lite/pull/7704) [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets linked through `IfcRelDefinesByProperties.RelatingPropertyDefinition` written as the typed `IFCPROPERTYSETDEFINITIONSET(([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#22](https://github.com/LTplus-AG/ifc-lite/issues/22)))` are now read, so the viewer's property panel and IDS validation show them like the CSV, JSON and IFCX exports already do ([#7681](https://github.com/LTplus-AG/ifc-lite/issues/7681)). `@ifc-lite/parser` exports `propertyDefinitionRefsOfValue`, the reader for an already decoded attribute 5 (a single reference, a bare set or the typed set), and `propertyDefinitionsInModel`, which keeps only the members that name a property definition of the model; a set that repeats a member (`([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`) no longer adds its relationship twice. Native current type quantities no longer become unavailable for a whole file because one relationship names a set. In `@ifc-lite/create`, duplicating an element now copies the property and quantity sets it is linked to through such a set, and keeps the set as `(#a,#b)` on the copy, never writing a stray number or a non-definition member as a reference.
- Updated dependencies [[`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`2143db2`](https://github.com/LTplus-AG/ifc-lite/commit/2143db224f0ab1b79469af1515f7ec9d671c8429), [`b0b670f`](https://github.com/LTplus-AG/ifc-lite/commit/b0b670f0cfd704ceb7c78a622f5730d0cd9510de), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`2344a55`](https://github.com/LTplus-AG/ifc-lite/commit/2344a5577e5efad5fd1be92f8049dbbda563e298), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f), [`4f31972`](https://github.com/LTplus-AG/ifc-lite/commit/4f3197201f5f89e332564a12b8d8fae02a671468), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`8bc1176`](https://github.com/LTplus-AG/ifc-lite/commit/8bc11763c0fe3e673a819b8345e207d7a5f8ba4f), [`c53cfaa`](https://github.com/LTplus-AG/ifc-lite/commit/c53cfaa3a2034638f4c4ab40f7674b29e0528fed), [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`61d2092`](https://github.com/LTplus-AG/ifc-lite/commit/61d209288c1b117d405628ead302d0ee700bd2a0), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419)]:
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/geometry@7.9.0
  - @ifc-lite/export@4.12.0
  - @ifc-lite/encoding@2.4.0

## 5.1.0

### Minor Changes

- [#7346](https://github.com/LTplus-AG/ifc-lite/pull/7346) [`7541089`](https://github.com/LTplus-AG/ifc-lite/commit/75410892ca2671ef1cc356258eb342cd6e896d12) Thanks [@louistrue](https://github.com/louistrue)! - `updateGroupInStore` now refuses complete membership replacement when a group has typed `RelatedObjectsType` assignments or several assignment relationships with distinct OwnerHistory, Name or Description, instead of merging their meanings into one relationship. Such groups can still be read and safely removed. The viewer Assistant can review generic IfcGroup create, update and remove proposals from attached selection evidence, apply them through the native owner with one Undo, and reports complete Group facts that exceed the transport budget as unavailable rather than truncating them. Selection evidence and attachments skip the whole-model Group graph when the selection touches no exact IfcGroup: they carry bounded create-only facts (`scope: "no-group-context"`, from `readGroupCreateEvidenceInStore` in `@ifc-lite/create`), and review still checks the complete graph. Models over the graph's entity budget are refused on both paths before any record is decoded; the per-record budget refuses a source record when its export text is measured.

### Patch Changes

- Updated dependencies [[`10825f8`](https://github.com/LTplus-AG/ifc-lite/commit/10825f80a10a5fe2e7e8622f9e51b5fede830219), [`b20cb40`](https://github.com/LTplus-AG/ifc-lite/commit/b20cb40c5e40395a4676c038000ad2a004768886), [`7754c19`](https://github.com/LTplus-AG/ifc-lite/commit/7754c19b41179e4fde123e7427cea29fbb36aa89)]:
  - @ifc-lite/parser@9.4.0
  - @ifc-lite/export@4.11.0

## 5.0.0

### Major Changes

- [#6646](https://github.com/LTplus-AG/ifc-lite/pull/6646) [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7) Thanks [@louistrue](https://github.com/louistrue)! - Validate persisted grid intersections against one live owning grid before emitting IFC records. File-backed axes now require the paired source store read context as the fourth argument to gridIntersectionPlacement; mixed or ambiguous grid owners, same-row axes, deleted axes, and invalid grid placement references refuse. Generic emission preserves valid curved and radial axes. Overlay-only grids remain supported without a source context.
  
  Add addColumnOnGridToStore to emit columns bound to persistent IfcGridPlacement graphs. The linear binding consumer revalidates the crossing, native units, height and section heading atomically before emitting the whole graph.

### Minor Changes

- [#6753](https://github.com/LTplus-AG/ifc-lite/pull/6753) [`982e622`](https://github.com/LTplus-AG/ifc-lite/commit/982e6223df02269a76582e6a4b81c665dad2532a) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic selection copying and the viewer array placement planner with loaded-model consumers. Bound carried-product work independently of the existing root count, traverse assemblies without call-stack recursion, and refuse unsupported parent placement frames before accepting projected movement.

- [#7219](https://github.com/LTplus-AG/ifc-lite/pull/7219) [`08b2a8e`](https://github.com/LTplus-AG/ifc-lite/commit/08b2a8e4874398884e6a1cf0cb2834c6b2cbc999) Thanks [@louistrue](https://github.com/louistrue)! - Expose the shared native linear profile frame consumed by beam/member builders and reviewed viewer section ghosts.

- [#7332](https://github.com/LTplus-AG/ifc-lite/pull/7332) [`0974706`](https://github.com/LTplus-AG/ifc-lite/commit/097470699749b6ebe6494ec280a59eb5882874e2) Thanks [@louistrue](https://github.com/louistrue)! - Allow completeness-sensitive relationship reads to inventory malformed relating targets without changing default assignment or explicit-unset semantics.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical native mesh and storey-frame adapters consumed by the MCP Room geometry provider.

- [#6761](https://github.com/LTplus-AG/ifc-lite/pull/6761) [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849) Thanks [@louistrue](https://github.com/louistrue)! - Expose native mesh alignment through one shared atomic planner for viewer, SDK, sandbox and MCP.

- [#6666](https://github.com/LTplus-AG/ifc-lite/pull/6666) [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic loaded-model creation for the existing eight ordinary builders across viewer, SDK and the MCP headless backend. Public MCP flows can create the four kinds exposed by existing element-spec nodes: wall, column, beam and slab, with complete recorded undo. Late creation refusals retain all prior records and leave no helper entities. Preserve existing placement and owner-history defaults, and include the IFC2X3 slab PredefinedType attribute in saved records.

- [#6758](https://github.com/LTplus-AG/ifc-lite/pull/6758) [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0) Thanks [@louistrue](https://github.com/louistrue)! - Expose shared native Room planning and atomic command operations to SDK hosts. Await asynchronous SDK channel results before structured cloning, and share the viewer's native layout cache and Undo history. Room Update rejects malformed wire ID lists, including sparse arrays, before model resolution or native preparation. Responses that cannot be structured-cloned now return the canonical error envelope instead of leaving channel requests to time out.

- [#7325](https://github.com/LTplus-AG/ifc-lite/pull/7325) [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7) Thanks [@louistrue](https://github.com/louistrue)! - Share complete current native room populations between AutoAll preparation and review, including spaces without readable geometry. Keep unavailable coverage distinct from an empty plan.

- [#6710](https://github.com/LTplus-AG/ifc-lite/pull/6710) [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb) Thanks [@louistrue](https://github.com/louistrue)! - Add optional SDK and loaded-model MCP stair and railing authoring, with atomic tracked replacement and unique stair assembly removal. Reuse canonical builders and retain prior model work when creation or ownership checks refuse a replacement.

- [#7386](https://github.com/LTplus-AG/ifc-lite/pull/7386) [`faf3084`](https://github.com/LTplus-AG/ifc-lite/commit/faf3084dbd0f40a0dafa49bb06c55f8c1be40a7f) Thanks [@louistrue](https://github.com/louistrue)! - Add transactional same-identity storey reassignment with canonical world-frame preservation and explicit dependency/ownership admission. Expected plans pin both storey EXPRESS IDs and GlobalIds so reviewed identity replacements refuse without writes.

- [#7345](https://github.com/LTplus-AG/ifc-lite/pull/7345) [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2) Thanks [@louistrue](https://github.com/louistrue)! - Add source- and Root-pinned generic IfcGroup creation, complete membership
  replacement, and safe removal through one canonical native graph owner. SDK,
  CLI and sandbox hosts share the same lifecycle; the viewer records one Undo.

- [#6757](https://github.com/LTplus-AG/ifc-lite/pull/6757) [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9) Thanks [@louistrue](https://github.com/louistrue)! - Expose atomic loaded-model Copy, Array, Move, Rotate, Size, Wall Endpoints, Split and Trim/Extend through the canonical viewer cores and public MCP tools.

### Patch Changes

- [#6744](https://github.com/LTplus-AG/ifc-lite/pull/6744) [`036f227`](https://github.com/LTplus-AG/ifc-lite/commit/036f227605f10d686c8300b1fb5bd95db350df0a) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical IFC placement, unit, profile and storey readers with the viewer to prepare command parity for [#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232).

- [#7308](https://github.com/LTplus-AG/ifc-lite/pull/7308) [`9aa09ce`](https://github.com/LTplus-AG/ifc-lite/commit/9aa09cedcea3b146e7b91922bf07603d440e0f5c) Thanks [@louistrue](https://github.com/louistrue)! - Read current storey plan frames through canonical effective metadata when a mutation view is supplied. Preserve source-only reads; live workplanes and authored fallback previews refuse unreadable or oversized placement chains instead of using stale source coordinates.

- [#7368](https://github.com/LTplus-AG/ifc-lite/pull/7368) [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical schema entity-name lookup and explicit operation snapshots for native Group graphs while preserving mutable public registries, ordered first matches, and current schema-specific metadata.

- [#6745](https://github.com/LTplus-AG/ifc-lite/pull/6745) [`5d3e14f`](https://github.com/LTplus-AG/ifc-lite/commit/5d3e14febefe47f9967efdbb130a6a236c64110f) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical wall readers and hosted opening refit helpers with the viewer for [#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232).
  
  Hosted resize planners report safe refusal when canonical unit conversion overflows, preserving their outcome contracts without writing invalid geometry.

- [#6747](https://github.com/LTplus-AG/ifc-lite/pull/6747) [`c61932d`](https://github.com/LTplus-AG/ifc-lite/commit/c61932d4a9d85efe1b0f817a5274a115f0571ee3) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical slab, split eligibility, metadata and identity helpers with the viewer for [#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232).

- [#6748](https://github.com/LTplus-AG/ifc-lite/pull/6748) [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9) Thanks [@louistrue](https://github.com/louistrue)! - Share effective affected-product and ownership planning for canonical viewer transforms ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).
  
  Recognize IfcOpeningStandardCase through canonical IFC type classification when expanding shape-edit remesh dependencies, including overlay creations and retypes.

- [#6751](https://github.com/LTplus-AG/ifc-lite/pull/6751) [`155404e`](https://github.com/LTplus-AG/ifc-lite/commit/155404e8d9aff9be723f8e74612aded08018ab49) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic identity-preserving wall, linear and slab splitting with the viewer, including metadata and hosted cuts ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). Preserve the effective placement parent and section basis when splitting columns, beams and members, including tilted axes and section roll. Encode source metadata memberships as IFC references on export and retain existing same-name target property/quantity sets.

- [#6672](https://github.com/LTplus-AG/ifc-lite/pull/6672) [`90163b6`](https://github.com/LTplus-AG/ifc-lite/commit/90163b66a472635d8ee314db4cd430fde0eb324a) Thanks [@louistrue](https://github.com/louistrue)! - Support the six existing type/material SDK methods on loaded MCP models through the shared schema-aware factory, with one public Undo operation per call and live IFC2X3 owner-history resolution.
  
  Validate every material layer and layer-set schema field before creating helpers, so late unsupported attributes leave the overlay, journal and allocator unchanged. Metre dimensions, schema declarations and existing SDK anchor policies are retained.

- [#6752](https://github.com/LTplus-AG/ifc-lite/pull/6752) [`0256886`](https://github.com/LTplus-AG/ifc-lite/commit/0256886c10ec0a1dd81eded6f8e6f57914727d68) Thanks [@louistrue](https://github.com/louistrue)! - Share strict trim and extend planning and atomic commits with the viewer, preserving hosted cuts and wall joins ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).

- [#6748](https://github.com/LTplus-AG/ifc-lite/pull/6748) [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9) Thanks [@louistrue](https://github.com/louistrue)! - Refuse non-finite derived transform coordinates and unit-converted lengths atomically while preserving representable large conversions.

- [#7253](https://github.com/LTplus-AG/ifc-lite/pull/7253) [`93b69a1`](https://github.com/LTplus-AG/ifc-lite/commit/93b69a18804887bd0f187847af1a39f612a96e4d) Thanks [@louistrue](https://github.com/louistrue)! - Preserve effective live and edited source property and quantity sets when native split and copy create sibling products. Keep generated same-name metadata authoritative and use current overlays so deleted or undone sets are not resurrected. Bound aggregate metadata cloning work with an explicit atomic refusal.

- [#6746](https://github.com/LTplus-AG/ifc-lite/pull/6746) [`3eb0418`](https://github.com/LTplus-AG/ifc-lite/commit/3eb041838ce4a55e74dc50db212124be6458e421) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical linear element and slab frame geometry readers with the viewer for [#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232).
  
  Refuse finite linear-axis components whose magnitude cannot be represented, preserving the unit-axis contract used by split geometry. Large representable axes remain supported.

- [#7185](https://github.com/LTplus-AG/ifc-lite/pull/7185) [`f43d101`](https://github.com/LTplus-AG/ifc-lite/commit/f43d101f55d5312bc8ab3b0483899d18e19d3500) Thanks [@louistrue](https://github.com/louistrue)! - Prevent native effective relationship reads on source-empty transported models from recovering source records through a retained byte-reader closure. Suppress indexed superseded source relationships for native spatial authoring instead of trusting their original graph endpoints. Complete authored relationships remain readable; read-only viewer rows explicitly distinguish original source evidence from unavailable current membership.

- [#6778](https://github.com/LTplus-AG/ifc-lite/pull/6778) [`85a7a14`](https://github.com/LTplus-AG/ifc-lite/commit/85a7a14f2d7dfba9373d57540bef570a3adac918) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the existing placement parent when splitting joined walls, retaining native geometry and join relations in nested or absolute frames.

- [#6756](https://github.com/LTplus-AG/ifc-lite/pull/6756) [`b3a9913`](https://github.com/LTplus-AG/ifc-lite/commit/b3a991363d5b5f79cec77901a1ff870635214a95) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic Room creation, outline updates and native layout split/merge writes with the viewer. Preserve source identity and metadata, and refuse shared source solids before rewriting geometry.

- [#6755](https://github.com/LTplus-AG/ifc-lite/pull/6755) [`c1a4ede`](https://github.com/LTplus-AG/ifc-lite/commit/c1a4ede360aeab837709b9731940092e1c42d962) Thanks [@louistrue](https://github.com/louistrue)! - Share the viewer’s native Room wall mesh decoder, footprint and storey frame helpers without a second headless geometry algorithm.

- [#6754](https://github.com/LTplus-AG/ifc-lite/pull/6754) [`778bc74`](https://github.com/LTplus-AG/ifc-lite/commit/778bc74ce22572346ed54e3891bb2ad0689e7774) Thanks [@louistrue](https://github.com/louistrue)! - Share native Room layout, candidate and occupancy policy with the viewer, retaining its history-aware edited layouts.

- [#7305](https://github.com/LTplus-AG/ifc-lite/pull/7305) [`2ea1c5d`](https://github.com/LTplus-AG/ifc-lite/commit/2ea1c5d9c708b5fcbd065e938d72769df3e3483a) Thanks [@louistrue](https://github.com/louistrue)! - Read native grid axis tags and curves through the same effective named/positional entity reader as grid-bound column creation, preserving lightweight positional-only overlay readers.

- [#6761](https://github.com/LTplus-AG/ifc-lite/pull/6761) [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849) Thanks [@louistrue](https://github.com/louistrue)! - Allow stationary Align targets to retain joined or hosted references while preserving selected endpoint constraints.

- [#7317](https://github.com/LTplus-AG/ifc-lite/pull/7317) [`c373aef`](https://github.com/LTplus-AG/ifc-lite/commit/c373aef5680a2fafc8b270c0040ed97aeeaa5838) Thanks [@louistrue](https://github.com/louistrue)! - Read current named and positional native placement references through one canonical effective metadata reader for split snapshots and writers. Preserve source-reader callbacks, reject deleted or cyclic placement leaves, and keep native placement directions consistent with full expected geometry.

- [#6710](https://github.com/LTplus-AG/ifc-lite/pull/6710) [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb) Thanks [@louistrue](https://github.com/louistrue)! - Refuse unsupported product classes and ordinary aggregate roots before atomic element replacement prepares placement or changes the source graph.

- [#7316](https://github.com/LTplus-AG/ifc-lite/pull/7316) [`f445a8e`](https://github.com/LTplus-AG/ifc-lite/commit/f445a8eb625428e0fb25dac938f7453b5f74e333) Thanks [@louistrue](https://github.com/louistrue)! - Reuse the canonical current placement read for native transform planning and reviewed placement evidence, including carried hosted members, without changing carrier writes. Native frame planning consumes the shared effective placement reader, including current named references and positional precedence.

- [#6750](https://github.com/LTplus-AG/ifc-lite/pull/6750) [`3a6219b`](https://github.com/LTplus-AG/ifc-lite/commit/3a6219b5ce66df70f272e770b7cedf5041c91ad4) Thanks [@louistrue](https://github.com/louistrue)! - Share strict wall and element dimension writers, hosted cut refits and endpoint edits with the viewer ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).
- Updated dependencies [[`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/geometry@7.8.0
  - @ifc-lite/export@4.10.0
  - @ifc-lite/data@6.2.0

## 4.0.0

### Major Changes

- [#6531](https://github.com/LTplus-AG/ifc-lite/pull/6531) [`ff2d452`](https://github.com/LTplus-AG/ifc-lite/commit/ff2d452d8a85a1306fc984dc7b8283c48dd706fc) Thanks [@louistrue](https://github.com/louistrue)! - Validate space classification against its IFC schema before writing and keep Pset_SpaceCommon.IsExternal consistent with EXTERNAL spaces.
  
  The surviving addSpaceToStore API now refuses schema-invalid classification values and USERDEFINED spaces without ObjectType before any write. This widens its runtime error contract; the major release makes that change explicit to existing callers.

- [#6511](https://github.com/LTplus-AG/ifc-lite/pull/6511) [`b0617b5`](https://github.com/LTplus-AG/ifc-lite/commit/b0617b5306f4562b2a635ae2f6325297e51d55d3) Thanks [@louistrue](https://github.com/louistrue)! - New `extractGridAxesForStorey` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)): the design-grid axes that apply to a storey, in storey-local metres. It reads the IfcGrids contained in the storey or in any spatial ancestor (building, site), from the file and from grids authored this session, through the same overlay-aware reader as `extractWallSegmentsForStorey`. Each axis carries its grid, canonical `AxisTag` and U/V/W family; straight polyline axes and IfcTrimmedCurve-over-IfcLine axes are read, bent polylines and other curves are counted in `skippedAxes`.
  
  Grid, wall and hosted planar frame reads share the canonical strict placement reader: omitted optional directions retain IFC defaults, while explicit unreadable, degenerate or incomplete directions and non-horizontal frames are refused on every required placement hop. Shared ancestor frames cancel when converting to storey-local coordinates. Grid axes skipped because their frame cannot be read are counted in `skippedAxes`.
  
  Breaking change: existing wall, storey-plan and space readers now refuse malformed or incomplete required placement frames instead of returning default or partial coordinates. Callers must handle these refusals when upgrading; valid frames and canceled shared ancestors retain their previous coordinates.
  
  Trimmed line axes require a readable 2D `IfcLine` basis, including a typed `IfcVector`, nonzero `IfcDirection` and finite positive `Magnitude`, even when trimmed by points. Parameter trims normalize the direction and apply its vector magnitude once; unreadable bases and nonfinite endpoints are counted in `skippedAxes`.
  
  A grid without `ObjectPlacement` uses identity only when its readable storey also omits `ObjectPlacement`. Unplaced grids on placed or unreadable storeys are counted in `skippedAxes`.

- [#6541](https://github.com/LTplus-AG/ifc-lite/pull/6541) [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical atomic wall joins through SDK, sandbox and MCP. Protect hosted cuts at joined end faces and use shared compound recording to restore complete earlier overlay graphs in one undo.
  
  The SDK backend contract now requires `StoreBackendMethods.joinWalls`. Third-party backends must implement this method when upgrading.
  
  `joinWallsInStore` now refuses unreadable hosted opening geometry and cuts that would extend beyond either joined end face. These calls previously succeeded, so callers must handle the expanded runtime error contract when upgrading `@ifc-lite/create`.

### Minor Changes

- [#6466](https://github.com/LTplus-AG/ifc-lite/pull/6466) [`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f) Thanks [@louistrue](https://github.com/louistrue)! - A profiled beam, column or member that the wasm re-mesh leaves without a mesh now falls back to a box the size of its section's bounding box. Before, it was drawn from its missing `Width`/`Height`. `@ifc-lite/create` exports `profileSectionExtent` for this ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).

- [#6503](https://github.com/LTplus-AG/ifc-lite/pull/6503) [`495591f`](https://github.com/LTplus-AG/ifc-lite/commit/495591f97d5c6328bf122b1ed0940149f91d25f8) Thanks [@louistrue](https://github.com/louistrue)! - Copy, paste and array in the Model workspace ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232) C3). Ctrl+C copies the selected elements, Ctrl+V pastes them at the cursor (snapped) on the current storey and Ctrl+Shift+V pastes them in place, so a copy moves to another storey by switching storey first. Array (rail, Shift+A) repeats the selection in a row (spacing, or fit to the clicked distance) or around a centre. Every paste and every array is one undo step. Copies get fresh GlobalIds, and the openings, doors and windows of a copied wall come with it, with new void and fill relationships. `@ifc-lite/create` exports `copyProductInStore`, `createCopyContext`, `copyRefusal` and `productStoreyOrigin` for this. `resolveDuplicateSource` now reads elements created in the session and writes the duplicate's Representation as a reference, where a duplicate of a file element used to carry it as a bare number.

- [#6510](https://github.com/LTplus-AG/ifc-lite/pull/6510) [`9eeefec`](https://github.com/LTplus-AG/ifc-lite/commit/9eeefec2d62444f6fbb61c7f5ea1a42713e76fe3) Thanks [@louistrue](https://github.com/louistrue)! - Copying an assembly (an IfcStair with its flights, a curtain wall with its plates and members, anything with IfcRelAggregates parts) now copies the parts too, at every depth, with the aggregation re-created and fresh GlobalIds. A part on its own is refused: it is copied with its assembly. `CopyProductResult` gains `partIds`. A copy whose placement chain does not reach its storey's placement is now refused instead of guessed, so the committed copy always lands where the preview shows it ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232) C3).

- [#6539](https://github.com/LTplus-AG/ifc-lite/pull/6539) [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic hosted placement between viewer, SDK and MCP. Refuse wall cuts that do not fit, overlap source or overlay openings, or have unreadable geometry; measure mapped opening bounds and undo complete MCP placements in one operation. Explicit unreadable placement axes and incomplete body/profile references are refused rather than replaced by default or partial bounds.

- [#6535](https://github.com/LTplus-AG/ifc-lite/pull/6535) [`c380322`](https://github.com/LTplus-AG/ifc-lite/commit/c3803226a6a6b11fd23e1472ae5f54d7c4ebc083) Thanks [@louistrue](https://github.com/louistrue)! - Preserve supported wall cuts at unchanged endpoints when resizing an axis, sharing the calculation between the canonical writer and Trim/Extend preview.

- [#6476](https://github.com/LTplus-AG/ifc-lite/pull/6476) [`6acbc17`](https://github.com/LTplus-AG/ifc-lite/commit/6acbc17f88aa58baf5d8f258582b41fc4b6ca094) Thanks [@louistrue](https://github.com/louistrue)! - Add `hostPlanFrame` and `readHostedFill`: live reads of a host wall's placement frame on its storey and of where an opening (or the door or window filling it) sits in its host (Offset along the wall, Sill), through the mutation overlay. They back the viewer's hosted door, window and opening placement ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).
  
  Add `placedBodyExtent`: a product's Body extent in its parent placement's frame (for an opening, its cut in the host's frame, whatever its profile or orientation).

- [#6495](https://github.com/LTplus-AG/ifc-lite/pull/6495) [`ba5b8c0`](https://github.com/LTplus-AG/ifc-lite/commit/ba5b8c0de4cf957001cae181b4e1201ce5c86136) Thanks [@louistrue](https://github.com/louistrue)! - New in-store builders `addCurtainWallToStore` and `addGridToStore` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). `addCurtainWallToStore` writes an IfcCurtainWall along a straight base line that aggregates its real parts: IfcMember mullions and transoms and IfcPlate panels, laid out on a regular or explicit U/V grid. Member sections come from the shared profile factory, and the panel thickness is a parameter. `curtainWallLayout` returns the same layout without emitting anything. `addGridToStore` writes an IfcGrid on a storey with tagged U, V and optional W IfcGridAxis axes. `rectangularGridAxes` builds the usual numbered and lettered axes. `gridIntersectionPlacement` writes the IfcGridPlacement that puts an element on the intersection of two grid axes. All of them lay out their attributes for the anchor's schema (IFC2X3, IFC4, IFC4X3) and refuse IFC5.

- [#6465](https://github.com/LTplus-AG/ifc-lite/pull/6465) [`20c9c90`](https://github.com/LTplus-AG/ifc-lite/commit/20c9c90a658d6d62a544c72ef39e28de2baeac34) Thanks [@louistrue](https://github.com/louistrue)! - `addBeamToStore`, `addColumnToStore` and `addMemberToStore` take an optional `Profile` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)): I, L, T, U, C, circle, rectangular hollow or circular hollow, built by the new shared `emitProfileSection` factory. The Width x Height (or Width x Depth) rectangle stays the default, so existing callers are unchanged. The profile's attributes are laid out for the anchor's schema (IFC2X3, IFC4, IFC4X3), and IFC5 is refused.

- [#6466](https://github.com/LTplus-AG/ifc-lite/pull/6466) [`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f) Thanks [@louistrue](https://github.com/louistrue)! - New in-store builders `addStairToStore` and `addRailingToStore` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). `addStairToStore` writes an IfcStair that aggregates an IfcStairFlight with its risers and treads. The flight body is one extruded stepped profile, with an optional waist along the pitch. `addRailingToStore` writes an IfcRailing along a polyline path: a swept circular handrail with posts at each vertex and, optionally, at a set spacing. Both lay out their attributes for the anchor's schema (IFC2X3, IFC4, IFC4X3) and refuse IFC5.

- [#6538](https://github.com/LTplus-AG/ifc-lite/pull/6538) [`7dda95f`](https://github.com/LTplus-AG/ifc-lite/commit/7dda95f8b39222dc25479c0037b3b806fce24cbb) Thanks [@louistrue](https://github.com/louistrue)! - Support an explicit root Name when copying and expose the source-product mapping on copy results so consumers can render and resolve properties for copied assembly parts, openings and fillings without reconstructing relationships.

- [#6582](https://github.com/LTplus-AG/ifc-lite/pull/6582) [`ea8af2c`](https://github.com/LTplus-AG/ifc-lite/commit/ea8af2cefcc4074b2ffd133eddb22f03e34a2a87) Thanks [@louistrue](https://github.com/louistrue)! - Add atomic hosted-opening reanchoring and rehosting with fresh placements, preserving shared source points and placements during host-origin edits and wall splits.

- [#6496](https://github.com/LTplus-AG/ifc-lite/pull/6496) [`003f4ff`](https://github.com/LTplus-AG/ifc-lite/commit/003f4ff7fdc12ab92d601811792baa71b997a3ff) Thanks [@louistrue](https://github.com/louistrue)! - The Room tool ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232) M4) now does everything Space Sketch did. Its new Edit mode reshapes the storey's room layout in the plan and in 3D: drag a corner and every room that shares it follows, cut a room between two points on its outline, merge two rooms across the wall between them, remove a corner, or Clean up loose walls and nodes. Each edit rewrites the rooms it touches as one undo step, and undo and redo bring the layout back with them. Under More, Footprint makes one room over the storey's whole outline (an L-shaped plan stays an L), Auto on every storey fills the whole building in one undo step, the corner weld closes walls that meet with a small gap, and Show leaks marks the walls that enclose nothing and the wall ends that touch nothing.
  
  `existingSpaceFootprintsByStorey` returns each existing IfcSpace's footprint as a ring: a faceted space (a triangulated or polygonal face set, or a faceted brep) is outlined by its up-facing faces instead of returned as an unordered cloud of its vertices, and a space authored in the session of a millimetre model is scaled to metres like a parsed one. The new `existingSpaceFootprintEntriesByStorey` also names the space each footprint belongs to.

- [#6571](https://github.com/LTplus-AG/ifc-lite/pull/6571) [`1b1ea38`](https://github.com/LTplus-AG/ifc-lite/commit/1b1ea389250d7f0437ae522f0bad893b2c362eed) Thanks [@louistrue](https://github.com/louistrue)! - Add atomic occurrence-only hosted size and position editing with shared fit and overlap validation, preserving mapped source geometry and other type instances.

- [#6468](https://github.com/LTplus-AG/ifc-lite/pull/6468) [`a02add5`](https://github.com/LTplus-AG/ifc-lite/commit/a02add592587ce018ecbfbdda3a08245f7664ff1) Thanks [@louistrue](https://github.com/louistrue)! - Wall joins. `computeWallJoin` works out L-corner, T and in-line butt joins between two straight walls at any angle, with any thickness, alignment or offset. One wall runs through, and the other is trimmed or extended so the two bodies meet with no overlap and no gap. `applyWallJoinToStore` writes a join onto two in-store walls: it rewrites each body profile and Axis, leaves the placements in place, and adds an `IfcRelConnectsPathElements` (ATSTART/ATEND/ATPATH). The relationship is also available on its own as `addRelConnectsPathElementsToStore`. `addWallToStore` takes `Alignment`, `Offset`, `StartCut` and `EndCut`. With `Axis: true` it also writes an `Axis` representation (`Curve2D` IfcPolyline) beside the Body. Every joined wall ends up with one, including the through wall of a T, which keeps its body and only gains an Axis if it had none. A square end stays an IfcRectangleProfileDef, and a slanted end becomes a four-point IfcArbitraryClosedProfileDef. The join and `IfcRelConnectsPathElements` builders write IFC2X3, IFC4 and IFC4X3 and refuse IFC5/IFCX. `addWallToStore` keeps accepting IFCX-sourced models, which the viewer draws from parameters. The shared schema gate behind `addMaterialToStore`, `addMaterialLayerSetToStore`, `addMaterialLayerSetUsageToStore` and `addElementTypeToStore` now refuses IFCX, and any schema other than IFC2X3/IFC4/IFC4X3, by name ("authoring IFCX models is not supported"). These builders already threw on IFCX before this change, through the registry lookup's "no codegen-generated registry" error, so what callers accept is unchanged. Only the error message is new.

- [#6519](https://github.com/LTplus-AG/ifc-lite/pull/6519) [`e3b5f98`](https://github.com/LTplus-AG/ifc-lite/commit/e3b5f98fd6dadb605fea49521eb290b9b5abc704) Thanks [@louistrue](https://github.com/louistrue)! - Walls joined in the Model workspace ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). `@ifc-lite/create` reads walls back (`readWallJoinTarget`, `readWallJoinRels`), joins two walls that are already in the store and replaces a pair's existing `IfcRelConnectsPathElements` instead of adding a second (`joinWallsInStore`), and moves wall ends with their joins following (`reshapeWallsInStore`: a dragged corner takes the walls joined there along, every join that touches a moved wall is cut again, a join whose walls no longer meet is removed). **Behaviour change:** `addWallToStore` now writes an `Axis` representation by default, so a wall built without an `Axis` option gains a second `IfcShapeRepresentation`; pass `Axis: false` to keep the body-only wall. In the viewer, chained `wall.place` writes an L at every corner and where the loop closes and a T where a wall ends on another's path, `wall.moveEndpoint` drags a shared corner with both walls, and resize, wall thickness and split keep the Axis and the joins current, each in one undo step.

- [#6586](https://github.com/LTplus-AG/ifc-lite/pull/6586) [`9d09f9f`](https://github.com/LTplus-AG/ifc-lite/commit/9d09f9fafb8100f995574d2629c7d1f466125225) Thanks [@louistrue](https://github.com/louistrue)! - Read and edit canonical straight stair-flight dimensions atomically through the Model inspector, preserving the held foot, shared source geometry and styles.

### Patch Changes

- [#6589](https://github.com/LTplus-AG/ifc-lite/pull/6589) [`9e2f15b`](https://github.com/LTplus-AG/ifc-lite/commit/9e2f15b9dd46403cc9b06bb882ee3f5c2b16f014) Thanks [@louistrue](https://github.com/louistrue)! - Carry slab openings to their split piece without changing their world position or shared source placements. Refuse crossing or unreadable cuts atomically, and restore the complete split with one Undo.
- Updated dependencies [[`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4)]:
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/parser@9.2.0

## 3.2.0

### Minor Changes

- [#6237](https://github.com/LTplus-AG/ifc-lite/pull/6237) [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653) Thanks [@louistrue](https://github.com/louistrue)! - Author openings and wall-hosted doors and windows into a loaded model. `@ifc-lite/create` adds `addOpeningToStore` (an `IfcOpeningElement` plus `IfcRelVoidsElement` cut into an existing `IfcWall` or `IfcSlab`, relative to the host's placement, with the cut depth taken from the host's Body thickness by default), `addHostedDoorToStore` and `addHostedWindowToStore` (the opening plus an `IfcDoor` or `IfcWindow` placed in it and linked by `IfcRelFillsElement`), and `resolveHostAnchor`, which reads the host's placement, storey and body bounds from the file and the mutation overlay. Scripts reach them as `bim.store.addOpening`, `bim.store.addHostedDoor` and `bim.store.addHostedWindow` in the SDK, the CLI, the viewer and the sandbox. MCP throws for these, as it does for the other builders. The exported file meshes with the void cut into the host wall.

- [#6243](https://github.com/LTplus-AG/ifc-lite/pull/6243) [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e) Thanks [@louistrue](https://github.com/louistrue)! - Author type objects and materials into a loaded model.
  
  `@ifc-lite/create` adds:
  - `addElementTypeToStore`: any `IfcElementType` subtype, with its attribute layout and enumeration values read from the model's schema, so IFC2X3, IFC4 and IFC4X3 each get a valid record.
  - `assignTypeInStore`: `IfcRelDefinesByType`. It extends the type's relationship and moves an occurrence off a previous type.
  - `addMaterialToStore`, `addMaterialLayerSetToStore` and `addMaterialLayerSetUsageToStore`: layer thicknesses and offsets are given in metres and converted to the model's length unit.
  - `assignMaterialInStore`: `IfcRelAssociatesMaterial`. It replaces an object's previous association.
  - `resolveAuthoringAnchor`, `readRelatedLists`, `liveEntityType` and `liveEntityConforms` (whether a live entity is of a schema class or SELECT).
  
  Scripts reach them as `bim.store.addElementType`, `assignType`, `addMaterial`, `addMaterialLayerSet`, `addMaterialLayerSetUsage` and `assignMaterial`. A wall given a layer set usage this way exports, parses back with its layers, and meshes as one slice per layer.

- [#6060](https://github.com/LTplus-AG/ifc-lite/pull/6060) [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f) Thanks [@louistrue](https://github.com/louistrue)! - Carry draped terrain imagery into the LandXML → IFC4X3 export ([#5942](https://github.com/LTplus-AG/ifc-lite/issues/5942), mapping spec v1.4 §15.5).
  
  - `@ifc-lite/create`: `landXmlToIfc` implements mapping v1.4. A new `imagery` option records the draped image as provenance in `LandXML_Conversion` (`ImagerySourceFileName`, `ImagerySourceHash`, `ImageryPlacement`, `ImageryCrs`, `ImageryProjection`, `ImageryCoveredFraction`, and for a transcode `ImageryShippedFileName`/`ImageryShippedHash`), and the result names each written surface's `IfcGeographicElement` in `surfaceElements`.
  - `@ifc-lite/wasm`: the appearance planner (`planAppearance`) and the geometry router's textured path accept `IfcTriangulatedIrregularNetwork` bodies, the terrain subtype of `IfcTriangulatedFaceSet`, so a TIN can be textured and a textured TIN renders with its image.
  - `@ifc-lite/export`: `serializeEntityArgs`, the exporter's schema-aware serializer for freshly created entities, is exported.
  - `@ifc-lite/viewer`: a LandXML terrain draped with a file image exports as an `.ifcZIP`: the TIN textured by the appearance planner (`IfcImageTexture` + `IfcSurfaceStyleWithTextures` + `IfcIndexedTriangleTextureMap`) and the image beside it, a GeoTIFF shipped as a lossless PNG. The export dialog states the imagery, its covered fraction and an assumed unit it inherits before you commit; map-tile drapes are never exported.

- [#6396](https://github.com/LTplus-AG/ifc-lite/pull/6396) [`b2562e8`](https://github.com/LTplus-AG/ifc-lite/commit/b2562e85da9e0229fa0c2f24acf5f72c0e7adf41) Thanks [@louistrue](https://github.com/louistrue)! - The Model workspace rail gets Slab, Column and Beam ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). Slab draws a rectangle (two corners; Shift squares it; typed Width and Depth lock a side) or a polygon (a click per corner; Enter, a double-click or a click on the first corner closes it), and writes an IfcSlab, IfcRoof or IfcPlate. Column places one column per click; R turns it 15° and Rotation takes a typed angle. Beam draws beams or members the way Wall draws walls, with their underside at a typed "Bottom at". The Wall bar gains Align (the drawn line is the wall's left face, axis or right face) and Chain (keep drawing from the last end). Shift+S, Shift+C and Shift+B start the three tools, and the palette lists them. Each placed element is one undo step.
  
  `addColumnToStore` in `@ifc-lite/create` takes an optional `RefDirection`: the horizontal direction of the section's Width axis, normalised. Column placements now always carry an explicit `Axis` and `RefDirection`. Before this, rotating an authored column was refused, because a placement with no RefDirection cannot be turned.

### Patch Changes

- [#5992](https://github.com/LTplus-AG/ifc-lite/pull/5992) [`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcAxis2Placement3D` with an absent (`$`) `RefDirection` now gets the same local X axis everywhere in TypeScript as the renderer draws ([#5922](https://github.com/LTplus-AG/ifc-lite/issues/5922)). The new `firstProjAxis(axis)` export in `@ifc-lite/data` is the one TypeScript copy of that fill. It mirrors `build_axis2_matrix` in the Rust geometry crate: world X projected onto the plane normal to the Axis, and `(0,0,1) x Axis` when that projection is no longer than 1e-6. So an Axis of exactly -X gets `(0,-1,0)`.
  
  Model compare used world Y there. That turned the compared frame 180 degrees about the Axis relative to the viewer. The LOD0 exporter, the viewer's storey display elevation, and collab `placementToMatrix` each had their own fallback, and those gave a frame 90 degrees off for ±X Axes. The viewer's slab split read such a solid Position as identity. All of these now call `firstProjAxis`, as does `@ifc-lite/create` when it completes an Axis-only placement.

- [#6331](https://github.com/LTplus-AG/ifc-lite/pull/6331) [`7020f24`](https://github.com/LTplus-AG/ifc-lite/commit/7020f24b86d9d06ef59791214ee2658b2d1721d0) Thanks [@louistrue](https://github.com/louistrue)! - Apply live placement edits and deletions while extracting storey geometry.

- [#6395](https://github.com/LTplus-AG/ifc-lite/pull/6395) [`e89d58b`](https://github.com/LTplus-AG/ifc-lite/commit/e89d58b3ba5ae6f8a94fff72c488904d334782ae) Thanks [@louistrue](https://github.com/louistrue)! - `addMaterialLayerSetToStore` (and so `bim.store.addMaterialLayerSet`) now refuses a layer whose `Material` is not a live `IfcMaterial` (a layer set, an element, a missing id) before writing any layer. `IfcMaterialLayer.Material` is an `IfcMaterial`; anything else wrote a file other tools reject.

- [#5927](https://github.com/LTplus-AG/ifc-lite/pull/5927) [`96feb08`](https://github.com/LTplus-AG/ifc-lite/commit/96feb088320809beb4f4b8b572f67d9099050dd3) Thanks [@louistrue](https://github.com/louistrue)! - LandXML→IFC: the refusal of rail cant and road superelevation now names every written alignment carrying them, with its `CantStation` / `Superelevation` block count, and gives the IFC 4.3 reason instead of "has no mapping" (mapping spec §13, [#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634)).
  
  Cant stays refused because IFC 4.3 permits an `IfcAlignmentCant` only beside a vertical layout, and its required `IfcSegmentedReferenceCurve` cannot yet be checked against an independent engine: IfcOpenShell 0.8.5's cant mapping gives the same geometry whether the left or the right rail is raised. Superelevation stays refused because `Pset_Superelevation` needs a cross slope and a side at every event, and LandXML does not carry the normal-crown slope or the side. The exported IFC is unchanged.

- [#6315](https://github.com/LTplus-AG/ifc-lite/pull/6315) [`9d1ce44`](https://github.com/LTplus-AG/ifc-lite/commit/9d1ce44abc9e3fdf6a0998c4533e6ed3121a35c4) Thanks [@louistrue](https://github.com/louistrue)! - The Model workspace gets its shell ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). Pressing E, the ribbon's Model button or the status-bar chip opens a tool rail on the viewport's left (Select, Wall, Split, Leave), a storey chip top-left ("Erdgeschoss · ±0.00 m") that lists the storeys and can isolate one, a faint dashed outline of the storey's workplane in 3D, and the new Model inspector in the right sidebar. Leaving puts the previous sidebar panel back. W draws walls and PageUp / PageDown change storey, only inside the workspace. The welcome card's "Start blank model" now opens the workspace drawing walls, and the palette has "Draw walls" and the Model inspector. The top-left "Editing · <model>" chip is gone; the storey chip replaces it.
  
  `extractWallSegmentsForStorey` in `@ifc-lite/create` now reads walls authored this session in metres in every file unit. `addWallToStore` writes the file's native unit, and the extractor took those walls as metres already, so in a millimetre model a new wall came back 1000× too long for wall snapping and auto spaces.

- [#6406](https://github.com/LTplus-AG/ifc-lite/pull/6406) [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199) Thanks [@louistrue](https://github.com/louistrue)! - Add `effectiveStoreyId` for resolving edited containment and aggregation, and duplicate in-store products into their effective containing storey ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)).
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/encoding@2.3.0

## 3.1.0

### Minor Changes

- [#5932](https://github.com/LTplus-AG/ifc-lite/pull/5932) [`f34299c`](https://github.com/LTplus-AG/ifc-lite/commit/f34299ca63a368dbaa68ad911f628eabb49dbcde) Thanks [@louistrue](https://github.com/louistrue)! - LandXML → IFC (mapping v1.3, spec §14): station equations are now written instead of refused. Each `StaEquation` on a written alignment becomes an `IfcReferent` / `.STATION.` with `Pset_Stationing` (`Station`, `IncomingStation`, `HasIncreasingStation`), linearly placed at its distance along the alignment's curve and nested with the start referent in order along the alignment. An alignment's equations are refused all or none, by name, when one cannot be placed. A vertical profile on an alignment with station equations is no longer refused: its PVI stations are read as displayed stations and placed through the stationing, and only a station in an equation's gap or displayed at more than one place is refused. `AlignmentParams` gains an optional `StationEquations` list and `AlignmentResult` an `equationReferentIds` list; `StationEquationParams` is exported. `CgPoint`s stay `IfcAnnotation` / `.SURVEY.` (§14.3 records why).

- [#5930](https://github.com/LTplus-AG/ifc-lite/pull/5930) [`96b0404`](https://github.com/LTplus-AG/ifc-lite/commit/96b04045f0f3708a453ed18f23c54a1a0745ed42) Thanks [@louistrue](https://github.com/louistrue)! - LandXML → IFC mapping v1.2: a written alignment's design profile (`ProfAlign`) is now exported as `IfcAlignmentVertical` with `IfcAlignmentVerticalSegment`s (`CONSTANTGRADIENT`, `PARABOLICARC`, `CIRCULARARC`; an `UnsymParaCurve` as two parabolic arcs) and an `IfcGradientCurve` over the horizontal composite curve, following IfcOpenShell's vertical segment mapping. Profiles that cannot be mapped exactly (sampled `ProfSurf`, unlinked, a second design profile, station equations, inconsistent curves, a profile running past its alignment) are refused by name with their reason. `AlignmentParams` gains an optional `Vertical` layout, `AlignmentResult` optional `verticalId` / `gradientCurveId`, and `LandXmlIfcCoverage` an optional `profiles` count.

### Patch Changes

- Updated dependencies [[`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9)]:
  - @ifc-lite/mutations@2.8.0

## 3.0.0

### Major Changes

- [#5722](https://github.com/LTplus-AG/ifc-lite/pull/5722) [`cddb321`](https://github.com/LTplus-AG/ifc-lite/commit/cddb32122c9d628b635910158a06fa5a94c0071a) Thanks [@louistrue](https://github.com/louistrue)! - Remove `ProjectParams.FileSchemaIdentifier` ([#5562](https://github.com/LTplus-AG/ifc-lite/issues/5562)). It has done nothing since [#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351): `IfcCreator` declares every IFC4X3 file as `FILE_SCHEMA(('IFC4X3_ADD2'))` on its own. The only thing it still did was throw when combined with a `Schema` other than `'IFC4X3'`. Callers just delete the option; the output does not change.

### Minor Changes

- [#5731](https://github.com/LTplus-AG/ifc-lite/pull/5731) [`91b1340`](https://github.com/LTplus-AG/ifc-lite/commit/91b1340bbba42abc42d9842169e422b540aa96eb) Thanks [@louistrue](https://github.com/louistrue)! - Numeric property values are now written as the measure type they declare. `addIfcPropertySet` used to emit every number as `IFCREAL` or `IFCINTEGER` whatever `Type` said, so a `ThermalTransmittance` declared `IfcThermalTransmittanceMeasure` came out `IFCREAL(0.25)` and failed IDS data-type checks against `Pset_WallCommon`. `PropertyType` now accepts any `Ifc…Measure` (new `PropertyMeasureType`); a whole `IfcCountMeasure` is written as an integer, and a type name that is not a bare IFC identifier is refused instead of being spliced into the STEP line.

### Patch Changes

- [#5671](https://github.com/LTplus-AG/ifc-lite/pull/5671) [`e095908`](https://github.com/LTplus-AG/ifc-lite/commit/e0959083fa58854ce536c0a68d7b0c52f824f5ef) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator` and the in-store builders no longer write an `IfcAxis2Placement3D` with a `RefDirection` but no `Axis` (or the reverse), which failed the `AxisAndRefDirProvision` rule in IfcOpenShell validation. Walls, stairs, curtain walls, furnishing elements, rotated spatial zones and any `addLocalPlacement` given only one of the two now write both, with the missing one set to its schema default, so the placement's geometry is unchanged ([#5469](https://github.com/LTplus-AG/ifc-lite/issues/5469)). The one case the schema leaves undefined, an `Axis` of exactly `-X` with no `RefDirection` (world X projects to zero), now writes world Y as the RefDirection.

- [#5920](https://github.com/LTplus-AG/ifc-lite/pull/5920) [`d83d9fe`](https://github.com/LTplus-AG/ifc-lite/commit/d83d9fe4138e0d6ae64a3ed439c8a5c9a280878a) Thanks [@louistrue](https://github.com/louistrue)! - A placement given only an `Axis` of exactly `-X` now writes `RefDirection (0,-1,0)`, the value ifc-lite's own reader uses for an absent RefDirection there, instead of world Y, which rendered it turned 180 degrees compared with before ([#5469](https://github.com/LTplus-AG/ifc-lite/issues/5469)).

- [#5908](https://github.com/LTplus-AG/ifc-lite/pull/5908) [`dcdc8df`](https://github.com/LTplus-AG/ifc-lite/commit/dcdc8dff3ea9e0588ffcce802b0f3ec781082f2e) Thanks [@louistrue](https://github.com/louistrue)! - `addIfcPropertySet` now rejects a malformed `Type` on a string property too, as it already did for numbers, so the type name can't be spliced into the STEP line. An empty `Type` (a JSON payload that defaults an unset field to `''`) is treated as undeclared and no longer throws.

- [#5904](https://github.com/LTplus-AG/ifc-lite/pull/5904) [`ddebcd9`](https://github.com/LTplus-AG/ifc-lite/commit/ddebcd91b999d6304e19358f90d142cd439a420a) Thanks [@louistrue](https://github.com/louistrue)! - Auto Spaces: a wall created in this session now bounds rooms only on the storey it is contained in ([#5642](https://github.com/LTplus-AG/ifc-lite/issues/5642)). `extractWallSegmentsForStorey` used to add every overlay-created divider to whichever storey was being processed, so a wall authored on one storey split rooms on every storey. Created dividers now come from the same spatial walk as source ones: a created divider with no `IfcRelContainedInSpatialStructure` (for example a raw `IfcWall` added through a generic entity-create tool) no longer bounds any storey, and the extraction's `considered` count no longer counts created walls twice.
- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/mutations@2.7.1

## 2.9.2

### Patch Changes

- [#5579](https://github.com/LTplus-AG/ifc-lite/pull/5579) [`e48f59b`](https://github.com/LTplus-AG/ifc-lite/commit/e48f59b0cadf092335a84ce85b4d970e653b7d2c) Thanks [@louistrue](https://github.com/louistrue)! - In-store authoring walks, review follow-up ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)): storeys are enumerated from the edited model (`listStoreys` takes an optional overlay; a deleted storey is no longer listed), a created wall retyped out of the divider set no longer bounds rooms, queued positional edits to containment/aggregation relationships are honoured, and the overlay is snapshotted once per walk. The headless `bim.spaces` backend passes the session's mutation view.
- Updated dependencies [[`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/data@5.3.0

## 2.9.1

### Patch Changes

- [#5571](https://github.com/LTplus-AG/ifc-lite/pull/5571) [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0) Thanks [@louistrue](https://github.com/louistrue)! - IFC4X3 output now declares `FILE_SCHEMA(('IFC4X3_ADD2'))`, the ISO 16739-1:2024 identifier, instead of the bare `IFC4X3` ([#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351)). ifc-lite already wrote IFC4X3_ADD2's attribute layouts. IfcOpenShell, and the buildingSMART Validation Service built on it, resolves the bare `IFC4X3` token to a later development schema whose layouts differ (`IfcTriangulatedFaceSet`/`IfcTriangulatedIrregularNetwork` put `Closed` before `Normals`, and `IfcMapConversion` has 10 attributes instead of 8), so it rejected conformant files because of the identifier alone.
  
  This applies wherever ifc-lite chooses the identifier: `IfcCreator` with `Schema: 'IFC4X3'`, a `StepExporter` conversion to `IFC4X3`, a `MergedExporter` export to `IFC4X3`, and the Rust STEP and merged exporters (CLI, wasm) when given an explicit IFC4X3 target. A re-export that does not change schema still keeps the source file's own `FILE_SCHEMA` token verbatim. The Rust STEP exporter now follows the TypeScript rule for that too: an explicit target that does not change the schema family keeps the source token rather than writing the target label. The `schema` options still take `'IFC4X3'`, and ifc-lite reads both identifiers as IFC4X3.
  
  `ProjectParams.FileSchemaIdentifier` (added in `@ifc-lite/create` 2.9.0 as the opt-in for this) is deprecated: IFC4X3 output is declared `IFC4X3_ADD2` without it, so it no longer changes the output. It still refuses a `Schema` other than `'IFC4X3'`, and is removed at the next major ([#5562](https://github.com/LTplus-AG/ifc-lite/issues/5562)).
  
  `@ifc-lite/data` exports `fileSchemaIdentifier(schema)`, which maps a schema family to the identifier a writer declares. It is the single source for the TypeScript writers.
- Updated dependencies [[`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3)]:
  - @ifc-lite/data@5.2.0
  - @ifc-lite/parser@8.2.0

## 2.9.0

### Minor Changes

- [#5316](https://github.com/LTplus-AG/ifc-lite/pull/5316) [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9) Thanks [@louistrue](https://github.com/louistrue)! - Allow `resolveSpatialAnchor` to read the effective entity set through an optional mutation view. In-store authoring can now target a created storey or placement and will not reuse deleted or retyped-away owner history, contexts, storeys or placements ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). CLI and viewer authoring pass their live views.
  
  `StoreEditor.getMutationView()` gives in-store helpers the same effective read context; generated spaces now resolve their anchor through it.

- [#5370](https://github.com/LTplus-AG/ifc-lite/pull/5370) [`d05f542`](https://github.com/LTplus-AG/ifc-lite/commit/d05f5423a7caf761f0a2e12d064d85e84355d031) Thanks [@louistrue](https://github.com/louistrue)! - LandXML→IFC now writes horizontal alignments as `IfcAlignment` (mapping spec v1.1, §11). Line, circular arc and clothoid segments become `IfcAlignmentHorizontalSegment`s, together with their `IfcCompositeCurve` geometry, a zero-length terminating segment and a start-station `IfcReferent`, aggregated by the project. An alignment containing anything else (an IrregularLine, a non-clothoid spiral, an unresolved point reference, a gap, or a segment whose parameters miss its authored end point) is refused whole and by name, because a gap would make every later station wrong. `IfcCreator.terrain().addAlignment` exposes the emitter, and `mapAlignments` / `alignmentMappingOf` expose the mapping as a cheap pre-flight.
  
  Converted files now declare `FILE_SCHEMA(('IFC4X3_ADD2'))` through the new `ProjectParams.FileSchemaIdentifier`. The layouts written were always IFC4X3_ADD2's, but IfcOpenShell (and the buildingSMART validator built on it) resolves the bare `IFC4X3` token to a later development schema and rejects them ([#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351)). The output is now checked in CI by `ifcopenshell.validate`, and alignment geometry by IfcOpenShell's own mapping and evaluator.
  
  Nothing published narrows or gains a required member, whichever of this and the pending release ships first. `LandXmlIfcCoverage.alignments` is optional. `LandXmlIfcSource.alignments` stays `unknown[]`: each record is shape-checked at run time (`isAlignmentRecord`), and one that is not a `LandXmlIfcAlignment` is refused by name rather than read into.

- [#5268](https://github.com/LTplus-AG/ifc-lite/pull/5268) [`9132f7a`](https://github.com/LTplus-AG/ifc-lite/commit/9132f7ab81939eb145e8fe1b26eb1e9048321638) Thanks [@louistrue](https://github.com/louistrue)! - `landXmlToIfc` converts a parsed LandXML document to IFC4X3, implementing v1.0 of `docs/architecture/landxml-to-ifc-mapping.md` ([#4937](https://github.com/LTplus-AG/ifc-lite/issues/4937)). A TIN surface becomes `IfcGeographicElement`/`.TERRAIN.` carrying an `IfcTriangulatedIrregularNetwork`; a `CgPoint` becomes `IfcAnnotation`/`.SURVEY.` with a property set; a declared CRS becomes `IfcProjectedCRS` + `IfcMapConversion`.
  
  Purely additive. Every out-of-scope LandXML record family (alignments, profiles, cross sections, roadways, parcels, monuments, plan features, pipe networks, surface breaklines/boundaries/contours) is counted and named rather than dropped, and a source with no mappable record returns `{ status: 'refused' }` rather than a valid, empty IFC. GlobalIds derive deterministically from the LandXML source id; with a fixed `timestampMs`, re-exporting an unchanged source is byte-identical (without one, only the header and owner-history timestamps differ).
  
  `IfcCreator.terrain()` exposes the underlying IFC4X3 terrain/survey emitters directly. It throws on any other schema — `IfcTriangulatedIrregularNetwork` and the `.TERRAIN.`/`.SURVEY.` predefined types do not exist before IFC4X3.

- [#5279](https://github.com/LTplus-AG/ifc-lite/pull/5279) [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7) Thanks [@louistrue](https://github.com/louistrue)! - `addColumnToStore`, `addDoorToStore`, `addWindowToStore`, `addSlabToStore`, `addRoofToStore`, `addPlateToStore` and `addSpaceToStore` now reject a non-finite `Position` (`NaN`/`Infinity`), naming the field. This matches the guard `addWallToStore`/`addBeamToStore`/`addMemberToStore` already apply to `Start`/`End`. `IfcCreator` now refuses a non-finite coordinate at the single point where every `IfcCartesianPoint` is written. That covers `addIfcColumn`, `addIfcDoor`, `addIfcWindow`, `addIfcSlab`, `addIfcRoof`, `addIfcPlate` and `addIfcSpace`, plus every other builder that places a caller-supplied point (stair, ramp, gable roof, footing, pile, furnishing, proxy, hosted door and window fills, openings). Before this change, a non-finite `Position` produced an invalid file with no error: `$` inside `IfcCartesianPoint.Coordinates` on the in-store path, and a `NaN.` token on the `IfcCreator` path. Callers that pass a computed, possibly non-finite `Position` now get a thrown `Error` instead of a corrupt export.

### Patch Changes

- [#5459](https://github.com/LTplus-AG/ifc-lite/pull/5459) [`809e2ba`](https://github.com/LTplus-AG/ifc-lite/commit/809e2baa4b796a91ea2a2dbd52ae29e7dd4ef5ff) Thanks [@louistrue](https://github.com/louistrue)! - Expose the effective root geometric context on spatial anchors so drawing markup can parent its subcontext under live edits.

- [#5520](https://github.com/LTplus-AG/ifc-lite/pull/5520) [`d8f7c64`](https://github.com/LTplus-AG/ifc-lite/commit/d8f7c643703012c55a41a1e8224db6e21a0c66b3) Thanks [@louistrue](https://github.com/louistrue)! - In-store authoring walks read the session's edited model ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). Auto Spaces no longer treats a wall deleted this session, or retyped into a non-divider class, as a room divider. Space Sketch dedup (`existingSpaceFootprintsByStorey`, now taking an optional overlay) counts a space created earlier in the session as existing, and no longer counts a deleted one. Duplicate (`resolveDuplicateSource`, now taking an optional `StoreEditor`) replays only the source's live association relationships, including ones created this session, and refuses a source deleted this session. `OverlayWallReader` gains optional `isDeleted` and `getTypeMutations`.

- [#5318](https://github.com/LTplus-AG/ifc-lite/pull/5318) [`b8a9cde`](https://github.com/LTplus-AG/ifc-lite/commit/b8a9cde0a7dfe40137632bf083875961efb57c1a) Thanks [@louistrue](https://github.com/louistrue)! - Make in-store style authoring enumerate effective IfcStyledItem records. Deleted source styles no longer block restyling, while overlay-created styles prevent duplicate styling ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)).

- [#5269](https://github.com/LTplus-AG/ifc-lite/pull/5269) [`9f48e65`](https://github.com/LTplus-AG/ifc-lite/commit/9f48e653f8264d303f70f47370be727ebca6049a) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator` no longer writes an invalid STEP REAL for values with magnitude >= 1e21. At that size `Number.prototype.toFixed` switches to JavaScript exponent notation (`1e+21`), which has no decimal point in the mantissa, so the fixed-decimal fallback leaked it into the file. Those values are now written in the ISO 10303-21 exponent form (`1.E+21`) using the same `formatStepReal` rule that `@ifc-lite/export` uses. `NaN` and `Infinity` have no STEP REAL spelling, so they now throw instead of being written as `NaN.` / `Infinity.`. Values below 1e21 serialize byte-for-byte as before.
- Updated dependencies [[`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610)]:
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/parser@8.1.0

## 2.8.0

### Minor Changes

- [#5170](https://github.com/LTplus-AG/ifc-lite/pull/5170) [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8) Thanks [@louistrue](https://github.com/louistrue)! - In-store element builders (`addWallToStore`, `addColumnToStore`, … and the matching `bim.store.add*` params) accept an explicit `GlobalId`. A re-runnable author such as a flow graph derives it from a stable key so a re-run updates the element instead of duplicating it; relationships keep their own generated GUIDs, and a malformed GlobalId is refused. The naming quartet every in-store element shares is now one exported `AddElementCommonParams` the params extend.

- [#5231](https://github.com/LTplus-AG/ifc-lite/pull/5231) [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis authoring ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167)).
  
  `@ifc-lite/create` gains in-store builders for `IfcStructuralAnalysisModel`, `IfcStructuralCurveMember`, `IfcStructuralPointConnection`, `IfcStructuralLoadGroup`/`IfcStructuralLoadCase`, `IfcStructuralPointAction` and `IfcStructuralLinearAction`, plus `IfcRelConnectsStructuralMember`, `IfcRelConnectsStructuralActivity` and `IfcRelAssignsToGroup`. Each entity owns its representation outright — nothing is shared between entities — and every build result exposes the express ids it owns.
  
  **Breaking for SDK backend implementers:** `StoreBackendMethods` now extends `StructuralStoreBackendMethods`, adding nine required members. Any external implementation of that interface stops compiling until it supplies them (the in-repo CLI, viewer and MCP backends are updated here). Nothing else in the SDK surface changed shape.
  
  `bim.store.addStructural*` reaches them through a shared `createStructuralStoreBackend` factory, wired into the CLI backend and the viewer store adapter from the same per-call resolution the cost surface uses, so an entity authored through either is visible to the next call on the other. MCP v0.1 authors through `entity_create` and refuses these explicitly.

### Patch Changes

- Updated dependencies [[`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621)]:
  - @ifc-lite/mutations@2.6.0

## 2.7.0

### Minor Changes

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.

### Patch Changes

- [#4957](https://github.com/LTplus-AG/ifc-lite/pull/4957) [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable.getTypeName()` returns the literal string `'Unknown'`, not `null`/`undefined`, for rows it can't resolve, so `getTypeName(id) || fallback` silently kept `'Unknown'` instead of falling back — breaking element duplication on imported models ([#4933](https://github.com/LTplus-AG/ifc-lite/issues/4933)) among other call sites. Added `resolvedTypeName()` to `@ifc-lite/data` (returns `undefined` for the sentinel) and switched every affected lookup in `create`/`parser`/`cli`/`mcp` to use it.
- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/mutations@2.5.0

## 2.6.0

### Minor Changes

- [#4876](https://github.com/LTplus-AG/ifc-lite/pull/4876) [`8733dc9`](https://github.com/LTplus-AG/ifc-lite/commit/8733dc9cb391344606b9bc59beb00a6f9d1de135) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Author IFC 5D cost data from scratch. `IfcCreator` gains exact-name methods for
  `IfcCostSchedule`, `IfcCostItem`, `IfcCostValue`, the `IfcMonetaryUnit` /
  `IfcSIUnit` / `IfcMeasureWithUnit` a rate is quoted in, standalone
  `IfcPhysicalSimpleQuantity` values, and the nesting / schedule / product / task
  relationships that bind them, all backed by one shared builder
  (`ifc-creator-cost.ts`) and exposed through `bim.create.*`. A new
  `ProjectParams.Currency` writes the project `IfcMonetaryUnit`.
  
  Written to be read back by the cost read model added in [#4863](https://github.com/LTplus-AG/ifc-lite/issues/4863): values that carry
  a literal amount are serialized as named SELECT branches
  (`IFCMONETARYMEASURE(1234.56)`), never as bare numbers, while
  `IfcQuantityArea.AreaValue` and its siblings stay bare because they are defined
  types rather than SELECTs. `UnitBasis` is preserved as the real per-quantity
  divisor it is, a shared measure entity is written once and referenced, and a
  value derived from `Components` is not normalised into a literal (or the
  reverse).
  
  Absent stays absent. There is no default currency — a model authored without one
  reads back with none rather than a guess — and an omitted list attribute is
  written as absent while an EMPTY array is refused, because the two are different
  answers. Cost authoring is refused explicitly under IFC2X3, where the entities
  have a different attribute layout, rather than silently writing nothing.
  
  A fractional `IfcQuantityCount` value is refused rather than silently rounded:
  `IfcQuantityCount.CountValue` is stored as an unparsed string on read, so a
  rounded count would round-trip altered with no trace of the change.

### Patch Changes

- Updated dependencies [[`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/parser@7.0.0

## 2.5.0

### Minor Changes

- [#4835](https://github.com/LTplus-AG/ifc-lite/pull/4835) [`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add IfcWorkCalendar / IfcWorkTime / IfcRecurrencePattern support to the 4D scheduling pipeline: calendars and their working / exception times are now extracted, round-tripped losslessly on export, and readable from `bim.schedule.data()`. `IfcCreator.addIfcWorkCalendar` (plus the `assignCalendarToTasks` alias) authors them, exposed through `bim.create.*`. Calendars are surfaced read-only — deriving working-day-aware task dates from a recurrence pattern is not implemented.

### Patch Changes

- Updated dependencies [[`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c)]:
  - @ifc-lite/parser@6.5.0

## 2.4.0

### Minor Changes

- [#4503](https://github.com/LTplus-AG/ifc-lite/pull/4503) [`5e94b1a`](https://github.com/LTplus-AG/ifc-lite/commit/5e94b1a646d7e02c909b8835f3adf8e0bf4feb5f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `storeyPlanFrame`, `toStoreyLocal` and `fromStoreyLocal`: the storey's whole
  `IfcLocalPlacement` chain (storey axis ∘ building ∘ site ∘ …) composed into one
  planar rigid motion in the model's world frame, in metres, and the two folds
  between that frame and the storey-local one.
  
  `addSpaceToStore` anchors the outer curve to the storey's own placement, so
  every coordinate it is handed is read back through that chain. The in-package
  producers are storey-local for exactly that reason; a producer that already
  works in world coordinates now has a supported way to divide the chain out
  before authoring, and to fold `existingSpaceFootprintsByStorey`'s storey-local
  rings the other way for a comparison in its own frame.
  
  `storeyPlanFrame` returns `null` rather than approximating when the storey
  itself will not read, when a link in the chain will not read, or when any link's
  `Axis` tips out of plan — a tilted chain has no planar inverse. A storey with no
  `ObjectPlacement` at all gets the identity: `ObjectPlacement` is OPTIONAL on
  `IfcProduct`, and a product without one carries no transform.
  
  The placement-frame primitives these share with `extractWallSegmentsForStorey`
  move to an internal `placement-frame` module so both sides compose and invert
  the chain through one implementation. No existing export changes.

### Patch Changes

- Updated dependencies [[`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/parser@6.1.0

## 2.3.0

### Minor Changes

- [#4167](https://github.com/LTplus-AG/ifc-lite/pull/4167) [`f794750`](https://github.com/LTplus-AG/ifc-lite/commit/f79475055e9cfe0c7ee19a7732ded546c5a7796a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Export `toNativeLength` and its new inverse `fromNativeLength` (`in-store/anchor.ts`) from the package index. `fromNativeLength` converts a value stored in a model's native length unit back to metres — the counterpart a read-side translator needs to invert what `toNativeLength` scaled on write, without a second implementation of the same rounding rule. Added for issue [#4153](https://github.com/LTplus-AG/ifc-lite/issues/4153)'s read side (`apps/viewer`'s drawing-markup reader, not part of this package); no existing export changed.

- [#4160](https://github.com/LTplus-AG/ifc-lite/pull/4160) [`4c58993`](https://github.com/LTplus-AG/ifc-lite/commit/4c5899307dc1e9da62f7a827298d2eb8bb8ada47) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `addDrawingMarkupToStore` and its per-kind builders (`addMeasureMarkupToStore`, `addPolygonAreaMarkupToStore`, `addTextMarkupToStore`, `addCloudMarkupToStore`) — a pure translation from 2D drawing markup (measurements, polygon areas, text notes, revision clouds) into tagged `IfcAnnotation` entities via the additive `StoreEditor` overlay. Not wired into the viewer UI yet; see issue [#4153](https://github.com/LTplus-AG/ifc-lite/issues/4153) for the "save into model" direction this is the write half of.

### Patch Changes

- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2)]:
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/mutations@2.2.0

## 2.2.1

### Patch Changes

- [#3572](https://github.com/LTplus-AG/ifc-lite/pull/3572) [`36719c2`](https://github.com/LTplus-AG/ifc-lite/commit/36719c22f2cbd6027d8afc73c660cda5c994fdf4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `IfcCreator.addIfcPropertySet` no longer downgrades a boolean property declared `Type: 'IfcLogical'` to `IFCBOOLEAN`. `serializePropertyValue`'s boolean branch ignored `PropertyDef.Type` entirely and always emitted `IFCBOOLEAN(.T./.F.)`, so a caller asking for the tri-state `IfcLogical` measure (used throughout the standard IFC property sets, e.g. `Pset_LandRegistration.IsLandmarked`) got the two-state `IfcBoolean` type in the file instead — the value round-tripped correctly, but the declared property type did not match what was requested. `Type: 'IfcLogical'` now emits `IFCLOGICAL(.T./.F.)`; omitting `Type`, or passing `Type: 'IfcBoolean'`, is unchanged.

- [#3692](https://github.com/LTplus-AG/ifc-lite/pull/3692) [`b9c8fdf`](https://github.com/LTplus-AG/ifc-lite/commit/b9c8fdfbc5e224003fa2094f7b9703aa71600dbf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Several `IfcCreator` element/relationship writers wrote an attribute count that only matched the IFC4/IFC4X3 schema, not IFC2X3, for entities whose trailing attribute list genuinely differs between schema versions:
  
  - `addIfcElementQuantity` omitted `IfcQuantityLength`/`Area`/`Volume`/`Weight`/`Count`'s trailing `Formula` attribute entirely (added in IFC4) instead of writing it as an unset `$` — every quantity record was one attribute short of the IFC4/IFC4X3 declaration.
  - `addIfcWall`/`addIfcColumn`/`addIfcBeam` and `addIfcRelSequence` always wrote a trailing `PredefinedType`/`UserDefinedSequenceType` value, an attribute IFC2X3 does not declare at all — so a creator targeting `Schema: 'IFC2X3'` emitted one attribute too *many* for those entities, which is exactly as invalid as writing too few.
  
  STEP part 21 requires an explicit slot for every attribute a schema version declares — no more, no fewer. The trailing attribute is now written only for schemas that declare it (IFC4/IFC4X3), driven off the creator's own `Schema` field, and omitted for IFC2X3.

- [#3656](https://github.com/LTplus-AG/ifc-lite/pull/3656) [`e09b5c3`](https://github.com/LTplus-AG/ifc-lite/commit/e09b5c364138d56816e45452622078e951e051ee) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `generateSpacesFromWalls` (`ifc-lite generate-spaces` / `bim.spaces.generate`) no longer reports `NetFloorArea` larger than `GrossFloorArea` when `--boundary outer` (or `center`) is used. `addSpaceToStore` derives `NetFloorArea` from the emitted `OuterCurve` polygon's own area when a caller omits `netFloorArea`; the orchestrator passed only `grossFloorArea` (the centreline measure), assuming `OuterCurve` was always the inner (net) face — true only for the default `--boundary inner`. Under `outer`, `OuterCurve` is the outward-offset (larger) footprint, so the reported `NetFloorArea` came out bigger than `GrossFloorArea`, which `Qto_SpaceBaseQuantities` never allows. `generateSpacesFromWalls` now always computes the inner-face inset separately and passes its area as `netFloorArea`, independent of `boundaryMode`. The shared geometry helpers (`offsetRoomFootprint` and friends) moved unchanged to a new sibling module, `room-footprint-offset.ts`; the package's public exports are unchanged.

- [#3461](https://github.com/LTplus-AG/ifc-lite/pull/3461) [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the default `FILE_NAME` `time_stamp` written by `generateHeader` (used by every STEP export that does not pass an explicit `timeStamp`) and by `IfcCreator.toIfc()`'s header. Both stamped the current instant as `new Date().toISOString().replace(/[-:]/g, '').split('.')[0]` — e.g. `20260829T140835` — instead of the ISO 8601 date-time (`2026-08-29T14:08:35`) ISO 10303-21's `time_stamp` calls for and every other stamp in this codebase already uses. The stamp stays a UTC instant written without a `Z` designator; only the separators come back.
- Updated dependencies [[`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a)]:
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/encoding@2.2.0
  - @ifc-lite/mutations@2.0.0

## 2.2.0

### Minor Changes

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.style`, colour that ends up in the exported IFC.
  
  `bim.viewer.colorize` paints the current view. The colour is an overlay and is gone the moment the model is written out, so a script that wanted a coloured file had to hand-build the `IfcColourRgb → IfcSurfaceStyleShading → IfcSurfaceStyle → IfcStyledItem` chain itself and walk `IfcProductDefinitionShape → IfcShapeRepresentation → Items` to find something to attach it to. `StepExporter` already builds that chain internally for demeshed output; nothing exposed it.
  
  `bim.style.apply(refs, color)` and `bim.style.applyAll(batches)` take any hex form `bim.viewer.colorize` takes — they share its `hexToRgba` — or channels in 0..1. The one deliberate difference is the failure mode: `hexToRgba` degrades an unparseable string to black, which is right for a transient overlay and wrong for something written into the file, so a non-hex string throws instead of being baked in as black.
  
  The work lives in `applyStylesInStore` in `@ifc-lite/create`, beside the other in-store builders, and writes through the same `StoreEditor` overlay as `bim.spaces.generate`. Both headless backends implement it; a backend without direct store access, including the browser viewer's, throws.
  
  Four things the call site no longer has to get right:
  
  **Mapped geometry.** An `IfcMappedItem` is followed through to the `IfcRepresentationMap` and the mapped representation's items are styled, so one style covers every occurrence of a type. On a real MEP model, 139 air terminals share 63 geometry items; styling per occurrence would write a second `IfcStyledItem` on geometry that already had one, which IFC does not allow.
  
  **Geometry that already has a style, including geometry this session styled.** IFC permits at most one `IfcStyledItem` per representation item. The index of existing styles covers both the source file and the overlay: `StoreEditor.addEntity` does not insert into `store.entityIndex`, so a source-only check could not see the session's own writes and a second `apply` over the same products emitted two styled items on one solid — a schema-invalid file, from the very machinery meant to prevent it. That index is also built once per pass rather than per batch, which was 87 ms per batch on a 92k-styled-item model, about two thirds of a colour-by-class run.
  
  **Entities created in the same session.** Reads fall back to the overlay, so `bim.store.addWall(...)` followed by `bim.style.apply` colours the new wall instead of reporting it as geometry-less and leaving an orphan `IfcSurfaceStyle` in the file.
  
  **Schema differences.** `Representation` is resolved by attribute name rather than by a hardcoded index 6, because that slot is `RepresentationMaps` on `IfcTypeProduct` — a list, so a constant index turned a type object into a silent no-op. IFC2X3 gets the `IfcPresentationStyleAssignment` wrapper that IFC4 deprecated. Transparency is rounded, since `1 - 0.9` otherwise reaches the STEP text as `0.09999999999999998`.
  
  A style chain is only left in the file while something references it. Colour a wall red and recolour it green — in a later batch or a later call — and the red chain goes with the styled item it belonged to. What gets swept is tracked as it is authored, per editor, rather than inferred from the overlay: inference could not see `setPositionalAttribute` edits (`getNewEntities` reports attributes as created, while the exporter applies positional mutations on top), so it removed live styles and left the real garbage; it took a chain's shading and colour without checking whether anything else used them; and it collected any overlay `IfcSurfaceStyle` at all, including one a caller had authored with `bim.store.addEntity` and not yet attached. Only chains `bim.style` created are its to remove, and a chain whose styled items were repointed elsewhere is kept rather than risked. A batch that styles nothing writes nothing at all: `surfaceStyleId` is `null`. A caller colouring by IFC class hands in one batch per class, and most classes in a real model — types, ports, spatial structure — reach no geometry, so emitting the style up front left an orphan `IfcColourRgb` / `IfcSurfaceStyleShading` / `IfcSurfaceStyle` per such batch. Found by using the API for a colour-by-class pass: 16 styles in the file where 5 were referenced.
  
  `productsWithoutGeometry` counts a product only when its own walk reached nothing. Deciding it from the growth of the shared item set instead would report every occurrence after the first as geometry-less whenever a type's occurrences share one mapped representation — which is most of them, and was wrong in the first cut of this.
  
  `followMappedItems: false` styles the `IfcMappedItem` per occurrence instead. Following the representation map is right for colouring by IFC class and wrong for any other grouping — by system, storey or property value, shared geometry takes whichever colour ran last and drags unrelated occurrences with it.
  
  `schema` names the schema the chain is built for, defaulting to the store's. The style shape is decided when the style is authored and the export schema is chosen later, so an IFC4 model exported as IFC2X3 otherwise emits `IfcStyledItem.Styles` pointing straight at an `IfcSurfaceStyle`, which that schema does not allow. Converting existing style records during a schema change is a separate job for `StepExporter` and is not attempted here.
  
  An `#rrggbbaa` string's alpha pair is honoured. `hexToRgba` discards those digits and takes alpha from its own argument, which is right for the viewer; here they are the only way the string form can ask for transparency, and dropping them silently wrote an opaque style.
  
  Verified on the export rather than on the overlay, against a fixture carrying direct geometry, two occurrences behind one representation map, a product with no representation, and geometry that already carries a style.

### Patch Changes

- [#3044](https://github.com/LTplus-AG/ifc-lite/pull/3044) [`3969c52`](https://github.com/LTplus-AG/ifc-lite/commit/3969c523063d02e501f421e6b42d1a9a516dc2e4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Express a wall in the storey frame even when its placement joins the spatial chain above the storey. `extractWallSegmentsForStorey` composes each wall's `PlacementRelTo` hops and stops at the storey's own placement or any of its ancestors, which is right only when the stop is the storey's placement itself. When an authoring tool places the wall against the building's or the site's placement instead, the walk stopped on its first step and returned a frame expressed in that shared ancestor, while every caller reads the result as storey-local — `generateSpacesFromWalls` hands the segments to `addSpaceToStore`, which authors the space with the storey placement as its `PlacementRelTo`, so the storey's own offset and rotation were applied to coordinates they had never been removed from. The walk now records how many of the storey's own placements separate the stopping point from the storey, composes exactly those, and divides them out by their inverse; a stop at the storey's own placement composes nothing, as before. When any placement in that stretch has no readable frame the wall is left where it was rather than moved by a partial chain. This extractor's frame is planar (X/Y plus a ground-plane direction), so what is corrected is the storey's planar offset and rotation; elevation is not part of it. The shape is real in the corpus — all 140 walls of `ara3d/ISSUE_034_HouseZ.ifc` are placed relative to the site placement while contained in its three storeys — though that file's storeys differ from the site only in Z, so none of its segments move. New tests cover a wall on the building placement, a wall on the site placement two hops up, an unreadable storey chain, and the unchanged wall placed directly under the storey; the storey in the fixture is rotated as well as offset, so an inverse applied the wrong way round lands on different coordinates rather than on a sign flip a translation-only fixture would miss.

- [#2993](https://github.com/LTplus-AG/ifc-lite/pull/2993) [`bb734da`](https://github.com/LTplus-AG/ifc-lite/commit/bb734da27afbea4b6e595714950cdb195cddeb1f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Compose intermediate `IfcLocalPlacement.PlacementRelTo` hops in wall extraction
  
  `extractWallSegmentsForStorey` read only a wall's own `RelativePlacement` and
  ignored `PlacementRelTo`. That is right for a wall placed directly under its
  storey, but the standard `IfcElementAssembly` grouping (curtain walls, precast
  panel runs, railing systems) inserts an intermediate placement between the
  member and the storey — and its translation and rotation were silently
  dropped, so the member was extracted at the wrong position relative to its
  siblings and the enclosed room was never detected.
  
  Composition stops at the storey's own placement rather than continuing to the
  root, because storey-local is the frame the write side uses: the generated
  `IfcSpace` is authored with the storey placement as its `PlacementRelTo`.
  `existingSpaceFootprintsByStorey` shares that frame and now uses the same
  composition.
  
  A storey with no `ObjectPlacement` — optional on `IfcProduct` — has no chain to stop the composition, so nothing is composed at all for it rather than composing every hop up to the world root and returning world coordinates where storey-local ones are the contract.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/encoding@2.1.0
  - @ifc-lite/mutations@1.27.0

## 2.1.2

### Patch Changes

- [#2769](https://github.com/LTplus-AG/ifc-lite/pull/2769) [`9fb50eb`](https://github.com/LTplus-AG/ifc-lite/commit/9fb50ebcfaaf2926b2badd4d4d8dfc6ca55b762f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Reject non-finite (`NaN`/`Infinity`) dimensions and `Start`/`End` coordinates in `IfcCreator`, the from-scratch STEP builder, instead of silently emitting them into the file.
  
  A bare `value <= 0` check is `false` for both `NaN` and `Infinity`, so those values used to pass every dimension guard and land in the emitted STEP as the literal strings `"NaN"`/`"Infinity"` — not valid STEP REAL tokens. `addIfcColumn` had no dimension guard at all, so a negative or zero `Width`/`Depth`/`Height` passed through too. Every dimension-taking method on `IfcCreator` (`addIfcWall`, `addIfcColumn`, `addIfcBeam`, `addIfcSlab`, `addIfcRoof`, `addIfcGableRoof`, `addIfcDoor`/`addIfcWindow` and their wall-hosted variants, `addIfcRamp`, `addIfcRailing`, `addIfcPlate`, `addIfcMember`, `addIfcFooting`, `addIfcPile`, `addIfcSpace`, `addIfcCurtainWall`, `addIfcFurnishingElement`, `addIfcBuildingElementProxy`, and the I/L/T/U/hollow-section shape methods) now validates through a shared `assertPositiveFinite` helper.
  
  Separately, `addIfcWall`, `addIfcBeam`, `addIfcMember` and the shape-section methods compute a length from `Start`/`End` and only rejected an exact zero-length vector (`Start === End`). A non-finite coordinate makes the computed length `NaN`, and `NaN <= 0` is also `false`, so that guard never fired either — the point is now validated at the source via a new `assertFinitePoint3` helper before any arithmetic runs.
  
  This is the same defect class as `@ifc-lite/create`'s `in-store/` builders fixed in [#2767](https://github.com/LTplus-AG/ifc-lite/issues/2767) (`assertPositiveFinite` there, and the `beamLen`/`wallLen`/`memberLen` distinct-points gap in `beam.ts`/`wall.ts`/`member.ts`), extended here to `ifc-creator.ts` — a separate, from-scratch builder class outside `in-store/` that shares no code with it — and to the equivalent `Start`/`End` distinct-points gap in those same `in-store/` builders, which [#2767](https://github.com/LTplus-AG/ifc-lite/issues/2767) left out of scope.
  
  `addIfcColumn`'s new `Height` guard also rejects `0`, which is spec-correct (`IfcExtrudedAreaSolid.Depth` is an `IfcPositiveLengthMeasure`) but is a value adversarial test tooling deliberately constructs to exercise how the geometry pipeline handles degenerate, spec-invalid extrusions. `IfcCreator` now also exposes `addIfcColumnUnvalidated`, a deliberately unvalidated escape hatch for that kind of fixture-building; it is not meant for application code.

- [#2767](https://github.com/LTplus-AG/ifc-lite/pull/2767) [`ccc38b0`](https://github.com/LTplus-AG/ifc-lite/commit/ccc38b0de9925a3de1106893a5785117e0e7551d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the eight in-store element builders that emitted invalid IFC when
  given a `NaN` or `Infinity` dimension instead of throwing.
  
  Every in-store builder (`addWallToStore`, `addBeamToStore`,
  `addDoorToStore`, `addWindowToStore`, `addMemberToStore`,
  `addPlateToStore`, `addRoofToStore`, `addSpaceToStore`,
  `addSlabToStore`) validated its `Width`/`Height`/`Depth`/`Thickness`/
  `FrameThickness` params with a bare `value <= 0` check. That check is
  `false` for both `NaN` and `Infinity`, so those values passed
  validation silently and landed as the literal STEP tokens `NaN` /
  `Infinity` in the emitted `IfcExtrudedAreaSolid` and profile
  attributes — e.g. `addWallToStore({ ..., Height: NaN })` threw
  nothing and wrote an `IfcExtrudedAreaSolid` whose Depth attribute was
  the string `"NaN"`.
  
  `addColumnToStore` already guarded against this — the docstring at
  `column.ts:14` records that the `Number.isFinite` check was added
  while closing the merge-roundtrip gap from LTplus-AG/ifc-lite#592 —
  but the fix never propagated to its eight siblings, each of which
  carries its own copy of the same validation shape.
  
  Rather than copy the guard into eight more places (which is how the
  gap opened in the first place — one copy got fixed, eight did not),
  the check is now a single `assertPositiveFinite` helper in
  `_emit-helpers.ts`, and every builder — including `addColumnToStore`
  itself — calls it. A parametrised test
  (`in-store/dimension-validation.test.ts`) runs `NaN`/`Infinity`/
  `-Infinity`/`0`/`-1` against every dimension field of every builder,
  so a future builder added without the guard fails visibly instead of
  shipping silently.
  
  This is a behaviour change: builders that previously accepted a
  `NaN`/`Infinity` dimension and produced invalid IFC now throw
  `Error('add<Type>ToStore: <Fields> must be positive')` instead. No
  caller in this repository relied on the previous permissiveness —
  every call site passes numeric literals or values already validated
  upstream.
- Updated dependencies [[`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/parser@4.2.0

## 2.1.1

### Patch Changes

- [#2536](https://github.com/LTplus-AG/ifc-lite/pull/2536) [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Correct the `ExtrusionDirection` API docs on `addElement`: the direction is expressed in the profile's coordinate system and must have a non-zero Z component (IFC4 `IfcExtrudedAreaSolid.WR31`). The previous doc recommended `[1, 0, 0]` "for along X", which lies in the profile plane and sweeps the profile into a zero-volume sheet - invalid IFC that meshes to a flat ribbon. To orient an element in the model (e.g. a horizontal pipe), keep the default `[0, 0, 1]` and set `Placement.Axis` instead.

## 2.1.0

### Minor Changes

- [#2589](https://github.com/LTplus-AG/ifc-lite/pull/2589) [`9175e35`](https://github.com/LTplus-AG/ifc-lite/commit/9175e35b29ff57b39b671e5db33f38c7807fb0fd) Thanks [@louistrue](https://github.com/louistrue)! - Add `addSpatialZonesToStore`, an anchored builder for `IfcSpatialZone`.

  A location zone (a takt area, a construction section) is emitted as
  `IfcSpatialZone` rather than `IfcZone`: that type groups spaces, so assigning
  walls to one produces a file most readers, this one included, mis-read. Elements
  attach through `IfcRelReferencedInSpatialStructure`, which is many-to-many and
  additive, so emitting zones never re-parents anything and an element straddling
  two zones can belong to both.

  Boxes emit an `IfcRectangleProfileDef` with any rotation carried in the
  placement; a convex footprint emits the polygon instead. `spatialZonesSupported`
  reports whether the target schema has the type at all, since IFC2X3 does not.

### Patch Changes

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d)]:
  - @ifc-lite/parser@4.0.3

## 2.0.3

### Patch Changes

- Updated dependencies [[`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568), [`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797), [`1de1696`](https://github.com/LTplus-AG/ifc-lite/commit/1de16969db1c56f4901e4af49da74085bae3b3fe)]:
  - @ifc-lite/parser@4.0.2
  - @ifc-lite/encoding@2.0.0

## 2.0.2

### Patch Changes

- [#2333](https://github.com/LTplus-AG/ifc-lite/pull/2333) [`5dd1d18`](https://github.com/LTplus-AG/ifc-lite/commit/5dd1d181437bf0d1d357f3c5505049f802beb2cf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `resolveSpatialAnchor` now refuses (throws) rather than silently proceeding when a store's schema is IFC2X3 and it has no `IfcOwnerHistory` entity.

  `IfcRoot.OwnerHistory` is optional from IFC4 onward but mandatory in IFC2X3. `resolveSpatialAnchor` previously resolved `ownerHistoryId: null` for any store missing `IfcOwnerHistory`, regardless of schema, and every in-store builder (`addWallToStore`, `addBeamToStore`, `addSlabToStore`, ...) emits `$` for a null `ownerHistoryId` unconditionally. Editing an IFC2X3 store that itself is missing `IfcOwnerHistory` (a malformed or hand-edited file) therefore silently authored new IFC2X3 elements with `$` in place of a mandatory attribute. IFC4/IFC4X3 stores are unaffected — OwnerHistory is genuinely optional there and `$` is correct.

- [#2392](https://github.com/LTplus-AG/ifc-lite/pull/2392) [`6f5566f`](https://github.com/LTplus-AG/ifc-lite/commit/6f5566fa761f25a02818a750351b0b0db785ef9b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `resolveSpatialAnchor`'s four `store.source` guards ([#2345](https://github.com/LTplus-AG/ifc-lite/issues/2345)): `IfcDataStore.source` is a mandatory accessor object, never `null`/`undefined` — even a source-less store carries `EMPTY_SOURCE_BYTES` — so a plain `if (store.source)` / `if (!store.source)` truthiness check was always true and never actually detected the "no source bytes" case it was written for. Replaced with an explicit `byteLength` check.

  No behavior change for real callers: every current call site passes a store this same process just parsed, which always has resident source bytes. Verified with a synthetic empty-source store that the function still fails closed (throws) rather than silently misresolving, in both the old and the new code.

- Updated dependencies [[`273b068`](https://github.com/LTplus-AG/ifc-lite/commit/273b06827ef1469f63c396d204474a9f2400c642), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da)]:
  - @ifc-lite/encoding@1.15.1
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/mutations@1.24.2

## 2.0.1

### Patch Changes

- [#2100](https://github.com/LTplus-AG/ifc-lite/pull/2100) [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop four package-level failures from being reported as ordinary results.

  - `@ifc-lite/data` / `@ifc-lite/cache`: a List-typed property with no value
    came back as `[]` — a real empty list — because the NULL string sentinel
    resolved to `''` and the resulting `JSON.parse` throw was swallowed. NULL
    now reads as `null`, matching the string branch beside it, and a genuinely
    unparseable list value logs once (latched) before falling back to `[]`.
  - `@ifc-lite/create`: `extractWallSegmentsForStorey` silently defaulted to a
    metre length-unit scale when unit extraction threw, mis-scaling every
    extracted wall segment on a millimetre model. It now warns with the error,
    matching `resolveSpatialAnchor` / `resolveDuplicateSource`.
  - `@ifc-lite/cli`: `ifc-lite schema` printed a reduced built-in schema as if
    it were the full SDK surface when `@ifc-lite/sandbox/schema` could not be
    loaded; it now says so on stderr and exits non-zero (stdout is still pure
    JSON, unchanged shape), so a piping caller that discards stderr still sees
    the failure. `--version` no longer reports a hard-coded `0.4.0` when
    `package.json` is unreadable — it reports `0.0.0-unknown` and explains why
    on stderr.
  - `@ifc-lite/geometry`: the shard and finalise paths that fall back from a
    SharedArrayBuffer view to a materialised (file-sized) copy now say so once
    per worker, matching the streaming-prepass path that already did.

- Updated dependencies [[`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9)]:
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/parser@3.15.1

## 2.0.0

### Major Changes

- [#1979](https://github.com/LTplus-AG/ifc-lite/pull/1979) [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62) Thanks [@louistrue](https://github.com/louistrue)! - **BREAKING:** every `IfcCreator` element constructor now places its product relative to the storey it is added to. Element coordinates are storey-relative across the whole API.

  ## What was wrong

  `IfcCreator` chained the product's `IfcLocalPlacement` to a different parent depending on which method you called. Seven methods — `addIfcWall`, `addIfcSlab`, `addIfcColumn`, `addIfcBeam`, `addIfcStair`, `addIfcRoof`, `addIfcGableRoof` — chained to the storey placement, which carries `[0, 0, Elevation]`. The other 21 — `addIfcDoor`, `addIfcWindow`, `addIfcRamp`, `addIfcRailing`, `addIfcPlate`, `addIfcMember`, `addIfcFooting`, `addIfcPile`, `addIfcSpace`, `addIfcCurtainWall`, `addIfcFurnishingElement`, `addIfcBuildingElementProxy`, `addIfcCircularColumn`, `addIfcIShapeBeam`, `addIfcLShapeMember`, `addIfcTShapeMember`, `addIfcUShapeMember`, `addIfcHollowCircularColumn`, `addIfcRectangleHollowBeam`, `addElement`, `addAxisElement` — chained to the world.

  On a storey with a non-zero `Elevation`, a caller mixing the two families got two datums in one model, with no error and nothing downstream to notice. Measured on a real scan-to-IFC run: the storey and its spaces at −1.368653 m, the walls at −2.737307 m — exactly 2 × the elevation, standing 1.37 m below the spaces they bounded.

  Every one of these methods already took the storey as its first argument and already emitted an `IfcRelContainedInSpatialStructure` into it. Only the placement disagreed.

  ## Why storey-relative, and not world-relative

  The placement hierarchy has to agree with the containment hierarchy. A product contained in a storey whose placement chains past that storey to the world is not a coherent IFC product: moving the storey leaves its own contents behind, and `IfcBuildingStorey.Elevation` and the storey's `ObjectPlacement` become decoration that no geometry honours. The world-relative alternative would have meant deleting the storey's `[0, 0, Elevation]` placement or leaving it as a transform nothing chains to — the wrong half of the schema to surrender.

  It is also what the rest of this package already did: the `*ToStore` builders (`addWallToStore`, `addSpaceToStore`, `addDoorToStore`, …) have always chained from `anchor.storeyPlacementId`. Choosing world would have split `@ifc-lite/create` against itself.

  ## Migrating

  If your storeys all have `Elevation: 0`, nothing moves — the storey placement is the identity and the two parents were already the same point.

  Otherwise, for the 21 methods listed above: **stop adding the storey elevation to element coordinates.** Pass the height above that storey's floor.

  ```ts
  const storey = creator.addIfcBuildingStorey({
    Name: "Level 1",
    Elevation: 3.2,
  });

  // before — absolute Z, because addIfcSpace ignored the storey
  creator.addIfcSpace(storey, {
    Position: [0, 0, 3.2],
    Width: 4,
    Depth: 4,
    Height: 2.6,
  });

  // after — storey-relative Z, like addIfcWall always was
  creator.addIfcSpace(storey, {
    Position: [0, 0, 0],
    Width: 4,
    Depth: 4,
    Height: 2.6,
  });
  ```

  If you compensated for the asymmetry — passing absolute Z to the world-parented methods and storey-relative Z to the storey-parented ones, so the two families lined up — remove the compensation from the world-parented calls only. The storey-parented calls were already correct and must not change. A caller that had settled on `Z = 0` for walls and `Z = elevation` for spaces now passes `Z = 0` to both.

  `addIfcWallDoor` and `addIfcWallWindow` are unaffected: they were and remain wall-local, and inherit the storey datum through their host.

  Also in this release: `getStoreyPlacement` throws `Unknown storeyId #N` instead of silently falling back to the world placement. This is a strictly earlier version of the error `trackElement` already threw a few lines later, so no working call changes — it just means a bogus storey id no longer emits orphan placement entities before failing.

  ## `@ifc-lite/sandbox`

  The `llmSemantics.placement` metadata in `NAMESPACE_SCHEMAS` is corrected to match: the seven methods previously tagged `'world'` (`addIfcMember`, `addIfcPlate`, `addIfcCurtainWall`, `addIfcRailing`, `addIfcDoor`, `addIfcWindow`, `addAxisElement`) are now `'storey-relative'`, and the `useWhen`/`cautions` prose that described them as world-placement is rewritten. The `MethodPlacementKind` union is unchanged and no export was added or removed. Consumers that read `placement` to generate guidance will see different values for those seven methods — which is the point: the old values now describe behaviour that no longer exists.

  Thirteen constructors that carried no `llmSemantics` at all — `addIfcRamp`, `addIfcFooting`, `addIfcPile`, `addIfcSpace`, `addIfcFurnishingElement`, `addIfcBuildingElementProxy`, `addIfcCircularColumn`, `addIfcHollowCircularColumn`, `addIfcIShapeBeam`, `addIfcLShapeMember`, `addIfcTShapeMember`, `addIfcUShapeMember`, `addIfcRectangleHollowBeam` — now declare `placement: 'storey-relative'` with their coordinate keys. They were invisible to every consumer that groups methods by placement frame, so nothing generated from this schema said which datum their coordinates were in. `NAMESPACE_SCHEMAS.create` now tags all 30 coordinate-taking constructors (27 storey-relative, `addElement` explicit-placement, and the two wall-local hosted inserts).

  ## Downstream packages carrying the break

  The behaviour change is not confined to `@ifc-lite/create`: four packages re-expose `IfcCreator` and therefore ship it to their own consumers. Each is versioned to say so, rather than letting a caller pick the change up through a range they believed was compatible.

  - **`@ifc-lite/sdk` (major)** — re-exports the class directly (`packages/sdk/src/index.ts`: `export { IfcCreator } from '@ifc-lite/create'`). Without a major, a consumer on `^1.21` accepts the release and gets storey-relative placement with no signal.
  - **`@ifc-lite/sandbox` (major, was minor)** — `buildCreateMethods()` auto-discovers `IfcCreator.prototype` and dispatches to it, so every affected constructor is reachable from sandbox scripts. A script passing absolute coordinates against a non-zero-elevation storey now emits geometry one elevation off. That is breaking for the script author even though the sandbox's own surface is unchanged.
  - **`@ifc-lite/cli` (minor)** — `create` constructs `IfcCreator` and passes `--elevation` straight through, so the same shift reaches CLI users following the previous absolute-coordinate convention. Minor rather than major because the package is pre-1.0, where the house rule maps a breaking change to a minor bump.
  - **`@ifc-lite/mcp` (minor)** — exposure is indirect but real: `loadIfcModel()` (`src/index.ts`) returns a `LoadedModel` carrying `bim: BimContext` (`src/loader.ts`), whose `create` namespace constructs the class (`@ifc-lite/sdk` `namespaces/create.ts`: `project()` returns `new IfcCreator(params)`, `building()` takes a `StoreyElevation`). A library consumer calling `model.bim.create.building({ StoreyElevation })` gets the new datum. Minor for the same pre-1.0 reason as the CLI.

  `@ifc-lite/wasm` is unaffected — it neither constructs nor re-exports `IfcCreator`, directly or through a namespace. The viewer apps are private and unpublished.

### Patch Changes

- Updated dependencies [[`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841)]:
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/mutations@1.23.0

## 1.17.0

### Minor Changes

- [#1887](https://github.com/LTplus-AG/ifc-lite/pull/1887) [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661) Thanks [@louistrue](https://github.com/louistrue)! - Thread `@ifc-lite/encoding`'s `RandomSource` through the in-store builders: `SpatialAnchor.guidRandom` seeds every GlobalId the anchored builders emit (`addWallToStore`, `addSlabToStore`, `addColumnToStore`, `addBeamToStore`, `addDoorToStore`, `addWindowToStore`, `addSpaceToStore`, `addRoofToStore`, `addPlateToStore`, `addMemberToStore`, plus the shared emit helpers), `DuplicateInStoreOptions.guidRandom` does the same for `duplicateInStore`, and `generateSpacesFromWalls` / `generateSpaces` forward `options.guidRandom`. Same seeded source in, identical GlobalIds out - the in-store counterpart of `ProjectParams.GuidSource` from the previous release. Defaults unchanged (platform CSPRNG).

- [#1879](https://github.com/LTplus-AG/ifc-lite/pull/1879) [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in determinism hooks for reproducible IFC generation. `generateUuid` and `generateIfcGuid` accept an optional `RandomSource` (a `() => number` in `[0, 1)`) so GUIDs can be drawn from a seeded generator, and `IfcCreator` gains `ProjectParams.Timestamp` (fixed creation instant for the STEP header, IfcOwnerHistory and work-schedule defaults) and `ProjectParams.GuidSource` (deterministic GlobalId source). Same options twice yields byte-identical output; defaults are unchanged (wall clock + platform CSPRNG).

### Patch Changes

- [#1882](https://github.com/LTplus-AG/ifc-lite/pull/1882) [`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3) Thanks [@louistrue](https://github.com/louistrue)! - Reject `IfcCreator` `Timestamp` values that are finite but outside the ±8.64e15 ms Date range. They previously cleared the `Number.isFinite` guard and failed much later as a `RangeError` from `toISOString()` while writing the file header; they are now rejected in the constructor, where the error can still name the parameter. Also corrects the `RandomSource` documentation: the unseeded path uses Web Crypto when the runtime provides it and falls back to `Math.random` when it does not, rather than guaranteeing a platform CSPRNG.

- Updated dependencies [[`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336)]:
  - @ifc-lite/encoding@1.15.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/mutations@1.21.1

## 1.16.4

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/encoding@1.14.10
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/parser@3.8.2

## 1.16.3

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/encoding@1.14.9
  - @ifc-lite/parser@3.8.1

## 1.16.2

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Client/server alignment fixes:

  - `@ifc-lite/create`: `IfcCreator` now generates spec-valid 128-bit GlobalIds via the canonical `@ifc-lite/encoding` encoder (previously ~94% of generated ids failed `isValidIfcGuid` and silently changed identity on guid→uuid→guid round-trips, e.g. in BCF).
  - `@ifc-lite/export`: schema-downgrade `IFCPROXY` placeholders now carry spec-valid GlobalIds instead of synthetic `PROXY_…` markers.
  - `@ifc-lite/parser`: `extractLengthUnitScale` now mirrors the canonical Rust extractor when an `IfcMeasureWithUnit` ValueComponent is unreadable — defaults the value to 1.0 and still applies the UnitComponent SI-prefix instead of falling through to metres (property scaling can no longer desync from geometry scaling).
  - `@ifc-lite/geometry`: removed the dead legacy worker protocol (`process`/`prepass`/`prepass-fast` messages) — the streaming protocol (`stream-start`/`stream-chunk`/`stream-end` + `prepass-streaming`) is the only path; the wasm `buildPrePassFast` export is gone. Streaming pre-pass loads now apply aggregate void propagation (window/door cuts on aggregated parts) in parity with one-shot loads and the server.
  - `@ifc-lite/server-client`: `ProcessingStats` gains optional `total_csg_failures` / `products_with_failures` fields — the server now reports the same CSG failure diagnostics the browser console shows.

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/parser@3.2.0

## 1.16.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

- [#1032](https://github.com/LTplus-AG/ifc-lite/pull/1032) [`8d5bd67`](https://github.com/LTplus-AG/ifc-lite/commit/8d5bd6701dc9962c2de5e42a7462008b2b8c2885) Thanks [@louistrue](https://github.com/louistrue)! - fix(create): every in-store builder now emits geometry in the model's
  native length unit. Wall, slab, beam, column, door, window, roof, plate,
  and member wrote metre coordinates regardless of the file's length unit —
  an element added to a millimetre model (typical Revit export) serialized
  1000× too small, while its in-session mesh (built separately in renderer
  metres) looked correct until the export round-trip. The duplicate flow
  had the inverse bug: its metre offset was added to the source's
  native-unit location, so a duplicate in a mm file landed ~1000× too
  close (visually on top of the source). Door/window OverallHeight /
  OverallWidth attributes are converted too. Completes the conversion the
  space builder received in [#1029](https://github.com/LTplus-AG/ifc-lite/issues/1029) via `SpatialAnchor.lengthUnitScale`.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/parser@3.1.1

## 1.16.0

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

### Patch Changes

- [#1029](https://github.com/LTplus-AG/ifc-lite/pull/1029) [`cef9989`](https://github.com/LTplus-AG/ifc-lite/commit/cef99897ee287029c6db6bbaafcd2a35508af1be) Thanks [@louistrue](https://github.com/louistrue)! - fix(renderer): double-sided GPU pick pass — back-face culling could cull an
  element's entire camera-facing surface (IFC winding order varies), so clicks
  selected whatever was behind it (e.g. an IfcSpace behind a wall).

  fix(create): space bakes now survive the IFC round-trip —
  `addSpaceToStore` emits geometry in the model's native length unit
  (a space baked into a millimetre model used to export 1000× too small),
  and `resolveSpatialAnchor` no longer fails on models without
  `IfcOwnerHistory` (OPTIONAL from IFC4 onward); builders emit `$` instead.

  fix(viewer): Space Sketch surfaces real bake errors instead of counting
  them as "already a space" skips, reveals the (persisted) Spaces class
  visibility after a successful bake, and the toolbar button is edit-mode
  gated with a distinct icon.

## 1.15.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/mutations@1.15.1

## 1.15.0

### Minor Changes

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Auto Spaces — diagnostics, broader wall coverage, and a sweep of
  review feedback.

  **Auto Spaces detection.** The "no enclosed regions detected"
  failure mode now surfaces actionable counts — both in devtools
  and in the panel itself.

  - `extract-walls.ts` now tries the standard `Axis` representation
    (`IfcShapeRepresentation` with `RepresentationIdentifier='Axis'`,
    `IfcPolyline` items) **before** falling back to the
    `addWallToStore` rectangle-profile convention. That covers
    walls authored by Revit / ArchiCAD / IfcOpenShell — the previous
    extractor only handled walls placed via the Add Element tool.
    The placement chain is read once and the polyline endpoints are
    transformed through it, so rotated walls work.
  - Every wall that gets dropped is recorded with a typed reason
    (`no-axis-or-rect-profile`, `placement-not-resolvable`,
    `zero-length-axis`, …) — the panel summarises them as
    `"3× no-axis-or-rect-profile, 1× zero-length-axis"`.
  - `detectEnclosedAreas` exposes a
    `detectEnclosedAreasWithStats(...)` companion that returns
    per-stage counts (vertices, edges-after-split, faces total,
    outer / below-min-area drops, largest area). The intersection
    splitter's iteration cap now scales with input size
    (`max(100, segments * 10)`) so dense floor plans don't bail
    out early.
  - `generateSpacesFromWalls` always logs a `console.info`
    one-liner and threads a new `debug?: boolean` flag down to the
    extractor + detector for verbose tracing. The viewer's Auto
    Spaces panel exposes a "Verbose console logging" checkbox.
  - The Auto Spaces diagnostic block now shows the graph stats
    (`123v / 456e / 78f`), the drop counts, and per-reason wall
    skips. Two amber hints fire automatically when walls were
    extracted but no faces formed (likely snap tolerance), or
    when nothing extracted (likely an unsupported geometry shape).

  **Review-feedback sweep (PR #598).**

  - `addElementMeshes.linearBox()` and the SVG `linearBoxCorners`
    helper honour each endpoint's Y so a sloped beam previews as
    a sloped prism instead of being flattened to the start.
  - `bridge-store.requireStoreyId` rejects `0` (EXPRESS ids are
    1-based, `#0` is never valid).
  - `addWindow` / `addDoor` `tsParamTypes` include
    `UserDefinedPartitioningType` / `UserDefinedOperationType`
    so typed sandbox callers can hit the IFC4 round-trip without
    casts.
  - `AnnotationLayer.resolveEntityType` no longer falls back to
    `ifcDataStore` when the annotation's `modelId` is missing
    from a federated `models` map (would resolve the wrong
    entity in multi-model sessions). Single-model sessions keep
    the fallback.
  - `addDoorToStore` / `addWindowToStore` validate
    `OperationType` / `PartitioningType` against the IFC4 enum
    and re-route unknown values through
    `.USERDEFINED.` + `User-defined…Type` so custom labels
    round-trip cleanly.
  - `addWallToStore` defaults `PredefinedType` to `.NOTDEFINED.`
    (was `.STANDARD.`) to match the rest of the in-store
    builders.
  - `duplicateInStore` / `resolveDuplicateSource` allow
    `OwnerHistory` to be `null` (IFC4 made it optional). The
    duplicate emits a bare `$` token instead of `#null` for the
    omitted case.
  - `StoreEditor.addEntity` accepts an injected schema-aware
    normalizer (`setEntityTypeNormalizer`); `@ifc-lite/sdk`
    registers `normalizeIfcTypeName` + `isKnownType` at load
    time so direct callers — CLI scripts, sandbox bridge,
    unit tests — see registry-grade rejection of typos like
    `IfcWal`, plus canonical PascalCase on `EntityRef.type`.

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Auto Spaces — generate IfcSpace volumes from a storey's walls.

  Pick the **Space** type in the Add Element panel and the new **Auto
  Spaces** section appears underneath the dimensions. Hit **Preview** to
  see every enclosed region the wall graph forms (live SVG overlay,
  labelled with area), then **Generate** to commit one IfcSpace per
  region. Settings: snap tolerance (collapse sloppy wall ends), min area
  (drop closets and slivers), height (extrusion), name pattern, and
  IfcSpaceTypeEnum.

  **`@ifc-lite/create`** — three new modules, all parser-pure:

  - `auto-space-detect.ts` — planar-graph face finder. Snap →
    resolve crossings → DCEL half-edge graph → leftmost-turn cycle
    walk → drop unbounded faces → filter by min area. Handles
    multi-component layouts (two non-touching rooms find both),
    T-junctions, and snap-induced corner merges. 8 fixture tests.
  - `extract-walls.ts` — pulls every wall axis on a target storey
    from a parsed `IfcDataStore`. Walks
    IfcRelContainedInSpatialStructure → IfcWall → placement chain →
    IfcRectangleProfileDef.XDim. Optional overlay reader includes
    walls created via the Add Element tool without a re-parse.
  - `generate-spaces.ts` — orchestration: extract → detect → emit
    via `addSpaceToStore` polygon mode. `dryRun` runs detection only.

  **`@ifc-lite/viewer`** — `mutationSlice.generateSpacesFromWalls`
  returns the detection result. `AddElementPanel` gains the Auto Spaces
  section; `AddElementOverlay` projects detected outlines back to screen
  using the storey's elevation so the preview tracks the camera in
  real time.

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Add the `bim.store.*` namespace — high-level editing of an already-parsed
  `IfcDataStore` via the existing mutation overlay. Closes the merge-roundtrip
  gap from #592 (you can edit `IfcRectangleProfileDef.XDim` or drop a fresh
  `IfcColumn` into a model without round-tripping through a script + re-parse).

  **`@ifc-lite/mutations`** — new `StoreEditor` facade plus four
  `MutablePropertyView` extensions: positional-attribute mutations, overlay
  entity creation/deletion (with watermark seeding), and three helpers used by
  the viewer's undo/redo (`removePositionalMutation`, `restoreFromTombstone`,
  `restoreNewEntity`).

  **`@ifc-lite/create`** — new `in-store/` module: `addColumnToStore` builds a
  12-entity IfcColumn sub-graph (placement, profile, extruded solid,
  representation, product shape, rel-contained-in-spatial-structure) anchored
  to a target `IfcBuildingStorey`. `resolveSpatialAnchor` walks the parsed
  store to find the IfcOwnerHistory, the 'Body' representation context, and
  the storey's local placement.

  **`@ifc-lite/sdk`** — new `StoreNamespace` exposed as `bim.store` on
  `BimContext`. Methods: `addEntity`, `removeEntity`, `setPositionalAttribute`,
  `addColumn`. Backed by `StoreBackendMethods` on `BimBackend`; the
  `RemoteBackend` proxy round-trips them through the transport.

  **`@ifc-lite/sandbox`** — `bim.store.*` is bridged into the QuickJS sandbox
  with full TypeScript types via `bim-globals.d.ts` and an LLM cheat sheet in
  the system prompt. Gated on a new `store: true` permission (default
  `false`, mirrors the existing `mutate` permission pattern).

  **`@ifc-lite/cli`** — `HeadlessBackend.store` is now functional (was a
  no-op before). Scripts run via the CLI can edit a parsed model and export it
  with mutations applied.

  **`@ifc-lite/viewer`** — three new UI surfaces:

  - Raw STEP tab in `PropertiesPanel` — lists every positional STEP argument
    with an inline pen-icon editor for scalar values (numbers, refs, enums,
    null). Mutated rows show a purple dot and tinted background.
  - `EntityContextMenu` gains "Delete entity" (red, calls `removeEntity`
    with toast + undo support) and "Add column here…" (emerald, only enabled
    when the right-clicked entity is an `IfcBuildingStorey`).
  - `AddColumnDialog` modal — storey picker sorted by elevation, position
    (storey-local metres), cross-section, height, name, optional collapsible
    for Description/ObjectType/Tag. Anchor-resolution failures surface
    inline, not as thrown exceptions.

  Plus four new actions on `mutationSlice` (`setPositionalAttribute`,
  `removeEntity`, `addColumn`, dialog open/close) backed by per-model
  `StoreEditor` caches, with undo/redo wired for `UPDATE_POSITIONAL_ATTRIBUTE`,
  `CREATE_ENTITY`, and `DELETE_ENTITY`.

  **`@ifc-lite/parser`** — `package.json` `exports` re-ordered to put `types`
  before `import` so downstream consumers using TS5 `nodenext` resolution
  pick up the type declarations.

  **`@ifc-lite/geometry`** — re-exports `MetadataBootstrapEntitySummary` and
  `MetadataBootstrapSpatialNode` from the package index (used by viewer
  desktop services).

  **`@ifc-lite/renderer`** — `GPUBufferDescriptor` ambient declaration gains
  `mappedAtCreation?: boolean`. Internal change; the renderer was already
  using it at runtime to skip a Mojo IPC round-trip on Chrome/Dawn.

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Duplicate-from-selection — pick any IfcRoot product, hit `⌘D` (or
  right-click → Duplicate), get a fully-functional clone. The
  duplicate is a first-class entity in the property panel, exports
  cleanly to STEP with all its property associations preserved, and
  ships in 6 directional variants sized to the source's bounding box.

  **`@ifc-lite/create`**

  - New `duplicateInStore(editor, source, options)` pure builder.
    Emits a fresh placement chain (`IfcCartesianPoint` →
    `IfcAxis2Placement3D` → `IfcLocalPlacement`) plus the duplicate
    `IfcRoot` with a new GUID and the source's `Representation`
    reference reused (geometry shared). Optional fresh
    `IfcRelContainedInSpatialStructure` anchors to the source's
    storey. Offset is configurable via `options.offset` — the slice
    sizes it to the source's bbox.
  - New `resolveDuplicateSource(store, expressId)` walks the parsed
    `IfcDataStore` for placement / parent / location / storey /
    associations.
  - New `SourceAssociation` shape captures one
    `IfcRelDefines*` / `IfcRelAssociates*` edge that references
    the source. The builder replays each one against the duplicate
    so the exported STEP carries identical psets / qsets /
    materials / classifications / documents / type binding —
    without modifying any existing rel.
  - Resolver scans the five association rel types
    (`IFCRELDEFINESBYPROPERTIES`, `IFCRELDEFINESBYTYPE`,
    `IFCRELASSOCIATESMATERIAL`, `…CLASSIFICATION`, `…DOCUMENT`)
    by direct numeric membership in `RelatedObjects`.
  - `DuplicateBuildResult.associationRelIds: number[]` exposes the
    fresh rel ids for caller introspection.
  - 7 unit tests in `duplicate.test.ts`: full graph emission,
    custom offset, no-storey path, root-placement parent, attribute
    count guard, association replay (3 rel types in one go), and
    the no-associations case.

  **`@ifc-lite/mutations`**

  - New `setEntityAlias(overlayId, sourceId | null)` /
    `getEntityAlias(id)` / `resolveBaseEntityId(id)` public surface
    on `MutablePropertyView`. Aliases redirect base property and
    quantity reads from the duplicate to its source — so the
    duplicate inherits psets/qsets without eagerly cloning them
    into the overlay.
  - Override slots stay scoped to the original (overlay) id, so
    edits on the duplicate don't bleed into the source. Verified
    by 4 new unit tests including the source-untouched path,
    chain-cap (one hop, not transitive), and the self-alias guard.

  **`@ifc-lite/viewer`**

  - New `duplicateEntity(modelId, sourceExpressId, direction?)`
    slice action. Wraps the create-package builder, sets the
    mutation-view alias, and clones the source's mesh data into
    the geometry result with the offset applied — so the duplicate
    appears in 3D the moment the action fires, not just in the
    export overlay. Per-vertex `entityIds` arrays are filled with
    the new globalId so picking and selection resolve correctly.
  - New `DuplicateDirection` type (`+X` / `-X` / `+Y` / `-Y` /
    `+Z` / `-Z`). Magnitude per axis = the source's bounding-box
    dimension on that axis, so a 3m wall steps 3m and a 0.4m
    column steps 0.4m. Falls back to a 1m step when the source
    has no mesh in geometry.
  - Right-click menu's "Duplicate" item is now a `DuplicateRow`:
    primary clickable label on the left (defaults to +X), 6 axis
    chips on the right (→ ← ↗ ↙ ↑ ↓). Tooltips spell out
    "+X (east)" through "−Z (down)".
  - `⌘D` defaults to +X. `⇧⌘D` = +Z (up), `⌥⌘D` = +Y (north) —
    modifier shortcuts for power users without forcing a mouse
    trip to the chip row. Selection moves to the new globalId so
    a Cmd+D chain ("stamp a row of columns") works without
    re-clicking.
  - **`resolveGlobalIdFromModels` two-pass overlay fallback** —
    the federation resolver previously gated each model's id range
    at parse-time `maxExpressId`, which excluded every
    overlay-allocated id from selection. The fix: a second pass
    consults each model's mutation view via `getNewEntity(localId)`
    so overlay duplicates resolve to the right model with the
    right local id. Without this, the property panel saw the
    duplicate as "UNKNOWN / Unknown / no property sets" because
    the alias couldn't take effect on a wrongly-resolved id.
  - PropertiesPanel falls back to the overlay `NewEntity` record
    for type / name / GUID / Description / ObjectType when the
    parsed `entityNode` comes up empty. The bSDD attribute list
    synthesises from the schema-defined positional names. The
    Materials / Classifications / Documents / structural
    Relationships sections all route through a new
    `lookupExpressId` (alias-resolved) so they query the source's
    parsed maps directly.

  After: a freshly-duplicated wall is genuinely first-class — name
  reads, properties show, quantities show, material layers show,
  classifications show, documents show, and a round-tripped STEP
  file carries every association.

- [#576](https://github.com/louistrue/ifc-lite/pull/576) [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC scheduling entity support across the scripting SDK, LLM assistant, and
  CLI headless backend.

  **Create API** — `IfcCreator` gains `addIfcWorkSchedule`, `addIfcWorkPlan`,
  `addIfcTask` (with inline `IfcTaskTime`), `addIfcRelSequence` (with
  `IfcLagTime`), `assignTasksToWorkSchedule` (`IfcRelAssignsToControl`),
  `assignProductsToTask` (`IfcRelAssignsToProcess`), and `nestTasks`
  (`IfcRelNests`).

  **SDK** — new `bim.schedule` read namespace (`data()`, `tasks()`,
  `workSchedules()`, `sequences()`) backed by the parser's
  `extractScheduleOnDemand`. New `ScheduleBackendMethods` is now part of
  `BimBackend`; the viewer's `LocalBackend`, the `RemoteBackend` proxy, and the
  CLI `HeadlessBackend` all implement it.

  **Sandbox** — new `bim.schedule.*` QuickJS namespace plus schedule methods on
  `bim.create.*`, all carrying LLM semantic contracts so the auto-generated
  system prompt teaches the assistant when to use them. Autocomplete types
  (`bim-globals.d.ts`) regenerated.

### Patch Changes

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04)]:
  - @ifc-lite/mutations@1.15.0
  - @ifc-lite/parser@2.2.0

## 1.14.5

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

## 1.14.4

### Patch Changes

- [#380](https://github.com/louistrue/ifc-lite/pull/380) [`7fb3572`](https://github.com/louistrue/ifc-lite/commit/7fb3572fe3d3eb8076fca19e26a324c66bd819de) Thanks [@louistrue](https://github.com/louistrue)! - Fix 10 bugs from v0.5.0 test report

  **@ifc-lite/cli:**

  - fix(eval): `--type` and `--limit` flags no longer parsed as part of the expression
  - fix(mutate): support multiple `--set` flags and entity attribute mutation (`--set Name=TestWall`)
  - fix(mutate): restrict ObjectType writes to entities that actually define that attribute
  - fix(ask): exterior wall recipe falls back to all walls with caveat when IsExternal property is missing
  - fix(ask): WWR calculation uses exterior wall area per ISO 13790, falls back only when IsExternal data is truly missing
  - fix(ask): generic count recipe matches any type name (`how many piles` → IfcPile)
  - fix(ask): add largest/smallest element ranking recipes
  - fix(stats): add IfcPile and IfcRamp to element breakdown
  - fix(query): warn when group-by aggregation yields all zeros (missing quantity data)

  **@ifc-lite/create:**

  - fix: generate unique GlobalIds using crypto-strong randomness (Web Crypto API) with per-instance deduplication

## 1.14.3

### Patch Changes

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Add `addIfcGableRoof`, `addIfcWallDoor`, and `addIfcWallWindow` to the creation API and expose them through the sandbox bridge.

  Add richer IFC-aware query access in the sandbox for selection, containment, spatial paths, storeys, and single property/quantity lookups.

  Harden geometry generation guidance and validation so scripts use the correct roof and wall-hosted opening helpers, and improve prompt context around hierarchy, selection, and storey structure for multi-level generation.

## 1.14.2

## 1.14.1

## 1.14.0

### Minor Changes

- [#274](https://github.com/louistrue/ifc-lite/pull/274) [`060eced`](https://github.com/louistrue/ifc-lite/commit/060eced467e67f249822ce0303686083a2d9199c) Thanks [@louistrue](https://github.com/louistrue)! - Rename all public API methods to IFC EXPRESS names (`addWall` → `addIfcWall`, `addStorey` → `addIfcBuildingStorey`, etc.), fix STEP serialisation bugs (exponent notation, `IfcQuantityCount` trailing dot, `FILE_DESCRIPTION` double parentheses), add safety guards (`toIfc()` finalize-once, stair riser validation, `vecNorm` zero-length throw, `trackElement` missing-storey throw), and harden SDK create namespace (`download()` throws on missing backend, PascalCase params in `building()` helper).
