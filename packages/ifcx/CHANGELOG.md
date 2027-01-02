# @ifc-lite/ifcx

## 8.0.2

### Patch Changes

- [#16260](https://github.com/LTplus-AG/ifc-lite/pull/16260) [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite convert --ifcx-mode products` now stops before writing a partial IFC file when a recorded shape is missing, lacks a valid bake marker, is stored at the wrong content path, or fails its checksum. CLI 0.61.0 documented this as a warning that still wrote the remaining products; the command now exits 1 and writes no output. The error names the element and output so you can regenerate the affected geometry.

- [#16184](https://github.com/LTplus-AG/ifc-lite/pull/16184) [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65) Thanks [@louistrue](https://github.com/louistrue)! - Opening an IFCX file or a set of layers now warns when the reader skips a malformed mesh, cannot find a child or inheritance target in the active layers, or reads a unitless numeric quantity large enough to lose digits. The warnings give an example from the model. The file still opens and values stay numeric. Does not cover some missing links below a deleted template or every kind of damaged mesh (such as out-of-range face vertex indices).

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.
- Updated dependencies [[`14dd1aa`](https://github.com/LTplus-AG/ifc-lite/commit/14dd1aa2cfe7ffadfc9467197b7bea20d104c455), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3)]:
  - @ifc-lite/pointcloud@0.16.5
  - @ifc-lite/mutations@8.0.1

## 8.0.1

### Patch Changes

- [#16043](https://github.com/LTplus-AG/ifc-lite/pull/16043) [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282) Thanks [@louistrue](https://github.com/louistrue)! - Resolve `bsi::ifc::presentation::diffuseColor` and `opacity` from the recorded material node reference for newly-appearing or material-switched evaluated parametric meshes, in both `parseIfcx` and `ParametricScene.evaluate`.

- [#16007](https://github.com/LTplus-AG/ifc-lite/pull/16007) [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2) Thanks [@louistrue](https://github.com/louistrue)! - Allow `bsi::ifc::presentation::diffuseColor` and `bsi::ifc::presentation::opacity` inherited via the `material` edge from a `bsi::ifc::material` node during parametric bake verification, so coloured material nodes pass verification and re-evaluate cleanly on composed layer edits while non-material templates and geometry/transform overrides remain rejected.
- Updated dependencies [[`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 8.0.0

### Major Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Keep the original file. Before exporting an older pinned `ifcx-param/1.0` occurrence, regenerate its geometry from the pinned definition, data package and original inputs using the matching evaluator (0.6.0 for this release) and the intended project profile. Never paste a digest into an old record.
  
  `readExportScene` and `readEvaluatedExportScene` report an `instanceStatus` fault for a missing or malformed bake profile digest or an invalid project profile. When the file contains the definition, they also check that the digest matches the effective profile and that the outputs include required unconditional clearances. Export adapters must skip faulted elements and all elements they host, directly or indirectly.
  
  When constructing an `IfcxParamSliceResult` with `status: 'ok'` from `@ifc-lite/wasm/ifcx-param`, include the evaluator's `bakeProfileDigest` string. Update adapters and test fixtures that construct these results. Callers that only read existing fields need no changes.

### Minor Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Use ifcx-param 0.6.0 in the CLI, viewer, MCP and geometry runtime. Batch output and evaluated drafts record the effective bake profile. Readers check stored geometry against the project profile and report missing material nodes. Regenerate older language-1.0 bakes from their original inputs before using the product exporter.

### Patch Changes

- Updated dependencies [[`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/mutations@8.0.0

## 7.0.0

### Major Changes

- [#15409](https://github.com/LTplus-AG/ifc-lite/pull/15409) [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9) Thanks [@louistrue](https://github.com/louistrue)! - An export no longer drops properties when the edit session has no property reader. With `new MutablePropertyView(null, id)`, or with the empty `store.properties` table of a parsed file, a STEP export wrote an edited set with the edited property alone and lost the type that property has in the file. An IFCX export left out the properties of every element. The exporters now read them from the store they export, so an edit keeps the other members and their types. `IfcxWriter` does the same with the `properties` table it is given, which it used to ignore beside such a view. A reader set by the caller is never replaced, and the view is not changed by an export.
  
  STEP, IFCX and Parquet exports refuse edits made without a reader when they would change a predefined set or rename a set or property ambiguously. An export can also refuse a safe edit, for example when replacing an ordinary set twice beside a predefined set of the same name, or combining edits with detaches and renames. Undo the affected edits and repeat them with the reader connected.
  
  In a view without a reader, an explicit property or quantity deletion made before a reader is attached is now kept as a deletion (unless the whole set is already masked), so connecting a reader later or exporting keeps the member deleted instead of showing the file's value again — also after undo and redo, after the session was saved and opened again, and from an imported journal. `getEffectiveChanges()` lists such a deletion. `deleteProperty` still returns `null` for a property such a view cannot see. `MutablePropertyView.hasPropertyBase()` is now `false` for a property table without rows. `MutablePropertyView.refuseBlindEdits()` is new: an exporter of your own can call it with the sets of the file to refuse the same edits.
  
  Copying or splitting an element without a reader keeps the other properties and quantities when one member was deleted. After restoring a session, edits to members of an ordinary set created explicitly beside a predefined set of the same name can still be exported.

- [#15693](https://github.com/LTplus-AG/ifc-lite/pull/15693) [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc) Thanks [@louistrue](https://github.com/louistrue)! - `readExportScene` now returns typed values, catalogue entries, classifications, ports, materials and definition references. Code constructing an `ExportScene`, `ExportElement` or `ExportType` must provide the new fields. Use the order of the lists in place of `order`, and `catalog.articleNumber` in place of `tag`.
  
  Stored inputs follow the type edge for the occurrence class. The reader visits siblings by child name in Unicode code point order.

- [#15852](https://github.com/LTplus-AG/ifc-lite/pull/15852) [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21) Thanks [@louistrue](https://github.com/louistrue)! - IFCX files with ifcx-param data are checked against the limits of ifcx-param before they are parsed, and so is every file that is composed with one. Raw bytes must be valid UTF-8 without a leading byte order mark. The limits include 500 MB, 1,000,000 entries, 10,000,000 attributes, 64 levels of nesting, 1,000,000 points in one mesh and 50,000,000 in all, 4 MiB in one embedded document and 64 MiB in all, and no two members of the same name in one object. A file that breaks a rule is refused with an `IfcxIntakeError`, whose `code` and `reason` say which, and the viewer shows the reason. Files without such data are read as before, unless they are composed with one that has it. In the CLI, a ref is not moved to layers that break these limits together. `readIfcxStack` applies the rules to files that are parsed in another way.

- [#15534](https://github.com/LTplus-AG/ifc-lite/pull/15534) [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349) Thanks [@louistrue](https://github.com/louistrue)! - The derived record of a parametric occurrence is checked when an IFCX file is read. A record of language `ifcx-param/1.0` with a wrong or unknown member is reported as `invalid` with code `invalidStamp`, and one that lacks a member, or whose definition declares ports it does not have, as `unverified`. A member of a later release, such as `cuts`, is unknown in a record of this language. Its stored ports are compared with their digest, also when the file does not hold the definition: a fault is reported as `invalid` with code `portShape` or `portDigest`, beside the status of the occurrence, and does not stop an evaluation. `ParamDiagnostic` has a new optional `pointer` that names the member at fault.
  
  Files baked with ifcx-param 0.4.0 store ports without a digest. They still open with the same geometry, and report `portDigest` until they are baked again. The viewer writes these reports to the console only.
  
  **For callers of `@ifc-lite/ifcx`:** an occurrence whose record of language `ifcx-param/1.0` has a wrong or unknown member, apart from its ports, is no longer evaluated, also when its inputs have changed. It reports `invalid`, and its stored geometry stays. `onParamDiagnostic` can now be called twice for one occurrence, once for its status and once for its stored ports. It was called at most once before.

- [#15534](https://github.com/LTplus-AG/ifc-lite/pull/15534) [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349) Thanks [@louistrue](https://github.com/louistrue)! - Parametric occurrences are evaluated from their whole nodes and with the data packages and supplied meshes their file embeds, so definitions that look values up in a package evaluate. ifcx-param checks the stored values first: a value of the wrong kind or one no catalog row has is reported as `failed` with its code, and the stored geometry stays.
  
  - `EvaluationRequest` has the new members `file` and `nodesJson`, and an `Evaluator` can have a `release(file)`. An evaluator that reads `definitionJson` and `valuesJson` works as before.
  - The evaluations of one file may take 120 seconds together (`fileTimeoutMs`). A missed deadline is now `pending`; `createIfcxEvaluator().evaluate` rejected before. An evaluation that needs too much memory and one past the per-file limits of ifcx-param are `pending` too.
  - With the evaluator of `@ifc-lite/param-runtime`, an occurrence is no longer evaluated when two inheritance branches supply the same key from a single ancestor: it reports `failed` with code `inheritsConflict`. The same goes for inheritance more than 8 edges deep, with code `unsupported`. Both were evaluated before, and the stored geometry stays. A value from two different ancestors still reports `invalid`, as before.
  - `@ifc-lite/wasm/ifcx-param` has the new class `IfcxParamFile`. `evaluateIfcxParamSlice` is unchanged.
  
  **For callers of `@ifc-lite/ifcx`:** code that calls an `Evaluator` itself has to pass the new members `file` and `nodesJson`.

### Minor Changes

- [#15905](https://github.com/LTplus-AG/ifc-lite/pull/15905) [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f) Thanks [@louistrue](https://github.com/louistrue)! - Add `applyParamDraftOps` and `viewParamDraft` for editing and previewing parametric IFCX objects in a draft layer. Placement and input changes use a caller-supplied evaluator to update properties, geometry and dependency stamps. Moves and deletions work offline.
  
  Placement also keeps base paths reserved when a full draft snapshot omits a deleted object.

- [#15913](https://github.com/LTplus-AG/ifc-lite/pull/15913) [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0) Thanks [@louistrue](https://github.com/louistrue)! - Allow `parseIfcx` callers to request the original parsed file for draft edits. With both `retainParametric` and `retainDraftSource` enabled, a model with parametric occurrences returns `draftSource`.

- [#15867](https://github.com/LTplus-AG/ifc-lite/pull/15867) [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21) Thanks [@louistrue](https://github.com/louistrue)! - Write extruded and revolved solids in the IFC4 and IFC4.3 export of IFCX files with ifcx-param data.
  
  `exportParametricIfcx` takes an `evaluator`, and `ifcxParamEvaluator` in `@ifc-lite/ifcx` makes one of the package `ifcx-param`. Extrusions, blocks and revolutions become `IfcExtrudedAreaSolid` and `IfcRevolvedAreaSolid`; a body with a cut or union is written as a mesh, as a whole, and a notice names the operation. `ifc-lite convert --ifcx-mode products --ifcx-geometry solids` does the same on the command line. An occurrence that pins another definition than its type is now left out with a report, and a type no longer passes on its name, classification or IFC attributes to its occurrences.

- [#15842](https://github.com/LTplus-AG/ifc-lite/pull/15842) [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7) Thanks [@louistrue](https://github.com/louistrue)! - `parseIfcx` and `parseFederatedIfcx` have the new option `retainParametric`. The result then has `parametric`, a `ParametricScene` that gives the parametric occurrences of the file and evaluates one of them with other values. The parsed result stays as it is.

- [#15900](https://github.com/LTplus-AG/ifc-lite/pull/15900) [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6) Thanks [@louistrue](https://github.com/louistrue)! - The MCP `param_*` tools can resolve pinned definitions, data packages and meshes in an open IFCX model or a draft layer. Use `model_id` or `draft_id` to select the source. An unresolved pin reports where the tool looked.
  
  `@ifc-lite/ifcx` now exposes embedded documents through the `onEmbeddedDocuments` parse option and the `embeddedDocuments` function for composed scenes.

- [#15703](https://github.com/LTplus-AG/ifc-lite/pull/15703) [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459) Thanks [@louistrue](https://github.com/louistrue)! - Properties written by `IfcxWriter` no longer replace each other when a set or property name contains `::`. A set name that contains `::`, ends in `:` or is empty is written in an escaped form, `user::::A%3A%3AB::C` for property `C` of `A::B`; every other key stays as it was. The new `parseUserKey` splits such keys.
  
  Reading a `user::` key now ends the set name at the first `::` and keeps its spelling: `user::A::B::C` is property `B::C` of `User A`, where it was `C` of `User A B`, and `user::custom::X` belongs to `User custom`, where it was `User Custom`.

### Patch Changes

- [#15669](https://github.com/LTplus-AG/ifc-lite/pull/15669) [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets whose name ends in a colon keep their name in IFCX snapshots of a shared room, in published viewer edits and in layers drafted over MCP. Before, `Rate` in the set `Cost:` was written like `:Rate` in the set `Cost`, so one value replaced the other. All other names are written as before.

- [#15866](https://github.com/LTplus-AG/ifc-lite/pull/15866) [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94) Thanks [@louistrue](https://github.com/louistrue)! - Harden `@ifc-lite/ifcx` against malformed meshes/colors, spatial and imported-graph DAG expansion DoS, deep recursion stack overflows, `__proto__` prototype mutation/data loss, BigInt unit DoS, cycle memoization corruption, and non-finite export transforms.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep federated IFCX exports aligned with the layers that produced the model, even when progress callbacks add overlays. With all layers off, the viewer can still write newly created rows to JSON and IFCX. Exports that need STEP bytes refuse the retained IFCX base. Full and changes-only exports also honor clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName`.

- [#15899](https://github.com/LTplus-AG/ifc-lite/pull/15899) [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306) Thanks [@louistrue](https://github.com/louistrue)! - Prepare internal support for moving and deleting parametric occurrences in IFCX drafts. Moves use the storey coordinate system. Deleting one occurrence preserves geometry shared with another.

- [#15783](https://github.com/LTplus-AG/ifc-lite/pull/15783) [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93) Thanks [@louistrue](https://github.com/louistrue)! - Build IFCX spatial lookups faster for large buildings while keeping shared elements in first-seen order.

- [#15815](https://github.com/LTplus-AG/ifc-lite/pull/15815) [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106) Thanks [@louistrue](https://github.com/louistrue)! - Reduce large-model IFCX composition, property extraction, and export overhead by backtracking shared cycle sets, indexing federated layer lookups, hoisting namespace tables, and eliminating per-entity temporary arrays and property objects.

- [#15845](https://github.com/LTplus-AG/ifc-lite/pull/15845) [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43) Thanks [@louistrue](https://github.com/louistrue)! - A baked parametric object whose definition looks values up in a data package is no longer reported as `unverified` with that code when the packages in its record are the ones the definition pins. The digest of the definition covers them.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the difference between a missing `Name` and an explicitly empty name
  when reopening IFCX. Attribute filters now read the same name as the dedicated
  name filter, including readable containment labels, and can match nonempty
  `Description` values.

- [#15802](https://github.com/LTplus-AG/ifc-lite/pull/15802) [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate quadratic set copying, array shifting, and linear edge-name scans in composed-graph traversal helpers (`findTraversalSeeds`, `walkComposedFrames`, `getFrameLineage`, `collectIncomingEdgeNames`).

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - When exporting with a mutation view, `IfcxWriter` now applies edits to
  `GlobalId`, `Name` and `Description` on existing and newly created elements.
  It uses the model's attribute order so IFC2X3 approvals keep their correct
  names and descriptions.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15859](https://github.com/LTplus-AG/ifc-lite/pull/15859) [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357) Thanks [@louistrue](https://github.com/louistrue)! - Preserve user property set names across repeated IFCX exports and avoid saving stale copies of edited entity names and descriptions.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.
  
  Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.
  
  `@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.

- [#15703](https://github.com/LTplus-AG/ifc-lite/pull/15703) [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an IFCX node that others inherit from, such as a type, no longer deletes those others and what they hold. `ifclite::deleted` now counts only for the node that states it and for its children, in `composeIfcx`, `composeFederated`, `bakeLayers` and shared rooms.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`ca76318`](https://github.com/LTplus-AG/ifc-lite/commit/ca76318d6a127d8d348defe9b7672a00c203a4a1), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/pointcloud@0.16.4
  - @ifc-lite/encoding@2.6.1

## 6.2.1

### Patch Changes

- [#15438](https://github.com/LTplus-AG/ifc-lite/pull/15438) [`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf) Thanks [@louistrue](https://github.com/louistrue)! - Skip unchanged occurrence-spelled `bsi::ifc::class` updates on IFCX type nodes (e.g. `hello-wall.ifcx` `IfcWindow` typed as `IfcWindowType`) when no local type override exists, and guard `@ifc-lite/ifcx` class-code reads against non-string `bsi::ifc::class.code` values so malformed room snapshots never crash reconstruction with `toUpperCase is not a function`.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0

## 6.2.0

### Minor Changes

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15075](https://github.com/LTplus-AG/ifc-lite/pull/15075) [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the georeferencing of the model, with the edits of the session over it. Before, neither was in the file. The offsets and the scale are converted to metres, the unit of IFCX geometry. A changes-only file holds an edited georeferencing, also when that is the only edit.
  
  `Ifc5Exporter` takes the edits as `georefMutations`. What the format cannot hold, such as a reference system without an EPSG code or an incomplete map conversion, is left out and named with the reason in `stats.georeferencingLeftOut`. The viewer and `ifc-lite convert --schema IFC5` show it. `resolveIfc5Georeference` gives the same answer before an export. A georeferencing that a shared room cleared stays out of the file, and a changes-only file takes it away from its source.
  
  `@ifc-lite/ifcx` exports `checkIfcxGeoreference`, the rule of its reader, for writers, and `parseIfcx` returns the paths of the nodes that carry the value as `georeferencePaths`. In `@ifc-lite/parser`, `MapConversion.unstated` names the coordinates the file does not state, which are still read as 0, `MapConversion.zeroFactors` names factors the file states as 0, `IfcDataStore.sourceGeoreferencing` keeps what the file states where a shared room replaced `georeferencing`, and `GeoreferenceInfo.ifcxPaths` holds those paths.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - `parseIfcx` and `parseFederatedIfcx` take `knownIds`: the ids earlier versions of the document were given, by path. An entity at a known path keeps its id, and the id of a deleted one is never given out again. Ids that are given twice, or that do not fit, are refused with the reason. `resolveNodePaths` resolves edges that name their target by a path (`project/level`), as composition does.

- [#15167](https://github.com/LTplus-AG/ifc-lite/pull/15167) [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0) Thanks [@louistrue](https://github.com/louistrue)! - IFCX layer files keep every digit of large integers beyond 2^53 ([#15106](https://github.com/LTplus-AG/ifc-lite/issues/15106)). Adds `parseIfcxLayerJson` to `@ifc-lite/ifcx` and updates layer hashing (`canonicalizeLayer` / `computeLayerId`), the CLI layer commands (`layer publish`, `load`, `push`, `bake`), the collab-server layer registry (HTTP and disk store), and the viewer's layer registry client and store to agree on exact JSON integer literals while preserving `blake3` layer ID compatibility with existing stored numeric typed records.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export contains the quantities of the elements. They were left out before, and the export did not say so. With `onlyKnownProperties: false` (also used by "Export modified IFC" and `ifc-lite convert`) every quantity is written with its set, type and unit, and is the same after the file is opened again. By default only the quantities the official IFC5 schema has a name for are written, as for properties. Values from a STEP file are written in SI units, since IFCX has no project units: 3000 mm become 3 m.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` lists each quantity that is not in the file and why. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. IFCX files read a value of type `IfcQuantityLength`, `IfcQuantityArea` and so on as a quantity of that type, in any set.

- [#15228](https://github.com/LTplus-AG/ifc-lite/pull/15228) [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009) Thanks [@louistrue](https://github.com/louistrue)! - A quantity keeps what it measures when a file is shared in a room. A quantity named `Duration` that is a time in the file is a time for everyone, and no longer a length because of its name. A quantity whose own unit cannot be converted into the unit of the file is in the room again, shown in its own unit, or without a unit if that is not known. It keeps this when someone who joined shares the model again.
  
  When someone who joined exports the model as IFC, an added or changed quantity is written with its type and in the unit of the file. If the file has no readable unit of that kind, the quantity is written with the unit it was given. If the type or the unit is not known, or the element has the set or the quantity more than once under that name, the change is not written, the file keeps what it had, and the export names every such quantity. This also holds for a merged export.
  
  Edits to quantities still stay on the device where they are made; the viewer says so.
  
  New in `@ifc-lite/collab`: `declaredQuantity`, `listDeclaredQuantities`, an optional declaration for `setQuantityValue`, and `quantityTypes` for `seedFromStep`. New in `@ifc-lite/ifcx`: `guessQuantityType`.

### Patch Changes

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Read `PARAMETER_VALUES_SET` from `@ifc-lite/data` so importing `@ifc-lite/ifcx` (and `@ifc-lite/parser`) does not eagerly load `@ifc-lite/mutations`.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - The IFCX export writes every element of the model, wherever it hangs, except openings; type objects are not written either. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. What the file says bounds a space is written as such, and no longer moves a wall out of its storey. Elements in a loop of relations and elements that share a GlobalId are written too.
  
  `Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings and the type objects that the session changed. `stats.parametricDataLeftOut` lists the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.
  
  The new option `changesOnly` writes a file that is laid over its source: it changes the place of an element in the tree only if the session created or moved it. An element of the source keeps its GlobalId there, and `stats.globalIdsLeftOut` names those whose edited GlobalId is not in the file. `changesOnly` cannot be combined with `preserveStep`.
  
  An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file. `DerivedEntities.parametric` lists the entities of an IFCX file that have parametric data, their own or their type's.
  
  `MutablePropertyView.getEditedEntityIds()` lists the entities that a session's edits name.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - IFCX files whose node paths contain a slash can be used as layers. `parseFederatedIfcx` and `addIfcxOverlay` left out every such node, without a message. A layer entry that names a child by the names that lead to it, such as `wall/Window` for a node with another path, is still left out, now with a warning that names it. References by child names also work below a node with a slash in its own path, such as `/wall/Window`. An export of several layers says which layers hold a node it leaves out because it is not below the project.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - A space inside another space now has a storey as soon as the file is opened ([#14643](https://github.com/LTplus-AG/ifc-lite/issues/14643)).
  
  `spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting.
  
  `effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey of the file that is not connected to the project never counts. `effectiveStoreyId` returns `undefined` for the elements on such a storey. A storey created in the session counts while it or the new building above it has no parent yet, also when its building was deleted in the session. For this, `EffectiveSpatialContext` has a new optional function `isCreated`. A caller that builds its own context and leaves it out gets no storey for a new storey until the storey is connected to the project.
  
  `resolveDuplicateSource` follows the same rule. A storey of the file that is not connected to the project counts once a relationship added in the session connects it.
  
  The server parses a file again the next time a client uploads it, so that its rooms get their storeys. A model opened only by its hash answers `404` until you upload the original file again.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0

## 6.1.0

### Minor Changes

- [#14551](https://github.com/LTplus-AG/ifc-lite/pull/14551) [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2) Thanks [@louistrue](https://github.com/louistrue)! - Export IFCX files with ifcx-param data as IFC4 and IFC4.3.
  
  `exportParametricIfcx` in `@ifc-lite/create` writes product types, occurrences, stored geometry, placements and the spatial structure, with the same GlobalIds in every export, and reports everything it leaves out. Properties, catalogue entries, ports, materials and classifications are not written yet, and are reported. `readExportScene` in `@ifc-lite/ifcx` reads the content for it. The IFCX reader now also recognises a type node of a `StandardCase` class, such as `IfcWallStandardCase`, and no longer draws it as an element. That is a node which another one inherits as its type, or which has `ifcxparam::row` or `ifcxparam::catalog` and no type of its own.

### Patch Changes

- Updated dependencies [[`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/encoding@2.6.0
  - @ifc-lite/pointcloud@0.16.3

## 6.0.0

### Major Changes

- [#14357](https://github.com/LTplus-AG/ifc-lite/pull/14357) [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab) Thanks [@louistrue](https://github.com/louistrue)! - Report stored IFCX bake digest failures while retaining the layer. Keep mismatched meshes visible for inspection and separate from geometry available to analysis and export.
  
  Breaking change for IFCX readers. The `meshes` array no longer includes stored geometry that fails its output digest check. To display all geometry, render `displayOnlyMeshes ?? []` alongside `meshes` and use `paramDiagnostics` to warn about affected objects. Keep analysis and export on `meshes` alone.

### Minor Changes

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14261](https://github.com/LTplus-AG/ifc-lite/pull/14261) [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a) Thanks [@louistrue](https://github.com/louistrue)! - Read parametric IFCX as the ifcx-param 1.0 draft defines it.
  
  - Geometry on a type node is no longer drawn as a placed object. Occurrences still draw what they inherit. A classless `*Type` target under a classed ancestor is a type as well, so its mesh is not drawn twice.
  - `ParamDiagnostic` has the status `unverified`: the stored bake was not evaluated by this reader. It has no code when every stamp and digest matches. Checks that could not finish used to report `pending` with code `unverified`; they now report `unverified` with that code, or `limitMesh` for a baked mesh over the point limit.
  - Each occurrence reports at most one status. One that the evaluator refreshed reports none.
  - A bake whose digests do not match is reported as `invalid` also when the file does not hold its definition.
  - A digest mismatch is reported before any check that could not finish. Baked geometry without a derived record is checked too.
  - An evaluation that has the stored source hash but other geometry is reported as `unverified` with code `outputDigest`.
  - An inherited input that cannot be evaluated now reports `stale` with code `unverified`.
  - A missing definition is still `unresolved`, now with a code when the stored bake could not be checked either.

### Patch Changes

- [#14482](https://github.com/LTplus-AG/ifc-lite/pull/14482) [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773) Thanks [@louistrue](https://github.com/louistrue)! - A child removed with a `null` edge now leaves the composed model with its subtree. `composeIfcx` and `composeFederated`, and with them `parseIfcx`, `parseFederatedIfcx`, `addIfcxOverlay` and `bakeLayers`, used to turn it into a root, so it was still listed and drawn. The final result decides: a node goes when nothing holds it any more and every edge it lost was lost to an explicit `null`. It stays when any edge still holds it, when its edge is set again or when it moved to another parent, and a node that never had a parent stays a root. A child displaced by another target on one of its edges always stays, so separate files that use one edge name for different children keep both. A child whose former parents all hang below it now is the new root, not a removed node. A type or material definition stays while a remaining node inherits it.

- [#14358](https://github.com/LTplus-AG/ifc-lite/pull/14358) [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125) Thanks [@louistrue](https://github.com/louistrue)! - Share embedded definition validation between IFCX properties and evaluation. Keep derived parameter values read-only while allowing ordinary property sets of the same name.

- [#14378](https://github.com/LTplus-AG/ifc-lite/pull/14378) [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498) Thanks [@louistrue](https://github.com/louistrue)! - Use IFCX's SI unit context for typed measures without reading a STEP project unit assignment. Preserve authored unit symbols on typed properties and quantities.
- Updated dependencies [[`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/data@7.4.0
  - @ifc-lite/mutations@5.2.0
  - @ifc-lite/pointcloud@0.16.2

## 5.0.0

### Major Changes

- [#13344](https://github.com/LTplus-AG/ifc-lite/pull/13344) [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982) Thanks [@louistrue](https://github.com/louistrue)! - Keep the stored geometry and report invalid type overrides, inherited key conflicts and mismatched baked mesh digests before dispatching parametric evaluation.
  
  **Breaking change** — IFCX composition and `PathEntry.hierarchicalPaths` now enforce expansion limits. Excessive template or nested alias expansion can raise `RangeError` during composition. Reading a very large alias list can also raise `RangeError` instead of returning an incomplete list. For a known path, use `pathIndex.resolvePath(path)` to avoid enumerating aliases. See the parsing guide for the limits.

### Minor Changes

- [#13219](https://github.com/LTplus-AG/ifc-lite/pull/13219) [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040) Thanks [@louistrue](https://github.com/louistrue)! - Allow IFCX parsing and overlay composition to evaluate stale parametric geometry through an injected evaluator. Add a browser worker adapter for the IFCX parameter slice.

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13389](https://github.com/LTplus-AG/ifc-lite/pull/13389) [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969) Thanks [@louistrue](https://github.com/louistrue)! - Drop dependencies that nothing imports: `@ifc-lite/spatial` (and a duplicate `@ifc-lite/export` devDependency) from `@ifc-lite/sdk`, `@ifc-lite/cache` from `@ifc-lite/cli`, `@ifc-lite/create` from the viewer HTML package, and unused dev tooling from `@ifc-lite/encoding` and `@ifc-lite/ifcx`. No exports or runtime behaviour change.

- [#13188](https://github.com/LTplus-AG/ifc-lite/pull/13188) [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04) Thanks [@louistrue](https://github.com/louistrue)! - Prepare the internal IFCX evaluator seam and detect stale parametric bake stamps using the composed inputs hash.
- Updated dependencies [[`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`6471664`](https://github.com/LTplus-AG/ifc-lite/commit/6471664175db76e0f006123be8a2f660d28cd2aa), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`50c84cd`](https://github.com/LTplus-AG/ifc-lite/commit/50c84cda008ea4620cd6008e26ec85107bd9cfb5), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858)]:
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/pointcloud@0.16.1
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1

## 4.8.1

### Patch Changes

- [#12778](https://github.com/LTplus-AG/ifc-lite/pull/12778) [`dbad45b`](https://github.com/LTplus-AG/ifc-lite/commit/dbad45bbd8fdbb873722ddfc760528a5655ebc32) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal RFC 8785 (JCS) canonicaliser for ifcx-param hashes, checked against shared vectors. Not exported yet.

- [#12773](https://github.com/LTplus-AG/ifc-lite/pull/12773) [`94d4861`](https://github.com/LTplus-AG/ifc-lite/commit/94d48617f9f29998f77c783cba8f48d812dbb603) Thanks [@louistrue](https://github.com/louistrue)! - `parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay` now share one async finalize step. Results are unchanged. `addIfcxOverlay` awaits it, so a rejection during extraction still rolls the overlay back.
- Updated dependencies [[`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/mutations@4.2.3

## 4.8.0

### Minor Changes

- [#12404](https://github.com/LTplus-AG/ifc-lite/pull/12404) [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2) Thanks [@louistrue](https://github.com/louistrue)! - New `readProvenance` returns a `StoredProvenance`: the stored manifest as
  it can actually be read. A layer from another tool or older history could
  lack an author, store a principal that is not a string, or omit `created`
  or `intent`, and every reader crashed with `Cannot read properties of
  undefined`. With `readProvenance`, `author` is always present with `kind`
  and `principal` set to `undefined` when unreadable, `created` and `intent`
  are optional, and a `null` or non-object manifest reads as no manifest.
  Fields that gate merges read fail-closed: an unreadable check reads as
  failing, a declared base never reads as baseless (an id with no readable
  kind is kept as a layer base, an unreadable id matches nothing), an
  unreadable scope claim is kept as text that matches nothing, and a merge
  record naming its candidate stays a merge record. `readProvenance` returns
  the fields the v1 schema declares, and only those: a valid manifest's
  declared fields read back unchanged, and a key the schema does not declare
  (such as an extra author key) is not returned. `getProvenance` is unchanged
  and now deprecated: it returns the stored value unchecked, including any
  undeclared key. Stored files are not rewritten. No existing exported type
  changes shape, so this is a minor bump.
  
  Readers moved to `readProvenance`:
  - CLI `layer log` keeps its output from [#12390](https://github.com/LTplus-AG/ifc-lite/issues/12390) and reads through
    `readProvenance`. `layer rebase` authors the rebased layer as the rebaser
    when the stored principal names nobody, and as `agent` when the stored kind
    is unreadable, so the approval gate still applies. When rebase keeps the
    stored principal, it copies the raw author record, including undeclared keys.
  - `@ifc-lite/merge`: a candidate with no readable author kind or with a
    missing, empty, or whitespace-only author principal needs approval on a
    `requireHumanApproval` ref, like a manifest-less one.
  - MCP `add_review_feedback` and `respond_to_review` work on such a layer.
  - Collab server: an authenticated push of a manifest with no author is
    refused with 403, and review approval and merge of a stored author-less
    layer answer 200 / 403 instead of 500. The push gate still validates the
    manifest as pushed. At the protected-ref merge gate and the self-approval
    check, a blank or whitespace principal counts as no author, so such a
    layer is refused at merge like an author-less one (before, it merged).
  - Viewer provenance panel shows such a layer with an unknown author instead
    of a "malformed manifest" notice.

### Patch Changes

- Updated dependencies [[`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515)]:
  - @ifc-lite/mutations@4.2.2

## 4.7.2

### Patch Changes

- [#12203](https://github.com/LTplus-AG/ifc-lite/pull/12203) [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314) Thanks [@louistrue](https://github.com/louistrue)! - A blank user ('' or whitespace only) is no longer treated as a person. The library functions treat one as absent and never throw for it; the app boundaries (CLI flags, MCP tool inputs, viewer operations) refuse it with a clear error.
  
  - `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it no longer matches a blank reviewer entry (its reviews are unowned, like any caller without a user), and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
  - `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the default author `ifc-lite` when given a blank one, and `createBCFFromIDSReport` uses its default author; none of them throw. New export `namesAuthor(author)` is that rule, for callers that want to refuse a blank author themselves. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
  - `@ifc-lite/ifcx`: `createProvenanceManifest` records a blank `author.principal` as `unknown` instead of keeping the blank name (an empty one used to throw). Stored manifests are not rewritten.
  - `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`, and `layer publish`, `merge`, `revert` and `rebase` on a blank `--principal`. `layer rebase` of a layer whose stored principal is blank authors the result as `--principal` (or the default principal) instead of keeping the blank name, and the default principal skips a blank `USER`/`USERNAME`.
  - `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
  - `@ifc-lite/collab`, `@ifc-lite/merge`: a published, merge or revert layer's header `author` now comes from its manifest, so a blank principal reads `unknown` in both.
- Updated dependencies [[`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1)]:
  - @ifc-lite/data@7.2.0
  - @ifc-lite/mutations@4.2.1

## 4.7.1

### Patch Changes

- [#11166](https://github.com/LTplus-AG/ifc-lite/pull/11166) [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd) Thanks [@quotentiroler](https://github.com/quotentiroler)! - `@ifc-lite/pointcloud/ifcx` exports the IFCx point attribute decoders (`POINTCLOUD_ATTR`, `POINTCLOUD_ATTR_KEYS`, `decodeIfcxPointAttribute`, `decodeIfcxPointSource` and their types) without the streaming sources. `@ifc-lite/ifcx` now imports from it, so bundling `@ifc-lite/ifcx` (and `@ifc-lite/sdk`, which depends on it) with esbuild or wrangler no longer reaches the LAZ decoder's Vite-only `laz-perf/lib/web/laz-perf.wasm?url` import and no longer needs the package aliased to its attribute module.
- Updated dependencies [[`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1)]:
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/pointcloud@0.16.0

## 4.7.0

### Minor Changes

- [#9977](https://github.com/LTplus-AG/ifc-lite/pull/9977) [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5) Thanks [@louistrue](https://github.com/louistrue)! - `detectFormat` now returns `'3dm'` for a Rhino archive, read from the 24-byte header magic. A `.3dm` used to fall through to `'unknown'` and on into the IFC path. This adds a `3dm` member to the return union; exhaustive switches need a new case. The viewer opens one as a model: dropping or picking a `.3dm` reads it in its own worker and loads its geometry, colours, entities and Attribute User Text through the same path every other format uses. Its store is labelled IFC4, the schema its classes belong to, and marked `sourceKind: 'tabular'`, so the STEP export, the merged export, appearance authoring and a room seed refuse it with a stated reason instead of writing an empty file.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - `BUILDING_ELEMENT_TYPES` is built only where it is referenced (the constant is pure-annotated), and the writer's attribute lookup is built on first use, so in a bundle loading `@ifc-lite/ifcx` decodes no schema table (In a bundle; an unbundled Node import still evaluates the exported table constants when their modules load.) Same contents, in the same order.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`e4c95a6`](https://github.com/LTplus-AG/ifc-lite/commit/e4c95a6ccde8eaa013810c46bfa6dcc2ddbc4186), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`0f57524`](https://github.com/LTplus-AG/ifc-lite/commit/0f57524cfe347d29d68f53df7fc97f0b1f80d61a), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`cc5dcbd`](https://github.com/LTplus-AG/ifc-lite/commit/cc5dcbd4ee6cf35d624b0247edbb89ef35381c6e), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432)]:
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/pointcloud@0.15.0

## 4.6.0

### Minor Changes

- [#8195](https://github.com/LTplus-AG/ifc-lite/pull/8195) [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0) Thanks [@petruconduraru](https://github.com/petruconduraru)! - IFCX models are read the way the equivalent IFC is. The window type in `hello-wall.ifcx` (a node of class `IfcWindow` that the windows inherit as `windowType`) becomes an `IfcWindowType` related to its windows by `DefinesByType`, so it is no longer a third window on no storey. The class-less material nodes the wall and the window type inherit as `material` become `IfcMaterial` rows named by their `bsi::ifc::material` code, related by `AssociatesMaterial`. `ComposedNode.inherits` keeps the reference composition used to forget. An occurrence is named by its own `Name`, then by the edge it hangs under, and only then by its type's `TypeName`; the converter's `_001` uniqueness suffix is dropped only when the unsuffixed sibling edge exists. The entity table and the spatial tree now share one name lookup, so a space is named alike in both. A storey's spaces are mapped to the storey in `elementToStorey`, and a storey with no `Elevation` takes the Z of its placement chain, as the STEP builder does. The parse result carries `lengthUnitScale` (new export `IFCX_LENGTH_UNIT_SCALE`, 1: IFCX declares no unit and this reader applies no scale, so metres is an assumption stated in one place) and `derivedEntities` (the rows the reader derived, so the writer emits the file's own class for the window type and nothing for the added materials).

- [#8244](https://github.com/LTplus-AG/ifc-lite/pull/8244) [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622) Thanks [@louistrue](https://github.com/louistrue)! - Federated composition can keep every layer's own value per attribute, not only the winning one. Pass `retainOpinions: true` to `composeFederated`, `parseFederatedIfcx` or `addIfcxOverlay`; composed nodes then carry `opinions` (weakest first, strongest last, matching the buildingSMART `GetOpinions` shape) and the parse result carries `attributeOpinions`. `findDivergentAttributes` lists the attributes where layers hold different values, so a disagreement such as two layers setting different fire ratings is no longer silently decided by stack order. Off by default; ordinary composition is unchanged. `@ifc-lite/parser` re-exports `findDivergentAttributes` and the opinion types alongside its other IFCX exports.

### Patch Changes

- Updated dependencies [[`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0)]:
  - @ifc-lite/data@6.4.0

## 4.5.1

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/pointcloud@0.14.0

## 4.5.0

### Minor Changes

- [#7959](https://github.com/LTplus-AG/ifc-lite/pull/7959) [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81) Thanks [@louistrue](https://github.com/louistrue)! - Move composed IFCX mesh and point geometry planning, placement, triangulation and normal evaluation into one source-independent Rust program. Synchronous extraction still needs no initialization: it runs a static JavaScript target generated from the same Rust implementation.

### Patch Changes

- Updated dependencies [[`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/data@6.3.0
  - @ifc-lite/pointcloud@0.13.0

## 4.4.0

### Minor Changes

- [#6824](https://github.com/LTplus-AG/ifc-lite/pull/6824) [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2) Thanks [@louistrue](https://github.com/louistrue)! - Extend source contracts with resource kinds, artifact filenames, availability reasons, preparation progress, provider file filters and cancellable sign-in. OAuth callback waits accept an AbortSignal and release channel resources on cancellation. Preserve optional projected IFCX placement in parse results.

### Patch Changes

- Updated dependencies [[`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`2cb6753`](https://github.com/LTplus-AG/ifc-lite/commit/2cb67534655cefd18da735e375a0bd91a4cefe8a), [`9e5487b`](https://github.com/LTplus-AG/ifc-lite/commit/9e5487b56ca55a66b325bf3666371efe0c4166ad), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc)]:
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/pointcloud@0.12.0
  - @ifc-lite/data@6.2.0

## 4.3.0

### Minor Changes

- [#6409](https://github.com/LTplus-AG/ifc-lite/pull/6409) [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3) Thanks [@louistrue](https://github.com/louistrue)! - Allow the low-level IFCX writer to use complete effective spatial edges for live relationship edits, and reject stale parsed hierarchy links when those edges are missing.

### Patch Changes

- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/mutations@3.0.0

## 4.2.1

### Patch Changes

- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/mutations@2.7.1

## 4.2.0

### Minor Changes

- [#5435](https://github.com/LTplus-AG/ifc-lite/pull/5435) [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d) Thanks [@louistrue](https://github.com/louistrue)! - IFCX export no longer silently merges same-named properties from different property sets ([#5376](https://github.com/LTplus-AG/ifc-lite/issues/5376)). Before this change, every pset property went out under `bsi::ifc::prop::<Name>`, which has no pset component. Two psets on one entity that shared a name wrote the same key, the last value won, and on import the pset each property came from could not be recovered.
  
  - With `onlyKnownProperties: false` (full fidelity, used by Export Changes), every pset property is now written under `bsi::ifc::v5a::<Pset>::<Name>` as a typed `{ type, value }` record. This is the pset-qualified form collab snapshots and MCP draft ops already write, so nothing is lost, and re-import restores each pset with its real name.
  - The flat `bsi::ifc::prop::<Name>` key is still written, but only for names the official IFC5 property schema (`prop@v5a.ifcx`) defines, so standard IFCX consumers still find them. Custom names such as `Reference` no longer get a flat key the schema does not define.
  - `Ifc5ExportResult.stats.propertyCollisions` lists every official flat key that two psets on one entity disagreed on. `valueLost` is true when only the flat key was written (`onlyKnownProperties: true`), which means one value is missing from the file. The viewer's IFCX export toast now reports lost values.
  - On import, `@ifc-lite/ifcx` skips a flat key that only mirrors a pset-qualified value on the same node, so the property is not listed twice.
  - `PROPERTY_TYPE_NAMES` (`PropertyValueType` → IFC defined type name for typed records) now lives in `@ifc-lite/ifcx`, shared by the exporter and collab. `@ifc-lite/collab` still re-exports it.
  
  Files written before this change still read the same: their flat keys land in "IFC Properties", as before.

### Patch Changes

- [#5295](https://github.com/LTplus-AG/ifc-lite/pull/5295) [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590) Thanks [@louistrue](https://github.com/louistrue)! - Every schema-specific reader of the IFC4 entity table now uses `ENTITIES_IFC4_EXPRESS`, a new `@ifc-lite/data` export ([#5204](https://github.com/LTplus-AG/ifc-lite/issues/5204)). It is `ENTITIES_IFC4` checked against the IFC4 EXPRESS schema:
  - Rows IFC4 does not declare are dropped. These are the draft alignment-extension entities such as `IfcAlignment2DHorizontal` and `IfcLinearPlacement`.
  - Attribute lists follow EXPRESS, so `IfcCartesianPointList2D`/`3D` lose the IFC4X3-only `TagList`.
  - The attribute-less defined-type rows are kept.
  
  The corrections are generated from `@ifc-lite/parser`'s EXPRESS registry by `scripts/generate-ifc4-express-corrections.mjs`, and CI checks that they are up to date. This fixes:
  - `@ifc-lite/data`: `getEntities('IFC4')`, `findEntity('IFC4', …)` and `expandTypeNamesToDescendants`, which is what the IDS auditor reads;
  - `@ifc-lite/parser`: `getAttributeNamesAcrossSchemas` / `isKnownType`;
  - `@ifc-lite/mcp`: the schema tables;
  - `@ifc-lite/export`: the subset-export attribute reader, the product/root type sets and the STEP retype re-layout. The retype re-layout could previously write a class IFC4 lacks, or a spurious `TagList` argument, into a file declaring `FILE_SCHEMA(('IFC4'))`;
  - `@ifc-lite/ifcx`: the building-element family.

- [#5345](https://github.com/LTplus-AG/ifc-lite/pull/5345) [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9) Thanks [@louistrue](https://github.com/louistrue)! - Export live IFCX entities from the effective mutation view, including created nodes and excluding deleted nodes and child references.
- Updated dependencies [[`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`c0f6caa`](https://github.com/LTplus-AG/ifc-lite/commit/c0f6caab3c726369707173e8aa48017a609e7cc0), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d)]:
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/pointcloud@0.11.0

## 4.1.3

### Patch Changes

- Updated dependencies [[`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7)]:
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/pointcloud@0.10.0

## 4.1.2

### Patch Changes

- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0
  - @ifc-lite/mutations@2.5.0

## 4.1.1

### Patch Changes

- Updated dependencies [[`e94a233`](https://github.com/LTplus-AG/ifc-lite/commit/e94a233a8fce5be0e9d6fa833f6a5fc121961e08), [`ed38bfc`](https://github.com/LTplus-AG/ifc-lite/commit/ed38bfc562cb170458141c5abecf15c0c0e2ea4d), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c)]:
  - @ifc-lite/pointcloud@0.9.0
  - @ifc-lite/mutations@2.3.0

## 4.1.0

### Minor Changes

- [#4337](https://github.com/LTplus-AG/ifc-lite/pull/4337) [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec) Thanks [@louistrue](https://github.com/louistrue)! - Preserve textured IFCX mesh fragments, UVs, shared pixels and optional original images through a declared versioned appearance transport extension.

### Patch Changes

- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`bc26223`](https://github.com/LTplus-AG/ifc-lite/commit/bc26223b5b7e09c8bafcdf7f95afafe033622867), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`8369d06`](https://github.com/LTplus-AG/ifc-lite/commit/8369d067dba22a7ca69b0420d49bf94bd698edd5), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/pointcloud@0.8.0
  - @ifc-lite/mutations@2.2.0

## 4.0.0

### Major Changes

- [#3482](https://github.com/LTplus-AG/ifc-lite/pull/3482) [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `BUILDING_ELEMENT_TYPES` (`packages/ifcx/src/types.ts`), a hand-maintained 15-name list, missing most of the `IfcBuildingElement`/`IfcBuiltElement` family and wrongly including `IfcOpeningElement`.
  
  It is now derived from `@ifc-lite/data`'s generated IFC2X3/IFC4/IFC4X3 entity tables (already a runtime dependency of `@ifc-lite/ifcx`) instead of a hand list, walking `IfcBuildingElement` for IFC2X3/IFC4 and `IfcBuiltElement` for IFC4X3 — IFC4X3 replaced the family root, so a naive schema-derived walk of only the IFC4 name would have silently returned nothing for IFC4X3. Each root is a member of its own family: `IfcBuildingElement` is abstract in IFC2X3/IFC4, but IFC4X3's `IfcBuiltElement` is concrete, so a file can carry an `IFCBUILTELEMENT` instance and dropping the root would classify it as not a building element. The set is 53 names.
  
  No code in this repo reads `BUILDING_ELEMENT_TYPES` apart from the parity test added below (it is re-exported public API with zero internal consumers), so this changes what the exported set contains for any external consumer of `@ifc-lite/ifcx`, not internal behavior:
  
  - Previously missing even for IFC4: `IfcFooting`, `IfcPile`, `IfcMember`, `IfcPlate`, `IfcShadingDevice`, `IfcChimney`, `IfcStairFlight`, `IfcRampFlight`, `IfcDoorStandardCase`, `IfcWindowStandardCase`.
  - Previously entirely absent for IFC4X3's renamed root: `IfcBuiltElement` itself, `IfcBearing`, `IfcCaissonFoundation`, `IfcCourse`, `IfcDeepFoundation`, `IfcEarthworksFill`, `IfcKerb`, `IfcMooringDevice`, `IfcNavigationElement`, `IfcPavement`, `IfcRail`, `IfcReinforcedSoil`, `IfcTrackElement`.
  - Previously wrongly included: `IfcOpeningElement` (a subtraction feature under `IfcFeatureElement`, not a building element). This is the breaking part, hence `major`: a consumer on a caret range that reads `BUILDING_ELEMENT_TYPES.has('IfcOpeningElement')` sees `true` become `false`.
  
  Adds `building-element-types-authority.test.ts`, mirroring `spatial-types-authority.test.ts` in this same package: it re-derives the descendant set from the generated schemas with its own copy of the walk and asserts `BUILDING_ELEMENT_TYPES` agrees in both directions — every member of each schema's universe is in the set, and every name in the set is in the union of the three universes — so neither a schema bump that drops a name nor a hand-edit that adds an unrelated class passes unnoticed.

### Minor Changes

- [#3608](https://github.com/LTplus-AG/ifc-lite/pull/3608) [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractProperties` (the `PropertyTable` a `.ifcx` file resolves through, `packages/ifcx/src/property-extractor.ts`) no longer silently drops `ifclite::classifications`. The blanket `ifclite::*` skip added for [#1031](https://github.com/LTplus-AG/ifc-lite/issues/1031)'s internal carriers (deletion/derived markers, collab materials/geometryRef/provenance) also caught this key, but — unlike `bsi::ifc::material`, which has a real v5a schema attribute to unpack — there is no `bsi::ifc::classification` in the spec to fall back to, so a classification written under `ifclite::classifications` (as `@ifc-lite/export`'s `Ifc5Exporter` now does, [#3608](https://github.com/LTplus-AG/ifc-lite/issues/3608)) was write-only: present in the file, invisible to every reader of `parsed.properties`.
  
  Each classification ref (`{ system, code, uri?, description? }`) now unpacks into a `Classification - <system>` pset (`Code`/`Uri`/`Description` properties), the same way `bsi::ifc::material` already unpacks into a `Material` pset. A ref with no `code` carries nothing to show and is skipped, matching how a codeless material is already handled. Every other `ifclite::*` key is still skipped as before.
  
  Refs are grouped by system before naming their pset, so a system that carries more than one ref (ordinary Uniclass practice: an element classified under both a Systems and a Products code, e.g. `Ss_25_10_30` and `Pr_20_93_47` both under "Uniclass 2015") does not collapse into a single pset that keeps only the last ref's `Code` paired with the first ref's `Uri`. The common single-ref-per-system case still reads as the plain `Classification - <system>`; a system with multiple refs disambiguates each into its own `Classification - <system> - <code>` pset so every ref keeps its own `Code`/`Uri` pairing.

### Patch Changes

- [#3522](https://github.com/LTplus-AG/ifc-lite/pull/3522) [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractEntities` dropping entity descriptions (`EntityTable.description`, read via `entities.getDescription(id)`) when reading an IFCX archive.
  
  `IfcxWriter` writes `EntityTable.description` out as `bsi::ifc::prop::Description`, alongside the name it writes as `bsi::ifc::prop::Name` (see its "IFC5 uses bsi::ifc::prop:: namespace for name/description" comment). `entity-extractor.ts`'s `extractEntities` read `bsi::ifc::prop::Name` back via `extractName`, but hardcoded `description` to `''` for every entity instead of reading `bsi::ifc::prop::Description` back the same way — so an entity's description survived nowhere on a round trip through an IFCX archive (write, then read back), even though the writer faithfully emitted it.
  
  `extractEntities` now reads `bsi::ifc::prop::Description` via a new `extractDescription`, mirroring `extractName`'s direct-attribute lookup (with no incoming-edge-name fallback, since an edge name is a plausible stand-in for a missing name but not for a missing description).

- [#3529](https://github.com/LTplus-AG/ifc-lite/pull/3529) [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractProperties` silently dropping an element's `bsi::ifc::material` attribute when reading an IFCX archive.
  
  `bsi::ifc::material` (`{ code, uri }`) is the only channel IFCX carries an element's material on — buildingSMART's PCERT sample scenes author it on most physical elements (walls, beams, columns, pipe and track segments). `property-extractor.ts`'s `SKIP_ATTRIBUTES` set treated it the same as graph-structural attributes (`bsi::ifc::class`, `usd::usdgeom::mesh`, `usd::xformop`), so it was skipped before ever reaching a property or a relationship: nothing else in the package read it either, so the material vanished entirely on import, with no error. A STEP-sourced model surfaces the same information via `IfcRelAssociatesMaterial` in the viewer's Material tab and the query engine.
  
  `bsi::ifc::material` is now unpacked into its own `Material` property set (`Material` = the material code, `Uri` = its buildingSMART identifier) instead of being skipped.

- [#3677](https://github.com/LTplus-AG/ifc-lite/pull/3677) [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An IFCX entity or spatial node with no `Name` (no `bsi::ifc::name`, `prop::Name`, `prop::TypeName`/`prop::ObjectName`, or usable incoming edge name) decoded with a fabricated name: an 8-character slice of its internal IFCX path (e.g. `4f9c1a3e`). That reads as a plausible short name or code no source data backs, indistinguishable from an authored one, and it pre-empted the viewer's own "Name absent" fallback (`getName(id) || '<Type> #<id>'` in the entity tree, `<Type>` alone in the hierarchy panel) since that only fires on a falsy name. Both extractors (`entity-extractor.ts`'s `EntityTable.name`, `hierarchy-builder.ts`'s `SpatialNode.name`) now leave the name `''` when the source genuinely has none, matching the STEP parser's own convention and letting the existing UI fallback show a clearly-synthetic placeholder instead.

- [#3602](https://github.com/LTplus-AG/ifc-lite/pull/3602) [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a wrong mesh normal under a non-uniform-scale or shearing `usd::xformop`. `extractGeometry` transformed an explicit `usd::usdgeom::mesh` `normals` entry by the same matrix it uses for vertex positions; that only preserves perpendicularity to the surface when the accumulated local-to-world transform is orthogonal (pure rotation/translation). A real PCERT fixture (`tests/models/ifc5/Tunnel_Excavation_07_Invert.ifcx`) carries a `usd::xformop` with a 2x non-uniform scale on one axis composed with a rotation, so a producer that ships explicit normals under such a transform previously came out shaded wrong. Normals now transform by the inverse-transpose of the transform's linear part, per the USD/ifcx spec.

- [#3524](https://github.com/LTplus-AG/ifc-lite/pull/3524) [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractEntities` fabricating `ObjectType` from the IFC class code for every entity read from an IFCX archive — `entities.getObjectType(id)` for an entity of class `IfcWall` returned the string `'IfcWall'` no matter what the source said. Any consumer of `ObjectType` (CSV/Parquet export, the query engine's `ObjectType` column, IDS's `getObjectType`, the lens summary line) saw that invented value, indistinguishable from a real authored one.
  
  `extractEntities` now reads `ObjectType` from the node's `bsi::ifc::prop::ObjectType` attribute, mirroring how it reads `bsi::ifc::prop::Name` and `bsi::ifc::prop::Description`, and falls back to `''` when the node carries no such attribute — the same default the STEP parser uses for an entity with no `ObjectType` value. buildingSMART's official v5a `prop` schema defines no `ObjectType`, so a third-party IFCX archive usually leaves the field empty; ifc-lite's own collaboration seed does write the key, and it now survives the snapshot round trip instead of being overwritten with the class code.

- [#3606](https://github.com/LTplus-AG/ifc-lite/pull/3606) [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `buildQuantities` now passes `qsetGlobalId: ''` explicitly when building `QuantityTable` rows, documenting (rather than silently defaulting) that IFCX's flat node-attribute model has no distinct backing qset entity with its own GlobalId — mirroring `property-extractor.ts`'s existing `psetGlobalId: ''`.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`445d813`](https://github.com/LTplus-AG/ifc-lite/commit/445d813b8ea3b6a09f2930a3e409ccaeff316a85), [`801e697`](https://github.com/LTplus-AG/ifc-lite/commit/801e697ea09cad23839b032fd593eb363bf8455b), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0)]:
  - @ifc-lite/data@4.0.0
  - @ifc-lite/mutations@2.0.0
  - @ifc-lite/pointcloud@0.7.2

## 3.0.1

### Patch Changes

- [#3318](https://github.com/LTplus-AG/ifc-lite/pull/3318) [`c658213`](https://github.com/LTplus-AG/ifc-lite/commit/c658213bfa5c17a767c8534e68f2416bac780979) Thanks [@BIMvoice](https://github.com/BIMvoice)! - IFCX export writes each entity's own IFC class, and the IFCX spatial tree keeps its IFC4.3 facility levels.
  
  The writer mapped an entity's `typeEnum` to the `bsi::ifc::class` code through a 26-row table written out by hand. `IfcTypeEnum` has 128 members and its numbering had moved on since the table was typed, so the table was both incomplete and shifted against the enum it claimed to decode: 14 of its 26 rows named a different class than the id actually holds. An `IfcStair` was exported as `IfcRoof`, an `IfcMember` as `IfcPile`, an `IfcDistributionElement` as `IfcOpeningElement` — a wrong class written into the file, not a display glitch — and the 102 ids with no row at all (every MEP, infrastructure and furniture class) lost their class attribute entirely. The synthesized `ifc:<Type>.<expressId>` path of a GlobalId-less entity carried the same wrong name. The class now comes from the entity table, which resolves an override, then the enum, then the raw parsed class name — so `IfcAirTerminal`, which the enum does not carry, also keeps its own name.
  
  Separately, the set deciding which classes are *levels* of the IFCX spatial tree listed the five building-storey levels and none of IFC4.3's twelve. Because the same set is the stop condition for element collection, an infrastructure model's `IfcRoad` / `IfcRoadPart` were not merely missing from the tree — they and everything beneath them were flattened into the site's element list, and an `IfcSite -> IfcRoad` edge was reported as containment rather than aggregation. Both call sites now read `SPATIAL_STRUCTURE_TYPE_ENUMS` from `@ifc-lite/data`, the same answer the parser and the viewer's hierarchy already use.
- Updated dependencies [[`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665)]:
  - @ifc-lite/data@3.5.0

## 3.0.0

### Major Changes

- [#3089](https://github.com/LTplus-AG/ifc-lite/pull/3089) [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcxWriter` discarding every entity's IFC GlobalId.
  
  A node's `path` IS its identity in IFCX: `entity-extractor.ts` hands the path straight back as the GlobalId, `packages/export`'s IFC5 exporter keys its nodes by GlobalId for exactly that reason, and the buildingSMART v5a schemas committed under `packages/export/src/__fixtures__/schemas/` define no attribute that could carry a GlobalId instead — there is no other slot for it.
  
  `IfcxWriter` read each entity's GlobalId into a local variable, never used it, and synthesized `ifc:<Type>.<expressId>` as the path instead. So a STEP → IFCX export replaced every real IFC GlobalId with an invented one, and expressId is not stable across files, so nothing downstream could re-match or federate the node. The GlobalId is now the path when the entity has one; the synthetic form remains the fallback for an entity without one, and an explicit `idToPath` entry still wins over both so a round-trip preserves the paths the source file authored.
  
  Invisible until now because the writer's test helper accepted a `globalId` field that no fixture ever set: every path assertion in the suite only exercised the fallback.

### Minor Changes

- [#3092](https://github.com/LTplus-AG/ifc-lite/pull/3092) [`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop a collab snapshot round trip from inventing per-entity provenance, and carry the real thing on the wire.
  
  `snapshotToIfcx` wrote nothing about who created an entity or when, because
  IFCX nodes had no provenance slot. `seedFromIfcx` then filled both fields in
  from the file header — which names whoever serialized the *file*, not
  whoever authored each entity, and for a snapshot of a collab doc that is the
  snapshotter plus the write clock. An entity carrying `createdBy: 'ada'` /
  `createdAt: '2019-05-05'` came back claiming a different author and a
  different date, in a shape indistinguishable from genuine attribution. A
  missing field reads as "unknown"; a fabricated one gets trusted.
  
  Two changes:
  
  - **A wire carrier.** `ifclite::meta` (new member of `IFCLITE_ATTR`, the
    extension namespace that already carries collab's classifications,
    materials and geometry refs) holds `createdBy`, `createdAt`,
    `lastEditedBy`, `lastEditedAt` and `previousPath`, so real provenance
    survives snapshot → seed. Values are shape-gated on the way in: only
    strings are read, and a foreign value under the key stays an ordinary
    flat attribute. Every field carried is written once at entity creation
    and never re-stamped — a per-edit stamp would put this attribute in
    every minimal layer and give the merge engine a component that conflicts
    on every concurrent edit.
  - **No more header defaults.** `seedFromIfcx` and `seedFromStep` no longer
    copy `header.author` / `header.timestamp` onto every entity, and no longer
    stamp the read clock as `createdAt`. What the wire does not say now stays
    unset. The file-level record is still available as `meta.header` /
    `meta.stepHeader`.
  
  `createEntity` also now writes the `bsi::ifc::class` attribute when given an
  `ifcClass`. `meta.ifcClass` is doc-local bookkeeping with no wire form, so
  an entity whose class was only ever passed as that option snapshotted
  without a class and came back classless; the MCP draft path had already
  open-coded the attribute at its own call site to work around this.
  
  Scope: `lastEditedBy` / `lastEditedAt` survive only because nothing
  re-stamps them today. Relationships (the doc's separate `relationships`
  map) still do not survive a snapshot — IFCX has no relationship node and
  no first-party writer populates that map; `snapshot-relationships.test.ts`
  pins that as a tripwire rather than papering over it.

### Patch Changes

- Updated dependencies [[`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`20264d8`](https://github.com/LTplus-AG/ifc-lite/commit/20264d8b1ee82169a02f9dc588decc45fb8fdc00), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729)]:
  - @ifc-lite/data@3.4.1
  - @ifc-lite/mutations@1.27.0
  - @ifc-lite/pointcloud@0.7.1

## 2.3.7

### Patch Changes

- [#2891](https://github.com/LTplus-AG/ifc-lite/pull/2891) [`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bakeLayers`' `dedupeImports` keeping the weakest layer's import metadata (e.g. a pinned `integrity` hash) for a URI shared across layers, while `mergeSchemas` in the same file resolves same-key conflicts with the strongest (last) layer winning. `dedupeImports` now agrees with `mergeSchemas` and with `composeIfcx`'s layer semantics generally: the strongest layer's import wins.

- [#2890](https://github.com/LTplus-AG/ifc-lite/pull/2890) [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `composeFederated`'s handling of a node with multiple simultaneous `inherits` keys: it resolved conflicting attributes/children with the first-listed inherit winning, while `composeIfcx` (and the buildingSMART IFC5 reference composer) resolve them with the last-listed inherit winning. Given identical input, the two composers previously disagreed on the composed value; `resolveInheritance` in `federated-composition.ts` now matches `composeNode` in `composition.ts`, and own (occurrence-level) attributes still always outrank any inherited value in both.

- [#2782](https://github.com/LTplus-AG/ifc-lite/pull/2782) [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Pin `isQuantityProperty` / `routesToQuantityTable` quantity-vs-property
  classification against real third-party IFC5 fixtures (buildingSMART sample
  scenes under `tests/models/ifc5/`), not our own writer's output.
  
  `exactQuantityNames` and `suffixPatterns` in `property-extractor.ts` are two
  hand-maintained, asymmetric name lists (e.g. `Height`/`Width`/`Depth`/
  `Thickness` are exact-match only, absent from the suffix list) with no prior
  test coverage in the package. A corpus-wide census of every
  `bsi::ifc::prop::*` short name across the whole downloaded fixture set found
  no real misclassification: every name present (`Height`, `Width`, `Depth`,
  `Volume`, `Length`, `NetArea`, `NetSideArea`, `NetVolume`,
  `CrossSectionArea`, plus non-quantity names like `ElevationOfRefHeight`,
  `ElevationOfTerrain`, `NumberOfStoreys`) already classifies correctly — this
  is a coverage gap, not a bug fix.
  
  New tests pin the exact quantity/property split for `Hello_Wall_hello-wall.ifcx`
  and the PCERT `Building-Architecture`/`Building-Structural` sample scenes by
  value, so a future edit to either list can no longer silently regress the
  split (deleting `Height` from `exactQuantityNames` previously left the
  package's whole suite green while dropping Hello Wall's extracted quantities
  from 10 to 5).

- [#2893](https://github.com/LTplus-AG/ifc-lite/pull/2893) [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `validateProvenance` silently accepting an untrusted manifest that omits the required `merge` field entirely. Per `docs/architecture/layer-prs/03-provenance.md` §3.1 and the `ProvenanceManifest` type (`merge: MergeRecord | null`, not optional), every manifest carries `merge`, as `null` for non-merge layers. The check treated `undefined` the same as `null` and skipped validation, so a manifest missing the key passed with zero errors; it now matches the sibling `base` field's pattern and only exempts a literal `null`.
- Updated dependencies [[`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/data@3.4.0

## 2.3.6

### Patch Changes

- Updated dependencies [[`2bd854d`](https://github.com/LTplus-AG/ifc-lite/commit/2bd854de15965b0fee684ef6fda90f2984d3e6f0)]:
  - @ifc-lite/pointcloud@0.7.0

## 2.3.5

### Patch Changes

- [#2564](https://github.com/LTplus-AG/ifc-lite/pull/2564) [`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718) Thanks [@louistrue](https://github.com/louistrue)! - One constant for the IFCX header version, exported as `IFCX_VERSION` from `@ifc-lite/data` and re-exported by `@ifc-lite/ifcx`.

  Seven call sites hardcoded this string and they did not agree: six said `ifcx_alpha`, and `@ifc-lite/ifcx`'s own `IfcxWriter` said `IFCX-1.0`. Nothing caught it because `parseIfcx` matches case-insensitively on the substring `ifcx`, so both parse. The same forgiving read is why the Rust exporter could write the version under `header.version` for its entire life while every file it produced was rejected by our own parser ([#2556](https://github.com/LTplus-AG/ifc-lite/issues/2556)).

  **Behaviour change:** `IfcxWriter` / `exportToIfcx` now stamp `ifcx_alpha` instead of `IFCX-1.0`, matching every other writer here and buildingSMART's own reference files. Readers accepting either value are unaffected, and no internal caller was relying on the old string. Layer content addresses are unaffected — the layer paths already wrote `ifcx_alpha`.

- Updated dependencies [[`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718), [`6d09c4a`](https://github.com/LTplus-AG/ifc-lite/commit/6d09c4a768a9caa1600fb6db38d0e80ec8051aee)]:
  - @ifc-lite/data@3.3.0
  - @ifc-lite/mutations@1.26.0

## 2.3.4

### Patch Changes

- [#2336](https://github.com/LTplus-AG/ifc-lite/pull/2336) [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `composeIfcx` and `composeFederated` dropping a `children: { name: null }` removal opinion when the same node also has an `inherits` reference that defines a child of the same name. Attribute removals already survived flattening as a mask so they shadow an inherited value ([#1031](https://github.com/LTplus-AG/ifc-lite/issues/1031)); the identical `children` removal was deleted at flatten/merge time instead of preserved, so the inherited child silently reappeared in the composed tree. Children now use the same mask-and-resolve pattern as attributes in both composers, so an explicit `null` removes an inherited child too, and a later non-null opinion still resurrects it.

- [#2165](https://github.com/LTplus-AG/ifc-lite/pull/2165) [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `getDescendants` returning only the direct children instead of the whole subtree.

  `getDescendants` (published from the package index) marked each child visited in the loop _before_ recursing into it, so the recursive `traverse` call tripped its own `if (visited.has(n.path)) return` entry guard and returned without walking anything. The function was a one-level walk: for `a -> b -> c -> d` it answered `[b]` rather than `[b, c, d]`, and for a diamond `root -> {l, r} -> shared` it answered `[l, r]`, dropping the shared grandchild entirely. The child is now marked by the recursive call that opens on it, which is where the existing cycle guard already expects the marking to happen.

  Found while mutation-auditing the tests added in this PR: neither test over the function could observe the truncation. One asserted only that the result is duplicate-free, which a one-level result satisfies; the other's expectation for a two-node cycle — `['b']` — is what the truncated walk produces anyway. Both now assert the reached depth directly.

  No in-repo caller was affected (the function has no consumer besides the export and its tests), so this only changes behaviour for external users of `@ifc-lite/ifcx`, for whom it was previously unusable for its documented purpose.

- [#2272](https://github.com/LTplus-AG/ifc-lite/pull/2272) [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcxWriter` emitting dangling child references in the spatial hierarchy on every plain STEP-IFC → IFCX export.

  `collectNodes()` synthesized each entity's own node path via `idToPath?.get(expressId) ?? generatePath(expressId, typeEnum)` (e.g. `ifc:IfcWall.42`), while `getChildrenForEntity()` synthesized the _reference_ to that same entity as a child independently, via `idToPath?.get(childId) || 'element:' + childId` (e.g. `element:42`). Whenever `idToPath` was not supplied — which is the normal case; it is only populated on IFCX → IFCX round-trips — the two never agreed, and every emitted `children` entry pointed at a path no node in the file actually had.

  The writer now builds a single expressId → path map once while iterating entities in `collectNodes()`, seeded from `idToPath` first (so a child referenced only by id, with no entity row of its own in this file, can still resolve if the caller already knows its path) and filled in with `generatePath()` for every entity. `getChildrenForEntity()` resolves child paths from that same map instead of re-deriving them. A child id with neither an entity row nor an `idToPath` entry is now omitted from `children` rather than emitted as an unresolvable `element:${id}` reference.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`bf44de2`](https://github.com/LTplus-AG/ifc-lite/commit/bf44de2d8d023f22e2f4010a0c7832543221909e), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942)]:
  - @ifc-lite/data@3.2.2
  - @ifc-lite/pointcloud@0.6.1
  - @ifc-lite/mutations@1.24.2

## 2.3.3

### Patch Changes

- Updated dependencies [[`9d9c804`](https://github.com/LTplus-AG/ifc-lite/commit/9d9c8049075c9d8692a483ef1fa75325e822c15a), [`a25dd32`](https://github.com/LTplus-AG/ifc-lite/commit/a25dd32a78626a0ed697a21ed2c4963641bb7b89), [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47)]:
  - @ifc-lite/pointcloud@0.6.0
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/data@3.2.1

## 2.3.2

### Patch Changes

- [#1857](https://github.com/LTplus-AG/ifc-lite/pull/1857) [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f) Thanks [@louistrue](https://github.com/louistrue)! - Route `getStoreyByElevation` through the shared `findStoreyByElevation` resolver from `@ifc-lite/data` (issue [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841)).

  Both packages previously shipped their own always-snap-to-nearest implementations: the worker-transport rehydration in `@ifc-lite/parser` (`data-store-transport.ts`) and the IFCX hierarchy builder (`hierarchy-builder.ts`). Both now apply the same 1m tolerance and deterministic tie-break as the fresh-parse path, so a Z resolves to the same storey regardless of entry path or which side of the worker boundary the store was read from.

- Updated dependencies [[`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`b23a173`](https://github.com/LTplus-AG/ifc-lite/commit/b23a173775785eea179d7c243948bb86401920f4), [`653a685`](https://github.com/LTplus-AG/ifc-lite/commit/653a685625bda0c983a3123dda73e0d009529f4b), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f)]:
  - @ifc-lite/data@3.0.0
  - @ifc-lite/pointcloud@0.5.0
  - @ifc-lite/mutations@1.21.1

## 2.3.1

### Patch Changes

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`7dcf3e1`](https://github.com/LTplus-AG/ifc-lite/commit/7dcf3e1e33101c694f0acc74aa77cf07770c63c5), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90)]:
  - @ifc-lite/data@2.7.0
  - @ifc-lite/mutations@1.21.0
  - @ifc-lite/pointcloud@0.4.0

## 2.3.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs foundation (docs/architecture/layer-prs):

  - **ifcx**: deletion-overlay tombstones (`ifclite::deleted`) with shadow/resurrect semantics and child-path shadowing in both composition engines; `bakeLayers` tombstone-free materialization; canonical serialization with blake3 content addressing (`computeLayerId`, `computeStackHash`); provenance manifest v1 (`createProvenanceManifest`, `getProvenance`/`setProvenance`, `validateProvenance`).
  - **diff**: opt-in per-componentKey sub-hash mode (`buildComponentFingerprints`) and `changedComponents` on diff entries; the whole-blob `dataHash` default is unchanged.
  - **extensions**: scope-claim grammar — capability expressions extended with entity selectors (`model.mutate:Pset_FireSafety*@IfcWall&storey=EG`), with grant-coverage and op-level enforcement matching.
  - **mutations**: `changeSetToOps` expressId→GlobalId bridge with blake3 content-derived identity fallback recorded for the manifest `identity_map`.
  - **collab**: `extractMinimalLayer` now expresses deletions (entity tombstones plus `null` removals), closing the documented additive-only deferral; new `publishLayer` freezes a draft into an immutable, content-addressed, provenance-stamped layer.
  - **merge** (new package): three-way merge engine over (entity, componentKey) states with explicit conflict records, resolution application, merge-layer emission with `manifest.merge`, revert (inverse-op layers), and rebase.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Serialize structured entity branches (psets, quantities, classifications, materials, geometryRef) through the IFCX snapshot pipeline ([#1031](https://github.com/LTplus-AG/ifc-lite/issues/1031)): `snapshotToIfcx` folds them into namespaced attributes (`bsi::ifc::v5a::<Set>::<Name>` for psets/quantities, `ifclite::` carriers for the rest), `seedFromIfcx` re-inflates them, and `extractMinimalLayer` diffs the same flattened view so structured edits and deletions survive snapshot → seed round-trips and minimal layers. The typed `TypedPropertyValue` record is the canonical wire shape: the MCP `set_property` draft op emits it, property extraction decodes it (and skips `ifclite::` carriers), composition resolves `null` attribute opinions as removals, and `bakeLayers` preserves the persistent carriers while stripping bookkeeping.

### Patch Changes

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486)]:
  - @ifc-lite/mutations@1.19.0

## 2.2.3

### Patch Changes

- [#1699](https://github.com/LTplus-AG/ifc-lite/pull/1699) [`ec53138`](https://github.com/LTplus-AG/ifc-lite/commit/ec53138f252578253b55e1caf28a23dc9cc61de9) Thanks [@louistrue](https://github.com/louistrue)! - IFC5 system membership reaches the viewer's Groups tab: the ifcx composer now
  emits AssignsToGroup relationship edges from the `bsi::ifc::system::partofsystem`
  attribute (group -> member, matching STEP direction), and the on-demand group
  member/relationship extractors fall back to the EntityTable when a store has no
  STEP byte-span index (IFCX stores ingest with an empty entityIndex.byId).

## 2.2.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/data@2.5.2
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/pointcloud@0.3.5

## 2.2.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/data@2.5.1
  - @ifc-lite/pointcloud@0.3.4

## 2.2.0

### Minor Changes

- [#1642](https://github.com/LTplus-AG/ifc-lite/pull/1642) [`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d) Thanks [@louistrue](https://github.com/louistrue)! - Carry a spatial node's IFC `LongName` through the hierarchy so the spatial structure can show both the short code and the descriptive label, e.g. "01" + "Main Residence" (issue [#1634](https://github.com/LTplus-AG/ifc-lite/issues/1634)):

  - `@ifc-lite/data`: `SpatialNode` gains an optional `longName?: string` (the descriptive name, kept only when present and distinct from `name`). Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/parser`: `SpatialHierarchyBuilder` now reads `LongName` off the source record by schema attribute _name_ and populates `SpatialNode.longName`. Resolving by name (not a fixed index) keeps it correct across the IfcRoot family, since `IfcProject` carries `LongName` at a different index than the `IfcSpatialStructureElement` subtypes; the lookup spans the bundled schema union (2X3 + 4 + 4X3) via the new `getAttributeNamesAcrossSchemas`, so IFC4.3 facility/infra containers (`IfcFacility`, `IfcBridge`, `IfcRoad`, …) outside the parser's IFC4 codegen pin resolve too. When `Name` is empty it falls back to `LongName` for the primary label. The source-less `buildFromCache` path leaves it undefined, exactly like storey elevation. `data-store-transport` serializes the new field so the worker→main transfer preserves it.
  - `@ifc-lite/ifcx`: the IFCX/IFC5 hierarchy builder populates `SpatialNode.longName` from `bsi::ifc::prop::LongName` for parity.

### Patch Changes

- Updated dependencies [[`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d)]:
  - @ifc-lite/data@2.5.0

## 2.1.6

### Patch Changes

- [#1506](https://github.com/LTplus-AG/ifc-lite/pull/1506) [`796f50a`](https://github.com/LTplus-AG/ifc-lite/commit/796f50a3b0072dd2c07b60ef84e3f1d2996444e2) Thanks [@louistrue](https://github.com/louistrue)! - fix(ifcx): guard PathIndex hierarchical indexing against child cycles

  `PathIndex.indexHierarchicalPaths` recursed through a node's children with no
  ancestor tracking, so a malformed IFCX layer with a child cycle (`A -> B -> A`)
  recursed until the stack overflowed and crashed the load. The recursion now
  tracks the uuids on the current DFS branch and skips a child that is already an
  ancestor; a node reached by two distinct non-ancestral paths (a diamond) is
  still indexed under both.

- Updated dependencies [[`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229)]:
  - @ifc-lite/data@2.3.0

## 2.1.5

### Patch Changes

- [#1047](https://github.com/LTplus-AG/ifc-lite/pull/1047) [`71c3e92`](https://github.com/LTplus-AG/ifc-lite/commit/71c3e92bae778fe7e5c34d9fcce5abfbd4f3ede5) Thanks [@louistrue](https://github.com/louistrue)! - fix(ifcx): stop duplicating geometry for entities with multiple incoming
  containment edges. A node reachable through more than one parent (e.g. a
  wall hanging under both its storey and a space boundary, as the IFC5
  exporter legitimately emits) was traversed once per incoming edge and its
  mesh emitted each time — an export round-trip multiplied per-entity
  triangle counts by the number of edges (Hello Wall: ×4). Extraction now
  deduplicates per (node path, entity context, accumulated transform), so
  aliased containment edges emit once while shared type bodies referenced
  from multiple instances and genuine instancing still emit per context.

## 2.1.4

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/pointcloud@0.3.3

## 2.1.3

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

- Updated dependencies [[`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0)]:
  - @ifc-lite/mutations@1.15.2
  - @ifc-lite/data@2.0.1
  - @ifc-lite/pointcloud@0.3.2

## 2.1.2

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/data@2.0.0
  - @ifc-lite/mutations@1.15.1

## 2.1.1

### Patch Changes

- Updated dependencies [[`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e), [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e)]:
  - @ifc-lite/data@1.17.0
  - @ifc-lite/pointcloud@0.3.0

## 2.1.0

### Minor Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Phase 0 of full point cloud loading: render the buildingSMART IFCx
  pointcloud samples (`pcd::base64`, `points::array`, `points::base64`).

  - New `@ifc-lite/pointcloud` package: renderer-agnostic decoders for PCD
    (ASCII / binary / binary_compressed via inline LZF) and the two inline
    IFCx point schemas. Pure TS, no three.js, no WebGPU.
  - `@ifc-lite/geometry` adds `PointCloudAsset` and `GeometryResult.pointClouds`.
  - `@ifc-lite/ifcx` adds `extractPointClouds()` and surfaces decoded scans
    on `IfcxParseResult.pointClouds`. The mesh extractor is unchanged.
  - `@ifc-lite/parser` re-exports the new `PointCloudExtraction` type.
  - `@ifc-lite/renderer` gains a WGSL `topology: 'point-list'` pipeline,
    per-asset GPU buffers, and `Renderer.setPointClouds()` /
    `Renderer.addPointClouds()`. Points share the depth buffer and section
    plane state with the triangle pipeline.

### Patch Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Fix two regressions that prevented point clouds from rendering in the viewer:

  1. **IFCx samples extracted zero points.** The entity extractor required
     `bsi::ifc::class` on every node before assigning an `expressId`, but the
     buildingSMART Point*Cloud*\*.ifcx fixtures place `pcd::base64` /
     `points::array` / `points::base64` on nodes that carry only USD
     `xformop`. Those nodes now also become first-class entities (synthetic
     `IfcGeographicElement` type) so the point cloud extractor can emit
     them. Added regression assertions in `verify-dist-hello-wall.mjs`.

  2. **`.las` / `.laz` files were silently ignored on single-file load.**
     The drop / picker single-file path goes through `useIfcLoader.loadFile`,
     which only branched on `ifcx` / `glb` / `ifc`. Added the LAS/LAZ branch
     there and wired it into the streaming ingest. Camera fit-to-view now
     triggers from `usePointCloudSync` for points-only scenes (the geometry
     streaming hook bails out early when there are no meshes).

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Address CodeRabbit + Codex review feedback on PR #608.

  Critical visual / correctness fixes:

  - Point splats rendered ~2× too large because the shader treated the
    user-facing `pointSizePx` (diameter) as the splat radius. Fixed in
    both the live splat shader and the picker shader so click targets
    match the rendered disc.
  - Routed every detected point-cloud format (`ply`, `pcd`, `e57`) through
    the streaming ingest in both `useIfcLoader` (single-file drop) and
    `useIfcFederation` (multi-file). Previously only `las/laz` got the
    pointcloud branch; `ply/pcd/e57` fell through into the IFC STEP path.
  - Federation: applied `idOffset` to `geometryResult.pointClouds` too so
    multi-pointcloud-model loads don't collide on local `expressId`.
  - `expressId` defaulted to `1` on every ingest, so multiple inline LAS
    loads collided. Now uses a process-local synthetic counter.
  - E57 integer color channels are commonly u16 (0..65535); reader was
    forcing u8 reads, distorting RGB. Now picks element width from the
    declared min/max range.
  - PCD `applyStride` preserved positions + colors but dropped intensity
    and classification, so those color modes silently broke on files
    past the 25M-point downsample cap.
  - Inline `uploadAssetToGpu` forwards `intensities` + `classifications`
    (added to `PointCloudAsset.chunk` shape).
  - Model bounds recomputed after `removePointCloudAsset` /
    `clearPointClouds` — previously stayed oversized, breaking
    fit-to-view and section sliders.
  - `usePointCloudLifecycle` disposes a model's GPU asset when the model
    stays in the store but its `pointCloudHandleId` changes (re-stream of
    the same file used to leak the old handle).
  - `resetViewerState` now clears the point-cloud slice runtime fields so
    loading a new file doesn't inherit the previous file's color mode /
    size / EDL state.

  Correctness / robustness:

  - `streamPointCloud`'s host now closes the source on probe + onOpen
    failures (single try/finally wrapping the whole open-and-decode
    flow), so worker-backed sources don't leak the decoder on parse
    errors or aborts.
  - `worker-client.close()` clears cached `info`; subsequent `open()`
    actually re-opens instead of returning stale info next to a null
    `sourceId`.
  - `LasStreamingSource.open()` and `LazStreamingSource.open()` are
    atomic on failure: state is committed only after every step
    succeeds, so a retry rerruns the probe + RGB-scale detection
    cleanly. LAZ also frees malloc'd wasm pointers in the catch path.
  - PLY decoder rejects files where `vertex` isn't the first element
    (decoder reads from `header.bodyOffset`; non-leading vertex would
    silently produce garbage).
  - `decodePointsArray` validates each `colors[i]` is a `[r,g,b]` triple
    before indexing, so malformed schemas fail with a clear message.
  - `useIfcLoader` LAS/LAZ/PLY/PCD/E57 branch is guarded by
    `loadSessionRef` on both error and success paths so a newer load can
    replace an in-flight one without overwriting the newer model state;
    stale renderer handle is freed.

  Critical webhook fixes:

  - `ViewportOverlays.tsx` had three imports between executable code;
    hoisted them above the `const isDesktop = isTauri()` declaration.
  - `edl-pass.ts` used `0u` for `texture_depth_multisampled_2d`'s
    `sample_index`; WGSL spec requires `i32`.
  - `pcd.test.ts` switched from `__dirname` to
    `fileURLToPath(import.meta.url)` so it works outside vitest's
    CommonJS-compat shim.

  UX polish:

  - `PointCloudPanel` toggle buttons expose `aria-pressed` so screen
    readers announce the active option.
  - `pointCloudSlice` setters reject `NaN`/`Infinity` (Math.min/max
    passes them through unchanged).
  - `BlobByteSource.read` clamps a negative `start` to `0`.
  - File-dialog filters split GLB out of the IFC bucket into a "Mesh
    Files" group.

  The flattenMatrix transpose flagged in the review is actually correct
  for USD's row-major-with-translation-in-row-3 convention (verified by
  inspecting the Point_Cloud_S1 sample's transform; the rendered scan is
  at the right world position). Added a clarifying comment so future
  reviewers don't reach for the wrong fix.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Round 2 of CodeRabbit review fixes — correctness + robustness.

  P1 (real correctness):

  - Federation: streamed point clouds now get the post-`idOffset` global
    expressId in picking output. New `Renderer.relabelPointCloudAsset()`
    updates a per-asset uniform (`flags.x`) the shader prefers over the
    per-vertex attribute, so federation is just a metadata write — no
    GPU buffer rewrite. `useIfcFederation.addModel` calls it after the
    pointClouds offset is applied.
  - Section-plane range now folds in `pointCloudRenderer.getBounds()`, so
    pure point-cloud scenes don't fall through to `[-100, 100]` and mixed
    scenes don't clip points outside a smaller mesh-only range.
  - `recomputeModelBounds()` now recomputes from scratch (mesh baseline +
    current pc bounds) instead of growing-only. Previously, removing one
    of several point clouds left stale oversized extents until every
    point cloud was gone.
  - `streamPointCloud` validates `chunkSize > 0` upfront; `LasStreamingSource`
    and `LazStreamingSource` reject `maxPoints <= 0`. Prevents
    zero-progress decode loops from accidental misuse.
  - E57 merge uses `some()` instead of `every()`; mixed-attribute files
    no longer drop colour/intensity for the whole merged cloud just
    because one scan lacks the channel.
  - E57 intensity is now allocated for `Integer`-encoded prototypes too
    (was silently dropped); `ScaledInteger` throws a clear error.

  P2 (robustness):

  - `xml-mini` rejects truncated input — unclosed elements throw instead
    of silently returning a partial tree.
  - `worker-client.next()` now sends a `kind: 'abort'` to the worker when
    the signal fires mid-flight. Previously cancel returned to the caller
    while the worker kept decoding.
  - `decodePointsArray` rejects empty arrays (was producing ±Infinity
    bbox); `decodePointsBase64` rejects empty strings (no silent
    downgrade to uncoloured cloud).
  - `transformPositionsZUpToYUp` guards against zero / non-finite
    homogeneous `w` (malformed `usd::xformop` matrices).

  P3 (polish):

  - `POINT_CLOUD_DEFAULTS` is now an exported constant shared by the
    slice initializer and `resetViewerState`, so the two paths can't
    drift.
  - Replaced `as any` cast around `AbortSignal.any` with a typed
    intersection.
  - Doc comment on `pointCloudSizeMode` now matches the actual default
    (`fixed-px`).

  Verified: 61 pointcloud unit tests pass, full repo typecheck (24/24),
  test suite green (22 runs), viewer Vite build emits decode-worker
  chunk correctly.

- Updated dependencies [[`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1)]:
  - @ifc-lite/pointcloud@0.2.0

## 2.0.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1
  - @ifc-lite/mutations@1.14.5

## 2.0.1

### Patch Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Add dynamic IFCX schema import detection for IFC5 export

## 2.0.0

### Major Changes

- [#336](https://github.com/louistrue/ifc-lite/pull/336) [`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5) Thanks [@louistrue](https://github.com/louistrue)! - Remove the legacy single-parent `ComposedNode.parent` field and `getPathToRoot()` export from the IFCX composition API. IFCX extraction now relies on explicit traversal frames instead of mutable parent pointers, and the build now verifies built `dist` output against the Hello Wall IFCX fixtures.

### Patch Changes

- [#336](https://github.com/louistrue/ifc-lite/pull/336) [`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFCX inherited geometry mapping so window instances render geometry inherited from IfcWindow types.

## 1.14.3

### Patch Changes

- Updated dependencies [[`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45)]:
  - @ifc-lite/mutations@1.14.3
  - @ifc-lite/data@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.2
  - @ifc-lite/mutations@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.1
  - @ifc-lite/mutations@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/mutations@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/mutations@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/mutations@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/mutations@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.1
  - @ifc-lite/mutations@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0
  - @ifc-lite/mutations@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0
  - @ifc-lite/mutations@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0
  - @ifc-lite/mutations@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0
  - @ifc-lite/mutations@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [[`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/data@1.7.0
  - @ifc-lite/mutations@1.7.0

## 1.6.0

### Minor Changes

- [#163](https://github.com/louistrue/ifc-lite/pull/163) [`95a96cb`](https://github.com/louistrue/ifc-lite/commit/95a96cb41b79253697a20380dbbae1450ee4c55a) Thanks [@github-actions](https://github.com/apps/github-actions)! - Add GLB file import support for fast geometry loading and 3D tool interoperability

  - Add GLB parser (parseGLB, loadGLBToMeshData) to cache package for importing pre-cached geometry
  - Enable round-trip workflows: IFC → GLB (export) → MeshData (import)
  - Support GLB files in viewer: upload, drag-and-drop, and multi-model federation
  - Detect GLB format via magic bytes (0x46546C67)

## 1.3.0

### Minor Changes

- [#130](https://github.com/louistrue/ifc-lite/pull/130) [`cc4d3a9`](https://github.com/louistrue/ifc-lite/commit/cc4d3a922869be5d4f8cafd4ab1b84e6bd254302) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC5 federated loading support with layer composition

  ## Features

  - **Federated IFCX Loading**: Load multiple IFCX files that compose into a unified model

    - Supports the IFC5/IFCX Entity-Component-System architecture
    - Later files in the composition chain override earlier files (USD-inspired semantics)
    - Properties from overlay files merge with base geometry files

  - **Models Panel Integration**: Show all federated layers in the Models panel

    - Each layer (base + overlays) displayed as a separate entry
    - Overlay-only files (no geometry) shown with data indicator
    - Toggle visibility per layer

  - **Add Overlay via "+" Button**: Add IFCX overlay files to existing models
    - Works with both single-file and already-federated IFCX models
    - Automatically re-composes with new overlay as strongest layer
    - Preserves original files for future re-composition

  ## Fixes

  - **Property Panel Layout**: Long property strings no longer push other values off-screen

    - Changed from flexbox to CSS grid layout
    - Individual horizontal scroll on each property value

  - **3D Selection Highlighting**: Fixed race condition that broke highlighting after adding overlays

    - Geometry now comes exclusively from models Map (not legacy state)
    - Meshes correctly tagged with modelIndex for multi-model selection

  - **ID Range Tracking**: Fixed maxExpressId calculation for proper entity resolution
    - resolveGlobalIdFromModels now correctly finds entities across federated layers

  ## Technical Details

  - New `LayerStack` class manages ordered composition with strongest-to-weakest semantics
  - New `PathIndex` class enables efficient cross-layer entity lookups
  - `parseFederatedIfcx` function handles multi-file composition
  - Viewer auto-detects when multiple IFCX files are loaded together

### Patch Changes

- Updated dependencies [[`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3)]:
  - @ifc-lite/data@1.3.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages

## 1.2.0

### Minor Changes

- ed8f77b: ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility

## 1.2.0

### Minor Changes

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility
