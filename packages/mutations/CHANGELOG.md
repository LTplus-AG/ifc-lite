# @ifc-lite/mutations

## 8.0.1

### Patch Changes

- [#14859](https://github.com/LTplus-AG/ifc-lite/pull/14859) [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d) Thanks [@Paradoxicaly](https://github.com/Paradoxicaly)! - `deleteQuantity` now removes a quantity that the session added to a quantity set of the file. It used to return `null` and leave the quantity in the view and in the saved file, so cutting an opening into a roof could save out-of-date net areas and volumes. The other quantities of the set are kept, and Undo and Redo restore and remove it again.
  
  After a whole quantity set was deleted, `deleteQuantity` of one of its quantities now returns `null` instead of recording a member deletion. That deletion replaced the set's deletion in the published changes, so the set's other quantities came back.

- [#16243](https://github.com/LTplus-AG/ifc-lite/pull/16243) [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3) Thanks [@louistrue](https://github.com/louistrue)! - Add a per-process monotonic counter to `generateMutationId` and `generateChangeSetId` while keeping the existing prefix, timestamp, and random suffix. Rapid bursts of edits or change-set operations within the same millisecond previously relied solely on a 7-character base-36 `Math.random()` suffix, which can collide and cause duplicate journal identities or overwritten change sets.

## 8.0.0

### Major Changes

- [#15938](https://github.com/LTplus-AG/ifc-lite/pull/15938) [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f) Thanks [@louistrue](https://github.com/louistrue)! - Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.
  
  **Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.
  
  Migrating `@ifc-lite/sdk` scripts: a script that edits or deletes properties and then renames their set (`Name`, positional index 2) must catch the error. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. Import `SetRenameConflictError` from `@ifc-lite/mutations` for `instanceof`; it names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind`. A context connected through a transport receives a plain `Error` whose message begins with `Cannot rename property set` or `Cannot rename quantity set`. A rename with no pending edit to a member of the set, or to a name that no other set of the element uses, works as before.

### Minor Changes

- [#15953](https://github.com/LTplus-AG/ifc-lite/pull/15953) [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now copy what was drawn in it, also after the room refreshes: with Duplicate, Paste, Array, Copy to storeys and Offset. A copy has its own shape, its doors, windows and openings, and its properties and quantities, and is in the owner's IFC export. Until now every copy was refused once the room refreshed, about a second after the last edit, and a wall with a door could not be copied at all. An element of the shared file, or one that was moved or turned in the room, is not copied, and a notice says why.
  
  A grid drawn in a shared room stays visible in 3D after the room refreshes, and drawing snaps to its axes at the right place in files that are not in metres.
  
  `@ifc-lite/create`: the copy functions read the elements that a model rebuilt from a shared room has records of, `extractGridAxesForStorey` uses the length unit of the shared file for such a model, and `addStoreyInStore` writes `Elevation` in the shared file's native length unit.
  
  Earlier versions could not copy records rebuilt from a shared room. For these newly supported sources, `copyProductInStore`, `copyBatchInStore` and `copyToStoreysInStore` count each non-predefined property set, quantity set and their members once per copy before deduplication. If the total exceeds 50,000, the call throws and rolls back all its copies. Split large batches into smaller calls when individual copies fit. Each call starts with a fresh limit. Ordinary file records and elements still in the editor’s local overlay do not count toward it.
  
  `@ifc-lite/mutations`: `StoreEditor.getSharedEntityRecord(id)` exposes one rebuilt room record for read-only relationship integrity checks.

## 7.0.0

### Major Changes

- [#15409](https://github.com/LTplus-AG/ifc-lite/pull/15409) [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9) Thanks [@louistrue](https://github.com/louistrue)! - An export no longer drops properties when the edit session has no property reader. With `new MutablePropertyView(null, id)`, or with the empty `store.properties` table of a parsed file, a STEP export wrote an edited set with the edited property alone and lost the type that property has in the file. An IFCX export left out the properties of every element. The exporters now read them from the store they export, so an edit keeps the other members and their types. `IfcxWriter` does the same with the `properties` table it is given, which it used to ignore beside such a view. A reader set by the caller is never replaced, and the view is not changed by an export.
  
  STEP, IFCX and Parquet exports refuse edits made without a reader when they would change a predefined set or rename a set or property ambiguously. An export can also refuse a safe edit, for example when replacing an ordinary set twice beside a predefined set of the same name, or combining edits with detaches and renames. Undo the affected edits and repeat them with the reader connected.
  
  In a view without a reader, an explicit property or quantity deletion made before a reader is attached is now kept as a deletion (unless the whole set is already masked), so connecting a reader later or exporting keeps the member deleted instead of showing the file's value again — also after undo and redo, after the session was saved and opened again, and from an imported journal. `getEffectiveChanges()` lists such a deletion. `deleteProperty` still returns `null` for a property such a view cannot see. `MutablePropertyView.hasPropertyBase()` is now `false` for a property table without rows. `MutablePropertyView.refuseBlindEdits()` is new: an exporter of your own can call it with the sets of the file to refuse the same edits.
  
  Copying or splitting an element without a reader keeps the other properties and quantities when one member was deleted. After restoring a session, edits to members of an ordinary set created explicitly beside a predefined set of the same name can still be exported.

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The latest named or positional edit of an IFC attribute now wins in shared rooms, in the viewer, and in saved files. Undo restores the previous override in its original form, including an explicit clear ([#15337](https://github.com/LTplus-AG/ifc-lite/issues/15337)).
  
  Reverting an older edit in the Changes drawer preserves a newer edit to the same attribute. Properties shows scalar edits to fields that were unset in the file.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Large asynchronous IFC exports give the page time to respond while writing records. Use `StepExporter.exportSnapshotAsync` to save the edits present at confirmation, even if editing continues during the upload.
  
  Use `MutablePropertyView.onExportSnapshot` to keep reader settings consistent throughout an asynchronous STEP export. The viewer now keeps the same quantity refresh setting for every element in a save.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15741](https://github.com/LTplus-AG/ifc-lite/pull/15741) [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1) Thanks [@louistrue](https://github.com/louistrue)! - Keep a length and its unit when editing 42 mm to the whole number 45. Changing the measure to mass or the value to text or a boolean drops the inherited unit without converting the value. Text, booleans and logical values take over no unit from the file, also not from a property that was empty or held text before. Renamed properties record this in the optional `unitDropped` journal field. A property that is cleared stays in its unit.
  
  Older change files that kept inherited millimetres on a renamed length changed to text or mass now import without those millimetres. Reopening an older saved session and redoing a length-to-mass edit also omit the old unit, scale and offset when the file member and journal prove inheritance. Explicitly named units and ambiguous histories remain unchanged.

- [#15349](https://github.com/LTplus-AG/ifc-lite/pull/15349) [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a) Thanks [@louistrue](https://github.com/louistrue)! - Preserve a renamed property's file unit, SI scale/offset, and provenance in exported journals and replays when an older edit is redone after a newer deletion or unit edit, and record explicit `unitSiOffset` / `unitUnscaled` on renamed-property journal entries. Reject duplicate property names in `createPropertySet` while continuing to restore older saved snapshots and journals that contain them.

### Patch Changes

- [#15928](https://github.com/LTplus-AG/ifc-lite/pull/15928) [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c) Thanks [@louistrue](https://github.com/louistrue)! - Bind name-wide property and quantity set deletions to their native source record IDs so a deleted set stays deleted after its record is renamed and another set renamed to the deleted set's name keeps all of its members in both the session and STEP exports.

- [#15678](https://github.com/LTplus-AG/ifc-lite/pull/15678) [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163) Thanks [@louistrue](https://github.com/louistrue)! - A CSV import that matches rows by a number property now compares integers beyond 2^53 digit by digit. Before, a row could match an element with a neighbouring number and overwrite its values. A number that a spreadsheet shows rounded still matches, unless another element has exactly the rounded number. A saved change set also keeps quantities that are infinite or not a number, and the viewer exports and imports them. Older files lost these values; loading one skips those quantities with a console warning instead of setting them to 0.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve list member boundaries when matching CSV rows to properties. A row keyed by two members no longer edits an object whose single member contains a semicolon.

- [#15815](https://github.com/LTplus-AG/ifc-lite/pull/15815) [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106) Thanks [@louistrue](https://github.com/louistrue)! - Speed up CSV property matching, CSV bulk import, and narrow BulkQueryEngine expressId selections on large models by forwarding named property-set filters, skipping unused class lookups, and reading overlay-created entities without triggering attribute-exposure tracking.

- [#15563](https://github.com/LTplus-AG/ifc-lite/pull/15563) [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096) Thanks [@louistrue](https://github.com/louistrue)! - Speed up repeated property and quantity edits on `MutablePropertyView`: index newly created property and quantity set members in O(1) by name instead of linearly scanning each set on every edit, and read base property sets once per property write or deletion instead of re-reading them across the predefined-set guard, prior-value lookup, and overlay write.

- [#15705](https://github.com/LTplus-AG/ifc-lite/pull/15705) [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d) Thanks [@louistrue](https://github.com/louistrue)! - `ParquetExporter` now writes the property and quantity sets that a type names in `HasPropertySets`. They were missing from `Properties.parquet` and `Quantities.parquet` unless a relationship also named the type or an edit touched it.
  
  `Quantities.parquet` has two new columns, `Unit` and `UnitSiScale`. `Value` is still the number the model states, so 3 m and 3 mm both read 3; `Value * UnitSiScale` is the size in SI units. Both columns are null for a unit that cannot be read. A count or a plain number has no `Unit` and the scale 1.
  
  `exportBOS` reads one copy of the `MutablePropertyView`, taken when it is called. Edits made while the archive is written no longer reach some of its tables and not others.
  
  `MutablePropertyView` keeps its own copy of a `List` value given to `setProperty` or `createPropertySet`, and its readers return copies. Changing such an array used to change the session without a revision or a journal entry.

- [#15906](https://github.com/LTplus-AG/ifc-lite/pull/15906) [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d) Thanks [@louistrue](https://github.com/louistrue)! - Breaking change for STEP export. When a renamed scalar property came from a detached set and its recorded source cannot be verified, `StepExporter` now throws `Cannot recover source record for "<set>.<prop>"` instead of writing a file with a potentially incorrect value. Replay the journal against its original model or correct the missing source record before retrying.
  
  The parser and mutation fixes restore the existing rule that a deletion applies only to the original attachment. A property set attached to an element or a type after a set of the same name was deleted there now shows in the edit view, with all its properties. Before, the deletion hid it, so its properties could not be edited or deleted. Editing, adding, renaming or deleting a property of that name now reaches the attached set, is recorded, and can be undone and redone. The set deleted before stays deleted. Sessions saved earlier show the attached set as well.
  
  STEP export writes the same: an edit joins the attached set instead of leaving a second set of that name beside it. Where several sets of the name were attached again, a new property joins the first. The TypeScript and Rust writers agree on these cases. The Rust writer preserves each same-named set’s description when it can match the set to its source by name and `GlobalId`. Malformed IDs or duplicate saved IDs can prevent a match. Without a match, the writer uses a shared description if the eligible sources agree and writes `$` otherwise.

- [#15751](https://github.com/LTplus-AG/ifc-lite/pull/15751) [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports keep a property set that was deleted by name and explicitly attached again later in the edit history. This works when the type's `HasPropertySets` or an existing relationship is written again, by position or by name, and when a new relationship attaches the set. Other attachments deleted at the same time stay deleted. Properties written under the same name join the restored set. The TypeScript and Rust writers now agree on these cases. In the TypeScript writer, a property that was renamed into another set also keeps its source record there when the set it came from was deleted and attached again. The Rust writer still refuses renames.
  
  A created entity restored from an older payload without a `creationId` now takes its place in the edit history from its only creation record. A payload whose token does not match, whose class differs, or which has several creation records is treated as existing before the history.

- [#15709](https://github.com/LTplus-AG/ifc-lite/pull/15709) [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9) Thanks [@louistrue](https://github.com/louistrue)! - After `createPropertySet` or `createQuantitySet` over a set added in the session, `getPropertyValue` and `getQuantityMutation` no longer find the members that the new set replaced, also in a view without a file reader. Lookup and list now agree. The replaced edits are kept, so undo brings them back, and they count again if a reader that is attached later finds the set in the file. In a view without a property reader, `getPropertyMutation` still returns such an edit.
  
  Code that reads the sets of the file itself can pass `{ includeReplaced: true }` to `getQuantityMutation` to find these edits. The quantity readers of the parser, the update of wall quantities after a height change, copies of elements and the STEP and Parquet exports do so. If you call `getQuantityMutation` for quantities you read from the file with a view without a quantity reader, pass it too.

- [#15557](https://github.com/LTplus-AG/ifc-lite/pull/15557) [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc) Thanks [@louistrue](https://github.com/louistrue)! - Document that `"$"` clears optional attributes in programmatic attribute-editing APIs (`setAttribute`, `SET_ATTRIBUTE`, `entity_set_attribute`, `attribute.set`), refuse a lone `"$"` in viewer name/attribute text inputs, and preserve a file's literal `"$"` across edit and undo.

- [#15353](https://github.com/LTplus-AG/ifc-lite/pull/15353) [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760) Thanks [@louistrue](https://github.com/louistrue)! - Listing and lookup of a property or quantity set now agree after its set was deleted or replaced. A quantity written after its set was deleted shows in a new set, without the unit it had in the deleted one, and is saved. Deleting a set also forgets the quantities that were added to it. When edits are loaded on a file that lacks a set, an edit that a new set replaced no longer comes back. Attach the file's readers before loading edits.
  
  When a set takes the name of one whose last member was moved elsewhere, publishing the rename no longer brings that member back under both names.
  
  A published layer now keeps the deletion of a set that was written again afterwards: until now the old members came back in the layer. For such a set `changeSetToOps` returns a `tombstone-component` and then a `set-component`, so apply the ops in the order given. It leaves out edits that were undone, such as the deletion of an element that was restored, and keeps earlier edits of other members when a set that the file has is created again.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Shared rooms and STEP export keep the latest writable list or explicit clear through Undo, Redo and snapshot restore. A refused edit reports a warning. Visible-only exports use the same list references as full exports.

- [#15772](https://github.com/LTplus-AG/ifc-lite/pull/15772) [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts in WASM diff reference restoration and sparse overlay entity lookups without changing runtime behavior or public APIs.

- [#15887](https://github.com/LTplus-AG/ifc-lite/pull/15887) [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d) Thanks [@louistrue](https://github.com/louistrue)! - Skip untouched property and quantity sets when listing sparse edits and avoid tracking ordinary edits as rename candidates during replay ([#15259](https://github.com/LTplus-AG/ifc-lite/issues/15259)).

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - STEP models opened with on-demand properties now show and export their property sets before the first property edit across the Properties panel (including `IfcSite`/`IfcBuilding` coordinates and metadata), command-palette JSON export, site-context subject/anchor readers, and agent property inspection.
  
  The edit view now preserves the individual members of `IfcComplexProperty` and the value types of mixed lists and tables.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0

## 6.1.0

### Minor Changes

- [#15448](https://github.com/LTplus-AG/ifc-lite/pull/15448) [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39) Thanks [@louistrue](https://github.com/louistrue)! - Copy shared placement records before moving or rotating an element.
  
  Real IFC files frequently share a single `(0, 0, 0)` `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` across many elements and spatial containers, and duplicating an element also shares `IfcDirection` records between the original and the copy. Moving or rotating one such element previously mutated the shared record in place, silently shifting or turning unrelated elements (and sometimes the site, building, and storeys) in exported IFC files while the live 3D view only moved the selected element.
  
  Files exported by earlier versions after moving, repositioning, or rotating elements with shared placement records may contain wrongly moved or turned elements. Comparing exported element placements against the original file (or checking whether `IfcSite`, `IfcBuilding`, or `IfcBuildingStorey` moved from their original coordinates) reveals affected exports.
  
  `translateProduct`, `setProductPosition`, `rotateProductYaw`, `resizeRectangleWall`, and the viewer's move, position, rotate, attached-target, and generated-room placement actions now clone any shared `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` first in one undoable batch so only the edited element (and its unambiguously owned openings, fillings, and non-spatial parts) moves or rotates.

### Patch Changes

- [#15343](https://github.com/LTplus-AG/ifc-lite/pull/15343) [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps an empty source property or occurrence quantity set when editing a populated namesake. Filling the only source set reuses its identity when ownership permits. A name-wide property-set deletion removes the empty definitions that owner named when the edit was made. The Rust writer also skips undone journal rows. Editing quantities directly owned by a type through Rust is tracked separately in [#15104](https://github.com/LTplus-AG/ifc-lite/issues/15104).
  
  Importing a journal after restoring an entity with its original creation token now keeps the creation in journal order. STEP export uses that order when a relationship is created after a property-set deletion.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3)]:
  - @ifc-lite/data@7.5.1

## 6.0.0

### Major Changes

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m.
  
  History records have the new optional fields `oldUnitFromFile`, `unitFromFile`, `oldUnitSiScale` and `unitSiScale`, and the new `MutablePropertyView.setQuantityInFileUnit` writes a value in the unit of the file.
  
  **Breaking change.** `replayQuantityMutation` now throws before writing a quantity if the target cannot preserve the unit recorded with a new edit. Records from 5.4.0 and earlier lack the new unit metadata and replay as before.
  
  Pass the view directly or forward its `setQuantityInFileUnit` method through your wrapper. Handle a refusal by reporting the affected quantity and leaving the edit unapplied.

- [#15146](https://github.com/LTplus-AG/ifc-lite/pull/15146) [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking change for quantity replay ([#15116](https://github.com/LTplus-AG/ifc-lite/issues/15116)).** When a target lacks `setQuantityInFileUnit`, `replayQuantityMutation` now throws before writing a quantity if its unit symbol would change the recorded size. For example, a file may define `ft` as 0.3 m while a write-only target interprets it as 0.3048 m. Existing callers can encounter this after recording a new edit.
  
  If you wrap a `MutablePropertyView`, forward `setQuantityInFileUnit` to the same view. Otherwise, handle the exception and report the refused edit. Retrying with the bare symbol can change the measurement.
  
  **Other fixes**
  
  - A copy of a quantity no longer takes another unit of the same name when its own unit was deleted. It is saved without a unit, and the export warns.
  - Resetting the unit of a renamed property no longer shows that of a predefined set with the name of its source.
  - After `restoreSetOverlay`, edits of single members that the snapshot does not have are marked `undone`, so an exported journal leaves them out.

### Minor Changes

- [#15124](https://github.com/LTplus-AG/ifc-lite/pull/15124) [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e) Thanks [@louistrue](https://github.com/louistrue)! - The result of a CSV import has an optional `failures` list: for each entry of `errors`, what was thrown and whether the import stopped or the host's `onApplied` callback failed. `errors` does not change.

- [#15373](https://github.com/LTplus-AG/ifc-lite/pull/15373) [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property stay fast on a STEP model after an element was selected or edited. `MutablePropertyView.getForEntity` takes a test of set names as the option `asked` and returns only the sets it accepts, with all edits applied. An on-demand property reader registered with `setOnDemandExtractor(extractor, { readsByName: true })` gets the test and need not read the others; the type for it is `NamedPropertyExtractor`. Any other reader is called as before. `extractPropertiesOnDemand` in `@ifc-lite/parser` takes the same option after the occurrence and does not decode the members of sets it refuses. `ownPropertySetsFor` in `@ifc-lite/rules` takes it as well and hands it to the view, if there is one. Without the test both work as before. Sets inherited from a type are still decoded in full.

- [#15037](https://github.com/LTplus-AG/ifc-lite/pull/15037) [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e) Thanks [@louistrue](https://github.com/louistrue)! - CSV import and bulk edit now look up attribute positions of overlay-created entities (`GlobalId`, `Name`, `Tag`) using the model's declared schema (`schemaVersion`) and effective entity layout instead of always reading the newest bundled schema ([#14984](https://github.com/LTplus-AG/ifc-lite/issues/14984)):
  
  - `createdEntityStringAttribute` resolves attributes in export order: effective class after retype first, then positional attribute overrides (including `null` clears), then queued named edits, then the authored payload re-laid out by name.
  - `CsvConnector` and `buildMatchContext` accept an optional trailing `schemaVersion` argument (matching `BulkQueryEngine`), and the viewer's Data Connector passes the active model's `schemaVersion` so created IFC2X3 records such as `IfcApproval` match by their actual `Name` attribute rather than a different slot.
  - `CsvConnector` matching on `Name` and `GlobalId` now also applies pending named attribute edits on parsed source entities, matching `Tag` and `BulkQueryEngine`.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - The IFCX export writes every element of the model, wherever it hangs, except openings; type objects are not written either. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. What the file says bounds a space is written as such, and no longer moves a wall out of its storey. Elements in a loop of relations and elements that share a GlobalId are written too.
  
  `Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings and the type objects that the session changed. `stats.parametricDataLeftOut` lists the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.
  
  The new option `changesOnly` writes a file that is laid over its source: it changes the place of an element in the tree only if the session created or moved it. An element of the source keeps its GlobalId there, and `stats.globalIdsLeftOut` names those whose edited GlobalId is not in the file. `changesOnly` cannot be combined with `preserveStep`.
  
  An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file. `DerivedEntities.parametric` lists the entities of an IFCX file that have parametric data, their own or their type's.
  
  `MutablePropertyView.getEditedEntityIds()` lists the entities that a session's edits name.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Replaying an edit journal no longer applies edits that were undone ([#14640](https://github.com/LTplus-AG/ifc-lite/issues/14640)). An undone edit now has `undone: true` in `getMutations()` until it is redone; `exportMutations()` leaves it out and `applyMutations()` skips it. The new `recordsInEffect(records)` lists the records that still count, and `replayRecord` lets a host name the record that its writes undo or redo. Earlier journals still import, but edits undone before an earlier version exported a journal cannot be recognised in it.
  
  A replayed deletion of an ordinary set named `IfcxParam_Values` no longer hides the inputs of a parametric object ([#14963](https://github.com/LTplus-AG/ifc-lite/issues/14963)). `replayQuantityMutation` now deletes a quantity again when it undoes a value that was set after the deletion. `removeQuantityMutation(id, 'Q')` no longer removes the edits of a set named `Q:…`.

- [#15166](https://github.com/LTplus-AG/ifc-lite/pull/15166) [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be) Thanks [@louistrue](https://github.com/louistrue)! - Verify deferred quantity file-unit constraints (unreadable units and non-standard SI scales) atomically when `setQuantityExtractor` connects a source or when a base provider is passed to `getQuantitiesForEntity`, preventing a journal loaded before the file from silently inheriting another file's unit. Adds optional `pendingUnit` and `unitSiScale` fields to `QuantityMutation` to track deferred unit checks and retain recorded SI scales across settlement, export/re-import, and undo.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - A positional attribute mutation has `oldValueCleared: true` when the slot had been set to `null` before. Its `oldValue` is `null` in that case and also when the slot was never edited, so an undo could not tell the two apart.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - `reserveExpressIds(store, highest)` keeps ids up to `highest` out of those given to new entities, for a store whose earlier versions used ids it no longer has. `configureExpressIdAllocator` takes a third argument, `limit`, whose `mayGive` says whether an id is the model's to give and whose `onDraftRefused` reports an edit refused in a draft. `runAtomic` and `prepareAtomic` take a second argument, `'edit'` or `'trial'`, which says whether a draft is a real edit: a trial, such as a preview, is refused the same and reports nothing (the default of `prepareAtomic`). With such a limit, creating an entity past the last one throws the new `ExpressIdsExhaustedError` and changes nothing.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an ordinary property set by name no longer hides a predefined set of the same name, such as `IfcDoorLiningProperties`.
  
  Copying or splitting an element no longer fails when it has a predefined set and an ordinary set of the same name, and the last property of the ordinary set was deleted.
  
  `deletePropertySet(entityId, name, { besidePredefined: true })` deletes the ordinary sets of a name that a predefined set also has. Without the option, such a deletion is still refused.

- [#15202](https://github.com/LTplus-AG/ifc-lite/pull/15202) [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6) Thanks [@louistrue](https://github.com/louistrue)! - A replayed detach that names a predefined property set, such as `IfcDoorLiningProperties`, is no longer counted as a change. Such a set stays on its element, but `getEffectiveChanges()` listed it as deleted on ordinary elements, and `hasPendingChanges()`, `hasChanges()` and `getPendingWriteGroupCount()` counted it everywhere. A detach of an ordinary set is still reported, also where no reader lists that set. What a set is now decides, also when the session changed its class.
  
  `extractPredefinedPropertySetRefs` in `@ifc-lite/parser` returns the GlobalId and record number of each predefined set beside its name. A lookup for `MutablePropertyView.setPredefinedSetNames` may now return these instead of names. With names only, a detach on an ordinary element is still counted, because a name does not say which set is meant.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Undoing a property edit restores its type and unit as well as its value ([#14668](https://github.com/LTplus-AG/ifc-lite/issues/14668)). Before, a whole number changed to text and undone was saved as the text `'5'`, a range or list came back as plain text or empty, and an undone deletion could lose its unit.
  
  New in `@ifc-lite/mutations`: `replayPropertyMutation`, `MutablePropertyView.removePropertyMutation`, and the optional record fields `oldFromFile` and `oldValueType`. `setProperty` accepts `null` as the unit to drop one set in the session.
  
  The MCP tool `mutation_undo` can now also undo an edit that changed the type after the overlay was saved and restored.

### Patch Changes

- [#15137](https://github.com/LTplus-AG/ifc-lite/pull/15137) [`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1) Thanks [@louistrue](https://github.com/louistrue)! - An exported journal no longer lists an edit that was undone and then abandoned, for example after delete, undo, edit, delete and two undos ([#15136](https://github.com/LTplus-AG/ifc-lite/issues/15136)). `restoreSetOverlay` with the `before` or `after` that a record stores now undoes or redoes that record, without comparing values.

- [#14999](https://github.com/LTplus-AG/ifc-lite/pull/14999) [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41) Thanks [@louistrue](https://github.com/louistrue)! - Undoing an edit that gave an added record another class puts the record back at its old place in the list of its class. Before, `getNewEntitiesOfType` listed it last.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#14999](https://github.com/LTplus-AG/ifc-lite/pull/14999) [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41) Thanks [@louistrue](https://github.com/louistrue)! - After `prepareMutationViewMerge`, one undo step reverts a whole compound edit of the second view, and an undo no longer drops edits that the other view made to the same element. A merge now throws if a compound edit of the second view overlaps an edit of the preferred view, because it could no longer be undone as one step, or if undoing a compound edit of the preferred view would overwrite an edit of the second view. A merge also throws if undoing a compound edit would bring back an edit that conflicts with the other view, such as the deletion of an element that the other view edited. Undo puts earlier journal rows back by time among the rows of the other view. Merging the same view again works.

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Re-export `PARAMETER_VALUES_SET` from `@ifc-lite/data` while keeping the `@ifc-lite/mutations` export unchanged.

- [#15241](https://github.com/LTplus-AG/ifc-lite/pull/15241) [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1) Thanks [@louistrue](https://github.com/louistrue)! - `overlayRestoreCount` now also changes when a `prepareAtomic` draft that restored an overlay is committed, and can decrease back to its earlier value when that transaction is rolled back.
  
  `validate()`, `commit()` and `rollback()` of a prepared transaction now also throw when `restoreOverlay` replaced the overlay in between with identical content. Before, they threw only when the content differed. The errors are the same; prepare the transaction again.

- [#14999](https://github.com/LTplus-AG/ifc-lite/pull/14999) [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41) Thanks [@louistrue](https://github.com/louistrue)! - Redoing a replayed deletion of a quantity set or of one quantity keeps the deletion, also when the view gets its quantity reader only afterwards. Before, the deletion was lost on redo, and the set came back once the reader was installed. Undoing or redoing such a deletion also keeps the quantities that the view itself had added to the set.

- [#15173](https://github.com/LTplus-AG/ifc-lite/pull/15173) [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221) Thanks [@louistrue](https://github.com/louistrue)! - Reopened models served from the browser's stored copy now work in room detection, and label edits on session-created elements are tracked accurately:
  
  - **Rooms (assistant and Room tool):** room detection reads stored wall and space shapes plus instanced walls on demand instead of reporting that walls cannot be read, refuses turned/moved or unreadable stored copies cleanly, and leaves flat meshes out of memory.
  - **Label edits on session-created elements:** editing raw `Name` or `Description` positions (`2` or `3`) on an `IfcRoot` element created in the session no longer forces an in-progress export or view PDF to be refused, while edits to positions `2` or `3` on records without a `GlobalId` remain shape-changing.

- [#15241](https://github.com/LTplus-AG/ifc-lite/pull/15241) [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1) Thanks [@louistrue](https://github.com/louistrue)! - Undo no longer brings back a value from a property or quantity set that was already replaced ([#14667](https://github.com/LTplus-AG/ifc-lite/issues/14667)). When `createPropertySet` or `createQuantitySet` replaces a set added in the same session, the edits of the old members are now dropped with it. Undoing the replacement still restores the old set.

- [#15355](https://github.com/LTplus-AG/ifc-lite/pull/15355) [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c) Thanks [@louistrue](https://github.com/louistrue)! - Scope legacy saved-session row migration in `settleStoredRows` to the exact entity, kind, set, and row value dropped from an unmarked pre-`ownRows` whole-set record, and ignore undone writes when reassigning live rows.

- [#15322](https://github.com/LTplus-AG/ifc-lite/pull/15322) [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a) Thanks [@louistrue](https://github.com/louistrue)! - A property or quantity set `Q:X` with the member `A` and a set `Q` with the member `X:A` no longer share one value ([#14841](https://github.com/LTplus-AG/ifc-lite/issues/14841)). Before, an edit, an undo or a deletion of one could change or remove the other, and `Q` could list a quantity of `Q:X`. This holds for every character in a name. Renames that were refused with "the paths share a storage key" now work.
  
  Records in `setOverlay` keep their format and get the mark `ownRows: true`: all their rows belong to the set they name. Saved sessions and journals of earlier versions still open, and their journal decides which set each stored row belongs to. Earlier versions can show, change or lose values of two such sets in a session or journal saved by this version, sometimes without a message. Open such work with this version or a later one.
  
  An imported deletion of a quantity that the view does not show yet is undone with the rows of that view.
  
  A copied element also keeps the data type of a property when a deleted property of another set has the same joined name.
  
  The properties panel marks only the edited one as edited, and the bSDD card offers a member that only the other set has.

- [#15084](https://github.com/LTplus-AG/ifc-lite/pull/15084) [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3) Thanks [@louistrue](https://github.com/louistrue)! - Resolve parsed source entity attributes (`GlobalId`, `Name`, `Tag`) in export precedence during CSV matching and bulk selection: effective class after retype, positional overrides (including explicit `null` clears), queued named edits, then the base table column.

- [#15157](https://github.com/LTplus-AG/ifc-lite/pull/15157) [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17) Thanks [@louistrue](https://github.com/louistrue)! - Undo and redo of many edits no longer repeat work that only one of them needs ([#15033](https://github.com/LTplus-AG/ifc-lite/issues/15033)). `replayRecord` asks for the state of the overlay only when an earlier edit may show again, an unrecorded write is compared with the edits of its own property or quantity instead of all of the element, and it reads that one quantity instead of the whole set.

- [#15241](https://github.com/LTplus-AG/ifc-lite/pull/15241) [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1) Thanks [@louistrue](https://github.com/louistrue)! - Undo works for a quantity that was deleted and then written again ([#14666](https://github.com/LTplus-AG/ifc-lite/issues/14666)). Before, the undo step was used up but the new value stayed, in the properties and in the saved file.
  
  Such an edit is now recorded as `CREATE_QUANTITY` instead of `UPDATE_QUANTITY` without an old value. `replayQuantityMutation` can also undo a `CREATE_QUANTITY`, and it handles the records of earlier versions.

- [#15133](https://github.com/LTplus-AG/ifc-lite/pull/15133) [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish known zero-attribute IFC entity classes (such as `IfcVertex`) from unknown classes and EXPRESS non-entity types on retype across attribute matching (`@ifc-lite/mutations`) and effective entity record resolution (`@ifc-lite/parser`), backed by shared schema attribute-name and non-entity lookups in `@ifc-lite/data` (`getNonEntityTypeNamesUpper`, `schemaEntityAttributeNames`, `resolveSchemaEntityAttributeNames`).
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0

## 5.4.0

### Minor Changes

- [#14810](https://github.com/LTplus-AG/ifc-lite/pull/14810) [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237) Thanks [@louistrue](https://github.com/louistrue)! - New: `overlayRestoreCount(view)` tells how often `restoreOverlay` has replaced the edits of a view. Restored edits keep their mutation ids, so an app that notes something per id, for example that an edit was undone, can drop those notes when the count changes. The restore can't do that itself, because the app keeps the notes.

- [#14831](https://github.com/LTplus-AG/ifc-lite/pull/14831) [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f) Thanks [@louistrue](https://github.com/louistrue)! - `MutablePropertyView.getShapeRevision()` counts the edits that can change what a model draws. It is `getMutationRevision()` without the edits that cannot: properties, quantities, Name and Description, and local session history. An export can compare it to see whether its shapes are still current.

### Patch Changes

- [#14686](https://github.com/LTplus-AG/ifc-lite/pull/14686) [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff) Thanks [@louistrue](https://github.com/louistrue)! - Replaying an exported journal with `importMutations` now restores what a whole-set edit (`createPropertySet`, `deletePropertySet`, `createQuantitySet`) recorded in `setOverlay`, so a copied element gets its adjusted values and its deleted members stay deleted. An edited set copied beside a predefined set of the same name no longer makes the whole import fail, nor does a recorded detach that names a predefined set. An element that was deleted and restored is no longer deleted by the replay. Journals from earlier versions still import. A copy keeps a predefined set that a replayed detach names, since such a detach never applies.
  
  Replaying, undoing or redoing a whole-set edit of a quantity set no longer changes the edits of a set whose name starts with the same text and a colon, such as `Q:Extra` beside `Q`. Where both can mean the same row, as with `Extra:A` of `Q` and `A` of `Q:Extra`, and in sessions saved by earlier versions, undo and redo work as before. One exception: a value that was written for one of the two sets and then removed under the name of the other can stay removed.
  
  Where a set, or a member that the record names, has a colon in its name, another set could mean the same row. Unless the record marks the row as another set's, a replay then writes only the plain values of the record, as before, for property and quantity sets: a copied element with such a set does not get its adjusted values or deletions back.
  
  An edit that was imported and exported again still replays only what the first session changed: `setOverlay.recorded` keeps its first recorded state. A record whose stored state cannot be used, for example because of a malformed row, is replayed from its own properties or quantities. Undoing the deletion of a whole set still leaves that deletion in the exported journal, as before.

- [#14761](https://github.com/LTplus-AG/ifc-lite/pull/14761) [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0) Thanks [@louistrue](https://github.com/louistrue)! - A restored record now returns to its exact old position, also when the added records are not in id order and one of its old neighbours is still deleted. This also holds after a saved overlay state is opened again, and after two views are merged. Saved states get an optional `creationPositions` list, written only when a position differs from the express id. Older saved states still open, and older versions ignore the list and drop it when they save the state.
  
  Adding a record that the view does not know with `restoreNewEntity` can now use up one more express id, so the next created record skips a number. This happens when the view cannot tell from the id alone that the record belongs last. That includes adding back records after undoing the compound edit that created them, also in their original order: each of them uses up one id. Putting a record back after a `clear()` inside the same compound edit uses up one id too. Undoing or redoing a single creation or deletion uses up none.
  
  `clear()` inside a compound edit no longer hands out the ids of the records it removed. Undoing the edit brings those records back, and before this change two records could get the same id. A record created after such a `clear()` therefore gets a higher id than before. A `clear()` outside a compound edit still starts at the lowest free id.
- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de)]:
  - @ifc-lite/data@7.4.2

## 5.3.0

### Minor Changes

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A duplicated or mirrored element keeps the property edits of its source. When the property set was saved in the file, a changed, added, renamed or deleted property came back on the copy with the value from the file. A property or quantity set deleted from the source no longer shows on its duplicate in the viewer either.
  
  An element can have an ordinary property set with the same name as one of its read-only predefined sets, such as a door lining. The ordinary set is copied with its edits too, and the predefined one stays as it is. `MutablePropertyView.createPropertySet` takes an optional last argument `besidePredefined` for this; without it, such a name is refused as before.

- [#13912](https://github.com/LTplus-AG/ifc-lite/pull/13912) [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Update exhaustive `MutationType` handlers for `DETACH_PROPERTY_SET` and `DETACH_QUANTITY_SET` before upgrading. Pass `{ globalId }` to `deletePropertySet` or `deleteQuantitySet` to detach one source set. STEP export preserves other same-named sets and the original references of other owners.
  Detaching the derived `IfcxParam_Values` set by its GlobalId is refused, like its other edits.

### Patch Changes

- [#14553](https://github.com/LTplus-AG/ifc-lite/pull/14553) [`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e) Thanks [@louistrue](https://github.com/louistrue)! - Importing a change file now checks the rows of a created property or quantity set. A malformed row is left out with a console warning; before, it was written into the model as it was.

- [#14556](https://github.com/LTplus-AG/ifc-lite/pull/14556) [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c) Thanks [@louistrue](https://github.com/louistrue)! - Refuse to detach the derived `IfcxParam_Values` set by its GlobalId even before the property extractor is installed. A stored journal or snapshot that contains such a detach still loads, and the set stays visible and read-only. Restoring IFCX from STEP no longer removes a same-named property set when a replayed detach matches no set. The error for a detach that matches nothing now says that the set must have properties.

- [#14528](https://github.com/LTplus-AG/ifc-lite/pull/14528) [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29) Thanks [@louistrue](https://github.com/louistrue)! - Undoing the delete of an added record puts it back at its old position among the added records. It used to return after all other added records, which changed the line order of the exported file. This also holds when one step deletes several records. A record that is new to the view is still added at the end. Restoring a record that had no entries of its own in the mutation list, such as one put into the view with `restoreNewEntity`, no longer leaves a `DELETE_ENTITY` entry there. Undoing deletes in a session with many added records is much faster.

- [#14615](https://github.com/LTplus-AG/ifc-lite/pull/14615) [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6) Thanks [@louistrue](https://github.com/louistrue)! - Undoing an unrecorded delete of an added entity keeps the entity's history rows in their old places, so the next undo reverts the step before it. If the inverse does not restore the entity, as in `mutation_undo`, the undo now fails with an error and changes nothing. A recorded step that deletes and restores the same entity no longer moves its history rows.
- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20)]:
  - @ifc-lite/data@7.4.1

## 5.2.0

### Minor Changes

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14405](https://github.com/LTplus-AG/ifc-lite/pull/14405) [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf) Thanks [@louistrue](https://github.com/louistrue)! - `MutablePropertyView.subscribeOverlayChanges(listener)` calls the listener after every effective write to a view, including skip-history and remote writes that advance `getMutationRevision()` without any store notification, and returns the unsubscribe. It tells the listener nothing about the write: read what you need afterwards.

- [#14468](https://github.com/LTplus-AG/ifc-lite/pull/14468) [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d) Thanks [@louistrue](https://github.com/louistrue)! - The new `getReferenceLookupSize()` on an edit view reports about how many values its lookups by reference read, so a caller can choose between many lookups and one index.

### Patch Changes

- [#14358](https://github.com/LTplus-AG/ifc-lite/pull/14358) [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125) Thanks [@louistrue](https://github.com/louistrue)! - Share embedded definition validation between IFCX properties and evaluation. Keep derived parameter values read-only while allowing ordinary property sets of the same name.
- Updated dependencies [[`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/data@7.4.0

## 5.1.0

### Minor Changes

- [#13797](https://github.com/LTplus-AG/ifc-lite/pull/13797) [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480) Thanks [@louistrue](https://github.com/louistrue)! - Fix seven CSV import defects ([#13761](https://github.com/LTplus-AG/ifc-lite/issues/13761)). `CsvConnector` now reads CSV through one shared RFC 4180 reader, `parseCsvText` in `@ifc-lite/data` (moved from `@ifc-lite/flow-nodes`, which now imports it). The viewer's Data Connector reads the file through the same reader before a model is chosen, via the newly exported `parseCsv`:
  
  - A quoted cell keeps its line breaks instead of splitting the row. A quote that never closes is now an error in `CsvConnector` instead of reading the rest of the file into one cell.
  - A quote inside an unquoted cell is a literal and no longer merges columns.
  - A tab-delimited row with an empty first cell keeps its column positions.
  - Blank lines before the header are skipped. A header of empty cells (`,`) is still a header.
  - A repeated header gets a `_2`, `_3` … suffix no other header has, and an empty header cell or a cell past the header width is kept as `col<N>` (suffixed if a header already has that name). Only a record that has such an extra cell carries its key, so one wide record no longer widens every row. A `__proto__` header is an ordinary column. With `skipEmpty: false`, empty records are kept, a blank last line included.
  - Auto-detected custom property names are never empty (`Column_<N>`) and never shared (`_2` suffix).
  - FireRating, LoadBearing, IsExternal, AcousticRating and ThermalTransmittance now auto-map to `Pset_{Class}Common`. It resolves per element to its own common set (`Pset_DoorCommon` on a door, `Pset_WallCommon` on a wall type) through the new `resolveTargetPset` and the now-exported `effectiveClass`, in both `CsvConnector` and the viewer's review-as-changes path.
  
  Reader behaviour changes for other callers:
  
  - `@ifc-lite/data` `parseCsvText(text, options)` takes `delimiter`, `strict`, `unclosedQuote` (`'lenient'` by default, as before, or `'error'`; strict mode always throws), `skipLeadingBlankLines` and `keepBlankLastLine`. Its defaults read as the flow-nodes reader did, apart from the changes below.
  - `@ifc-lite/flow-nodes` `table.readCsv` now fails on a quote that never closes (it opts into `'error'`) instead of reading the rest of the file into one cell.
  - In non-strict mode (`table.readCsv`, `CsvConnector`), a quote after spaces now opens a quoted cell: `W1, "a,b"` reads as `W1` and `a,b`, where `table.readCsv` used to read three cells, ` "a` and `b"` among them.
  - The Influx reader reads in strict mode, which still rejects an unclosed quote and a quote after spaces as before.
  - In every mode, the Influx reader included, a quoted empty last record (`""`) is now kept instead of being dropped as a trailing blank line.

### Patch Changes

- Updated dependencies [[`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480)]:
  - @ifc-lite/data@7.3.0

## 5.0.0

### Major Changes

- [#12518](https://github.com/LTplus-AG/ifc-lite/pull/12518) [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A door or window type's `IfcDoorLiningProperties`, `IfcDoorPanelProperties`,
  `IfcWindowLiningProperties` and `IfcWindowPanelProperties` now read as property
  sets in the property readers (`extractTypePropertiesOnDemand`,
  `extractTypeEntityOwnProperties`), named by their `Name`, as the IDS bridge
  already read them. The new `readPredefinedPropertySet` export is the one reader
  both use. Such a set carries `predefined: true` and is read-only: the viewer
  shows it without an editor, and `MutablePropertyView` (so the SDK's
  `mutate.setProperty` / `deleteProperty` too) refuses an edit, delete or
  re-creation of it with an error, because the export would otherwise write the
  edit as a second `IfcPropertySet` of the same name beside the unchanged record.
  Only sets on types are read; an occurrence's own lining set, assigned through
  `IfcRelDefinesByProperties`, is not.
  
  A named predefined record whose every attribute is unset reads as no set, like
  an empty `IfcPropertySet`, yet it is refused the same way: the new
  `extractPredefinedPropertySetNames` in `@ifc-lite/parser` names it for
  `MutablePropertyView.setPredefinedSetNames`, which the SDK and the viewer wire
  up.
  
  Breaking (`@ifc-lite/mutations`, `@ifc-lite/sdk`): `setProperty`,
  `deleteProperty`, `deletePropertySet` and `createPropertySet` (and the SDK's
  `mutate.setProperty` / `deleteProperty`) now throw on predefined lining and
  panel sets where they used to record an edit that exported as a second,
  same-named `IfcPropertySet`.

### Minor Changes

- [#12585](https://github.com/LTplus-AG/ifc-lite/pull/12585) [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when its source enumeration holds string members and the new value is one of the enumeration's values (or joins several unambiguously), in both the TypeScript exporter and the Rust mutation-log writer. A non-string enumeration or a value outside the enumeration is still written as a single value. Only the enumeration as the source wrote it is trusted: when the same session edited that enumeration's `EnumerationValues` (or retyped or deleted it), the value is written as a single value. A member the session retyped or deleted itself is likewise written as a single value, and a value longer than 4096 characters is written as a single value rather than split. An enumeration of `IfcDescriptiveMeasure`, `IfcDate`, `IfcDateTime`, `IfcTime` or `IfcDuration` members is carried like one of labels. A string two members spell with different wrappers (`IfcLabel('ON')` and `IfcText('ON')`) is written as a single value, and a value naming any other member of that enumeration still keeps it. `MutablePropertyView.createPropertySet`, `setProperty`, and `applyMutationsBatch` now preserve optional `dataType` declarations on `CREATE_PROPERTY`, `UPDATE_PROPERTY`, and `CREATE_PROPERTY_SET` mutations so both writers agree on explicit `dataType` overrides. A property member the session renamed (its `Name`, by name or by position) is exported under its new name: an edit under its old name is a separate property and no longer replaces it, and an edit under its new name keeps its enumeration. When a renamed member and an edited property share a name, each keeps its own source unit. A regenerated set lists its rows by member, each read as the export writes it: a member the session deleted leaves it, one it named or renamed keeps its row under its new name, one it attached through `HasProperties` (an existing or a created property) stays in it, and an edited member keeps its edited class, value type and unit. A member left with no Name is no property and leaves the set. A renamed member with another edit the writer cannot spell keeps its new name in the set, so the export fails where it writes that member instead of silently leaving it out. The Rust writer now refuses an unwritable edit of a regenerated set's membership, as the TypeScript exporter does. `@ifc-lite/parser` now exports `extractPsetMemberRows`, which reads the rows of property records the caller already holds, and `ComplexPropertyBudget` so callers rebuilding property-set rows across multiple edited hosts can share one model-scoped budget. An `UPDATE_PROPERTY` mutation now records `oldDataType`, so undoing an edit restores the explicit `dataType` it replaced, in the viewer and in MCP `mutation_undo`. `MutablePropertyView.getBasePropertiesForEntity` is now public.

- [#13357](https://github.com/LTplus-AG/ifc-lite/pull/13357) [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f) Thanks [@louistrue](https://github.com/louistrue)! - Add `addRelConnectsElementsToStore`, which writes an `IfcRelConnectsElements` between two existing elements and refuses when the pair is already connected in either direction (including by `IfcRelConnectsPathElements` or `IfcRelConnectsWithRealizingElements`). `@ifc-lite/export` exposes `serializeStepValue`, `StoreEditor.isForStore` checks that a store belongs to an editor, and overlay snapshots now restore literal STEP strings in entity attributes.
  
  `EntityExtractor` accepts STEP comments on either side of `=` in an entity record.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. The TypeScript `StepExporter` preserves source property records for renames and leaves unselected owners of shared sets unchanged, while the native Rust `step_log` writer refuses logs with rename history as `Unsupported`.

- [#12931](https://github.com/LTplus-AG/ifc-lite/pull/12931) [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858) Thanks [@louistrue](https://github.com/louistrue)! - Add `preserveSource` (`boolean | 'prefer'`) to STEP export options. Whole-file saves to the loaded schema keep the original STEP bytes when there are no edits. A single edit to a privately owned `IfcPropertySingleValue` can keep the original property, set and relationship IDs and change only the `FILE_NAME` timestamp and `NominalValue`. The CLI uses this behavior for unfiltered IFC export, same-schema conversion and eligible property edits. In the viewer, whole-model STEP exports to the source schema use `preserveSource: 'prefer'` (keeping source bytes when eligible and preserving fallback `description`/`application` headers on any regular-writer fallback) and skip schedule splicing when `applyMutations` is `false`.

### Patch Changes

- [#13237](https://github.com/LTplus-AG/ifc-lite/pull/13237) [`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28) Thanks [@louistrue](https://github.com/louistrue)! - Extract property and quantity overlay read/write helpers from `MutablePropertyView` into dedicated `property-overlay-ops` and `quantity-overlay-ops` modules with no public API change.

- [#13240](https://github.com/LTplus-AG/ifc-lite/pull/13240) [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035) Thanks [@louistrue](https://github.com/louistrue)! - Extract entity-level overlay lifecycle helpers from `MutablePropertyView` into `entity-overlay-ops`, bringing `mutable-property-view.ts` under the 400-line module limit with no public API change.

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13360](https://github.com/LTplus-AG/ifc-lite/pull/13360) [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6) Thanks [@louistrue](https://github.com/louistrue)! - Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `[#9](https://github.com/LTplus-AG/ifc-lite/issues/9)`. The edit survives STEP export and preserves other materials that share the original style. In `@ifc-lite/mutations`, `createEntity` (`StoreEditor.addEntity`) and `setPositionalAttribute` snapshot nested arrays and plain-object markers on write so later caller edits to retained arrays or markers cannot alias stored overlay records or bypass the attribute exposure barrier. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.
  
  `EffectiveSourceRecord` adds an optional `unreadable?: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.

- [#13760](https://github.com/LTplus-AG/ifc-lite/pull/13760) [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49) Thanks [@louistrue](https://github.com/louistrue)! - Move CSV text parsing and header auto-mapping out of `CsvConnector` into their own module. `CsvConnector.parse` and `autoDetectMappings` delegate to it; exports and behaviour are unchanged.
- Updated dependencies [[`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c)]:
  - @ifc-lite/data@7.2.1
  - @ifc-lite/regex-guard@0.3.1

## 4.2.3

### Patch Changes

- [#12643](https://github.com/LTplus-AG/ifc-lite/pull/12643) [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6) Thanks [@louistrue](https://github.com/louistrue)! - Created-entity maps now structured-clone in Safari because WebKit skips their non-enumerable index fields. If an overlay snapshot still fails to clone, the native `DataCloneError` includes a diagnostic path to a value that could not be cloned.

## 4.2.2

### Patch Changes

- [#12464](https://github.com/LTplus-AG/ifc-lite/pull/12464) [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515) Thanks [@louistrue](https://github.com/louistrue)! - Fix WebKit overlay snapshots after creating or editing IFC entities, and overlay restores inside atomic transactions. Both clone entity data without including live reference-index metadata.

## 4.2.1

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
- Updated dependencies [[`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1)]:
  - @ifc-lite/data@7.2.0

## 4.2.0

### Minor Changes

- [#11640](https://github.com/LTplus-AG/ifc-lite/pull/11640) [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5) Thanks [@louistrue](https://github.com/louistrue)! - Expose whether a mutation view has a source for property reads, so drawing consumers can supply the parsed base while applying edits and deletions.

### Patch Changes

- [#11627](https://github.com/LTplus-AG/ifc-lite/pull/11627) [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0) Thanks [@louistrue](https://github.com/louistrue)! - An edited quantity keeps its own `Unit`: `MutablePropertyView.getQuantitiesForEntity` now carries the base quantity's `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` through a value edit, so displays keep labelling it in that unit. They are dropped when the edit removes the unit, names its own unit or changes the quantity type.
- Updated dependencies [[`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16)]:
  - @ifc-lite/data@7.1.0

## 4.1.0

### Minor Changes

- [#10762](https://github.com/LTplus-AG/ifc-lite/pull/10762) [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756) Thanks [@louistrue](https://github.com/louistrue)! - Add staged reconciliation for mutation views that share one source. Keep distinct edits from historical aliases, report shadowed fields to undo and redo hosts, and refuse ambiguous overlap or a stale commit.

- [#10924](https://github.com/LTplus-AG/ifc-lite/pull/10924) [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3) Thanks [@louistrue](https://github.com/louistrue)! - Add an inspection snapshot that preserves a mutation view's overlay revision without copying its source.
  Allow scene placement callers to observe a flat mesh just before an in-place move or rotation.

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

### Patch Changes

- [#10860](https://github.com/LTplus-AG/ifc-lite/pull/10860) [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192) Thanks [@louistrue](https://github.com/louistrue)! - A `DELETE_PROPERTY` mutation records the deleted row's `valueType` and `dataType`, so undoing the delete restores the property with its type, not as text, in the viewer and in the MCP server's undo. In a collab room, undo and redo now reach peers in the cases they missed: an edit to an unset attribute (inspector, reviewed changes, `bim.mutate.setAttribute`) and a move. Redoing an edit that cleared an attribute clears it again instead of writing the text `null`.

- [#11106](https://github.com/LTplus-AG/ifc-lite/pull/11106) [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1) Thanks [@louistrue](https://github.com/louistrue)! - Record unset positional IFC attributes as STEP null values when edited through the viewer or CLI SDK, so the clear survives mutation history serialization and replay.

## 4.0.0

### Major Changes

- [#9461](https://github.com/LTplus-AG/ifc-lite/pull/9461) [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c) Thanks [@louistrue](https://github.com/louistrue)! - Typed STEP attribute markers also accept positive integer arrays for `IfcLineIndex` and `IfcArcIndex`, preserving IFC4 indexed-polycurve segments when copying a file element with its own shape. Invalid segment aggregates refuse export.
  
  Breaking type change: code reading `value.typed.value` must now narrow arrays before treating the payload as a scalar. For scalar-only consumers, use `!Array.isArray(value.typed.value)` before reading it as `string | number | boolean`.

### Minor Changes

- [#9216](https://github.com/LTplus-AG/ifc-lite/pull/9216) [`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7) Thanks [@louistrue](https://github.com/louistrue)! - Walls, slabs, roofs, columns and beams authored in the Model workspace now carry base quantities ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). `deriveAuthoredBaseQuantities` reads `Qto_WallBaseQuantities`, `Qto_SlabBaseQuantities`, `Qto_RoofBaseQuantities`, `Qto_ColumnBaseQuantities` and `Qto_BeamBaseQuantities` off an overlay-created element's live geometry, so they follow every resize, split, door cut and undo with nothing to refresh, and net values subtract openings. Installed as the mutation view's quantity base, they reach the Properties and Measure panels and the STEP export alike. A derived set's GlobalId, and its relationship's, are named from the element, so exporting the same model twice writes the same file. A loaded file's elements are unchanged. `QuantityExtractor` now also receives the asking view and the entity id before aliasing.

- [#9411](https://github.com/LTplus-AG/ifc-lite/pull/9411) [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4) Thanks [@louistrue](https://github.com/louistrue)! - Publish synchronous authoring transactions and compound undo from touched overlay entries instead of copying the entire session. Index authored references for copy source resolution, add entity-scoped effective changes, and reuse schema name snapshots in relationship reads.

- [#10127](https://github.com/LTplus-AG/ifc-lite/pull/10127) [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167) Thanks [@louistrue](https://github.com/louistrue)! - Read raw authored property sets and current members through the session view, including type-owned sets and atomic drafts. Preserve empty type names and replace raw sets when high-level property edits are exported.

- [#9547](https://github.com/LTplus-AG/ifc-lite/pull/9547) [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31) Thanks [@louistrue](https://github.com/louistrue)! - Persist and restore versioned overlay snapshots with source-content identity checks, logical row coordinates, optional host undo stacks, and atomic replacement. Created entities, skip-history edits, forgotten creation rows and the allocator survive persistence; derived indices are rebuilt. Caller-supplied full-source hashes prevent applying IDs to a different source. Existing journal-only export/import remains available.

- [#10132](https://github.com/LTplus-AG/ifc-lite/pull/10132) [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish hosted type operations with matching labels, refuse incomplete low-level copy associations before writing, and follow independently indexed nested ancestors. Preserve beam top-face defaults, expose the attached element kind in storey notices, and diagnose invalid raw opening dimensions without fabricating quantities.
  
  Validate parsed type membership against the source before extending a relationship, and expose bounded source spans for builder integrity checks.

- [#9556](https://github.com/LTplus-AG/ifc-lite/pull/9556) [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8) Thanks [@louistrue](https://github.com/louistrue)! - Keep per-operation authoring cost independent of session size. Read-only borrows (`readNewEntity`, `readNewEntities`, `readNewEntitiesOfType`, `getNewEntitiesReferencing`) now return frozen copies, so a write through one throws instead of silently bypassing the reference index. Inside a transaction they read unmodified rows without copying them into the draft. New `hasNewEntity` and `getNewEntityCount` answer without reading payloads. The express-id watermark is computed once per store. The effective entity index reads created rows on demand. Re-mesh context roots find created relationships through the reference index. Copy batches resolve each source's storey once. Effective metadata reads borrow rows and use one schema-name snapshot per overlay revision.

- [#10139](https://github.com/LTplus-AG/ifc-lite/pull/10139) [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f) Thanks [@louistrue](https://github.com/louistrue)! - Server properties arriving after geometry now extend the model's published ID range in place, so non-meshed entities above the mesh maximum resolve correctly. Offsets never move and the exported `ModelRange` shape is unchanged. A later reservation clamps source growth to the model's overlay headroom: IDs beyond that bound remain unresolvable, are reported, and block authoring. Properties loading and initial failure also block authoring.
  
  `MutablePropertyView.getCreatedExpressIdBounds()` counts only overlay-created IDs: live, created-then-deleted and stashed/undoable creations. Source deletions and source-only allocator floors never block hydration. Pass `.lowest` (across all creations) as the third argument to `FederationRegistry.extendModel`. A higher creation cannot hide a lower collision. The registry refuses source growth across creation claims, partly published ranges and published overlay ownership. If retained creations are above the new source maximum, it publishes any preceding gap as reserved-unused ownership in the same notification as source growth. For source max 990 and retained IDs 1001..1005, ownership grows through 1000; creations remain unpublished until requested, then publish contiguously. The ownership bound includes the gap, whose IDs cannot be allocated again. Local registration and progressive LandXML finalization reserve retained gaps consistently. Retained creations that overlap the loaded source are discarded with a warning on reload and first server hydration. Re-hydration refuses overlap before ownership changes. Reserved gaps permit repeated refreshes. If the retained IDs cannot fit in overlay headroom or the safe global ID limit, properties still load with clamped ownership as needed; creations remain unpublishable and editing stays blocked.
  
  A refresh failure before ownership changes keeps existing properties and edits, including network/decode failures and registry refusals. Errors after ownership may have changed fail the run and block editing; success waits for deferred capacity refreshers. Run-slot explicitly fails the activity row while atomically restoring the previous settled record; a superseded running record becomes idle without forging success. Failure without an existing store still fails the properties run. The tray reports the failure detail.
  
  Allocation permissions use the allocator's actual next ID and batch size, allowing earlier unpublished creations without locking editing. Registry publication and preview own validation: oversized contiguous batches throw `OverlayIdSpaceExhaustedError` (`id-space-exhausted`), with contiguity errors first. All reservations cap allocations at overlay headroom and the global safe ID limit. Allocating viewer views, including cold planners, respect source and permanent publication floors; clearing a published overlay never reuses its IDs. Full model clear drops unchanged views and cached editors in one partial state commit, retaining pending edits for reload under the same model ID.
  
  Hydration commits source data, ownership bounds and capacity together, including superseded settlement. Deferred allocator notifications observe complete creation, restoration (including stashed edits and indexes) and transaction rollback; allocator ticks refresh only their model and reentrant capacity changes drain to stability. Read-only facades do not configure allocators. `highestExistingExpressId(store)` reads compact maxima and deferred IDs without scanning compact keys or redundant compact entity columns, while map/indexless stores retain table-only ID coverage.

- [#9284](https://github.com/LTplus-AG/ifc-lite/pull/9284) [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f) Thanks [@louistrue](https://github.com/louistrue)! - New opt-in viewer setting, "Update quantities of edited elements" ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). It is off by default and saved in the browser. You can turn it on in Settings → General or on the Quantities tab. When it is on, changing the shape of a loaded wall, slab, roof, column or beam recomputes that element's base quantity set from its new geometry. The same derivation that authored elements use does the work. The Properties and Measure panels show the new values, the STEP export writes them, and the refreshed set is labelled "Updated from geometry". When it is off, loaded files read and export as before.
  
  A refresh only replaces a `Qto_*BaseQuantities` (or IFC2X3 `BaseQuantities`) set the file already has. It never adds one. If you edit or delete a quantity yourself, your edit still wins, and undo takes back the refresh along with the edit.
  
  New API:
  - `@ifc-lite/create` exports `withRefreshedBaseQuantities`, `refreshedBaseQuantitySet`, `refreshedBaseQuantitySets` and `hasRefreshableBaseQuantities`.
  - `@ifc-lite/mutations` adds `MutablePropertyView.setQuantityBaseRevisions` / `getQuantityBaseRevisions` and the `QuantityBaseRevision` type. A view's quantity base uses them to name the sets it reads differently from the file.
  - `@ifc-lite/export` writes the named sets the same way it writes an edited set.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - The per-schema attribute-name index reads the schema tables through their getters, so in a bundle loading `@ifc-lite/mutations` decodes no table (In a bundle; an unbundled Node import still evaluates the exported table constants when their modules load.) Same contents.

- [#10414](https://github.com/LTplus-AG/ifc-lite/pull/10414) [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit literal STEP strings, including dollar and asterisk labels, when copying structural thickness aspects. Existing omitted and derived marker inputs keep their meanings.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b)]:
  - @ifc-lite/data@7.0.0

## 3.2.0

### Minor Changes

- [#7212](https://github.com/LTplus-AG/ifc-lite/pull/7212) [`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908) Thanks [@louistrue](https://github.com/louistrue)! - Expose `MutablePropertyView.getQuantityMutation` for current quantity overrides, including explicit unit removal. This read is independent of append-only mutation history and lets downstream unit readers retain source inheritance without restoring a unit that was explicitly removed.

- [#7189](https://github.com/LTplus-AG/ifc-lite/pull/7189) [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a) Thanks [@louistrue](https://github.com/louistrue)! - Bind authored entity creation provenance to the current NewEntity record. Native creation uses the same token as its CREATE_ENTITY mutation; original record clones and undo preserve it, while tokenless replacement/recovery cannot borrow stale history as proof of identity.

- [#6760](https://github.com/LTplus-AG/ifc-lite/pull/6760) [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc) Thanks [@louistrue](https://github.com/louistrue)! - Expose a journal count and a suffix read so append-only authoring records only the current call's mutations. Existing full-journal reads retain their behavior.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose a monotonic live-overlay invalidation token and use it for native Room preparation and geometry caching. History-free canonical edits and Undo/Redo now invalidate stale native preparation and cached geometry without changing the recorded Undo history.

- [#6758](https://github.com/LTplus-AG/ifc-lite/pull/6758) [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0) Thanks [@louistrue](https://github.com/louistrue)! - Record native Room layout edits in ordinary session history even when no IFC rooms exist. Session markers never fabricate IFC attribute changes or collaboration operations, and layout Undo/Redo revisits the exact retained native plate.

- [#7378](https://github.com/LTplus-AG/ifc-lite/pull/7378) [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af) Thanks [@louistrue](https://github.com/louistrue)! - Export default-history type-owned quantity edits through HasPropertySets instead of an invalid IfcRelDefinesByProperties type target. Reuse canonical source type quantity extraction and preserve raw untouched physical quantities, explicit native units, Formula, set metadata, unrelated definitions and shared owners with copy-on-write. Expose extractTypeEntityOwnQuantities for callers reading a type object directly; source-only reads retain their existing semantics.
  
  Preserve native quantity definition GlobalIds through canonical instance claiming. Add an opt-in empty-instance projection for native exporters so deleting a last numeric member removes only that definition ownership; ordinary quantity reads retain their default omission behavior.
  
  The current native type-quantity reader includes the resolved explicit IFC unit category so type-owned exports refuse dimension changes that would retain an incompatible unit. Source-only output remains unchanged.
  
  Project supported history-nominated type quantity journal values through the canonical current reader before native export. Retain GUID-based instance claiming and native unit metadata, resolve supported length replacement labels through shared unit resolvers, and preserve explicit unit removal. Standalone skipped-history export nomination and source-only reads remain unchanged.
  
  Share source-project assigned length-unit eligibility and label normalization
  between current Type quantity reading and STEP export. Preserve existing
  GUID-owned quantity-set order when projecting tracked edits.
  
  Generated quantity sets now reach the export target schema through one
  conversion site, so an IFC4 model exported as IFC2X3 writes four-slot
  occurrence and Type-owned quantities without the IFC4 Formula attribute.

- [#6760](https://github.com/LTplus-AG/ifc-lite/pull/6760) [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc) Thanks [@louistrue](https://github.com/louistrue)! - Retain previous quantity class and unit metadata in edit history, and distinguish explicit unit removal from inherited source units. Preserve quantity classes through viewer Undo and Redo, including native Room cuts, while keeping value-only replay compatible with older histories. Generated length quantity export uses the existing length-unit resolver; other quantity classes inherit project units instead of receiving a reference with the wrong dimension.

### Patch Changes

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Apply the additive SI offset of an `IfcConversionBasedUnitWithOffset` (°F) wherever a resolved unit's scale is used: `scaleMeasureValue` / `scaledPropertyValue` (model diff) now gives 293.15 K for 68 °F instead of 37.78, and the viewer's display-unit conversion, chart field columns and table-cell write-back keep the unit's offset. `Property` gains an optional `unitSiOffset`, which the mutation overlay carries through. Rules, whose SI conversion is a factor only, report no SI factor for such a value instead of a wrong one.
- Updated dependencies [[`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321)]:
  - @ifc-lite/data@6.2.0

## 3.1.0

### Minor Changes

- [#6541](https://github.com/LTplus-AG/ifc-lite/pull/6541) [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical atomic wall joins through SDK, sandbox and MCP. Protect hosted cuts at joined end faces and use shared compound recording to restore complete earlier overlay graphs in one undo.
  
  The SDK backend contract now requires `StoreBackendMethods.joinWalls`. Third-party backends must implement this method when upgrading.
  
  `joinWallsInStore` now refuses unreadable hosted opening geometry and cuts that would extend beyond either joined end face. These calls previously succeeded, so callers must handle the expanded runtime error contract when upgrading `@ifc-lite/create`.

- [#6539](https://github.com/LTplus-AG/ifc-lite/pull/6539) [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b) Thanks [@louistrue](https://github.com/louistrue)! - Expose the current named, positional and type override entity IDs for effective ownership checks. Hosted GlobalId validation indexes immutable source IfcRoot ownership once and checks live overrides and creations without decoding unrelated geometry on each placement.

## 3.0.0

### Major Changes

- [#6180](https://github.com/LTplus-AG/ifc-lite/pull/6180) [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4) Thanks [@louistrue](https://github.com/louistrue)! - Remove `BulkQueryEngine` property predicates and their legacy typed-operator adapters. Use `@ifc-lite/rules` `FilterGroup[]` with `evaluateFilterGroupsFederated` to obtain model-scoped Express IDs, then pass those IDs in `BulkQueryEngine` `select.expressIds`. The Bulk engine constructor no longer accepts a PropertyTable fourth argument; shift later arguments left. The viewer Bulk editor now uses the Rules filter builder and evaluator.

### Minor Changes

- [#6003](https://github.com/LTplus-AG/ifc-lite/pull/6003) [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c) Thanks [@louistrue](https://github.com/louistrue)! - Bulk "Set Attribute" now writes the attribute ([#5867](https://github.com/LTplus-AG/ifc-lite/issues/5867)).
  
  `BulkQueryEngine`'s `SET_ATTRIBUTE` action used to be skipped for every entity, so a run reported success with nothing changed. It now writes through `MutablePropertyView.setAttribute`, the same path the Properties panel uses, and records the overlay value it replaces so the run undoes cleanly.
  
  `SET_ATTRIBUTE.attribute` takes the exact EXPRESS attribute name, one of the new `BULK_WRITABLE_ATTRIBUTES` export (`Name`, `Description`, `ObjectType`, `Tag`). The old lower-case spellings (`name`, `description`, `objectType`) never wrote anything and are now refused. An entity whose effective class (a retype wins) does not declare the attribute, for example `ObjectType` on a type object or `Tag` on a storey, fails the run with a per-entity error instead of being skipped silently. `BulkQueryEngine` takes the model's `schemaVersion` as a new optional last constructor argument so that check follows the file's own schema; without it, every bundled schema must declare the attribute. An unwritable attribute name is refused once for the whole run. The Bulk editor offers the same list, `Tag` included, and passes the model's schema.

- [#5997](https://github.com/LTplus-AG/ifc-lite/pull/5997) [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291) Thanks [@louistrue](https://github.com/louistrue)! - Ctrl+Z reaches Bulk edits and CSV imports on any loaded model ([#5958](https://github.com/LTplus-AG/ifc-lite/issues/5958)).
  
  - The Bulk editor and the CSV importer default to the active model, and a run on another loaded model makes that model active. Undo replays the active model's history, so a run recorded on a different model used to be unreachable from Ctrl+Z and the ribbon Undo (it is reachable again whenever its model is active).
  - A run is recorded chunk by chunk under one batch id, so it is one undo step unless another edit lands while it yields; that edit then keeps its place in history between the run's parts (one Ctrl+Z each). Previously the run was recorded only at the end, on top of that edit, and undoing the run overwrote it.
  - A Bulk run cancelled during its last yield no longer reports "Cancelled after N of N".
  
  `CsvConnector` (`@ifc-lite/mutations`) no longer loses track of writes when an import throws partway. `import()` and `importAsync()` report every mutation that reached the view in `stats.mutations` and `mutationsCreated`, including the ones applied before a transform or `setProperty` threw, so a host can still undo them. `importAsync()` takes a new `onApplied` option, called after each apply batch with the mutations it wrote (the failing batch's applied part included), so a host can record undo history as the import goes.

- [#6005](https://github.com/LTplus-AG/ifc-lite/pull/6005) [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3) Thanks [@louistrue](https://github.com/louistrue)! - Undo and redo now work for creating or deleting a whole property set, and for whole quantity-set creation and quantity or quantity-set deletion ([#5965](https://github.com/LTplus-AG/ifc-lite/issues/5965)). Each whole-set mutation records its set's overlay rows before and after the edit on the new `Mutation.setOverlay` field (typed `SetOverlaySnapshot`), and `MutablePropertyView.restoreSetOverlay` puts either side back exactly. Previously the viewer moved these entries between the undo and redo stacks without touching the view, so an undone set still reached the panel and "Export changes", and an undone deletion stayed deleted.

### Patch Changes

- [#6422](https://github.com/LTplus-AG/ifc-lite/pull/6422) [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19) Thanks [@louistrue](https://github.com/louistrue)! - Spatial bulk selections now use live membership when supplied and reject stale or missing hierarchy data instead of applying an unscoped edit. Part of [#5236](https://github.com/LTplus-AG/ifc-lite/issues/5236) and [#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249).
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/regex-guard@0.3.0

## 2.8.0

### Minor Changes

- [#5912](https://github.com/LTplus-AG/ifc-lite/pull/5912) [`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9) Thanks [@louistrue](https://github.com/louistrue)! - Bulk edits and CSV imports are now one undo step each ([#5861](https://github.com/LTplus-AG/ifc-lite/issues/5861)).
  
  The Bulk property editor and the CSV importer write straight to the model's property overlay, so neither run reached the undo history: Ctrl+Z did nothing, the model was not flagged as having unsaved changes, and cancelling a Bulk run left the chunks it had already applied in place with no way back. Both now record their run as a single undo step (one Ctrl+Z reverts the run, one Ctrl+Y re-applies it) and mark the model as changed. A cancelled Bulk run says how far it got, and undo reverts what it applied.
  
  Undo and redo of a batch no longer recurse once per change and commit the stacks in one update, so a 10,000-element batch undoes in milliseconds instead of overflowing the call stack.
  
  `ImportStats` (`@ifc-lite/mutations`) gains `mutations`, the list of mutations the import applied, so a host with an undo history can record them.

## 2.7.1

### Patch Changes

- [#5545](https://github.com/LTplus-AG/ifc-lite/pull/5545) [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9) Thanks [@louistrue](https://github.com/louistrue)! - **Behaviour change:** element rules now read list, enumerated and table property values member by member, in search, applicability and validation, and so in everything built on the same filter evaluator (appearance query scopes, clash set filters, chart filters). The `unit` requirement's reported value lists each member with its unit. In validation, `eq` and `ne` choose number or text comparison per member, so one text cell in a table no longer forces every number cell to a text comparison. A positive operator passes when ANY member matches. A negated operator (`ne`, `notContains`, `notMatches`) passes only when NO member has the value.
  
  Before, these rules compared the joined display string, so results change for existing list-valued properties. Against the list `Colors = (Red, Blue)`:
  - `Colors = Blue` used to fail and now passes.
  - `Colors = "Red, Blue"` used to pass and now fails.
  - `Colors != Red` used to pass and now fails.
  
  Each bound of a range is checked against the members on its own, so on a table `>= 15 AND <= 5` passes when some cell is ≥ 15 and another is ≤ 5. In search, negated operators also stop passing on a single non-matching property set when a regex set name matches several sets. That is the NONE rule validation already applied.
  
  The set checks (`unique`, `aggregate`, `compare`) still read each property as one whole value (a list's joined text, a table's `Table (N rows)` summary), so their results do not change.
  
  Bounded values and complex properties keep their display value. Lens colouring, the CLI's `--where` and bulk-edit queries are not rules and keep their own matching. Models whose properties come from a server-parsed property table carry no structure marker, so they keep the joined value.
  
  `@ifc-lite/parser` marks each extracted property with a `structure` (`enumerated`, `bounded`, `list`, `table`, `reference`, `complex`) when it is not a single value, and exports the `ExtractedProperty` type. `@ifc-lite/data`'s `Property` declares the same field, and `MutablePropertyView` keeps it on base properties. The filter value suggestions offer list members. `propertyCandidates` and `readSubjectWhole` are exported.
- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0

## 2.7.0

### Minor Changes

- [#5255](https://github.com/LTplus-AG/ifc-lite/pull/5255) [`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88) Thanks [@louistrue](https://github.com/louistrue)! - Enumerate live IFC entities through one mutation-aware boundary in headless queries.

- [#5464](https://github.com/LTplus-AG/ifc-lite/pull/5464) [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5) Thanks [@louistrue](https://github.com/louistrue)! - Adding many elements into a model no longer slows down quadratically ([#5413](https://github.com/LTplus-AG/ifc-lite/issues/5413)). Every `bim.store.add*` call, Flow `Add element` lane and UI add looked up the owner history and representation contexts by walking every entity created so far, so adding 2,000 columns took about 12 s. The effective-entity enumeration now reads a single-class query from a per-class index of created entities, and checks created-entity membership in O(1). The same 2,000 columns now take about 0.4 s, and 4,000 about the same. `MutablePropertyView` gains `getNewEntitiesOfType(type)`, and `EffectiveEntityOverlay` gains two optional members, `getNewEntity` and `getNewEntitiesOfType`. A plain-data overlay without them keeps the previous full scan.

- [#5517](https://github.com/LTplus-AG/ifc-lite/pull/5517) [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1) Thanks [@louistrue](https://github.com/louistrue)! - `parseValue` and `CsvConnector` now accept a Real, Integer, Boolean or Logical cell only when the whole cell is a value of that type ([#5427](https://github.com/LTplus-AG/ifc-lite/issues/5427)). Values that were silently coerced before are now reported per cell and left unwritten: `12,5` or `60abc` in a Real column (previously written as 12 and 60), `2.7` in an Integer column (previously 2), and any word other than true/false/yes/no/1/0 in a Boolean or Logical column, such as `ja` or `UNKNOWN` (previously `false`). A property match on such a cell no longer selects entities either. `generateMutations` reports each skipped cell through its `warnings` array. Surrounding whitespace and exponent notation (`1.2E-05`) are still accepted; a decimal comma is refused rather than guessed. The flow table nodes already applied this check and now share the same function, so their behaviour is unchanged.

- [#5316](https://github.com/LTplus-AG/ifc-lite/pull/5316) [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9) Thanks [@louistrue](https://github.com/louistrue)! - Allow `resolveSpatialAnchor` to read the effective entity set through an optional mutation view. In-store authoring can now target a created storey or placement and will not reuse deleted or retyped-away owner history, contexts, storeys or placements ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). CLI and viewer authoring pass their live views.
  
  `StoreEditor.getMutationView()` gives in-store helpers the same effective read context; generated spaces now resolve their anchor through it.

- [#5377](https://github.com/LTplus-AG/ifc-lite/pull/5377) [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df) Thanks [@louistrue](https://github.com/louistrue)! - Export `buildMatchContext`/`matchRowAgainstContext` (from `csv-match.ts`) and `parseValue`/`PARSE_INVALID` (from `csv-parse-value.ts`) so `@ifc-lite/flow-nodes`' `table.joinByKey` (issue [#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phase 3.2) can reuse the existing tag/property row-matching index and typed-cell parsing instead of re-implementing them.

- [#5303](https://github.com/LTplus-AG/ifc-lite/pull/5303) [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1) Thanks [@louistrue](https://github.com/louistrue)! - Fix `StoreEditor.removeEntity()` returning `false` and deleting nothing for a property or quantity atom the parser deferred out of `entityIndex.byId` (`deferPropertyAtomIndex: true`, the canonical example in the parsing guide), even though `StoreEditor.hasEntity()` reported that entity present. Callers that ignore the returned boolean silently kept the entity. The source-index membership test is now one shared predicate, `storeHasSourceEntity(store, expressId)` (new export), used by `StoreEditor`'s `addEntity`, `removeEntity` and `hasEntity` and by the CLI and MCP headless backends, so these checks can no longer disagree about whether an entity exists.

- [#5282](https://github.com/LTplus-AG/ifc-lite/pull/5282) [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7) Thanks [@louistrue](https://github.com/louistrue)! - Allow the effective-entity iterator to enumerate a caller's source table domain, and make federated search filters include live deletions, creations, and class changes without scanning unrelated STEP records.

### Patch Changes

- [#5378](https://github.com/LTplus-AG/ifc-lite/pull/5378) [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e) Thanks [@louistrue](https://github.com/louistrue)! - `BulkQueryEngine` now selects from the session's effective model ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). An entity created this session is a bulk-edit candidate, matched by class and by its authored GlobalId and Name. A retyped entity is selected by its new class, not its parsed one. A queued Name edit is what `namePattern` matches. Deleted entities stay excluded ([#5196](https://github.com/LTplus-AG/ifc-lite/issues/5196)).

- [#5276](https://github.com/LTplus-AG/ifc-lite/pull/5276) [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f) Thanks [@louistrue](https://github.com/louistrue)! - Add `iterateEffectiveEntities`, the single effective-entity enumeration for a live model session ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). Given a store's entity index and its mutation overlay, it yields every source entity except tombstoned ones and every overlay-created entity, with its effective class (retypes applied) and an `overlayCreated` flag. The overlay can be a `MutablePropertyView` or any object with the same `isDeleted`/`getNewEntities`/`getTypeMutations` shape, such as a worker snapshot. It lives in `@ifc-lite/data` so that packages which do not depend on `@ifc-lite/mutations`, such as IDS, can use it. `@ifc-lite/mutations`' `iterateEffectiveEntityIds` now delegates to it, with the same signature and results.

- [#5239](https://github.com/LTplus-AG/ifc-lite/pull/5239) [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `BulkQueryEngine.select()` (both the entity-type fast path and the no-filter `getAllEntityIds()` path) selecting, counting, and mutating entities that were already deleted in the mutation view. The deleted entities' writes previously survived `restoreFromTombstone` (undo of the delete).

- [#5302](https://github.com/LTplus-AG/ifc-lite/pull/5302) [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9) Thanks [@louistrue](https://github.com/louistrue)! - CSV import (`CsvConnector`) now matches rows against the session's effective model ([#5198](https://github.com/LTplus-AG/ifc-lite/issues/5198)). Previously every match strategy (GlobalId, Express ID, Name, Tag and `property`) enumerated the base entity table. So an entity deleted this session was still matched, counted and written to, and those writes survived undo of the delete. An entity created this session could never be matched. Candidates now come from the shared effective-entity accessor: tombstoned entities are excluded, and overlay-created entities are included. A created entity matches by its authored GlobalId, Name and Tag (a queued attribute edit wins) and by its overlay property sets.

- [#5448](https://github.com/LTplus-AG/ifc-lite/pull/5448) [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d) Thanks [@louistrue](https://github.com/louistrue)! - Allow explicit base providers for live property views
- Updated dependencies [[`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412)]:
  - @ifc-lite/data@5.1.0

## 2.6.0

### Minor Changes

- [#5230](https://github.com/LTplus-AG/ifc-lite/pull/5230) [`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621) Thanks [@louistrue](https://github.com/louistrue)! - `CsvConnector` matches on `tag`, and `property` is implemented ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167)).
  
  The `property` strategy was previously declared but warned "not yet implemented" and matched nothing. It now resolves through the mutation overlay and considers every property set sharing a name, so an entity carrying both a type and an occurrence pset of the same name matches on either. A new `tag` strategy joins on the element `Tag`.
  
  Matching builds one index per call instead of scanning every entity per row, and reports ambiguous matches, empty match cells, and a match column missing from the CSV header.

## 2.5.0

### Minor Changes

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.

- [#5015](https://github.com/LTplus-AG/ifc-lite/pull/5015) [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7) Thanks [@louistrue](https://github.com/louistrue)! - `StoreEditor` seeds its overlay express-id allocator from the store's entity table as well as `entityIndex.byId`, so IFCX-origin and reconstructed collab-room stores (whose byte index is empty) no longer hand a new overlay entity an id the base model already owns ([#5008](https://github.com/LTplus-AG/ifc-lite/issues/5008)). `MutationStoreShape` gains the optional `entities.expressId` member that carries those ids.

- [#4984](https://github.com/LTplus-AG/ifc-lite/pull/4984) [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077) Thanks [@louistrue](https://github.com/louistrue)! - Expose `MutablePropertyView.isPropertySetDeleted` for consumers that merge immutable property sets with mutable overlays.

### Patch Changes

- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0

## 2.4.0

### Minor Changes

- [#4889](https://github.com/LTplus-AG/ifc-lite/pull/4889) [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940) Thanks [@louistrue](https://github.com/louistrue)! - Let element charts bind to an exact IFC attribute or property, persist the field interpretation, normalize scalar values for aggregation, and report missing sum contributions. Resolve named attributes across every bundled IFC schema so IFC2X3-only and IFC4X3-only classes participate too (`EntityNode.allAttributes()` now consults the store's own schema version). On-demand property extraction reports a property's explicit `Unit` as `unit` plus `unitSiScale`; an unresolvable unit reference is reported as `#<id>` with no scale instead of being dropped.

### Patch Changes

- Updated dependencies [[`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/data@4.5.0

## 2.3.0

### Minor Changes

- [#4608](https://github.com/LTplus-AG/ifc-lite/pull/4608) [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c) Thanks [@louistrue](https://github.com/louistrue)! - Add portable STEP archive metadata to collaboration slots and a bounded IFCZIP resource extractor so shared annotations retain referenced appearance resources safely. Property overlays can now delete one quantity while retaining its quantity set.

## 2.2.0

### Minor Changes

- [#4267](https://github.com/LTplus-AG/ifc-lite/pull/4267) [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639) Thanks [@louistrue](https://github.com/louistrue)! - Add synchronous atomic overlay transactions with guarded publication and rollback, plus live entity lookup on StoreEditor.

- [#4334](https://github.com/LTplus-AG/ifc-lite/pull/4334) [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2) Thanks [@louistrue](https://github.com/louistrue)! - Add cooperative preparation of owned entity-operation batches with cancellable bounded copying, detached effects, exact input/SDK validation and atomic publication/rollback. Existing synchronous transaction APIs are unchanged.

### Patch Changes

- [#4335](https://github.com/LTplus-AG/ifc-lite/pull/4335) [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Guard every place a caller-supplied regex pattern is compiled and run against untrusted input, closing a ReDoS (catastrophic-backtracking) hole: an IDS document's `xs:pattern` facet (four sites — the constraint matcher, the entity-type resolver, and two schema-audit sites in `@ifc-lite/ids`) and the viewer's bulk-edit "Name Pattern (Regex)" field (`@ifc-lite/mutations`'s `BulkQueryEngine.select`).
  
  New `@ifc-lite/regex-guard` package: a single shared guard (`assertGuardedRegexPattern`, `compileGuardedRegex`, `hasCatastrophicBacktrackingShape`) rejects a pattern over 256 characters or shaped like a known catastrophic-backtracking construct (`(a+)+`, `(.*)*`, …) before it is ever compiled. `@ifc-lite/extensions`'s bundle-test runner, which already had its own copy of this exact check, now imports the shared implementation instead of carrying a second one.
  
  A rejected pattern surfaces as a visible failure, not a silent non-match: an IDS specification whose pattern is rejected reports `status: 'fail'` with an `error` message (new optional field on `IDSSpecificationResult`) instead of reading as passing or not-applicable; the schema audit reports a new `E_REGEX_UNSAFE` issue; `BulkQueryEngine.select` and the entity-type resolver throw `UnsafeRegexPatternError`.
  
  This is a heuristic, not a complete defence — see the package's doc comment for what it does not catch.

- [#4340](https://github.com/LTplus-AG/ifc-lite/pull/4340) [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3) Thanks [@louistrue](https://github.com/louistrue)! - Keep construction projection scoped to the same floor after repositioning a model. Remove unused declarations left after the atomic-overlay and batch-upload refactors, and clarify the renderer contract for rebuilding surviving instance bounds during a flat-geometry reset.

- [#4324](https://github.com/LTplus-AG/ifc-lite/pull/4324) [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b) Thanks [@louistrue](https://github.com/louistrue)! - Compare prepared transaction checkpoints directly against current overlay values, avoiding a comparison-only deep copy while retaining detached snapshots, publications and rollback guards.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/regex-guard@0.2.0

## 2.1.0

### Minor Changes

- [#3943](https://github.com/LTplus-AG/ifc-lite/pull/3943) [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `createDataAccessor` (`@ifc-lite/ids/bridge`) now accepts an optional
  `propertyOverlay` resolver: `(expressId) => PropertyOverride[] | undefined`.
  When provided, `getPropertyValue` and `getPropertySets` apply the returned
  overrides (set/delete) on top of the store's own property projection before
  returning results; every other accessor method is unaffected, and omitting
  the parameter reproduces the exact previous behaviour.
  
  This lets a caller with in-memory property edits that have not yet been
  exported (e.g. the viewer applying an IDS-driven correction through its
  mutation overlay) re-run IDS validation and see those edits reflected,
  instead of only ever validating the last parsed/exported bytes.
  
  No breaking change: the new parameter is optional and every existing call
  site is unaffected.
  
  Fixes a defect in the viewer's overlay resolver (not part of this package,
  but depends on the API below): after an undo, IDS re-validation kept
  reporting a corrected property as still overridden, because the resolver
  read `MutablePropertyView.getMutationsForEntity()` — the append-only
  `mutationHistory`, which undo does not pop (it re-applies the inverse
  mutation with `skipHistory=true`). `MutablePropertyView` gains
  `getPropertyMutation(entityId, psetName, propName)`, returning the live
  overlay's current `PropertyMutation` for that key (or `undefined` when the
  key carries no override right now) — the same live-overlay source
  `hasChanges()` / `getModifiedEntityCount()` already use instead of history,
  now exposed so a caller projecting the overlay onto an external base can
  tell "no override", "override is a DELETE", and "override is a SET to
  null" apart.
  
  Also fixes a unit-frame mismatch in `resolveEffectivePropertySets`: a
  `PropertyOverride.value` is written in the model's raw storage frame
  (mirroring `MutablePropertyView.setProperty`), but every other property in
  the same pset had already been scaled to base SI by
  `projectProperty`/`applyUnitConversion`. Under a non-1.0 project length
  scale (e.g. a millimetre-authored project), a corrected value read back in
  the wrong frame — 1000x too large or too small — so an IDS re-check
  compared it against a base-SI literal as if it were already base-SI.
  Both directions now go through the same `resolveEntityMeasureScales` the
  base projection already uses: `resolveEffectivePropertySets` forward-scales
  an override's raw value into base SI before splicing it in, and
  `IDSCorrectionDialog.tsx` inverse-scales the user's base-SI input into the
  model's raw frame before writing. This covers a correction to a property
  that already exists in the pset (keyed off the existing entry's own
  `dataType`) AND one that creates a brand-new property (a PROPERTY_MISSING
  requirement): `PropertyOverride` gains an optional `dataType`, threaded
  from the dialog's own write-time dataType resolution through
  `MutablePropertyView.setProperty`'s new optional `dataType` parameter (also
  stored on `PropertyMutation`) so the "no existing entry" branch has
  something to scale by too, instead of splicing the raw value in unscaled.
  Non-measure dataTypes (labels, booleans, identifiers) pass through
  unscaled in both directions and for both cases.
  
  Also fixes a case-sensitivity mismatch in `resolveEffectivePropertySets`
  (the overlay merge behind `createDataAccessor`'s `propertyOverlay`
  parameter above): `getPropertyValue`/`getPropertySets` already match
  pset/property names case-insensitively (to tolerate real-world IFC files
  whose Pset/property names don't match the canonical casing), but the
  overlay merge matched exact-case only. When an override's target name
  differed only in case from the entity's actual (non-conformant) base
  property name, the merge appended the override as a SEPARATE,
  differently-cased property instead of replacing the existing one — and
  the case-insensitive read then returned the untouched base entry first,
  since it comes earlier in iteration order. A correction could read back
  as applied (its own write-then-verify check reads the exact key it just
  wrote) yet stay permanently invisible to a re-run of IDS validation
  through this same accessor. The merge now matches case-insensitively too,
  consistent with the read path it feeds.

## 2.0.0

### Major Changes

- [#3456](https://github.com/LTplus-AG/ifc-lite/pull/3456) [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `CsvConnector.generateMutations` silently wrote `0` for a Real/Integer property whenever the source CSV cell wasn't a number at all (`"N/A"`, `"TBD"`, a blank cell after a bad delimiter split, ...). `parseFloat(value) || 0` and `parseInt(value, 10) || 0` both coerce `NaN` to `0`, so an unparseable cell produced a mutation indistinguishable from a genuinely-imported zero, applied to the model with no error and no warning.
  
  `parseValue` now returns a private sentinel for a Real/Integer cell that fails to parse, and `generateMutations` skips that cell instead of writing the fabricated `0` — matching how the sibling Express-ID match strategy already handles an unparseable numeric column (`isNaN` guard, warning, no phantom match). `generateMutations` also takes an optional `warnings` array to report which cells were skipped and why; `import()` and `importAsync()` now pass their own `stats.warnings` through it, so a CSV import surfaces the skip instead of hiding it.
  
  A genuinely-zero cell (`"0"`) still writes `0` as before — only cells that don't parse as a number at all are skipped.
  
  A `List` cell is handled the same way. The branch used to choose between the two accepted encodings by catching a `JSON.parse` throw, so a malformed JSON list fell through to the semicolon path and `[1,2` was imported as the one-element array `['[1,2']`, the same fabricated value the sentinel exists to prevent. The encoding is now resolved in three steps: a valid JSON *array* wins, a semicolon marks the other form, and only a cell that starts with `[`, carries no semicolon, and still will not parse is skipped and reported. Valid JSON that is not an array (`5`, `{"a":1}`) is not a list, so it takes the semicolon path and becomes a one-element list exactly as it did before. Semicolon-separated lists are unaffected, including ones whose entries are bracketed (`[EXT];[LOAD]`).

### Patch Changes

- [#3468](https://github.com/LTplus-AG/ifc-lite/pull/3468) [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix queries, filters, and CSV/JSON exports that silently dropped or omitted data when an entity carried two property (or quantity) sets with the same name -- e.g. one from the type definition and one from the occurrence, which is valid IFC.
  
  Affected symptoms, now fixed:
  - MCP and CLI entity queries with a property filter (`query_entities`, `ifc-lite query --where`) could wrongly exclude a matching entity from the results, with no indication anything was omitted, when the filtered property lived ONLY on the entity's second same-named property set. (When both sets carry it, the filter still reads the first one's value -- see the closing paragraph.)
  - CSV/JSON export with a `Pset.Property` or `Qto.Quantity` column could emit an empty cell instead of the real value, for the same reason.
  - The viewer's advanced-filter query could likewise drop a matching entity from the result count/highlight.
  - `ifc-lite query`'s `--sort`, `--group-by` and `--unique` on a `Pset.Property` path, and `ifc-lite export`'s dotted columns, read only the first same-named set and so sorted, grouped, or exported a blank where a value existed.
  - Editing a quantity whose base value lived on a second same-named quantity set recorded the wrong "old value" and the wrong create-vs-update classification, which undo relied on.
  - Deleting a property or quantity set that the entity carried twice under the same name removed only the first one's members: the panel showed the whole set gone while the exported file still carried the second one's properties.
  
  All of these now scan every same-named set, not just the first, before deciding a property or quantity is absent.
  
  Which member they then use is still first-match, and that is the remaining gap: when two same-named sets both carry the property, only the first one's value is read. Emitting one cell wants exactly that, but a filter does not -- `ifc-lite query --where Pset_WallCommon.FireRating=REI60` still drops a wall whose first `Pset_WallCommon` says `REI30` and whose second says `REI60`. That behaviour predates this change and is tracked in [#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490).

- [#3539](https://github.com/LTplus-AG/ifc-lite/pull/3539) [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MutablePropertyView.setProperty`/`deleteProperty` and `setQuantity` mutating an existing property or quantity on EVERY base property/quantity set sharing a name, instead of only the first one that carries it. An entity that carries two same-named psets or qsets (a type set and an occurrence set, say) both holding a `FireRating` property or a `Width` quantity now has edits and deletes land on the first same-named instance only, matching the first-match-wins semantics `getPropertyValue`/`PropertyTable.getProperty` already use for reads. `getForEntity`/`getQuantitiesForEntity` are the single source of truth the STEP exporter reads from, so no separate export-side fix was needed.

- [#3614](https://github.com/LTplus-AG/ifc-lite/pull/3614) [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `MutablePropertyView.exportMutations()` no longer lets a non-finite quantity value (`NaN`/`Infinity`/`-Infinity`) collapse to `0` across `importMutations()`. `JSON.stringify` maps a non-finite number to `null`, and the quantity replay path (`applyMutations`) did `Number(mutation.newValue)`, where `Number(null)` is `0` — so a serialize→deserialize round trip silently changed the value, even though applying the same mutations directly (no serialization in between) preserved it exactly. `exportMutations`/`importMutations` now wrap a non-finite `newValue`/`oldValue`/whole-set member `value` in a JSON-safe marker and restore it on import; an ordinary finite value is unaffected, and a string property value is never mistaken for the marker.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3538](https://github.com/LTplus-AG/ifc-lite/pull/3538) [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `MutablePropertyView.getForEntity` and `MutablePropertyView.getQuantitiesForEntity` no longer copy a property or quantity onto every base set that shares its `name`. Traced from the viewer's bSDD "jump to added property" highlight ([#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107)): an entity can carry two distinct `IfcPropertySet`s — or two `IfcElementQuantity`s — with the same `Name`, and `setProperty`/`setQuantity` record the mutation under a key that stops at that name, so both views replayed the one mutation once per same-named instance. Two shapes followed, and both are fixed on both paths. A property or quantity that no same-named instance carried was written into all of them — a genuine duplicate in the output the properties panel renders and the STEP exporter writes back into the file, not just a display ambiguity; it now goes to the first same-named instance and nowhere else. One that a same-named instance already carried is an edit, not an addition: it is applied in place wherever it already sits, and the phantom copy that used to be stamped onto the first instance as well is gone, so a value no longer appears on a set that never had it. `packages/mutations/test/mutable-property-view.duplicate-pset.test.ts` pins both shapes on both paths; a companion viewer test (`PropertySetCard.same-name-focus.test.tsx`) confirms the existing highlight logic then lands on exactly the mutated set. `getEffectiveChanges`'s change list is not part of this fix: for an edit to a property only the second same-named set carries, it still reports two rows.
- Updated dependencies [[`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0)]:
  - @ifc-lite/data@4.0.0

## 1.27.0

### Minor Changes

- [#3000](https://github.com/LTplus-AG/ifc-lite/pull/3000) [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added an opt-in write guard for collaborative/multi-user setups: `BulkQueryEngine` and `CsvConnector` now accept a `canEdit` callback that is checked before any write is applied, throwing a new `MutationGuardError` if it returns false. A `MutationGuard` type is exported for the callback shape. Callers that do not pass `canEdit` see no behaviour change.

### Patch Changes

- [#3032](https://github.com/LTplus-AG/ifc-lite/pull/3032) [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MutablePropertyView.setProperty()` misclassifying the first edit of an already-present-but-null base property (an unset Boolean parsed from the source IFC file, the same shape as issue [#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107)) as `CREATE_PROPERTY` instead of `UPDATE_PROPERTY`.
  
  `propExistedBefore` relied on `oldValue !== null` plus an in-session `newPsets` check, but neither test covers a property that exists in the *base* property table with a null value: `getPropertyValue()` legitimately returns null for it before any edit. `deleteProperty()` already avoids this trap with its own `propExistsInBase` lookup against the base pset's property list; `setProperty()` now checks the same thing, so the mutation is correctly classified as an update — keeping the exported mutation type consistent for any consumer that treats CREATE vs UPDATE differently (e.g. an undo that should restore the prior unset state rather than deleting the property outright).
  
  The base-pset lookup only counts a row that is still visible: a property the user has already deleted — directly, or by deleting its whole pset — is masked out of `getForEntity()`, so re-setting it stays a `CREATE_PROPERTY`. Otherwise undoing that re-set would replay `oldValue: null` and bring the deleted property back as a present-but-unset row instead of removing it.
- Updated dependencies [[`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729)]:
  - @ifc-lite/data@3.4.1

## 1.26.1

### Patch Changes

- [#2786](https://github.com/LTplus-AG/ifc-lite/pull/2786) [`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `BulkQueryEngine.select()` silently ignoring `SelectionCriteria.sites`.
  
  `sites?: number[]` was declared on `SelectionCriteria` ("Filter by site IDs")
  and `SpatialHierarchy.bySite` was populated to serve it, but `select()` had no
  branch reading `criteria.sites` — unlike its `storeys`, `buildings` and
  `spaces` siblings, which each filter candidates through their matching
  `SpatialHierarchy` map. A caller who scoped a bulk `SET_PROPERTY`,
  `DELETE_PROPERTY`, or `SET_ENTITY_TYPE` to one site got the whole model
  mutated instead, with no error.
  
  The new `sites` branch is structurally identical to `storeys` / `buildings` /
  `spaces`: same guard (`criteria.sites.length > 0 && this.spatialHierarchy`),
  same per-ID lookup through `bySite.get(id)` skipping unknown IDs, same
  intersection semantics when combined with other criteria. An empty `sites`
  array is treated as no filter, matching the existing sibling behavior.
  
  Known, separately-tracked gaps left unfixed (both already self-documented as
  incomplete, so not a silent bug like the one above): `applyAction`'s
  `SET_ATTRIBUTE` case returns `null` unconditionally ("would need to be
  implemented"), and `CsvConnector.matchRow`'s `'property'` strategy warns
  "not yet implemented" and matches nothing.
- Updated dependencies [[`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/data@3.4.0

## 1.26.0

### Minor Changes

- [#2579](https://github.com/LTplus-AG/ifc-lite/pull/2579) [`6d09c4a`](https://github.com/LTplus-AG/ifc-lite/commit/6d09c4a768a9caa1600fb6db38d0e80ec8051aee) Thanks [@louistrue](https://github.com/louistrue)! - `MutablePropertyView.deleteQuantitySet(entityId, qsetName)` - the inverse of `createQuantitySet`, and the exact mirror of the `deletePropertySet` that has always existed one level up.

  It was missing, which is why `deletedQsets` was read by `getQuantitiesForEntity`, `hasPendingChanges` and `collectSetLevelChanges` while nothing populated it outside the restore path. Without it, a writer that REPLACES an entity's quantity set can shrink it but never empty it: re-running with nothing left to write leaves the previous run's numbers standing. [#2508](https://github.com/LTplus-AG/ifc-lite/issues/2508)'s zone write-back hits that directly, where it produces a file stating cubic metres beside a property saying the volume could not be computed.

  It records its own `DELETE_QUANTITY_SET` mutation type rather than a `DELETE_QUANTITY` with no property name: both replay consumers (`applyMutations` and `change-set-to-ops`) key the member-delete case off the property name, so a whole-set removal filed under it matched nothing, resurrected the set on import and vanished from a layer publish without reaching `skipped`.

  Semantics follow `deletePropertySet`: an in-session quantity set is dropped along with the per-quantity mutations its creation recorded, and a DELETE marker is recorded only against a set that genuinely exists in the base file, so a create-then-delete in one session nets to no reported change.

  Paired with it, `MutablePropertyView.isQuantitySetDeleted(entityId, qsetName)`: `getQuantitiesForEntity` reports a deleted set and a never-existing one identically, and the STEP exporter needs the difference. It withholds a source `IfcElementQuantity` when it is writing a replacement for it, and a deletion has no replacement to be recognised by, so without this a set the session deleted was still in the exported bytes.

### Patch Changes

- Updated dependencies [[`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718)]:
  - @ifc-lite/data@3.3.0

## 1.25.0

### Minor Changes

- [#2496](https://github.com/LTplus-AG/ifc-lite/pull/2496) [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9) Thanks [@louistrue](https://github.com/louistrue)! - Two ways a re-export wrote wrong data into the file a user keeps: a regenerated property set re-declared its neighbours' types ([#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482)), and a source `IfcElementQuantity` was deleted with nothing written in its place ([#2487](https://github.com/LTplus-AG/ifc-lite/issues/2487)).

  **A regenerated property keeps the type its source line declared.** Editing one property regenerates the whole property set, so every other property in it is re-serialized too — and they were written from `PropertyValueType` alone, which is a shape and not a type. The extractor collapses `IFCLABEL` / `IFCTEXT` / `IFCIDENTIFIER` to `String` and every `…MEASURE` / `…RATIO` to `Real`, keeping the source token only in `Property.dataType`, which the generator never read. So one edit rewrote its untouched neighbours: `IFCTEXT('…')` and `IFCIDENTIFIER('A-01')` came back as `IFCLABEL`, and `IFCLENGTHMEASURE(2500.)` and `IFCAREAMEASURE(12.5)` came back as `IFCREAL` — on the numeric side the measure token IS the unit semantics, so the number stopped saying what it measures. A re-export that touches a property set now writes each property's own declared type back, under four gates: the token must name a member of the `IfcValue` SELECT (resolved from the schema registry, so all 106 IFC4 leaves qualify and a vendor token like `IFCACMEWIDGETCODE` does not — it falls back to `IFCLABEL`, lossy but valid, rather than putting a non-member in the slot); its EXPRESS base must agree with the effective value type (so a session that retyped the property with `setProperty(…, valueType)` wins, and a property nobody edited always agrees, since the extractor derived both from the same token); the value must be representable in that base (so an `IfcPropertyBoundedValue`'s measure `dataType` is not wrapped around the display string it is extracted as, and no `IFCLENGTHMEASURE(NaN)` is written where the old path wrote `$`); and the value must satisfy the declared type's own EXPRESS domain, since six `IfcValue` members are constrained defined types and `setProperty` performs no schema validation. Editing an `IFCPOSITIVELENGTHMEASURE(5.)` to `-1`, or an `IFCNORMALISEDRATIOMEASURE(0.5)` to `2`, therefore no longer re-declares the constrained type over a value that violates it; the property relaxes to the nearest unconstrained ancestor of the same measure family (`IFCLENGTHMEASURE(-1.)`, `IFCRATIOMEASURE(2.)`), which is schema-valid and still says what the number measures. Properties AUTHORED in the session are unaffected — they carry no `dataType` and are written from the type they were created with, exactly as before. `null` values are untouched too: a null is the extractor's reading of `IFCLOGICAL(.U.)` as much as of an absent value, and which it is belongs to the mapping table ([#2472](https://github.com/LTplus-AG/ifc-lite/issues/2472)), not here.

  **A quantity edit no longer deletes the source quantity set.** A full export withheld a source `IfcElementQuantity` — the container, its quantity atoms and the `IfcRelDefinesByProperties` attaching it — whenever the session's mutation history merely NAMED that set, and then regenerated it from `getQuantitiesForEntity`. Those two disagree whenever the overlay has no base under it, and it has none by default: properties fall back to the view's `baseTable` or its on-demand extractor, but base quantities have only `setQuantityExtractor`, which is opt-in with no diagnostic when it is missing. Two reachable shapes followed. Editing one quantity of a source set regenerated that set holding ONLY the edited quantity, and the siblings the file came with were withheld and never rewritten. Undoing a quantity creation (`setQuantity` then `removeQuantityMutation`, which is what Ctrl+Z runs) left the append-only `CREATE_QUANTITY` record still naming the set while the overlay had dropped it, so the source lines were withheld and nothing at all replaced them: the export of a file WITH the quantity set was byte-identical to an export of the file WITHOUT it, under `modifiedEntityCount: 1` and no warning. Fixed in two independent places. The exporter now supplies the missing base itself — it is handed the very store the view is an overlay on, so it installs a store-backed quantity extractor when, and only when, the view has none, which covers every caller including external embedders of the published API rather than the in-tree callers we happened to find. And the skip loop now withholds a source quantity set only when the generator actually wrote a replacement for that name, rather than on the strength of a name in the history; there is no quantity-set REMOVAL this could suppress, because `deletedQsets` has no public populator, so withholding without a replacement was always the bug. A view that resolves its own quantities (the viewer, MCP, the CLI headless backend) is untouched — its extractor is never overwritten, whether it was installed before the first export or after one, and both view methods are feature-probed so a partial or older view falls back instead of throwing mid-export.

  What a re-export now produces, precisely. A property set the session edited: every property that came from the file keeps its source `NominalValue` token instead of the shape-derived one, so the same file re-exported through an edited pset differs from before on those lines and only on those lines (a property with a vendor or unrecognized token, a bounded/enumerated/list/table property, and every authored property are byte-identical to before). A quantity set the session edited: the emitted `IfcElementQuantity` now carries the source set's other quantities alongside the edited one, where it used to carry the edited one alone; an edit that was undone leaves the quantity set in the file, either as the untouched source lines or as a regenerated set with the same values and fresh express ids and GlobalId, where the whole set used to disappear. Counts are unchanged in shape: an edit that regenerates a set still counts as one modification of its host.

  `MutablePropertyView` gains `hasQuantityBase()` (minor), which is how a consumer holding the base data tells "this entity has no quantities" apart from "this view cannot see them". `packages/cli`'s `mutate`, `gym` and `generate-spaces` now wire `setQuantityExtractor` alongside the property extractor they already wired, so their views report quantity sets whole and not only at export time.

### Patch Changes

- Updated dependencies [[`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/data@3.2.3

## 1.24.2

### Patch Changes

- [#2317](https://github.com/LTplus-AG/ifc-lite/pull/2317) [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MutablePropertyView.setQuantity()` reporting a wrong `oldValue`/mutation type on the first edit of an already-existing base quantity.

  Before this fix, `oldValue` was resolved only from a prior overlay mutation for the same key (`this.quantityMutations.get(key)?.value`), never from the base quantity's own value — unlike `setProperty()`, which resolves `oldValue` via `getPropertyValue()` (overlay-or-base). So editing a base quantity for the first time produced `{ type: 'UPDATE_QUANTITY', oldValue: null }` even though a real prior value existed. Consumers that gate reverting a quantity edit on `oldValue` being non-null (e.g. `apps/viewer`'s undo handler) silently did nothing on undo — the same "reports success, reverts nothing" shape as [#2297](https://github.com/LTplus-AG/ifc-lite/issues/2297), but for quantities, and in `@ifc-lite/mutations` rather than `@ifc-lite/mcp`.

  A second, related defect: adding a _new_ quantity name to an already-existing quantity set was classified as `UPDATE_QUANTITY` (since `qsetExistsInBase` was checked instead of the specific quantity), so undo of that create also tried to restore a nonexistent prior value instead of removing the mutation.

  `setQuantity()` now resolves `oldValue`/the CREATE-vs-UPDATE classification from the overlay mutation when present, falling back to the specific base quantity's value (existence keyed on quantity name, not just qset name) — mirroring `setProperty()`'s existing resolution order.

- [#2277](https://github.com/LTplus-AG/ifc-lite/pull/2277) [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `changeSetToOps` silently dropping a whole quantity set created with zero quantities (`createQuantitySet(entity, name, [])`, e.g. `StoreEditor.addQuantitySet` called before any quantity is added).

  The whole-qset `CREATE_QUANTITY` branch (added in [#2263](https://github.com/LTplus-AG/ifc-lite/issues/2263) for the non-empty case) looped over `newValue` to populate the published component's `values`, but never first materialized the component the way the sibling `CREATE_PROPERTY_SET` branch does. An empty `newValue` array meant the loop ran zero times, so the component was never added to the fold at all — the mutation matched the `CREATE_QUANTITY` case (so it never reached the `default` branch that records unrepresentable mutations either), and the set vanished from the published layer with `ops: []` and `skipped: []`: no diagnostic, no trace. Same failure shape as [#2263](https://github.com/LTplus-AG/ifc-lite/issues/2263), in the one corner (empty array) that fix's test coverage didn't reach.

- [#2263](https://github.com/LTplus-AG/ifc-lite/pull/2263) [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix silent data loss for whole-property-set and whole-quantity-set creations (`StoreEditor.addPropertySet` / `addQuantitySet`, or the underlying `MutablePropertyView.createPropertySet` / `createQuantitySet`) in two downstream consumers of `Mutation` records.

  `createPropertySet()` and `createQuantitySet()` each record a single `CREATE_PROPERTY_SET` / `CREATE_QUANTITY` mutation for the whole set, carrying the full member array on `newValue` — unlike `setProperty()` / `setQuantity()`, which always record `psetName` **and** `propName` together for one member at a time.

  - `changeSetToOps()` (the layer-publish bridge in `change-set-to-ops.ts`) treated `CREATE_PROPERTY_SET` as "materialize an empty component; members follow" — but for this whole-set form nothing else in the change set ever populated the values, so the published op carried `values: {}` and every property the user entered was dropped from the layer. The `CREATE_QUANTITY`/`UPDATE_QUANTITY` case required `propName`, so the whole-set form matched the case and produced nothing at all — not even a `skipped` entry, so the loss was invisible.
  - `MutablePropertyView.applyMutations()` (backing `exportMutations()` → `importMutations()`) had the same `psetName && propName` gap for `CREATE_QUANTITY`, so a `createQuantitySet()` batch silently vanished on round trip through a fresh view.

  Both paths now read the member array off `newValue` for the whole-set form, mirroring the per-member fold. No change to the per-member (`setProperty`/`setQuantity`) mutation shapes.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6)]:
  - @ifc-lite/data@3.2.2

## 1.24.1

### Patch Changes

- [#2109](https://github.com/LTplus-AG/ifc-lite/pull/2109) [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Document that `MutablePropertyView.importMutations()` is not a full inverse of `exportMutations()` for overlay-created entities ([#2044](https://github.com/LTplus-AG/ifc-lite/issues/2044)).

  A `CREATE_ENTITY` record only carries the expressId in the mutation history, not the entity's type and attributes, so `importMutations()` cannot rebuild the entity from the record alone — it logs a `console.warn` and skips the record, dropping every other mutation recorded against that same id in the same batch too. This behaviour was already correct (fixed in [#2045](https://github.com/LTplus-AG/ifc-lite/issues/2045)), but was undocumented on the public surface: neither the package README nor the `exportMutations`/`importMutations` JSDoc (which reaches the published `.d.ts`) said so. Both now state the asymmetry plainly and point at `restoreNewEntity()` as the companion path a caller must use to carry a created entity across before calling `importMutations()`. No runtime behaviour changes.

- [#2045](https://github.com/LTplus-AG/ifc-lite/pull/2045) [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `importMutations` from orphaning property/attribute/quantity edits under a created entity it skipped ([#2044](https://github.com/LTplus-AG/ifc-lite/issues/2044)).

  `applyMutations` deliberately skips `CREATE_ENTITY` records — the history alone doesn't carry the type+attributes payload, so callers must restore it via `restoreNewEntity()` — but it still replayed every property, attribute, quantity, and positional-attribute mutation recorded against that entity's expressId. The receiving view ended up with a property set (or attribute/quantity/type edit) keyed to an id that existed in neither the source buffer nor `newEntities` — surfaced by `getForEntity()` and counted as a pending change by `hasChanges()` / `hasPendingChanges()`.

  `applyMutations` now skips every mutation recorded against an id whose `CREATE_ENTITY` it skipped in the same batch _and_ which nothing else supplied. Both halves matter: keying off the skip set rather than "id absent from `newEntities`" leaves replay against a normal, pre-existing source-buffer entity unaffected, and requiring the id to be absent from `newEntities` keeps the documented recovery flow — `restoreNewEntity()` first, then `importMutations()` — from having its own edits dropped as orphans. The round trip for an overlay-created entity is now lossy (the entity and its edits are both dropped) instead of corrupting (edits surviving without their entity). The `console.warn` now also states that dependent mutations were dropped.

  `applyMutations` also now builds that skip set in a dedicated first pass over the whole input array before applying anything, instead of populating it incrementally as the main loop reaches each `CREATE_ENTITY`. `exportMutations()` always produces an append-ordered array, so this wasn't reachable through any current caller, but `applyMutations`/`importMutations` are documented to accept an arbitrary `Mutation[]` (e.g. an imported change set). Under the old single-pass logic, a dependent mutation appearing before its own `CREATE_ENTITY` in such an array would see an empty skip set and replay anyway — the same orphaning bug, reached via ordering instead of the original bug shape. The two-pass version is order-independent.

- Updated dependencies [[`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47)]:
  - @ifc-lite/data@3.2.1

## 1.24.0

### Minor Changes

- [#1967](https://github.com/LTplus-AG/ifc-lite/pull/1967) [`14b8e45`](https://github.com/LTplus-AG/ifc-lite/commit/14b8e45b2d4aa6c2490f6e7263d8f84731ea812e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MutablePropertyView.getModifiedEntityCount()` and `hasChanges()` to read the live overlay instead of the append-only `mutationHistory` (issue [#1915](https://github.com/LTplus-AG/ifc-lite/issues/1915)). Undo does not pop `mutationHistory` — it either re-applies the inverse or clears the overlay entry directly — so after an undo, `getModifiedEntityCount()` could over-report entities that no longer have any pending change, disagreeing with `hasPendingChanges()`. Both methods now agree with `hasPendingChanges()` in every case, including entities restored via `restoreNewEntity` (which never touches `mutationHistory` at all).

  Add `getEffectiveChanges()`, returning every change the overlay currently carries — attribute, property, quantity, pset/qset add-or-delete, retype, and entity create/delete — with `previousValue` derived from the base data (property table / on-demand extractor / the new optional `AttributeExtractor`, set via `setAttributeExtractor()`), never from `mutationHistory`, so an undo→redo cycle reports the true original value instead of a stale history entry. For a tombstoned entity, only its `entity-deleted` row is reported — any attribute/property/quantity/retype edits made before the delete are dropped, matching the STEP exporter's own behavior of skipping those mutations for a deleted entity. Backs the export-review dialog in `@ifc-lite/viewer`, which lets a user see what an "Export Changes" click will actually apply before committing to it.

  Fix `deleteEntity` to purge, rather than leave orphaned, a forgotten-created entity's property/quantity/attribute/type overlay entries, its `newPsets`/`newQsets` entries, and its own `mutationHistory` records. Previously only the export-review enumeration filtered these out; `StepExporter` itself still read them directly (`getMutations()`, `getForEntity()`, `getQuantitiesForEntity()`), so a create → edit → delete entity could leave a dangling `IFCPROPERTYSET` / `IFCRELDEFINESBYPROPERTIES` in the exported file pointing at an expressId that was never actually created, invisible to the review dialog. The purged data is stashed internally and restored by `restoreNewEntity`, so undo of the delete brings back the rows, the modified-entity count, and what the exporter would see — not just the bare entity record.

  Fix two related overlay leaks that kept `getModifiedEntityCount()` disagreeing with `getEffectiveChanges()`: deleting the last property of an auto-created (in-session-only) property set left an empty, still-truthy `Map` in `newPsets` (and the equivalent for `newQsets`/quantities); and deleting an in-session-only property left a `DELETE` tombstone marker in `propertyMutations` that had no base value to mask. `collectModifiedEntityIds()` is now derived directly from `getEffectiveChanges()` instead of a second hand-rolled walk over the overlay maps, so the two structurally cannot diverge again.

  Fix `getEffectiveChanges()` to drop no-op rows: undoing an edit re-applies the inverse and lands the overlay back at the base value, so `previousValue === newValue` — previously still reported as a change (e.g. `Status: Original -> Original`) even though the user had undone it.

  Add `EffectiveChange.deleted`, set on a `'property' | 'quantity'` row only when the overlay entry is a genuine DELETE operation. Previously a row's `newValue` alone was the only signal callers had for "this will be removed on export" — but a SET whose stored value is `null` (an unset Boolean added from bSDD, issue [#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107), which is present-but-empty, not absent) stringifies to `undefined` too, the same as a DELETE's `newValue`. The export-review dialog in `@ifc-lite/viewer` now renders that distinction: a SET-to-null value reads as empty, not as a row export will drop.

  Fix `deletePropertySet` for a property set that only ever existed in-session (created via `createPropertySet`, never present in the base file): deleting it no longer records a `deletedPsets` entry, so `getEffectiveChanges()`/the review dialog no longer report a `pset-deleted` row — and `hasPendingChanges()`/`hasChanges()` no longer stay dirty — for an add-then-remove that nets to no change at all. Same reasoning `deleteProperty` already applied one level down: a purely in-session entry has nothing in the base data to mask, so there is nothing to report as deleted. Also clears the now-orphaned per-property `SET` mutations the in-session pset's `createPropertySet` call recorded, and applies the same empty-map cleanup to `newPsets` that `deleteProperty` already had (an empty `Map` is still truthy). A property set that genuinely exists in the base file is unaffected and still reports `pset-deleted` as before.

  Fix `restoreNewEntity` reordering `mutationHistory` for a create → edit → delete → restore sequence on an overlay-created entity. `deleteEntity` purges the entity's history via `stashAndPurgeEntityOverlay` before pushing its own `DELETE_ENTITY` record, and `unstashEntityOverlay` was re-appending the stashed `CREATE_ENTITY`/`CREATE_PROPERTY` records at the tail of `mutationHistory` — behind that `DELETE_ENTITY`, instead of restoring create-before-delete order. That defeated `applyMutations()`'s `skippedCreateIds` guard (issue [#2036](https://github.com/LTplus-AG/ifc-lite/issues/2036)) on replay: the `DELETE_ENTITY` was processed before the `CREATE_ENTITY` it should pair with, so it tombstoned an id `skippedCreateIds` hadn't seen yet. The practical effect was silent data loss through the public `exportMutations()` → `importMutations()` round trip — an entity that was only ever created, edited, and (transiently) deleted-then-restored in the same session came back as a bare tombstone (`isDeleted() === true`) instead of untouched, and repeated undo/redo cycles piled up additional stale tombstones ahead of the create. `unstashEntityOverlay` now drops the superseded `DELETE_ENTITY` instead of re-appending behind it — the create and the delete cancel, the same reasoning already applied to `forgottenCreatedEntities` in the effective-changes filter one layer down. A tombstoned _source_ entity restored via `restoreFromTombstone` is a separate code path and is unaffected.

## 1.23.1

### Patch Changes

- [#2050](https://github.com/LTplus-AG/ifc-lite/pull/2050) [`d9abe5b`](https://github.com/LTplus-AG/ifc-lite/commit/d9abe5b48eee9066ff1b21d7408350f152c9f4f1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Drop component ops for entities whose final change-set state is `tombstone-entity` ([#2048](https://github.com/LTplus-AG/ifc-lite/issues/2048)).

  `changeSetToOps` folds `entityOps` (last-write-wins per entity) and `components` (per componentKey) in the same pass over the mutation list, but previously emitted every accumulated component op regardless of whether the entity ended up deleted. A `CREATE_PROPERTY` mutation followed later by `DELETE_ENTITY` for the same entity produced both a `tombstone-entity` op and a `set-component` op carrying the now-meaningless property values — which `apps/viewer`'s `buildDeltaNodes` merged onto the same `IfcxNode`, publishing live property values alongside `IFCLITE_ATTR.DELETED: true`.

  Component ops are now filtered against each entity's final `entityOps` state after both passes complete (not during the fold, since an entity's terminal state — LWW — is only known once the whole mutation list has been consumed). An entity tombstoned and then recreated in the same change set keeps its components, since `entityOps` resolves to `add-entity` for that identity.

## 1.23.0

### Minor Changes

- [#2036](https://github.com/LTplus-AG/ifc-lite/pull/2036) [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab) Thanks [@louistrue](https://github.com/louistrue)! - `deleteEntity` now tombstones an overlay-created entity as well as forgetting it ([#2012](https://github.com/LTplus-AG/ifc-lite/issues/2012)).

  It used to only remove the entity from the new-entity list, which made `isDeleted()` answer `false` for something that no longer exists. Every consumer that asks "was this deleted" therefore got the wrong answer about a created-then-deleted entity, and could only work around it by asking a different question instead — which is what `StepExporter` does on main today, and what its comment says it is doing.

  The entity is still dropped from `getNewEntities()`, so something created and deleted in one session is emitted nowhere. `restoreNewEntity` lifts the tombstone, so undo of a delete is still a complete inverse.

  `getTombstones()` now names created-and-deleted ids as well as source ones. A consumer that counts entities must intersect it with the store's own index rather than subtracting its size, or a created-then-deleted entity is subtracted twice.

### Patch Changes

- Updated dependencies [[`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275)]:
  - @ifc-lite/data@3.2.0

## 1.22.0

### Minor Changes

- [#1966](https://github.com/LTplus-AG/ifc-lite/pull/1966) [`80051a5`](https://github.com/LTplus-AG/ifc-lite/commit/80051a51868b7343c4c3e08e335c0d5bdf900424) Thanks [@louistrue](https://github.com/louistrue)! - Fix undone attribute edits being resurrected on STEP export ([#1957](https://github.com/LTplus-AG/ifc-lite/issues/1957)).

  `StepExporter` reconstructed attribute values by replaying `MutablePropertyView.getMutations()` — the append-only mutation history. Undo applies its reverse edit with `skipHistory: true`, so a superseded `UPDATE_ATTRIBUTE` record keeps its stale `newValue` forever and the exporter baked the pre-undo value into the output. The editor showed the reverted value; the file did not. Silent, with no error and nothing in the output signalling it, and directional: it restored data the user had explicitly reverted.

  The exporter now reads attribute values from the overlay via the new `MutablePropertyView.getAttributeMutationsByEntity()`, which returns the current state — an undone edit has had its overlay entry reset to the pre-edit value, or removed outright when the attribute was newly set. This makes attributes consistent with every other overlay-backed path in the exporter: property sets (`getForEntity`), quantities (`getQuantitiesForEntity`), positional attributes (`getPositionalMutationsForEntity`) and retypes (`getEntityTypeMutation`) already read current state, so attributes were the sole outlier rather than an instance of a general pattern.

  **Scope.** Only the attribute path was affected. Property and quantity edits take their _values_ from the overlay and use the history only to decide which pset names to re-emit, so an undone property edit was already re-emitted with its correct current value. Georeferencing edits reach the exporter through `ExportOptions.georefMutations`, not through the view, and are untouched.

  `getAttributeMutationsByEntity()` and the existing `getAttributeMutationsForEntity()` are both backed by a new entityId-keyed secondary index, mirroring the one already used for property and quantity mutations. That also removes a full-map `startsWith` scan from the per-entity accessor, which the properties panel calls on every selection.

  No migration: the overlay and the history are both in-process state, and any edit that was not undone exports exactly as before.

## 1.21.1

### Patch Changes

- [#1844](https://github.com/LTplus-AG/ifc-lite/pull/1844) [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14) Thanks [@louistrue](https://github.com/louistrue)! - Serialize whole numbers on REAL-typed STEP attributes with a decimal point.
  `setPositionalAttribute`, `addEntity`, and the in-store builders' own emitted
  geometry now consult the schema registry, so an integral value in a REAL-backed
  slot (`IfcLengthMeasure` coordinates, profile dimensions, extrusion depth, …)
  exports as `450.` rather than a bare `450` INTEGER literal that strict
  validators (`ifcopenshell.validate`) reject. Integer-typed slots are left
  untouched; the `{ real }` marker still works for genuinely ambiguous selects.
  Positional names resolve across the schema union so IFC4X3-only alignment/civil
  entities are covered too. Exposes `getAttributeNamesAcrossSchemas` from
  `@ifc-lite/parser`.

- [#1850](https://github.com/LTplus-AG/ifc-lite/pull/1850) [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc) Thanks [@louistrue](https://github.com/louistrue)! - Type-qualify SELECT-typed and IfcValue-family STEP attributes on export. A
  defined-type SELECT member (a boolean in an `IfcTranslationalStiffnessSelect`
  slot, a length in `IfcSizeSelect`) now serializes as the ISO 10303-21 required
  `IFCBOOLEAN(.T.)` / `IFCLENGTHMEASURE(3.)` rather than a bare `.T.` / `3` that
  strict validators reject and that loses the member type on round-trip. The
  exporter auto-qualifies unambiguous slots from the schema registry with no
  caller change; a new write-only `{ typed: { type, value } }` marker on
  `IfcAttributeValue` pins the type for ambiguous selects and the `IfcValue`
  family (`NominalValue`, quantity values) and subsumes `{ real }`. Completes the
  `setPositionalAttribute` / `addEntity` follow-up to [#1839](https://github.com/LTplus-AG/ifc-lite/issues/1839).
- Updated dependencies [[`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f)]:
  - @ifc-lite/data@3.0.0

## 1.21.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

### Patch Changes

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90)]:
  - @ifc-lite/data@2.7.0

## 1.20.0

### Minor Changes

- [#1731](https://github.com/LTplus-AG/ifc-lite/pull/1731) [`cd6c9bd`](https://github.com/LTplus-AG/ifc-lite/commit/cd6c9bda1066b7c7cda19e164d787d15b57e3483) Thanks [@louistrue](https://github.com/louistrue)! - `changeSetToOps` serializes entity retypes (`UPDATE_ENTITY_TYPE` → a `bsi::ifc::class` opinion, with `PredefinedType` on the core-attribute channel) instead of silently dropping them, and reports unrepresentable mutation types in a new `skipped` result field so callers can warn instead of under-publishing.

## 1.19.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs foundation (docs/architecture/layer-prs):

  - **ifcx**: deletion-overlay tombstones (`ifclite::deleted`) with shadow/resurrect semantics and child-path shadowing in both composition engines; `bakeLayers` tombstone-free materialization; canonical serialization with blake3 content addressing (`computeLayerId`, `computeStackHash`); provenance manifest v1 (`createProvenanceManifest`, `getProvenance`/`setProvenance`, `validateProvenance`).
  - **diff**: opt-in per-componentKey sub-hash mode (`buildComponentFingerprints`) and `changedComponents` on diff entries; the whole-blob `dataHash` default is unchanged.
  - **extensions**: scope-claim grammar — capability expressions extended with entity selectors (`model.mutate:Pset_FireSafety*@IfcWall&storey=EG`), with grant-coverage and op-level enforcement matching.
  - **mutations**: `changeSetToOps` expressId→GlobalId bridge with blake3 content-derived identity fallback recorded for the manifest `identity_map`.
  - **collab**: `extractMinimalLayer` now expresses deletions (entity tombstones plus `null` removals), closing the documented additive-only deferral; new `publishLayer` freezes a draft into an immutable, content-addressed, provenance-stamped layer.
  - **merge** (new package): three-way merge engine over (entity, componentKey) states with explicit conflict records, resolution application, merge-layer emission with `manifest.merge`, revert (inverse-op layers), and rebase.

## 1.18.1

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/data@2.5.2

## 1.18.0

### Minor Changes

- [#1580](https://github.com/LTplus-AG/ifc-lite/pull/1580) [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47) Thanks [@louistrue](https://github.com/louistrue)! - Plumb the IFC measure type through the property pipeline so consumers can show units (issue [#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573)):

  - `@ifc-lite/data`: `Property` gains an optional `dataType?: string` carrying the raw IFC measure value type (e.g. `"IFCVOLUMETRICFLOWRATEMEASURE"`) of a typed nominal value. Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/mutations`: the `PropertyExtractor` function type now carries the same optional `dataType?` per property, and `MutablePropertyView.getForEntity` preserves it through the base and mutation-merge paths, so a property's measure type survives the merge for unit display.
  - `@ifc-lite/mcp`: `geometry_volume` / `geometry_area` now resolve the volume/area symbol from the file's declared `IfcUnitAssignment` (via `@ifc-lite/parser`'s `extractProjectUnits`) instead of hardcoding `m³` / `m²`, and report the resolved symbol in a new `unit` response field. Falls back to the SI default when the store has no source buffer or declares no such unit.

### Patch Changes

- Updated dependencies [[`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47)]:
  - @ifc-lite/data@2.4.0

## 1.17.1

### Patch Changes

- [#1509](https://github.com/LTplus-AG/ifc-lite/pull/1509) [`bf56aaa`](https://github.com/LTplus-AG/ifc-lite/commit/bf56aaabf862dd1ac95f71b3b8fa7fbb8175c097) Thanks [@louistrue](https://github.com/louistrue)! - Declare `CsvConnector.import` with a computed method name so Vite 8's dev-time import-analysis no longer rewrites the method head as a dynamic import (which broke the viewer dev server with a SyntaxError). No API change: the method is still called `import`.

## 1.17.0

### Minor Changes

- [#1407](https://github.com/LTplus-AG/ifc-lite/pull/1407) [`6af9dc2`](https://github.com/LTplus-AG/ifc-lite/commit/6af9dc26f97f87237c27ae502c127e6170a80d64) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Apply pending edits in merged (federated) export. `MergeModelInput` gains an optional
  `mutationView`; `MergedExporter.exportAsync` now bakes each model's edits (attribute /
  property / quantity / retype / positional mutations and overlay-created entities) into its
  source via `StepExporter` before merging, so federated export round-trips edits exactly like
  single-model export. Previously the merged path read raw source bytes and silently dropped
  every mutation — only single-model export reflected edits ([#1406](https://github.com/LTplus-AG/ifc-lite/issues/1406)).

  Models without pending edits pass through unchanged (no export/parse cost). The synchronous
  `MergedExporter.export()` throws if a model carries pending edits, since baking needs the
  async parser. The viewer's "Merged (All Models)" export now passes each model's mutation view
  (gated by the Apply Mutations toggle).

  `MutablePropertyView` gains `hasPendingChanges()`, which reports the current overlay footprint
  (what the exporter would bake) rather than the append-only mutation history; the merged
  exporter uses it to decide whether to re-bake a model.

## 1.16.0

### Minor Changes

- [#1234](https://github.com/LTplus-AG/ifc-lite/pull/1234) [`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb) Thanks [@louistrue](https://github.com/louistrue)! - Add entity retype (reassign class) to the mutation overlay.

  `EntityTable` gains an additive `setTypeOverride(expressId, typeName | null)` so
  a host (the viewer) can reflect a pending retype live in `getTypeName` /
  `getTypeEnum` without rebuilding the table; the original columnar type is left
  intact.

  `StoreEditor.setEntityType(expressId, newType, { predefinedType? })` and
  `MutablePropertyView.setEntityType(...)` change an entity's IFC class in place,
  and a new `BulkAction { type: 'SET_ENTITY_TYPE', entityType, predefinedType? }`
  applies it to a selection. `StepExporter` materializes the retype on export.

  The entity keeps its expressId, so geometry, placement, representation and every
  `IfcRel*` reference (all keyed by `#id`) carry over unchanged. Attributes are
  re-laid-out by name against the target class's declared layout — dropping
  attributes the target lacks (e.g. IFC2X3 `CompositionType`) and validating
  `PredefinedType` against the target enum (an unknown override falls back to
  `USERDEFINED` + `ObjectType`). This mirrors IfcOpenShell's
  `ifcopenshell.util.schema.reassign_class`. Intended for compatible
  reassignments such as the building-element subtypes that share the IfcElement
  layout (`IfcBuildingElementProxy` ↔ `IfcColumn`/`IfcBeam`/`IfcMember`/
  `IfcPlate`/`IfcWall`).

### Patch Changes

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb)]:
  - @ifc-lite/data@2.2.0

## 1.15.5

### Patch Changes

- [#1149](https://github.com/LTplus-AG/ifc-lite/pull/1149) [`61bad47`](https://github.com/LTplus-AG/ifc-lite/commit/61bad47257196b766fb0b8a17c56e53b763ca34a) Thanks [@louistrue](https://github.com/louistrue)! - Treat a null/unset property value as present, not absent. A property may legitimately exist with no value (e.g. an IFC boolean added from bSDD, which now starts unset rather than defaulting to `false`), so `MutablePropertyView` no longer reads `value === null` as "property does not exist":

  - `deleteProperty` keys absence off existence (in-session pset membership), so an unset property is still deletable instead of the trash button being a silent no-op.
  - `setProperty` classifies a write as `UPDATE_PROPERTY` vs `CREATE_PROPERTY` by whether the property already existed (not by null value), so undoing an edit to an unset property restores its prior unset state instead of deleting the whole property.

- Updated dependencies [[`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/data@2.1.0

## 1.15.4

### Patch Changes

- [#1116](https://github.com/LTplus-AG/ifc-lite/pull/1116) [`49778b1`](https://github.com/LTplus-AG/ifc-lite/commit/49778b179826d46e1c96361fe7b557e42db4ecfe) Thanks [@louistrue](https://github.com/louistrue)! - Seed the overlay express-id watermark above deferred property atoms, not just `entityIndex.byId`.

  On huge files the parser defers high-cardinality property atoms out of `byId` into `deferredEntityIndex` (`deferPropertyAtomIndex`). `StoreEditor.computeMaxExistingId()` scanned only `byId`, so a deferred atom sitting above the primary-index maximum could have its express id reused for a newly created overlay entity. With the export fix now emitting deferred atoms, that collision would surface as two `#ID=` definitions in the STEP output. The watermark (and the post-construction "store grew" guard) now span `deferredEntityIndex` too. Surfaced in review of the [#1110](https://github.com/LTplus-AG/ifc-lite/issues/1110) export fix.

## 1.15.3

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2

## 1.15.2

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
  - @ifc-lite/data@2.0.1

## 1.15.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/data@2.0.0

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

## 1.14.5

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1

## 1.14.4

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0

## 1.14.3

### Patch Changes

- [#330](https://github.com/louistrue/ifc-lite/pull/330) [`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45) Thanks [@louistrue](https://github.com/louistrue)! - Remove the unused `@ifc-lite/parser` runtime dependency from `@ifc-lite/mutations`, switch `@ifc-lite/server-bin` postinstall to a safe ESM dynamic import, and refresh the published `@ifc-lite/wasm` bindings and binary so the npm package stays in sync with the current Rust sources.

- Updated dependencies []:
  - @ifc-lite/data@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies [[`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3)]:
  - @ifc-lite/parser@1.14.2
  - @ifc-lite/data@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies [[`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/parser@1.14.1
  - @ifc-lite/data@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/parser@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/parser@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/parser@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/parser@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.1
  - @ifc-lite/parser@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0
  - @ifc-lite/parser@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0
  - @ifc-lite/parser@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0
  - @ifc-lite/parser@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0
  - @ifc-lite/parser@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [[`e0af898`](https://github.com/louistrue/ifc-lite/commit/e0af898608c2f706dc2d82154c612c64e2de010c), [`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/parser@1.7.0
  - @ifc-lite/data@1.7.0

## 1.4.0

### Minor Changes

- Initial release of drawing-2d and mutations packages

  - @ifc-lite/drawing-2d: 2D architectural drawing generation (section cuts, floor plans, elevations)
  - @ifc-lite/mutations: Mutation tracking and property editing for IFC models

### Patch Changes

- Updated dependencies [0191843]
  - @ifc-lite/parser@1.4.0
