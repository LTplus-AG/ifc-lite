# @ifc-lite/rules

## 0.11.1

### Patch Changes

- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/mutations@8.0.1
  - @ifc-lite/ids@5.2.0

## 0.11.0

### Minor Changes

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.

### Patch Changes

- [#16076](https://github.com/LTplus-AG/ifc-lite/pull/16076) [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8) Thanks [@louistrue](https://github.com/louistrue)! - A rule on a sum, average, minimum or maximum refuses temperatures whose units have the same name but different zero points, such as Fahrenheit once with and once without its offset. It added them up as one unit.
- Updated dependencies [[`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/ids@5.1.4
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 0.10.2

### Patch Changes

- Updated dependencies [[`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/ids@5.1.3

## 0.10.1

### Patch Changes

- [#15543](https://github.com/LTplus-AG/ifc-lite/pull/15543) [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549) Thanks [@louistrue](https://github.com/louistrue)! - IFC5 export and live filters now use the model's attribute order for text
  edits, drop absent fields after entity retypes, and trim padded enumeration
  tokens to match STEP serialization. Names and descriptions keep literal
  punctuation, and clearing an attribute removes its previous value from filter
  results.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the difference between a missing `Name` and an explicitly empty name
  when reopening IFCX. Attribute filters now read the same name as the dedicated
  name filter, including readable containment labels, and can match nonempty
  `Description` values.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15505](https://github.com/LTplus-AG/ifc-lite/pull/15505) [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". For older rooms or missing shared records, the tools explain when the owner needs to share the file in a new room.
  
  The owner’s IFC export keeps explicit property units sent with a new element, including millimetres in a metre project. The viewer reports properties it cannot apply because of their unit.
  
  `@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.
  
  `@ifc-lite/rules`: filters and rules read a new element in the schema of the shared file, so `InteriorOrExteriorSpace` of a space is found in an IFC2X3 model.
  
  `@ifc-lite/create`: a flat roof in an IFC2X3 model gets its `ShapeType`, which IFC2X3 requires. Until now the attribute was missing and the exported file was not valid.

- [#15682](https://github.com/LTplus-AG/ifc-lite/pull/15682) [`47c2a04`](https://github.com/LTplus-AG/ifc-lite/commit/47c2a04d2b9a9abbcdca350e74abc392a1895ffe) Thanks [@louistrue](https://github.com/louistrue)! - Preserve per-property units, SI scales, and physical dimensions through whole-subject reads so `sum`, `min`, `max`, and `avg` aggregate checks refuse mixed units (including mixing unitful and unitless values within a group), unreadable units, and incompatible dimensions, and numeric comparisons normalize compatible units to SI when both operands carry units while rejecting incompatible dimensions and preserving raw comparison when only one operand has a unit (such as comparing an IFC attribute against a quantity). Fail closed at runtime whenever a single-valued `aggregate` or `compare` subject matches multiple values on one entity, while continuing to allow saved regex selectors that resolve a single value.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Reject impossible calendar dates in comparisons.

- [#15723](https://github.com/LTplus-AG/ifc-lite/pull/15723) [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440) Thanks [@louistrue](https://github.com/louistrue)! - Read an element in the units of its own project. In a file with several projects, `resolveOwningIfcProjectId` now also finds the project of an opening, of a door or window in it, and of an object or type that is declared to a project, and answers with the earliest project in the file when several are reached. Rules on properties and quantities compare in the units of the element's project, and the MCP volume and area tools convert each element into the unit they report. A later project that declares no length unit is read in the units of the first one, now also in rules, material volumes, model statistics, `bim.model.units()`, `bim.quantities()` and the unit conversion of the CSV export; one whose length unit cannot be read stays unknown. The new `ProjectUnits.withFileUnits` holds that rule. A file with one project is read as before.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24), [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/encoding@2.6.1
  - @ifc-lite/ids@5.1.2

## 0.10.0

### Minor Changes

- [#15388](https://github.com/LTplus-AG/ifc-lite/pull/15388) [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120) Thanks [@louistrue](https://github.com/louistrue)! - A property or quantity filter rule without a class rule naming a type class no longer returns `IfcTypeObject` rows (including for missing-property rules like `isNotSet`, even before any element is selected), keeping results identical without a mutation view, with an untouched view, and after an unrelated edit ([#15341](https://github.com/LTplus-AG/ifc-lite/issues/15341)). A rule set that explicitly names a type class now evaluates the type object's own property and quantity sets identically across all three states, and `extractTypeEntityOwnProperties`, `extractTypePropertiesOnDemand`, and `extractTypeEntityOwnQuantities` validate `HasPropertySets` with the same checked reference reader across source and live view reads.
  
  In the viewer, Lens auto-colour and discovery leave `IfcTypeObject` rows out across all three states, typed Lists targeting a type class read the type object's own property and quantity sets consistently (including filtered lists), and Search schema discovery includes type-object property and quantity sets only when the filter names a type class.
  
  `@ifc-lite/rules` adds `isTypeObjectClass`, `ownTypeObjectPropertySetsFor`, and `ownTypeObjectQuantitySetsFor` as the shared helpers for reading a type object's own property and quantity sets.

### Patch Changes

- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/ids@5.1.1

## 0.9.0

### Minor Changes

- [#15373](https://github.com/LTplus-AG/ifc-lite/pull/15373) [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property stay fast on a STEP model after an element was selected or edited. `MutablePropertyView.getForEntity` takes a test of set names as the option `asked` and returns only the sets it accepts, with all edits applied. An on-demand property reader registered with `setOnDemandExtractor(extractor, { readsByName: true })` gets the test and need not read the others; the type for it is `NamedPropertyExtractor`. Any other reader is called as before. `extractPropertiesOnDemand` in `@ifc-lite/parser` takes the same option after the occurrence and does not decode the members of sets it refuses. `ownPropertySetsFor` in `@ifc-lite/rules` takes it as well and hands it to the view, if there is one. Without the test both work as before. Sets inherited from a type are still decoded in full.

### Patch Changes

- [#15356](https://github.com/LTplus-AG/ifc-lite/pull/15356) [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property or quantity are much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets that its rules ask for, patterns and names in another case included. `@ifc-lite/parser` exports the reader for this as `createSourceSetReader(store, kind)`: it reads one kind of set from the file by a name or a test of names, and keeps no sets between elements. A filter no longer warns about a damaged value in a set that it does not ask for.
  
  Fixed: `createNamedSetReader`, and with it `EntityQuery.whereProperty()` and `bim.query().where()`, failed with a `RangeError` on a model with a set name that has a malformed escape. Such a set is now reported and passed over, as in a full read.

- [#15322](https://github.com/LTplus-AG/ifc-lite/pull/15322) [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a) Thanks [@louistrue](https://github.com/louistrue)! - A property or quantity `A` of the set `Q:X` and one `X:A` of the set `Q` are no longer taken for the same one ([#14841](https://github.com/LTplus-AG/ifc-lite/issues/14841)). A lower bound on one and an upper bound on the other were reported as one range and exported to IDS as one facet.
  
  In the viewer, a list made from a filter has a column for each of them, and the panel highlights only the property that the bSDD card added.

- [#15295](https://github.com/LTplus-AG/ifc-lite/pull/15295) [`b2fbbb9`](https://github.com/LTplus-AG/ifc-lite/commit/b2fbbb91476b3cd629d129e29355133dc9045878) Thanks [@louistrue](https://github.com/louistrue)! - Running a rule set now reuses applicability results and parsed element properties, quantities, attributes, materials, and classifications within the same run instead of scanning the model and parsing the same records again for every rule. Models with unsaved edits stay on the uncached path, and results, ordering, warnings, and errors are unchanged.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. The same goes for an area or volume unit that the file leaves out next to a length unit that cannot be read. A list gives such numbers without a unit. Where its column has a known unit, or a quantity has an unreadable unit of its own, the list shows the number as `3000 ?` and leaves it out of sums, with a notice. A rule with a bound in SI on such a value, and a list condition on a number shown as `3000 ?`, stop with a message that names the value instead of passing or failing on the bare number. A list condition on a number in the project's unit still compares the numbers as the file has them. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. A property that was copied with an element keeps the size of its unit in such rules. The parser adds `fileUnitByName`, `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.

- [#15178](https://github.com/LTplus-AG/ifc-lite/pull/15178) [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a) Thanks [@louistrue](https://github.com/louistrue)! - Split internal leaf modules (`ifc-input-error`, `table-data-store-accessors`, `filter-group-rule-shape`) and direct barrel re-exports, and read `IfcBuildingStorey.Elevation` directly from its schema-invariant slot 9 so browser bundlers tree-shake generated IFC schema tables and optional evaluation engines out of viewer cold boot without changing public APIs.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/ids@5.1.0

## 0.8.20

### Patch Changes

- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0
  - @ifc-lite/ids@5.0.3

## 0.8.19

### Patch Changes

- Updated dependencies [[`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/encoding@2.6.0
  - @ifc-lite/ids@5.0.2

## 0.8.18

### Patch Changes

- Updated dependencies [[`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/data@7.4.0
  - @ifc-lite/mutations@5.2.0
  - @ifc-lite/ids@5.0.1

## 0.8.17

### Patch Changes

- Updated dependencies [[`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff), [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1)]:
  - @ifc-lite/ids@5.0.0
  - @ifc-lite/data@7.3.1

## 0.8.16

### Patch Changes

- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40)]:
  - @ifc-lite/ids@4.1.1
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/mutations@5.1.0

## 0.8.15

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13351](https://github.com/LTplus-AG/ifc-lite/pull/13351) [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c) Thanks [@louistrue](https://github.com/louistrue)! - Material filters and subject reads now respect edited material assignments when a live model view is supplied.

- [#13469](https://github.com/LTplus-AG/ifc-lite/pull/13469) [`b6fb54f`](https://github.com/LTplus-AG/ifc-lite/commit/b6fb54f4b368af9da1e9eb130ab889c2847a2309) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `filter-evaluate.ts` into orchestration (`filter-evaluate.ts`) and per-entity rule evaluation (`filter-evaluate-entity.ts`) below the 400-line module budget and remove a redundant `as unknown as` cast on server-hydrated type property sets.
- Updated dependencies [[`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927), [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613), [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de), [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3), [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241), [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb), [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a)]:
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/ids@4.1.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1
  - @ifc-lite/regex-guard@0.3.1

## 0.8.14

### Patch Changes

- Updated dependencies [[`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/parser@11.4.3
  - @ifc-lite/mutations@4.2.3
  - @ifc-lite/ids@4.0.10

## 0.8.13

### Patch Changes

- Updated dependencies [[`bf4887c`](https://github.com/LTplus-AG/ifc-lite/commit/bf4887ccd151213a9e6d08e24f3a6fb3fde71dc7)]:
  - @ifc-lite/parser@11.4.2
  - @ifc-lite/ids@4.0.9

## 0.8.12

### Patch Changes

- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515)]:
  - @ifc-lite/ids@4.0.8
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/mutations@4.2.2

## 0.8.11

### Patch Changes

- Updated dependencies [[`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b)]:
  - @ifc-lite/parser@11.4.0
  - @ifc-lite/ids@4.0.7

## 0.8.10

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
- Updated dependencies [[`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44)]:
  - @ifc-lite/data@7.2.0
  - @ifc-lite/parser@11.3.0
  - @ifc-lite/ids@4.0.6
  - @ifc-lite/mutations@4.2.1

## 0.8.9

### Patch Changes

- [#12139](https://github.com/LTplus-AG/ifc-lite/pull/12139) [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75) Thanks [@louistrue](https://github.com/louistrue)! - A strict numeric filter condition (`>`, `<`, `>=`, `<=`) no longer reads a blank
  value or a blank threshold as the number 0, so an empty text no longer satisfies
  conditions such as `< 5`.
- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`de44ef4`](https://github.com/LTplus-AG/ifc-lite/commit/de44ef4ee5e9aaee8452261029452bbd7e5217c8), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242)]:
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/ids@4.0.5
  - @ifc-lite/parser@11.2.0

## 0.8.8

### Patch Changes

- Updated dependencies [[`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37), [`475783a`](https://github.com/LTplus-AG/ifc-lite/commit/475783a7941d4cf0b656214c8d702565e5de1b9d), [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab)]:
  - @ifc-lite/ids@4.0.4
  - @ifc-lite/parser@11.1.1

## 0.8.7

### Patch Changes

- Updated dependencies [[`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007)]:
  - @ifc-lite/ids@4.0.3

## 0.8.6

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.2

## 0.8.5

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.1

## 0.8.4

### Patch Changes

- [#11553](https://github.com/LTplus-AG/ifc-lite/pull/11553) [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9) Thanks [@louistrue](https://github.com/louistrue)! - `ruleSetToIds` reports classification rules without a system in `refused`. IDS 1.0 requires a system on classification facets.

- [#11490](https://github.com/LTplus-AG/ifc-lite/pull/11490) [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `spatialHierarchy.elementToStorey` now names the storey of an element contained in an `IfcSpace` (or `IfcSpatialZone`) that the storey aggregates, and of that element's aggregated parts. Before, only elements the storey contained directly were mapped, so the same element had a storey after an edit and none on the parsed model.
  
  The server's Rust data model (`element_to_storey` in `ifc-lite-processing`) applies the same rule, so server-parsed models answer the same: direct storey containment still wins, and a space reached through another space counts. An element reached through spaces on more than one storey (a malformed file) goes to the lowest storey express id on both paths, and the server now also maps the aggregated parts of a directly contained element to its storey, as the parser already did. In `@ifc-lite/rules`, the `storey in` prefilter used by AND queries now holds every element `elementToStorey` puts on the storey, so AND and OR return the same elements.
- Updated dependencies [[`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90)]:
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/ids@4.0.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0

## 0.8.3

### Patch Changes

- Updated dependencies [[`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165), [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6)]:
  - @ifc-lite/ids@3.5.2
  - @ifc-lite/parser@11.0.1

## 0.8.2

### Patch Changes

- Updated dependencies [[`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c)]:
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/parser@11.0.0
  - @ifc-lite/ids@3.5.1

## 0.8.1

### Patch Changes

- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ids@3.5.0
  - @ifc-lite/parser@10.0.0

## 0.8.0

### Minor Changes

- [#8457](https://github.com/LTplus-AG/ifc-lite/pull/8457) [`36c3379`](https://github.com/LTplus-AG/ifc-lite/commit/36c3379514db92ff58a73cf66bdb7b6399e9bf87) Thanks [@louistrue](https://github.com/louistrue)! - Lists can show each element's custom grouping ([#8425](https://github.com/LTplus-AG/ifc-lite/issues/8425)). The list builder offers a "Grouping: <Lens>" column for every rule-based Lens, and each row shows the group the element belongs to (the same first match the `customGrouping` filter rule applies, live edits included). `@ifc-lite/lists` adds the `customGrouping` column source and the optional `ListDataProvider.getCustomGroup` hook. `@ifc-lite/rules` adds `customGroupOfElement`.

- [#8456](https://github.com/LTplus-AG/ifc-lite/pull/8456) [`2b80af1`](https://github.com/LTplus-AG/ifc-lite/commit/2b80af152da896757b773483275cda569008ef80) Thanks [@louistrue](https://github.com/louistrue)! - A new `customGrouping` filter rule selects elements by their group in a user-authored grouping ([#8425](https://github.com/LTplus-AG/ifc-lite/issues/8425)). A grouping is an ordered list of named filter groups, and each element belongs to the first one it matches, so groups never overlap. In the viewer, every saved rule-based Lens is a grouping: pick "Custom grouping" in the search filter, a clash set, a list scope, a validation rule or another Lens to reuse its rule names. A reference stores the Lens id and name: an existing id wins, otherwise the name must match exactly one Lens, so a Lens file imported into another project still works. An unknown grouping or group matches nothing and is flagged in the editor, and a grouping that refers to itself is refused.
  
  `@ifc-lite/rules` also adds `evaluateOptionsOf(model)`, the single-model options that give an `EvaluatorModel` its federated meaning, and the synchronous evaluator now reads a model's live edits through `EvaluateOptions.mutationView`. The viewer's SDK filtered export uses it, so a saved `model` rule keyed by the source fingerprint matches there, and live edits count.

### Patch Changes

- Updated dependencies [[`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650)]:
  - @ifc-lite/parser@9.9.0
  - @ifc-lite/ids@3.4.4

## 0.7.11

### Patch Changes

- Updated dependencies [[`2986934`](https://github.com/LTplus-AG/ifc-lite/commit/298693424041c38f0a44433e770e0b3e75b101ec)]:
  - @ifc-lite/ids@3.4.3

## 0.7.10

### Patch Changes

- Updated dependencies [[`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622)]:
  - @ifc-lite/data@6.4.0
  - @ifc-lite/parser@9.8.0
  - @ifc-lite/ids@3.4.2

## 0.7.9

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/ids@3.4.1

## 0.7.8

### Patch Changes

- [#7718](https://github.com/LTplus-AG/ifc-lite/pull/7718) [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a) Thanks [@louistrue](https://github.com/louistrue)! - Bound the `IfcComplexProperty` walk by work and by output, not only by depth. A complex property that lists the same member several times was read once per path (`k^8` reads). A long name was copied at every level, and every entity sharing a property set walked it again. A small file could therefore build gigabytes of property text and run the tab out of memory: 200 walls sharing one set in a 27 KB file did.
  
  One walk now reads at most 1024 nested members. Every complex property a property set lists is resolved once per store, against one output budget for the model: 16 bytes per source byte, at least 1 MiB. A complex property is walked once however many sets list it; each further listing is charged only what it keeps (its value and its `values` list), so a de-duplicating optimiser's file, where one property is shared by thousands of sets, keeps every value. A property set id that appears in more than one record is read once, at its last record, the one the entity index resolves. Every entity reading that set shares the one value, and the shared values are frozen. A value cut by either bound ends with `(truncated: nested properties over the walk budget)`. Its `values` and `members` end with the same marker, so a member past the cut reads as truncated rather than absent, including for a rule's `memberPath`. The cut is counted (`complexPropertyCuts`) and logged once per store.
  
  The server's data model and the Rust STEP exporter apply the same policy, so all three write the same value. The server now also reads a nested member that has no `Name` for its value and shows it as a bare part, as the browser and the exporter always did: a complex property with an unnamed member used to read `P: v` on the server and `anon, P: v` in the browser, and now reads `anon, P: v` in both.
  
  `CompactEntityIndex` now resolves an express id written more than once to its last record, as the Rust core, the server and the exporter do, so a duplicate with different content reads the same everywhere (it used to be whichever copy the binary search landed on).
- Updated dependencies [[`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419)]:
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/ids@3.4.0
  - @ifc-lite/encoding@2.4.0

## 0.7.7

### Patch Changes

- Updated dependencies [[`cee54c8`](https://github.com/LTplus-AG/ifc-lite/commit/cee54c8aed396f7425907962873be4343d956d37)]:
  - @ifc-lite/parser@9.5.1
  - @ifc-lite/ids@3.3.6

## 0.7.6

### Patch Changes

- Updated dependencies [[`d0959ba`](https://github.com/LTplus-AG/ifc-lite/commit/d0959ba302c25300065b40c49d54c2bd9059be56), [`ed3ac24`](https://github.com/LTplus-AG/ifc-lite/commit/ed3ac2488cce5cc1b0fd6f5d24bbed54e3db653c)]:
  - @ifc-lite/ids@3.3.5

## 0.7.5

### Patch Changes

- Updated dependencies [[`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec)]:
  - @ifc-lite/ids@3.3.4

## 0.7.4

### Patch Changes

- [#7555](https://github.com/LTplus-AG/ifc-lite/pull/7555) [`af57b69`](https://github.com/LTplus-AG/ifc-lite/commit/af57b6917c9aa049514c3cf35ae5b38d7ad36ea1) Thanks [@louistrue](https://github.com/louistrue)! - Validate required filter-rule JSON fields before saved/imported queries reach typed editors and evaluators. Preserve legacy existence normalization and native numeric quantity/elevation operands. Ref [#7554](https://github.com/LTplus-AG/ifc-lite/issues/7554).

## 0.7.3

### Patch Changes

- Updated dependencies [[`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d)]:
  - @ifc-lite/ids@3.3.3

## 0.7.2

### Patch Changes

- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3), [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711), [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3)]:
  - @ifc-lite/parser@9.5.0
  - @ifc-lite/ids@3.3.2

## 0.7.1

### Patch Changes

- Updated dependencies [[`10825f8`](https://github.com/LTplus-AG/ifc-lite/commit/10825f80a10a5fe2e7e8622f9e51b5fede830219), [`7754c19`](https://github.com/LTplus-AG/ifc-lite/commit/7754c19b41179e4fde123e7427cea29fbb36aa89)]:
  - @ifc-lite/parser@9.4.0
  - @ifc-lite/ids@3.3.1

## 0.7.0

### Minor Changes

- [#6935](https://github.com/LTplus-AG/ifc-lite/pull/6935) [`83c9f35`](https://github.com/LTplus-AG/ifc-lite/commit/83c9f3516acfe895c98cffd13f0f4410bc44b30b) Thanks [@louistrue](https://github.com/louistrue)! - `ruleSetToIds` now serialises through `writeIdsXml` from `@ifc-lite/ids` ([#6915](https://github.com/LTplus-AG/ifc-lite/issues/6915), ADR-005), so its export also writes property `dataType`, `partOf` facets (upper-case XSD relation token, related entity required) and requirement `instructions`. `@ifc-lite/rules` does not export the writer itself: import `writeIdsXml` from `@ifc-lite/ids`.

- [#7189](https://github.com/LTplus-AG/ifc-lite/pull/7189) [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a) Thanks [@louistrue](https://github.com/louistrue)! - Add a durable captured entity population contract with full source identity and authored creation provenance. Resolve every member before native evaluation; Lists intersect the captured population with their source criteria and manual and automatic Lens evaluations restrict their complete native populations. Providers unable to resolve a saved scope refuse rather than evaluating every entity.

### Patch Changes

- [#7425](https://github.com/LTplus-AG/ifc-lite/pull/7425) [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216) Thanks [@louistrue](https://github.com/louistrue)! - A partOf facet without a `relation` now follows every part-of relation, recursively, as IDS 1.0 specifies ([#7401](https://github.com/LTplus-AG/ifc-lite/issues/7401)). The parser used to read a missing relation as IfcRelContainedInSpatialStructure, so a mullion aggregated into a curtain wall failed `partOf IFCCURTAINWALL`, and the audit reported the IDS manual's own example as `E_IFC_PARTOF_ENTITY`. The parsed facet now carries `anyRelation: true`; validation walks aggregation, grouping, containment, nesting and voids/fills (a chain may mix them), the audit accepts an entity or applicability that any of them allows, and `writeIdsXml` writes such a facet back without a relation. An explicit relation behaves as before. An empty or unrecognised `relation` is not read as "any": the audit flags it (`E_IFC_PARTOF_RELATION`), and `writeIdsXml` now writes it back as read instead of replacing it with the normalised relation.

- [#7411](https://github.com/LTplus-AG/ifc-lite/pull/7411) [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd) Thanks [@louistrue](https://github.com/louistrue)! - IDS restriction bounds (`xs:minInclusive`, `xs:maxInclusive`, `xs:minExclusive`, `xs:maxExclusive`) are now read and compared by the restriction's `@base` instead of with `parseFloat` ([#7399](https://github.com/LTplus-AG/ifc-lite/issues/7399)). A date range such as `[2024-01-01, 2024-03-31]` no longer collapses to `[2024, 2024]` and passes `2024-12-31`, and a malformed bound such as `"6,5"` under `xs:double` is no longer read as `6`.
  
  - Numeric bases accept a bound only when its whole text is in the base's lexical space (`xs:integer` and its derivations take no fraction). Values are compared only when their whole text is numeric, so `"5 m"` or `"2024-01-01"` no longer meet a numeric bound by their prefix.
  - `xs:date`, `xs:dateTime` and `xs:time` bounds compare as points on the time line, normalised to UTC, with XSD's ±14:00 rule for a value without a time zone. `xs:duration` bounds use XSD's partial order. Where XSD leaves a pair unordered, the value is not accepted. These bounds are exposed on the new `IDSBoundsConstraint.temporalBounds` field as their lexical text; the numeric `min*`/`max*` fields stay unset for them.
  - A bound outside its base's lexical space fails the restriction closed, and the audit reports it as `E_RESTRICTION_FACET_UNPARSEABLE`, naming the base. Length and digit-count facets are read as whole non-negative integers too. The audit also flags inverted date, time and duration bounds.
  - `@ifc-lite/rules`: `writeIdsXml` writes date, time and duration bounds back as written, and `idsToRuleSet` refuses them with a named reason.

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Apply the additive SI offset of an `IfcConversionBasedUnitWithOffset` (°F) wherever a resolved unit's scale is used: `scaleMeasureValue` / `scaledPropertyValue` (model diff) now gives 293.15 K for 68 °F instead of 37.78, and the viewer's display-unit conversion, chart field columns and table-cell write-back keep the unit's offset. `Property` gains an optional `unitSiOffset`, which the mutation overlay carries through. Rules, whose SI conversion is a factor only, report no SI factor for such a value instead of a wrong one.

- [#7420](https://github.com/LTplus-AG/ifc-lite/pull/7420) [`16514f2`](https://github.com/LTplus-AG/ifc-lite/commit/16514f2b3046f7b3a4900eea0db1ac47d82ff896) Thanks [@louistrue](https://github.com/louistrue)! - IDS import now reads `^` and `$` in an `xs:pattern` exactly as the IDS validator does: a pattern-initial `^` and pattern-final `$` are redundant anchors and are dropped, and every other `^` / `$` is a literal character. `^US$` previously imported as a rule requiring the literal text `^US$`; it now imports as a rule accepting `US`, the same values the validator accepts.

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Exporting a rule's `matches` regex to an IDS pattern now writes JavaScript `.` as `[^\n\r\p{Zl}\p{Zp}]`, since XSD `.` also matches U+2028 and U+2029, which JavaScript `.` does not.

- [#6938](https://github.com/LTplus-AG/ifc-lite/pull/6938) [`b13a060`](https://github.com/LTplus-AG/ifc-lite/commit/b13a0603dbdca1b660db0626b3ffaed6b57a1da5) Thanks [@louistrue](https://github.com/louistrue)! - A `property` or `quantity` filter rule with `valueUnit: 'si'` (or `inherit`) now reads unsaved in-session edits through the model's mutation view in search and filters, the same overlay plain property rules read, instead of the file as loaded. The edited value keeps its unit, so it is still converted to SI. Validation still reads the model as loaded.

- [#7158](https://github.com/LTplus-AG/ifc-lite/pull/7158) [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890) Thanks [@louistrue](https://github.com/louistrue)! - Read classifications through live definition, reference, association and defining-type edits. Optional mutation views on the existing classification readers preserve model isolation, native export attribute precedence, revision freshness and unresolved source data. Rules now use those effective inputs and do not certify an explicit system as absent when a classification chain is unresolved.
- Updated dependencies [[`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f), [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216), [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811), [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9), [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6), [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/ids@3.3.0
  - @ifc-lite/data@6.2.0

## 0.6.0

### Minor Changes

- [#6463](https://github.com/LTplus-AG/ifc-lite/pull/6463) [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7) Thanks [@louistrue](https://github.com/louistrue)! - Carry an information-validation rule's `severity` on its validation result ([#6372](https://github.com/LTplus-AG/ifc-lite/issues/6372)). `SpecificationSummary` gains an optional `severity: 'error' | 'warning'` (absent means `'error'`; IDS never sets it), and `runRuleSet` fills it from each rule, so a report consumer can tell warning failures from failures without the rule file. `ifc-lite check` now reads the severity off the report for its `--fail-on` exit code, with unchanged results.

### Patch Changes

- [#6494](https://github.com/LTplus-AG/ifc-lite/pull/6494) [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075) Thanks [@louistrue](https://github.com/louistrue)! - IDS report block: fixed pass percentage and two layouts ([#6470](https://github.com/LTplus-AG/ifc-lite/issues/6470)). A pass rate was floored, so 70 of 7,972 entities passing read `0%` (and 9,999 of 10,000 would read `100%`), which said "nothing passes" when something did. `@ifc-lite/ids` now exports `boundedPassRate`, which keeps a partial result between 1% and 99%; the validator, rule engine, IDS panel, HTML export and document block all use it. The documentation page's IDS report block gets a Layout setting: Compact (one row per check and requirement, a coloured percent bar and only the attribute or property name) and Long (the full requirement text, wrapped rather than cut off, in both the preview and the PDF). Existing saved documents keep their current layout until you pick one; newly added blocks start Compact.
- Updated dependencies [[`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7), [`2c6be4a`](https://github.com/LTplus-AG/ifc-lite/commit/2c6be4a52f513f174d8eae9bea4e77c7f00edea4), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4)]:
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/parser@9.2.0
  - @ifc-lite/ids@3.2.0

## 0.5.0

### Minor Changes

- [#6054](https://github.com/LTplus-AG/ifc-lite/pull/6054) [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f) Thanks [@louistrue](https://github.com/louistrue)! - Property rules and rule-set property subjects take a `memberPath` that reads one member of an `IfcComplexProperty` by name, one entry per nesting level (`['Frame', 'Width']`). It works the same in search, applicability and validation, and a member keeps its own unit, so `valueUnit: 'si'` and unit checks see it. A property that is not complex, or has no such member, reads as absent. Without `memberPath` a complex property still reads as its members' joined text. A server-parsed model carries no member breakdown, so there a `memberPath` rule reads as absent. The IDS export refuses a rule with `memberPath`, because no IDS facet can address a member. The parser now exposes a complex property's members as `members` on each extracted property. The rule chips and the validation subject picker have a member field.

- [#6251](https://github.com/LTplus-AG/ifc-lite/pull/6251) [`e45167d`](https://github.com/LTplus-AG/ifc-lite/commit/e45167dc7c70e1f24c5386da8e7d51834e352db3) Thanks [@louistrue](https://github.com/louistrue)! - Saved list filters migrate losslessly into Rules groups ([#6190](https://github.com/LTplus-AG/ifc-lite/issues/6190)). `migrateLegacyListDefinition` and `migrateLegacyListConditions` now turn every Lists predicate without a canonical Rules form into a `listCondition` rule instead of an unreadable row. That covers zones, spatial levels, quantity and material presence, model file name, Lists attributes, inherited and regex-named properties, and world coordinates. It applies both to v1 `conditions` and to provider-only rows saved by earlier builds. Flat conditions are ANDed into every group, and an OR group is split so `(a OR b) AND c` becomes `(a AND c) OR (b AND c)`. `unreadableConditions` now holds only data that cannot be evaluated: malformed members, unknown operators or sources, and group rules this build cannot read. A saved group with such a rule no longer makes the whole list disappear. The rule shows as a removable row instead.
  
  The viewer removes the Lists-only compatibility editor and its provider-only filter path. Every filter is edited in the shared Rules editor. A list with an unreadable row shows it with a Remove button and will not run until it is removed. Document table lists still reject malformed embedded groups at load.
  
  `@ifc-lite/rules` exports `LIST_CONDITION_SOURCES` and `LIST_CONDITION_OPERATORS`, the sources and operators a `listCondition` rule may hold, which the migration validates against.

- [#6249](https://github.com/LTplus-AG/ifc-lite/pull/6249) [`6ea079d`](https://github.com/LTplus-AG/ifc-lite/commit/6ea079d943f6bc95fb8316a100bef1f3eac7d472) Thanks [@louistrue](https://github.com/louistrue)! - Add a `listCondition` filter rule ([#6190](https://github.com/LTplus-AG/ifc-lite/issues/6190)). It carries a saved Lists value predicate (zone assignment and the zone volume modes, exact spatial levels, quantity and material presence, model file name, Lists attributes, inherited properties) inside a Rules `FilterGroup`, so it can combine with other rules under AND or OR. The Lists engine evaluates it. Each evaluated model supplies `EvaluatorModel.listConditions`, and `@ifc-lite/lists` exports `listConditionMatcher(provider)` to build one. A run whose rules hold a `listCondition` throws before reading any element when a model has no matcher, instead of matching nothing. Rule-set files reject the kind. The viewer's list runner attaches the matcher to every model it runs.

- [#6146](https://github.com/LTplus-AG/ifc-lite/pull/6146) [`236b076`](https://github.com/LTplus-AG/ifc-lite/commit/236b076ca7ee967691380335b4637a5be3c61562) Thanks [@louistrue](https://github.com/louistrue)! - Add total Lens, Lists, and Bulk filter operator adapters with semantic parity and inverse mappings.

- [#6172](https://github.com/LTplus-AG/ifc-lite/pull/6172) [`5eff834`](https://github.com/LTplus-AG/ifc-lite/commit/5eff8349cc35129549327273d938bc49e405bf53) Thanks [@louistrue](https://github.com/louistrue)! - Decode saved List conditions into canonical filter groups without dropping unsupported rows.

- [#6180](https://github.com/LTplus-AG/ifc-lite/pull/6180) [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4) Thanks [@louistrue](https://github.com/louistrue)! - Remove `BulkQueryEngine` property predicates and their legacy typed-operator adapters. Use `@ifc-lite/rules` `FilterGroup[]` with `evaluateFilterGroupsFederated` to obtain model-scoped Express IDs, then pass those IDs in `BulkQueryEngine` `select.expressIds`. The Bulk engine constructor no longer accepts a PropertyTable fourth argument; shift later arguments left. The viewer Bulk editor now uses the Rules filter builder and evaluator.

### Patch Changes

- [#6054](https://github.com/LTplus-AG/ifc-lite/pull/6054) [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcPropertyReferenceValue` now reads as the `Name` of the object it references (a material, person, document, classification reference, …). If the object has no `Name`, it reads as its `Identification`, and failing that as `#<id>`. The parser used to take the `UsageName` slot for the reference, so every reference property read as empty. That was a bug, and rules and the property panel now see the referenced name. It also applies to references nested inside a complex property. IDS property checks on a reference property now compare against that name as well. The server's data model (`apps/server`) had the same slot bug and now reads references the same way, and so does the Rust mutation-log STEP writer's property base.

- [#6166](https://github.com/LTplus-AG/ifc-lite/pull/6166) [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1) Thanks [@louistrue](https://github.com/louistrue)! - Share the guarded IFC name matcher between Lists and Rules to prepare unified list filters.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`333e3fe`](https://github.com/LTplus-AG/ifc-lite/commit/333e3fe665ab284c7bcd8219916156f3d57d16c5), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`71b74cf`](https://github.com/LTplus-AG/ifc-lite/commit/71b74cfdbe9f60a8df3ebb728b264dbac2416fd5), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/ids@3.1.0
  - @ifc-lite/encoding@2.3.0
  - @ifc-lite/regex-guard@0.3.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9)]:
  - @ifc-lite/mutations@2.8.0

## 0.4.0

### Minor Changes

- [#5545](https://github.com/LTplus-AG/ifc-lite/pull/5545) [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9) Thanks [@louistrue](https://github.com/louistrue)! - **Behaviour change:** element rules now read list, enumerated and table property values member by member, in search, applicability and validation, and so in everything built on the same filter evaluator (appearance query scopes, clash set filters, chart filters). The `unit` requirement's reported value lists each member with its unit. In validation, `eq` and `ne` choose number or text comparison per member, so one text cell in a table no longer forces every number cell to a text comparison. A positive operator passes when ANY member matches. A negated operator (`ne`, `notContains`, `notMatches`) passes only when NO member has the value.
  
  Before, these rules compared the joined display string, so results change for existing list-valued properties. Against the list `Colors = (Red, Blue)`:
  - `Colors = Blue` used to fail and now passes.
  - `Colors = "Red, Blue"` used to pass and now fails.
  - `Colors != Red` used to pass and now fails.
  
  Each bound of a range is checked against the members on its own, so on a table `>= 15 AND <= 5` passes when some cell is ≥ 15 and another is ≤ 5. In search, negated operators also stop passing on a single non-matching property set when a regex set name matches several sets. That is the NONE rule validation already applied.
  
  The set checks (`unique`, `aggregate`, `compare`) still read each property as one whole value (a list's joined text, a table's `Table (N rows)` summary), so their results do not change.
  
  Bounded values and complex properties keep their display value. Lens colouring, the CLI's `--where` and bulk-edit queries are not rules and keep their own matching. Models whose properties come from a server-parsed property table carry no structure marker, so they keep the joined value.
  
  `@ifc-lite/parser` marks each extracted property with a `structure` (`enumerated`, `bounded`, `list`, `table`, `reference`, `complex`) when it is not a single value, and exports the `ExtractedProperty` type. `@ifc-lite/data`'s `Property` declares the same field, and `MutablePropertyView` keeps it on base properties. The filter value suggestions offer list members. `propertyCandidates` and `readSubjectWhole` are exported.

### Patch Changes

- [#5675](https://github.com/LTplus-AG/ifc-lite/pull/5675) [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d) Thanks [@louistrue](https://github.com/louistrue)! - STEP re-export no longer turns a source `FILE_NAME` author or organization of `$` (or `($)`) into `()`, which is not a valid `LIST [1:?]` and failed IfcOpenShell validation. The exporter now writes its `('')` default for those ([#5470](https://github.com/LTplus-AG/ifc-lite/issues/5470)).
  
  BREAKING: `IfcSourceHeader.author` and `.organization` (re-exported by `@ifc-lite/parser`, and returned by `parseSourceHeader`) are now optional. They are absent when the source wrote `$`, a list of only unset entries, or no `FILE_NAME` record. They are `[]` only for a literal `()`, which still round-trips as `()`. Code that reads them must handle `undefined`, e.g. `header.author ?? []`.
- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`a2e5d2d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e5d2d9aa578efeb6d3becdc94335650b89f67d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/ids@3.0.3
  - @ifc-lite/mutations@2.7.1
  - @ifc-lite/lists@2.3.3

## 0.3.2

### Patch Changes

- Updated dependencies [[`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/data@5.3.0
  - @ifc-lite/ids@3.0.2
  - @ifc-lite/lists@2.3.2

## 0.3.1

### Patch Changes

- Updated dependencies [[`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3)]:
  - @ifc-lite/data@5.2.0
  - @ifc-lite/parser@8.2.0
  - @ifc-lite/ids@3.0.1
  - @ifc-lite/lists@2.3.1

## 0.3.0

### Minor Changes

- [#5326](https://github.com/LTplus-AG/ifc-lite/pull/5326) [`29688df`](https://github.com/LTplus-AG/ifc-lite/commit/29688df238998baea77b3fe55afe113b40c13eae) Thanks [@louistrue](https://github.com/louistrue)! - A new `group` filter rule matches membership in an `IfcGroup` through `IfcRelAssignsToGroup`, e.g. "every AHU is assigned to a system". Presence (`isSet` / `isNotSet`) means assigned to any such group, named or not. The name ops match the group's Name. An optional `groupClass` narrows the match to groups of one IFC class, subclasses included (`IfcSystem` also covers `IfcDistributionSystem`). The rule works in search, in rule-set applicability, and in `element` requirements. `group` is also a subject for `unique` and `aggregate … by group`. The viewer's rule builders offer it as "Group".

- [#5425](https://github.com/LTplus-AG/ifc-lite/pull/5425) [`b9206c9`](https://github.com/LTplus-AG/ifc-lite/commit/b9206c94dceef0041dcf37e4cfe44cf09f4b4d7b) Thanks [@louistrue](https://github.com/louistrue)! - `idsToRuleSet` now imports a property facet that carries a `dataType` instead of refusing it. The rules don't check the data type, and each dropped check is listed in the new `droppedChecks` result field. The Data validation panel shows them under "Imported without these checks".

- [#5292](https://github.com/LTplus-AG/ifc-lite/pull/5292) [`70ad6a7`](https://github.com/LTplus-AG/ifc-lite/commit/70ad6a7c77b73d6a04a7d842a64ce4a014451e68) Thanks [@louistrue](https://github.com/louistrue)! - `idsToRuleSet` imports the simple specifications of an IDS document as rules, so an incoming deliverable can be extended with checks IDS cannot express. It never approximates. A specification whose facets have no exact rule equivalent (partOf, optional or prohibited facets, a property dataType, a pattern on an entity or attribute name, length restrictions, classification codes) is refused with every reason listed.

- [#5440](https://github.com/LTplus-AG/ifc-lite/pull/5440) [`79716f9`](https://github.com/LTplus-AG/ifc-lite/commit/79716f9828e4f57bedeaef66292233806b15edf7) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity rules, rule-set subjects, and list conditions take an `inherit` option. It works the same in search, applicability, validation and lists. With `'aggregation'`, an element with no value of its own, or on its type, takes the value of its nearest `IfcRelAggregates` ancestor, and its own value still wins. With `'type'`, a quantity also reads its type's quantity sets; properties already read the type. Leaving `inherit` unset keeps today's behaviour. `ListDataProvider` gains an optional `getAggregateParents`. The rule chips, the validation subject picker and list condition rows offer the option.

- [#5447](https://github.com/LTplus-AG/ifc-lite/pull/5447) [`94bd946`](https://github.com/LTplus-AG/ifc-lite/commit/94bd946d7a4e9ab98c5e9a950fa6e8a8e39b5316) Thanks [@louistrue](https://github.com/louistrue)! - A new `modelFact` rule and subject checks facts about an element's model rather than the element itself. Facts cover georeferencing (`georef.crs`, `georef.eastings`, …), project units (`units.length`, …) and STEP header fields (`header.author`, `header.originatingSystem`, `header.schema`, …). Every value operator works on them in search, applicability and validation. "The project is georeferenced and in millimetres" becomes an `IfcProject` rule with two model-fact conditions. The requirement-text spelling is `model.<fact>`. `MODEL_FACTS` lists the facts. The IDS export refuses model facts, because IDS has no model-level facet. The viewer's rule builders offer it as "Model fact".

- [#5291](https://github.com/LTplus-AG/ifc-lite/pull/5291) [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb) Thanks [@louistrue](https://github.com/louistrue)! - `ruleSetToIds` exports the rules of a rule set that IDS 1.0 can express as IDS XML. It never approximates: each rule without an exact IDS equivalent is refused with every reason listed. `@ifc-lite/ids` now exports `translateXsdRegex`, the XSD-to-JavaScript regex translator its checker uses.

- [#5263](https://github.com/LTplus-AG/ifc-lite/pull/5263) [`fc6f49c`](https://github.com/LTplus-AG/ifc-lite/commit/fc6f49c79485640073b924df86a0973c691b7a5f) Thanks [@louistrue](https://github.com/louistrue)! - Fix a failing rule reporting `passRate: 100` next to `status: 'fail'` ([#5177](https://github.com/LTplus-AG/ifc-lite/issues/5177)). An `aggregate` rule now counts every applicable element that belongs to a failing group (plus any element excluded for an absent or non-numeric subject) as failed, each element once, so `failedCount`, `passedCount` and `passRate` match the verdict. A failure that no applicable element carries, such as an unmet or exceeded `cardinality` or an empty `universe` group, now reports `passRate: 0` instead of 100. This is the rule `@ifc-lite/ids` already applies ([#5212](https://github.com/LTplus-AG/ifc-lite/issues/5212)). The bump is `minor` because anything that reads these numbers will now see different values.

- [#5432](https://github.com/LTplus-AG/ifc-lite/pull/5432) [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity rules can compare in SI units: `valueUnit: 'si'`, the "SI" toggle on the chip. Each value is converted with its own unit before the comparison: an explicit `Unit`, else the project unit for its measure type. This works in search, applicability and validation. `idsToRuleSet` sets it on every imported numeric check, so an imported IDS gives the same verdicts on a millimetre model as the IDS checker does. `ruleSetToIds` takes the loaded `models` and writes model-unit numeric checks to the IDS in SI. A rule whose unit can't be settled (no models, or models that disagree) is refused with the reason. The SI-units caveat note is gone. `readSubject` now also reports `valueSiScales`. `TypePropertyInfo` now declares the `unit` / `unitSiScale` its property rows already carry.

- [#5306](https://github.com/LTplus-AG/ifc-lite/pull/5306) [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610) Thanks [@louistrue](https://github.com/louistrue)! - Rule sets can now assert the unit a value is recorded in, e.g. "Width is recorded in mm". The new `unit` requirement kind (`{ kind: 'unit', subject, unit: 'mm' }`) takes a property or quantity subject. An element passes when every value of that subject is recorded in the unit. The unit is the value's explicit unit, or the project unit for its measure type when it has none. IDS 1.0 cannot express this check. `readSubject` reports those units as `valueUnits`. A quantity's explicit `Unit` now also sets the unit label shown for it, where before the project unit was always shown. The parser's quantity records carry that explicit unit's symbol as `explicitUnit`. The Data validation editor offers the new kind as "Unit".

### Patch Changes

- [#5468](https://github.com/LTplus-AG/ifc-lite/pull/5468) [`610d7f2`](https://github.com/LTplus-AG/ifc-lite/commit/610d7f29708bb4febf7dd9a8d716a8e5e0b4dba4) Thanks [@louistrue](https://github.com/louistrue)! - Report effective entity counts and exact classes for edited rule-set models ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249))

- [#5283](https://github.com/LTplus-AG/ifc-lite/pull/5283) [`fbda35b`](https://github.com/LTplus-AG/ifc-lite/commit/fbda35b5bbf5475fe99d85301aff728624058f8d) Thanks [@louistrue](https://github.com/louistrue)! - The text requirement parser (`parseRequirementText`) now rejects the same shapes the JSON rule-set parser rejects ([#5182](https://github.com/LTplus-AG/ifc-lite/issues/5182)). Those shapes are an aggregate with no subject and a function other than `count` (`sum() > 300`), a numeric aggregate over a multi-valued subject (`sum(material) > 1`), and a `compare` with a multi-valued side (`material = Name`). Before, the text parser accepted them, and the rule then failed at evaluation time instead of being refused while it was being written. Both parsers now call one shared check.

- [#5282](https://github.com/LTplus-AG/ifc-lite/pull/5282) [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7) Thanks [@louistrue](https://github.com/louistrue)! - Allow the effective-entity iterator to enumerate a caller's source table domain, and make federated search filters include live deletions, creations, and class changes without scanning unrelated STEP records.
- Updated dependencies [[`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`51cb84d`](https://github.com/LTplus-AG/ifc-lite/commit/51cb84d29c5d6add21d94ffd9947f7c6884f5b39), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`d6f65a0`](https://github.com/LTplus-AG/ifc-lite/commit/d6f65a009b72bef2f11c65e2b577b4d621abd0eb), [`4041f2f`](https://github.com/LTplus-AG/ifc-lite/commit/4041f2f75ae136a400e11de5c546bb136e97e8ef), [`a341dc9`](https://github.com/LTplus-AG/ifc-lite/commit/a341dc9512531a353c12d264b806a527d8de63f6), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`79716f9`](https://github.com/LTplus-AG/ifc-lite/commit/79716f9828e4f57bedeaef66292233806b15edf7), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610), [`18650b0`](https://github.com/LTplus-AG/ifc-lite/commit/18650b0c67973833f675c6b8128ab55250a47efd)]:
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/parser@8.1.0
  - @ifc-lite/ids@3.0.0
  - @ifc-lite/lists@2.3.0

## 0.2.0

### Minor Changes

- [#5169](https://github.com/LTplus-AG/ifc-lite/pull/5169) [`06a336d`](https://github.com/LTplus-AG/ifc-lite/commit/06a336d512fc4470cb7372b33a5f8eea2aa1c070) Thanks [@louistrue](https://github.com/louistrue)! - New package: the filter-rule vocabulary, the Path-B rule evaluator, and the `.rules.json` information-validation engine (`runRuleSet`), extracted from the viewer's Advanced Filter / Data Validation panel ([#5138](https://github.com/LTplus-AG/ifc-lite/issues/5138) PR 7a) so `packages/cli` can run the identical evaluator against the same rule sets. No React, no store, no DOM.
  
  `@ifc-lite/viewer` is a private, unpublished app and gets no changeset entry — its import paths for this code moved from `lib/search`/`lib/validation` to `@ifc-lite/rules`, but that is an internal refactor with no published-API surface of its own.

### Patch Changes

- Updated dependencies [[`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`bef4149`](https://github.com/LTplus-AG/ifc-lite/commit/bef41495ccdcf1dbc8e5024f633c74b44ccef137), [`04ef10f`](https://github.com/LTplus-AG/ifc-lite/commit/04ef10fef50f8e53e96430741afc27a69ebff906)]:
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/ids@2.0.0
